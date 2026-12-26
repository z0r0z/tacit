// The Tide Pool's own flows on the SPX page, for anyone (not only V1 holders): JOIN (ETH or the pair's token in, one transaction, a private LP note out),
// LEAVE (a private exit paid to an LpExitBoxes box that pays LP, ETH or the token), and what a holder has there.
//
// Everything here is plain functions over a deployment record (`dep`, dapp/spx/tide.js `TIDE`) and a chain reader `c = { rpc, read }`. The page hands in the chain
// reader of the private route (so a read that names the reader's account or amounts never goes anywhere else) and the Starfish wallet; nothing here fetches.
//
// What is bounded, and by whom: a join's deposit amount is the zap's own quote less BPS (a call that buys less LP than the amount reverts, costing only gas), and a
// leave's `minOut` is the zap's own quote of the exit less BPS. Both bounds are always set; the thin TAC/ETH pool's is the tighter.
// An exit is settled for the reader by a relay (server/tide-exit.mjs): the terms name it as the settler and give it a share of the exit as the tip, so the reader's own
// account sends nothing and is never tied to who was paid. Where no relay takes it, the reader's account is named instead, and settling it from there links the two
// (the page says so). A swapping payout (ETH or the token) is settled before its deadline only by the settler or the recipient (contracts/starfish/src/LpExitBoxes.sol);
// after the deadline anyone may settle it, as LP.

export const UNIT = 10n ** 10n;
export const BPS_DEFAULT = 30n;            // the room under the zap's quote a join or a leave keeps
export const BPS_THIN = 10n;               // the thin TAC/ETH Precision pool
export const THIN_WARN_WEI = 10n ** 18n;   // over about 1 ETH into the thin pool, the page says so
export const EXIT_DEADLINE_SECS = 2 * 3600; // long enough for the spend's block (proving usually takes 5 to 40 minutes) and a settle; after it the payout is LP
export const KIND = Object.freeze({ lp: 0, eth: 1, token: 2 });
// An exit a device with nothing kept can find again (`planLeave`, `recoverExits`): its box's terms are made only of what the key and Ethereum give back. The salt comes from the
// key (the wallet's `exitSalt(k)`); the least it pays and its deadline come from one reference block, the chain's head rounded down to REF_STEP, and that block's index modulo
// REF_MOD rides in the exit's payout (the wallet keeps back the few shares that make it so). A recovery reads the payout and the block it landed in from the block's `Published`
// log and gets the reference block back: it must lie within REF_STEP * REF_MOD blocks (about 4.5 days) before the landing.
export const REF_STEP = 8n;
// prime, so that a pool paying a whole number of units a share still reaches every residue (the wallet's trimExit): 8 x 4093 blocks, about 4.5 days, to land in
export const REF_MOD = 4093n;
// every deadline the page has planned exits with (newest first): a recovery tries each
export const EXIT_DEADLINES = Object.freeze([BigInt(EXIT_DEADLINE_SECS)]);
// The relays an exit may name as its settler. One is paid the terms' tip by the settle call itself and can do nothing else: the box's address is the terms' hash, so who is
// paid, what and how much are fixed. Newest first; one a page has ever named stays listed, or a recovery would not find its exits.
export const EXIT_RELAYS = Object.freeze(['0x0d48f69393164031edf0d4f4bfcc812405cc2d64']);
// The tip is a share of the exit, one of these (parts in a million, at most 10%), so a recovery finds it again with nothing kept.
export const TIP_PPM = Object.freeze([10n, 20n, 50n, 100n, 200n, 500n, 1_000n, 2_000n, 5_000n, 10_000n, 20_000n, 50_000n, 100_000n]);
/// The tip of an exit paying `paid` value units at `ppm`, in the wrapper's base units (whole value units, rounded up); 0 for none.
export const tipOf = (paid, ppm) => (ppm ? ((BigInt(paid) * BigInt(ppm) + 999_999n) / 1_000_000n) * UNIT : 0n);
/// The least share whose tip is at least `need`; null when even the largest is short (the exit is too small for a relay at today's gas).
export const tipPpmFor = (paid, need) => TIP_PPM.find((p) => tipOf(paid, p) >= BigInt(need)) ?? null;
/// What is left of a bound on a whole exit of `amount` once `tip` is taken from it: a smaller exit swaps at a price no worse, so the scaled bound stays under the quote.
export const leastAfterTip = (least, amount, tip) => (BigInt(least) * (BigInt(amount) - BigInt(tip))) / BigInt(amount);
export const PUBLISHED_TOPIC = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4';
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
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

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
  // the farm a slot's LP may still be staked in (zFi src/pools/PrecisionFarm.sol): what an account has there, and taking it out to that account
  staked: 'staked(address)', unstake: 'withdraw(uint256)',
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
/// Every price limit a slot has planned exits with, newest first (`bpsPast` keeps the older ones): a recovery tries each, so changing a limit never hides an exit planned before.
export const bpsTried = (slot) => [...new Set([boundBps(slot), ...(slot.bpsPast || []).map(BigInt), slot.pool ? BPS_THIN : BPS_DEFAULT].map(String))].map(BigInt);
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
export async function join({ wallet, c, dep, slot, pay, amount, via = 'permit2', sel, confirm, onStage, address, fmt = { lp: String, token: String }, room = 0, timeoutMs }) {
  if (!slot?.zap) throw said('This slot is not open for deposits. Nothing was sent.');
  if (pay !== 'eth' && pay !== 'token') throw said('Pick ETH or the token to pay with. Nothing was sent.');
  if (!address) throw said('Connect an Ethereum wallet first.');
  screenTarget(address, slot, 'account');
  const q = await quoteJoin({ c, dep, slot, pay, amount, sel });
  const back = q.change + q.receive * BigInt(room) / 10_000n;
  const note = `Price limit ${pct(q.bps)}: if the price moves further against you, nothing is deposited and only gas is spent. Any change (up to ${fmt.change ? fmt.change(back, q) : `${fmt.lp(back)} LP`}) comes back to your wallet.`;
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
/// What `holder` can deposit of the slot's LP: what is in its wallet and, where the slot names the farm this LP was staked in (`slot.farm`), what is still staked there. `balance` is the two
/// together; then the whole units that makes (floor), the LP they cost, and the dust under one unit that stays where it is.
export async function lpHolding(c, slot, holder, per, sel) {
  const ask = (to, k) => c.read(to, `0x${sel[k]}${addrWord(holder)}`).then((w) => asWord(w));
  const [wallet, staked] = await Promise.all([ask(slot.lp, 'balanceOf'), slot.farm ? ask(slot.farm, 'staked') : 0n]);
  const balance = wallet + staked, units = balance / per;
  return { balance, wallet, staked, per, units, take: units * per, dust: balance - units * per };
}
// Smart accounts (EIP-7702) whose code takes the account's own plain signature when Permit2 asks it: each one an LP holder uses, tried on a mainnet fork (tests/tide-lp-join-fork.mjs).
export const SIGNS_PLAIN = Object.freeze(['0x63c0c19a282a1b52b07dd5a65b58948a07dae32b', '0x5a7fc11397e9a8ad41bf10bf13f22b0a63f96f6d', '0xe40ccb2d94975c51bff0c004efdfd9b3a5796fa4', '0x612373d7003d694220f7800eeaf8e3924c0951d3',
  '0x7702cb554e6bfb442cb743a7df23154544a7176c', '0xdd3ba5ed138479e28a2351b8e1201689859c68ae', '0x6c35fbcf24e57e5aa2e3aa2ca82e052499d02cf8', '0x77021100bd87b7008e5e1989d0eb38555d0d0000',
  '0xadcb814812ca5d40d44d70917fb4cf945bf45b9f', '0x80296ff8d1ed46f8e3c7992664d13b833504c2bb']);
/// How `address` pays in LP. 'auto' leaves it to the wallet, which asks for one signature wherever that is enough (the token's own permit, or Permit2). An account with code answers for its own
/// signatures: a contract account, or a smart account not known to take a plain one, approves the zap for the exact amount instead. That is one more transaction, and it works for every account.
export async function lpWay(c, slot, address) {
  const code = lc(await Promise.resolve().then(() => c.rpc('eth_getCode', [address, 'latest'])).catch(() => '0x'));
  if (code.length < 4) return 'auto';
  if (!code.startsWith('0xef0100')) return 'allowance';
  return slot.kindOfPair !== 'precision' || SIGNS_PLAIN.includes('0x' + code.slice(8)) ? 'auto' : 'allowance';   // a V2 pair's own permit reads the key's signature itself
}
/// Takes `amount` of the holder's LP out of the slot's farm into their own wallet, and waits until the wallet holds `need`. Only the staker can (`withdraw(uint256)` pays its caller), so no zap can do
/// it for them. What the farm owes them is not touched: it stays theirs to claim there.
async function unstakeLp({ c, slot, host, address, amount, need, sel, confirm, onStage, pollMs, waitMs }) {
  const p = host?.provider?.();
  if (!p) throw said('Connect the Ethereum wallet that staked this LP. Nothing was sent.');
  if (confirm && !(await confirm({ kind: 'unstake', amount: String(amount) }))) throw said('Cancelled. Nothing was sent.');
  await ensureMainnet(p);
  onStage?.('unstake', { step: 'wallet', amount: String(amount) });
  const hash = await p.request({ method: 'eth_sendTransaction', params: [{ from: address, to: slot.farm, data: `0x${sel.unstake}${word(amount)}`, value: '0x0' }] });
  onStage?.('unstake', { step: 'mining', amount: String(amount), txHash: hash });
  for (const until = Date.now() + waitMs; ; await pause(pollMs)) {
    if (await c.read(slot.lp, `0x${sel.balanceOf}${addrWord(address)}`).then((w) => asWord(w)).catch(() => 0n) >= need) { onStage?.('unstake', { step: 'done', txHash: hash }); return hash; }
    const r = await Promise.resolve().then(() => c.rpc('eth_getTransactionReceipt', [hash])).catch(() => null);
    if (r?.status === '0x0') throw said('Ethereum refused to take your LP out of the farm. Nothing moved: it is still staked there.');
    if (Date.now() >= until) throw said('Your LP is still on its way out of the farm. Once it is in your wallet, press again.');
  }
}
/// Deposits `units` of LP tokens the holder has: the wallet signs or approves for exactly `units * LP_PER_UNIT` and nothing else, the zap takes exactly that, no swap and no price.
/// What the wallet is short of is first taken out of the slot's farm, and no more than that.
export async function joinLp({ wallet, c, dep, slot, units, sel, confirm, onStage, address, host = null, timeoutMs, pollMs = 3000, waitMs = 300e3 }) {
  if (!slot?.lpZap) throw said('This slot takes no liquidity tokens here. Nothing was sent.');
  if (!address) throw said('Connect an Ethereum wallet first.');
  screenTarget(address, slot, 'account');
  const live = await lpZapLive(c, dep, slot, sel);
  if (!live) throw said('This pool is not taking liquidity tokens just now. Nothing was sent.');
  const u = BigInt(units);
  if (u <= 0n) throw said('That is less than one unit of the pool. Nothing was sent.');
  const need = u * live.per;
  const have = await lpHolding(c, slot, address, live.per, sel);
  if (have.balance < need) throw said('You hold less than that. Nothing was sent.');
  if (have.wallet < need) await unstakeLp({ c, slot, host, address, amount: need - have.wallet, need, sel, confirm, onStage, pollMs, waitMs });
  const r = await wallet.zapDeposit(slot.id, u, { pay: { kind: 'lp', amount: need, via: await lpWay(c, slot, address) }, payText: `${slot.name} LP, plus network gas`, note: 'Exactly what you pay is taken, with no swap and no price in between. What is under one unit stays in your wallet.', confirm, onStage, ...(timeoutMs != null ? { timeoutMs } : {}) });
  return { ...r, units: u, lp: need };
}

// ---- LEAVE: the terms, the box ------------------------------------------------------------------------------------------------------------
const TERMS_TYPES = ['uint8', 'address', 'uint256', 'uint64', 'bytes32', 'uint256', 'address'];
/// Terms as LpExitBoxes reads them: `kind` 'lp' | 'eth' | 'token', the recipient, the least paid before the deadline (kind's base units), the deadline (unix seconds), a fresh salt,
/// the tip (the relay's share of the exit; 0 when the reader settles) and the settler (zero: only the recipient before the deadline).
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

// ---- LEAVE: the reference block ----------------------------------------------------------------------------------------------------------
const tagOf = (n) => '0x' + BigInt(n).toString(16);
async function blockTime(c, n) {
  const b = await c.rpc('eth_getBlockByNumber', [tagOf(n), false]);
  if (!b || !/^0x[0-9a-f]+$/i.test(String(b.timestamp || ''))) throw said('Ethereum could not be read just now. Try again in a moment.');
  return BigInt(b.timestamp);
}
/// The reference block an exit is planned at now: the chain's head rounded down to REF_STEP, and its time. -> { ref, ts }
export async function refBlock(c) {
  const head = BigInt(await c.rpc('eth_blockNumber', []));
  const ref = head / REF_STEP * REF_STEP;
  return { ref, ts: await blockTime(c, ref) };
}
/// What an exit's payout must be modulo REF_MOD for reference block `ref`.
export const refResidue = (ref) => (BigInt(ref) / REF_STEP) % REF_MOD;
/// The reference block an exit's payout names, from the payout and the Ethereum block it landed in: the latest block a multiple of REF_STEP, at or before the landing, whose index
/// has the payout's residue.
export function refOf(paid, landedAt) {
  const r = BigInt(paid) % REF_MOD, top = BigInt(landedAt) / REF_STEP;
  return (top - (((top - r) % REF_MOD) + REF_MOD) % REF_MOD) * REF_STEP;
}
/// The zap's quote of an exit of `amount` (the slot token's base units) as `kind`, read at block `ref`.
export async function quoteAt(c, slot, amount, kind, ref, sel) {
  return asWord(await c.rpc('eth_call', [{ to: slot.zap, data: `0x${sel.quoteOut}${word(amount)}${word(kind)}` }, tagOf(ref)]));
}
/// The units whose exit to the slot's token pays about `want` (its base units) now, out of at most `max`: rounded up, so the figure is met at the price read. The quote bends down as the
/// amount grows (the swap's own price move), so a straight line from nothing always lands at or over `want`, and each pass closes in on it. -> { units (null: `max` pays less), gets, most }
export async function unitsForToken({ c, slot, want, max, sel }) {
  const { ref } = await refBlock(c), w = BigInt(want), quote = (u) => quoteAt(c, slot, u * UNIT, KIND.token, ref, sel);
  const most = max > 0n ? await quote(BigInt(max)) : 0n;
  if (w <= 0n || most < w) return { units: null, gets: 0n, most };
  let units = BigInt(max), gets = most;
  for (let i = 0; i < 5; i++) {
    const u = (units * w + gets - 1n) / gets;
    if (u >= units || u <= 0n) break;
    const g = await quote(u);
    if (g < w) break;
    units = u; gets = g;
  }
  return { units, gets, most };
}
async function boxCodeHashOf(c, slot, sel) { return '0x' + asWord(await c.read(slot.exitBoxes, `0x${sel.boxCodeHash}`)).toString(16).padStart(64, '0'); }

/// What a leave will do, from reads only: the reference block, the payout the wallet keeps it in (`trim(units, REF_MOD, residue)`, the wallet's `exitTrim` for the slot), the
/// exit's own quote at that block, the bound under it, the terms with the key's salt `k` (`saltOf`, the wallet's `exitSalt`) and their box. Nothing is signed or sent.
/// What the trim holds back stays in the change note: `held` says how much, so the page shows it before anything is confirmed.
/// With `relay` = { address (one of EXIT_RELAYS), need (the tip it asks now, wrapper base units) } the relay is named the settler and tipped, and `settler` is not used;
/// an exit too small for that share falls back to `settler`, and the plan says so (`relayed` false, `small` true).
export async function planLeave({ c, dep, slot, units, kind, recipient, settler, relay = null, trim, saltOf, k = 0, keccak, sel, deadlineSecs = EXIT_DEADLINE_SECS }) {
  if (!slot?.exitBoxes || !slot?.zap) throw said('Leaving through this slot is not set up here. Nothing was sent.');
  if (!(kind in KIND)) throw said('Pick what to be paid in. Nothing was sent.');
  if (typeof trim !== 'function' || typeof saltOf !== 'function') throw said('This wallet cannot make an exit your key can find again. Reload the page. Nothing was sent.');
  const to = screenTarget(recipient, slot, 'recipient');
  const through = relay && EXIT_RELAYS.includes(lc(relay.address)) ? screenTarget(relay.address, slot, 'settler') : null;
  if (BigInt(units) <= 0n) throw said('There is nothing to take out. Nothing was sent.');
  const { ref, ts } = await refBlock(c);
  const t = await trim(BigInt(units), REF_MOD, refResidue(ref));
  if (!t || BigInt(t.paid) <= 0n) throw said('That exit is too small for your key to find again. Take out a little more. Nothing was sent.');
  const paid = BigInt(t.paid), amount = paid * UNIT;
  const quote = await quoteAt(c, slot, amount, KIND[kind], ref, sel);
  if (quote <= 0n) throw said('The pool would pay nothing for that just now. Try again, or take it as liquidity.');
  const ppm = through ? tipPpmFor(paid, relay.need) : null, relayed = ppm != null, tip = relayed ? tipOf(paid, ppm) : 0n;
  const who = relayed ? through : kind === 'lp' ? ZERO : screenTarget(settler || recipient, slot, 'settler');
  const minOut = leastAfterTip(underQuote(quote, boundBps(slot)), amount, tip);
  const salt = await saltOf(Number(k));
  const terms = makeTerms({ kind, recipient: to, minOut, deadline: ts + BigInt(deadlineSecs), salt, tip, settler: who });
  const codeHash = await boxCodeHashOf(c, slot, sel);
  const box = boxOfLocal(terms, { exitBoxes: slot.exitBoxes, codeHash, keccak });
  const theirs = asWord(await c.read(slot.exitBoxes, `0x${sel.boxOf}${encodeTerms(terms)}`));
  if ('0x' + theirs.toString(16).padStart(40, '0') !== box) throw said('The node answered with another box address than the one worked out here. Nothing was sent. Try again in a moment.');
  return { terms, box, quote, minOut, amount, units: BigInt(units), paid, shares: BigInt(t.shares), held: { shares: BigInt(t.heldShares), units: BigInt(t.heldUnits) }, kind, bps: boundBps(slot), k: Number(k), ref, made: Date.now(),
    relayed, tip, small: !!through && !relayed };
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
export const exitRecord = (slot, plan, extra = {}) => ({ v: 1, slot: slot.id, box: plan.box, terms: termsOut(plan.terms), units: String(plan.units), paid: String(plan.paid), quote: String(plan.quote), at: Date.now(), state: 'making', ...(Number.isInteger(plan.k) ? { k: plan.k, ref: String(plan.ref) } : {}), ...extra });
/// Whether an exit's box can be found again from the key (its salt is the key's `k`): an exit made before that has a random salt, and only this browser's record holds its terms.
export const fromKey = (rec) => Number.isInteger(rec?.k);
/// The next salt index for an exit: past every one this browser has used. A device that starts again at 0 can only give two exits with the same terms in every other way the same
/// box, and a settle pays out the whole box.
export function nextSaltIndex(pub, storage = globalThis.localStorage) { const ks = readExits(pub, storage).map((x) => x.k).filter(Number.isInteger); return ks.length ? Math.max(...ks) + 1 : 0; }
export const exitTerms = (rec) => termsIn(rec.terms);

/// Leaves: the private exit of `units` of the slot to the box of `plan`. The record is kept before the spend is sent, so a closed tab still finds the box.
export async function leave({ wallet, slot, plan, pub, onStage, confirm, storage, timeoutMs }) {
  const list = readExits(pub, storage), rec = exitRecord(slot, plan);
  writeExits(pub, [...list, rec], storage);
  // once the spend is proved its bytes are kept by the wallet (a leader may take it, or it may be forced later), so its box must stay findable
  let proved = false;
  const stage = (st, info) => { if (st === 'proof' || st === 'accepted') proved = true; onStage?.(st, info); };
  try {
    // the exact shares the plan kept: their payout carries the reference block, so the wallet refuses (`rateMoved`) when the pool's rate no longer pays exactly that
    await wallet.send(slot.id, plan.units, plan.box, { onStage: stage, confirm, exitShares: plan.shares, exitPaid: plan.paid, ...(timeoutMs != null ? { timeoutMs } : {}) });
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
// ---- LEAVE: finding exits again from the key and Ethereum alone ------------------------------------------------------------------------------
/// The exits a landed block paid (its `Published` log's `exits` list: asset, value units, address) and the Ethereum block it landed in.
export function exitsOfLog(log) {
  const d = String(log?.data || '').replace(/^0x/, '');
  const at = (byte) => { const w = d.slice(byte * 2, byte * 2 + 64); if (w.length !== 64) throw said('A block record from Ethereum did not read. Try again in a moment.'); return Number(BigInt('0x' + w)); };
  const lists = at(32), off = lists + at(lists + 32 * 5), len = at(off), body = d.slice((off + 32) * 2, (off + 32 + len) * 2);
  if (len % 96 || body.length !== len * 2) throw said('A block record from Ethereum did not read. Try again in a moment.');
  const exits = [];
  for (let i = 0; i < len / 96; i++) {
    const w = (j) => BigInt('0x' + body.slice(i * 192 + j * 64, i * 192 + (j + 1) * 64));
    exits.push({ asset: Number(w(0)), paid: w(1), to: '0x' + w(2).toString(16).padStart(40, '0') });
  }
  return { height: Number(BigInt(log.topics[1])), landedAt: BigInt(log.blockNumber), exits };
}
/// `eth_getLogs` over the deployment's life in ranges a public node answers (the page's own reader of logs does the same).
export async function logsOf(c, dep, filter) {
  const born = BigInt(dep.born || 0), head = BigInt(await c.rpc('eth_blockNumber', [])), asks = [];
  for (let a = born; a <= head; a += 9500n) asks.push(c.rpc('eth_getLogs', [{ ...filter, fromBlock: tagOf(a), toBlock: a + 9499n < head ? tagOf(a + 9499n) : 'latest' }]));
  return (await Promise.all(asks)).flat();
}
/// What box `box` of `slot` still holds for its exit: the slot token there, plus what the chain credited it (a settle collects both). Null when it cannot be read.
export async function creditOf(c, dep, slot, box, sel) {
  try {
    const [held, owed] = await Promise.all([
      c.read(slot.wrapper, `0x${sel.balanceOf}${addrWord(box)}`).then(asWord),
      dep?.chain && sel.owed ? c.read(dep.chain, `0x${sel.owed}${word(slot.id)}${addrWord(box)}`).then(asWord) : 0n,
    ]);
    return held + owed;
  } catch { return null; }
}
/// Finds this key's exits again from Ethereum alone, with nothing kept in the browser. `heights` are the blocks the wallet's notes were spent in (its `notes()`), `accounts` the
/// addresses an exit may have paid out to and been settled by (the connected account, and any the person types: an exit to a typed address is found only with it). For each exit of
/// those blocks: the reference block from its payout and landing, the time and the zap's quote at that block (read through `c`, the page's private route: the node must keep old
/// state), then every price limit, deadline, kind and salt index up to `gap` past the highest found, until a set of terms makes its box. -> { found, unmatched, paid }:
/// `found` are records `exitRecord` would have made (with what the box still holds), `unmatched` the unpaid exits of those blocks no set of terms matched (some may be other
/// people's), `paid` how many of this key's exits were found already paid out. Boxes in `known` (this browser's own records) are left out.
export async function recoverExits({ c, dep, slots, saltOf, accounts, heights, getLogs = (f) => logsOf(c, dep, f), keccak, sel, gap = 16, known = [] }) {
  const want = [...new Set((heights || []).map(Number).filter((h) => Number.isInteger(h) && h > 0))].sort((x, y) => x - y);
  const who = [...new Set((accounts || []).filter(isAddr).map(lc))];
  if (!who.length) throw said('Connect the Ethereum account your exits paid out to, or type the address they paid.');
  const bySlot = new Map(Object.values(slots).filter((x) => x.exitBoxes && x.zap && x.wrapper).map((x) => [x.id, x]));
  // `known` are this browser's exit records (or bare box addresses): their boxes are skipped, and their salt indexes widen the search
  const skip = new Set(known.map((x) => lc(typeof x === 'string' ? x : x?.box))), logs = [];
  for (let i = 0; i < want.length; i += 50) logs.push(...((await getLogs({ address: dep.chain, topics: [PUBLISHED_TOPIC, want.slice(i, i + 50).map((h) => '0x' + word(h))] })) || []));
  const salts = [];
  const saltAt = async (k) => { while (salts.length <= k) salts.push(lc(await saltOf(salts.length))); return salts[k]; };
  const memo = new Map(), once = (key, f) => { if (!memo.has(key)) memo.set(key, f()); return memo.get(key); };
  const found = [], unmatched = [], unread = [];
  let top = Math.max(gap - 1, ...known.filter((x) => Number.isInteger(x?.k)).map((x) => x.k + gap)), paidOut = 0;
  const seen = new Set();
  for (const log of logs) {
    const { height, landedAt, exits } = exitsOfLog(log);
    if (!want.includes(height)) continue;
    for (const e of exits) {
      const slot = bySlot.get(e.asset), box = lc(e.to);
      if (!slot || skip.has(box) || seen.has(box)) continue;
      seen.add(box);
      const ref = refOf(e.paid, landedAt);
      if (landedAt - ref >= REF_STEP * REF_MOD) continue;
      const [ts, codeHash] = await Promise.all([once(`t${ref}`, () => blockTime(c, ref)), once(`h${slot.id}`, () => boxCodeHashOf(c, slot, sel))]);
      let hit = null, failed = null;
      for (const kind of ['lp', 'eth', 'token']) {
        // a node that cannot read state that old fails here: said back to the reader, never taken as "not yours"
        const quote = await once(`q${slot.id}:${ref}:${kind}:${e.paid}`, () => quoteAt(c, slot, e.paid * UNIT, KIND[kind], ref, sel).catch((err) => { failed ||= err; return 0n; }));
        if (quote <= 0n) continue;
        for (const bps of bpsTried(slot)) {
          const minOut = underQuote(quote, bps), amount = e.paid * UNIT;
          // settled by the reader or the recipient with no tip, or by a relay tipped a share of the exit (the bound scaled to what is left)
          const ways = [...(kind === 'lp' ? [ZERO] : who).map((settler) => ({ settler, tip: 0n, least: minOut })),
            ...EXIT_RELAYS.flatMap((settler) => TIP_PPM.map((ppm) => { const tip = tipOf(e.paid, ppm); return { settler, tip, least: leastAfterTip(minOut, amount, tip) }; }))];
          for (const dl of EXIT_DEADLINES) {
            for (const recipient of who) {
              for (const { settler, tip, least } of ways) {
                for (let k = 0; k <= top && !hit; k++) {
                  const t = makeTerms({ kind, recipient, minOut: least, deadline: ts + dl, salt: await saltAt(k), tip, settler });
                  if (boxOfLocal(t, { exitBoxes: slot.exitBoxes, codeHash, keccak }) === box) hit = { t, k, quote };
                }
                if (hit) break;
              }
              if (hit) break;
            }
            if (hit) break;
          }
          if (hit) break;
        }
        if (hit) break;
      }
      const credit = await creditOf(c, dep, slot, box, sel);
      if (hit) {
        top = Math.max(top, hit.k + gap);
        if (credit === 0n) { paidOut++; continue; }
        found.push({ v: 1, slot: slot.id, box, terms: termsOut(hit.t), units: String(e.paid), paid: String(e.paid), quote: String(hit.quote), at: Date.now(), state: 'sent', k: hit.k, ref: String(ref), recovered: true });
      } else if (failed) unread.push({ slot: slot.id, box, height, ref: String(ref), error: String(failed?.message || failed).slice(0, 200) });
      else if (credit == null || credit > 0n) unmatched.push({ slot: slot.id, box, paid: String(e.paid), height, ref: String(ref) });
    }
  }
  return { found, unmatched, unread, paid: paidOut };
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
  if (lc(from) !== lc(t.settler) && lc(from) !== lc(t.recipient) && BigInt(Math.floor(Date.now() / 1000)) <= t.deadline && (t.kind !== KIND.lp || lc(t.settler) !== ZERO)) {
    throw said('This payout can be settled only by its settler or recipient account until its deadline. Connect that account.');
  }
  const p = host.provider();
  await ensureMainnet(p);
  const hash = await p.request({ method: 'eth_sendTransaction', params: [{ from, to: slot.exitBoxes, data: settleData(t, sel), value: '0x0' }] });
  return hash;
}
// A settle that was sent has not paid anything yet: Ethereum may refuse it (the price moved past the exit's limit) or the wallet may drop it, and the payout is then still in its
// box. So the exit's record stays, with the transaction noted on it (`settle`: { tx, at, failed }), and is marked paid only once the payout is seen to be out.
export const SETTLE_WAIT_MS = 10 * 60e3;   // how long a settle with no receipt is waited for before it may be sent again
export const settling = (rec, now = Date.now()) => !!rec?.settle && !rec.settle.failed && now - Number(rec.settle.at) < SETTLE_WAIT_MS;
const changeExit = (pub, box, f, storage) => writeExits(pub, readExits(pub, storage).map((x) => (x.box === box ? f(x) : x)), storage);
export function settleSent(pub, box, tx, { storage, now = Date.now() } = {}) { changeExit(pub, box, (x) => ({ ...x, settle: { tx: String(tx), at: now } }), storage); }
/// Reads what became of every settle sent from here. Confirmed: the exit is paid. Refused: it is marked, and may be settled again. No receipt (dropped, or sped up under another
/// hash): it stays, and is paid only when its box is seen empty long after. A read that fails changes nothing.
export async function checkSettles({ c, dep, slots, pub, sel, storage, now = Date.now() }) {
  await Promise.all(readExits(pub, storage).filter((x) => x.settle && x.state !== 'paid').map(async ({ box, slot, settle: { tx, at, failed } }) => {
    const status = failed ? '0x0' : await c.rpc('eth_getTransactionReceipt', [tx]).then((r) => r?.status, () => null), mined = status === '0x1';
    const paid = mined || (now - Number(at) >= SETTLE_WAIT_MS && !!slots[slot] && (await creditOf(c, dep, slots[slot], box, sel)) === 0n);
    if (!paid && (failed || status !== '0x0')) return;
    // only if that settle is still the last one sent for this exit
    changeExit(pub, box, (x) => (x.settle?.tx !== tx ? x : paid ? { ...x, state: 'paid', ...(mined ? { paidTx: tx } : {}) } : { ...x, settle: { tx, at, failed: true } }), storage);
  }));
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
/// A reader for one look at the pool: over `c`, each read (a method with its arguments, or a `read` of a contract) is asked once and its answer shared by everything in that look. One that fails is forgotten, so whoever asks next asks again. Make a new one for each look: an answer is never carried to the next.
export function onceReader(c) {
  const got = new Map();
  const ask = (key, go) => {
    if (!got.has(key)) { const p = Promise.resolve().then(go); got.set(key, p); p.catch(() => got.delete(key)); }
    return got.get(key);
  };
  const keyOf = (method, params) => JSON.stringify([method, params]);
  return {
    rpc: (method, params = []) => ask(keyOf(method, params), () => c.rpc(method, params)),
    read: (to, data) => ask(keyOf('read', [to, data]), () => c.read(to, data)),
  };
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
// A block's time, asked of Multicall3 as of that block (`getCurrentBlockTimestamp()`: 32 bytes). The block itself names each of its transactions, some 10 KB that no page needs and
// the private route seals and pads; it is asked only where that contract does not answer.
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11', TIME_NOW = '0x0f28c97d';
const stamp = async (c, tag) => {
  try { const t = Number(asWord(await c.rpc('eth_call', [{ to: MULTICALL3, data: TIME_NOW }, tag]))); if (t > 0 && Number.isSafeInteger(t)) return t; } catch { /* the block, then */ }
  return Number(BigInt((await c.rpc('eth_getBlockByNumber', [tag, false]))?.timestamp));
};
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
// range said ("usually 5 to 20 minutes", the leaders' built-to-landed times of 12-23/24) is of proving. A page hands each stage change to `globalThis.lunaWait?.show(stage)` (the animation, made apart), and keeps the stage text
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
  // the node lists it (and its deposit is mined): the leader builds its next block as soon as its prover is free, and the node names no build
  // apart from a landing, so from here it is the block being proved
  if (r?.status === 'queued') return { stage: 'proving' };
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
export function addWait(pub, { id, kind, slot = 1, tx = null, at = Date.now(), units = null, box = null, fee = null, before = null, back = null }, storage = globalThis.localStorage) {
  const key = String(id || '').replace(/^0x/, '');
  if (!pub || !RECEIPT_ID.test(key) || !['join', 'move', 'exit', 'send'].includes(kind)) return readWaits(pub, storage);
  const list = readWaits(pub, storage);
  if (list.some((x) => x.id === key)) {   // already followed: only a transaction hash it did not have yet is added
    const same = list.map((x) => (x.id === key && tx && !x.tx ? { ...x, tx: String(tx) } : x));
    writeWaits(pub, same, storage);
    return same;
  }
  const next = [...list, { v: 1, id: key, kind, slot: Number(slot), tx: tx ? String(tx) : null, at: Number(at), units: units == null ? null : String(units), box: box ? lc(box) : null,
    ...(fee != null ? { fee: String(fee) } : {}), ...(before != null ? { before: String(before) } : {}), ...(back ? { back: String(back) } : {}) }];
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
export function waitText(stage, { kind = 'join', error = '', stale = false, missing = false, back = 'your wallet' } = {}) {
  const own = kind === 'exit' || kind === 'send';   // spends that leave the private balance: nothing sits in a deposit box to send back
  const moved = /amount is missing/.test(String(error));   // the rate outran a deposit: no block can take it, and it goes back at once (the relay sends it)
  const base = {
    sent: 'Sent. Waiting for Ethereum to confirm it.',
    waiting: missing ? `The leader does not list it just now. ${own ? 'Your private balance is unchanged until a block takes it in.' : `If no block takes your deposit in, it goes back to ${back}: at once if the pool\u2019s price has moved past it, otherwise from 7 days on.`}` : 'Confirmed. Waiting for the leader to pick it up.',
    proving: 'The leader has it and is proving the block that takes it in. This usually takes 5 to 20 minutes.',
    landing: 'Proved. The block is landing on Ethereum.',
    done: kind === 'exit' ? 'Landed on Ethereum. Settle it below to be paid.' : kind === 'send' ? 'Landed on Ethereum. It has reached that address inside the pool.' : 'Landed on Ethereum. It is in the pool and shows in your balance.',
    reverted: 'Ethereum refused the transaction, so nothing moved. Only the network fee was spent.',
    refused: `${moved ? 'The pool\u2019s price moved before its block, so the leader did not take it' : `The leader did not take it${reasonText(error) ? `: ${reasonText(error)}` : ''}`}. ${own ? 'Your balance is unchanged.' : moved ? `Nothing is lost: it is sent back to ${back}, usually within a few minutes.` : `Your deposit is still yours: it can be sent back to ${back} after 7 days.`}`,
  }[stage] || 'Waiting.';
  return stale && !ENDED.has(stage) ? `${base} The node did not answer just now, so this is where it was last seen.` : base;
}

// ---- is it on chain: the page turns itself on when this says yes ------------------------------------------------------------------------------
/// Whether the Tide Pool is on mainnet and answers: `height()` and `state()` read (an address with no code answers a call with nothing, which is no word). → true | false (never throws)
export async function poolLive(c, dep, sel) {
  try {
    if (!isAddr(dep.chain)) return false;
    // asked together, so they share the private route's envelope: one round trip, not two
    const [height, state] = await Promise.all([c.read(dep.chain, `0x${sel.height}`), c.read(dep.chain, `0x${sel.state}`)]);
    asWord(height); asWord(state);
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
