// Deposits into the private pools are paused; everything that takes value out stays open.
//
// `depositPaused(tx)` says whether an Ethereum call would put new value into one of them, from its target and selector
// alone, so every place the app sends a transaction can ask it the same way. Withdrawals, exits, reclaims and the
// completion of a deposit already funded all pass. `assertNotPausedDeposit` throws the note the page shows instead.

// The pause is the app's: a page or a worker it starts (served over http/https). Scripts and tests that import these modules under
// Node are not the app and are left as they were (the same check praxis/browser/worker.js makes).
const IN_NODE = typeof process !== 'undefined' && !!process.versions?.node && typeof WorkerGlobalScope === 'undefined';
const IN_APP = !IN_NODE && typeof globalThis.location !== 'undefined' && /^https?:$/.test(String(globalThis.location?.protocol || ''));
export const DEPOSITS_PAUSED = IN_APP;
export const DEPOSIT_PAUSE_NOTE = 'Deposits are paused for an upgrade. Withdrawals stay open.';

const lc = (s) => String(s || '').toLowerCase();
const hexOf = (d) => (d instanceof Uint8Array ? Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('') : lc(d).replace(/^0x/, ''));

// target → the selectors that put value in (null: every call to it does)
const BY_TARGET = new Map([
  // Tacit pool on Ethereum: wrap, and LP shares into notes
  ['0x000000000ed1eabd231be41d93b719056f7febfc', new Set(['8be3ad21', '482754bd'])],
  // its router: wrapETH
  ['0x000000005da3e3b73726af3c774deeb9472d4992', new Set(['859a9cee'])],
  // the wrap-with-tip forwarders (ETH, tokens)
  ['0x000000d218b03db5837943b0b05dea2965ae956e', null],
  ['0x0000007b1d93d72f698a861aa86ac675d6af7216', null],
  // Tacit chain: deposit, sweep, sweepWithPermit
  ['0x00000000000a9147ffd8d41d152d730ca5f84e6c', new Set(['b21e3b91', '25b5661e', '1a40b248'])],
  // private ETH pool router (same address on every chain): depositWithPermit, depositWithPermit2, fundDeposit,
  // fundReceive, zapETHToDeposit, zapTokenToDepositWithPermit2
  ['0x0000006c96afa6f1cd4df8fe19bc0d8b6a6cd7b5', new Set(['81bd1a2f', '33c69e3c', 'f062ebe6', 'ccc54a11', 'b598aa38', '084cbe19'])],
]);

// private ETH pool (same address on every chain): transact with a positive extAmount
const EVM_POOL = '0x000000c2a20657ce25f2ba99737933d031afbee9';
const TRANSACT = 'abca2b04';
const EXT_AMOUNT_WORD = 20; // pA 2 + pB 4 + pC 2 + publicInputs 11 + recipient 1

// the private ETH pool's token zap, on whatever address: zapToken, zapTokenWithPermit, zapTokenWithPermit2
const ANY_TARGET = new Set(['759bb2db', '9186eeb5', '25a090fc']);

export function depositPaused(tx) {
  if (!DEPOSITS_PAUSED || !tx) return false;
  const to = lc(tx.to);
  const data = hexOf(tx.data);
  const sel = data.slice(0, 8);
  if (ANY_TARGET.has(sel)) return true;
  if (to === EVM_POOL && sel === TRANSACT) {
    const w = data.slice(8 + 64 * EXT_AMOUNT_WORD, 8 + 64 * (EXT_AMOUNT_WORD + 1));
    if (w.length !== 64) return false;
    return BigInt.asIntN(256, BigInt('0x' + w)) > 0n;
  }
  if (!BY_TARGET.has(to)) return false;
  const sels = BY_TARGET.get(to);
  return sels === null || sels.has(sel);
}

export class DepositPausedError extends Error {
  constructor() {
    super(DEPOSIT_PAUSE_NOTE);
    this.name = 'DepositPausedError';
    this.code = 'DEPOSITS_PAUSED';
  }
}

// throws when any of the calls (one tx, or a batch) would put value in
export function assertNotPausedDeposit(...txs) {
  for (const t of txs.flat()) if (depositPaused(t)) throw new DepositPausedError();
}

// wraps a signer from evm-tx.js so it will not sign a deposit while they are paused
export function guardSigner(t) {
  return { ...t, signEip1559: (tx, priv) => { assertNotPausedDeposit(tx); return t.signEip1559(tx, priv); } };
}

// for a flow that only ever deposits (a Bitcoin shield, a pool deposit panel): stop before it starts
export function assertDepositsOpen() {
  if (DEPOSITS_PAUSED) throw new DepositPausedError();
}
