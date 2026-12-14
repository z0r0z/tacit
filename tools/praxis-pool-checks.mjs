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
