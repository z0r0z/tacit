// The worker's envelope decoder (worker/src/index.js decodeEnvelopeScript) takes exactly the scripts the proving program's parser takes on
// the points both check: an empty push (OP_0) inside the envelope body is not an envelope, and a well-formed one still decodes.
import assert from 'node:assert';
const { decodeEnvelopeScript } = await import('../worker/src/index.js');
const key = new Uint8Array(32).fill(7);
const magic = new TextEncoder().encode('TACIT');
const script = (...body) => Uint8Array.from([32, ...key, 0xac, 0x00, 0x63, ...body, 0x68]);
const ok = script(5, ...magic, 1, 0x01, 3, 0x42, 1, 2);
assert.ok(decodeEnvelopeScript(ok), 'a well-formed envelope decodes');
assert.strictEqual(decodeEnvelopeScript(ok).opcode, 0x42);
assert.strictEqual(decodeEnvelopeScript(script(5, ...magic, 1, 0x01, 0x00, 3, 0x42, 1, 2)), null, 'an empty push in the body is refused');
assert.strictEqual(decodeEnvelopeScript(script(5, ...magic, 1, 0x01, 3, 0x42, 1, 2, 0x00)), null, 'an empty push at the end of the body is refused');
console.log('3/3 envelope empty-push checks passed');
