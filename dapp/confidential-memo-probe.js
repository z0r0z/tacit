// The first half of opening a note memo: decrypt it with my key and check the owner it names is one this key can spend.
// That half is one point multiplication (a few milliseconds), the rest of opening a memo (the commitment, the leaf hash) is
// only done for a memo that passes it, which is almost none of a pool's. confidential-memo.js's openMemo uses this, and so
// does the worker that tries a pool's memos off the page's thread (confidential-memo-worker.js): one definition, so the
// worker can never rule out a memo openMemo would open.
//
// Deps injected for Node, the page and the worker: { secp, sha256, keccak256 }, and `kem` (ml_kem768, vendor/tacit-pq.min.js) where hybrid
// memos are opened.
//
// Two wire forms, told apart by size alone:
//   classical  169 bytes   = ephemeralPub (33) ‖ ciphertext (136)                     ss = SHA-256(compress(e·P))
//   hybrid     1,257 bytes = ML-KEM-768 ciphertext (1,088) ‖ ephemeralPub (33) ‖ ciphertext (136)
//              ss = SHA-256("tacit-cxfer-memo-s-v2" ‖ compress(e·P) ‖ ML-KEM shared secret ‖ kem ciphertext ‖ ephemeralPub)
// A hybrid memo's opening (and so the note's secret) depends on both key exchanges: a recorder who later breaks secp256k1 cannot read it
// without also breaking ML-KEM-768. The proof and the pool commit only keccak(memo), so either form lands; the size is distinct from a
// stealth lock's (145, 322) so the size checks that pair memos with leaves still hold.
//   self       169 bytes = ephemeralPub (33) ‖ ciphertext (136), shaped as a classical memo   ss = SHA-256("tacit-cxfer-memo-self-v1" ‖ selfKey ‖ E)
//              A note to oneself where the wallet writes with its post-quantum root: no key exchange at all, only a secret from the root (selfKey),
//              so no ML-KEM ciphertext is needed and the memo cannot be told from a classical one.
// A key is the secp256k1 private key, or { priv, kemSk } (kemSk the 2,400-byte ML-KEM-768 secret key) or { priv, decaps } (decaps(ct) → the
// shared secret, as pq-keys.js gives it) to open hybrid memos too; `self` (32 bytes) opens self memos.
// A key sent to a worker is { priv, self } (functions do not cross to a worker).

const MEMO_LEN = 136; // value(8) ‖ blinding(32) ‖ secret(32) ‖ asset(32) ‖ owner(32)
export const KEM_CT_LEN = 1088;
export const CLASSIC_MEMO_BYTES = 33 + MEMO_LEN;
export const HYBRID_MEMO_BYTES = KEM_CT_LEN + 33 + MEMO_LEN;
const HYBRID_DOMAIN = new TextEncoder().encode('tacit-cxfer-memo-s-v2');
const SELF_DOMAIN = new TextEncoder().encode('tacit-cxfer-memo-self-v1');

export function makeMemoProbe({ secp, sha256, keccak256, kem: kem0 = null }) {
  let kem = kem0;
  const bytesToHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  const hexToBytes = (h) => Uint8Array.from((String(h).replace(/^0x/, '').match(/../g) || []).map((x) => parseInt(x, 16)));
  const beHex = (n) => '0x' + n.toString(16).padStart(64, '0');
  const bToBig = (b) => (b.length ? BigInt('0x' + bytesToHex(b)) : 0n);
  const concat = (a) => { const t = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(t); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
  const b32 = (h) => { const b = hexToBytes(h); if (b.length > 32) throw new Error('over 32 bytes'); const o = new Uint8Array(32); o.set(b, 32 - b.length); return o; };
  const pt = (hex) => secp.ProjectivePoint.fromHex(String(hex).replace(/^0x/, ''));
  const compress = (P) => P.toRawBytes(true);

  const keystream = (ss, len) => {
    const out = new Uint8Array(len);
    let off = 0, c = 0;
    while (off < len) { const blk = sha256(concat([ss, Uint8Array.of(c & 0xff)])); out.set(blk.subarray(0, Math.min(32, len - off)), off); off += 32; c++; }
    return out;
  };
  const xor = (data, ss) => { const k = keystream(ss, data.length); const o = new Uint8Array(data.length); for (let i = 0; i < data.length; i++) o[i] = data[i] ^ k[i]; return o; };

  // owner = keccak(nk ‖ "tacit-native-owner-v1") — mirror of confidential-pool.nkToOwner() and the guest.
  const NATIVE_OWNER_DOM = new TextEncoder().encode('tacit-native-owner-v1');
  const nkToOwner = (nk) => '0x' + bytesToHex(keccak256(concat([b32(nk), NATIVE_OWNER_DOM])));

  // A receive memo carries, where a note's nk goes, a tag and the receive index the receiver derives that nk from.
  const RECEIVE_TAG = sha256(new TextEncoder().encode('tacit-receive-memo-v1')).subarray(0, 24);
  const receiveIndexOf = (s) => (s.subarray(0, 24).every((x, i) => x === RECEIVE_TAG[i]) ? Number(bToBig(s.subarray(24, 32))) : null);

  // Wire form for the on-chain `bytes` memo: [kemCt(1,088) ‖] ephemeralPub(33) ‖ ciphertext(136).
  function decodeMemo(hex) {
    const b = hexToBytes(hex);
    if (b.length === CLASSIC_MEMO_BYTES) return { ephemeralPub: '0x' + bytesToHex(b.subarray(0, 33)), ciphertext: '0x' + bytesToHex(b.subarray(33)) };
    if (b.length === HYBRID_MEMO_BYTES) {
      const k = KEM_CT_LEN;
      return { kemCt: '0x' + bytesToHex(b.subarray(0, k)), ephemeralPub: '0x' + bytesToHex(b.subarray(k, k + 33)), ciphertext: '0x' + bytesToHex(b.subarray(k + 33)) };
    }
    return null;
  }

  // The memo key from the ECDH point and, for a hybrid memo, the ML-KEM shared secret (sender and receiver both call this).
  function memoSecret(sharedPt, kemSs = null, kemCt = null, ephemeralPub = null) {
    if (!kemSs) return sha256(compress(sharedPt));
    return sha256(concat([HYBRID_DOMAIN, compress(sharedPt), kemSs, kemCt, ephemeralPub]));
  }
  const keyOf = (k) => (k && typeof k === 'object' && !(k instanceof Uint8Array) && 'priv' in k ? k : { priv: k, kemSk: null, decaps: null, self: null });
  const selfSecret = (selfKey, E) => sha256(concat([SELF_DOMAIN, selfKey, E]));

  // The memo as my key reads it, or null if it is not one I could own: not a memo, or one whose owner is not bound to the
  // secret it carries (noise from a memo that is not mine fails that in one hash). The leaf is not looked at here.
  // May throw on a malformed memo; callers that must be total (openMemo, the worker) catch.
  // Every reading of the memo this key could own: the classical (or hybrid) one, and with `self` the self one. A bearer note (owner 0) has no
  // owner check, so both can come back; openMemo keeps the one that rehashes to the leaf.
  function unsealAll(myPriv, memo) {
    if (typeof memo === 'string') { memo = decodeMemo(memo); if (!memo) return []; }
    if (!memo || typeof memo !== 'object') return [];
    const { priv, kemSk, decaps, self } = keyOf(myPriv);
    const out = [];
    const shared = pt(memo.ephemeralPub).multiply(BigInt(priv));
    if (memo.kemCt) {
      const ct = hexToBytes(memo.kemCt);
      const kss = decaps ? decaps(ct) : kem && kemSk ? kem.decapsulate(ct, kemSk) : null;
      if (!kss) return out;      // a hybrid memo opens only with the ML-KEM key
      const r = read(memo.ciphertext, memoSecret(shared, kss, ct, hexToBytes(memo.ephemeralPub)));
      if (r) out.push(r);
      return out;
    }
    const c = read(memo.ciphertext, memoSecret(shared));
    if (c) out.push(c);
    if (self) { const s = read(memo.ciphertext, selfSecret(self, hexToBytes(memo.ephemeralPub))); if (s) out.push({ ...s, self: true }); }
    return out;
  }
  function unseal(myPriv, memo) { return unsealAll(myPriv, memo)[0] || null; }
  function read(ciphertext, ss) {
    const plain = xor(hexToBytes(ciphertext), ss);
    if (plain.length !== MEMO_LEN) return null;
    const value = bToBig(plain.subarray(0, 8));
    const blinding = beHex(bToBig(plain.subarray(8, 40)));
    const secret = '0x' + bytesToHex(plain.subarray(40, 72));
    const asset = '0x' + bytesToHex(plain.subarray(72, 104));
    const owner = '0x' + bytesToHex(plain.subarray(104, 136));
    const receiveIndex = BigInt(owner) !== 0n ? receiveIndexOf(plain.subarray(40, 72)) : null;
    if (BigInt(owner) !== 0n && receiveIndex == null && nkToOwner(secret) !== owner.toLowerCase()) return null;
    return { value, blinding, secret, asset, owner, receiveIndex };
  }

  // Could this memo be mine? Never false for a memo openMemo would open; true is only "worth opening in full".
  function maybeMine(myPriv, memo) {
    try { return !!unseal(myPriv, memo); } catch { return false; }
  }

  // The ML-KEM module, where it loads after the probe was made (the page imports it only for a wallet with a post-quantum root).
  const setKem = (k) => { kem = k || null; };
  return { unseal, unsealAll, maybeMine, decodeMemo, memoSecret, selfSecret, keyOf, setKem, RECEIVE_TAG, receiveIndexOf };
}
