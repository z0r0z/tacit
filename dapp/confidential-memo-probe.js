// The first half of opening a note memo: decrypt it with my key and check the owner it names is one this key can spend.
// That half is one point multiplication (a few milliseconds), the rest of opening a memo (the commitment, the leaf hash) is
// only done for a memo that passes it, which is almost none of a pool's. confidential-memo.js's openMemo uses this, and so
// does the worker that tries a pool's memos off the page's thread (confidential-memo-worker.js): one definition, so the
// worker can never rule out a memo openMemo would open.
//
// Deps injected for Node, the page and the worker: { secp, sha256, keccak256 }.

const MEMO_LEN = 136; // value(8) ‖ blinding(32) ‖ secret(32) ‖ asset(32) ‖ owner(32)

// Hex by table: every memo of the pool goes through here.
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const DIGIT = new Int8Array(256).fill(-1);
for (let i = 0; i < 16; i++) DIGIT['0123456789abcdef'.charCodeAt(i)] = DIGIT['0123456789ABCDEF'.charCodeAt(i)] = i;
export const bytesToHex = (b) => { let s = ''; for (let i = 0; i < b.length; i++) s += HEX[b[i]]; return s; };
export function hexToBytes(h) {
  const s = String(h).replace(/^0x/, ''), o = new Uint8Array(s.length >> 1);
  for (let i = 0; i < o.length; i++) {
    const a = DIGIT[s.charCodeAt(2 * i)], b = DIGIT[s.charCodeAt(2 * i + 1)];
    if (!(a >= 0 && b >= 0)) return Uint8Array.from((s.match(/../g) || []).map((x) => parseInt(x, 16)));      // not hex throughout: what can be read of it, as ever
    o[i] = a << 4 | b;
  }
  return o;
}

export function makeMemoProbe({ secp, sha256, keccak256 }) {
  const beHex = (n) => '0x' + n.toString(16).padStart(64, '0');
  const bToBig = (b) => (b.length ? BigInt('0x' + bytesToHex(b)) : 0n);
  const concat = (a) => { const t = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(t); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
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
  const owns = (nk, owner) => { const o = keccak256(concat([nk, NATIVE_OWNER_DOM])); return owner.every((x, i) => x === o[i]); };

  // A receive memo carries, where a note's nk goes, a tag and the receive index the receiver derives that nk from.
  const RECEIVE_TAG = sha256(new TextEncoder().encode('tacit-receive-memo-v1')).subarray(0, 24);
  const receiveIndexOf = (s) => (s.subarray(0, 24).every((x, i) => x === RECEIVE_TAG[i]) ? Number(bToBig(s.subarray(24, 32))) : null);

  // Wire form for the on-chain `bytes` memo: ephemeralPub(33) ‖ ciphertext(136).
  const split = (hex) => { const b = hexToBytes(hex), key = b.subarray(0, 33); return b.length === 33 + MEMO_LEN ? { pub: '0x' + bytesToHex(key), key, sealed: b.subarray(33) } : null; };
  function decodeMemo(hex) {
    const m = split(hex);
    return m && { ephemeralPub: m.pub, ciphertext: '0x' + bytesToHex(m.sealed) };
  }
  // the two parts of a memo in either form it is given in: the wire's hex, or an object of them
  const partsOf = (memo) => (typeof memo === 'string' ? split(memo) : memo && typeof memo === 'object' ? { pub: memo.ephemeralPub, key: hexToBytes(memo.ephemeralPub), sealed: hexToBytes(memo.ciphertext) } : null);

  // The memo as my key reads it, or null if it is not one I could own: not a memo, or one whose owner is not bound to the
  // secret it carries (noise from a memo that is not mine fails that in one hash). The leaf is not looked at here.
  // May throw on a malformed memo; callers that must be total (openMemo, the worker) catch. `point`: the memo's shared point with this key (33 bytes), where
  // it has been worked out already.
  const unseal = (myPriv, memo, point = null) => unsealParts(myPriv, partsOf(memo), point);
  function unsealParts(myPriv, parts, point) {
    if (!parts) return null;
    const ss = sha256(point || compress(pt(parts.pub).multiply(BigInt(myPriv))));
    const plain = xor(parts.sealed, ss);
    if (plain.length !== MEMO_LEN) return null;
    const nk = plain.subarray(40, 72), ownerBytes = plain.subarray(104, 136), owned = ownerBytes.some((x) => x !== 0);
    const receiveIndex = owned ? receiveIndexOf(nk) : null;
    if (owned && receiveIndex == null && !owns(nk, ownerBytes)) return null;
    const value = bToBig(plain.subarray(0, 8));
    const blinding = beHex(bToBig(plain.subarray(8, 40)));
    const secret = '0x' + bytesToHex(nk);
    const asset = '0x' + bytesToHex(plain.subarray(72, 104));
    const owner = '0x' + bytesToHex(ownerBytes);
    return { value, blinding, secret, asset, owner, receiveIndex };
  }

  // Could this memo be mine? Never false for a memo openMemo would open; true is only "worth opening in full".
  function maybeMine(myPriv, memo) {
    try { return !!unseal(myPriv, memo); } catch { return false; }
  }

  // maybeMine over many memos, with the shared points worked out together (`fast`, scan-fast.js); a memo it gives no point for is read as maybeMine reads it.
  function maybeMany(myPriv, memos, fast = null) {
    const parts = memos.map((m) => { try { return partsOf(m); } catch { return null; } });
    let points = null;
    if (fast) try { points = fast.shared(BigInt(myPriv), parts.map((p) => p && p.key)); } catch { points = null; }
    return parts.map((p, i) => { try { return !!unsealParts(myPriv, p, points && points[i]); } catch { return false; } });
  }
  const sharedInScript = (scan, point) => compress(pt(bytesToHex(point)).multiply(scan));

  return { unseal, maybeMine, maybeMany, sharedInScript, decodeMemo, RECEIVE_TAG, receiveIndexOf };
}
