// Tacit's relayer for pool v2 (contracts/poolv2): a wallet proves a spend that names the relayer and its fee (both bound by the proof's
// extHash), and the relayer sends it and pays the gas, so the person needs no Ethereum account of their own to spend.
//
// The page asks through the private route (dapp/pool-v2/relay.js, the API's carried paths /pool-v2/relay/*); the API takes the asks and keeps
// them (worker/src/index.js), and the sender (fulfiller/pool-v2-relay.mjs, in the hosted watchtower) signs and sends them from its own key and
// writes what it has (its address, contracts, gas price and fee terms) for the API to quote from. The API holds no key.
//
//   GET  /pool-v2/relay/info?chain=<id>                -> the sender's terms, and whether it is ready
//   POST /pool-v2/relay/quote  { chainId, to, asset, outs?, mode?, exitBytes? } -> { relayer, fee, fees, until, gas }  fee in the asset's
//                                                       units, for a proof made now with `outs` (0-2, default 2) notes out; `fees[k]` for
//                                                       k notes out; `mode` 'bls' (the default), 'fast', 'alone' or 'slow' (below)
//   POST /pool-v2/relay/submit { chainId, to, data }   -> { id, state }                    data: transact / run / lock / redeemToBitcoin / redeem / crossOut calldata
//   GET  /pool-v2/relay/status?chain=<id>&id=<id>      -> { id, state, txHash?, error? }
//
// A submission's id is keccak256(data): the same calldata sent twice is one job. A spend is checked before it is kept: the contract and the
// function it calls (the pool's `transact`, a router's `run`, the escrow's `lock`, the txBTC adapter's `redeemToBitcoin` (or the first adapter's `redeem`), the bridge gate's `crossOut`), that it pays this relayer at least
// the fee its gas costs now, that an ETH exit goes to an account without code, and an eth_call from the relayer's address at the fees it
// signs with (a spend that would revert is refused, not queued). Its nullifiers are held while it is open, so a second spend of the same note
// is refused until the first is settled; a note whose spend reverted on chain is refused for HELD_S after.
//
// Fees. A spend's gas is priced by its shape (the contract kind, how many notes it makes: gasOf, and its proof's mode: limitFor), with a
// margin of LIMIT_BPS on what it may vary by.
// The sender's terms carry three prices per gas from the base fee b and its tip t: the quote's, b x 1.125^3 + t (three full blocks of rise);
// the least a fee must pay per gas of its limit when the spend is checked and sent, b x 1.125^2 + t (needPriceWei); and the most it signs
// with, 2b + t (maxFeeWei). A spend is signed with maxFeePerGas = min(maxFeeWei, its fee in wei / its gas limit) (budgetWei), so what the
// chain takes for it, gas used x a price at most maxFeePerGas, is never more than its fee: gas used <= gas limit. A replacement at the same
// nonce stays within the same budget; a cancel (21,000 gas) is the one cost a fee does not pay (fulfiller/pool-v2-relay.mjs).
//
//
// Proof modes (dapp/pool-v2/dualmode.js proofShape, read off the proof's bytes). 'bls': the bare 512-byte proof of a pool whose verifier is
// the BLS verifier itself (the DEV previews): gasOf is that spend's whole-transaction gas and the limit is it x 1.2, as it always was.
// 'fast', 'alone' and 'slow': a pool behind DualMode. 'fast' is 0x00 || the BLS proof || the garnish packet, 'slow' 0x01 || a batch branch,
// and 'alone' 0x02 || the packet by itself, which DualMode takes only once its fastOff switch is thrown (from then on it takes no fast
// proof). Execution is gasOf (a bound for it: measured with the BLS-only verifier, it also holds that
// transaction's 21,000 and calldata) + VERIFY_EXTRA[mode]; the transaction pays 21,000 + max(4 x tokens + execution, 10 x tokens) (EIP-7623,
// tokens = zero calldata bytes + 4 x the others), and its limit is 21,000 + max(4 x tokens + execution x 1.2, 10 x tokens): the margin is
// on execution only, as the calldata's cost is exact. A quote is made before the proof exists, so it prices the most tokens the mode can
// carry (every byte non-zero, the largest packet, two memos, the exitData length the wallet names); a submission is checked with its own.
//
// After Glamsterdam (the sender's terms say `fork: 'amsterdam'`, read off the head block: dualmode.js forkOf) the floor is 15,000 + 64 a
// calldata byte and new storage costs more, so a DualMode spend's table execution carries AMSTERDAM_STATE_GAS more.
//
// A quote names a mode and binds nothing: a submission carries no quote, and is priced by what its own proof bytes are (checkSubmit reads
// the mode off them, never from the caller). So a fee quoted for one mode pays for a spend in another only when it covers that spend's own
// gas: a fast spend under an 'alone' or a 'slow' quote's fee is refused when that fee is short for a fast one (402), and a packet sent
// alone with a fast quote's fee is taken (it costs less: 512 bytes fewer and no BLS check; the wallet does this when the switch is thrown
// between its quote and its proof). The relayer does not read the switch: a spend in the form the pool does not take now reverts in the
// simulation and is refused before it is kept.
//
// Shared by the API and the sender, so both check a spend the same way.
import { keccak_256, bytesToHex } from '../../dapp/vendor/tacit-deps.min.js';
import { decodeTxCall } from '../../dapp/pool-v2/abi.js';
import { proofShape, calldataTokens, maxTokens, txGasLimit, txGasUsed, floorGas, MAX_CALLDATA, TX_GAS, STANDARD_TOKEN_GAS, AMSTERDAM_STATE_GAS } from '../../dapp/pool-v2/dualmode.js';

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
// bytes of calldata: geth's txpool limit on a whole transaction (128 KiB) less 256 bytes for the rest of its envelope. A fast spend at the
// largest packet with two memos and no exitData is 127,428 bytes (dualmode.js txCallBytes), which leaves 3,388 for exitData; a slow or
// BLS-only spend with two memos and a 352-byte exitData is about 3.6 KB.
export const MAX_DATA = MAX_CALLDATA;

// What each contract kind takes. An adapter takes `redeemToBitcoin` (TaxisV2Adapter: the txBTC exit, which burns a lock for the key the wallet
// names) or `redeem` (TaxisAdapter, the first generation's, as on the Sepolia preview). A sender lists one adapter for its chain, and a call
// that adapter does not have reverts in the simulation, so it is refused before it is kept.
export const KIND_FN = Object.freeze({ pool: 'transact', escrow: 'lock', v2Router: 'run', swapRouter: 'run', adapter: Object.freeze(['redeemToBitcoin', 'redeem']), gate: 'crossOut' });
/** The functions a contract of `kind` takes. */
export const fnsOf = (kind) => [].concat(KIND_FN[kind] ?? []);
// Gas to price a quote with, before the proof exists: each kind's spend with no notes out, and OUT_GAS more for one or two notes out (one pair
// inserted in the tree and a memo each). A pool spend's table is set by Sepolia, whose new storage slots cost more than mainnet's today: a
// withdrawal with change measured 1,010,779 there and a two-note send 1,125,985 (on anvil, mainnet's schedule: 2 in 0 out 0.39M, 2 in 1 out
// 0.80M, 1 in 2 out 0.91M; a router's swap and shield 1.35M; design sections 5.3 and 12.4). A sender's `gas` ({ pool, ..., out: [0, a, b] })
// replaces any of them for its chain.
// The adapter's is the txBTC exit through TaxisV2Adapter over the seat gate: the pool's figure, and what the exit costs beyond the same spend
// sent to the pool (148,162: 254,784 against 106,622, each as its own transaction: `test_gas_*` in contracts/poolv2/test/TaxisWeLifecycle.t.sol
// under `forge test --isolate`), with room for a fee paid in the token and for the gate's fork check on Ethereum. On a fork of Ethereum with
// the pinned verifier stack, a relayed exit with one note out and a fast proof metered 2,484,545 of execution against the 2,733,624 this
// table prices it at, and one from the person's own account with no note out 1,998,327 against 2,233,624 (the wallet review's run,
// 2026-12-26). A sender whose adapter is the first generation's may name less.
export const DEFAULT_GAS = Object.freeze({ pool: 550_000, escrow: 900_000, v2Router: 900_000, swapRouter: 1_400_000, adapter: 800_000, gate: 900_000 });
export const OUT_GAS = Object.freeze([0, 500_000, 600_000]);
export const LIMIT_BPS = 12_000n; // a spend's gas limit: its gas (the table's, or the sender's estimate) x 1.2
const BPS = 10_000n;
/** Gas a spend of `kind` with `outs` notes out is priced at. */
export const gasOf = (info, kind, outs = 2) => Number(info?.gas?.[kind] ?? DEFAULT_GAS[kind]) + Number((info?.gas?.out ?? OUT_GAS)[outs]);
/** The gas limit for `gas`. */
export const limitOf = (gas) => (BigInt(gas) * LIMIT_BPS + BPS - 1n) / BPS;
// What DualMode's check costs over the BLS-only verifier's, in execution gas, by mode: T1 (1 note in, 2 out, an ETH exit and a fee) on
// anvil --hardfork osaka, metered in a fresh frame (tests/pool-v2-dualmode-anvil.test.mjs, which checks these again): BLS-only 830,425; fast
// with the real 119,456-byte packet 2,264,049 (DualMode's call 1,618,509; Prague 2,220,459); slow with its BLS proof behind the branch (fast
// mode on: the contract checks it), in a batch of 256, 848,767 (n = 3: 842,570). Once fast mode is off a slow spend carries no proof and costs
// less, and is priced the same. The same T1 with that packet alone (fast mode off: 0x02 || the packet, 122,436 bytes of calldata, no BLS
// check) 2,025,598, so 1,195,173 over the BLS-only spend; its transaction uses the calldata floor, 4,888,260, as a fast one does.
// A larger packet costs a little more to check: the 1.2 margin on execution (about 520,000 gas on a fast pool
// spend, 470,000 on one sent alone) covers it.
export const VERIFY_EXTRA = Object.freeze({ bls: 0, fast: 1_433_624, alone: 1_195_173, slow: 18_342 });
export const MODES = Object.freeze(['bls', 'fast', 'alone', 'slow']);
// the modes of a pool behind DualMode: priced by their calldata's tokens and their execution (limitFor)
const DUAL_MODES = Object.freeze(['fast', 'alone', 'slow']);
const NO_MODE = 'mode is bls, fast, alone or slow';
/** Execution gas a spend of `kind` with `outs` notes out and a `mode` proof is priced at (the sender's `verifyExtra` replaces the table's). */
export const execOf = (info, kind, outs, mode) => {
  const state = info?.fork === 'amsterdam' && mode !== 'bls' ? AMSTERDAM_STATE_GAS : 0;
  const x = BigInt(gasOf(info, kind, outs)) + BigInt(info?.verifyExtra?.[mode] ?? VERIFY_EXTRA[mode]) + BigInt(state);
  return x > 0n ? x : 0n;
};
/**
 * The gas limit of a spend: `tokens` its calldata's (else the most a `mode` spend with `exitBytes` of exitData carries), `bytes` its length
 * (read only after Glamsterdam) and `estimate` the
 * sender's eth_estimateGas, when it has one. 'bls': the estimate (else the table) x 1.2. A DualMode spend: when the estimate is over the
 * floor, execution binds and is the estimate less 21,000 and 4 x tokens; when the floor binds the estimate says only that execution is at most
 * that, so the table's figure stands unless it is more.
 */
export function limitFor(info, kind, outs, mode, { tokens = null, bytes = null, exitBytes = 0, estimate = null } = {}) {
  if (mode === 'bls') return limitOf(estimate ?? gasOf(info, kind, outs));
  if (!DUAL_MODES.includes(mode)) throw new RelayError(400, NO_MODE);
  const t = BigInt(tokens ?? maxTokens(mode, exitBytes));
  let exec = execOf(info, kind, outs, mode);
  const carry = { fork: info?.fork, bytes }, after = info?.fork === 'amsterdam';
  if (estimate != null) {
    const e = BigInt(estimate), room = e - BigInt(TX_GAS) - BigInt(STANDARD_TOKEN_GAS) * t, floor = floorGas(t, carry);
    // after Glamsterdam the floor is far above the execution's share, and a node's search may stop a little over it: up to 1/64 over is the floor
    exec = e > (after ? floor + floor / 64n : floor) ? room : (room < exec ? room : exec);
    if (exec < 0n) exec = 0n;
  }
  const limit = txGasLimit(t, exec, LIMIT_BPS, carry);
  return after && estimate != null && BigInt(estimate) > limit ? BigInt(estimate) : limit;
}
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
// a quote without a mode is for the bare BLS proof (what a wallet that names none sends)
const modeOf = (v) => {
  if (v == null) return 'bls';
  if (!MODES.includes(String(v))) throw new RelayError(400, NO_MODE);
  return String(v);
};
const exitBytesOf = (v) => {
  if (v == null) return 0;
  if (!/^\d{1,6}$/.test(String(v)) || Number(v) > MAX_DATA) throw new RelayError(400, `exitBytes is 0 to ${MAX_DATA}`);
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

/**
 * A quote for a spend sent to `to` paying in `asset` with `outs` notes out, its proof in `mode` (default 'bls') and `exitBytes` of exitData
 * (default 0; DualMode modes only): what the wallet binds into its proof. `gas` is what the shape uses at most before the margin.
 */
export function quoteOf(info, { to, asset, outs, mode, exitBytes }, now = Date.now()) {
  const kind = kindOf(info, to);
  if (!kind) throw new RelayError(400, 'not a pool v2 contract this relayer sends to');
  const k = outsOf(outs), m = modeOf(mode), x = exitBytesOf(exitBytes);
  const fees = [0, 1, 2].map((o) => feeFor(info, asset, limitFor(info, kind, o, m, { exitBytes: x }), info.quoteMarginBps ?? 12_500, info.gasPriceWei));
  if (fees[0] === null) throw new RelayError(400, 'this relayer takes no fee in that asset');
  const gas = m === 'bls' ? gasOf(info, kind, k) : Number(txGasUsed(maxTokens(m, x), execOf(info, kind, k, m), { fork: info.fork }));
  return {
    relayer: info.address, fee: String(fees[k]), fees: fees.map(String), outs: k, mode: m, gas,
    until: now + Number(info.quoteTtlMs ?? 10 * 60e3), chainId: info.chainId,
  };
}

/**
 * The checks the API makes before it keeps a submission (and the sender makes again before it signs): returns { id, kind, to, data, tx,
 * nfs, fee, asset, outs, mode, tokens, gasLimit, budgetWei, plain }, or throws RelayError. `gasLimit`, when given, is this very spend's (the
 * sender's, from its estimate: limitFor), else the one for its shape, mode and calldata. budgetWei: its fee in wei over its gas limit, the
 * most it is ever signed with per gas. A proof that is neither a fast proof, a packet alone, a slow nor a bare BLS proof by its bytes is
 * refused here. `mode` is read off the proof's bytes (dualmode.js proofShape) and nothing the caller says changes it: the fee is held to
 * the gas of the spend as it is, whatever mode it was quoted for.
 */
export function checkSubmit(info, body, { gasLimit = null } = {}) {
  if (!body || typeof body !== 'object') throw new RelayError(400, 'a body is { chainId, to, data }');
  if (String(body.chainId) !== String(info.chainId)) throw new RelayError(400, 'not the chain this relayer sends on');
  const data = String(body.data || '');
  if (!/^0x[0-9a-fA-F]+$/.test(data) || data.length > 2 + 2 * MAX_DATA) throw new RelayError(400, 'data must be the call, as hex');
  const kind = kindOf(info, body.to);
  if (!kind) throw new RelayError(400, 'not a pool v2 contract this relayer sends to');
  const call = decodeTxCall(data);
  if (!call || !fnsOf(kind).includes(call.fn)) throw new RelayError(400, `a ${kind} takes ${fnsOf(kind).join(' or ')}, in its canonical encoding`);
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
  const shape = proofShape(tx.proof);
  if (!shape || !MODES.includes(shape.mode)) throw new RelayError(400, 'the proof is not a fast proof, a packet alone, a slow or a BLS-only proof (dapp/pool-v2/dualmode.js)');
  const mode = shape.mode, tokens = calldataTokens(data);
  const outs = tx.out.filter((x) => x !== 0n).length;
  const limit = BigInt(gasLimit ?? limitFor(info, kind, outs, mode, { tokens, bytes: (data.length - 2) / 2 }));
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
    outs, mode, tokens, gasLimit: limit, budgetWei,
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
/**
 * Gas a spend is simulated with before the relayer's own estimate exists: the table's gas for its shape, and half again; for a DualMode
 * spend half again on execution, and never under the calldata floor (a call below it is refused before it runs). `tokens`: its calldata's,
 * else the most the mode carries (`bytes`: its length, read only after Glamsterdam).
 */
export const simGas = (info, kind, outs = 2, mode = 'bls', tokens = null, bytes = null) => (mode === 'bls'
  ? Math.ceil(gasOf(info, kind, outs) * 1.5)
  : Number(txGasLimit(tokens ?? maxTokens(mode), execOf(info, kind, outs, mode), 15_000, { fork: info?.fork, bytes })));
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
const ERRORS = ['Spent()', 'UnknownRoot()', 'InvalidProof()', 'DuplicateNullifier()', 'NotCaller()', 'BadMemo()', 'DeadEnd()', 'NotField()', 'NoInput()',
  'UnknownAsset()', 'WrongValue()', 'BadKind()', 'BadTerms()', 'WrongAmount()', 'WrongAsset()', 'ShortArrival()', 'NotForThisRouter()', 'NotForThisEscrow()', 'InputLeft()',
  // the txBTC exit (TaxisV2Adapter, and the gate it burns the lock at)
  'NotForThisAdapter()', 'WrongClass()', 'WrongExit()', 'NotEscrowed()', 'WrongBurn()', 'NotRedeemed()', 'InvalidOpening()',
  // a cross-out at the bridge gate (LaneStale: the lane to Bitcoin is not live, and the gate takes no cross-out)
  'NotForThisGate()', 'LaneStale()', 'ZeroUnits()', 'BadDestination()'];
const SELECTORS = Object.fromEntries(ERRORS.map((e) => [bytesToHex(keccak_256(new TextEncoder().encode(e))).slice(0, 8), e.slice(0, -2)]));
export function revertReason(err) {
  const s = String(err?.data ?? err?.rpc?.data ?? err?.message ?? err ?? '');
  const m = s.match(/0x([0-9a-f]{8})/i);
  return (m && SELECTORS[m[1].toLowerCase()]) || s.slice(0, 160);
}
