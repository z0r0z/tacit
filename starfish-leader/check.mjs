// The beta chain's free admission check (`check(lander, publicValues)` on its lens, `TacitV2Lens`; the chain itself has no such function), a view that reverts with the error `land` would give before it verifies anything): asked as an
// eth_call before a streaming send and before `land`, so a leader that was overtaken stops before it pays for more. The alpha has no `check` (the call reverts with no
// data), so nothing here stops anything unless the chain answers with one of its own errors; USE_CHECK=1 turns it on once the beta chain is the one in use.
//
// Only errors that no passing of time can undo end a settlement: the chain froze, another block is on top, the public values are not a block this chain takes, its relation,
// fee address or caps are wrong. The others (BadTime, NotYourTurn, BadQueue, BadSkip, QueueOverdue) depend on the clock of the block `check` is run in, which is not the block
// `land` will be mined in, so they are reported (`soft`) and left to the leader's own look-ahead (`landRefusal`, abi.mjs).
import { calldata, hexOf, errorName } from './abi.mjs';

export const HARD_REFUSALS = new Set(['Frozen', 'NotOnTop', 'BadPublicValues', 'WrongRelation', 'BadFeeTo', 'WrongCaps']);

/// → { ok: true } | { refused: 'NotOnTop', hard: true } | { refused: 'BadTime', hard: false } | { unavailable: true } (no `check` on this chain, or no answer).
/// `call(method, params)` is the leader's JSON-RPC call (it throws an error with `rpc.data` for a revert).
export async function chainCheck({ call, lens, lander, publicValues }) {
  let data;
  try { data = hexOf(calldata('TacitV2Lens', 'check', [lander, publicValues])); } catch { return { unavailable: true }; }
  try {
    await call('eth_call', [{ to: lens, from: lander, data }, 'latest']);
    return { ok: true };
  } catch (e) {
    const name = errorName(e?.rpc?.data);
    return name ? { refused: name, hard: HARD_REFUSALS.has(name) } : { unavailable: true };
  }
}
