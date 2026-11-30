// decodeCEtchPayload (worker/src/index.js) reads the payload of a confidential etch:
//   opcode (T_CETCH) | ticker length (1 to 16) | ticker (UTF-8) | decimals (0 to 8) | commitment (33) | amount ciphertext (8) | range proof length (2, little endian) | range proof |
//   mint authority (32) | image length (2, little endian, at most 256) | image (UTF-8)
// It gives back the fields it read, or null for anything that does not fit that exactly. These checks pin the edges of those rules.
// (The check after the decimals, `p + 33 + 8 + 2 > payload.length`, can never fire: the 81-byte minimum at the top of the function already covers it, so it has no test.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeCEtchPayload, T_CETCH } from '../worker/src/index.js';

const zeros = (n) => new Uint8Array(n);
const le16 = (n) => [n & 0xff, n >> 8];
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const COMMITMENT = Uint8Array.from({ length: 33 }, (_, i) => i + 1);

// a whole payload, any field of which can be changed
const etch = ({ ticker = 'A', tickerBytes, decimals = 0, rp = 0, mint = zeros(32), img = new Uint8Array(0), imgLen } = {}) => {
  const t = tickerBytes ?? new TextEncoder().encode(ticker);
  return cat([T_CETCH, t.length], t, [decimals], COMMITMENT, zeros(8), le16(rp), zeros(rp), mint, le16(imgLen ?? img.length), img);
};

test('a whole payload gives back the ticker, decimals, commitment and mint authority, with no image and not mintable', () => {
  assert.deepEqual(decodeCEtchPayload(etch()), { ticker: 'A', decimals: 0, commitment: hex(COMMITMENT), image_uri: null, mintable: false, mint_authority: '00'.repeat(32) });
});

test('a mint authority with any byte set is mintable, wherever the byte is', () => {
  const mint = zeros(32); mint[31] = 1;
  const r = decodeCEtchPayload(etch({ mint }));
  assert.equal(r.mintable, true);
  assert.equal(r.mint_authority, hex(mint));
});

test('the ticker is 1 to 16 bytes of UTF-8: 1 and 16 are read, 0 and 17 are not, a multi-byte ticker is read whole, and bytes that are not UTF-8 are refused', () => {
  assert.equal(decodeCEtchPayload(etch({ ticker: 'A' })).ticker, 'A');
  assert.equal(decodeCEtchPayload(etch({ ticker: 'A'.repeat(16) })).ticker, 'A'.repeat(16));
  assert.equal(decodeCEtchPayload(etch({ tickerBytes: new Uint8Array(0) })), null);
  assert.equal(decodeCEtchPayload(etch({ ticker: 'A'.repeat(17) })), null);
  assert.equal(decodeCEtchPayload(etch({ ticker: 'é' })).ticker, 'é');
  // a whole payload (decimals and all) whose only fault is that the ticker byte is not UTF-8
  assert.equal(decodeCEtchPayload(etch({ tickerBytes: Uint8Array.of(0xff) })), null);
});

test('decimals up to 8 are read, 9 is refused', () => {
  assert.equal(decodeCEtchPayload(etch({ decimals: 8 })).decimals, 8);
  assert.equal(decodeCEtchPayload(etch({ decimals: 9 })), null);
});

test('the range proof length is two bytes, little endian: 256 and 300 are read as such (not as 512 or more), and a proof that ends exactly at the mint authority is accepted', () => {
  assert.equal(decodeCEtchPayload(etch({ rp: 256 })).ticker, 'A');
  assert.equal(decodeCEtchPayload(etch({ rp: 300 })).ticker, 'A');
  assert.equal(decodeCEtchPayload(etch({ rp: 10 })).mint_authority, '00'.repeat(32));   // (the payload ends right after: the proof, the authority and the image length fit to the byte)
});

test('a range proof that claims more bytes than the payload has is refused', () => {
  const whole = etch({ rp: 10 });
  const short = cat(whole.slice(0, 1 + 1 + 1 + 1 + 33 + 8), le16(11), whole.slice(1 + 1 + 1 + 1 + 33 + 8 + 2));   // says 11, has 10
  assert.equal(decodeCEtchPayload(short), null);
});

test('the image length is two bytes, little endian, and at most 256: 256 is read whole, 257 is refused, and the image is read as UTF-8', () => {
  const r = decodeCEtchPayload(etch({ img: new TextEncoder().encode('a'.repeat(256)) }));
  assert.equal(r.image_uri.length, 256);
  assert.equal(decodeCEtchPayload(etch({ img: new TextEncoder().encode('a'.repeat(257)) })), null);
  assert.equal(decodeCEtchPayload(etch({ img: new TextEncoder().encode('ipfs://x') })).image_uri, 'ipfs://x');
  assert.equal(decodeCEtchPayload(etch({ img: Uint8Array.of(0xff) })), null);
});

test('the payload must be exactly as long as its fields say: a byte more or less after the image is refused', () => {
  const whole = etch({ img: new TextEncoder().encode('abc') });
  assert.notEqual(decodeCEtchPayload(whole), null);
  assert.equal(decodeCEtchPayload(cat(whole, [0])), null);
  assert.equal(decodeCEtchPayload(whole.slice(0, -1)), null);
});

test('nothing, the wrong opcode, and a payload under the 81-byte minimum are refused', () => {
  assert.equal(decodeCEtchPayload(null), null);
  assert.equal(decodeCEtchPayload(new Uint8Array(0)), null);
  const whole = etch();
  assert.equal(whole.length, 81);
  assert.notEqual(decodeCEtchPayload(whole), null);
  assert.equal(decodeCEtchPayload(whole.slice(0, 80)), null);
  const wrong = whole.slice(); wrong[0] = T_CETCH + 1;
  assert.equal(decodeCEtchPayload(wrong), null);
});
