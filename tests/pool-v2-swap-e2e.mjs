// ETH <-> BTC on pool v2 end to end: real contracts on anvil, a real Bitcoin Core regtest node, the relayer, the swap provider and
// the page's swap client. See pool-v2-swap-stack.mjs for the three environment variables. `node tests/pool-v2-swap-e2e.mjs [part...]`
import assert from 'node:assert/strict';
import { startStack, missing, UNIT } from './pool-v2-swap-stack.mjs';
import { ASSET } from '../dapp/pool-v2/model.js';
import { STATE, stateOf, readLocks, ESCROW, claimCall } from '../dapp/pool-v2/escrow.js';
import { word, escrowTerms } from '../dapp/pool-v2/abi.js';

if (missing().length) { console.log(`skip: set ${missing().join(', ')}`); process.exit(0); }
const only = process.argv.slice(2);
const ETH = ASSET.ETH;
const S = await startStack();
let passed = 0;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };
const P = await S.provider();
const key = (n) => new Uint8Array(32).fill(n);
const make = (n, extra = {}) => S.person({ root: key(n), btcKey: key(n + 100), providerUrl: P.url, ...extra });
const one = async (p, id) => (await p.client.records()).find((r) => r.id === id);
/** One pass of the provider and the person, then the record. */
const turn = async (p, id, { provider = true } = {}) => {
  if (provider) await P.service.tick();
  await p.client.pump();
  const r = await one(p, id);
  if (process.env.SWAP_TRACE) console.log('  ', r.status, r.note ?? '', r.error ?? '');
  return r;
};
/** Passes until the person's record says `want`, mining as asked. */
async function until(p, id, want, { provider = true, btcBlocks = 1, eth = true, max = 12 } = {}) {
  let r;
  for (let i = 0; i < max; i++) {
    r = await turn(p, id, { provider });
    if ([].concat(want).includes(r.status)) return r;
    if (btcBlocks) await S.btc.mine(btcBlocks);
    if (eth) await S.finalize();
  }
  assert.fail(`${id} never reached ${want}: ${r.status} ${r.note ?? ''} ${r.error ?? ''}; provider ${JSON.stringify(await P.service.status(r.lockId ?? id.slice(2) + '-0').catch(() => null))}`);
}
const lockOf = async (lockId) => (await readLocks(S.rpc, S.escrow, S.deployBlock)).find((l) => l.lockId === lockId);
const sats = async (chain) => (await chain.satsCoins()).coins.reduce((a, c) => a + c.value, 0);
/** A person with sats, and `eth` pool units if asked. */
async function fund(p, { btc = 2_000_000, eth = 0n } = {}) {
  await S.btc.pay(p.btc.address, btc);
  await p.wallet.sync();
  if (eth) { const c = p.wallet.shieldCall(ETH, eth, UNIT); await S.send(S.accounts[1], c.to, c.data, c.value); await p.wallet.sync(); }
  return p;
}
const part = async (name, f) => {
  if (only.length && !only.includes(name)) return;
  console.log(`# ${name}`);
  await f();
};

try {
  await part('b2e', async () => {
    const a = await fund(make(1));
    const q = await a.client.quote({ dir: 'b2e', sats: 500_000 });
    const before = await sats(P.btc);
    const { id } = await a.client.startB2e(q);
    let r = await turn(a, id);
    assert.equal(r.status, 'confirming-btc');
    await S.btc.mine(2);
    r = await turn(a, id);
    r = await turn(a, id);
    assert.equal(r.status, 'eth-locked', `${r.status} ${r.note} ${r.error}`);
    assert.match(r.note, /not final/);
    ok('b2e: the person does not publish t while the ETH lock is not final');
    await S.finalize();
    r = await until(a, id, 'done', { btcBlocks: 0 });
    await a.wallet.sync();
    assert.equal(a.wallet.balance(ETH), q.units);
    ok(`b2e: ${q.sats} sats became ${q.units} units of private ETH`);
    const lock = await lockOf(r.lockId);
    const logs = await S.rpc('eth_getLogs', [{ address: S.escrow, fromBlock: '0x' + BigInt(S.deployBlock).toString(16), toBlock: 'latest', topics: [ESCROW.Claimed, lock.lockId] }]);
    const tx = await S.rpc('eth_getTransactionByHash', [logs[0].transactionHash]);
    assert.equal(tx.from.toLowerCase(), a.client.gasAddressOf(r));
    assert.equal(tx.from.toLowerCase(), lock.terms.claimFallback);
    assert.ok(!S.accounts.map((x) => x.toLowerCase()).includes(tx.from.toLowerCase()));
    ok("b2e: the claim is sent by the swap's own gas key, funded by the provider, and by no account of the person's");
    for (let i = 0; i < 4; i++) { await P.service.tick(); await S.btc.mine(1); }
    assert.equal((await P.service.status(`${r.txid}-0`)).state, 'done');
    assert.ok((await sats(P.btc)) > before + 498_000);
    ok('b2e: the provider takes the sats with t');
  });

  await part('e2b', async () => {
    const b = await fund(make(2), { btc: 100_000, eth: 30_000_000n });
    const q = await b.client.quote({ dir: 'e2b', units: 15_000_000n });
    const before = await sats(b.btc), had = b.wallet.balance(ETH);
    const started = await b.client.startE2b(q);
    const st = await started.settled({ everyMs: 300, timeoutMs: 120_000 });
    assert.equal(st.state, 'landed', JSON.stringify(st));
    ok('e2b: the ETH lock goes through the relayer, from the private balance');
    let r = await until(b, started.id, ['confirming-btc', 'eth-locked'], { eth: false, btcBlocks: 0 });
    await S.btc.mine(3);
    r = await turn(b, started.id);
    assert.equal(r.status, 'matched', `${r.status} ${r.note}`);
    assert.match(r.note, /not signing: the ETH lock is not final/);
    ok('e2b: the provider gives no half signature while the ETH lock is not final');
    await S.finalize();
    r = await until(b, started.id, 'done', { eth: false });
    for (let i = 0; i < 3; i++) await P.service.tick();
    assert.equal((await P.service.status(r.lockId)).state, 'done');
    assert.equal(await stateOf(S.rpc, S.escrow, r.lockId), STATE.Done);
    assert.ok((await sats(b.btc)) - before >= Number(q.sats) - 1000);
    await b.wallet.sync();
    assert.ok(b.wallet.balance(ETH) <= had - q.units);
    ok(`e2b: ${q.units} units of private ETH became ${q.sats} sats, and the provider claimed the ETH with t read from the claim`);
  });

  // ── a reload, or a second device: nothing but the key ──
  await part('recover', async () => {
    const a = await fund(make(3));
    const q = await a.client.quote({ dir: 'b2e', sats: 400_000 });
    const { id } = await a.client.startB2e(q);
    await S.btc.mine(2); await P.service.tick(); await P.service.tick(); await S.finalize();
    const again = make(3); // same key, empty storage
    assert.equal((await again.client.records()).length, 0);
    assert.equal(await again.client.recover(), 1);
    await until(again, id, 'done', { btcBlocks: 0 });
    await again.wallet.sync();
    assert.equal(again.wallet.balance(ETH), q.units);
    ok('recover: a BTC -> ETH swap is found from the key alone and claimed on another device');

    const b = await fund(make(4), { eth: 30_000_000n });
    const q2 = await b.client.quote({ dir: 'e2b', units: 10_000_000n });
    const s = await b.client.startE2b(q2);
    await s.settled({ everyMs: 300, timeoutMs: 120_000 });
    const c = make(4);
    assert.equal(await c.client.recover() >= 1, true);
    assert.ok((await one(c, s.id)), 'the ETH lock is found again');
    ok('recover: an ETH -> BTC lock is found from the key alone');
    await b.client.pump(); // the first device tells the provider
    await S.finalize();
    await c.client.recover();
    await until(c, s.id, 'done', { eth: false });
    ok('recover: and the other device completes it');
  });

  // ── a provider that disappears ──
  await part('provider-gone', async () => {
    // before it locks anything: the sats come back by the timelock
    const a = await fund(make(5));
    const q = await a.client.quote({ dir: 'b2e', sats: 300_000 });
    const before = await sats(a.btc);
    const { id } = await a.client.startB2e(q);
    await S.btc.mine(1);
    let r = await turn(a, id, { provider: false });
    await S.btc.mine(142);
    r = await turn(a, id, { provider: false });
    assert.notEqual(r.status, 'refunding', 'one block early the refund is not sent');
    await S.btc.mine(1);
    r = await until(a, id, 'refunded', { provider: false, eth: false });
    assert.ok((await sats(a.btc)) > before - 3000, `${await sats(a.btc)} of ${before}`);
    ok('provider gone before the ETH lock: the Bitcoin refund is sent at the block it can be mined, not before');
    // the provider comes back: nothing to do
    await P.service.tick();
    assert.equal((await P.service.status(`${r.txid}-0`)).state, 'dropped');

    // after it locked ETH and before it put the gas there: gas from the private balance
    const b = await fund(make(6), { eth: 10_000_000n });
    const q2 = await b.client.quote({ dir: 'b2e', sats: 300_000 });
    const s = await b.client.startB2e(q2);
    await S.btc.mine(2); await P.service.tick(); // locks ETH; no second pass, so no gas
    await S.finalize();
    let r2 = await turn(b, s.id, { provider: false });
    assert.equal(r2.status, 'eth-locked', `the provider's gas is waited for first: ${r2.status} ${r2.error}`);
    await S.advance(150);
    r2 = await turn(b, s.id, { provider: false });
    assert.equal(r2.status, 'need-gas', `${r2.status} ${r2.note} ${r2.error}`);
    assert.equal(await S.balanceOf(r2.needGas.address), 0n);
    ok('provider gone after its ETH lock: the person is told the gas key needs ETH, and t stays unsent');
    const g = await b.client.fundGas(s.id);
    assert.equal((await g.settled({ everyMs: 300, timeoutMs: 120_000 })).state, 'landed');
    r2 = await until(b, s.id, 'done', { provider: false, btcBlocks: 0 });
    await b.wallet.sync();
    assert.ok(b.wallet.balance(ETH) > q2.units);
    ok('provider gone: gas is paid from the private balance through the relayer and the claim goes through');

    // e2b: it never locks sats
    const c = await fund(make(8), { eth: 30_000_000n });
    const q3 = await c.client.quote({ dir: 'e2b', units: 12_000_000n });
    const t = await c.client.startE2b(q3);
    await t.settled({ everyMs: 300, timeoutMs: 120_000 });
    let r3 = await turn(c, t.id, { provider: false });
    assert.equal(r3.status, 'waiting-provider', `${r3.status} ${r3.error}`);
    const left = r3.deadline - S.now();
    await S.advance(left - 30);
    r3 = await turn(c, t.id, { provider: false });
    assert.equal(await stateOf(S.rpc, S.escrow, r3.lockId), STATE.Locked);
    await S.advance(60);
    r3 = await turn(c, t.id, { provider: false });
    assert.equal(r3.status, 'need-gas', `${r3.status} ${r3.error}`);
    await (await c.client.fundGas(t.id)).settled({ everyMs: 300, timeoutMs: 120_000 });
    r3 = await until(c, t.id, 'refunded', { provider: false, btcBlocks: 0 });
    await c.wallet.sync();
    // (on the fork the two relayed spends pay DualMode gas out of the same balance)
    assert.ok(c.wallet.balance(ETH) > (S.fork ? 28_000_000n : 29_000_000n), String(c.wallet.balance(ETH)));
    ok('provider gone in ETH -> BTC: after the deadline the ETH returns to the private balance');
  });

  // ── a person who disappears ──
  await part('user-gone', async () => {
    const a = await fund(make(9));
    const q = await a.client.quote({ dir: 'b2e', sats: 300_000 });
    const { id } = await a.client.startB2e(q);
    const bid = id.slice(2) + '-0';
    await S.btc.mine(2);
    for (let i = 0; i < 3; i++) await P.service.tick();
    await P.wallet.sync();
    const free = P.wallet.balance(ETH);
    assert.equal((await P.service.status(bid)).state, 'locked');
    const lockId = (await P.service.status(bid)).lockId;
    const lock = await lockOf(lockId);
    await S.advance(lock.terms.deadline - S.now() - 5);
    await P.service.tick();
    assert.equal(await stateOf(S.rpc, S.escrow, lockId), STATE.Locked, 'no refund at or before the deadline');
    await S.advance(30);
    await P.service.tick(); await P.service.tick();
    assert.equal(await stateOf(S.rpc, S.escrow, lockId), STATE.Done);
    assert.equal((await P.service.status(bid)).state, 'refunded');
    await P.wallet.sync();
    assert.equal(P.wallet.balance(ETH), free + q.units);
    ok('person gone in BTC -> ETH: the provider has its ETH back right after the deadline');
    // and the person, back much later, still has their sats to take
    const back = make(9);
    await back.client.recover();
    await S.btc.mine(145);
    await until(back, id, 'refunded', { provider: false, eth: false });
    ok('person back later: recovered from the key and the sats refunded');

    const c = await fund(make(10), { eth: 30_000_000n });
    const q2 = await c.client.quote({ dir: 'e2b', units: 12_000_000n });
    const s = await c.client.startE2b(q2);
    await s.settled({ everyMs: 300, timeoutMs: 120_000 });
    await c.client.pump(); // tells the provider, then the person is gone
    await P.service.tick();
    const lockId2 = (await one(c, s.id)).lockId;
    assert.ok((await P.service.status(lockId2)).btc, JSON.stringify(await P.service.status(lockId2)));
    const psats = await sats(P.btc);
    await S.btc.mine(71);
    await P.service.tick();
    assert.equal((await P.service.status(lockId2)).refunding, undefined);
    await S.btc.mine(1);
    for (let i = 0; i < 4; i++) { await P.service.tick(); await S.btc.mine(1); }
    assert.equal((await P.service.status(lockId2)).state, 'refunded');
    assert.ok((await sats(P.btc)) > psats);
    ok('person gone in ETH -> BTC: the provider takes its sats back after its timelock');
    const back2 = make(10);
    await back2.client.recover();
    await S.advance(37 * 3600);
    let r = await turn(back2, s.id, { provider: false });
    // the provider pays the gas of a refund it is asked for, since a refund needs no secret
    if (r.status === 'need-gas') r = await until(back2, s.id, 'refunded', { btcBlocks: 0 });
    assert.equal(await stateOf(S.rpc, S.escrow, lockId2), STATE.Done);
    ok('person back later: the ETH is refunded to their private balance');
  });

  // ── things that must be refused, and a claim someone else races ──
  await part('refusals', async () => {
    const a = await fund(make(11));
    await assert.rejects(a.client.quote({ dir: 'e2b', units: 25_000_001n }), /at most 0\.25 ETH/);
    await assert.rejects(a.client.quote({ dir: 'b2e', sats: 900_000 }), /at most 0\.25 ETH|more than this provider/);
    ok('the page takes at most 0.25 ETH a swap, both ways');

    // a lock on other terms is never claimed
    const q = await a.client.quote({ dir: 'b2e', sats: 300_000 });
    const { id } = await a.client.startB2e({ ...q, units: q.units + 1n });
    await S.btc.mine(2); await P.service.tick(); await P.service.tick(); await S.finalize();
    let r = await turn(a, id);
    assert.ok(['waiting-provider', 'need-gas', 'eth-locked'].includes(r.status), r.status);
    assert.equal(r.revealed, undefined);
    assert.equal(r.lockId, undefined);
    ok('a lock of another amount than agreed is not claimed: t stays on the device');

    // less than 1,800 s left: not claimed
    const b = await fund(make(12));
    const q2 = await b.client.quote({ dir: 'b2e', sats: 300_000 });
    const s = await b.client.startB2e(q2);
    await S.btc.mine(2); await P.service.tick(); await P.service.tick();
    const lockId = (await P.service.status(s.id.slice(2) + '-0')).lockId;
    const lock = await lockOf(lockId);
    await S.finalize();
    await S.advance(lock.terms.deadline - S.now() - 1790);
    r = await turn(b, s.id, { provider: false });
    assert.equal(r.status, 'too-late', `${r.status} ${r.note} ${r.error}`);
    assert.equal(r.revealed, undefined);
    ok('with under 1,800 s left the claim is not sent');

    // ETH -> BTC: a Bitcoin lock whose refund is too near is not claimed, so t is not published into a race
    const d = await fund(make(14), { eth: 30_000_000n });
    const q4 = await d.client.quote({ dir: 'e2b', units: 10_000_000n });
    const v = await d.client.startE2b(q4);
    await v.settled({ everyMs: 300, timeoutMs: 120_000 });
    await d.client.pump(); await P.service.tick();
    await S.btc.mine(1);
    const vid = (await one(d, v.id)).lockId;
    const btcTx = (await P.service.status(vid)).btc.txid;
    const mined = (await S.btc.call('getrawtransaction', [btcTx, true])).confirmations;
    await S.btc.mine(72 - 23 - (mined - 1) - 1); // 23 blocks left before the provider's refund: under 7,200 s at 300 s a block
    await S.finalize();
    const r4 = await turn(d, v.id, { provider: false });
    assert.equal(r4.status, 'eth-locked', `${r4.status} ${r4.note} ${r4.error}`);
    assert.match(r4.note, /refund could be mined before this claim/);
    assert.equal(r4.btcClaim, undefined);
    ok('ETH -> BTC: with 23 blocks left on the provider’s refund the person does not claim');

    // someone claims first with a memo that fails: the funds are owed to the person, who settles them
    const c = await fund(make(13));
    const q3 = await c.client.quote({ dir: 'b2e', sats: 300_000 });
    const u = await c.client.startB2e(q3);
    await S.btc.mine(2); await P.service.tick(); await P.service.tick();
    const l3 = await lockOf((await P.service.status(u.id.slice(2) + '-0')).lockId);
    const t = c.wallet.swapSecrets().b2e(Uint8Array.from((await one(c, u.id)).nonce.match(/../g).map((x) => parseInt(x, 16)))).t;
    const data = '0x' + ESCROW.claim + word(l3.nf0) + escrowTerms(l3.terms) + word(t) + word(15 * 32) + word(1) + 'ff'.padEnd(64, '0');
    await S.send(S.accounts[2], S.escrow, data);
    assert.equal(await stateOf(S.rpc, S.escrow, l3.lockId), STATE.ClaimOwed);
    await S.finalize();
    let r3 = await turn(c, u.id, { provider: false });
    if (r3.status === 'need-gas') await S.send(S.accounts[3], r3.needGas.address, '0x', 10n ** 16n);
    await until(c, u.id, 'done', { btcBlocks: 0 });
    await c.wallet.sync();
    assert.equal(c.wallet.balance(ETH), q3.units);
    ok('a claim raced with a bad memo leaves the funds owed to the person, and the page settles them to their note');
  });

  console.log(`\n${passed} passed`);
} finally {
  P.stop();
  await S.stop();
}
process.exit(0);
