// JS mirror of contracts/sp1/confidential/provenance-voa (docs/STUCK-TAC-VOA.md): the anchor check a burn-deposit
// or a provenance checkpoint presents. Verdicts must match the Rust; tests/burn-deposit-voa.test.mjs replays the
// pinned vector contracts/sp1/confidential/fixtures/voa_anchor_vector.json against both.
//
// An anchor is accepted iff (1) the VOA, an outpoint-keyed indexed Merkle tree whose leaves are
// keccak(key ‖ next ‖ value), holds `outpoint → voaValue(asset, commitmentHash)`, and (2) the outpoint is absent
// from the fast lane's consumed-outpoint set, a key-only indexed Merkle tree of keccak(value ‖ next) leaves.
// Crypto is injected, as in burn-deposit-provenance.js: `keccak256(bytes) → Uint8Array(32)`.

export const VOA_DOMAIN = 'tacit-voa-v1';
export const MAX_ANCHORS = 64;
export const MAX_CHUNK_HOPS = 256;
const DEPTH = 32;

export function makeBurnDepositVoa({ keccak256 } = {}) {
  if (typeof keccak256 !== 'function') throw new Error('burn-deposit-voa: keccak256 is required');
  const strip = (h) => (h.startsWith('0x') ? h.slice(2) : h);
  const hexToBytes = (h) => {
    h = strip(h);
    if (h.length !== 64 || !/^[0-9a-fA-F]*$/.test(h)) throw new Error('burn-deposit-voa: expected 32-byte hex');
    const a = new Uint8Array(32);
    for (let i = 0; i < 32; i++) a[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
    return a;
  };
  const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  const cat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const k = (...parts) => keccak256(cat(...parts));
  const domain = new TextEncoder().encode(VOA_DOMAIN);
  const ZERO = new Uint8Array(32);
  // Big-endian strict less-than over 32 bytes (cxfer-core be_lt).
  const lt = (a, b) => {
    for (let i = 0; i < 32; i++) { if (a[i] !== b[i]) return a[i] < b[i]; }
    return false;
  };
  const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  const voaValue = (assetHex, chHex) => toHex(k(domain, hexToBytes(assetHex), hexToBytes(chHex)));

  // cxfer-core merkle_root_from: depth 32 exactly, left/right by the index bit. The index must be a real slot
  // (an integer below 2^32), as the Rust verify_anchor requires: a higher index would alias a lower one and give
  // the same proof a second encoding.
  function rootFrom(leaf, index, pathHex) {
    if (!Array.isArray(pathHex) || pathHex.length !== DEPTH) return null;
    if (!Number.isSafeInteger(index) || index < 0 || index >= 2 ** DEPTH) return null;
    let h = leaf;
    let i = BigInt(index);
    for (const s of pathHex) {
      const sib = hexToBytes(s);
      h = (i & 1n) === 0n ? k(h, sib) : k(sib, h);
      i >>= 1n;
    }
    return h;
  }

  function utxoMembership(rootHex, keyHex, nextHex, valueHex, index, path) {
    const r = rootFrom(k(hexToBytes(keyHex), hexToBytes(nextHex), hexToBytes(valueHex)), index, path);
    return r !== null && eq(r, hexToBytes(rootHex));
  }

  function imtNonMembership(rootHex, nuHex, lowValueHex, lowNextHex, index, path) {
    const lv = hexToBytes(lowValueHex), ln = hexToBytes(lowNextHex), nu = hexToBytes(nuHex);
    const r = rootFrom(k(lv, ln), index, path);
    if (r === null || !eq(r, hexToBytes(rootHex))) return false;
    if (!lt(lv, nu)) return false;
    if (eq(ln, ZERO)) return true;
    return lt(nu, ln);
  }

  // verify_anchor: returns [outpoint, commitmentHash] or null.
  function verifyAnchor(assetHex, voaRootHex, consumedRootHex, a) {
    try {
      if (!utxoMembership(voaRootHex, a.outpoint, a.voaNext, voaValue(assetHex, a.commitmentHash), a.voaIndex, a.voaPath)) return null;
      if (!imtNonMembership(consumedRootHex, a.outpoint, a.coLowValue, a.coLowNext, a.coLowIndex, a.coLowPath)) return null;
      return [strip(a.outpoint).toLowerCase(), strip(a.commitmentHash).toLowerCase()];
    } catch {
      return null; // malformed witness: refuse, never throw (skip-not-panic, like the Rust Option)
    }
  }

  // verify_anchors: at most 64, pairwise distinct outpoints, every one proven.
  function verifyAnchors(assetHex, voaRootHex, consumedRootHex, anchors) {
    if (!Array.isArray(anchors) || anchors.length > MAX_ANCHORS) return null;
    const out = [];
    for (const a of anchors) {
      const leaf = verifyAnchor(assetHex, voaRootHex, consumedRootHex, a);
      if (!leaf || out.some(([o]) => o === leaf[0])) return null;
      out.push(leaf);
    }
    return out;
  }

  return { voaValue, verifyAnchor, verifyAnchors, utxoMembership, imtNonMembership };
}
