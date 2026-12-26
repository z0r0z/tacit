#!/usr/bin/env node
// The stuck TAC loop's way home through ETH (fastbridge-lp/lib/stuck-eth.mjs) over the real pair client, locks and provider service, in the simulated Bitcoin and
// pool of tests/lib/pair-world.mjs. The pool's private swap is a stand-in here (its price and its one-spend rule), as is the relay. Run: node tests/fastbridge-lp-stuck-eth.test.mjs
import assert from 'node:assert/strict';
import { makeEthRoute, openEthRoute, minTacFor } from '../fastbridge-lp/lib/stuck-eth.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeBoard } from '../dapp/fastbridge-board.js';
import { makeMailboxServer, makeAdPublisher, gatewayOf } from '../dapp/fastbridge-mailbox.js';
import { signSchnorr } from '../dapp/bulletproofs.js';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { makeBoardHandler } from '../fastbridge-lp/lib/board-http.mjs';
import { pairWorld } from './lib/pair-world.mjs';
import { ASSET } from './lib/chain-sim.mjs';
const TAC = 'ab'.repeat(32), ONE = 10n ** 8n, lc = (h) => String(h).replace(/^0x/, '').toLowerCase();
let passed = 0, failed = 0;
const test = async (name, fn) => { const t = performance.now(); try { await fn(); passed++; console.log(`  ok - ${name} (${((performance.now() - t) / 1000).toFixed(1)}s)`); } catch (e) { failed++; process.exitCode = 1; console.log(`  FAIL - ${name}\n${e.stack}`); } };

async function setup({ ceiling = 3100, unitsPerTac = 100_000n, fund = true, ...o } = {}) {
  const w = pairWorld({ userSats: 200_000, ...o }); await w.ready();
  if (fund) w.lEvm.fund(w.fwd.quoter.price(100_000n).evmAmount, 'inv0');
  const pool = { unitsPerTac, fee: 1000n, spent: new Set(), routes: [], fail: null, hide: false };
  const notes = async () => (pool.hide ? [] : (await w.pair.records()).filter((r) => r.state === 'done').map((r) => ({ value: r.get, nullifier: '0x' + r.id.slice(0, 64) })).filter((n) => !pool.spent.has(n.nullifier)));
  const out = (a, fee) => ((BigInt(a) - fee) * ONE) / pool.unitsPerTac;
  const ux = {
    quoteOpFee: async (t, k) => { assert.deepEqual([t, k], ['cETH', 'route']); return pool.fee; },
    quoteRoute: async ({ asset0, amountIn, path, fee }) => { assert.equal(lc(asset0), lc(ASSET)); assert.equal(lc(path[0].assetNext), TAC); return { amountOut: out(amountIn, fee) }; },
    balance: async () => ({ byAsset: { [`0x${lc(ASSET)}`]: { notes: [{ value: '5', nullifier: '0xother' }, ...(await notes())] } } }),
    route: async (a) => { if (pool.fail === 'before') { pool.fail = null; throw new Error('relay down'); } assert.ok(!pool.spent.has(a.inNote.nullifier), 'a note spent twice'); const got = out(a.amountIn, a.fee); assert.ok(got >= a.minOut, 'minOut'); pool.spent.add(a.inNote.nullifier); pool.routes.push(a); if (pool.fail === 'after') { pool.fail = null; throw new Error('the wait ran out'); } return { amountOut: got }; },
  };
  const mk = () => makeEthRoute({ ux, key: new Uint8Array(32).fill(1), pair: w.pair, records: w.mems.get('fwd') || { list: async () => [] }, ceiling, tac: TAC, eth: ASSET });
  return { w, pool, mk };
}
const tick = async (w, n = 1) => { for (let i = 0; i < n; i++) { await w.step(); w.clock.advance(60); if (i % 10 === 9) w.btc.mine(1, { advance: false }); } };
async function finish({ w, mk }, e, max = 900, each = () => {}) {
  let r, saves = 0;
  for (let i = 0; i < max; i++) { try { r = await mk().step(e, async () => { saves++; }); } catch (x) { r = { state: 'error', why: x.message }; } each(r, i); if (!['working', 'error', 'held'].includes(r.state)) return { ...r, saves }; await tick(w, 10); }
  return { ...r, saves };
}
const begin = async (x, most = 100_000) => { const s = x.mk(), q = await s.quote(most), at = x.w.clock.now(); return { q, e: { at, id: await s.start(q), sats: q.sats, cost: q.cost } }; };

await test('the whole way: sats locked, ETH claimed, swapped once for TAC at no less than the ceiling allows', async () => {
  const x = await setup(), { q, e } = await begin(x);
  assert.equal(q.sats, 100_000); assert.ok(q.cost > q.sats, 'the network fee is counted');
  const r = await finish(x, e); assert.equal(r.state, 'home'); assert.equal(x.pool.routes.length, 1); assert.equal(x.pool.routes[0].minOut, minTacFor(e.cost, 3100)); assert.equal(r.tac, String(q.tac)); assert.equal(r.saves, 2, 'the note and the expected TAC are kept first');
  assert.equal(x.w.btc.broadcasts.length, 2, 'the lock, and the provider\'s take');
});
await test('a start cut short is found by its record; with none, nothing was sent', async () => {
  const x = await setup(); assert.equal(await x.mk().find(0), null);
  const { e } = await begin(x); assert.equal(await x.mk().find(e.at), e.id); assert.equal(await x.mk().find(e.at + 1e6), null);
});
await test('the answer to the swap is lost after it went through: it is not sent again, and is counted', async () => {
  const x = await setup(); x.pool.fail = 'after'; const { e } = await begin(x), r = await finish(x, e);
  assert.equal(r.state, 'home'); assert.equal(x.pool.routes.length, 1); assert.equal(r.tac, e.out);
});
await test('the relay is down: tried again, sent once', async () => {
  const x = await setup(); x.pool.fail = 'before'; const { e } = await begin(x), r = await finish(x, e); assert.equal(r.state, 'home'); assert.equal(x.pool.routes.length, 1);
});
await test('TAC rose past the ceiling meanwhile: the ETH waits, and goes when the price is back', async () => {
  const x = await setup(), { e } = await begin(x); x.pool.unitsPerTac = 200_000n; let held = 0;
  const r = await finish(x, e, 900, (s) => { if (s.state === 'held' && ++held === 5) x.pool.unitsPerTac = 100_000n; });
  assert.equal(r.state, 'home'); assert.equal(held, 5); assert.equal(x.pool.routes.length, 1);
});
await test('the ETH note is gone and nothing here sent it: said, not counted', async () => {
  const x = await setup(), { e } = await begin(x); x.pool.unitsPerTac = 200_000n;
  const r = await finish(x, e, 900, (s) => { if (s.state === 'held') x.pool.hide = true; }); assert.equal(r.state, 'lost'); assert.equal(x.pool.routes.length, 0);
});
await test('the provider never locks its ETH: the timelock returns the sats', async () => {
  const x = await setup(), { e } = await begin(x); x.w.up.lp = false;
  const r = await finish(x, e, 400); assert.equal(r.state, 'back', r.why); assert.equal(x.pool.routes.length, 0);
});
await test('a provider far under the market, or none, starts nothing', async () => {
  const bad = await setup({ providerMarket: 33 }); await assert.rejects(() => bad.mk().quote(100_000), /under the market/);
  const x = await setup(); assert.equal(await x.mk().quote(1000), null, 'under the least'); const big = await x.mk().quote(50_000_000).catch((e) => e); assert.ok(big === null || big instanceof Error || big.sats <= 10_000_000);
  const none = await setup({ userSats: 60_000 }), q = await none.mk().quote(100_000); await assert.rejects(() => none.mk().start(q), /plain confirmed/);
});
// As server.mjs opens it: the provider is found by its signed ad, every call goes sealed through a board, and the swap is kept in files
await test('over a real board, from the loop\'s own coins only, carried on by a new process at every step', async () => {
  const { w } = await setup({ userSats: [200_000, 300_000] }), now = w.clock.now, dir = mkdtempSync(join(tmpdir(), 'stuck-eth-')), at = 'https://board.test';
  const board = makeBoard({ now }), handle = makeBoardHandler(board, { now }), lp = w.lW.wallet, keys = gatewayOf(lp.priv), claimPub = bytesToHex(lp.pub);
  const mail = makeMailboxServer({ board, keys, handle: w.fwd.handle, signReply: (d) => signSchnorr(d, lp.priv), now }), ads = makeAdPublisher({ board, handle: w.fwd.handle, claimPriv: lp.priv, claimPub, keys, now });
  const pump = mail.pump; assert.equal(typeof pump, 'function', Object.keys(mail).join()); await ads.publish();
  const fetchImpl = async (u, o = {}) => { assert.ok(String(u).startsWith(at), `asked ${u}`); const r = await handle({ method: o.method || 'GET', path: String(u).slice(at.length), body: o.body ? JSON.parse(o.body) : undefined }); if ((o.method || 'GET') === 'POST') await pump(); return { ok: r.status < 300, status: r.status, json: async () => r.body }; };
  // the address has two coins; one came from a sale of the loop, the other is the provider's and is never touched
  const [theirs, mine] = [...w.uCoins].sort((a, b) => b.value - a.value); let whole = 0;
  const btc = Object.create(w.uBtc, { coinsIn: { value: async (t) => (t === mine.txid && !w.btc.spends.has(`${mine.txid}:0`) ? [mine] : []) }, satsCoins: { value: async () => { whole++; return { coins: [theirs, mine], pending: 0 }; } } });
  const pool = { spent: new Set(), n: 0 }, done = [];
  const ux = { quoteOpFee: async () => 1000n, quoteRoute: async ({ amountIn, fee }) => ({ amountOut: ((BigInt(amountIn) - fee) * ONE) / 100_000n }), balance: async () => ({ byAsset: { [`0x${lc(ASSET)}`]: { notes: done.filter((n) => !pool.spent.has(n.nullifier)) } } }), route: async (a) => { pool.n++; pool.spent.add(a.inNote.nullifier); return { amountOut: a.minOut }; } };
  const mk = (held = []) => openEthRoute({ C: { boards: [at, 'https://board.down'], evmAsset: TAC }, ux, key: new Uint8Array(32).fill(1), btc, evm: w.uEvmCtx, seed: w.uKeys.seed, feed: w.clientFeed, data: dir, dry: false, ceiling: 3100, held: () => held, paid: () => [mine.txid], eth: ASSET, fetchImpl: async (u, o) => { if (String(u).startsWith('https://board.down')) throw new Error('down'); return fetchImpl(u, o); }, now });
  try {
    await assert.rejects(async () => { const r = mk([{ txid: mine.txid, vout: 0 }, { txid: theirs.txid, vout: 0 }]); return r.start(await r.quote(100_000)); }, /plain confirmed/, 'a coin that carries a note is not locked');
    whole = 0;
    const first = mk(), q = await first.quote(100_000), e = { at: now(), id: null, sats: q.sats, cost: q.cost }, id = await first.start(q);
    e.id = await mk().find(e.at); assert.equal(e.id, id, 'found again from its file');
    let r; for (let i = 0; i < 600; i++) { r = await mk().step(e, async () => {}); if (!done.length && r.why === 'the ETH is not in the private balance yet') done.push({ value: String(w.fwd.quoter.price(100_000n).evmAmount), nullifier: '0xee' }); if (r.state !== 'working') break; await w.providerFeed.refresh(); await w.clientFeed.refresh(); await ads.publish(); await w.fwd.tick(); w.evm.process(); w.clock.advance(60); if (i % 10 === 9) w.btc.mine(1, { advance: false }); }
    assert.equal(r.state, 'home', r.why); assert.equal(pool.n, 1); assert.equal(whole, 0, 'the whole address was never read'); assert.ok(!w.btc.spends.has(`${theirs.txid}:0`)); assert.ok(w.btc.spends.has(`${mine.txid}:0`));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);   // (tacit.js keeps a page's timer running)
