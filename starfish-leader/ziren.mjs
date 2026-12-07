// The hash leg's settlement, sent by the leader itself (ZIREN_LAND=builtin). The verifier OPSuccinct's generator makes for Ziren's compact shrink of
// the block program (ZIREN_VERIFIER, the contract ZirenBlockVerifier.SHRINK names) settles a proof over a sequence of transactions of its own, after
// which `verify(bytes, bytes32 digest)` reads true for the block's digest (SHA-256 of its public values) whatever proof it is handed, so the landing
// passes an empty proof for the hash leg.
//
// The sequence is the prover's to write, beside its proof ({out}.calls: one call a line, JSON: { data }; { selector, context: true }, called with
// the bytes the call before it returned; or { step: k, chunk }, the streaming build's step(k, state, chunk) with the state the call before it
// returned; any may name its gas); with none written it is the two-step build's, begin(packet, digest) then finish(context). Each call is run first (eth_call) for what it returns, then sent from the leader's key with its next nonce to the
// RPC everything else goes to, and mined before the next. Every one must fit the public mempool, so no block builder is needed: a call that would
// not is refused before the first is sent.
import { calldataOf, encode, decode, bytesOf, hexOf } from './abi.mjs';
import { concatBytes } from '../dapp/vendor/tacit-deps.min.js';

/// The public mempool's limit on one transaction, RLP-encoded, and what a transaction adds to its calldata at most (nonce, fees, gas, recipient,
/// value and signature, with their lengths).
export const MEMPOOL_TX_BYTES = 131_072;
export const TX_ENVELOPE_BYTES = 256;
/// Osaka's limit on one transaction's gas.
export const TX_GAS_CAP = 16_777_216;

/// Whether calldata of `n` bytes makes a transaction the public mempool takes.
export const fitsMempool = (n) => n + TX_ENVELOPE_BYTES <= MEMPOOL_TX_BYTES;

/// The two-step build's settlement of `packet` for `digest`: begin(packet, digest), then finish with the context begin returns.
export function twoStep(packet, digest) {
  return [{ data: hexOf(calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], [packet, digest])) }, { selector: hexOf(calldataOf('finish(bytes)', ['bytes'], ['0x']).subarray(0, 4)), context: true }];
}

/// The most a recorded state a streaming step carries forward can add to its call (the build's states are a few KB).
export const STATE_BOUND_BYTES = 8_192;

/// The calls a prover wrote: one JSON object a line.
export function readCalls(text) {
  const calls = String(text).split('\n').map((l) => l.trim()).filter(Boolean).map((l) => JSON.parse(l));
  for (const c of calls) {
    const step = Number.isSafeInteger(c.step) && c.step >= 0 && typeof c.chunk === 'string';
    if (!(typeof c.data === 'string' || (typeof c.selector === 'string' && c.context === true) || step)) {
      throw new Error('a settlement call is { data }, { selector, context: true } or { step, chunk }');
    }
  }
  return calls;
}

/// The calldata of a call, given what the call before it returned.
function callData(c, returned) {
  if (c.context) return concatBytes(bytesOf(c.selector), encode(['bytes'], [returned]));
  if (c.step != null) return calldataOf('step(uint256,bytes,bytes)', ['uint256', 'bytes', 'bytes'], [BigInt(c.step), returned, bytesOf(c.chunk)]);
  return bytesOf(c.data);
}

/// Whether the verifier holds `digest` as settled.
export async function zirenVerified(rpc, verifier, digest) {
  const r = await rpc.call('eth_call', [{ to: verifier, data: hexOf(calldataOf('verify(bytes,bytes32)', ['bytes', 'bytes32'], ['0x', digest])) }, 'latest']);
  return BigInt(hexOf(bytesOf(r).subarray(0, 32))) === 1n;
}

/// What a call returned, as the bytes the next call is given: its `bytes` when it returns one, else all it returned.
function returnedBytes(r) {
  const b = bytesOf(r || '0x');
  try { return decode(['bytes'], b)[0]; } catch { return b; }
}

/// Sends `calls` to `verifier` in order: each run first for what it returns, then sent with `send(to, data, { gas })` (one transaction from the
/// leader's key with its next nonce, its receipt once mined), mined before the next is run.
export async function settle({ rpc, send, from, verifier, calls, log = () => {} }) {
  // every call's size is known before the first is sent, a streaming step's within the bound on the state it carries
  const fixed = calls.map((c) => (c.data != null ? bytesOf(c.data).length : c.step != null ? 4 + 32 * 5 + bytesOf(c.chunk).length + STATE_BOUND_BYTES : null)).filter((n) => n != null);
  const over = fixed.find((n) => !fitsMempool(n));
  if (over != null) throw new Error(`a call of the hash leg's settlement is ${over} bytes, more than one transaction of the public mempool holds`);
  let returned = new Uint8Array(0);
  for (const [i, c] of calls.entries()) {
    const data = callData(c, returned);
    if (!fitsMempool(data.length)) throw new Error(`call ${i} of the hash leg's settlement is ${data.length} bytes, more than one transaction of the public mempool holds`);
    returned = returnedBytes(await rpc.call('eth_call', [{ from, to: verifier, data: hexOf(data), gas: '0x' + TX_GAS_CAP.toString(16) }, 'latest']));
    const r = await send(verifier, data, { gas: c.gas ?? null });
    log({ zirenSettled: i + 1, of: calls.length, tx: r.transactionHash, gas: Number(BigInt(r.gasUsed)) });
  }
}
