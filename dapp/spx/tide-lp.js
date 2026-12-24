// The Tide Pool's own flows on the SPX page, for anyone (not only V1 holders): JOIN (ETH or the pair's token in, one transaction, a private LP note out),
// LEAVE (a private exit paid to an LpExitBoxes box that pays LP, ETH or the token), and what a holder has there.
//
// Everything here is plain functions over a deployment record (`dep`, dapp/spx/tide.js `TIDE`) and a chain reader `c = { rpc, read }`. The page hands in the chain
// reader of the private route (so a read that names the reader's account or amounts never goes anywhere else) and the Starfish wallet; nothing here fetches.
//
// What is bounded, and by whom: a join's deposit amount is the zap's own quote less BPS (a call that buys less LP than the amount reverts, costing only gas), and a
// leave's `minOut` is the zap's own quote of the exit less BPS. Both bounds are always set; the thin TAC/ETH pool's is the tighter.
// A swapping payout (ETH or the token) is settled before its deadline only by the named settler or the recipient (contracts/starfish/src/LpExitBoxes.sol), so the
// reader's own account is named the settler here; an LP payout swaps nothing. After the deadline anyone may settle it, as LP.

export const UNIT = 10n ** 10n;
export const BPS_DEFAULT = 30n;            // the room under the zap's quote a join or a leave keeps
export const BPS_THIN = 10n;               // the thin TAC/ETH Precision pool
export const THIN_WARN_WEI = 10n ** 18n;   // over about 1 ETH into the thin pool, the page says so
export const EXIT_DEADLINE_SECS = 2 * 3600; // long enough for the spend's block (proving usually takes 5 to 40 minutes) and a settle; after it the payout is LP
export const KIND = Object.freeze({ lp: 0, eth: 1, token: 2 });
export const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
const ZERO = '0x' + '0'.repeat(40);

const lc = (x) => String(x || '').toLowerCase();
const isAddr = (x) => /^0x[0-9a-fA-F]{40}$/.test(String(x || ''));
const word = (x) => BigInt(x).toString(16).padStart(64, '0');
const addrWord = (a) => lc(a).replace(/^0x/, '').padStart(64, '0');
const said = (message, extra = {}) => Object.assign(new Error(message), { said: true }, extra);
const asWord = (x, i = 0) => { const s = String(x || '').replace(/^0x/, ''); if (s.length < 64 * (i + 1)) throw said('Ethereum could not be read just now. Try again in a moment.'); return BigInt('0x' + s.slice(64 * i, 64 * i + 64)); };
const hexOf = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const utf8 = (s) => new TextEncoder().encode(s);

// ---- selectors: the first four bytes of each signature's keccak, worked out with the page's own hash (a test checks them against known values) ----------
export const SIGS = Object.freeze({
  height: 'height()', state: 'state()', noteRoot: 'noteRoot()', quoteInV2: 'quoteIn(address,uint256)', quoteInPrecision: 'quoteIn(bool,uint256)', quoteOut: 'quoteOut(uint256,uint8)',
  lpPerUnit: 'LP_PER_UNIT()', boxOf: 'boxOf((uint8,address,uint256,uint64,bytes32,uint256,address))', settle: 'settle((uint8,address,uint256,uint64,bytes32,uint256,address))',
  boxCodeHash: 'BOX_CODE_HASH()', balanceOf: 'balanceOf(address)', getReserves: 'getReserves()', totalSupply: 'totalSupply()', reserve0: 'reserve0()', reserve1: 'reserve1()',
  // a Precision pool's price band (immutables): its virtual reserves are the LP supply over sqrtPHigh (ETH) and times sqrtPLow (the token), both 1e18-scaled
  sqrtPLow: 'sqrtPLow()', sqrtPHigh: 'sqrtPHigh()',
  zapInEth: 'zapInEth((bytes32,uint256,uint256,bytes32,address))', zapInToken: 'zapInToken((bytes32,uint256,uint256,bytes32,address),uint256)',
  zapInTokenPermit2: 'zapInTokenPermit2((bytes32,uint256,uint256,bytes32,address),uint256,uint256,uint256,bytes)', errNotSettler: 'NotSettler()',
  // the LpDepositZap's immutables (contracts/starfish/src/LpDepositZap.sol): what a page checks before it offers to deposit LP tokens
  pools: 'pools(bytes32)', owed: 'owed(bytes32,address)',
  lpZapChain: 'CHAIN()', lpZapAsset: 'ASSET()', lpZapLp: 'LP()', lpZapWrapper: 'WRAPPER()', lpZapPermit2: 'PERMIT2()',
});
// the selectors a page calls with, set once from the signatures (the module has no hash of its own: `keccak` is the page's)
export function selectorsWith(keccak) {
  const out = {};
  for (const [k, sig] of Object.entries(SIGS)) out[k] = hexOf(keccak(utf8(sig))).slice(0, 8);
  return out;
}

// ---- the slots ----------------------------------------------------------------------------------------------------------------------------
/// The deployment's slots with the address lists the zaps and boxes refuse, from a deployment record. Slot 3 (BOLD) is supported but never shown.
export function slotsOf(dep) {
  const out = {};
  for (const [id, s] of Object.entries(dep.slots || {})) {
    out[id] = Object.freeze({
      ...s, id: Number(id), kindOfPair: s.pool ? 'precision' : 'v2', lp: s.pool || s.pair,
      bps: BigInt(s.bps ?? (s.pool ? BPS_THIN : BPS_DEFAULT)),
      deadEnds: Object.freeze([ZERO, s.zap, s.lpZap, s.pair, s.pool, dep.weth, s.token, s.wrapper, dep.chain, PERMIT2, s.exitBoxes, dep.boxes].filter(Boolean).map(lc)),
    });
  }
  return out;
}
export const shown = (slots) => Object.values(slots).filter((s) => s.advertised);
/// A recipient or refund no payout can reach or that would lose it: refused before anything is built.
export function screenTarget(address, slot, what = 'address') {
  const a = lc(address);
  if (!isAddr(a)) throw said(`That ${what} is not an Ethereum address. Nothing was sent.`);
  if (slot.deadEnds.includes(a)) throw said(`That ${what} is one of the pool's own contracts or tokens, or zero: money sent there is lost. Choose your own account or another. Nothing was sent.`);
  return a;
}

// ---- bounds ------------------------------------------------------------------------------------------------------------------------------
export const boundBps = (slot) => (slot.bps != null ? BigInt(slot.bps) : BPS_DEFAULT);
/// `quote` less `bps`: what a join asks of the zap and what a leave asks of the exit. Never the quote itself and never more than 100 bps (the page takes no looser one).
export function underQuote(quote, bps) {
  const b = BigInt(bps);
  if (b <= 0n || b > 100n) throw said('The page keeps its price limit between 0.01% and 1%. Nothing was sent.');
  return BigInt(quote) * (10_000n - b) / 10_000n;
}
/// `ethWei`: what the deposit is worth in ETH (for one paid in the token, its worth at the pool's reserves now: `pay` 'token').
export function joinWarnings(slot, ethWei, pay = 'eth') {
  const w = [];
  if (slot.kindOfPair === 'precision' && BigInt(ethWei || 0) > THIN_WARN_WEI) w.push(`This pool is thin: a large deposit moves its price, and someone can profit from that before your transaction lands. Try less than ${pay === 'token' ? `1 ETH's worth of ${slot.tokenSymbol}` : '1 ETH'} at a time.`);
  return w;
}

// ---- JOIN: the quote ----------------------------------------------------------------------------------------------------------------------
const wethOf = (dep) => dep.weth;
/// The zap's quote of the LP that `amount` (wei for ETH, the token's base units for 'token') makes, read through the page's private route.
export async function quoteIn(c, dep, slot, pay, amount, sel) {
  const amt = BigInt(amount);
  if (amt <= 0n) return 0n;
  const data = slot.kindOfPair === 'precision'
    ? `0x${sel.quoteInPrecision}${word(pay === 'eth' ? 1 : 0)}${word(amt)}`
    : `0x${sel.quoteInV2}${addrWord(pay === 'eth' ? wethOf(dep) : slot.token)}${word(amt)}`;
  return asWord(await c.read(slot.zap, data));
}
export async function lpPerUnitOf(c, slot, sel) { return asWord(await c.read(slot.zap, `0x${sel.lpPerUnit}`)); }
/// The join: the quote, the deposit amount it is bounded to, and what that buys, all from reads. `units` is what the wallet deposits (value units).
export async function quoteJoin({ c, dep, slot, pay, amount, sel }) {
  const lp = await quoteIn(c, dep, slot, pay, amount, sel);
  if (lp <= 0n) throw said('The pool would give nothing for that amount. Try a larger one.');
  const per = await lpPerUnitOf(c, slot, sel);
  if (per <= 0n) throw said('This pool did not answer with its unit. Try again in a moment.');
  const bps = boundBps(slot), minLp = underQuote(lp, bps), units = minLp / per;
  if (units <= 0n) throw said('That is too small to deposit into the pool. Try a larger amount.');
  return { lp, minLp, units, per, bps, receive: units * per, change: lp - units * per };
}

// ---- JOIN: the flow -----------------------------------------------------------------------------------------------------------------------
/// What the reader is told before each approval or signature of a join, with the exact amount (`amt`, as text, of `what`): the same words are in the confirmation and
/// on the status line while the wallet asks. 'allowance' and 'permit2' for the token, 'held'/'permit'/'permit2'/'allowance' for LP tokens.
export function askText(via, amt, what) {
  if (via === 'permit') return `Sign a permit for exactly ${amt} ${what}: the deposit zap may take that much from your wallet, once. Signing sends nothing and costs no gas.`;
  if (via === 'permit2') return `Sign a Permit2 transfer of exactly ${amt} ${what} to the deposit zap, once. Signing sends nothing and costs no gas.`;
  if (via === 'allowance') return `Approve exactly ${amt} ${what} for the deposit zap in your wallet. It takes no more than that. The approval is a transaction and costs gas.`;
  if (via === 'approve-permit2') return `Approve exactly ${amt} ${what} for Permit2 in your wallet, then sign one transfer of that amount. The approval is a transaction and costs gas.`;
  return `The deposit zap may already take ${amt} ${what} from your wallet, so there is nothing to sign.`;
}
const pct = (bps) => `${Number(bps) / 100}%`;
/// Joins slot `slot` paying `amount` of ETH (`pay: 'eth'`) or of the pair's token (`'token'`, by Permit2 or an exact approval): the wallet proves the deposit, and the zap
/// swaps, adds liquidity and deposits it, as one transaction. Refuses a dead-end refund, a missing zap, an unset bound.
export async function join({ wallet, c, dep, slot, pay, amount, via = 'permit2', sel, confirm, onStage, address, fmt = { lp: String, token: String }, timeoutMs }) {
  if (!slot?.zap) throw said('This slot is not open for deposits. Nothing was sent.');
  if (pay !== 'eth' && pay !== 'token') throw said('Pick ETH or the token to pay with. Nothing was sent.');
  if (!address) throw said('Connect an Ethereum wallet first.');
  screenTarget(address, slot, 'account');
  const q = await quoteJoin({ c, dep, slot, pay, amount, sel });
  const note = `Price limit ${pct(q.bps)}: if the price moves further against you, nothing is deposited and only gas is spent. Any change (up to ${fmt.lp(q.change)} LP) comes back to your wallet.`;
  const what = slot.tokenSymbol, amt = fmt.token(amount);
  const more = pay === 'token' ? askText(via === 'permit2' ? 'approve-permit2' : 'allowance', amt, what) : '';
  const r = await wallet.zapDeposit(slot.id, q.units, { pay: { kind: pay, amount: BigInt(amount), via }, note, more, payText: `${pay === 'eth' ? 'ETH' : what}, plus network gas`, confirm, onStage, ...(timeoutMs != null ? { timeoutMs } : {}) });
  return { ...r, quote: q };
}

// ---- JOIN with LP tokens the holder already has: the slot's LpDepositZap -----------------------------------------------------------------------------
/// Whether the slot's LpDepositZap is there and is this slot's: code at the address the deployment names, its CHAIN, ASSET, LP, WRAPPER and PERMIT2 the deployment's, and its LP_PER_UNIT the
/// same as the slot's quote zap's. → { per } or null (never throws). The page offers "I already hold liquidity tokens" only on a yes: with no address set, it asks nothing.
export async function lpZapLive(c, dep, slot, sel) {
  try {
    if (!slot?.lpZap || !isAddr(slot.lpZap) || !slot.lp) return null;
    const code = await c.rpc('eth_getCode', [slot.lpZap, 'latest']);
    if (!code || code === '0x' || String(code).length < 4) return null;
    const ask = (k) => c.read(slot.lpZap, `0x${sel[k]}`);
    const [chain, asset, lp, wrapper, permit2, unit] = await Promise.all(['lpZapChain', 'lpZapAsset', 'lpZapLp', 'lpZapWrapper', 'lpZapPermit2', 'lpPerUnit'].map(ask));
    const who = (w) => '0x' + String(w || '').replace(/^0x/, '').padStart(64, '0').slice(-40).toLowerCase();
    if (who(chain) !== lc(dep.chain) || asWord(asset) !== BigInt(slot.id) || who(lp) !== lc(slot.lp) || who(wrapper) !== lc(slot.wrapper) || who(permit2) !== PERMIT2) return null;
    const per = asWord(unit);
    if (per <= 0n || per !== await lpPerUnitOf(c, slot, sel)) return null;   // the quote zap and the deposit zap must name one unit
    return { per };
  } catch { return null; }
}
/// What `holder` can deposit of the slot's LP: its balance, the whole units that makes (floor), the LP they cost, and the dust under one unit that stays in the wallet.
export async function lpHolding(c, slot, holder, per, sel) {
  const balance = asWord(await c.read(slot.lp, `0x${sel.balanceOf}${addrWord(holder)}`));
  const units = balance / per;
  return { balance, per, units, take: units * per, dust: balance - units * per };
}
/// Deposits `units` of LP tokens the holder has: the wallet signs or approves for exactly `units * LP_PER_UNIT` and nothing else, the zap takes exactly that, no swap and no price.
export async function joinLp({ wallet, c, dep, slot, units, sel, confirm, onStage, address, timeoutMs }) {
  if (!slot?.lpZap) throw said('This slot takes no liquidity tokens here. Nothing was sent.');
  if (!address) throw said('Connect an Ethereum wallet first.');
  screenTarget(address, slot, 'account');
  const live = await lpZapLive(c, dep, slot, sel);
  if (!live) throw said('This pool is not taking liquidity tokens just now. Nothing was sent.');
  const u = BigInt(units);
  if (u <= 0n) throw said('That is less than one unit of the pool. Nothing was sent.');
  const need = u * live.per;
  if ((await lpHolding(c, slot, address, live.per, sel)).balance < need) throw said('You hold less than that. Nothing was sent.');
  const r = await wallet.zapDeposit(slot.id, u, { pay: { kind: 'lp', amount: need, via: 'auto' }, payText: `${slot.name} LP, plus network gas`, note: 'Exactly what you pay is taken, with no swap and no price in between. What is under one unit stays in your wallet.', confirm, onStage, ...(timeoutMs != null ? { timeoutMs } : {}) });
  return { ...r, units: u, lp: need };
}

// ---- LEAVE: the terms, the box ------------------------------------------------------------------------------------------------------------
const TERMS_TYPES = ['uint8', 'address', 'uint256', 'uint64', 'bytes32', 'uint256', 'address'];
/// Terms as LpExitBoxes reads them: `kind` 'lp' | 'eth' | 'token', the recipient, the least paid before the deadline (kind's base units), the deadline (unix seconds), a fresh salt,
/// the tip (0: the settler is the reader's own account) and the settler (zero: only the recipient before the deadline).
export function makeTerms({ kind, recipient, minOut, deadline, salt, tip = 0n, settler = ZERO }) {
  if (!(kind in KIND)) throw said('Pick what to be paid in. Nothing was sent.');
  if (!/^0x[0-9a-f]{64}$/i.test(String(salt))) throw said('The exit has no salt. Nothing was sent.');
  return { kind: KIND[kind], recipient: lc(recipient), minOut: BigInt(minOut), deadline: BigInt(deadline), salt: lc(salt), tip: BigInt(tip), settler: lc(settler) };
}
export function encodeTerms(t) {
  return word(t.kind) + addrWord(t.recipient) + word(t.minOut) + word(t.deadline) + lc(t.salt).replace(/^0x/, '') + word(t.tip) + addrWord(t.settler);
}
/// CREATE2 (EIP-1014): the address `deployer` makes with `salt` (32 bytes, hex) over `codeHash`, worked out with the page's `keccak`.
export function create2(deployer, salt, codeHash, keccak) {
  const hexBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  const raw = (x) => lc(x).replace(/^0x/, '');
  return '0x' + hexOf(keccak(hexBytes('ff' + raw(deployer) + raw(salt) + raw(codeHash)))).slice(24);
}
/// The box address of terms: LpExitBoxes' `boxOf`, worked out here (never taken from an RPC alone): CREATE2 of `exitBoxes` over keccak(abi.encode(terms)) and the code hash.
export function boxOfLocal(t, { exitBoxes, codeHash, keccak }) {
  const enc = Uint8Array.from(encodeTerms(t).match(/../g), (x) => parseInt(x, 16));
  return create2(exitBoxes, '0x' + hexOf(keccak(enc)), codeHash, keccak);
}
export const settleData = (t, sel) => `0x${sel.settle}${encodeTerms(t)}`;

/// What a leave will do, from reads only: the amount, the exit's own quote, the bound under it, the terms and their box. Nothing is signed or sent.
/// `paid` is what the exit pays in value units (the wallet's own arithmetic), `settler` the account that settles a swapping payout (the reader's own, or a relay).
export async function planLeave({ c, dep, slot, units, kind, recipient, settler, paid, now = Math.floor(Date.now() / 1000), keccak, sel, rand, deadlineSecs = EXIT_DEADLINE_SECS }) {
  if (!slot?.exitBoxes || !slot?.zap) throw said('Leaving through this slot is not set up here. Nothing was sent.');
  if (!(kind in KIND)) throw said('Pick what to be paid in. Nothing was sent.');
  const to = screenTarget(recipient, slot, 'recipient');
  const who = kind === 'lp' ? ZERO : screenTarget(settler || recipient, slot, 'settler');
  const amount = BigInt(paid) * UNIT;
  if (amount <= 0n) throw said('There is nothing to take out. Nothing was sent.');
  const quote = asWord(await c.read(slot.zap, `0x${sel.quoteOut}${word(amount)}${word(KIND[kind])}`));
  if (quote <= 0n) throw said('The pool would pay nothing for that just now. Try again, or take it as liquidity.');
  const minOut = underQuote(quote, boundBps(slot));
  const salt = '0x' + hexOf(rand(32));
  const terms = makeTerms({ kind, recipient: to, minOut, deadline: now + deadlineSecs, salt, tip: 0n, settler: who });
  const codeHash = '0x' + asWord(await c.read(slot.exitBoxes, `0x${sel.boxCodeHash}`)).toString(16).padStart(64, '0');
  const box = boxOfLocal(terms, { exitBoxes: slot.exitBoxes, codeHash, keccak });
  const theirs = asWord(await c.read(slot.exitBoxes, `0x${sel.boxOf}${encodeTerms(terms)}`));
  if ('0x' + theirs.toString(16).padStart(40, '0') !== box) throw said('The node answered with another box address than the one worked out here. Nothing was sent. Try again in a moment.');
  return { terms, box, quote, minOut, amount, units: BigInt(units), paid: BigInt(paid), kind, bps: boundBps(slot) };
}

// ---- LEAVE: the record of an exit (the terms are the address: lose them and the box is still found only by them) ----------------------------
const jobKey = (pub) => `tacit-tide-exits-v1:${String(pub).slice(0, 16)}`;
// A record kept by an older page, or damaged, would stop the panel drawing: only one whose terms and amounts still read is kept.
const wholeExit = (x) => {
  try {
    if (!x || x.v !== 1 || !isAddr(x.box) || !x.terms || typeof x.terms !== 'object' || Array.isArray(x.terms) || !Number.isInteger(Number(x.slot)) || Number(x.slot) <= 0) return false;
    const t = termsIn(x.terms);
    return [0, 1, 2].includes(t.kind) && isAddr(t.recipient) && isAddr(t.settler) && /^0x[0-9a-f]{64}$/i.test(String(t.salt)) && t.minOut >= 0n && t.deadline >= 0n && t.tip >= 0n && BigInt(x.paid) >= 0n && BigInt(x.units) >= 0n;
  } catch { return false; }
};
export function readExits(pub, storage = globalThis.localStorage) {
  try { const j = JSON.parse(storage.getItem(jobKey(pub)) || '[]'); return Array.isArray(j) ? j.filter(wholeExit) : []; } catch { return []; }
}
export function writeExits(pub, list, storage = globalThis.localStorage) {
  try { if (list.length) storage.setItem(jobKey(pub), JSON.stringify(list)); else storage.removeItem(jobKey(pub)); } catch { /* the page shows what it knows */ }
}
const termsOut = (t) => ({ kind: t.kind, recipient: t.recipient, minOut: String(t.minOut), deadline: String(t.deadline), salt: t.salt, tip: String(t.tip), settler: t.settler });
const termsIn = (t) => ({ kind: Number(t.kind), recipient: t.recipient, minOut: BigInt(t.minOut), deadline: BigInt(t.deadline), salt: t.salt, tip: BigInt(t.tip), settler: t.settler });
export const exitRecord = (slot, plan, extra = {}) => ({ v: 1, slot: slot.id, box: plan.box, terms: termsOut(plan.terms), units: String(plan.units), paid: String(plan.paid), quote: String(plan.quote), at: Date.now(), state: 'making', ...extra });
export const exitTerms = (rec) => termsIn(rec.terms);

/// Leaves: the private exit of `units` of the slot to the box of `plan`. The record is kept before the spend is sent, so a closed tab still finds the box.
export async function leave({ wallet, slot, plan, pub, onStage, confirm, storage, timeoutMs }) {
  const list = readExits(pub, storage), rec = exitRecord(slot, plan);
  writeExits(pub, [...list, rec], storage);
  // once the spend is proved its bytes are kept by the wallet (a leader may take it, or it may be forced later), so its box must stay findable
  let proved = false;
  const stage = (st, info) => { if (st === 'proof' || st === 'accepted') proved = true; onStage?.(st, info); };
  try {
    await wallet.send(slot.id, plan.units, plan.box, { onStage: stage, confirm, ...(timeoutMs != null ? { timeoutMs } : {}) });
  } catch (e) {
    // refused before any proof (a locked wallet, a cancel, a fee refusal) or said outright that nothing was sent: the record goes, and the box stays empty
    if (!proved || e?.code === 4001 || /Nothing was sent|Cancelled/.test(String(e?.message || e))) writeExits(pub, readExits(pub, storage).filter((x) => x.box !== rec.box), storage);
    throw e;
  }
  writeExits(pub, readExits(pub, storage).map((x) => (x.box === rec.box ? { ...x, state: 'sent' } : x)), storage);
  return rec;
}

/// A Tide Pool address a private send may go to: `tacit2:` and hex (a short address, or a whole one). An Ethereum account is not one: paying out to it is EXIT, which goes through a box with
/// a price limit; the wallet would take a typed account as an exit with no limit at all, so it is refused here, in plain words.
export function screenPoolAddress(raw) {
  const s = String(raw || '').trim();
  if (!s) throw said('Paste the Tide Pool address to send to.');
  if (/^0x[0-9a-f]{40}$/i.test(s)) throw said('That is an Ethereum account. To take liquidity out to one, use EXIT: it pays through a box with a price limit. Nothing was sent.');
  if (!/^tacit2:[0-9a-f]{16,}$/i.test(s) || s.length > 20000) throw said('Paste a Tide Pool address: it starts with tacit2: and is hex after that. Nothing was sent.');
  return s;
}
/// Sends `units` of the slot privately to another Tide Pool address, inside the pool: no Ethereum transaction, the leader takes the spend into a block.
export async function sendPrivate({ wallet, slot, units, to, onStage, confirm, timeoutMs }) {
  const dest = screenPoolAddress(to), u = BigInt(units);
  if (u <= 0n) throw said('That is less than one unit of the pool. Nothing was sent.');
  return wallet.send(slot.id, u, dest, { onStage, confirm, ...(timeoutMs != null ? { timeoutMs } : {}) });
}

/// Whether an exit may be settled now, by asking Ethereum to run the settle from `from` (read only). → { ok, late, why }
/// When Ethereum will not run it, what is waiting for the box says why: nothing there yet (or paid), or a price past the exit's limit.
export async function canSettle({ c, dep = null, slot, rec, from, now = Math.floor(Date.now() / 1000), sel }) {
  const t = exitTerms(rec), late = BigInt(now) > t.deadline;
  try { await c.rpc('eth_call', [{ from, to: slot.exitBoxes, data: settleData(t, sel) }, 'latest']); return { ok: true, late, why: '' }; }
  catch (e) {
    const m = String(e?.message || e?.data || e || '');
    if (m.includes(sel.errNotSettler) || /NotSettler/.test(m)) return { ok: false, late, why: 'This account may not settle this payout before its deadline.' };
    // what the box holds, plus what the chain has credited it and the settle collects first (unread: the plain answer below)
    const word0 = async (to, data) => { try { return asWord(await c.read(to, data)); } catch { return null; } };
    const [held, owed] = await Promise.all([
      word0(slot.wrapper, `0x${sel.balanceOf}${addrWord(rec.box)}`),
      dep?.chain && sel.owed ? word0(dep.chain, `0x${sel.owed}${word(slot.id)}${addrWord(rec.box)}`) : Promise.resolve(0n),
    ]);
    if (held == null || owed == null) return { ok: false, late, why: late ? 'Nothing has reached the box yet, or it has been paid.' : 'The exit has not reached its box yet: a block has to take it in first.' };
    if (held + owed === 0n) {
      if (rec.state === 'making') return { ok: false, late, empty: true, why: 'Nothing has reached this box, and this exit was never confirmed as sent. If your balance did not go down, it was not sent: FORGET it.' };
      return { ok: false, late, empty: true, why: late ? 'This box is empty: it has been paid, or its exit never landed. FORGET it once you have your payout.' : 'The exit has not reached its box yet: a block has to take it in first.' };
    }
    if (!late && t.kind !== KIND.lp) {
      const q = await word0(slot.zap, `0x${sel.quoteOut}${word(held + owed)}${word(t.kind)}`);
      if (q != null && q < t.minOut) {
        const at = new Date(Number(t.deadline) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return { ok: false, late, priced: true, why: `The price has moved past this exit's limit, so it would pay less than its minimum. Try again when the price comes back, or settle after ${at}: then it pays as LP, with no price limit.` };
      }
    }
    return { ok: false, late, why: 'Ethereum would not run this settle just now. Try again in a moment.' };
  }
}
/// Has the reader's wallet on Ethereum mainnet before anything is signed or sent: asks it to switch when it is on another network, and says in plain words when it will not.
export async function ensureMainnet(p) {
  const now = async () => { try { return BigInt(await p.request({ method: 'eth_chainId' })); } catch { throw said('Your wallet did not say which network it is on. Nothing was sent.'); } };
  if ((await now()) === 1n) return;
  try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] }); }
  catch (e) { throw said(e?.code === 4001 || e?.code === 'ACTION_REJECTED' ? 'Cancelled. Nothing was sent.' : 'Switch your wallet to Ethereum Mainnet, then try again. Nothing was sent.'); }
  if ((await now()) !== 1n) throw said('Switch your wallet to Ethereum Mainnet, then try again. Nothing was sent.');
}
/// Settles: sends `settle(terms)` from the reader's account. Before the deadline a swapping payout is paid by the named settler or the recipient; after it, LP.
export async function settle({ c, slot, rec, host, sel }) {
  const t = exitTerms(rec), from = host.address();
  if (!host.provider() || !from) throw said('Connect an Ethereum wallet to settle this.');
  if (lc(from) !== lc(t.settler) && lc(from) !== lc(t.recipient) && BigInt(Math.floor(Date.now() / 1000)) <= t.deadline && t.kind !== KIND.lp) {
    throw said('This payout can be settled only by its settler or recipient account until its deadline. Connect that account.');
  }
  const p = host.provider();
  await ensureMainnet(p);
  const hash = await p.request({ method: 'eth_sendTransaction', params: [{ from, to: slot.exitBoxes, data: settleData(t, sel), value: '0x0' }] });
  return hash;
}

// ---- what a holder has --------------------------------------------------------------------------------------------------------------------
/// What `lp` base units of the slot's LP are worth, from the pair's reserves now (public reads, naming no one): { token (its base units), eth (wei) }.
export async function lpWorth(c, dep, slot, lp, sel) {
  const l = BigInt(lp);
  if (l <= 0n) return { token: 0n, eth: 0n };
  if (slot.kindOfPair === 'precision') {
    const [r0, r1, ts] = await Promise.all([c.read(slot.pool, `0x${sel.reserve0}`), c.read(slot.pool, `0x${sel.reserve1}`), c.read(slot.pool, `0x${sel.totalSupply}`)]);
    const t = asWord(ts);
    return t ? { eth: l * asWord(r0) / t, token: l * asWord(r1) / t } : { token: 0n, eth: 0n };
  }
  const [r, s] = await Promise.all([c.read(slot.pair, `0x${sel.getReserves}`), c.read(slot.pair, `0x${sel.totalSupply}`)]);
  const ts = asWord(s);
  if (!ts) return { token: 0n, eth: 0n };
  const wethFirst = BigInt(dep.weth) < BigInt(slot.token);
  return { eth: l * asWord(r, wethFirst ? 0 : 1) / ts, token: l * asWord(r, wethFirst ? 1 : 0) / ts };
}
// ---- yield and totals: read from Ethereum, nothing assumed ---------------------------------------------------------------------------------------
const isqrt = (n) => { if (n < 2n) return n; let x = n, y = (x + 1n) >> 1n; while (y < x) { x = y; y = (x + n / x) >> 1n; } return x; };
/// What one LP token of a Uniswap V2 pair is worth in the pair's own terms, x 1e18: sqrt(reserve0 * reserve1) / totalSupply. With nobody adding or removing liquidity it grows only by the swap fees.
export const lpValue = (r0, r1, ts) => (BigInt(ts) > 0n ? isqrt(BigInt(r0) * BigInt(r1)) * 10n ** 18n / BigInt(ts) : 0n);
/// The growth of a value between two readings `seconds` apart, as a yearly rate (0.12 is 12%): null when either reading is missing; never below zero.
export function aprOf(vThen, vNow, seconds) {
  const a = BigInt(vThen || 0), b = BigInt(vNow || 0);
  if (a <= 0n || b <= 0n || !(Number(seconds) > 0)) return null;
  const growth = Number((b - a) * 1_000_000_000n / a) / 1e9;
  return Math.max(0, growth * 365 * 86400 / Number(seconds));
}
// A week back is asked first. An endpoint that is not an archive node cannot answer at a block that old, so a day is asked, then two hours; the window that answered is returned
// with the rate (`days`), and the page says it.
const WINDOWS = Object.freeze([7 * 86400, 86400, 2 * 3600]);
const SECS_PER_BLOCK = 12;
const stamp = async (c, tag) => Number(BigInt((await c.rpc('eth_getBlockByNumber', [tag, false]))?.timestamp));
async function overWindows(c, windows, readAt) {
  const head = Number(BigInt(await c.rpc('eth_blockNumber', [])));
  for (const w of windows) {
    try {
      const tag = '0x' + Math.max(1, head - Math.round(w / SECS_PER_BLOCK)).toString(16);
      const [then, now, t0, t1] = await Promise.all([readAt(tag), readAt('latest'), stamp(c, tag), stamp(c, 'latest')]);
      const seconds = t1 - t0;
      if (then == null || now == null || !(seconds > 0)) continue;
      return { then, now, seconds, days: seconds / 86400 };
    } catch { /* not answered at that depth: a shorter window */ }
  }
  return null;
}
/// What one LP share of a Precision pool (a constant-product curve over a fixed price band, zFi's PrecisionPool) is worth in the pool's own terms, x 1e18. The curve prices on the real
/// reserves plus virtual ones that follow the LP supply S: x = r0 + S·1e18/sqrtPHigh (ETH), y = r1 + S·sqrtPLow/1e18 (the token), so sqrt(x·y) is its liquidity and sqrt(x·y)/S the
/// liquidity per share. A swap keeps its whole input in the reserves (no hook and no creator share on this pool) but prices only the input less the fee, so x·y grows by the fee
/// alone; a proportional add or removal scales r0, r1 and S together and leaves it where it was (its rounding, which favours the pool, aside). So it grows by the swap fees, as
/// `lpValue` does for a V2 pair.
export function precisionValue(r0, r1, ts, sqrtLow, sqrtHigh) {
  const s = BigInt(ts), lo = BigInt(sqrtLow), hi = BigInt(sqrtHigh);
  if (s <= 0n || lo <= 0n || hi <= 0n) return 0n;
  const x = BigInt(r0) + s * 10n ** 18n / hi, y = BigInt(r1) + s * lo / 10n ** 18n;
  return isqrt(x * y) * 10n ** 18n / s;
}
/// The swap-fee yield of a slot's pool, as a yearly rate: the growth of the pool's value per LP share over the longest window Ethereum answers (a V2 pair's `lpValue`, a Precision
/// pool's `precisionValue`). → { apr, days } | null (never throws: a pool whose history or band cannot be read shows no rate rather than a made-up one)
export async function swapFeeApr({ c, slot, sel, windows = WINDOWS }) {
  if (slot?.kindOfPair === 'precision') {
    try {
      // the band is fixed at deploy (immutables), so it is read once, now; the reserves and the supply are read at each end of the window
      const [lo, hi] = await Promise.all([c.read(slot.pool, `0x${sel.sqrtPLow}`), c.read(slot.pool, `0x${sel.sqrtPHigh}`)]).then((w) => w.map((x) => asWord(x)));
      if (lo <= 0n || hi <= lo) return null;
      const at = async (tag) => {
        const [r0, r1, s] = await Promise.all(['reserve0', 'reserve1', 'totalSupply'].map((k) => c.rpc('eth_call', [{ to: slot.pool, data: `0x${sel[k]}` }, tag])));
        const v = precisionValue(asWord(r0), asWord(r1), asWord(s), lo, hi);
        return v > 0n ? v : null;
      };
      const got = await overWindows(c, windows, at);
      const apr = got ? aprOf(got.then, got.now, got.seconds) : null;
      return apr == null ? null : { apr, days: got.days };
    } catch { return null; }
  }
  if (slot?.kindOfPair !== 'v2') return null;
  const at = async (tag) => {
    const [r, s] = await Promise.all([c.rpc('eth_call', [{ to: slot.pair, data: `0x${sel.getReserves}` }, tag]), c.rpc('eth_call', [{ to: slot.pair, data: `0x${sel.totalSupply}` }, tag])]);
    const v = lpValue(asWord(r, 0), asWord(r, 1), asWord(s));
    return v > 0n ? v : null;
  };
  const got = await overWindows(c, windows, at);
  const apr = got ? aprOf(got.then, got.now, got.seconds) : null;
  return apr == null ? null : { apr, days: got.days };
}
/// The yield the pool's own rules add: the growth of the chain's pool per share (`pools(asset)`, value over shares) over a window in which the pool already had shares. null while the pool is empty
/// or had none at the start of the window (nothing has been earned to read).
export async function ruleApr({ c, dep, slot, sel, windows = WINDOWS.slice(0, 2) }) {
  const data = `0x${sel.pools}${word(slot.id)}`;
  const at = async (tag) => {
    const r = await c.rpc('eth_call', [{ to: dep.chain, data }, tag]), pool = asWord(r, 0), shares = asWord(r, 1);
    return shares > 0n && pool > 0n ? pool * 10n ** 18n / shares : null;
  };
  const got = await overWindows(c, windows, at);
  const apr = got ? aprOf(got.then, got.now, got.seconds) : null;
  return apr == null ? null : { apr, days: got.days };
}
/// What the whole slot holds: the chain's pool in value units, as LP, and as the pair's two tokens. All zero while it is empty.
export async function poolTotal({ c, dep, slot, sel }) {
  const units = asWord(await c.read(dep.chain, `0x${sel.pools}${word(slot.id)}`), 0);
  if (units <= 0n) return { units: 0n, lp: 0n, worth: { token: 0n, eth: 0n } };
  const lp = units * await lpPerUnitOf(c, slot, sel);
  return { units, lp, worth: await lpWorth(c, dep, slot, lp, sel) };
}

/// The reader's positions: for each slot with a private balance (value units, the wallet's `balances()`), the LP it is and what that is worth now.
export async function positions({ c, dep, slots, balances, sel }) {
  const out = [];
  for (const slot of Object.values(slots)) {
    const units = BigInt(balances?.[slot.id] || 0);
    if (units <= 0n) continue;
    const per = await lpPerUnitOf(c, slot, sel).catch(() => null);
    if (!per) continue;
    const lp = units * per, worth = await lpWorth(c, dep, slot, lp, sel).catch(() => null);
    out.push({ slot, units, lp, worth });
  }
  return out;
}

// ---- where a deposit or an exit is: the stage model --------------------------------------------------------------------------------------------
// From real state only: the node's receipt of the spend (queued, building, landed, refused), Ethereum's `height()`, and the deposit's own transaction. It promises no time: the one
// range said ("usually 5 to 40 minutes") is of proving. A page hands each stage change to `globalThis.lunaWait?.show(stage)` (the animation, made apart), and keeps the stage text
// in an element with role="status" aria-live="polite".
export const STAGES = Object.freeze(['sent', 'waiting', 'proving', 'landing', 'done']);
const ENDED = new Set(['done', 'refused', 'reverted']);
export const WAIT_SHOW_MS = 10 * 60e3;   // an item that has ended is shown this long, then forgotten
/// Where `item` ({ id, kind: 'join' | 'move' | 'exit', tx? }) is, from `read`: { receipt: { status, height?, expectedHeight?, error? } | null, chainHeight: number | null,
/// tx: 'mined' | 'reverted' | null, down: bool } (down: the node did not answer), and `last`, the stage shown before. → { stage, stale?, height?, error? }
export function waitStage(item, read = {}, last = null) {
  const r = read.receipt || null, h = Number(read.chainHeight);
  if (read.tx === 'reverted') return { stage: 'reverted' };
  if (read.down && !r) return { stage: last && !ENDED.has(last) ? last : (item.tx ? 'sent' : 'waiting'), stale: true };
  if (r?.status === 'refused') return { stage: 'refused', error: r.error ? String(r.error) : '' };
  if (r?.status === 'landed') return { stage: Number.isFinite(h) && h >= Number(r.height) && Number(r.height) > 0 ? 'done' : 'landing', height: Number(r.height) || null };
  if (r?.status === 'building') return { stage: Number.isFinite(h) && Number(r.expectedHeight) > 0 && h >= Number(r.expectedHeight) ? 'landing' : 'proving' };
  // a deposit's spend is with the node before its transaction is out: until Ethereum has mined that, the deposit is still being sent
  if (item.tx && read.tx !== 'mined') return { stage: 'sent' };
  return { stage: 'waiting', ...(r?.status === 'missing' ? { missing: true } : {}) };
}
/// The item as it stands after `read`: its stage, whether the reading is stale, and when it ended (kept for WAIT_SHOW_MS). Never mutates.
export function stepWait(item, read, now = Date.now()) {
  const w = waitStage(item, read, item.stage || null), out = { ...item, stage: w.stage, stale: !!w.stale, height: w.height ?? item.height ?? null, error: w.error || '', missing: !!w.missing };
  if (ENDED.has(w.stage) && !item.endedAt) out.endedAt = now;
  return out;
}
/// The items still worth showing at `now` (an ended one only for WAIT_SHOW_MS).
export const liveWaits = (items, now = Date.now()) => items.filter((x) => !x.endedAt || now - Number(x.endedAt) < WAIT_SHOW_MS);
// what is in flight is kept in this browser, by the sign-in (a spend's receipt id is public: it is the hash of what was sent), so a reload finds it again
const waitKey = (pub) => `tacit-tide-wait-v1:${String(pub).slice(0, 16)}`;
const RECEIPT_ID = /^[0-9a-f]{8,128}$/i;
export function readWaits(pub, storage = globalThis.localStorage) {
  try { const j = JSON.parse(storage.getItem(waitKey(pub)) || '[]'); return Array.isArray(j) ? j.filter((x) => x && x.v === 1 && RECEIPT_ID.test(String(x.id)) && ['join', 'move', 'exit', 'send'].includes(x.kind)) : []; } catch { return []; }
}
export function writeWaits(pub, list, storage = globalThis.localStorage) {
  try { if (list.length) storage.setItem(waitKey(pub), JSON.stringify(list)); else storage.removeItem(waitKey(pub)); } catch { /* the page shows what it knows */ }
}
/// Starts following a spend: `id` is the node's receipt id (hex), `tx` the deposit's Ethereum transaction (a join or a move; none for an exit). Once only per id.
export function addWait(pub, { id, kind, slot = 1, tx = null, at = Date.now(), units = null, box = null }, storage = globalThis.localStorage) {
  const key = String(id || '').replace(/^0x/, '');
  if (!pub || !RECEIPT_ID.test(key) || !['join', 'move', 'exit', 'send'].includes(kind)) return readWaits(pub, storage);
  const list = readWaits(pub, storage);
  if (list.some((x) => x.id === key)) {   // already followed: only a transaction hash it did not have yet is added
    const same = list.map((x) => (x.id === key && tx && !x.tx ? { ...x, tx: String(tx) } : x));
    writeWaits(pub, same, storage);
    return same;
  }
  const next = [...list, { v: 1, id: key, kind, slot: Number(slot), tx: tx ? String(tx) : null, at: Number(at), units: units == null ? null : String(units), box: box ? lc(box) : null }];
  writeWaits(pub, next, storage);
  return next;
}
/// Changes what is kept of one followed spend (its stage, when it ended).
export function patchWait(pub, id, patch, storage = globalThis.localStorage) {
  writeWaits(pub, readWaits(pub, storage).map((x) => (x.id === String(id).replace(/^0x/, '') ? { ...x, ...patch } : x)), storage);
}
/// The pool's state line, from Ethereum's `height()` and the node's count of deposits waiting for a block (null when unknown). '' when the height is unknown.
export function stateText({ height = null, deposits = null } = {}) {
  const h = Number(height);
  if (height == null || !Number.isInteger(h) || h < 0) return '';
  const wait = Number.isInteger(Number(deposits)) && deposits != null && Number(deposits) > 0 ? ` :: ${Number(deposits)} DEPOSIT${Number(deposits) === 1 ? '' : 'S'} WAITING FOR A BLOCK` : '';
  return `// BLOCK ${h} :: ${h === 0 ? 'NOTHING LANDED YET' : 'LANDED'}${wait}`;
}
const reasonText = (e) => { const m = String(e || '').replace(/\s+/g, ' ').trim(); return m && m.length <= 160 && !/[{}<>\[\]]|0x[0-9a-f]{8,}|https?:/i.test(m) ? m.replace(/[.!?]*$/, '') : ''; };
/// The words for a stage, in plain terms. `kind`: what is in flight. Nothing is promised but what the stage is.
export function waitText(stage, { kind = 'join', error = '', stale = false, missing = false } = {}) {
  const own = kind === 'exit' || kind === 'send';   // spends that leave the private balance: nothing sits in a deposit box to send back
  const base = {
    sent: 'Sent. Waiting for Ethereum to confirm it.',
    waiting: missing ? `The leader does not list it just now. ${own ? 'Your private balance is unchanged until a block takes it in.' : 'If no block takes your deposit in, it can be sent back to your wallet after 7 days.'}` : 'Confirmed. Waiting for the leader to pick it up.',
    proving: 'The leader is proving the block that takes it in. This usually takes 5 to 40 minutes.',
    landing: 'Proved. The block is landing on Ethereum.',
    done: kind === 'exit' ? 'Landed on Ethereum. Settle it below to be paid.' : kind === 'send' ? 'Landed on Ethereum. It has reached that address inside the pool.' : 'Landed on Ethereum. It is in the pool and shows in your balance.',
    reverted: 'Ethereum refused the transaction, so nothing moved. Only the network fee was spent.',
    refused: `The leader did not take it${reasonText(error) ? `: ${reasonText(error)}` : ''}. ${own ? 'Your balance is unchanged.' : 'Your deposit is still yours: it can be sent back to your wallet after 7 days.'}`,
  }[stage] || 'Waiting.';
  return stale && !ENDED.has(stage) ? `${base} The node did not answer just now, so this is where it was last seen.` : base;
}

// ---- is it on chain: the page turns itself on when this says yes ------------------------------------------------------------------------------
/// Whether the Tide Pool is on mainnet and answers: it has code, and `height()` and `state()` read. → true | false (never throws)
export async function poolLive(c, dep, sel) {
  try {
    if (!isAddr(dep.chain)) return false;
    const code = await c.rpc('eth_getCode', [dep.chain, 'latest']);
    if (!code || code === '0x' || String(code).length < 4) return false;
    asWord(await c.read(dep.chain, `0x${sel.height}`));
    asWord(await c.read(dep.chain, `0x${sel.state}`));
    return true;
  } catch { return false; }
}

// ---- amounts typed by the reader ---------------------------------------------------------------------------------------------------------------
/// A decimal string as base units of `decimals`; null for anything that is not a plain positive decimal with at most that many places.
export function parseUnits(text, decimals) {
  const t = String(text ?? '').trim();
  if (!/^\d*\.?\d*$/.test(t) || !/\d/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  if (f.length > decimals) return null;
  return BigInt(w || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
/// A share of what the reader can send: `pct` percent (1 to 100) of `max` value units.
export const shareOf = (max, pct) => BigInt(max) * BigInt(Math.min(100, Math.max(0, Math.floor(Number(pct) || 0)))) / 100n;
