// The POOL leg of the key-share swap: steps 4, 5 and 7 of DESIGN-btc-pool-native-peg.md §1.2 — N funds the
// joint note, B accepts it, and whoever ends up holding both shares sweeps it.
//
// This is the JS side of the relation `btc-pool-prover` proves (contracts/sp1/confidential/btc-pool-core):
//
//   leaf = keccak(asset ‖ Cx ‖ Cy ‖ spend_key ‖ nk_pub ‖ "tacit-btc-pool-note-v1")
//   nf   = keccak("tacit-btc-pool-nf-v1" ‖ leaf ‖ nk_note(32 BE) ‖ leaf_index(8 BE))
//   msg  = keccak("tacit-btc-pool-spend-v1" ‖ body)        every input's spend_key BIP-340-signs it
//   C    = v·H + r·G                                       H = the NUMS generator of dapp/bulletproofs.js
//
// NO NEW OPCODE AND NO CHANGE TO THE RELATION. A joint note is an ordinary note whose `spend_key` happens to
// be x(X_N + X_B) (dapp/kss.js). Rule 4 of the pool design places no condition on how a spend key was made,
// so the guest, the body codec and the leaf are all untouched: funding the joint note is a plain
// `T_BTC_SPEND`, and so is the sweep. On chain the two are indistinguishable from any other pool spend.
//
// THE JOINT NOTE IS ONE-SHOT. Its nullifier key is chosen by N and handed to B (§1.2, step 1), so both
// parties can recognise its spend. Whoever wins the note sweeps it into a note of their own at once; the
// joint note is never held, never topped up and never reused for a second trade.
//
// WHY `verifySpend` IS HERE. A witness that the guest refuses is worth nothing, and the guest is a 270 KB
// ELF behind a prover. `verifySpend` is the relation itself, check for check and in the same order, so a
// caller can replay a spend locally before it pays for a proof. tests/kss-pool.test.mjs pins both the codec
// and this replay against tests/vectors/btc-pool-vectors.json, which btc-pool-core itself writes.
//
// Pure: no network, no storage, no wallet. Keys come in as scalars or bytes, leaves as bytes.

import { secp, sha256, keccak_256, concatBytes } from './vendor/tacit-deps.min.js';
import { G, H, SECP_N, modN, signSchnorr, verifySchnorr, bigintToBytes32, bytes32ToBigint } from './bulletproofs.js';
import { jointKey, jointSecret, sharePoint } from './kss.js';

const Pt = secp.ProjectivePoint;
const te = new TextEncoder();

export const T_BTC_SPEND = 0x6d;
export const PV_VERSION = 1;
export const TREE_DEPTH = 32;
export const MAX_IN = 2;
export const MAX_OUT = 3;
export const CT_NOTE_LEN = 56;
export const OUTPUT_LEN = 32 + 32 + 32 + 33 + 33 + CT_NOTE_LEN;   // 218
export const EXIT_LEN = 4 + 32 + 32 + 32;                          // 100
export const BIND_LEN = 32 + 4;                                    // 36
export const WANT_LEN = 4 + 8 + 32;                                // 44
export const NOTE_DOMAIN = te.encode('tacit-btc-pool-note-v1');
export const NF_DOMAIN = te.encode('tacit-btc-pool-nf-v1');
export const SPEND_DOMAIN = te.encode('tacit-btc-pool-spend-v1');
/** `bind` for a spend that names no outpoint the carrier must spend. */
export const NO_BIND = new Uint8Array(BIND_LEN);

const U64 = 1n << 64n;
const kec = (...parts) => keccak_256(concatBytes(...parts));
const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));
const eqBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s) => {
  const t = String(s).replace(/^0x/, '');
  if (t.length % 2 || /[^0-9a-fA-F]/.test(t)) throw new Error('kss-pool: not hex');
  return Uint8Array.from(t.match(/../g) ?? [], (p) => parseInt(p, 16));
};
export { hex as toHex, fromHex };

function len(b, n, name) {
  const x = asBytes(b);
  if (x.length !== n) throw new Error(`kss-pool: ${name} must be ${n} bytes`);
  return x;
}
function u64(x, name) {
  const v = typeof x === 'bigint' ? x : (Number.isSafeInteger(x) ? BigInt(x) : null);
  if (v === null || v < 0n || v >= U64) throw new Error(`kss-pool: ${name} must be a u64`);
  return v;
}
function u32(x, name) {
  if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) throw new Error(`kss-pool: ${name} must be a u32`);
  return x;
}
const leBytes = (v, n) => { const o = new Uint8Array(n); let x = BigInt(v); for (let i = 0; i < n; i++) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
const beBytes = (v, n) => { const o = new Uint8Array(n); let x = BigInt(v); for (let i = n - 1; i >= 0; i--) { o[i] = Number(x & 0xffn); x >>= 8n; } return o; };
const readLE = (b) => { let x = 0n; for (let i = b.length - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[i]); return x; };

// ── points and commitments ───────────────────────────────────────────────────────────────────────────

/** The affine (Cx, Cy) of C = v·H + r·G, the form the body carries. `r` is reduced mod n, as the guest does. */
export function commitXY(v, r) {
  const value = u64(v, 'value');
  const blind = modN(typeof r === 'bigint' ? r : bytes32ToBigint(len(r, 32, 'blinding')));
  const C = (value === 0n ? Pt.ZERO : H.multiply(value)).add(blind === 0n ? Pt.ZERO : G.multiply(blind));
  if (C.equals(Pt.ZERO)) throw new Error('kss-pool: that opening commits to the point at infinity');
  const raw = C.toRawBytes(false);
  return { C, cx: raw.slice(1, 33), cy: raw.slice(33, 65) };
}

/** The point behind a body's (Cx, Cy), refusing anything off the curve — the guest's `from_affine_xy`. */
export function pointXY(cx, cy) {
  const b = concatBytes(Uint8Array.of(0x04), len(cx, 32, 'cx'), len(cy, 32, 'cy'));
  try { const P = Pt.fromHex(hex(b)); P.assertValidity(); return P; } catch { throw new Error('kss-pool: commitment not a curve point'); }
}

/** True when (Cx, Cy) really is v·H + r·G — the guest's `opens`. */
export function opens({ cx, cy, value, blinding }) {
  try { return pointXY(cx, cy).equals(commitXY(value, blinding).C); } catch { return false; }
}

const checkXonly = (k, name) => {
  const b = len(k, 32, name);
  try { Pt.fromHex('02' + hex(b)); } catch { throw new Error('kss-pool: spend_key not an x-only key'); }
  return b;
};
const checkCompressed = (p, name) => {
  const b = len(p, 33, name);
  if (b[0] !== 0x02 && b[0] !== 0x03) throw new Error(`kss-pool: ${name} not a compressed point`);
  try { Pt.fromHex(hex(b)); } catch { throw new Error(`kss-pool: ${name} not a compressed point`); }
  return b;
};

// ── leaf, nullifier, message, public values ──────────────────────────────────────────────────────────

export const noteLeaf = ({ asset, cx, cy, spendKey, nkPub }) => kec(
  len(asset, 32, 'asset'), len(cx, 32, 'cx'), len(cy, 32, 'cy'),
  checkXonly(spendKey, 'spend_key'), checkCompressed(nkPub, 'nk_pub'), NOTE_DOMAIN,
);

export const nullifier = ({ leaf, nkNote, leafIndex }) => kec(
  NF_DOMAIN, len(leaf, 32, 'leaf'), len(nkNote, 32, 'nk_note'), beBytes(u64(leafIndex, 'leaf_index'), 8),
);

export const spendMsg = (body) => kec(SPEND_DOMAIN, asBytes(body));

/** abi.encode(uint16 1, bytes32 root, bytes32 keccak(body)) — what the guest commits, so a caller can match it. */
export function publicValues({ root, bodyHash }) {
  const out = new Uint8Array(96);
  out.set(beBytes(PV_VERSION, 2), 30);
  out.set(len(root, 32, 'root'), 32);
  out.set(len(bodyHash, 32, 'body_hash'), 64);
  return out;
}

// ── the note tree ────────────────────────────────────────────────────────────────────────────────────
// Depth-32 keccak tree, zeros[0] = 0 and zeros[i] = keccak(zeros[i-1] ‖ zeros[i-1]): the same tree as
// cxfer_core::keccak_merkle_root and ConfidentialPool._insertLeaf, so a path built here verifies in-guest.

export const ZEROS = (() => {
  const z = [new Uint8Array(32)];
  for (let i = 1; i <= TREE_DEPTH; i++) z.push(kec(z[i - 1], z[i - 1]));
  return z;
})();

/** Folds a leaf up its path, left-first on an even index — the guest's `merkle_root_from`. */
export function rootFromPath(leaf, index, path) {
  if (!Array.isArray(path) || path.length !== TREE_DEPTH) throw new Error('kss-pool: a path is 32 siblings');
  let h = len(leaf, 32, 'leaf');
  let i = u64(index, 'index');
  for (const sib of path) {
    h = (i & 1n) === 0n ? kec(h, len(sib, 32, 'sibling')) : kec(len(sib, 32, 'sibling'), h);
    i >>= 1n;
  }
  return h;
}

/**
 * The root and paths of a leaf set, for a party replaying its own indexer. Unfilled siblings at level d are
 * ZEROS[d], and an empty tree folds the zero leaf 32 times, as `cxfer_core::keccak_merkle_root` does.
 */
export function tree(leaves) {
  const levels = [leaves.map((l, i) => len(l, 32, `leaf ${i}`))];
  for (let d = 0; d < TREE_DEPTH; d++) {
    const cur = levels[d], next = [];
    for (let k = 0; k * 2 < cur.length; k++) next.push(kec(cur[2 * k], 2 * k + 1 < cur.length ? cur[2 * k + 1] : ZEROS[d]));
    levels.push(next);
  }
  const root = levels[0].length ? levels[TREE_DEPTH][0] : ZEROS[TREE_DEPTH];
  function path(index) {
    if (!Number.isInteger(index) || index < 0 || index >= levels[0].length) throw new Error('kss-pool: index out of range');
    const out = [];
    let i = index;
    for (let d = 0; d < TREE_DEPTH; d++) {
      const sib = i ^ 1;
      out.push(sib < levels[d].length ? levels[d][sib] : ZEROS[d]);
      i >>= 1;
    }
    return out;
  }
  return { root, path, size: levels[0].length };
}

// ── the T_BTC_SPEND body ─────────────────────────────────────────────────────────────────────────────

/** One pool output. Every field is checked exactly as the guest's reader checks it. */
export function output({ cx, cy, spendKey, nkPub, pkEph, ctNote }) {
  pointXY(cx, cy);
  return {
    cx: len(cx, 32, 'cx'), cy: len(cy, 32, 'cy'),
    spendKey: checkXonly(spendKey, 'spend_key'),
    nkPub: checkCompressed(nkPub, 'nk_pub'),
    pkEph: checkCompressed(pkEph, 'pk_eph'),
    ctNote: len(ctNote, CT_NOTE_LEN, 'ct_note'),
  };
}

/**
 * The body bytes, fixed-width throughout so `decodeBody(encodeBody(x))` is `x` and
 * `encodeBody(decodeBody(b))` is `b`. Integers are little-endian, as the guest reads them.
 */
export function encodeBody({ asset, hAnchor, bind = NO_BIND, nullifiers, outputs = [], exit = null, want = null }) {
  if (!Array.isArray(nullifiers) || nullifiers.length === 0 || nullifiers.length > MAX_IN) throw new Error('kss-pool: n_in out of range');
  if (!Array.isArray(outputs) || outputs.length > MAX_OUT) throw new Error('kss-pool: n_out out of range');
  if (outputs.length === 0 && !exit) throw new Error('kss-pool: spend has no outputs');
  const parts = [
    Uint8Array.of(T_BTC_SPEND), len(asset, 32, 'asset'), leBytes(u32(hAnchor, 'h_anchor'), 4), len(bind, BIND_LEN, 'bind'),
    Uint8Array.of(nullifiers.length), ...nullifiers.map((n, i) => len(n, 32, `nullifier ${i}`)),
    Uint8Array.of(outputs.length),
  ];
  for (const o of outputs) {
    const v = output(o);
    parts.push(v.cx, v.cy, v.spendKey, v.nkPub, v.pkEph, v.ctNote);
  }
  if (!exit) parts.push(Uint8Array.of(0));
  else {
    pointXY(exit.cx, exit.cy);
    parts.push(Uint8Array.of(1), leBytes(u32(exit.exitVout, 'exit_vout'), 4), len(exit.cx, 32, 'exit cx'), len(exit.cy, 32, 'exit cy'), len(exit.destSpkHash, 32, 'dest_spk_hash'));
  }
  if (!want) parts.push(Uint8Array.of(0));
  else parts.push(Uint8Array.of(1), leBytes(u32(want.vout, 'want vout'), 4), leBytes(u64(want.value, 'want value'), 8), len(want.spkHash, 32, 'spk_hash'));
  return concatBytes(...parts);
}

/** The guest's canonical parse, with its refusals. Anything it rejects, the guest rejects. */
export function decodeBody(bytes) {
  const b = asBytes(bytes);
  let p = 0;
  const take = (n) => { if (p + n > b.length) throw new Error('kss-pool: body truncated'); const s = b.subarray(p, p + n); p += n; return s; };
  if (take(1)[0] !== T_BTC_SPEND) throw new Error('kss-pool: body opcode');
  const asset = take(32).slice();
  const hAnchor = Number(readLE(take(4)));
  const bind = take(BIND_LEN).slice();
  const nIn = take(1)[0];
  if (nIn === 0 || nIn > MAX_IN) throw new Error('kss-pool: n_in out of range');
  const nullifiers = [];
  for (let i = 0; i < nIn; i++) nullifiers.push(take(32).slice());
  const nOut = take(1)[0];
  if (nOut > MAX_OUT) throw new Error('kss-pool: n_out out of range');
  const outputs = [];
  for (let i = 0; i < nOut; i++) {
    const cx = take(32).slice(), cy = take(32).slice();
    outputs.push(output({ cx, cy, spendKey: take(32).slice(), nkPub: take(33).slice(), pkEph: take(33).slice(), ctNote: take(CT_NOTE_LEN).slice() }));
  }
  const hasExit = take(1)[0];
  let exit = null;
  if (hasExit === 1) {
    const exitVout = Number(readLE(take(4)));
    const cx = take(32).slice(), cy = take(32).slice();
    pointXY(cx, cy);
    exit = { exitVout, cx, cy, destSpkHash: take(32).slice() };
  } else if (hasExit !== 0) throw new Error('kss-pool: bad has_exit');
  const hasWant = take(1)[0];
  let want = null;
  if (hasWant === 1) want = { vout: Number(readLE(take(4))), value: readLE(take(8)), spkHash: take(32).slice() };
  else if (hasWant !== 0) throw new Error('kss-pool: bad has_want');
  if (nOut === 0 && !exit) throw new Error('kss-pool: spend has no outputs');
  if (p !== b.length) throw new Error('kss-pool: trailing bytes in body');
  return { asset, hAnchor, bind, nullifiers, outputs, exit, want };
}

// ── the relation ─────────────────────────────────────────────────────────────────────────────────────

/** A BIP-340 signature over a body, from the note's spend secret. `sk` is a scalar or 32 bytes. */
export function signSpend(body, sk) {
  const d = typeof sk === 'bigint' ? sk : bytes32ToBigint(len(sk, 32, 'sk'));
  if (d === 0n || d >= SECP_N) throw new Error('kss-pool: a spend key is not a scalar');
  return signSchnorr(spendMsg(body), bigintToBytes32(d));
}

/**
 * `verify_btc_pool_spend`, check for check: what the guest proves. Throws the guest's own message on the
 * first failure, returns the statement it would commit on success.
 */
export function verifySpend({ body, root, inputs, outputs }) {
  const parsed = decodeBody(body);
  const raw = asBytes(body);
  if (inputs.length !== parsed.nullifiers.length) throw new Error('btc-pool: input count does not match body');
  for (let i = 0; i < parsed.nullifiers.length; i++) {
    for (let j = i + 1; j < parsed.nullifiers.length; j++) {
      if (eqBytes(parsed.nullifiers[i], parsed.nullifiers[j])) throw new Error('btc-pool: repeated nullifier');
    }
  }
  const msg = spendMsg(raw);
  let sumIn = 0n;
  for (let i = 0; i < inputs.length; i++) {
    const inp = inputs[i];
    if (!opens({ cx: inp.cx, cy: inp.cy, value: inp.value, blinding: inp.blinding })) throw new Error('btc-pool: input opening');
    if (!Array.isArray(inp.path) || inp.path.length !== TREE_DEPTH || u64(inp.leafIndex, 'leaf_index') >> BigInt(TREE_DEPTH) !== 0n) {
      throw new Error('btc-pool: input membership');
    }
    const leaf = noteLeaf({ asset: parsed.asset, cx: inp.cx, cy: inp.cy, spendKey: inp.spendKey, nkPub: inp.nkPub });
    if (!eqBytes(rootFromPath(leaf, inp.leafIndex, inp.path), len(root, 32, 'root'))) throw new Error('btc-pool: input membership');
    const nk = bytes32ToBigint(len(inp.nkNote, 32, 'nk_note'));
    if (nk >= SECP_N) throw new Error('btc-pool: nk_note not canonical');
    if (nk === 0n) throw new Error('btc-pool: nk_note is zero');
    if (!eqBytes(G.multiply(nk).toRawBytes(true), asBytes(inp.nkPub))) throw new Error('btc-pool: nk_pub does not match nk_note');
    if (!eqBytes(nullifier({ leaf, nkNote: inp.nkNote, leafIndex: inp.leafIndex }), parsed.nullifiers[i])) throw new Error('btc-pool: nullifier mismatch');
    if (!verifySchnorr(len(inp.sig, 64, 'sig'), msg, inp.spendKey)) throw new Error('btc-pool: spend signature');
    sumIn += u64(inp.value, 'input value');
  }
  const commitments = [...parsed.outputs.map((o) => ({ cx: o.cx, cy: o.cy })), ...(parsed.exit ? [{ cx: parsed.exit.cx, cy: parsed.exit.cy }] : [])];
  if (outputs.length !== commitments.length) throw new Error('btc-pool: output count does not match body');
  let sumOut = 0n;
  for (let i = 0; i < commitments.length; i++) {
    if (!opens({ ...commitments[i], value: outputs[i].value, blinding: outputs[i].blinding })) throw new Error('btc-pool: output opening');
    sumOut += u64(outputs[i].value, 'output value');
  }
  if (sumIn !== sumOut) throw new Error('btc-pool: conservation');
  const bodyHash = kec(raw);
  return { root: asBytes(root), bodyHash, publicValues: publicValues({ root, bodyHash }) };
}

// ── §1.2: the joint note ─────────────────────────────────────────────────────────────────────────────

/** `nk_pub` from the nullifier scalar N picks for the joint note and shares with B. */
export function nkPubOf(nkNote) {
  const nk = typeof nkNote === 'bigint' ? nkNote : bytes32ToBigint(len(nkNote, 32, 'nk_note'));
  if (nk === 0n || nk >= SECP_N) throw new Error('kss-pool: nk_note must be a canonical non-zero scalar');
  return { nkNote: bigintToBytes32(nk), nkPub: G.multiply(nk).toRawBytes(true) };
}

/**
 * Step 4, the output side: the joint note both parties agreed on. `spend_key` is x(X_N + X_B), so neither
 * party can sign for it alone, and nothing else about the note is unusual.
 */
export function jointNote({ XN, XB, nkPub, asset, v, blinding, pkEph, ctNote }) {
  const joint = jointKey(XN, XB);
  const { cx, cy } = commitXY(v, blinding);
  const out = output({ cx, cy, spendKey: joint.xonly, nkPub, pkEph, ctNote });
  return { output: out, spendKey: joint.xonly, joint, leaf: noteLeaf({ asset, cx, cy, spendKey: joint.xonly, nkPub }) };
}

/**
 * Step 5: everything B checks before it parts with the `redeem` pre-signature. B passes the root ITS OWN
 * replay produced at ITS OWN chosen depth — a root N supplies proves nothing. Returns the handle B needs
 * for the sweep, so a caller cannot accept a note and then sweep a different one.
 */
export function checkJointNote({
  XN, XB, nkNote, asset, v, blinding, root, leafIndex, path, output: out, spentNullifiers = null,
}) {
  const { nkNote: nk, nkPub } = nkPubOf(nkNote);
  const want = jointNote({ XN, XB, nkPub, asset, v, blinding, pkEph: out.pkEph, ctNote: out.ctNote });
  const got = output(out);
  if (!eqBytes(got.spendKey, want.output.spendKey)) throw new Error('kss-pool: the note does not carry the agreed spend key');
  if (!eqBytes(got.nkPub, want.output.nkPub)) throw new Error('kss-pool: the note does not carry the agreed nullifier key');
  if (!eqBytes(got.cx, want.output.cx) || !eqBytes(got.cy, want.output.cy)) throw new Error('kss-pool: the note does not open to the agreed amount');
  const leaf = want.leaf;
  if (!eqBytes(rootFromPath(leaf, leafIndex, path), len(root, 32, 'root'))) throw new Error('kss-pool: the leaf is not in the tree B replayed');
  const nf = nullifier({ leaf, nkNote: nk, leafIndex });
  if (spentNullifiers && [...spentNullifiers].some((s) => eqBytes(asBytes(s), nf))) throw new Error('kss-pool: that note is already spent');
  return {
    leaf, leafIndex, path, nf, nkNote: nk, nkPub, spendKey: got.spendKey, cx: got.cx, cy: got.cy,
    root: len(root, 32, 'root'), value: u64(v, 'v'), blinding: len(blinding, 32, 'blinding'),
  };
}

/**
 * Step 7: spend the joint note with both shares. `xOther` is the share the completed Bitcoin signature
 * published (dapp/kss-tx.js `adaptorFor`, musig2 `extract`); `xOwn` is the caller's own. The order of the
 * two shares is fixed by role — X_N first — not by who is sweeping, so both sides compute one key.
 */
export function sweepJointNote({
  note, xN, xB, XN, XB, asset, hAnchor, bind = NO_BIND, outputs, exit = null, want = null, openings,
}) {
  const secret = jointSecret({ xN, xB, XN, XB });
  if (!eqBytes(secret.xonly, asBytes(note.spendKey))) throw new Error('kss-pool: those shares do not open the note');
  const body = encodeBody({ asset, hAnchor, bind, nullifiers: [note.nf], outputs, exit, want });
  const input = {
    cx: note.cx, cy: note.cy, value: note.value, blinding: note.blinding,
    spendKey: note.spendKey, nkPub: note.nkPub, nkNote: note.nkNote,
    leafIndex: note.leafIndex, path: note.path, sig: signSpend(body, secret.d),
  };
  return { body, bodyHash: kec(body), input, witness: { body, root: note.root, inputs: [input], outputs: openings }, secret };
}

/** The share a party can prove it holds, as the Bitcoin leg's adaptor point wants it. */
export const sharePointOf = sharePoint;
