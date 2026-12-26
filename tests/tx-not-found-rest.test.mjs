// A transaction no explorer has yet is asked for again soon: getTx keeps a 404 for a short rest that doubles each time the answer is still no, up to an hour, so a
// payment looked up moments after it was sent is found on a later try, and an id nobody has costs few reads. Every explorer is a stub, and the clock is moved by hand.
//   node --test tests/tx-not-found-rest.test.mjs
import './_no-route.mjs';   // the stubs stand in for the public explorers: a page that names no API gateway (see _no-route.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from './_jsdom.mjs';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, location: dom.window.location, prompt: () => null, alert() {}, confirm: () => false });
globalThis.__TACIT_NO_INIT__ = true;
localStorage.setItem('tacit-network-v1', 'mainnet');

const TREASURY = 'bc1qdp49dk80dlg39gvnm05hplwwsh2ec4yehdwavv';
const onChain = new Set();
let reads = [];
const txOf = (id) => ({ txid: id, vin: [], vout: [{ value: 5000, scriptpubkey_address: TREASURY }], status: { confirmed: true, block_height: 900000 } });
globalThis.fetch = async (input) => {
  const id = /\/tx\/([0-9a-f]{64})/.exec(String(input?.url ?? input))?.[1];
  if (id) reads.push(id);
  return id && onChain.has(id) ? new Response(JSON.stringify(txOf(id)), { status: 200 }) : new Response('Transaction not found', { status: 404 });
};
// the page's own timers must not keep the suite open
for (const k of ['setInterval', 'setTimeout']) { const set = globalThis[k]; globalThis[k] = (...a) => { const t = set(...a); if (a[1] > 1000) t.unref?.(); return t; }; }
const realNow = Date.now;
let ahead = 0;
Date.now = () => realNow() + ahead;
const T = await import('../dapp/tacit.js');
T.setTxReadSpacingMs(0);
const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const ask = async (id) => { reads = []; const tx = await T.getTx(id); return { tx, asked: reads.includes(id) }; };

test('a transaction looked up before the explorers have it is found on a try a minute later', async () => {
  const id = 'a1'.repeat(32);
  assert.deepEqual(await ask(id), { tx: null, asked: true });
  assert.equal(T.txIsRecentlyNotFound(id), true, 'the page can say the explorers do not have it yet');
  onChain.add(id);
  assert.deepEqual(await ask(id), { tx: null, asked: false }, 'at once again: the answer just given stands, and nobody is asked');
  ahead += MIN;
  assert.equal((await ask(id)).tx?.txid, id);
  assert.equal(T.txIsRecentlyNotFound(id), false);
});

test('a tip that was not there for one batch is counted by the next, ten minutes later', async () => {
  const id = 'a2'.repeat(32);
  assert.equal((await T.verifyAutoFulfilFundingTx(id, TREASURY, 5000)).ok, false);
  onChain.add(id);
  ahead += 10 * MIN;
  assert.equal((await T.verifyAutoFulfilFundingTx(id, TREASURY, 5000)).ok, true);
});

test('an id nobody has is asked for less and less, and still once an hour', async () => {
  const id = 'a3'.repeat(32), start = ahead, at = [];
  for (; ahead - start < 6 * HOUR; ahead += 10 * SEC) if ((await ask(id)).asked) at.push(ahead - start);
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  assert.ok(gaps[0] <= MIN, `asked again within a minute (${gaps[0] / SEC} s)`);
  gaps.forEach((g, i) => { if (i) assert.ok(g >= gaps[i - 1], 'the rest never gets shorter'); });
  assert.ok(gaps.every((g) => g <= HOUR + 10 * SEC), 'and is never over an hour');
  assert.ok(at.length <= 13, `few reads over six hours (${at.length})`);
});

test('being told again during a rest does not lengthen it, and the answer is still known to be a 404 when the rest is over', async () => {
  const id = 'a4'.repeat(32);
  for (let i = 0; i < 8; i++) T.txMarkNotFound(id);
  ahead += MIN;
  // a scan keeps the null it was given and asks this later: a 404 must not turn into "could not be read" because a minute went by
  assert.equal(T.txIsRecentlyNotFound(id), true);
  assert.equal((await ask(id)).asked, true);
  const never = 'b4'.repeat(32);
  assert.equal(T.txIsRecentlyNotFound(never), false);
});

test('a transaction found after many rests is found, and is no longer counted as a 404', async () => {
  const id = 'a5'.repeat(32);
  for (let i = 0; i < 8; i++) { await ask(id); ahead += HOUR; }
  onChain.add(id);
  const { tx } = await ask(id);
  assert.equal(tx?.txid, id);
  assert.equal(T.txIsRecentlyNotFound(id), false);
});
