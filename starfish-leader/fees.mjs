// The leader's terms, posted on its node (POST /fee) and served to wallets (GET /fee): whom its blocks pay their tips to, the tip it suggests and the
// least it takes in each asset, and what a unit of each asset is worth to it (a block takes the spends whose tips are worth most first). A spend's
// fee in shares worth up to its asset's least stays in the pool for the holders; what it is worth above that is the tip, which pays the landing.
//
//   suggested ETH tip (units of 1e-8 ETH) = (FEE_SPEND_GAS + FEE_BLOCK_GAS / FEE_BATCH) × (base fee + the tip it offers, in wei) / 1e10
//                                           × (1 + FEE_MARGIN_BPS / 10,000)
//
// A token's suggested tip is the ETH tip at its price (PRICE_TAC, PRICE_DAI, PRICE_WSTETH: how many of the token one ETH buys, a decimal); a token
// with no price has none, and its tips count for nothing in a block's order. TAC_TIP_DISCOUNT_BPS (default 0) quotes TAC tips and floors that far below
// that price while a block still counts them at it. MIN_TIP_BPS (default 0): every asset's least tip is at least that share of its suggested tip at the gas
// of the moment (5000 = half), so a floor follows the base fee. MIN_TIP_ETH, MIN_TIP_TAC, MIN_TIP_DAI, MIN_TIP_WSTETH (units, default 0):
// the least tip a spend must pay this leader; one that pays less is refused with why.
//
// A block that pays for itself is always built; one that does not draws on a daily budget of the leader's own money (blockPays, subsidyLedger:
// SUBSIDY_BUDGET_WEI), and nothing is built below MIN_BALANCE_WEI or while the leader is paused (docs/V2-LAUNCH-SETTINGS.md).
//   FEE_SPEND_GAS (60000)  FEE_BATCH (16)  FEE_MARGIN_BPS (2000)
//   FEE_GAS_WINDOW_BLOCKS (0)  quote at the median base fee of this many recent blocks (300: about an hour); 0: at the latest block's
//   FEE_BLOCK_GAS  what a block costs to land: with a landing step (ZIREN_LAND) the streaming settlement's and `land`'s gas (19,951,281 and
//                  403,218 measured; default 20400000; with ZIREN_PROOF=zk the zero-knowledge shrink's settlement, estimated at 32,000,000 before
//                  its verifier is measured, and `land`: default 32500000), else `land`'s alone (default 14500000)

const ASSETS = ['ETH', 'TAC', 'DAI', 'WSTETH'];
const SCALE = 10n ** 8n;
const ETH_UNIT_WEI = 10n ** 10n;
const ceilDiv = (a, b) => (a + b - 1n) / b;

/// A decimal with up to 8 places as an integer of 1e-8 ("0.83" → 83000000n), null for none.
function decimal(s) {
  if (s == null || s === '') return null;
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(String(s).trim());
  if (!m) throw new Error(`a price is a decimal number: ${s}`);
  return BigInt(m[1]) * SCALE + BigInt((m[2] || '').padEnd(8, '0'));
}

/// The terms from the environment.
export function feeTerms(env = {}) {
  const n = (k, d) => BigInt(env[k] || d);
  return {
    spendGas: n('FEE_SPEND_GAS', 60_000), blockGas: n('FEE_BLOCK_GAS', env.ZIREN_LAND ? (env.ZIREN_PROOF === 'zk' ? 32_500_000 : 20_400_000) : 14_500_000), batch: n('FEE_BATCH', 16), marginBps: n('FEE_MARGIN_BPS', 2000),
    // how many of each asset one ETH buys, in 1e-8
    prices: [SCALE, decimal(env.PRICE_TAC), decimal(env.PRICE_DAI), decimal(env.PRICE_WSTETH)],
    floors: ASSETS.map((a) => BigInt(env[`MIN_TIP_${a}`] || 0)),
    // TAC tips are quoted (and floored) at this many bps below the market price, and still counted at it: a discount is a gift of the leader's, so a block
    // is judged on what its tips are worth at market and the rest draws the subsidy budget (PRICE_TAC is the market price)
    tacDiscountBps: bps(env, 'TAC_TIP_DISCOUNT_BPS'),
    // the least tip is at least this many bps of the suggested tip, at the gas of the moment, in every asset (MIN_TIP_<ASSET> stays a lower bound)
    floorBps: bps(env, 'MIN_TIP_BPS'),
  };
}

/// An env value in basis points, 0 to 10,000 (default 0).
function bps(env, k) {
  const v = BigInt(env[k] || 0);
  if (v < 0n || v > 10_000n) throw new Error(`${k} is 0 to 10000 basis points: ${env[k]}`);
  return v;
}

/// The base fee a quote is made at, from an `eth_feeHistory` answer: the median of its blocks' base fees, so a short spike or dip does not move what
/// wallets are asked to tip. `live` when the answer holds none.
export function medianBaseFee(history, live) {
  const fees = (history?.baseFeePerGas || []).map(BigInt).filter((f) => f > 0n).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return fees.length ? fees[fees.length >> 1] : BigInt(live);
}

/// What POST /fee takes at a base fee and the tip the leader offers (wei): { feeTo, tips, floors, weights }, numbers as strings.
export function quote(terms, { baseFee, tipWei, feeTo }) {
  const gas = terms.spendGas + ceilDiv(terms.blockGas, terms.batch);
  const eth = ceilDiv(ceilDiv(gas * (BigInt(baseFee) + BigInt(tipWei)), ETH_UNIT_WEI) * (10_000n + terms.marginBps), 10_000n);
  // what a spend of asset `i` is asked to tip: the ETH tip at the asset's price, TAC at its discount
  const tip = (i, p) => (i === 1 ? ceilDiv(eth * p * (10_000n - terms.tacDiscountBps), SCALE * 10_000n) : ceilDiv(eth * p, SCALE));
  return {
    feeTo,
    tips: terms.prices.map((p, i) => (p == null ? null : String(tip(i, p)))),
    floors: terms.floors.map((f, i) => {
      const p = terms.prices[i];
      const live = terms.floorBps && p != null ? ceilDiv(tip(i, p) * terms.floorBps, 10_000n) : 0n;
      return String(f > live ? f : live);
    }),
    // wei a unit of the asset is worth: 1e10 over how many one ETH buys
    weights: terms.prices.map((p) => (p == null || p === 0n ? '0' : String((ETH_UNIT_WEI * SCALE) / p))),
  };
}

/// What `owed` base units of asset `a` (1 ETH, 2 TAC, 3 DAI, 4 wstETH) are worth in wei at the terms' prices: null for a token with no price.
export function worthWei(terms, a, owed) {
  const p = terms.prices[a - 1];
  return p == null || p === 0n ? null : (BigInt(owed) * SCALE) / p;
}

/// Whether to build now (the live leader's rule): at once for forced entries that are due (`forced` counts none otherwise: the leader holds entries until one is due); else once `minSpends` wait or the first has waited `maxWaitMs`, and
/// while gas is dear (over `batchGwei`), once `target` wait or the first has waited `waitMs`.
export function blockReady({ waiting, forced = 0, firstSeen, now, baseFee, minSpends = 1, maxWaitMs = 20e3, batchGwei = 0.5, target = 4, waitMs = 90e3 }) {
  if (forced > 0) return true;
  if (!waiting) return false;
  const waited = firstSeen == null ? 0 : now - firstSeen;
  if (waiting < minSpends && waited < maxWaitMs) return false;
  if (Number(baseFee) <= batchGwei * 1e9) return true;
  return waiting >= target || waited >= waitMs;
}

/// Whether a wallet can pay for a landing (twice the base fee and the tip, over `gas`): null when it can, else { have, need }.
export function landCover({ have, base, tip, gas }) {
  const need = BigInt(gas) * (2n * BigInt(base) + BigInt(tip));
  return BigInt(have) >= need ? null : { have: BigInt(have), need };
}

/// The gas limit a payout (`withdraw`) is sent with: its estimate and a quarter more, never below `floor` and never above `cap`. The estimate can be
/// taken before the credit it pays is visible (a landing's tip, an exit): a payout of nothing costs less than one of something, so a limit of the
/// estimate alone runs out of gas once the credit is there (block 1's first payout did). Gas not used is not paid for, so the floor costs nothing.
export function payoutGas(est, { floor, cap }) {
  return Math.min(Math.max(Math.ceil(est * 1.25), floor), cap);
}

/// What landing a block costs the leader (wei): the terms' block gas, and the gas each of its `spends` adds (`spendGas`, the allowance the quote asks
/// every spend to pay for), at the base fee and the tip it pays.
export function blockCostWei(terms, { baseFee, tipWei, spends = 0 }) {
  return (terms.blockGas + terms.spendGas * BigInt(spends)) * (BigInt(baseFee) + BigInt(tipWei));
}

/// What the leader has paid out of its own pocket for blocks that did not pay for themselves, over a sliding window (default one day): `record`
/// a block's shortfall (wei) when it is built, `spent` the sum still inside the window. With a `store` ({ load() -> rows, save(rows) }, rows of
/// [time ms, wei as a string]) the rows outlive a restart: a restart (a price change needs one) does not hand the day's budget back.
export function subsidyLedger(windowMs = 86_400_000, store = null) {
  const rows = [];
  const trim = (now) => { while (rows.length && rows[0][0] <= now - windowMs) rows.shift(); };
  if (store) {
    let saved = [];
    try { saved = store.load() || []; } catch { saved = []; }
    for (const r of saved) { try { rows.push([Number(r[0]), BigInt(r[1])]); } catch { /* a row that is not one is dropped */ } }
    rows.sort((a, b) => a[0] - b[0]);
    trim(Date.now());
  }
  return {
    spent(now) { trim(now); return rows.reduce((a, r) => a + r[1], 0n); },
    record(now, wei) {
      trim(now);
      if (wei > 0n) {
        rows.push([now, wei]);
        if (store) { try { store.save(rows.map((r) => [r[0], String(r[1])])); } catch { /* the day's rows stay in memory */ } }
      }
    },
  };
}

/// Whose account a built block's shortfall goes to: 'users' (the daily subsidy that tips are measured against) or 'forced'. A block that carries no spend
/// and is built only because a queue entry is due is the cost of the chain serving its own rules: anyone may post such an entry for the gas of the
/// post alone, so it is kept in a ledger of its own and cannot use up the budget that spends are admitted against.
/// A leader that leaves due queue entries to the others: with `yieldSecs` above 0, a leader that is not the slot's leader and has no spends waiting
/// holds off a block built only for a forced entry until nothing has landed for `window` + `yieldSecs`, so the leader of the slot, or the house, lands
/// it first and two leaders do not prove the same block. 0 (the default) never holds off.
export const forcedYields = ({ yieldSecs = 0, waiting = 0, isLead = false, now, lastLanded, window }) =>
  Number(yieldSecs) > 0 && !(Number(waiting) > 0) && !isLead && Number(now) < Number(lastLanded) + Number(window) + Number(yieldSecs);

export const shortfallAccount = ({ due, spends }) => (due && !(Number(spends) > 0) ? 'forced' : 'users');

/// Whether the leader builds a block it must pay to land: { ok, why?, shortfall } (wei). `worth` is what the tips of the block's spends are worth to
/// it, `cost` what landing costs (blockCostWei). A block whose tips cover its cost is always built. One that does not draws on the daily
/// subsidy `budget` (wei, null for no limit): it is built while what the window has spent plus its shortfall stays within the budget. `forced`
/// (an entry is due, and a chain that nothing lands on opens its exodus) is built whatever its shortfall, and counts against the budget. `paused`
/// (the operator's kill switch) and a wallet below `minBalance` (wei, null for none) build nothing at all: a block already proven is still landed.
/// `soft` (SOFT_LIMITS=1, the demo days): the budget and the minimum balance only warn (`warn` in the answer, ok stays true) and never stop a build, so costs and
/// subsidies can be worked out by hand; the operator's pause and the landing wallet check (landCover) stay hard.
export function blockPays({ worth, cost, spent = 0n, budget = null, forced = false, have = null, minBalance = null, paused = false, soft = false }) {
  const shortfall = BigInt(cost) > BigInt(worth) ? BigInt(cost) - BigInt(worth) : 0n;
  if (paused) return { ok: false, why: 'paused by the operator', shortfall };
  let warn;
  if (minBalance != null && have != null && BigInt(have) < BigInt(minBalance)) {
    if (!soft) return { ok: false, why: 'the leader wallet is below its minimum balance', shortfall };
    warn = 'the leader wallet is below its minimum balance';
  }
  if (shortfall === 0n || forced) return warn ? { ok: true, shortfall, warn } : { ok: true, shortfall };
  // a soft limit only warns, but a block that does not pay for itself is never built past two hard stops: the wallet keeps what three landings
  // cost (a due forced entry must still be served), and the subsidy never runs past four times its daily budget
  if (soft && have != null && BigInt(have) < BigInt(cost) * 3n) return { ok: false, why: 'the leader wallet holds less than three blocks cost, kept for forced entries', shortfall };
  if (soft && budget != null && BigInt(spent) + shortfall > BigInt(budget) * 4n) return { ok: false, why: 'the block does not pay for itself and four times the daily subsidy is spent', shortfall };
  if (budget == null) return warn ? { ok: true, shortfall, warn } : { ok: true, shortfall };
  if (BigInt(spent) + shortfall > BigInt(budget)) {
    if (!soft) return { ok: false, why: 'the block does not pay for itself and the daily subsidy is spent', shortfall };
    warn = warn ? warn + '; the daily subsidy is spent' : 'the daily subsidy is spent';
  }
  return warn ? { ok: true, shortfall, warn } : { ok: true, shortfall };
}
