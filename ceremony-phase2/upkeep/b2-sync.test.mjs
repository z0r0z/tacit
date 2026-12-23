// node --test ceremony-phase2/upkeep/b2-sync.test.mjs: the second copy keeps only what verifies, and never trusts a source.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import { syncOnce, selftest } from './b2-sync.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const SIZE = 64;
const files = Object.fromEntries([17, 18, 19].map((i) => [i, Buffer.alloc(SIZE, i)]));

// an in-memory bucket with the calls the sync makes
function fakeStore() {
  const objs = new Map();
  const readAll = async (body) => {
    if (typeof body === 'string' || Buffer.isBuffer(body)) return Buffer.from(body);
    const chunks = []; for await (const c of body) chunks.push(c); return Buffer.concat(chunks);
  };
  return {
    objs,
    async put(_b, k, body) { objs.set(k, await readAll(body)); return { status: 200, body: '' }; },
    async get(_b, k) { return objs.has(k) ? { status: 200, body: objs.get(k).toString() } : { status: 404, body: '<Error/>' }; },
    async head(_b, k) { return { status: objs.has(k) ? 200 : 404, headers: {} }; },
    async del(_b, k) { objs.delete(k); return { status: 204 }; },
  };
}

// a coordinator that serves a transcript and the files
function serve(transcript, bodies) {
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/transcript') { res.end(JSON.stringify(transcript)); return; }
    const m = req.url.match(/^\/f\/phase2-(\d+)$/);
    if (m && bodies[m[1]]) { res.writeHead(200, { 'content-length': bodies[m[1]].length }); res.end(bodies[m[1]]); return; }
    res.writeHead(404); res.end();
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}

const chain = (bad = {}) => ({ files: [17, 18, 19].map((i) => ({ index: i, file_sha256: bad[i] || sha(files[i]) })), why: null });

test('copies the missing files, verifies each against the transcript, and skips the ones already verified', async () => {
  const { srv, url } = await serve({ receipts: [] }, files);
  const store = fakeStore();
  const logs = [];
  const r1 = await syncOnce({ store, bucket: 'b', sources: { coordinator: url }, log: (m) => logs.push(m), trusted: async () => chain(), size: SIZE });
  assert.deepEqual([r1.copied, r1.had, r1.failed], [3, 0, 0]);
  for (const i of [17, 18, 19]) assert.equal(store.objs.get(`verified/phase2-${i}.sha256`).toString().trim(), sha(files[i]));
  assert.ok(store.objs.has('transcript.json'));
  const snaps = [...store.objs.keys()].filter((k) => k.startsWith('transcripts/')).length;
  assert.equal(snaps, 1);
  const r2 = await syncOnce({ store, bucket: 'b', sources: { coordinator: url }, log: () => {}, trusted: async () => chain(), size: SIZE });
  assert.deepEqual([r2.copied, r2.had, r2.failed], [0, 3, 0]);
  assert.equal([...store.objs.keys()].filter((k) => k.startsWith('transcripts/')).length, 1, 'an unchanged transcript adds no snapshot');
  srv.close();
});

test('a file whose bytes are not the transcript\'s is deleted and counted as failed, never marked verified', async () => {
  const tampered = { ...files, 18: Buffer.alloc(SIZE, 99) };
  const { srv, url } = await serve({ receipts: [] }, tampered);
  const store = fakeStore();
  const logs = [];
  const r = await syncOnce({ store, bucket: 'b', sources: { coordinator: url }, log: (m) => logs.push(m), trusted: async () => chain(), size: SIZE });
  assert.deepEqual([r.copied, r.failed], [2, 1]);
  assert.ok(!store.objs.has('phase2-18'), 'the bad copy is deleted');
  assert.ok(!store.objs.has('verified/phase2-18.sha256'));
  assert.ok(logs.some((l) => /phase2-18.*is not the transcript's/.test(l)));
  srv.close();
});

test('a marker without the object (or the wrong hash) is not believed', async () => {
  const { srv, url } = await serve({ receipts: [] }, files);
  const store = fakeStore();
  store.objs.set('verified/phase2-17.sha256', Buffer.from(sha(files[17]) + '\n')); // marker, no object
  store.objs.set('verified/phase2-18.sha256', Buffer.from('0'.repeat(64) + '\n')); store.objs.set('phase2-18', Buffer.from('stale'));
  const r = await syncOnce({ store, bucket: 'b', sources: { coordinator: url }, log: () => {}, trusted: async () => chain(), size: SIZE });
  assert.equal(r.copied, 3);
  assert.equal(store.objs.get('phase2-18').length, SIZE);
  srv.close();
});

test('a file the coordinator has pruned comes from the gateway by CID, and a source that lies is refused', async () => {
  const live = await serve({ receipts: [] }, { 19: files[19] }); // 17 and 18 pruned
  const gw = await serve({}, {});
  gw.srv.removeAllListeners('request');
  gw.srv.on('request', (req, res) => {
    const cid = req.url.replace('/ipfs/', '');
    const body = cid === 'cid17' ? files[17] : Buffer.alloc(SIZE, 7); // cid18 serves the wrong bytes
    res.writeHead(200, { 'content-length': body.length }); res.end(body);
  });
  const win = await serve({ receipts: [] }, {});
  win.srv.removeAllListeners('request');
  win.srv.on('request', (req, res) => {
    if (req.url === '/api/mirror') res.end(JSON.stringify({ files: { 17: { cid: 'cid17' }, 18: { cid: 'cid18' } } }));
    else res.end(JSON.stringify({ receipts: [] }));
  });
  const store = fakeStore();
  const logs = [];
  const r = await syncOnce({ store, bucket: 'b', sources: { coordinator: live.url, window: win.url, gateway: gw.url }, log: (m) => logs.push(m), trusted: async () => chain(), size: SIZE });
  assert.deepEqual([r.copied, r.failed], [2, 1]);
  assert.ok(logs.some((l) => /phase2-17 copied from the gateway/.test(l)));
  assert.ok(logs.some((l) => /phase2-19 copied from the coordinator/.test(l)));
  assert.ok(!store.objs.has('phase2-18'));
  for (const s of [live, gw, win]) s.srv.close();
});

test('falls back to the window when the coordinator is down, and fails loudly when neither answers', async () => {
  const win = await serve({ receipts: [], from: 'window' }, {});
  const store = fakeStore();
  const r = await syncOnce({ store, bucket: 'b', sources: { coordinator: 'http://127.0.0.1:1', window: win.url }, log: () => {}, trusted: async () => ({ files: [], why: null }), size: SIZE });
  assert.equal(r.total, 0);
  assert.match(store.objs.get('transcript.json').toString(), /window/);
  await assert.rejects(() => syncOnce({ store, bucket: 'b', sources: { coordinator: 'http://127.0.0.1:1' }, log: () => {}, trusted: async () => ({ files: [] }), size: SIZE }), /no transcript/);
  win.srv.close();
});

test('selftest writes and reads back, and reports a refusal', async () => {
  const logs = [];
  await selftest({ store: fakeStore(), bucket: 'b', log: (m) => logs.push(m) });
  assert.match(logs[0], /selftest ok/);
  await assert.rejects(() => selftest({ store: { put: async () => ({ status: 403, body: 'denied' }) }, bucket: 'b', log: () => {} }), /put 403/);
});
