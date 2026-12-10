// Which pool rate the wallet builds on (starfish-v2-wallet.js chainPool): a deposit takes the answer where a share is worth least; a send or an exit asks the
// endpoints to agree and refuses when they do not, so one endpoint that lies (low or high) cannot move the shares a spend is built from. Four stand-in endpoints,
// the real wasm terms, the real send/exit path with a stand-in wallet and node.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync, AssetTerms } from '../dapp/tacit_wallet_v2.js';
import { __test as T } from '../dapp/starfish-v2-wallet.js';

initSync({ module: readFileSync(new URL('../dapp/tacit_wallet_v2_bg.wasm', import.meta.url)) });

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const SHORT = `tacit2:${'ab'.repeat(32)}`;
const ID = 'cd'.repeat(32);
const CAP = 1_000_000_000n;
const POOL = 250_000_000n, SHARES = 240_000_000n;            // a pool that has gained: a share is worth more than 1 unit
const pair = (pool, shares) => `0x${word(pool)}${word(shares)}`;
const HONEST = pair(POOL, SHARES);
const BEHIND = pair(POOL * 998n / 1000n, SHARES);             // a block behind: 0.2% less in the pool
const LOW = pair(POOL / 2n, SHARES), HIGH = pair(POOL * 2n, SHARES);
const worthOf = (answer) => { const t = new AssetTerms(1, BigInt(`0x${answer.slice(2, 66)}`), BigInt(`0x${answer.slice(66, 130)}`)); return t.paidOut(1_000_000_000n); };
const honest = new AssetTerms(1, POOL, SHARES);
assert.ok(worthOf(LOW) < worthOf(HONEST) && worthOf(HONEST) < worthOf(HIGH));

const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
const calls = [];
globalThis.__tacitV2 = { node: 'http://127.0.0.1:1' };
const FEE_SHARES = honest.feeForTip(17_168n, true);
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url), method = init.method || 'GET';
  calls.push(`${method} ${u.pathname}`);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  if (u.pathname === '/fee') return ok({ assets: [{ asset: 1, least: '1000', tip: '17168', fee: String(FEE_SHARES), depositFee: String(honest.feeForTip(17_168n, false)), pool: String(POOL), shares: String(SHARES), cap: String(CAP) }] });
  if (u.pathname === '/state') return ok({ height: 3, pools: [{ asset: 1, pool: String(POOL), cap: String(CAP) }] });
  if (method === 'POST' && u.pathname === '/spend') return ok({ id: ID, status: 'queued', acceptedAt: 1 });
  if (u.pathname.startsWith('/receipt/')) return ok({ status: 'landed', height: 9 });
  return { ok: false, status: 404, json: async () => ({}) };
};
let answers = [HONEST, HONEST, HONEST, HONEST];
T.configure({
  owner: '0x' + '11'.repeat(20), chainId: 1,
  read: async (to, data) => (data.slice(2, 10) === '6cc6a48c' ? `0x${word(CAP)}` : pair(POOL, SHARES)),
  readEach: async () => answers,
});
const reset = () => { store.clear(); calls.length = 0; };
const got = async (direction, list) => { answers = list; return T.chainPool(1, direction).then((p) => ({ pool: p.pool, shares: p.shares }), (e) => ({ error: e.message, said: e.said })); };
const is = (r, answer) => r.pool === BigInt(`0x${answer.slice(2, 66)}`) && r.shares === BigInt(`0x${answer.slice(66, 130)}`);

// ---- a deposit: the lowest rate (a low endpoint only makes the deposit stale, which the contract refuses before it takes anything; a high one is ignored)
assert.ok(is(await got('deposit', [HONEST, HONEST, HONEST, HONEST]), HONEST), 'deposit, all four honest');
assert.ok(is(await got('deposit', [HONEST, LOW, HONEST, HONEST]), LOW), 'deposit, one low: the lowest (stale side)');
assert.ok(is(await got('deposit', [HONEST, HIGH, HONEST, HONEST]), HONEST), 'deposit, one high: not used');
assert.ok(is(await got('deposit', [HONEST, null, null, HONEST]), HONEST), 'deposit, only two answering');
assert.match((await got('deposit', [HONEST, null, null, null])).error, /Too few Ethereum endpoints/);
assert.ok(is(await got('deposit', [HONEST, BEHIND, HONEST, HONEST]), BEHIND), 'deposit, one a block behind: the lowest, as it always was');

// ---- a send or an exit: the answers must agree; the dearest of those that agree
for (const direction of ['spend']) {
  assert.ok(is(await got(direction, [HONEST, HONEST, HONEST, HONEST]), HONEST), 'all four honest');
  const low = await got(direction, [HONEST, LOW, HONEST, HONEST]);
  assert.match(low.error, /^The network endpoints disagree about the pool\. Try again in a minute\.$/, 'one low: refused'); assert.equal(low.said, true);
  assert.match((await got(direction, [HIGH, HONEST, HONEST, HONEST])).error, /disagree about the pool/, 'one high: refused');
  assert.ok(is(await got(direction, [HONEST, null, null, HONEST]), HONEST), 'only two answering and agreeing: used');
  assert.match((await got(direction, [HONEST, null, LOW, null])).error, /disagree about the pool/, 'only two answering and not agreeing: refused');
  assert.match((await got(direction, [HONEST, null, null, null])).error, /Too few Ethereum endpoints/, 'one answering: refused');
  assert.ok(is(await got(direction, [BEHIND, HONEST, BEHIND, HONEST]), HONEST), 'two behind by a block (0.2%): they agree, and the dearest (the fresh one) is used');
  // the edge of the tolerance: 50 bps apart agrees, a little more does not
  const at = (bps) => pair(POOL - POOL * bps / 10_000n, SHARES);
  assert.ok(!(await got(direction, [HONEST, at(30n)])).error, '0.3% apart agrees');
  assert.match((await got(direction, [HONEST, at(80n)])).error, /disagree/, '0.8% apart does not');
}

// ---- the real send and exit: the shares and the fee ceiling come from the rate the answers agree on, and a refused rate builds and posts nothing
const spentFor = () => ({ body: () => new Uint8Array(32).fill(7), payload: () => new Uint8Array(200).fill(1) });
let built = null;
const wallet = {
  shortAddress: () => SHORT, counters: () => [1n, 0], height: () => 3n,
  exit: (t, to, shares, fee) => { built = { kind: 'exit', shares, fee, rate: t.paidOut(1_000_000_000n) }; return spentFor(); },
  send: (t, to, shares, fee) => { built = { kind: 'send', shares, fee, rate: t.paidOut(1_000_000_000n) }; return spentFor(); },
};
const WHOLE = `tacit2:${'cd'.repeat(1254)}`, EXIT_TO = `0x${'22'.repeat(20)}`;
const amount = 400_000n;                                       // 0.004 ETH
const run = async (list, to) => {
  reset(); built = null; answers = list;
  const stages = [];
  const caught = await T.send(wallet, 1, amount, to, { confirm: async () => true, onStage: (s, i) => stages.push([s, i]) }).then(() => null, (e) => e);
  return { caught, stages, posted: calls.filter((c) => c === 'POST /spend').length };
};
const wantShares = honest.bought(amount, 0n);
for (const [name, to] of [['exit', EXIT_TO], ['send', WHOLE]]) {
  let r = await run([HONEST, HONEST, HONEST, HONEST], to);
  assert.equal(r.caught, null, `${name}: all four honest builds`);
  assert.equal(built.kind, name); assert.equal(built.shares, wantShares, `${name}: the shares are what the amount buys at the honest rate`);
  assert.equal(built.rate, honest.paidOut(1_000_000_000n)); assert.equal(r.posted, 1);
  const fee = r.stages.find(([s]) => s === 'fee')[1];
  assert.equal(fee.units, String(honest.paidOut(BigInt(fee.shares))), `${name}: the fee ceiling reads the same terms the shares were made from`);
  for (const [why, list] of [['one low', [HONEST, LOW, HONEST, HONEST]], ['one high', [HONEST, HIGH, HONEST, HONEST]]]) {
    r = await run(list, to);
    assert.match(r.caught?.message, /^The network endpoints disagree about the pool\. Try again in a minute\.$/, `${name}, ${why}: refused in plain words`);
    assert.equal(r.caught.said, true);
    assert.equal(built, null, `${name}, ${why}: nothing was proven`);
    assert.equal(r.posted, 0, `${name}, ${why}: nothing was posted`);
  }
  r = await run([HONEST, null, null, HONEST], to);
  assert.equal(r.caught, null, `${name}: only two answering and agreeing builds`); assert.equal(built.shares, wantShares);
  r = await run([HONEST, null, LOW, null], to);
  assert.match(r.caught?.message, /disagree about the pool/, `${name}: only two answering, one low: refused`); assert.equal(built, null);
}
// the old rule (the lowest answer for everything) would have built a send on the low endpoint's rate: about twice the shares for the same amount
{
  const lowTerms = new AssetTerms(1, POOL / 2n, SHARES);
  assert.ok(lowTerms.bought(amount, 0n) > wantShares * 3n / 2n, 'the shares the lying endpoint would have taken');
}
console.log('starfish v2 pool rate: ok');
