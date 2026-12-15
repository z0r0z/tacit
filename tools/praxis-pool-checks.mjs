// The checks `praxis-gate.mjs pool-deploy` makes on its arguments before it sends anything, as pure functions so they
// can be tested against the pool contract's own source (tests/praxis-pool-checks.test.mjs).

const DAY = 86400n;

/// The pool constructor's date rule (praxis/sol/src/PraxisPool.sol): listing closes at `listClose`, deposits run
/// DEPOSIT_GRACE longer, redeeming then has at least MIN_REDEEM_WINDOW, and ends REDEEM_MARGIN before the horizon.
/// A pool whose horizon is closer than this reverts in its constructor, after the gas for it is spent.
export const POOL_DATES = { DEPOSIT_GRACE: 7n * DAY, MIN_REDEEM_WINDOW: 30n * DAY, REDEEM_MARGIN: 30n * DAY };

/// The gap `horizon` must leave after `listClose`.
export const minHorizonGap = () => POOL_DATES.DEPOSIT_GRACE + POOL_DATES.MIN_REDEEM_WINDOW + POOL_DATES.REDEEM_MARGIN;

/// The token symbol PraxisPool issues. `--etch-first` must name it, or the factory issues another token and the pool,
/// finding its own missing, etches the real one after all.
export const POOL_SYMBOL = 'txBTC2';

export function checkPoolDates({ listClose, horizon, perDay, nowMs }) {
  if (listClose * 1000n <= BigInt(nowMs)) throw new Error('--list-close is already past');
  if (horizon < listClose + minHorizonGap()) {
    throw new Error(`--horizon must be at least ${minHorizonGap() / DAY} days after --list-close (deposit grace, the redeem window and the redeem margin)`);
  }
  if (perDay < 1n) throw new Error('--per-day must be at least 1');
}

export function checkEtchSymbol(etch) {
  if (etch && etch !== POOL_SYMBOL) throw new Error(`--etch-first must be ${POOL_SYMBOL}, the symbol the pool issues`);
}

/// The bech32 prefix of the Bitcoin network the lock history is read from: signet and testnet use `tb`.
export function checkHrp(hrp) {
  if (!['tb', 'bc', 'bcrt'].includes(hrp)) throw new Error('--hrp is tb (signet, testnet), bc (mainnet) or bcrt (regtest)');
  return hrp;
}

/// The lowest height in `from..to` at which the locks contract's note is of a header that is not on Bitcoin's chain, or
/// null. `notedAt(height)` is the 32 byte hash noted there (zero if none) and `hashAt(height)` the chain's, both in the
/// same byte order. A note that disagrees with the chain is a fork's header that the relay left unnoted: its wait stays
/// armed until the chain's header is noted at that height (`PraxisLocks.note` clears the one it replaces).
export async function lowestStaleNote({ notedAt, hashAt, from, to }) {
  const zero = /^(0x)?0*$/;
  let lowest = null;
  for (let top = to; top >= from; top -= 8) {
    const heights = [];
    for (let h = top; h > top - 8 && h >= from; h--) heights.push(h);
    const rows = await Promise.all(heights.map(async (h) => [h, String(await notedAt(h)), String(await hashAt(h))]));
    for (const [h, noted, chain] of rows) {
      if (!zero.test(noted) && noted.replace(/^0x/, '').toLowerCase() !== chain.replace(/^0x/, '').toLowerCase()) lowest = h;
    }
  }
  return lowest;
}
