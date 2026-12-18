// Tacit's relayer for pool v2 (contracts/poolv2): a wallet proves a spend that names the relayer and its fee (both bound by the proof's
// extHash), and the relayer sends it and pays the gas, so the person needs no Ethereum account of their own to spend.
//
// The page asks through the private route (dapp/pool-v2/relay.js, the API's carried paths /pool-v2/relay/*); the API takes the asks and keeps
// them (worker/src/index.js), and the sender (fulfiller/pool-v2-relay.mjs, in the hosted watchtower) signs and sends them from its own key and
// writes what it has (its address, contracts, gas price and fee terms) for the API to quote from. The API holds no key.
//
//   GET  /pool-v2/relay/info?chain=<id>                -> the sender's terms, and whether it is ready
//   POST /pool-v2/relay/quote  { chainId, to, asset, outs? } -> { relayer, fee, fees, until, gas }  fee in the asset's units, for a proof
//                                                       made now with `outs` (0-2, default 2) notes out; `fees[k]` for k notes out
//   POST /pool-v2/relay/submit { chainId, to, data }   -> { id, state }                    data: transact / run / lock / redeem / crossOut calldata
//   GET  /pool-v2/relay/status?chain=<id>&id=<id>      -> { id, state, txHash?, error? }
//
// A submission's id is keccak256(data): the same calldata sent twice is one job. A spend is checked before it is kept: the contract and the
// function it calls (the pool's `transact`, a router's `run`, the escrow's `lock`, the adapter's `redeem`, the bridge gate's `crossOut`), that it pays this relayer at least
// the fee its gas costs now, that an ETH exit goes to an account without code, and an eth_call from the relayer's address at the fees it
// signs with (a spend that would revert is refused, not queued). Its nullifiers are held while it is open, so a second spend of the same note
// is refused until the first is settled; a note whose spend reverted on chain is refused for HELD_S after.
//
// Fees. A spend's gas is priced by its shape (the contract kind, and how many notes it makes: gasOf), with a gas limit LIMIT_BPS over it.
// The sender's terms carry three prices per gas from the base fee b and its tip t: the quote's, b x 1.125^3 + t (three full blocks of rise);
// the least a fee must pay per gas of its limit when the spend is checked and sent, b x 1.125^2 + t (needPriceWei); and the most it signs
// with, 2b + t (maxFeeWei). A spend is signed with maxFeePerGas = min(maxFeeWei, its fee in wei / its gas limit) (budgetWei), so what the
// chain takes for it, gas used x a price at most maxFeePerGas, is never more than its fee: gas used <= gas limit. A replacement at the same
// nonce stays within the same budget; a cancel (21,000 gas) is the one cost a fee does not pay (fulfiller/pool-v2-relay.mjs).
//
// Shared by the API and the sender, so both check a spend the same way.
import { keccak_256, bytesToHex } from '../../dapp/vendor/tacit-deps.min.js';
import { decodeTxCall } from '../../dapp/pool-v2/abi.js';

export const jobKey = (chainId, id) => `pool-v2-relay:${chainId}:${id}`;
export const jobPrefix = (chainId) => `pool-v2-relay:${chainId}:`;
export const infoKey = (chainId) => `pool-v2-relay-info:${chainId}`;
export const nfKey = (chainId, nf) => `pool-v2-relay-nf:${chainId}:${BigInt(nf).toString(16)}`;
export const nonceKey = (chainId) => `pool-v2-relay-nonce:${chainId}`;
// a note whose spend this relayer sent and the chain reverted: the relayer sends no other spend of it for HELD_S (each such spend costs the
// relayer its gas and pays no fee, so a note may cost it that once)
export const heldKey = (chainId, nf) => `pool-v2-relay-held:${chainId}:${BigInt(nf).toString(16)}`;
// the same for an ETH payout's recipient: an account that gained code (an EIP-7702 delegation) after the relayer's check, and refused the payment,
// is not paid by this relayer again, so one such account cannot cost it a second spend with a fresh note
export const heldAddrKey = (chainId, a) => `pool-v2-relay-held-addr:${chainId}:${String(a).toLowerCase()}`;

// A job's states. `queued`: checked by the API; `signed`: signed and kept, being sent (a restart sends the same bytes, never another
// transaction); `sent`: the chain has it; `landed`: mined and succeeded; `failed`: mined and reverted (`reverted: true`), or given up;
// `refused`: the sender would not send it (it would revert now, or the fee no longer covers the gas): the wallet proves again with a new quote.
export const OPEN = new Set(['queued', 'signed', 'sent']);
export const JOB_TTL_S = 7 * 86400;
export const HELD_S = JOB_TTL_S;
// pool v2's ETH asset id, decimal: v1's tETH id (dapp/pool-v2/model.js ASSET.ETH, tests/pool-v2-relay-guard.test.mjs checks they agree)
export const ETH_ASSET = '27468190434191089122397859715919305722396035144419626902916412447041940254516';
/** A job record's KV options: kept JOB_TTL_S, its state and time as metadata (so the sender lists open jobs without reading every record). */
export const jobPutOpts = (rec, nowMs = Date.now()) => ({ expiration: Math.floor(nowMs / 1e3) + JOB_TTL_S, metadata: { state: rec.state, at: rec.at } });
export const INFO_FRESH_MS = 2 * 60e3;
export const MAX_DATA = 16_384; // bytes of calldata: a spend with two memos and a 352-byte exitData is about 3.6 KB

// What each contract kind takes.
export const KIND_FN = Object.freeze({ pool: 'transact', escrow: 'lock', v2Router: 'run', swapRouter: 'run', adapter: 'redeem', gate: 'crossOut' });
// Gas to price a quote with, before the proof exists: each kind's spend with no notes out, and OUT_GAS more for one or two notes out (one pair
// inserted in the tree and a memo each). A pool spend's table is set by Sepolia, whose new storage slots cost more than mainnet's today: a
// withdrawal with change measured 1,010,779 there and a two-note send 1,125,985 (on anvil, mainnet's schedule: 2 in 0 out 0.39M, 2 in 1 out
// 0.80M, 1 in 2 out 0.91M; a router's swap and shield 1.35M; design sections 5.3 and 12.4). A sender's `gas` ({ pool, ..., out: [0, a, b] })
// replaces any of them for its chain.
export const DEFAULT_GAS = Object.freeze({ pool: 550_000, escrow: 900_000, v2Router: 900_000, swapRouter: 1_400_000, adapter: 450_000, gate: 900_000 });
export const OUT_GAS = Object.freeze([0, 500_000, 600_000]);
export const LIMIT_BPS = 12_000n; // a spend's gas limit: its gas (the table's, or the sender's estimate) x 1.2
const BPS = 10_000n;
/** Gas a spend of `kind` with `outs` notes out is priced at. */
export const gasOf = (info, kind, outs = 2) => Number(info?.gas?.[kind] ?? DEFAULT_GAS[kind]) + Number((info?.gas?.out ?? OUT_GAS)[outs]);
/** The gas limit for `gas`. */
export const limitOf = (gas) => (BigInt(gas) * LIMIT_BPS + BPS - 1n) / BPS;
/** The three prices per gas (see the top of this file) from a base fee and a tip, in wei. */
export const pricesOf = (baseFee, tip) => {
  const b = BigInt(baseFee), t = BigInt(tip);
  return { gasPriceWei: (b * 729n + 511n) / 512n + t, needPriceWei: (b * 81n + 63n) / 64n + t, maxFeeWei: 2n * b + t };
};
const outsOf = (v) => {
  if (v == null) return 2;
  if (!/^[012]$/.test(String(v))) throw new RelayError(400, 'outs is 0, 1 or 2');
  return Number(v);
};

export class RelayError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
const lower = (a) => String(a || '').toLowerCase();
const ZERO = '0x0000000000000000000000000000000000000000';
export const jobIdOf = (data) => bytesToHex(keccak_256(Uint8Array.from(String(data).replace(/^0x/, '').match(/../g).map((x) => parseInt(x, 16)))));

/** The kind of contract `to` is for this sender ({ contracts: { pool, escrow, ... } }), or null. */
export function kindOf(info, to) {
  for (const [k, a] of Object.entries(info?.contracts || {})) if (a && lower(a) === lower(to)) return k;
  return null;
}

/** Wei per unit of `asset` for this sender, or null for an asset it takes no fee in. */
export function weiPerUnit(info, asset) {
  const a = info?.assets?.[String(BigInt(asset))];
  return a && BigInt(a.weiPerUnit || 0) > 0n ? BigInt(a.weiPerUnit) : null;
}
/** Units of `asset` that `gasLimit` gas costs at `priceWei` per gas, times `bps`/10,000, rounded up. Null for an asset it takes no fee in. */
export function feeFor(info, asset, gasLimit, bps, priceWei) {
  const per = weiPerUnit(info, asset);
  if (per === null) return null;
  const wei = BigInt(gasLimit) * BigInt(priceWei) * BigInt(bps);
  return (wei + per * BPS - 1n) / (per * BPS);
}
// an older sender's terms carry one price, 2b + t, for all three
const needPrice = (info) => info.needPriceWei ?? info.gasPriceWei;
export const maxFeeOf = (info) => info.maxFeeWei ?? info.gasPriceWei;

/** The fees a spend is first signed with: maxFeePerGas = min(2b + t, budgetWei), the tip no more than that. */
export function signFees(info, budgetWei) {
  const cap = BigInt(maxFeeOf(info)), budget = BigInt(budgetWei), tip = BigInt(info.tip ?? 0);
  const maxFeePerGas = cap < budget ? cap : budget;
  return { maxFeePerGas, maxPriorityFeePerGas: tip < maxFeePerGas ? tip : maxFeePerGas };
}

const up8 = (x) => (BigInt(x) * 9n + 7n) / 8n; // an eighth more, rounded up (nodes take a replacement at a tenth more)
/**
 * What to do with a sent spend that has waited, from its last version's fees (maxFee, lastTip), the base fee and tip now, and its budget:
 *   null                               its price still gets it in (its tip over the base fee is at least the tip now): it waits
 *   { replace: { maxFeePerGas, maxPriorityFeePerGas } }  both an eighth or more over the last, the fee at most the budget
 *   { cancel: { maxFeePerGas, maxPriorityFeePerGas } }   no replacement fits the budget: a 21,000-gas transfer to itself takes the nonce
 */
export function bumpFees({ maxFee, lastTip, baseFee, tip, budget }) {
  const old = BigInt(maxFee), oldTip = BigInt(lastTip), b = BigInt(baseFee), t = BigInt(tip);
  const eff = old - b < oldTip ? old - b : oldTip;
  if (eff > 0n && eff >= t) return null;
  const needFee = up8(old), needTip = up8(oldTip), newTip = t > needTip ? t : needTip;
  const want = 2n * b + newTip > needFee ? 2n * b + newTip : needFee;
  const cancel = { maxFeePerGas: want, maxPriorityFeePerGas: newTip };
  const fee = want < BigInt(budget) ? want : BigInt(budget);
  return fee >= needFee && fee >= newTip && fee > b ? { replace: { maxFeePerGas: fee, maxPriorityFeePerGas: newTip } } : { cancel };
}

/** A quote for a spend sent to `to` paying in `asset` with `outs` notes out: what the wallet binds into its proof. */
export function quoteOf(info, { to, asset, outs }, now = Date.now()) {
  const kind = kindOf(info, to);
  if (!kind) throw new RelayError(400, 'not a pool v2 contract this relayer sends to');
  const k = outsOf(outs);
  const fees = [0, 1, 2].map((o) => feeFor(info, asset, limitOf(gasOf(info, kind, o)), info.quoteMarginBps ?? 12_500, info.gasPriceWei));
  if (fees[0] === null) throw new RelayError(400, 'this relayer takes no fee in that asset');
  return {
    relayer: info.address, fee: String(fees[k]), fees: fees.map(String), outs: k, gas: gasOf(info, kind, k),
    until: now + Number(info.quoteTtlMs ?? 10 * 60e3), chainId: info.chainId,
  };
}

/**
 * The checks the API makes before it keeps a submission (and the sender makes again before it signs): returns { id, kind, to, data, tx,
 * nfs, fee, asset, outs, gasLimit, budgetWei, plain }, or throws RelayError. `gasLimit`, when given, is this very spend's (the sender's
 * estimate, x 1.2), else the table's for its shape. budgetWei: its fee in wei over its gas limit, the most it is ever signed with per gas.
 */
export function checkSubmit(info, body, { gasLimit = null } = {}) {
  if (!body || typeof body !== 'object') throw new RelayError(400, 'a body is { chainId, to, data }');
  if (String(body.chainId) !== String(info.chainId)) throw new RelayError(400, 'not the chain this relayer sends on');
  const data = String(body.data || '');
  if (!/^0x[0-9a-fA-F]+$/.test(data) || data.length > 2 + 2 * MAX_DATA) throw new RelayError(400, 'data must be the call, as hex');
  const kind = kindOf(info, body.to);
  if (!kind) throw new RelayError(400, 'not a pool v2 contract this relayer sends to');
  const call = decodeTxCall(data);
  if (!call || call.fn !== KIND_FN[kind]) throw new RelayError(400, `a ${kind} takes ${KIND_FN[kind]}, in its canonical encoding`);
  const { tx } = call;
  if (lower(tx.relayer) !== lower(info.address)) throw new RelayError(400, 'the spend does not pay this relayer');
  const to = lower(body.to);
  if (kind === 'pool') {
    if (lower(tx.caller) !== lower(ZERO) && lower(tx.caller) !== lower(info.address)) throw new RelayError(400, 'the spend names another sender');
  } else if (lower(tx.caller) !== to || lower(tx.recipient) !== to) {
    throw new RelayError(400, 'a spend through a router names it as recipient and caller');
  }
  if (kind === 'swapRouter') {
    // the router calls the venue the spend names, whose code could pass a simulation and revert on chain: only venues this relayer lists
    const venue = venueOf(tx.exitData);
    if (!venue) throw new RelayError(400, 'a swap names its venue in the canonical encoding');
    if (!(info.venues || []).some((v) => lower(v) === venue)) throw new RelayError(400, 'this relayer sends swaps only to the venues it lists');
    // and only into an asset it lists (by default the assets it takes fees in: ETH and txBTC). `register` is open, so any other output may be a
    // token whose author can make its transfer revert or short-change after the simulation: the router would revert on chain, with the gas paid and no fee
    const out = assetOutOf(tx.exitData);
    if (out === null || !(info.swapOut ?? Object.keys(info.assets || {})).some((a) => String(a) === String(out))) throw new RelayError(400, 'this relayer swaps only into the assets it lists');
  }
  const outs = tx.out.filter((x) => x !== 0n).length;
  const limit = BigInt(gasLimit ?? limitOf(gasOf(info, kind, outs)));
  const need = feeFor(info, tx.asset, limit, info.acceptMarginBps ?? 10_000, needPrice(info));
  if (need === null) throw new RelayError(400, 'this relayer takes no fee in that asset');
  if (tx.fee < need) throw new RelayError(402, 'the fee no longer covers the gas: quote again and prove again', { needFee: String(need) });
  const budgetWei = (BigInt(tx.fee) * weiPerUnit(info, tx.asset)) / limit;
  // an ETH exit from the pool to an account with code (a contract, or an account delegating to one) could take the payment in a simulation
  // and refuse it on chain, so the relayer pays ETH out only to accounts without code, or to its own contracts; asked of the chain by the caller
  // (the pool's ETH is info.ethAsset: v1's tETH id unless the relayer was set for an older pool, whose ETH is another id)
  const plain = kind === 'pool' && String(tx.asset) === String(info.ethAsset ?? ETH_ASSET) && tx.exit > 0n && !kindOf(info, tx.recipient) ? [lower(tx.recipient)] : [];
  return {
    id: jobIdOf(data), kind, to, data: data.toLowerCase(), tx, nfs: tx.nf.filter((x) => x !== 0n).map(String), fee: String(tx.fee), asset: String(tx.asset), plain,
    outs, gasLimit: limit, budgetWei,
  };
}

/** A swap's venue (SwapShieldRouter exitData: abi.encode(uint8 kind, Swap(venue, venueCall, ...)), canonical), lowercase, or null. */
export function venueOf(exitData) {
  const b = exitData instanceof Uint8Array ? exitData : new Uint8Array();
  if (b.length < 96) return null;
  const word = (i) => BigInt('0x' + bytesToHex(b.subarray(32 * i, 32 * i + 32)));
  if (word(1) !== 64n) return null;
  const v = word(2);
  return v >> 160n ? null : '0x' + v.toString(16).padStart(40, '0');
}

/** A swap's output asset id (SwapShieldRouter exitData, the word after the venue's and the venueCall's offset), as a decimal string, or null. */
export function assetOutOf(exitData) {
  const b = exitData instanceof Uint8Array ? exitData : new Uint8Array();
  if (b.length < 160 || venueOf(b) === null) return null;
  return BigInt('0x' + bytesToHex(b.subarray(128, 160))).toString();
}

const q = (n) => '0x' + BigInt(n).toString(16);
/** Gas a spend is simulated with before the relayer's own estimate exists: the table's gas for its shape, and half again. */
export const simGas = (info, kind, outs = 2) => Math.ceil(gasOf(info, kind, outs) * 1.5);
/**
 * The call a spend is simulated with (eth_call, eth_estimateGas): from the relayer, at the fees it signs with, so the code sees the gas price
 * it will see on chain (a call with no fee fields runs at a gas price of 0). `gas`: the gas limit (left out for an estimate).
 */
export const simCall = (info, { to, data }, gas = null, { maxFeePerGas = maxFeeOf(info), maxPriorityFeePerGas = info.tip } = {}) => ({
  from: info.address, to, data, ...(gas != null ? { gas: q(gas) } : {}), maxFeePerGas: q(maxFeePerGas), maxPriorityFeePerGas: q(maxPriorityFeePerGas ?? 0),
});
/** Whether eth_getCode's answer is an account with code. */
export const hasCode = (code) => !/^0x0*$/i.test(String(code ?? '0x'));

/** What anyone may read of a job. */
export const publicStatus = (rec) => ({
  id: rec.id, state: rec.state, ...(rec.txHash && rec.state !== 'queued' ? { txHash: rec.txHash } : {}),
  ...(rec.error ? { error: rec.error } : {}), ...(rec.needFee ? { needFee: rec.needFee } : {}), at: rec.at,
});

/** The sender's terms as the API shows them. */
export const publicInfo = (info, now = Date.now()) => info ? ({
  chainId: info.chainId, relayer: info.address, contracts: info.contracts, assets: Object.keys(info.assets || {}), venues: info.venues || [],
  ready: !!info.ready && now - Number(info.at || 0) < INFO_FRESH_MS, lookedAt: info.at,
}) : null;

/** A revert as a short reason for the wallet (the error name when the node gives the revert data and it is one the pool or a router uses). */
const ERRORS = ['Spent()', 'UnknownRoot()', 'InvalidProof()', 'DuplicateNullifier()', 'NotCaller()', 'BadMemo()', 'DeadEnd()', 'OverCap()', 'NotField()', 'NoInput()',
  'UnknownAsset()', 'WrongValue()', 'BadKind()', 'BadTerms()', 'WrongAmount()', 'WrongAsset()', 'ShortArrival()', 'NotForThisRouter()', 'NotForThisEscrow()', 'InputLeft()'];
const SELECTORS = Object.fromEntries(ERRORS.map((e) => [bytesToHex(keccak_256(new TextEncoder().encode(e))).slice(0, 8), e.slice(0, -2)]));
export function revertReason(err) {
  const s = String(err?.data ?? err?.rpc?.data ?? err?.message ?? err ?? '');
  const m = s.match(/0x([0-9a-f]{8})/i);
  return (m && SELECTORS[m[1].toLowerCase()]) || s.slice(0, 160);
}
