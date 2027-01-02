#!/usr/bin/env node
// dapp/vault/close.js, the parts that are arithmetic and calldata: what a market charges for the little of the token that closing a vault still needs (quoteBuy, the pool's own swap arithmetic
// run backwards), and the calls that close it (closeCalls, swapCall). The page test (tests/vault-page.mjs) runs the whole thing against the real pool; here the figures are pinned.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let n = 0;
const ok = (s) => { console.log('  ok -', s); n++; };

// The modules import each other by their address on the site; here they are copies in a temporary folder, importing each other by path.
const dapp = new URL('../dapp/', import.meta.url), tmp = mkdtempSync(join(tmpdir(), 'vault-close-'));
const at = (name) => pathToFileURL(join(tmp, name)).href;
const copy = (rel, name) => writeFileSync(join(tmp, name), readFileSync(new URL(rel, dapp), 'utf8')
  .replace(/'\/evm-trade-venues\.js\?cb=[^']*'/g, `'${new URL('evm-trade-venues.js', dapp).href}'`)
  .replace(/'\.\.\/rpc-body\.js'/g, `'${new URL('rpc-body.js', dapp).href}'`)
  .replace(/'\/own-reads\.js\?cb=[^']*'/g, `'${new URL('own-reads.js', dapp).href}'`)
  .replace(/'\/vault\/(math|chain|batch|reopen|close)\.js\?cb=[^']*'/g, (m, f) => `'${at(`${f}.mjs`)}'`));
for (const f of ['math', 'chain', 'batch', 'reopen', 'close', 'pools']) copy(`vault/${f}.js`, `${f}.mjs`);
const C = await import(at('close.mjs')), P = await import(at('pools.mjs')), R = await import(at('reopen.mjs')), M = await import(at('math.mjs'));

const E = 10n ** 18n, ZERO = '0x0000000000000000000000000000000000000000';
const TACD = '0xA0f6B02561C8ef08335B69aD25e022C0B342147C', USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', BELOW = '0x0000000000000000000000000000000000000AAA';
const w = (v) => BigInt(v).toString(16).padStart(64, '0');
const kind = { vault: 'usd', quote: 'USDC', tier: 'Peg', fee: 500, low: '9/10', high: '10/9' };

// A pool seeded as the page seeds one (pools.js seedPlan) with `amount` of the token: the market, the pool's state and what it holds of the token.
function pool(synth, quote, amount) {
  const m = P.marketOf(kind, { sym: 'USDC', addr: quote, dec: 6 }, synth), plan = P.seedPlan(m, 's', amount), u = plan.used, [r0, r1] = m.synthIs1 ? [u.q, u.s] : [u.s, u.q];
  return { m, s: { supply: plan.lp + 1000n, r0, r1 }, held: u.s };
}
const sellers = [['the token above the quote in the pool', pool(TACD, USDC, 1000n * E)], ['the token below it', pool(TACD, '0xFfFfFfFfFfFfFfFfFfFfFfFfFfFfFfFfFfFf1234', 1000n * E)]];

for (const [name, { m, s, held }] of sellers) {
  const flip = m.synthIs1 ? 'token1' : 'token0';
  assert.equal(m.t[flip], TACD.toLowerCase());
  for (const want of [1n, 12345n, E, 3n * E, 250n * E]) {
    const q = C.quoteBuy(m, s, want), out = (a) => R.swapOf(m.t, s, q.zeroForOne, a);
    assert.ok(q, `${name}: ${want} is for sale`);
    assert.equal(q.tokenIn, m.quote.addr.toLowerCase());
    assert.equal(q.zeroForOne, m.t.token0 === q.tokenIn);
    assert.ok(out(q.amountIn).out >= want && out(q.amountIn - 1n).out < want, `${name}: ${want} costs the least amount the pool's swap accepts for it`);
    assert.ok(q.maxIn >= q.amountIn + q.amountIn * C.SLACK_BPS / 10000n && q.maxIn <= q.amountIn + q.amountIn * C.SLACK_BPS / 10000n + 1n, `${name}: what is sent is the exact amount and the slack`);
    assert.equal(q.out, out(q.maxIn).out, `${name}: the output stated is the pool's for what is sent`);
    assert.ok(q.out >= want && q.minOut === want, `${name}: it still pays what was wanted, which is what the swap demands`);
  }
  ok(`${name}: the amount in is the least that pays the amount wanted, and what is sent adds the slack, for amounts from one wei to a quarter of the pool`);
  assert.equal(C.quoteBuy(m, s, 0n), null);
  assert.equal(C.quoteBuy(m, { supply: 0n, r0: 0n, r1: 0n }, E), null);
  assert.equal(C.quoteBuy(m, s, held), null, `${name}: all of what the pool holds is not for sale`);
  assert.equal(C.quoteBuy(m, s, held * 2n), null);
  // the pool's band (0.9 to 1.111) ends the trade before its reserve does: find the edge, and nothing past it is quoted
  let lo = held / 2n, hi = held;
  while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if (C.quoteBuy(m, s, mid)) lo = mid; else hi = mid; }
  assert.ok(lo > held * 9n / 10n && lo < held, `${name}: the band ends the trade at ${lo} of ${held}, before the reserve does`);
  assert.ok(C.quoteBuy(m, s, lo) && !C.quoteBuy(m, s, lo + 1n), `${name}: one wei past the edge is not quoted, the edge is`);
  const edge = C.quoteBuy(m, s, lo), after = R.swapOf(m.t, s, edge.zeroForOne, edge.maxIn);
  assert.ok(after.ok && !R.swapOf(m.t, s, edge.zeroForOne, edge.maxIn * 2n).ok, `${name}: what is quoted keeps the price in the band, and twice that would not`);
  ok(`${name}: nothing is quoted for nothing, for an empty pool, for all of the pool or more, or past the edge of the band the pool trades in`);
}

// the figures for a pool seeded exactly: 3 of the token for about 3.0020 of the quote at the peg, fee 0.05%, and the slack on top
{
  const { m, s } = sellers[0][1], q = C.quoteBuy(m, s, 3n * E);
  assert.equal(q.amountIn, 3001963n);
  assert.equal(q.maxIn, 3016973n);
  assert.equal(q.out, 3014997448316019467n);
  ok('3 TACD from a 1,000 / 1,000 pool at the peg: 3.001963 USDC at the least, 3.016973 sent, 3.014997… TACD out (the real pool in the page test took the same 3.016973 and paid 3.014997448185…: its reserves differ from this one by a few wei)');
}

// the calls
const SEL = { approve: '0x095ea7b3', repay: '0x22867d78', withdraw: '0x2e1a7d4d', swap: '0xa6220b66' };
const ME = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC', VAULT = '0x00000087ac9ed3E1Bd443E00FBe18B4EdcAEeb1F', SYNTH = TACD, POOL = '0xdfee03499f65e56d54aceeedc6f41a09fbeb94b3';
const buy = { pool: POOL, tokenIn: USDC.toLowerCase(), maxIn: 3016973n, minOut: 3n * E, allow: 0n };
const base = { vault: VAULT, synth: SYNTH, from: ME, debt: 303n * E, collateral: 5000n * E, synAllow: 0n };
const sel = (c) => c.data.slice(0, 10), to = (c) => c.to.toLowerCase();
{
  const calls = C.closeCalls({ ...base, synAllow: 303n * E, b: null });
  assert.deepEqual(calls.map(sel), [SEL.repay, SEL.withdraw]);
  assert.equal(calls[0].data, SEL.repay + w(ME) + w(M.MAX_UINT));
  assert.equal(calls[1].data, SEL.withdraw + w(M.MAX_UINT));
  ok('a wallet that holds the debt and has let the vault take it: the repayment of all of it (more than the debt repays all), then the withdrawal of all');
  assert.deepEqual(C.closeCalls({ ...base, b: null }).map(sel), [SEL.approve, SEL.repay, SEL.withdraw]);
  const ap = C.closeCalls({ ...base, b: null })[0];
  assert.equal(ap.data, SEL.approve + w(VAULT) + w(303n * E));
  assert.equal(to(ap), SYNTH.toLowerCase());
  ok('short of an allowance, the vault is let take exactly the debt first');
}
{
  const calls = C.closeCalls({ ...base, b: buy });
  assert.deepEqual(calls.map(sel), [SEL.approve, SEL.swap, SEL.approve, SEL.repay, SEL.withdraw]);
  assert.equal(to(calls[0]), USDC.toLowerCase());
  assert.equal(calls[0].data, SEL.approve + w(POOL) + w(3016973n));
  assert.equal(to(calls[1]), POOL);
  assert.equal(calls[1].data, SEL.swap + w(USDC) + w(3016973n) + w(3n * E) + w(ME));
  assert.equal(calls[1].value, 0n);
  assert.equal(to(calls[2]), SYNTH.toLowerCase());
  ok('buying with a token: the pool is let take exactly what is sent, the purchase to the account for at least what is needed, then the rest');
  assert.deepEqual(C.closeCalls({ ...base, b: { ...buy, allow: 3016973n } }).map(sel), [SEL.swap, SEL.approve, SEL.repay, SEL.withdraw]);
  ok('an allowance the pool already has is not asked for again');
}
{
  const eth = { ...buy, tokenIn: ZERO, maxIn: 1010000000000000n, minOut: 10n ** 15n };
  const calls = C.closeCalls({ ...base, synAllow: 303n * E, b: eth });
  assert.deepEqual(calls.map(sel), [SEL.swap, SEL.repay, SEL.withdraw]);
  assert.equal(calls[0].value, 1010000000000000n);
  assert.equal(calls[0].data, SEL.swap + w(ZERO) + w(1010000000000000n) + w(10n ** 15n) + w(ME));
  ok('buying with ETH: no approval, the amount goes as the value of the purchase');
}
{
  assert.deepEqual(C.closeCalls({ ...base, collateral: 0n, synAllow: 303n * E, b: null }).map(sel), [SEL.repay]);
  ok('a vault with a debt and no TAC left only repays (a withdrawal of nothing would be refused)');
}
console.log(`${n} checks passed`);
