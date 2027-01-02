// The app takes deposits of up to DEPOSIT_CAP_WEI (1 ETH) at a time into the private ETH pools; everything that
// takes value out stays open, and so do deposits that carry no ETH (tokens, TAC into Tacit chain, Bitcoin).
//
// `depositPaused(tx)` says whether an Ethereum call would put more ETH than the cap into one of them, from its target,
// selector and value alone, so every place the app sends a transaction can ask it the same way. Withdrawals, exits,
// reclaims and the completion of a deposit already funded all pass. `assertNotPausedDeposit` throws the note the page
// shows instead.

// The cap is the app's: a page or a worker it starts (served over http/https). Scripts and tests that import these modules under
// Node are not the app and are left as they were (the same check praxis/browser/worker.js makes).
const IN_NODE = typeof process !== 'undefined' && !!process.versions?.node && typeof WorkerGlobalScope === 'undefined';
const IN_APP = !IN_NODE && typeof globalThis.location !== 'undefined' && /^https?:$/.test(String(globalThis.location?.protocol || ''));
// Every deposit screen is shown; set true to hide them again (the pages read it).
export const DEPOSITS_PAUSED = false;
export const DEPOSIT_CAP_WEI = 10n ** 18n;
// The V1 pool takes no new money from the app's deposit buttons; what is held there is still sent, swapped and withdrawn. A few features that need a V1 entry to
// work (the Bitcoin lane's Add ETH, the farms, loans, /spx/, /teth/) keep theirs. The switch is for the tests of the code behind the buttons.
export const v1DepositsOpen = () => globalThis.__TACIT_V1_DEPOSITS__ === 'on';
// The Pay pool (the private ETH pool and the token pools beside it) takes no new money; what is held there is still sent, withdrawn and taken in. The switch is for the tests of the code behind the forms.
export const payDepositsOpen = () => globalThis.__TACIT_PAY_DEPOSITS__ === 'on';
export const DEPOSIT_PAUSE_NOTE = 'Up to 1 ETH per deposit for now.';

const lc = (s) => String(s || '').toLowerCase();
const hexOf = (d) => (d instanceof Uint8Array ? Array.from(d, (x) => x.toString(16).padStart(2, '0')).join('') : lc(d).replace(/^0x/, ''));
const big = (v) => { try { return v == null || v === '' ? 0n : BigInt(v); } catch { return 0n; } };

// target → the selectors that put ETH in (null: every call to it does)
const BY_TARGET = new Map([
  // Tacit pool on Ethereum: wrap
  ['0x000000000ed1eabd231be41d93b719056f7febfc', new Set(['8be3ad21'])],
  // its router: wrapETH
  ['0x000000005da3e3b73726af3c774deeb9472d4992', new Set(['859a9cee'])],
  // the wrap-with-tip forwarders
  ['0x000000d218b03db5837943b0b05dea2965ae956e', null],
  ['0x0000007b1d93d72f698a861aa86ac675d6af7216', null],
  // private ETH pool router (same address on every chain): fundDeposit, fundReceive, zapETHToDeposit
  ['0x0000006c96afa6f1cd4df8fe19bc0d8b6a6cd7b5', new Set(['f062ebe6', 'ccc54a11', 'b598aa38'])],
]);

// private ETH pool (same address on every chain): transact with a positive extAmount
const EVM_POOL = '0x000000c2a20657ce25f2ba99737933d031afbee9';
const TRANSACT = 'abca2b04';
const EXT_AMOUNT_WORD = 20; // pA 2 + pB 4 + pC 2 + publicInputs 11 + recipient 1

// the private ETH pool's token zap, on whatever address: zapToken, zapTokenWithPermit, zapTokenWithPermit2. Its first
// argument is the same transaction as a tuple (by offset, it holds bytes), and the zap deposits exactly its extAmount.
const ANY_TARGET = new Set(['759bb2db', '9186eeb5', '25a090fc']);

const wordAt = (data, i) => data.slice(8 + 64 * i, 8 + 64 * (i + 1));
const extAmountAt = (data, i) => {
  const w = wordAt(data, i);
  return w.length === 64 ? BigInt.asIntN(256, BigInt('0x' + w)) : 0n;
};

// The ETH a call puts into a private pool (0n when it is not a deposit).
export function depositWei(tx) {
  if (!tx) return 0n;
  const to = lc(tx.to);
  const data = hexOf(tx.data);
  const sel = data.slice(0, 8);
  if (ANY_TARGET.has(sel)) {
    const off = wordAt(data, 0);
    if (off.length !== 64) return 0n;
    const at = Number(BigInt('0x' + off) / 32n);
    return Number.isSafeInteger(at) ? extAmountAt(data, at + EXT_AMOUNT_WORD) : 0n;
  }
  if (to === EVM_POOL && sel === TRANSACT) return extAmountAt(data, EXT_AMOUNT_WORD);
  if (!BY_TARGET.has(to)) return 0n;
  const sels = BY_TARGET.get(to);
  return sels === null || sels.has(sel) ? big(tx.value) : 0n;
}

export const overCap = (tx, cap = DEPOSIT_CAP_WEI) => depositWei(tx) > cap;

export function depositPaused(tx) {
  return IN_APP && overCap(tx);
}

export class DepositPausedError extends Error {
  constructor() {
    super(DEPOSIT_PAUSE_NOTE);
    this.name = 'DepositPausedError';
    this.code = 'DEPOSIT_CAP';
  }
}

// throws when any of the calls (one tx, or a batch) would put more than the cap in
export function assertNotPausedDeposit(...txs) {
  for (const t of txs.flat()) if (depositPaused(t)) throw new DepositPausedError();
}

// wraps a signer from evm-tx.js so it will not sign a deposit over the cap
export function guardSigner(t) {
  return { ...t, signEip1559: (tx, priv) => { assertNotPausedDeposit(tx); return t.signEip1559(tx, priv); } };
}

// for a flow that only ever deposits: stop before it starts when it would put in more ETH than the cap (`wei`, when
// it is ETH; a Bitcoin or token deposit passes none)
export function assertDepositsOpen(wei = 0n) {
  if (IN_APP && (DEPOSITS_PAUSED || big(wei) > DEPOSIT_CAP_WEI)) throw new DepositPausedError();
}
