// Note memos + recovery for the confidential pool. A note's full opening
// (value, blinding, secret, asset, owner) is sealed to the owner via ECDH
// (ephemeral · ownerPub), so only the owner can open it — and recovery is
// therefore "from the seed alone": derive the scan key from the seed, scan the
// on-chain leaf+memo events, decrypt, and the *leaf hash itself* authenticates
// the result. A wrong key, or a tampered memo, decrypts to an opening whose
// recomputed leaf keccak(asset ‖ Cx ‖ Cy ‖ owner) won't match the on-chain leaf,
// so it's rejected. Closes the recover-after-wipe gap for the EVM pool.
//
// Deps injected for Node + browser: { secp, sha256, keccak256 }. Uses the same
// NUMS H as the notes (bulletproofs-plus / confidential-pool) and the same leaf
// layout as the contract + guest, so a recovered opening recommits and rehashes
// to exactly the on-chain leaf.

import { bppH, G } from './bulletproofs-plus.js';
import { makeMemoProbe, bytesToHex, hexToBytes } from './confidential-memo-probe.js';

export function makeConfidentialMemo({ secp, sha256, keccak256 }) {
  const H = bppH();
  const beBytes = (n, len) => hexToBytes(BigInt(n).toString(16).padStart(len * 2, '0'));
  const beHex = (n) => '0x' + n.toString(16).padStart(64, '0');
  const concat = (a) => { const t = a.reduce((s, x) => s + x.length, 0); const o = new Uint8Array(t); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
  const b32 = (h) => { const b = hexToBytes(h); if (b.length > 32) throw new Error('over 32 bytes'); const o = new Uint8Array(32); o.set(b, 32 - b.length); return o; };
  const u8 = (x) => Uint8Array.of(x);
  const pt = (hex) => secp.ProjectivePoint.fromHex(String(hex).replace(/^0x/, ''));
  const compress = (P) => P.toRawBytes(true);

  const keystream = (ss, len) => {
    const out = new Uint8Array(len);
    let off = 0, c = 0;
    while (off < len) { const blk = sha256(concat([ss, u8(c & 0xff)])); out.set(blk.subarray(0, Math.min(32, len - off)), off); off += 32; c++; }
    return out;
  };
  const xor = (data, ss) => { const k = keystream(ss, data.length); const o = new Uint8Array(data.length); for (let i = 0; i < data.length; i++) o[i] = data[i] ^ k[i]; return o; };
  const commitXY = (value, blinding) => { const a = H.multiply(BigInt(value)).add(G.multiply(BigInt(blinding))).toAffine(); return { cx: beHex(a.x), cy: beHex(a.y) }; };
  // leaf = keccak(asset ‖ Cx ‖ Cy ‖ owner) — mirror of confidential-pool.leaf() and the contract.
  const leafHash = (asset, cx, cy, owner) => '0x' + bytesToHex(keccak256(concat([b32(asset), b32(cx), b32(cy), b32(owner)])));
  // The decrypt-and-owner-check half of opening a memo is shared with the worker that tries a pool's memos off the page's thread.
  const { unseal, decodeMemo, RECEIVE_TAG } = makeMemoProbe({ secp, sha256, keccak256 });

  // A receive memo: a payment to an owner the receiver gave out (its receive code) carries, where a note's nk goes, a tag and the receive
  // index the receiver derives that nk from. The sender never knows the nk, so only the receiver can spend the note. openMemo returns such
  // an opening with `receiveIndex` and no secret: the leaf still authenticates value, blinding, asset and owner, and the wallet, which holds
  // the spend key, derives the nk for that index and keeps the note only if it hashes to the owner.
  const receiveSecret = (index) => '0x' + bytesToHex(RECEIVE_TAG) + BigInt(index).toString(16).padStart(16, '0');

  // Seal a note's opening to ownerPub. note = {value, blinding, secret, asset,
  // owner}; ephRand() → a fresh scalar.
  function sealMemo(ownerPubHex, note, ephRand) {
    const e = BigInt(ephRand());
    const shared = pt(ownerPubHex).multiply(e);
    const ss = sha256(compress(shared));
    const plain = concat([beBytes(note.value, 8), beBytes(note.blinding, 32), beBytes(note.secret, 32), b32(note.asset), b32(note.owner)]);
    return { ephemeralPub: '0x' + bytesToHex(compress(G.multiply(e))), ciphertext: '0x' + bytesToHex(xor(plain, ss)) };
  }

  // Wire form for the on-chain `bytes` memo: ephemeralPub(33) ‖ ciphertext(136).
  function encodeMemo(memo) { return '0x' + String(memo.ephemeralPub).replace(/^0x/, '') + String(memo.ciphertext).replace(/^0x/, ''); }

  // A settle's memo list is its note leaves' memos and then its lock leaves' (the pool pairs them by place and emits the whole list with LeavesInserted). A batch whose ops went in
  // an order the pool pairs wrong (an op that makes locks ahead of one that makes notes, before the relay ordered them) left a lock's memo on a note leaf and the notes' memos one place
  // on, some of them on the lock places. What a memo is can be told by its size alone: a stealth lock's is 145 bytes (the recipient's) or 322 (with the sender's tail), a swap's cut lock
  // has none, and a note's is neither. So a settle is shifted when a note place holds a stealth-sized or empty memo, or a lock place holds a note-sized one.
  const STEALTH_MEMO_BYTES = new Set([33 + 112, 33 + 112 + 177]);
  const memoBytes = (m) => String(m == null ? '' : m).replace(/^0x/, '').length / 2;
  const isEmptyMemo = (m) => memoBytes(m) === 0;
  const isStealthMemo = (m) => STEALTH_MEMO_BYTES.has(memoBytes(m));
  function shiftedMemos(leavesCount, memos) {
    if (!Array.isArray(memos) || memos.length <= leavesCount) return false;   // no lock places: nothing to have moved across
    for (let i = 0; i < memos.length; i++) {
      if (i < leavesCount ? isEmptyMemo(memos[i]) || isStealthMemo(memos[i]) : !isEmptyMemo(memos[i]) && !isStealthMemo(memos[i])) return true;
    }
    return false;
  }
  // For each leaf of a shifted settle, the other memos of that settle: tried against the leaf after its own place's memo, since the opener checks the leaf and a memo that is not
  // for it opens nothing. Capped, so a very large batch cannot make one leaf cost a hundred openings.
  const ALTS_CAP = 48;
  const altsOf = (memos, own) => memos.filter((m, k) => k !== own && !isEmptyMemo(m)).slice(0, ALTS_CAP);

  // Try to open a memo against an on-chain leaf hash with my private key. Returns
  // the recovered opening iff the decrypted fields rehash to `leaf`; else null
  // (not mine / garbage / tampered). The leaf hash is the authenticator for
  // (value, blinding, asset, owner) but not for `secret`, so an owned note (non-zero
  // owner) is also rejected unless its secret is the nk that owner commits to: a memo
  // whose nk was garbled would otherwise look recovered and never spend.
  // Total: any memo, however malformed, yields null rather than an exception, so one unparseable memo can
  // never abort a scan over the rest of the chain's memos.
  function openMemo(myPriv, leaf, memo) {
    try {
      const u = unseal(myPriv, memo);
      if (!u) return null;
      const { value, blinding, secret, asset, owner, receiveIndex } = u;
      // The decrypted value/blinding are sender-chosen for a memo sealed to my public key: a zero or
      // out-of-range scalar has no commitment, so it is not an opening of any leaf.
      const { cx, cy } = commitXY(value, blinding);
      if (leafHash(asset, cx, cy, owner).toLowerCase() !== String(leaf).toLowerCase()) return null;
      if (receiveIndex != null) return { value, blinding, secret: null, receiveIndex, asset, owner, cx, cy };
      return { value, blinding, secret, asset, owner, cx, cy };
    } catch { return null; }
  }

  // Scan on-chain leaf+memo events; return the notes recoverable to myPriv that
  // are still active (not in spentNullifiers). Each event is {leaf, leafIndex,
  // memo} as emitted by LeavesInserted. nullifierOf maps a note's (Cx,Cy) → ν
  // (note-bound, spec B3).
  // `nullifierOf(note, leaf)` maps a RECOVERED note + its on-chain leaf to the ν the chain records for it.
  // It must mirror the guest's native_nu: a zero-owner note is a bearer note (leaf-bound ν), otherwise ν
  // binds the note's secret nk. Getting this wrong does not lose funds but does silently break the balance:
  // a ν that matches nothing on-chain means spent notes are never filtered and keep being offered to spend.
  function scan(myPriv, events, spentNullifiers, nullifierOf) {
    const spent = new Set((spentNullifiers || []).map((n) => n.toLowerCase()));
    const mine = [];
    for (const ev of events) {
      try {
        const note = openOwnOrAlt(myPriv, ev);
        if (!note) continue;
        const nullifier = nullifierOf(note, ev.leaf);
        if (spent.has(nullifier.toLowerCase())) continue;
        mine.push({ ...note, leaf: ev.leaf, leafIndex: ev.leafIndex, nullifier });
      } catch { /* an event that cannot be processed is skipped; the rest of the scan continues */ }
    }
    return mine;
  }
  // The memo at the leaf's own place first; only when it opens nothing, and the leaf is one of a shifted settle (`alts`), the settle's other memos.
  function openOwnOrAlt(myPriv, ev) {
    const note = openMemo(myPriv, ev && ev.leaf, ev && ev.memo);
    if (note || !ev || !Array.isArray(ev.alts)) return note;
    for (const a of ev.alts) { const n = openMemo(myPriv, ev.leaf, a); if (n) return n; }
    return null;
  }

  // `scan` in slices: a pool's memos are thousands of point multiplications, so the thread is handed back every `sliceMs`. Whether a
  // memo is a key's own is fixed by the key and the memo, so one found not to be is not tried again by a later scan of the same key;
  // a memo that opened is opened again. What is kept is each leaf with the memo it was tried with and a yes or no, no key and no opening: the same text is the same memo.
  const _tried = new Map();                                    // key id -> Map(leaf -> [{ text, alts, mine }], one for each memo it was seen with)
  const recordOf = (tried, leaf, text, alts) => {
    let held = tried.get(leaf);
    if (!held) tried.set(leaf, (held = []));
    let r = held.find((x) => x.text === text && x.alts === alts);
    if (!r) held.push((r = { text, alts, mine: null }));
    return r;
  };
  const TRIED_CAP = 200000;
  const utf8 = new TextEncoder();
  // A message to oneself yields like a timer but is not slowed to a second a turn in a background tab.
  const handBack = () => new Promise((resolve) => {
    if (typeof MessageChannel === 'undefined') return setTimeout(resolve, 0);
    const c = new MessageChannel();
    c.port1.onmessage = () => { c.port1.close(); resolve(); };
    c.port2.postMessage(0);
  });
  // `covered` ({ upTo, mine }): an earlier scan of these same leaves and memos below `upTo` found the key's own at leaf indices `mine`
  // (the caller has checked the list is unchanged), so the rest below `upTo` are not tried.
  // `filter` (key, memos) -> Promise<Int8Array | null>: a way to rule out many memos at once, off this thread (workers running the probe,
  // confidential-memo-workers.js). One entry per memo asked about: 0 it is not the key's, 1 it may be, -1 not known. A memo it does not
  // rule out is opened here in full, exactly as without it, so a filter that is slow, fails, or says nothing changes what is found
  // only in how long it takes.
  // `onProgress({ upTo, mine })` after each batch of `batch` memos: every event below leaf index `upTo` has been opened or ruled out, and `mine` are the notes found
  // so far (all below it). A caller keeps it as a checkpoint, so a scan that is cut short (a tab closed, a page left) starts again from there, not from nothing.
  const keyIdOf = (myPriv) => bytesToHex(sha256(utf8.encode('tacit-memo-tried-v1:' + String(myPriv).toLowerCase())));
  const altsIn = (ev) => (ev && Array.isArray(ev.alts) && ev.alts.length ? ev.alts : null);
  // How many of `events` a scan of this key has still to try, which no scan before it ruled out; it stops counting past `most`.
  function untried(myPriv, events, most = Infinity) {
    const tried = _tried.get(keyIdOf(myPriv));
    let n = 0;
    for (const ev of events) {
      const text = typeof ev?.memo === 'string' ? ev.memo : '', alts = altsIn(ev), is = alts ? alts.join(',') : null;
      if (!(text.length > 2) && !alts) continue;
      if (tried?.get(String(ev.leaf).toLowerCase())?.some((r) => r.text === text && r.alts === is && r.mine === false)) continue;
      if (++n > most) break;
    }
    return n;
  }
  async function scanSliced(myPriv, events, spentNullifiers, nullifierOf, { sliceMs = 12, covered = null, filter = null, onProgress = null, batch = 4500 } = {}) {
    const known = covered ? new Set(covered.mine) : null;
    const spent = new Set((spentNullifiers || []).map((n) => n.toLowerCase()));
    const kid = keyIdOf(myPriv);
    let tried = _tried.get(kid);
    if (!tried || tried.size > TRIED_CAP) _tried.set(kid, tried = new Map());
    const mine = [];
    let t0 = Date.now();
    const plan = [];
    for (const ev of events) {
      if (Date.now() - t0 > sliceMs) { await handBack(); t0 = Date.now(); }
      try {
        // a leaf of a shifted settle (it has `alts`) is never skipped for being below a checkpoint: a scan before the alternatives were tried ruled it out on its own place's memo alone
        const alts = altsIn(ev);
        if (known && ev && !alts && Number(ev.leafIndex) < covered.upTo && !known.has(Number(ev.leafIndex))) continue;
        const m = ev && ev.memo, text = typeof m === 'string' ? m : null;
        // what was tried is the leaf with its own memo and, when it has them, the alternatives, so a leaf tried before it had any is tried again
        const rec = (text && text.length > 2) || alts ? recordOf(tried, String(ev.leaf).toLowerCase(), text || '', alts ? alts.join(',') : null) : null;
        if (rec && rec.mine === false) continue;
        plan.push({ ev, text, rec, alts, said: -1 });
      } catch { /* an event that cannot be processed is skipped; the rest of the scan continues */ }
    }
    // a frontier is only a frontier when the events come in leaf order, as the indexer gives them
    const inOrder = plan.every((x, i) => i === 0 || Number(x.ev.leafIndex) >= Number(plan[i - 1].ev.leafIndex));
    for (let from = 0; from < plan.length; from += batch) {
      const part = plan.slice(from, from + batch);
      if (filter) {
        const asked = part.filter((p) => p.rec && !p.alts);   // the filter speaks of a leaf's own memo only; a shifted settle's leaves are opened in full
        if (asked.length) {
          let said = null;
          try { said = await filter(myPriv, asked.map((p) => p.text)); } catch { said = null; }
          if (said && said.length === asked.length) asked.forEach((p, i) => { p.said = said[i]; });
        }
      }
      for (const { ev, rec, said } of part) {
        if (Date.now() - t0 > sliceMs) { await handBack(); t0 = Date.now(); }
        try {
          if (rec && rec.mine === false) continue;
          if (rec && said === 0) { rec.mine = false; continue; }
          const note = openOwnOrAlt(myPriv, ev);
          if (rec) rec.mine = !!note;
          if (!note) continue;
          const nullifier = nullifierOf(note, ev.leaf);
          if (spent.has(nullifier.toLowerCase())) continue;
          mine.push({ ...note, leaf: ev.leaf, leafIndex: ev.leafIndex, nullifier });
        } catch { /* an event that cannot be processed is skipped; the rest of the scan continues */ }
      }
      if (onProgress && inOrder && from + batch < plan.length) {
        const last = part[part.length - 1];
        const at = Number(last.ev && last.ev.leafIndex);
        if (Number.isInteger(at)) { try { onProgress({ upTo: at + 1, mine }); } catch { /* a checkpoint that could not be kept does not stop the scan */ } }
      }
    }
    return mine;
  }

  return { sealMemo, openMemo, scan, scanSliced, untried, commitXY, leafHash, encodeMemo, decodeMemo, receiveSecret, shiftedMemos, altsOf };
}
