// Quick check for change 10: fatal: false allows invalid UTF-8
import { decodeCEtchPayload, T_CETCH } from '../worker/src/index.js';
import assert from 'node:assert';

const u8 = (...nums) => new Uint8Array(nums);
const zeroes = (n) => new Uint8Array(n);
function concat(...bufs) {
  let n = 0; for (const b of bufs) n += b.length;
  const out = new Uint8Array(n); let p = 0;
  for (const b of bufs) { out.set(b, p); p += b.length; }
  return out;
}

const payload = concat(
  u8(T_CETCH), u8(1), u8(0xff), zeroes(33), zeroes(8),
  u8(0, 0), zeroes(32), u8(0, 0),
);
const result = decodeCEtchPayload(payload);
console.log('result:', result);
assert.strictEqual(result, null, 'invalid UTF-8 ticker should be rejected');
