// The reflection's block reads (worker/src/own-blocks.js): our own node first, the explorers for whatever it does not answer. And the
// burn-deposit admission reads a header range once however many bundles of a batch ask for it (worker/src/burndep-admission.js).
import { test } from 'node:test';
import assert from 'node:assert';
import { sha256 } from '../node_modules/@noble/hashes/sha2.js';
import { makeOwnBlockReads } from '../worker/src/own-blocks.js';
import { makeBurndepAdmission } from '../worker/src/burndep-admission.js';

const HASH = 'ab'.repeat(32);
const ENV = { OWN_ESPLORA: 'https://node.example/api/', OWN_ESPLORA_INDEX: '1' };

function rig(answer) {
  const asked = [], public_ = [];
  let t = 1_000_000;
  const reads = makeOwnBlockReads({
    apiText: async (_e, path) => { public_.push(path); return 'public'; },
    apiRawBytes: async (_e, path) => { public_.push(path); return new Uint8Array(100).fill(2); },
    fetchImpl: async (url) => { asked.push(url); return answer(url); },
    now: () => t,
  });
  return { reads, asked, public_, wait: (ms) => { t += ms; } };
}
const ok = (body) => ({ ok: true, status: 200, text: async () => body, arrayBuffer: async () => body });
const no = (status) => ({ ok: false, status });

test('a block read is answered by our node and no explorer is asked', async () => {
  const r = rig((url) => ok(url.endsWith('/raw') ? new Uint8Array(100).fill(1).buffer : 'own'));
  for (const p of ['/block-height/978000', '/blocks/978000', `/block/${HASH}`, `/block/${HASH}/header`]) assert.equal(await r.reads.text(ENV, p, {}, 'mainnet'), 'own');
  assert.equal((await r.reads.raw(ENV, `/block/${HASH}/raw`, 'mainnet'))[0], 1);
  assert.equal(r.asked[0], 'https://node.example/api/block-height/978000');
  assert.deepEqual(r.public_, []);
});

test('only mainnet, an indexed node and block paths go to it', async () => {
  const r = rig(() => ok('own'));
  assert.equal(await r.reads.text(ENV, '/block-height/1', {}, 'signet'), 'public');
  assert.equal(await r.reads.text({ OWN_ESPLORA: ENV.OWN_ESPLORA }, '/block-height/1', {}, 'mainnet'), 'public');
  assert.equal(await r.reads.text({ OWN_ESPLORA_INDEX: '1' }, '/block-height/1', {}, 'mainnet'), 'public');
  assert.equal(await r.reads.text(ENV, `/tx/${HASH}/hex`, {}, 'mainnet'), 'public');
  assert.deepEqual(r.asked, []);
});

test('a block it has not seen falls through and it is asked again at once; a failure rests it for a minute', async () => {
  let status = 404;
  const r = rig(() => (status === 200 ? ok('own') : no(status)));
  assert.equal(await r.reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'public');
  status = 200;
  assert.equal(await r.reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'own');
  status = 503;
  assert.equal(await r.reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'public');
  status = 200;
  assert.equal(await r.reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'public');
  r.wait(61_000);
  assert.equal(await r.reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'own');
});

test('a node that throws, or answers with a page or a stub, falls through', async () => {
  assert.equal(await rig(() => { throw new Error('down'); }).reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'public');
  assert.equal(await rig(() => ok('<html>')).reads.text(ENV, '/block-height/1', {}, 'mainnet'), 'public');
  assert.equal((await rig(() => ok(new Uint8Array(10).buffer)).reads.raw(ENV, `/block/${HASH}/raw`, 'mainnet'))[0], 2);
});

// An esplora /blocks/:top page whose headers hash to the ids it lists, which the admission checks.
const dsha = (b) => sha256(sha256(b));
const rev = (b) => Uint8Array.from(b).reverse();
const hex = (b) => Buffer.from(b).toString('hex');
function summary(height) {
  const b = { height, version: 2, previousblockhash: '11'.repeat(32), merkle_root: '22'.repeat(32), timestamp: height, bits: 1, nonce: height };
  const buf = Buffer.alloc(80);
  buf.writeUInt32LE(2, 0); Buffer.from(b.previousblockhash, 'hex').reverse().copy(buf, 4); Buffer.from(b.merkle_root, 'hex').reverse().copy(buf, 36);
  buf.writeUInt32LE(b.timestamp, 68); buf.writeUInt32LE(b.bits, 72); buf.writeUInt32LE(b.nonce, 76);
  return { ...b, id: hex(rev(dsha(buf))) };
}
function admission({ fail = () => false } = {}) {
  const m = new Map(), calls = [];
  const env = { REGISTRY_KV: { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v) } };
  const api = async (_e, path) => {
    calls.push(path);
    if (fail()) throw new Error('throttled');
    const top = Number(path.split('/')[2]);
    return JSON.stringify(Array.from({ length: Math.min(10, top + 1) }, (_, i) => summary(top - i)));
  };
  const adm = makeBurndepAdmission({ env, api, apiRawBytes: async () => { throw new Error('unused'); }, network: 'mainnet', kit: {}, deps: { sha256 }, headerChunk: 100 });
  return { adm, calls };
}

test('every bundle of a batch shares one reading of the header range, the unstored tip chunk included', async () => {
  const { adm, calls } = admission();
  const first = await adm.getHeadersRangeCached(50, 162);
  const n = calls.length;
  assert.ok(n > 10);
  for (let i = 0; i < 40; i++) assert.deepEqual(await adm.getHeadersRangeCached(50, 162), first);
  assert.deepEqual(await adm.getHeadersRangeCached(120, 140), first.slice(70, 91));
  assert.equal(calls.length, n);
});

test('a range that reaches higher reads the tip chunk anew', async () => {
  const { adm, calls } = admission();
  await adm.getHeadersRangeCached(100, 120);
  const n = calls.length;
  const more = await adm.getHeadersRangeCached(100, 150);
  assert.equal(more.length, 51);
  assert.ok(calls.length > n);
});

test('a reading that failed is not kept', async () => {
  let down = true;
  const { adm } = admission({ fail: () => down });
  await assert.rejects(adm.getHeadersRangeCached(100, 120), /throttled/);
  down = false;
  assert.equal((await adm.getHeadersRangeCached(100, 120)).length, 21);
});
