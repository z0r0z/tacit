// The exits a block credits, as what the leader pays out: each (asset, address) once, kept as "asset:address" in the live leader's payout ledger
// (tacit-leader/exits.mjs: a bounded pass, retries that back off, a zero read believed only after a rest), and paid with withdraw(asset, to).
import { bytesOf, hexOf, EXIT_LEN } from './abi.mjs';

/// The (asset, address) pairs a block's exit list credits (asset ‖ amount ‖ address, 96 bytes each), each once, as "0x<asset>:0x<address>".
export function exitsIn(list) {
  const b = bytesOf(list || '0x'), out = [];
  for (let i = 0; i + EXIT_LEN <= b.length; i += EXIT_LEN) {
    const key = `${hexOf(b.subarray(i, i + 32))}:${hexOf(b.subarray(i + 76, i + 96))}`;
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

/// A ledger key's asset and address.
export function splitKey(key) {
  const [asset, to] = String(key).split(':');
  return { asset, to };
}
