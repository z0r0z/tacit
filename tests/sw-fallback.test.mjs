// dapp/sw.js, run as it is in a vm with a stand-in CacheStorage and network (no browser): the worker is never load-bearing. If its own storage fails the request goes to the
// network; a versioned file whose bytes are not its token's is asked once more past the browser's cache (a host that marks a file immutable lets one wrong copy sit for a year);
// and a server error does not hide a good kept copy.
//   node --test tests/sw-fallback.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const SRC = readFileSync(new URL('../dapp/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://tacit.test';
const basic = (body, status = 200) => { const r = new Response(body, { status }); Object.defineProperty(r, 'type', { value: 'basic' }); return r; };
const tokenOf = (body) => createHash('sha256').update(body).digest('hex').slice(0, 8);

// a worker with `net(request)` as its network and a CacheStorage that is `cachesOk` or refuses every call
function worker({ net, cachesOk = true }) {
  const handlers = {}, stores = new Map(), asked = [];
  const cacheOf = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    return {
      match: async (req) => { const r = m.get(typeof req === 'string' ? req : req.url); return r ? r.clone() : undefined; },
      put: async (req, resp) => { m.set(typeof req === 'string' ? req : req.url, resp); },
      keys: async () => [...m.keys()].map((url) => ({ url })),
      delete: async (req) => m.delete(typeof req === 'string' ? req : req.url),
    };
  };
  const caches = cachesOk
    ? { open: async (n) => cacheOf(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n) }
    : { open: async () => { throw new Error('UnknownError: Internal error opening backing store for indexedDB.open.'); }, keys: async () => { throw new Error('no storage'); }, delete: async () => false };
  const self = { addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, location: { origin: ORIGIN }, clients: { claim: async () => {} } };
  const fetch = async (req) => { const r = typeof req === 'string' ? new Request(req) : req; asked.push({ url: r.url, cache: r.cache }); return net(r, asked.length); };
  vm.runInNewContext(SRC, { self, caches, fetch, Response, Request, URL, crypto: globalThis.crypto, Uint8Array, Promise, Math, console }, { filename: 'sw.js' });
  const ask = async (path) => {
    const request = new Request(ORIGIN + path);
    let answer;
    handlers.fetch({ request, respondWith: (p) => { answer = p; } });
    return answer === undefined ? undefined : answer;
  };
  return { ask, asked, stores };
}
const textOf = async (p) => { const r = await p; return r ? { status: r.status, text: await r.text() } : r; };

test('a versioned file the worker cannot keep (its storage refuses) is fetched from the network, not failed', async () => {
  const body = 'export const a = 1;';
  const w = worker({ cachesOk: false, net: () => basic(body) });
  assert.deepEqual(await textOf(w.ask(`/x.js?cb=${tokenOf(body)}`)), { status: 200, text: body });
});

test('so are the files at fixed paths, and a confirmed-tx body', async () => {
  const w = worker({ cachesOk: false, net: (r) => basic(`from the network: ${new URL(r.url).pathname}`) });
  for (const path of ['/prf-wallet.js', '/vendor/tacit-deps.min.js', '/fonts/a.woff2', '/tacit.js', '/chain/tx/' + 'ab'.repeat(32)]) {
    assert.deepEqual(await textOf(w.ask(path)), { status: 200, text: `from the network: ${path}` }, path);
  }
});

test('with its storage refusing and the network down too, the request fails as it would with no worker', async () => {
  const w = worker({ cachesOk: false, net: () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(w.ask(`/x.js?cb=00000000`));
});

test('a versioned file whose bytes match its token is fetched once and kept', async () => {
  const body = 'export const b = 2;', tok = tokenOf(body);
  const w = worker({ net: () => basic(body) });
  assert.equal((await textOf(w.ask(`/b.js?cb=${tok}`))).text, body);
  assert.equal(w.asked.length, 1);
  assert.deepEqual([...w.stores.get('tacit-tokened-v2').keys()], [`${ORIGIN}/b.js?cb=${tok}`]);
});

test('a versioned file that comes back as another deploy\'s bytes is asked again past the browser cache, and the right bytes are used and kept', async () => {
  const right = 'export const c = "new";', tok = tokenOf(right);
  const w = worker({ net: (r, n) => basic(n === 1 ? 'export const c = "old";' : right) });
  assert.deepEqual(await textOf(w.ask(`/c.js?cb=${tok}`)), { status: 200, text: right }, 'the page gets the bytes its token names');
  assert.deepEqual(w.asked.map((a) => a.cache), ['default', 'reload'], 'the second request goes past the browser\'s cache');
  assert.equal(await (await w.stores.get('tacit-tokened-v2').get(`${ORIGIN}/c.js?cb=${tok}`)).text(), right, 'and what is kept matches its token');
});

test('bytes that still do not match are served as before and not kept: two requests, no loop', async () => {
  const w = worker({ net: () => basic('export const d = "wrong";') });
  assert.deepEqual(await textOf(w.ask('/d.js?cb=00000000')), { status: 200, text: 'export const d = "wrong";' });
  assert.equal(w.asked.length, 2, 'the request and one more');
  assert.equal(w.stores.get('tacit-tokened-v2')?.size || 0, 0, 'nothing is kept under a token it does not match');
});

test('an error from the host is not retried, and a file that fails the second time still answers with the first', async () => {
  const w = worker({ net: (r, n) => (n === 1 ? basic('export const e = "x";') : (() => { throw new TypeError('Failed to fetch'); })()) });
  assert.deepEqual(await textOf(w.ask('/e.js?cb=00000000')), { status: 200, text: 'export const e = "x";' });
  const down = worker({ net: () => basic('gone', 404) });
  assert.equal((await textOf(down.ask('/f.js?cb=00000000'))).status, 404);
  assert.equal(down.asked.length, 1, 'a 404 is the host\'s answer: one request');
});

test('a host in an outage (a server error) does not hide the kept copy of a file the network answers first; a 404 is still returned', async () => {
  let mode = 'ok';
  const w = worker({ net: () => (mode === 'ok' ? basic('deps v1') : basic(mode === '503' ? 'down' : 'missing', mode === '503' ? 503 : 404)) });
  assert.equal((await textOf(w.ask('/vendor/tacit-deps.min.js'))).text, 'deps v1');
  await new Promise((r) => setTimeout(r, 20));              // the copy is put in the background
  mode = '503';
  assert.deepEqual(await textOf(w.ask('/vendor/tacit-deps.min.js')), { status: 200, text: 'deps v1' }, 'the kept copy answers a 503');
  mode = '404';
  assert.deepEqual(await textOf(w.ask('/vendor/tacit-deps.min.js')), { status: 404, text: 'missing' }, 'a 404 is the host\'s answer');
  const empty = worker({ net: () => basic('down', 503) });
  assert.equal((await textOf(empty.ask('/prf-wallet.js'))).status, 503, 'with nothing kept the 503 is all there is');
});
