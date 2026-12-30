// Pool v2's proving files (dapp/pool-v2/artifacts.js): fetched by sha256 from the cache or the first gateway that sends them whole; a
// gateway that stalls or sends another file is passed over; a bad cached copy is dropped and fetched again. No network.
//   node tests/pool-v2-artifacts.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fetchPinned, pinnedLoader, sourcesOf, GATEWAYS } from '../dapp/pool-v2/artifacts.js';

let n = 0;
const t = async (name, f) => { await f(); n++; console.log(`ok - ${name}`); };
const CID = 'QmePRaRzs1VygvDThbowZmYHx4MBBckYC2TM9n7f9fMCZU';
const URL0 = `https://ipfs.filebase.io/ipfs/${CID}`;
const file = new Uint8Array(200_000).map((_, i) => (i * 31) & 255);
const SHA = createHash('sha256').update(file).digest('hex');

// a Cache API stand-in
const makeCaches = () => {
  const m = new Map();
  return { m, open: async () => ({ match: async (k) => (m.has(k) ? new Response(m.get(k)) : undefined), put: async (k, r) => { m.set(k, new Uint8Array(await r.arrayBuffer())); }, delete: async (k) => m.delete(k) }) };
};
// gateways by host: 'ok' sends the file in chunks, 'stall' sends one chunk then nothing, 'wrong' sends other bytes, 'down' answers 502
const makeFetch = (by) => {
  const asked = [];
  const fetchImpl = async (url, { signal } = {}) => {
    const host = new URL(url).host;
    asked.push(host);
    const how = by[host] ?? 'down';
    if (how === 'down') return new Response('', { status: 502 });
    const body = how === 'wrong' ? file.map((x) => x ^ 1) : file;
    const stream = new ReadableStream({
      start(c) {
        signal?.addEventListener('abort', () => c.error(new Error('aborted')));
        c.enqueue(body.subarray(0, 1000));
        if (how === 'stall') return;
        for (let o = 1000; o < body.length; o += 50_000) c.enqueue(body.subarray(o, o + 50_000));
        c.close();
      },
    });
    return new Response(stream, { headers: { 'content-length': String(body.length) } });
  };
  return { fetchImpl, asked };
};

await t('the sources: the pinned URL, then the same CID on the other gateways', async () => {
  assert.deepEqual(sourcesOf(URL0), [URL0, ...GATEWAYS.slice(1).map((g) => g + CID)]);
  assert.deepEqual(sourcesOf('/circuits/transact.zkey'), ['/circuits/transact.zkey']);
});

await t('a stalled gateway is given up after the stall timeout, one with another file is passed over, and the next one serves', async () => {
  const caches = makeCaches();
  const { fetchImpl, asked } = makeFetch({ 'ipfs.filebase.io': 'stall', 'ipfs.orbitor.dev': 'wrong', 'gateway.pinata.cloud': 'ok' });
  const started = Date.now();
  const progress = [];
  const b = await fetchPinned(URL0, SHA, { fetchImpl, caches, stallMs: 200, onProgress: (got) => progress.push(got) });
  assert.deepEqual(asked, ['ipfs.filebase.io', 'ipfs.orbitor.dev', 'gateway.pinata.cloud']);
  assert.ok(Date.now() - started >= 200 && Date.now() - started < 3000);
  assert.equal(createHash('sha256').update(b).digest('hex'), SHA);
  assert.equal(progress.at(-1), file.length);
  assert.ok(caches.m.has(`/pool-v2/artifact/${SHA}`), 'kept for the next visit');
});

await t('a cached copy is used without a fetch; a bad cached copy is dropped and fetched again', async () => {
  const caches = makeCaches();
  caches.m.set(`/pool-v2/artifact/${SHA}`, file.slice());
  const a = makeFetch({ 'ipfs.filebase.io': 'ok' });
  await fetchPinned(URL0, SHA, { fetchImpl: a.fetchImpl, caches });
  assert.equal(a.asked.length, 0);
  caches.m.set(`/pool-v2/artifact/${SHA}`, file.map((x) => x ^ 2));
  const b = makeFetch({ 'ipfs.filebase.io': 'ok' });
  const got = await fetchPinned(URL0, SHA, { fetchImpl: b.fetchImpl, caches });
  assert.equal(b.asked.length, 1);
  assert.equal(createHash('sha256').update(got).digest('hex'), SHA);
  assert.equal(createHash('sha256').update(caches.m.get(`/pool-v2/artifact/${SHA}`)).digest('hex'), SHA);
});

await t('no source sends the file: one error naming each; the loader tries again on the next ask', async () => {
  const by = { 'ipfs.filebase.io': 'down', 'ipfs.orbitor.dev': 'wrong', 'gateway.pinata.cloud': 'down' };
  const { fetchImpl, asked } = makeFetch(by);
  const load = pinnedLoader(URL0, SHA, { fetchImpl, caches: null, stallMs: 200 });
  await assert.rejects(load(), (e) => /HTTP 502/.test(e.message) && /not the pinned file/.test(e.message) && /Check your connection/.test(e.message));
  by['gateway.pinata.cloud'] = 'ok';
  const b = await load();
  assert.equal(b.length, file.length);
  assert.equal(asked.length, 6);
  assert.equal(await load(), b, 'fetched once');
});

await t('a source that sends more than the size limit is dropped as it streams, and the next one serves', async () => {
  const caches = makeCaches();
  const { fetchImpl, asked } = makeFetch({ 'ipfs.filebase.io': 'ok', 'ipfs.orbitor.dev': 'ok' });
  const big = async (url, o) => (new URL(url).host === 'ipfs.filebase.io'
    ? new Response(new ReadableStream({ start(c) { for (let i = 0; i < 10; i++) c.enqueue(new Uint8Array(100_000)); c.close(); } }))
    : fetchImpl(url, o));
  const b = await fetchPinned(URL0, SHA, { fetchImpl: big, caches, maxBytes: file.length + 1000 });
  assert.equal(createHash('sha256').update(b).digest('hex'), SHA);
  const lie = async () => new Response(new Uint8Array(10), { headers: { 'content-length': '999999999999' } });
  await assert.rejects(fetchPinned(URL0, SHA, { fetchImpl: lie, caches: makeCaches(), maxBytes: 1000 }), /larger than the allowed size/);
});

console.log(`pool-v2 artifacts: ${n} checks passed`);
