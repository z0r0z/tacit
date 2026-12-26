// A deposit made on Ethereum that no block took stays with the contract until it is taken back, and the take-back needs the deposit's own numbers. A browser
// that lost its record of one finds them again from the contract's `Deposited` events (heldDeposits) and sends `reclaim` (takeBackDeposit). No network; no key.
//   node --test tests/starfish-held-deposits.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
(globalThis.__tacitV2 ||= {}).routeFetch = async () => ({ ok: false, status: 404, json: async () => ({}) });
const wm = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');
const T = wm.__test;
const w = (v) => (typeof v === 'bigint' || typeof v === 'number' ? BigInt(v).toString(16) : String(v).replace(/^0x/, '')).padStart(64, '0');

const CORE = '0x' + 'aa'.repeat(20), ME = '0x' + 'bb'.repeat(20), ZAP = '0x' + '2a'.repeat(20), OTHER = '0x' + 'cc'.repeat(20);
const TOPIC = '0x6d416aa11f7b944874fb73a05959b85779562f9bec1bcfe93dfa8ad5ad743c37';
const NOW = Math.floor(Date.now() / 1000), WEEK = 7 * 24 * 3600;
// the chain: deposits by key, each { held, madeAt, stale }
const deposits = new Map();
const keyOf = (asset, shares, amount, body, refund) => w(asset).slice(-2) + w(shares).slice(-12) + w(amount).slice(-12) + w(body).slice(-8) + refund.slice(-30);
const log = (asset, shares, amount, body, refund, from, state) => {
  deposits.set(keyOf(asset, shares, amount, body, refund).padStart(64, '0'), { ...state, asset, shares, amount });
  return { topics: [TOPIC, '0x' + w(asset), '0x' + w(from)], data: '0x' + w(shares) + w(amount) + w(body) + w(refund) };
};
let logs = [], refuse = null, sent = [], asked = [], logFilter = null;
const answer = (to, data) => {
  const d = String(data).replace(/^0x/, ''), sel = d.slice(0, 8), a = (n) => d.slice(8 + 64 * n, 72 + 64 * n);
  asked.push(sel);
  if (sel === '0aea3f4f') return '0x' + keyOf(BigInt('0x' + a(0)), BigInt('0x' + a(1)), BigInt('0x' + a(2)), '0x' + a(3), '0x' + a(4).slice(24)).padStart(64, '0');   // depositKey
  if (sel === '1808eeb8') { const x = deposits.get(a(0)); return '0x' + (x?.held ? w(ME) + w(x.madeAt) : w(0) + w(0)) + w(0); }                                           // pending(key)
  if (sel === '4e03f8ed') { const x = [...deposits.values()].find((y) => w(y.asset) === a(0) && w(y.shares) === a(1) && w(y.amount) === a(2)); return '0x' + w(x?.stale ? 1 : 0); }   // stale
  if (sel === '1daa57fb') { if (refuse) throw refuse; return '0x'; }                                                                                                      // reclaim, asked first
  return '0x' + w(0);
};
wm.configureV2Wallet({
  chainId: 1, staleReclaim: true, pollMs: 1, contracts: { chain: CORE },
  read: async (to, data) => answer(to, data), readEach: async (to, data) => [answer(to, data), answer(to, data)],
  getLogs: async (f) => { logFilter = f; return logs; },
  sendTx: async (tx) => { sent.push(tx); return '0x' + String(sent.length).padStart(64, '0'); },
  txStatus: async () => 'mined',
});

test('deposits still held that name the address (as refund, or as sender) are found from the events; taken or returned ones, and other people\'s, are not', async () => {
  logs = [
    log(1, 1000, 1010, '0x' + '01'.repeat(32), ME, ME, { held: true, madeAt: NOW - 3600 }),            // mine, made an hour ago: a block may still take it
    log(3, 2000, 2020, '0x' + '02'.repeat(32), ME, ZAP, { held: true, madeAt: NOW - WEEK - 60 }),      // paid through a zap, refund to me, a week old
    log(1, 3000, 3030, '0x' + '03'.repeat(32), ME, ME, { held: false, madeAt: 0 }),                    // a block took it (or it went back)
    log(1, 4000, 4040, '0x' + '04'.repeat(32), OTHER, OTHER, { held: true, madeAt: NOW - 60 }),        // someone else's
    log(4, 5000, 5050, '0x' + '05'.repeat(32), ME, ME, { held: true, madeAt: NOW - 60, stale: true }), // the rate moved past it: no block can take it
  ];
  const found = await T.heldDeposits(ME.toUpperCase().replace('0X', '0x'));
  assert.equal(logFilter.address, CORE);
  assert.deepEqual(logFilter.topics, [TOPIC]);
  assert.deepEqual(found.map((r) => [Number(BigInt(r.asset)), r.shares, r.amount, r.body, r.refund, r.now]), [
    [1, '1000', '1010', '0x' + '01'.repeat(32), ME, false],
    [3, '2000', '2020', '0x' + '02'.repeat(32), ME, true],
    [4, '5000', '5050', '0x' + '05'.repeat(32), ME, true],
  ]);
  assert.equal(found[0].reclaimAt, NOW - 3600 + WEEK, 'one a block may still take says from when it can be taken back');
  await assert.rejects(T.heldDeposits('pay.wei'), /Enter an Ethereum \(0x\) address/);
});

test('taking one back sends reclaim with the deposit\'s own numbers, after asking Ethereum whether it would go', async () => {
  const [, old] = await T.heldDeposits(ME);
  sent = [];
  const r = await T.takeBackDeposit(old);
  assert.deepEqual(sent.map((t) => [t.to, t.data, t.value]), [[CORE, '0x1daa57fb' + w(3) + w(2000) + w(2020) + '02'.repeat(32) + w(ME), 0n]]);
  assert.deepEqual([r.outcome, r.asset, r.amount, r.refund], ['mined', 3, '2020', ME]);
});

test('one the contract would not give back yet is not sent, and the reader is told why', async () => {
  const [young] = await T.heldDeposits(ME);
  sent = [];
  refuse = Object.assign(new Error('execution reverted'), { data: '0x6fed7d85' });
  await assert.rejects(T.takeBackDeposit(young), /does not give this deposit back yet: a block may still take it\. Nothing was sent/);
  refuse = Object.assign(new Error('execution reverted'), { data: '0x3c8046cf' });
  await assert.rejects(T.takeBackDeposit(young), /waiting for a block.*Nothing was sent/);
  refuse = new Error('fetch failed');
  await assert.rejects(T.takeBackDeposit(young), /Ethereum did not answer, so nothing was sent/);
  refuse = null;
  assert.equal(sent.length, 0);
});

test('endpoints that disagree about a deposit stop the search: nothing is shown on one endpoint\'s word', async () => {
  wm.configureV2Wallet({ readEach: async (to, data) => (String(data).startsWith('0x1808eeb8') ? ['0x' + w(ME) + w(NOW) + w(0), '0x' + w(0) + w(0) + w(0)] : [answer(to, data), answer(to, data)]) });
  logs = [log(1, 7000, 7070, '0x' + '07'.repeat(32), ME, ME, { held: true, madeAt: NOW - 60 })];
  await assert.rejects(T.heldDeposits(ME), /did not agree about a deposit/);
});
