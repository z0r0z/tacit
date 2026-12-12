// The cBTC lock driver on a page that reaches the private route (dapp/cbtc-lock-mint.js makeCbtcLockMint, `route`): its reads of the wallet's address and of a transaction, and its broadcasts, go through the
// route and never to an explorer in the open; a failed road is an error the caller asks again about, never "not known" or "gone"; what names no one (a fee rate) is read as before.
// Nothing here reaches the network: fetch (the explorers) and the route are stood in for.
//   node tests/cbtc-lock-mint-route.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { makeCbtcLockMint } from '../dapp/cbtc-lock-mint.js';

const opened = [];
globalThis.fetch = async (url, init = {}) => { const u = new URL(url); opened.push({ method: init.method || 'GET', path: u.pathname }); return new Response(JSON.stringify({ '2': 9 }), { status: 200 }); };
const json = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const tid = (n) => n.toString(16).padStart(64, '0');
const DOWN = 'Bitcoin history is not available right now. Try again in a minute.';
const CARRIED = /^\/(?:tx\/[0-9a-f]{64}(?:\/(?:status|hex|outspends|outspend\/\d+))?|address\/[a-zA-Z0-9]{14,90}(?:\/utxo)?)$/;

const make = ({ read = () => json({}), broadcast = () => json('f'.repeat(64)) } = {}) => {
  const asked = [], sent = [];
  const route = { read: (p) => { if (!CARRIED.test(p)) return null; asked.push(p); return Promise.resolve().then(() => read(p)); }, broadcast: (h) => { sent.push(h); return Promise.resolve().then(() => broadcast(h)); } };
  const lm = makeCbtcLockMint({ priv: new Uint8Array(32).fill(5), pool: { commitXY: () => ({}) }, cbtcAsset: '0x' + '62'.repeat(32), route });
  return { lm, asked, sent };
};
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('txKnown and spentBy are read through the route: a 404 is "not known" (two explorers said so), a spend is read from it', async () => {
  opened.length = 0;
  const yes = make({ read: () => json({ txid: tid(1) }) });
  assert.equal(await yes.lm.txKnown(tid(1)), true);
  const no = make({ read: () => json('Transaction not found', 404) });
  assert.equal(await no.lm.txKnown(tid(2)), false);
  const spent = make({ read: () => json({ spent: true, txid: tid(3) }) });
  assert.equal(await spent.lm.spentBy(tid(1), 0), tid(3));
  const unspent = make({ read: () => json({ spent: false }) });
  assert.equal(await unspent.lm.spentBy(tid(1), 0), null);
  assert.deepEqual(opened, [], 'no explorer was asked in the open');
});

test('a road that fails is an error, not "not known": txKnown and spentBy throw and no explorer is asked', async () => {
  opened.length = 0;
  const w = make({ read: () => { throw new Error(DOWN); } });
  await assert.rejects(() => w.lm.txKnown(tid(4)), (e) => e.message === DOWN);
  await assert.rejects(() => w.lm.spentBy(tid(4), 0), (e) => e.message === DOWN);
  const busy = make({ read: () => json('busy', 503) });
  await assert.rejects(() => busy.lm.txKnown(tid(4)));
  assert.deepEqual(opened, []);
});

test('finishLock on a failed road sends nothing and ends nowhere: it throws, and the signed pair is the caller\'s to keep', async () => {
  opened.length = 0;
  const w = make({ read: () => { throw new Error(DOWN); } });
  await assert.rejects(() => w.lm.finishLock({ commitTxid: tid(5), commitHex: 'aa'.repeat(80), revealHex: 'bb'.repeat(80), lockTxid: tid(6) }), (e) => e.message === DOWN);
  assert.deepEqual(w.sent, [], 'nothing was broadcast');
  assert.deepEqual(opened, []);
});

test('finishLock: a lock Bitcoin has is "locked", and one it has not is sent through the route (commit, then reveal)', async () => {
  opened.length = 0;
  const have = make({ read: () => json({ txid: tid(6) }) });
  assert.equal(await have.lm.finishLock({ commitTxid: tid(5), commitHex: 'aa'.repeat(80), revealHex: 'bb'.repeat(80), lockTxid: tid(6) }), 'locked');
  assert.deepEqual(have.sent, []);
  const out = make({ read: () => json('nope', 404) });
  assert.equal(await out.lm.finishLock({ commitTxid: tid(5), commitHex: 'aa'.repeat(80), revealHex: 'bb'.repeat(80), lockTxid: tid(6) }), 'locked');
  assert.deepEqual(out.sent, ['aa'.repeat(80), 'bb'.repeat(80)]);
  assert.deepEqual(opened.filter((o) => o.method === 'POST'), [], 'nothing was posted to an explorer');
});

test('a refusal is thrown with its status and the explorer\'s words (the caller reads them), "already known" is taken as sent, a "no" sends nothing', async () => {
  const refused = make({ read: () => json('nope', 404), broadcast: () => json('bad-txns-inputs-missingorspent', 400) });
  await assert.rejects(() => refused.lm.send('cc'.repeat(80)), (e) => /^400 bad-txns-inputs-missingorspent/.test(e.message));
  const known = make({ broadcast: () => json('txn-already-known', 400) });
  assert.equal(await known.lm.send('dd'.repeat(80)), null, 'already known: taken as sent');
  const no = make({ broadcast: () => { throw new Error('The private route to the relay is not answering, so nothing was sent. Try again in a minute.'); } });
  opened.length = 0;
  await assert.rejects(() => no.lm.send('ee'.repeat(80)), /nothing was sent/);
  assert.deepEqual(opened, []);
});

test('a broadcast the route gives up on because the person agreed to the explorers (a promise of null) is sent to the explorers, as before the route', async () => {
  opened.length = 0;
  const w = make({ broadcast: () => null });
  await w.lm.send('ab'.repeat(80));
  assert.deepEqual(w.sent, ['ab'.repeat(80)], 'the route was tried first');
  assert.ok(opened.some((o) => o.method === 'POST' && o.path.endsWith('/tx')), 'then it was posted to an explorer');
});

test('a read that names no one (the fee rate) is read from the explorers as before', async () => {
  opened.length = 0;
  const w = make();
  assert.ok((await w.lm.feeRate()) >= 1);
  assert.ok(opened.some((o) => o.path.endsWith('/fee-estimates')), 'the fee estimate went to an explorer');
  assert.deepEqual(w.asked, [], 'and not through the route');
});

test('no route given (the page does not reach it, or a signet key): the explorers are read and sent as before', async () => {
  opened.length = 0;
  const lm = makeCbtcLockMint({ priv: new Uint8Array(32).fill(5), pool: { commitXY: () => ({}) }, cbtcAsset: '0x' + '62'.repeat(32) });
  await lm.txKnown(tid(7)).catch(() => {});
  assert.ok(opened.some((o) => o.path === `/api/tx/${tid(7)}`), 'read from an explorer');
  const signet = makeCbtcLockMint({ priv: new Uint8Array(32).fill(5), pool: { commitXY: () => ({}) }, cbtcAsset: '0x' + '62'.repeat(32), hrp: 'tb', route: { read: () => { throw new Error('never'); }, broadcast: () => { throw new Error('never'); } } });
  opened.length = 0;
  await signet.txKnown(tid(8)).catch(() => {});
  assert.ok(opened.some((o) => o.path === `/api/tx/${tid(8)}`), 'a key that is not mainnet is not sent to the mainnet route');
});

let passed = 0;
for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
console.log(`\n${passed}/${tests.length} route checks passed`);
process.exit(process.exitCode || 0);
