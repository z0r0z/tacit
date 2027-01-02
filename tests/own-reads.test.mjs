// What our services say of one wallet (dapp/own-reads.js), over a stand-in private route: each read goes by the route, on a road of its own, and one that fails is no answer, never a request in the open.
//   node --test tests/own-reads.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.split('?')[0] === '/private-route.js') return { url: 'data:text/javascript,' + encodeURIComponent('export const ownFetch = (o) => { globalThis.__roads++; return (u, i) => globalThis.__road(u, i, o?.nostr === false); };'), format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const API = 'https://api.tacit.finance', me = '0x' + 'ab'.repeat(20), json = (x, status = 200) => new Response(JSON.stringify(x), { status });
let road = [], open = [], answer = () => json({ ok: true });
globalThis.__roads = 0;
globalThis.__road = async (u, i, near) => { road.push({ u: String(u), near, method: i?.method || 'GET', signal: i?.signal }); return answer(u, i); };
globalThis.fetch = async (u) => { open.push(String(u)); return json({ open: true }); };
const { ownFetch, ownFetchNear, ownJson } = await import('../dapp/own-reads.js');
beforeEach(() => { road = []; open = []; globalThis.__roads = 0; answer = () => json({ ok: true }); });

test('each read goes by the route, and takes the road anew', async () => {
  assert.deepEqual(await ownJson(`/s2/claim/${me}`), { ok: true }); assert.deepEqual(await ownJson(`/claim/${me}`, { near: true }), { ok: true });
  assert.equal((await ownFetch(`${API}/chat/eligible`, { method: 'POST', body: '{}' })).status, 200); assert.equal((await ownFetchNear(`${API}/claim/${me}`)).status, 200);
  assert.deepEqual(road.map((r) => [r.method, r.u.replace(API, ''), r.near]), [['GET', `/s2/claim/${me}`, false], ['GET', `/claim/${me}`, true], ['POST', '/chat/eligible', false], ['GET', `/claim/${me}`, true]]);
  assert.equal(globalThis.__roads, 4); assert.deepEqual(open, []);
});

test('a read that did not come is null, whatever went wrong, and is not asked for in the open', async () => {
  for (const a of [() => json({ error: 'no' }, 404), () => new Response('<html>'), () => Promise.reject(Object.assign(new Error('The private route is not answering.'), { routeDown: true }))]) { answer = a; assert.equal(await ownJson(`/claim/${me}`), null); }
  assert.equal(road.length, 3); assert.deepEqual(open, []);
});

test('a read is waited on for as long as it is given, and no longer than the page wants it', async () => {
  const alive = setTimeout(() => {}, 6e3);      // (a deadline alone does not keep node running)
  answer = (_u, i) => new Promise((_, no) => { const quit = () => no(i.signal.reason); if (i.signal.aborted) quit(); else i.signal.addEventListener('abort', quit); });
  const t = Date.now(); assert.equal(await ownJson(`/claim/${me}`, { ms: 60 }), null); assert.ok(Date.now() - t < 5000);
  const c = new AbortController(), p = ownJson(`/claim/${me}`, { signal: c.signal }); c.abort(); assert.equal(await p, null); assert.deepEqual(open, []);
  clearTimeout(alive);
});
