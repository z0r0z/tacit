// The swap-fee yield of the Tide Pool's TAC/ETH slot (slot 4), read from Tacit's Precision pool (zFi's PrecisionPool, deployed at the slot's `pool`): the value per LP share
// (dapp/spx/tide-lp.js `precisionValue`) and the yearly rate over a week of the pool's history (`swapFeeApr`), over fixtures taken from the deployed pool.
// The pool's own arithmetic (its swap, `_transitionAt`, and its proportional add and removal) is copied here in BigInt to show what the value counts: a swap's fee grows it, a swap
// without one does not, and liquidity coming or going leaves it where it was. Nothing here reaches the network.
//   node tests/tac-tide-apr.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as L from '../dapp/spx/tide-lp.js';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const sel = L.selectorsWith(keccak_256);
const lc = (x) => String(x).toLowerCase();

// the page's deployment, loaded as tests/spx-tide-lp.test.mjs does (its imports replaced by stubs)
globalThis.__tideStubs = { walletRpcFetch: () => 'routed', apiFetch: () => () => Promise.reject(new Error('unused')), jsonRpc: () => async () => { throw new Error('no chain here'); }, poolLive: L.poolLive, selectorsWith: L.selectorsWith,
  stepWait: L.stepWait, liveWaits: L.liveWaits, waitText: L.waitText, readWaits: L.readWaits, patchWait: L.patchWait, addWait: L.addWait, stateText: L.stateText, ensureMainnet: L.ensureMainnet };
globalThis.__tacitTide = undefined;
const T = await import('data:text/javascript;base64,' + Buffer.from(`const { ${Object.keys(globalThis.__tideStubs).join(', ')} } = globalThis.__tideStubs;\n` + readFileSync(new URL('../dapp/spx/tide.js', import.meta.url), 'utf8').replace(/^import .*\n/gm, '')).toString('base64'));
const slot = L.slotsOf(T.TIDE)[4];

// ---- the deployed pool, as read from Ethereum mainnet (0x0155…3d6e, 2026-12-24): ETH is token0 (reserve0), TAC token1; fee 3000 of 1e6; no hook; no creator share ----------------
const LIVE = {
  r0: 46068546709388110595n, r1: 54397193198170472858695n, S: 1420086873780743416206n,
  lo: 3779257685557097674n, hi: 3779257685557097674402n, sqrtPriceCurrent: 35871855377181723335n,
};
const WAD = 10n ** 18n, FEE = 3000n, FEE_DENOM = 1_000_000n;
const isqrt = (v) => { if (v < 2n) return v; let x = v, y = (x + 1n) >> 1n; while (y < x) { x = y; y = (x + v / x) >> 1n; } return x; };
const ceilDiv = (a, b) => (a + b - 1n) / b;
// PrecisionPool.sol, line by line: _virtual0/_virtual1, _transitionAt (hook 0, creatorFeeBps 0: kept = net), _proportional (with the add's used amounts rounded up), _removeLiquidity
const v0 = (st) => st.S * WAD / st.hi, v1 = (st) => st.S * st.lo / WAD;
function swap(st, zeroForOne, amountIn, fee = FEE) {
  const net = amountIn, feeAmount = net - net * (FEE_DENOM - fee) / FEE_DENOM, kept = net, inAfterFee = net - feeAmount;
  const [rIn, rOut, vIn, vOut] = zeroForOne ? [st.r0, st.r1, v0(st), v1(st)] : [st.r1, st.r0, v1(st), v0(st)];
  const out = inAfterFee * (rOut + vOut) / (rIn + vIn + inAfterFee);
  assert.ok(out <= rOut, 'the fixture swap fits in the reserves');
  return zeroForOne ? { ...st, r0: st.r0 + kept, r1: st.r1 - out } : { ...st, r1: st.r1 + kept, r0: st.r0 - out };
}
function add(st, in0, in1) {
  const a = in0 * st.S / st.r0, b = in1 * st.S / st.r1, lp = a < b ? a : b;
  return { ...st, r0: st.r0 + ceilDiv(lp * st.r0, st.S), r1: st.r1 + ceilDiv(lp * st.r1, st.S), S: st.S + lp };
}
function remove(st, lp) { return { ...st, r0: st.r0 - lp * st.r0 / st.S, r1: st.r1 - lp * st.r1 / st.S, S: st.S - lp }; }
const V = (st) => L.precisionValue(st.r0, st.r1, st.S, st.lo, st.hi);
const rel = (a, b) => Number((BigInt(a) - BigInt(b)) * 10n ** 18n / BigInt(b)) / 1e18;

await check('slot 4 is the Precision pool: its LP is the pool\'s own, the selectors are the pool\'s views', () => {
  assert.equal(slot.kindOfPair, 'precision'); assert.equal(slot.lp, lc('0x0155358241411db868ba714ae7c83a27087e3d6e')); assert.equal(slot.lp, slot.pool);
  assert.equal(L.SIGS.sqrtPLow, 'sqrtPLow()'); assert.equal(L.SIGS.sqrtPHigh, 'sqrtPHigh()');
  for (const k of ['reserve0', 'reserve1', 'totalSupply', 'sqrtPLow', 'sqrtPHigh']) assert.match(sel[k], /^[0-9a-f]{8}$/, `${k}() has a selector`);
  assert.equal(new Set(['reserve0', 'reserve1', 'totalSupply', 'sqrtPLow', 'sqrtPHigh'].map((k) => sel[k])).size, 5);
});

await check('the model is the deployed pool\'s: the price it gives the live reserves is the pool\'s own sqrtPriceCurrent()', () => {
  // _sqrtPrice: sqrt(fullMulDiv(v1 + r1, 1e36, v0 + r0))
  const p = isqrt((v1(LIVE) + LIVE.r1) * WAD * WAD / (v0(LIVE) + LIVE.r0));
  assert.ok(p - LIVE.sqrtPriceCurrent <= 1n && LIVE.sqrtPriceCurrent - p <= 1n, `${p} vs ${LIVE.sqrtPriceCurrent}`);
  const tacPerEth = Number(p) ** 2 / 1e36; assert.ok(tacPerEth > 1000 && tacPerEth < 1600, `about 1,287 TAC an ETH (${tacPerEth})`);
});

await check('the value per share is sqrt((r0 + S/sqrtPHigh)(r1 + S·sqrtPLow))/S, worked a second way in floating point', () => {
  const got = Number(V(LIVE)) / 1e18;
  const x = Number(LIVE.r0) + Number(LIVE.S) * 1e18 / Number(LIVE.hi), y = Number(LIVE.r1) + Number(LIVE.S) * Number(LIVE.lo) / 1e18;
  const want = Math.sqrt(x * y) / Number(LIVE.S);
  assert.ok(Math.abs(got - want) / want < 1e-12, `${got} vs ${want}`);
  assert.ok(got > 1.17 && got < 1.18, `the live pool's value is about 1.173 a share (${got})`);
  assert.equal(L.precisionValue(LIVE.r0, LIVE.r1, 0n, LIVE.lo, LIVE.hi), 0n, 'no supply: no value');
  assert.equal(L.precisionValue(LIVE.r0, LIVE.r1, LIVE.S, 0n, LIVE.hi), 0n, 'no band: no value');
});

await check('a swap grows it by its fee alone: by about fee·in/(2·x) at 0.3%, and not at all without a fee', () => {
  for (const [z, amt] of [[true, 10n ** 17n], [false, 150n * 10n ** 18n], [true, 2n * 10n ** 18n]]) {
    const b = V(LIVE), a = V(swap(LIVE, z, amt));
    const x = Number(z ? LIVE.r0 + v0(LIVE) : LIVE.r1 + v1(LIVE)), i = Number(amt), f = 0.003;
    const want = Math.sqrt((x + i) / (x + i * (1 - f))) - 1;   // x'y' = xy·(x + in)/(x + in·(1 - fee))
    const got = rel(a, b);
    assert.ok(got > 0 && Math.abs(got - want) / want < 1e-4, `${z ? 'ETH' : 'TAC'} in: ${got} vs ${want}`);
    const free = rel(V(swap(LIVE, z, amt, 0n)), b);
    assert.ok(free >= 0 && free < 1e-15, `with no fee, only rounding moves it (${free})`);
  }
});

await check('liquidity coming in or going out leaves it where it was (its rounding, which keeps dust with the pool, aside)', () => {
  const b = V(LIVE);
  const added = add(LIVE, 5n * 10n ** 18n, 7000n * 10n ** 18n);
  assert.ok(added.S > LIVE.S);
  assert.ok(Math.abs(rel(V(added), b)) < 1e-15, `an add moves it by ${rel(V(added), b)}`);
  const removed = remove(LIVE, 300n * 10n ** 18n);
  assert.ok(Math.abs(rel(V(removed), b)) < 1e-15, `a removal moves it by ${rel(V(removed), b)}`);
  // a V2 pair's reading, sqrt(r0·r1)/S, is not the measure here: the curve runs on the virtual reserves too, so a swap moves r0·r1 by its price move, far more than by its fee
  const sw = swap(LIVE, true, 10n ** 18n), v2b = L.lpValue(LIVE.r0, LIVE.r1, LIVE.S);
  assert.ok(Math.abs(rel(L.lpValue(sw.r0, sw.r1, sw.S), v2b)) > 10 * Math.abs(rel(V(sw), V(LIVE))), 'sqrt(r0·r1)/S moves with the price');
});

// ---- the rate, over a fake Ethereum with the pool's history: a week back, a day, two hours ---------------------------------------------------------------------------------
const HEAD = 24_100_000;
// the week: liquidity added and taken out, and swaps both ways (about 140 ETH of volume over the week), one state for each 360 blocks
function history({ fees = true } = {}) {
  const steps = [];
  let st = LIVE;
  steps.growth = 1;   // what each swap's fee alone makes of the value, multiplied up: sqrt((x + in)/(x + in·(1 - fee))) a swap, x the input side's depth before it
  for (let k = 0; k < 140; k++) {
    if (k % 35 === 7) st = add(st, 3n * 10n ** 18n, 4000n * 10n ** 18n);
    if (k % 35 === 21) st = remove(st, 40n * 10n ** 18n);
    if (fees) {
      const z = k % 2 === 0, amt = z ? 10n ** 18n : 1300n * 10n ** 18n, x = Number(z ? st.r0 + v0(st) : st.r1 + v1(st)), i = Number(amt);
      steps.growth *= Math.sqrt((x + i) / (x + i * 0.997));
      st = swap(st, z, amt);
    } else st = add(st, 10n ** 16n, 13n * 10n ** 18n);
    steps.push(st);
  }
  return steps;   // steps[i] holds from block HEAD - 50400 + (i + 1) * 360 on (the last from HEAD); before the first, the live state
}
const stateAt = (steps, blk) => { const i = Math.floor((blk - (HEAD - 50400)) / 360) - 1; return i < 0 ? LIVE : steps[Math.min(steps.length - 1, i)]; };
const mk = ({ steps, depth = Infinity, band = 'ok' }) => {
  const calls = [];
  return {
    calls,
    rpc: async (m, p) => {
      calls.push([m, p?.[0]?.to, p?.[1]]);
      if (m === 'eth_blockNumber') return '0x' + HEAD.toString(16);
      if (m === 'eth_getBlockByNumber') { const b = p[0] === 'latest' ? HEAD : parseInt(p[0], 16); return { timestamp: '0x' + (b * 12).toString(16) }; }
      if (m === 'eth_call') {
        assert.equal(lc(p[0].to), slot.pool, 'every reading is of the Precision pool');
        const b = p[1] === 'latest' ? HEAD : parseInt(p[1], 16);
        if (HEAD - b > depth) throw new Error('missing trie node');
        const st = stateAt(steps, b), s = p[0].data.slice(2, 10);
        if (s === sel.reserve0) return '0x' + word(st.r0);
        if (s === sel.reserve1) return '0x' + word(st.r1);
        if (s === sel.totalSupply) return '0x' + word(st.S);
      }
      throw new Error('unexpected ' + m);
    },
    read: async (to, data) => {
      calls.push(['read', lc(to), data.slice(2, 10)]);
      assert.equal(lc(to), slot.pool);
      if (band === 'unreadable') throw new Error('no answer');
      const s = data.slice(2, 10);
      if (s === sel.sqrtPLow) return '0x' + word(band === 'flat' ? LIVE.hi : LIVE.lo);
      if (s === sel.sqrtPHigh) return '0x' + word(LIVE.hi);
      throw new Error('unexpected read ' + s);
    },
  };
};

await check('a week of the pool: the yearly rate of the growth of its value per share, read at a week back and now, worked a second way here', async () => {
  const steps = history(), c = mk({ steps });
  const got = await L.swapFeeApr({ c, slot, sel });
  const a = V(LIVE), b = V(steps.at(-1)), seconds = 50400 * 12;
  const want = Number((b - a) * 10n ** 9n / a) / 1e9 * 365 * 86400 / seconds;
  assert.ok(got && Math.abs(got.apr - want) < 1e-9, `${got?.apr} vs ${want}`); assert.equal(got.days, 7);
  assert.ok(got.apr > 0.01 && got.apr < 5, `a plausible rate for that volume (${(got.apr * 100).toFixed(2)}%)`);
  // and the same as the fees taken, by a third way: each swap's fee as a share of the pool's depth before it, multiplied up over the week (the adds and removals count for nothing)
  const byFees = (steps.growth - 1) * 365 * 86400 / seconds;
  assert.ok(Math.abs(got.apr - byFees) / byFees < 1e-6, `${got.apr} vs the fees taken, ${byFees}`);
  assert.ok(c.calls.some((x) => x[0] === 'eth_call' && x[2] === 'latest') && c.calls.some((x) => x[0] === 'eth_call' && /^0x/.test(x[2])), 'a reading now and one at a past block');
  assert.equal(c.calls.filter((x) => x[0] === 'read').length, 2, 'the band is read once, now');
});

await check('liquidity alone, no swaps: the rate is (about) nothing, never a figure made from deposits', async () => {
  const got = await L.swapFeeApr({ c: mk({ steps: history({ fees: false }) }), slot, sel });
  assert.ok(got && got.apr < 1e-6, `${got?.apr}`);
});

await check('a node that is not an archive: a day, then two hours; nothing at all, or a band it cannot read, shows no rate', async () => {
  const steps = history();
  const day = await L.swapFeeApr({ c: mk({ steps, depth: 7200 }), slot, sel }); assert.equal(day.days, 1);
  const two = await L.swapFeeApr({ c: mk({ steps, depth: 600 }), slot, sel }); assert.ok(Math.abs(two.days - 2 / 24) < 1e-9);
  assert.equal(await L.swapFeeApr({ c: mk({ steps, depth: 10 }), slot, sel }), null, 'no history at all');
  assert.equal(await L.swapFeeApr({ c: mk({ steps, band: 'unreadable' }), slot, sel }), null, 'the band unread: no rate, and no throw');
  assert.equal(await L.swapFeeApr({ c: mk({ steps, band: 'flat' }), slot, sel }), null, 'a band that is no band: no rate');
});

console.log(`${n} passed`);
