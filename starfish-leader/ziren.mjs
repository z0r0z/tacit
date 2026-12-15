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

/// The gas the settlement's calls from `from` on may take at most: what each names, else one transaction's cap.
export const settlementGas = (calls, from = 0) => calls.slice(from).reduce((g, c) => g + BigInt(c.gas ?? TX_GAS_CAP), 0n);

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

/// The receipt of the first of `hashes` mined within `secs`, including a reverted one. A read that fails is looked at again: the
/// calls are in flight, and a throw here would have the settlement sign the same call at the next nonce, to be paid twice.
async function lateReceipt(rpc, hashes, secs) {
  for (let t = 0; t < secs; t++) {
    for (const h of hashes) {
      const r = await rpc.call('eth_getTransactionReceipt', [h]).catch(() => null);
      if (r) return r;
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  return null;
}

/// Waits until the node reads a block at or past `block` (a mined call's receipt block), at most `ms`: a public node answering from a block behind
/// would refuse the next call of the settlement (or its gas estimate) for a state it has not reached yet. A node that cannot say, or a receipt that
/// names no block, ends the wait at once, and a node that does not catch up in time is no failure: the call is run all the same.
async function nodeReaches(rpc, block, ms, pollMs) {
  if (block == null) return;
  let want;
  try { want = BigInt(block); } catch { return; }
  for (const end = Date.now() + ms; ; ) {
    let have;
    try { have = BigInt(await rpc.call('eth_blockNumber', [])); } catch { return; }
    if (have >= want || Date.now() >= end) return;
    await new Promise((res) => setTimeout(res, pollMs));
  }
}

/// Sends `calls` to `verifier` in order: each run first for what it returns, then sent with `send(to, data, { gas })` (one transaction from the
/// leader's key with its next nonce, its receipt once mined), mined before the next is run.
///
/// The verifier's calls are anyone's to send, and the record a call uses up is used up by whichever copy of it is mined first, so a copy of the
/// leader's own transaction mined ahead of it makes that transaction revert with the settlement moved on. When a call's transaction fails, the
/// settlement is done if `verified()` reads true; else it goes on from the furthest call that still runs (eth_call) on what the call before it
/// returned: the call after one a copy used up, or the same call when its transaction failed on its own. A call is sent at most `tries` times in
/// one attempt. `progress` ({ outs, mined }) is the caller's to keep across attempts: `outs[i]` is what call i returned when run (what call i + 1
/// is given), `mined` how many calls from the first are used up. An attempt given the same `progress` starts from the furthest call that still
/// runs, so a call once mined is not sent again. Keep the pending call index and hashes with the outputs until a receipt resolves them.
///
/// The verifier does not know the chain, so its calls go on succeeding for a block another leader has landed in front of: `stillOnTop()` (when
/// given) is asked before each call is sent, and a false answer ends the settlement with an error that has `stale` set, before that call is paid
/// for. A `stillOnTop` that fails to answer is no answer: the settlement goes on. After each mined call the node is waited for (`lagMs`, asked
/// every `lagPollMs`) to read the block that call was mined in, so the next call is not run against a node a block behind.
export async function settle({ rpc, send, from, verifier, calls, log = () => {}, verified = null, progress = { outs: [], mined: 0 }, onProgress = () => {}, tries = 3, lateSecs = 600, stillOnTop = null, lagMs = 30_000, lagPollMs = 1000 }) {
  // every call's size is known before the first is sent, a streaming step's within the bound on the state it carries
  const fixed = calls.map((c) => (c.data != null ? bytesOf(c.data).length : c.step != null ? 4 + 32 * 5 + bytesOf(c.chunk).length + STATE_BOUND_BYTES : null)).filter((n) => n != null);
  const over = fixed.find((n) => !fitsMempool(n));
  if (over != null) throw new Error(`a call of the hash leg's settlement is ${over} bytes, more than one transaction of the public mempool holds`);
  const heavy = calls.find((c) => c.gas != null && !(Number.isSafeInteger(c.gas) && c.gas > 0 && c.gas <= TX_GAS_CAP));
  if (heavy) throw new Error(`a call of the hash leg's settlement names ${heavy.gas} gas, more than one transaction may carry (${TX_GAS_CAP})`);
  const { outs } = progress;
  const dataOf = (i) => {
    const data = callData(calls[i], i ? outs[i - 1] : new Uint8Array(0));
    if (!fitsMempool(data.length)) throw new Error(`call ${i} of the hash leg's settlement is ${data.length} bytes, more than one transaction of the public mempool holds`);
    return data;
  };
  let unrun = null;
  // (`onProgress` is told whenever `progress` moves, for a caller that keeps it across a restart; a failure of its own never fails the settlement)
  const moved = () => { try { onProgress(); } catch { /* the caller's record, not the settlement */ } };
  const run = async (i) => { outs[i] = returnedBytes(await rpc.call('eth_call', [{ from, to: verifier, data: hexOf(dataOf(i)), gas: '0x' + TX_GAS_CAP.toString(16) }, 'latest'])); moved(); };
  // the furthest call, from `top` down to the first not known used up, that runs on what the call before it returned (-1 for none): a call
  // whose record is used up runs no more, and the one after the last used up does
  const resume = async (top) => {
    for (let j = Math.min(top, calls.length - 1); j >= progress.mined; j--) {
      if (j > 0 && outs[j - 1] == null) continue;
      try { await run(j); return j; } catch (e) { unrun = e; }
    }
    return -1;
  };
  const settled = async () => Boolean(verified) && (await verified());
  const pendingReceipt = async () => {
    const p = progress.pending;
    const r = await lateReceipt(rpc, p.hashes, lateSecs);
    if (!r) throw new Error(`call ${p.index} of the hash leg's settlement still has an unresolved transaction`);
    delete progress.pending; // a receipt resolves the nonce, whether successful or reverted
    if (r.status !== '0x1') { moved(); throw new Error(`tx ${r.transactionHash} reverted`); }
    return r;
  };
  const noteMined = async (i, r) => {
    progress.mined = i + 1;
    moved();
    log({ zirenSettled: i + 1, of: calls.length, tx: r.transactionHash, gas: Number(BigInt(r.gasUsed)) });
    // Also wait after a recovered or final receipt, before the next simulation or verification read.
    await nodeReaches(rpc, r.blockNumber, lagMs, lagPollMs);
  };
  if (progress.pending) {
    const index = progress.pending.index;
    try {
      const r = await pendingReceipt();
      await noteMined(index, r);
      if (index + 1 === calls.length) return;
    } catch (e) {
      if (progress.pending) throw e; // an unreadable or absent receipt is not a failed transaction
      if (await settled()) return;
      // A reverted transaction may have been overtaken by a copy; resume probes the current state below.
    }
  }
  const sent = new Array(calls.length).fill(0);
  let takenCount = 0;
  let i = await resume(outs.length);
  while (i >= 0) {
    if (stillOnTop) {
      let on = true;
      try { on = (await stillOnTop()) !== false; } catch { /* no answer is no reason to stop */ }
      if (!on) { const e = new Error(`another block landed in front of this one: the settlement stops before call ${i}`); e.stale = true; throw e; }
    }
    if (sent[i]++ >= tries) throw new Error(`call ${i} of the hash leg's settlement failed ${tries} times`);
    try {
      let r;
      try { r = await send(verifier, dataOf(i), { gas: calls[i].gas ?? null, callIndex: i }); } catch (e) {
        // a call not mined in time (after the price was raised in place: tacit-leader/rpc.mjs) may still be mined: it is waited for, never sent again
        // at a new nonce, where both could be paid for and the second would revert
        if (!(e?.timedOut && e.hashes?.length)) throw e;
        progress.pending = { index: i, hashes: [...e.hashes] };
        moved();
        r = await pendingReceipt();
      }
      await noteMined(i, r);
      if (i + 1 === calls.length) return;
      i = await resume(i + 1);
    } catch (e) {
      if (e.transactionPending || e.transactionJournal) throw e;
      log({ zirenSettleFailed: i + 1, of: calls.length, error: String(e?.message || e).slice(0, 200) });
      if (progress.pending) throw e;
      // a nonce another process took (the V1 leader sends from this key too) is no fault of the call: it is sent again at the next nonce and the try is not counted
      // (at most 20 times in one settlement, so a key that is always taken cannot hold it for ever)
      if (e?.nonceTaken && ++takenCount <= 20) sent[i] = Math.max(0, sent[i] - 1);
      if (await settled()) return;
      i = await resume(i + 1);
      if (i < 0) throw e;
    }
  }
  if (await settled()) return;
  throw new Error(`no call of the hash leg's settlement runs from call ${progress.mined} on${unrun ? ` (${String(unrun.message || unrun).slice(0, 200)})` : ''}`);
}
