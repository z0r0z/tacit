// Tacit's relayer for pool v2 (contracts/poolv2): a wallet proves a spend that names the relayer and its fee (both bound by the proof's
// extHash), and the relayer sends it and pays the gas, so the person needs no Ethereum account of their own to spend.
//
// The page asks through the private route (dapp/pool-v2/relay.js, the API's carried paths /pool-v2/relay/*); the API takes the asks and keeps
// them (worker/src/index.js), and the sender (fulfiller/pool-v2-relay.mjs, in the hosted watchtower) signs and sends them from its own key and
// writes what it has (its address, contracts, gas price and fee terms) for the API to quote from. The API holds no key.
//
//   GET  /pool-v2/relay/info?chain=<id>                -> the sender's terms, and whether it is ready
//   POST /pool-v2/relay/quote  { chainId, to, asset }  -> { relayer, fee, until, gas }      fee in the asset's units, for a proof made now
//   POST /pool-v2/relay/submit { chainId, to, data }   -> { id, state }                    data: transact / run / lock / redeem calldata
//   GET  /pool-v2/relay/status?chain=<id>&id=<id>      -> { id, state, txHash?, error? }
//
// A submission's id is keccak256(data): the same calldata sent twice is one job. A spend is checked before it is kept: the contract and the
// function it calls (the pool's `transact`, a router's `run`, the escrow's `lock`, the adapter's `redeem`), that it pays this relayer at least
// the fee its gas costs now, and an eth_call from the relayer's address (a spend that would revert is refused, not queued). Its nullifiers are
// held while it is open, so a second spend of the same note is refused until the first is settled either way.
//
// Shared by the API and the sender, so both check a spend the same way.
import { keccak_256, bytesToHex } from '../../dapp/vendor/tacit-deps.min.js';
import { decodeTxCall } from '../../dapp/pool-v2/abi.js';

export const jobKey = (chainId, id) => `pool-v2-relay:${chainId}:${id}`;
export const jobPrefix = (chainId) => `pool-v2-relay:${chainId}:`;
export const infoKey = (chainId) => `pool-v2-relay-info:${chainId}`;
export const nfKey = (chainId, nf) => `pool-v2-relay-nf:${chainId}:${BigInt(nf).toString(16)}`;
export const nonceKey = (chainId) => `pool-v2-relay-nonce:${chainId}`;

// A job's states. `queued`: checked by the API; `signed`: signed and kept, being sent (a restart sends the same bytes, never another
// transaction); `sent`: the chain has it; `landed`: mined and succeeded; `failed`: mined and reverted, or given up; `refused`: the sender
// would not send it (it would revert now, or the fee no longer covers the gas): the wallet proves again with a new quote.
export const OPEN = new Set(['queued', 'signed', 'sent']);
export const JOB_TTL_S = 7 * 86400;
export const INFO_FRESH_MS = 2 * 60e3;
export const MAX_DATA = 16_384; // bytes of calldata: a spend with two memos and a 352-byte exitData is about 3.6 KB

// What each contract kind takes.
export const KIND_FN = Object.freeze({ pool: 'transact', escrow: 'lock', v2Router: 'run', swapRouter: 'run', adapter: 'redeem' });
// Gas to price a quote with, before the proof exists (measured on anvil, section 5.3 of the design: transact 2 out 0.91M; router 1.35M).
export const DEFAULT_GAS = Object.freeze({ pool: 1_150_000, escrow: 900_000, v2Router: 900_000, swapRouter: 1_400_000, adapter: 450_000 });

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

/** Units of `asset` that `gas` costs at the sender's gas price, times `bps`/10,000, rounded up. Null for an asset it takes no fee in. */
export function feeFor(info, asset, gas, bps) {
  const a = info?.assets?.[String(BigInt(asset))];
  if (!a || !(BigInt(a.weiPerUnit || 0) > 0n)) return null;
  const wei = BigInt(gas) * BigInt(info.gasPriceWei) * BigInt(bps);
  const per = BigInt(a.weiPerUnit) * 10_000n;
  return (wei + per - 1n) / per;
}

/** A quote for a spend sent to `to` paying in `asset`: what the wallet binds into its proof. */
export function quoteOf(info, { to, asset }, now = Date.now()) {
  const kind = kindOf(info, to);
  if (!kind) throw new RelayError(400, 'not a pool v2 contract this relayer sends to');
  const gas = Number(info.gas?.[kind] ?? DEFAULT_GAS[kind]);
  const fee = feeFor(info, asset, gas, info.quoteMarginBps ?? 12_500);
  if (fee === null) throw new RelayError(400, 'this relayer takes no fee in that asset');
  return { relayer: info.address, fee: String(fee), gas, until: now + Number(info.quoteTtlMs ?? 10 * 60e3), chainId: info.chainId };
}

/**
 * The checks the API makes before it keeps a submission (and the sender makes again before it signs): returns { id, kind, to, data, tx,
 * nfs, fee, asset }, or throws RelayError. `gas`, when given, is the estimate for this very spend (the sender's), else the quote's table.
 */
export function checkSubmit(info, body, { gas = null } = {}) {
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
  const need = feeFor(info, tx.asset, gas ?? Number(info.gas?.[kind] ?? DEFAULT_GAS[kind]), info.acceptMarginBps ?? 10_000);
  if (need === null) throw new RelayError(400, 'this relayer takes no fee in that asset');
  if (tx.fee < need) throw new RelayError(402, 'the fee no longer covers the gas: quote again and prove again', { needFee: String(need) });
  return { id: jobIdOf(data), kind, to, data: data.toLowerCase(), tx, nfs: tx.nf.filter((x) => x !== 0n).map(String), fee: String(tx.fee), asset: String(tx.asset) };
}

/** What anyone may read of a job. */
export const publicStatus = (rec) => ({
  id: rec.id, state: rec.state, ...(rec.txHash && rec.state !== 'queued' ? { txHash: rec.txHash } : {}),
  ...(rec.error ? { error: rec.error } : {}), ...(rec.needFee ? { needFee: rec.needFee } : {}), at: rec.at,
});

/** The sender's terms as the API shows them. */
export const publicInfo = (info, now = Date.now()) => info ? ({
  chainId: info.chainId, relayer: info.address, contracts: info.contracts, assets: Object.keys(info.assets || {}),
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
