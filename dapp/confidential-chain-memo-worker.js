// Module worker: opens Tacit chain memos with a key off the page's thread. Each memo is one secp256k1 multiplication and one ML-KEM-768 decapsulation
// (several milliseconds in script, half of one in WebAssembly: scan-fast.js), and a wallet that has not read the chain on this device opens every memo it has.
//   { id, secret: { scan, kem }, memos: [Uint8Array, …] } → { id, opened: [{ value, s } | null | undefined, …] }
// It runs tacit-chain-memo.js openMemo, the function the page runs; the page checks each memo that opens against its leaf. undefined: this worker could
// not open that one, and the page does. The key is held for a request and then dropped; the page ends this worker a few seconds after its last job.
import { openMemos, memoChecks } from './tacit-chain-memo.js';
import { scanFast } from './scan-fast.js';

const fast = scanFast(memoChecks);

self.onmessage = async ({ data }) => {
  const { id, secret, memos } = data || {};
  try {
    const opened = openMemos(memos, secret, await fast);
    self.postMessage({ id, opened });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
