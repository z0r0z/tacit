// Tests for decodeCEtchPayload boundary conditions.
import { decodeCEtchPayload, T_CETCH } from '../worker/src/index.js';

let pass = 0, fail = 0;
function test(label, fn) {
  try {
    const ok = fn();
    if (ok === true) { console.log(`  PASS  ${label}`); pass++; }
    else             { console.log(`  FAIL  ${label}`); fail++; }
  } catch (e) {
    console.log(`  THROW ${label}: ${e.message}`); fail++;
  }
}

const u8 = (...nums) => new Uint8Array(nums);
const zeroes = (n) => new Uint8Array(n);
function concat(...bufs) {
  let n = 0; for (const b of bufs) n += b.length;
  const out = new Uint8Array(n); let p = 0;
  for (const b of bufs) { out.set(b, p); p += b.length; }
  return out;
}

// Minimal valid CETCH payload:
// opcode(1) || tlen(1) || ticker(1) || decimals(1) || commitment(33) ||
// amount_ct(8) || rp_len(2 LE) || mint_authority(32) || img_len(2 LE)
const minCetch = () => concat(
  u8(T_CETCH), u8(1), u8(0x41), u8(0), zeroes(33), zeroes(8),
  u8(0, 0), zeroes(32), u8(0, 0),
);

// Build a payload with a non-zero range proof of exactly rpLen bytes.
function makeCetchWithRangeproof(rpLen) {
  const ticker = new TextEncoder().encode('A');
  const rp = new Uint8Array(rpLen);
  const mintAuth = zeroes(32);
  return concat(
    u8(T_CETCH), u8(ticker.length), ticker, u8(0), zeroes(33), zeroes(8),
    u8(rpLen & 0xff, (rpLen >> 8) & 0xff), rp, mintAuth, u8(0, 0),
  );
}

// Build a payload with a non-zero image URI of exactly imgLen bytes.
function makeCetchWithImage(imgLen) {
  const ticker = new TextEncoder().encode('A');
  const img = new Uint8Array(imgLen);
  const mintAuth = zeroes(32);
  return concat(
    u8(T_CETCH), u8(ticker.length), ticker, u8(0), zeroes(33), zeroes(8),
    u8(0, 0), zeroes(32), u8(imgLen & 0xff, (imgLen >> 8) & 0xff), img,
  );
}

// ── Change 1: rpLen shift amount 8 vs 9 ──
// A rangeproof whose length has bit 8 set (>=256) would be read differently.
// With shift 8: rpLen = lo | (hi << 8) = correct LE uint16.
// With shift 9: rpLen = lo | (hi << 9) = wrong value.
test('decodeCEtchPayload: rpLen with hi byte set (>=256) is read correctly', () => {
  // rp_len = 256 = 0x0100 LE => bytes [0x00, 0x01]
  const rpLen = 256;
  const payload = makeCetchWithRangeproof(rpLen);
  const result = decodeCEtchPayload(payload);
  return result !== null;
});

// ── Change 2: boundary check > vs >= at rangeproof ──
// A payload where p + rpLen + 32 + 2 === payload.length should be valid.
test('decodeCEtchPayload: rangeproof at exact boundary is accepted', () => {
  const rpLen = 10;
  const payload = makeCetchWithRangeproof(rpLen);
  const result = decodeCEtchPayload(payload);
  return result !== null;
});

// ── Change 3: boundary check > vs >= after decimals ──
test('decodeCEtchPayload: minimum payload accepted', () => {
  const result = decodeCEtchPayload(minCetch());
  return result !== null;
});

// ── Change 4: decimals > 8 vs >= 9 ──
test('decodeCEtchPayload: decimals=8 is accepted', () => {
  const payload = concat(
    u8(T_CETCH), u8(1), u8(0x41), u8(8), zeroes(33), zeroes(8),
    u8(0, 0), zeroes(32), u8(0, 0),
  );
  const result = decodeCEtchPayload(payload);
  return result !== null;
});

// ── Change 5: decimals > 8 vs > 9 ──
test('decodeCEtchPayload: decimals=9 is rejected', () => {
  const payload = concat(
    u8(T_CETCH), u8(1), u8(0x41), u8(9), zeroes(33), zeroes(8),
    u8(0, 0), zeroes(32), u8(0, 0),
  );
  const result = decodeCEtchPayload(payload);
  return result === null;
});

// ── Change 6: imgLen shift amount 8 vs 9 ──
test('decodeCEtchPayload: imgLen with hi byte set (>=256) is read correctly', () => {
  // img_len = 256 = 0x0100 LE => bytes [0x00, 0x01]
  const payload = makeCetchWithImage(256);
  const result = decodeCEtchPayload(payload);
  return result !== null;
});

// ── Change 7: imgLen > 256 vs >= 257 ──
test('decodeCEtchPayload: imgLen=256 is accepted', () => {
  const payload = makeCetchWithImage(256);
  const result = decodeCEtchPayload(payload);
  return result !== null;
});

// ── Change 8: imgLen > 256 vs > 257 ──
test('decodeCEtchPayload: imgLen=257 is rejected', () => {
  const payload = makeCetchWithImage(257);
  const result = decodeCEtchPayload(payload);
  return result === null;
});

// ── Change 9: exact length check !== vs == ──
test('decodeCEtchPayload: exact payload length is accepted', () => {
  const result = decodeCEtchPayload(minCetch());
  return result !== null;
});

// ── Change 10: fatal: true vs fatal: false ──
// With fatal:true (real code), invalid UTF-8 throws and the function returns null.
// With fatal:false (mutant), invalid UTF-8 decodes to a string with replacement
// chars and the function returns a non-null result.
test('decodeCEtchPayload: invalid UTF-8 ticker is rejected', () => {
  const payload = concat(
    u8(T_CETCH), u8(1), u8(0xff), zeroes(33), zeroes(8),
    u8(0, 0), zeroes(32), u8(0, 0),
  );
  const result = decodeCEtchPayload(payload);
  return result === null;
});

// Verify ticker field is a clean ASCII string for valid payloads.
test('decodeCEtchPayload: valid ticker is clean ASCII', () => {
  const result = decodeCEtchPayload(minCetch());
  return result !== null && /^[\x00-\x7f]+$/.test(result.ticker);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
