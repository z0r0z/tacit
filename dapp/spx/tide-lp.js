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
export const EXIT_DEADLINE_SECS = 2 * 3600; // long enough for the spend's block (5 to 20 minutes) and a settle; after it the payout is LP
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
  zapInEth: 'zapInEth((bytes32,uint256,uint256,bytes32,address))', zapInToken: 'zapInToken((bytes32,uint256,uint256,bytes32,address),uint256)',
  zapInTokenPermit2: 'zapInTokenPermit2((bytes32,uint256,uint256,bytes32,address),uint256,uint256,uint256,bytes)', errNotSettler: 'NotSettler()',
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
      deadEnds: Object.freeze([ZERO, s.zap, s.pair, s.pool, dep.weth, s.token, s.wrapper, dep.chain, PERMIT2, s.exitBoxes, dep.boxes].filter(Boolean).map(lc)),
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
export function joinWarnings(slot, ethWei) {
  const w = [];
  if (slot.kindOfPair === 'precision' && BigInt(ethWei || 0) > THIN_WARN_WEI) w.push('This pool is thin: a large deposit moves its price, and someone can profit from that before your transaction lands. Try less than 1 ETH at a time.');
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
/// Joins slot `slot` paying `amount` of ETH (`pay: 'eth'`) or of the pair's token (`'token'`, by Permit2 or an exact approval): the wallet proves the deposit, and the zap
/// swaps, adds liquidity and deposits it, as one transaction. Refuses a dead-end refund, a missing zap, an unset bound.
export async function join({ wallet, c, dep, slot, pay, amount, via = 'permit2', sel, confirm, onStage, address }) {
  if (!slot?.zap) throw said('This slot is not open for deposits. Nothing was sent.');
  if (pay !== 'eth' && pay !== 'token') throw said('Pick ETH or the token to pay with. Nothing was sent.');
  if (!address) throw said('Connect an Ethereum wallet first.');
  screenTarget(address, slot, 'account');
  const q = await quoteJoin({ c, dep, slot, pay, amount, sel });
  const per = (bps) => `${Number(bps) / 100}%`;
  const note = `Your payment buys the pool's liquidity share in one transaction, and its deposit into the Tide Pool is private once a block takes it in. If the price moves more than ${per(q.bps)} against you before it lands, the transaction fails and only its gas is spent. Up to ${per(q.bps)} of the liquidity share (the change) comes back to your wallet as ordinary liquidity tokens.`;
  const more = pay === 'token' && via === 'permit2'
    ? 'The token has no signing of its own here, so Permit2 moves it: your wallet first approves exactly this amount for Permit2, then you sign once for this deposit.'
    : pay === 'token' ? 'Your wallet first approves exactly this amount for the zap, then sends the deposit.' : '';
  const r = await wallet.zapDeposit(slot.id, q.units, { pay: { kind: pay, amount: BigInt(amount), via }, note, more, payText: `${pay === 'eth' ? 'ETH' : slot.tokenSymbol}, plus network gas`, confirm, onStage });
  return { ...r, quote: q };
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
export function readExits(pub, storage = globalThis.localStorage) {
  try { const j = JSON.parse(storage.getItem(jobKey(pub)) || '[]'); return Array.isArray(j) ? j.filter((x) => x && x.v === 1 && isAddr(x.box) && x.terms) : []; } catch { return []; }
}
export function writeExits(pub, list, storage = globalThis.localStorage) {
  try { if (list.length) storage.setItem(jobKey(pub), JSON.stringify(list)); else storage.removeItem(jobKey(pub)); } catch { /* the page shows what it knows */ }
}
const termsOut = (t) => ({ kind: t.kind, recipient: t.recipient, minOut: String(t.minOut), deadline: String(t.deadline), salt: t.salt, tip: String(t.tip), settler: t.settler });
const termsIn = (t) => ({ kind: Number(t.kind), recipient: t.recipient, minOut: BigInt(t.minOut), deadline: BigInt(t.deadline), salt: t.salt, tip: BigInt(t.tip), settler: t.settler });
export const exitRecord = (slot, plan, extra = {}) => ({ v: 1, slot: slot.id, box: plan.box, terms: termsOut(plan.terms), units: String(plan.units), paid: String(plan.paid), quote: String(plan.quote), at: Date.now(), state: 'making', ...extra });
export const exitTerms = (rec) => termsIn(rec.terms);

/// Leaves: the private exit of `units` of the slot to the box of `plan`. The record is kept before the spend is sent, so a closed tab still finds the box.
export async function leave({ wallet, slot, plan, pub, onStage, confirm, storage }) {
  const list = readExits(pub, storage), rec = exitRecord(slot, plan);
  writeExits(pub, [...list, rec], storage);
  try {
    await wallet.send(slot.id, plan.units, plan.box, { onStage, confirm });
  } catch (e) {
    // nothing left the wallet before the spend was accepted: the record goes, and the box stays empty
    if (e?.said || e?.code === 4001 || /Nothing was sent|Cancelled/.test(String(e?.message || e))) writeExits(pub, readExits(pub, storage).filter((x) => x.box !== rec.box), storage);
    throw e;
  }
  writeExits(pub, readExits(pub, storage).map((x) => (x.box === rec.box ? { ...x, state: 'sent' } : x)), storage);
  return rec;
}

/// Whether an exit may be settled now, by asking Ethereum to run the settle from `from` (read only). → { ok, late, why }
export async function canSettle({ c, slot, rec, from, now = Math.floor(Date.now() / 1000), sel }) {
  const t = exitTerms(rec), late = BigInt(now) > t.deadline;
  try { await c.rpc('eth_call', [{ from, to: slot.exitBoxes, data: settleData(t, sel) }, 'latest']); return { ok: true, late, why: '' }; }
  catch (e) {
    const m = String(e?.message || e?.data || e || '');
    if (m.includes(sel.errNotSettler) || /NotSettler/.test(m)) return { ok: false, late, why: 'This account may not settle this payout before its deadline.' };
    return { ok: false, late, why: late ? 'Nothing has reached the box yet, or it has been paid.' : 'The exit has not reached its box yet: a block has to take it in first.' };
  }
}
/// Settles: sends `settle(terms)` from the reader's account. Before the deadline a swapping payout is paid by the named settler or the recipient; after it, LP.
export async function settle({ c, slot, rec, host, sel }) {
  const t = exitTerms(rec), from = host.address();
  if (!host.provider() || !from) throw said('Connect an Ethereum wallet to settle this.');
  if (lc(from) !== lc(t.settler) && lc(from) !== lc(t.recipient) && BigInt(Math.floor(Date.now() / 1000)) <= t.deadline && t.kind !== KIND.lp) {
    throw said('This payout can be settled only by its settler or recipient account until its deadline. Connect that account.');
  }
  const p = host.provider();
  if (BigInt(await p.request({ method: 'eth_chainId' })) !== 1n) await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x1' }] });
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
