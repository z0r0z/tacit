// Hash-only Bitcoin pool generation (contracts/sp1/confidential/DESIGN-btc-pool-pq.md): the wallet side of
// the relation in btc-pool-pq-core, check for check. A note carries no curve point: its value commitment, its
// spend authority and its nullifier key are SHA-256 hashes, and a spend is authorised by a one-time W-OTS
// signature that travels in the prover's private witness, never on chain.
//
// ONE KEY SIGNS ONE BODY. Signing is deterministic, so signing the same body again is harmless (same bytes);
// signing a DIFFERENT body with the same key hands a forger chain positions it can combine. A spend that does
// not land is re-broadcast with the SAME body, never rebuilt and re-signed under the same note key.
//
// RECOVERY FROM KEYS ONLY. noteKeys() derives every per-note secret from one 32-byte root and a counter, so a
// wallet that has its root can rebuild every note it ever made.
//
// Pure: no network, no storage. The exit, which hands value to the outer layer, keeps the outer layer's
// Pedersen form and reuses dapp/kss-pool.js for it.

import { sha256, concatBytes } from './vendor/tacit-deps.min.js';
import { opens as pedersenOpens, pointXY } from './kss-pool.js';

export const OPCODE = 0x70;
export const PV_VERSION = 2;
export const MAX_IN = 2;
export const MAX_OUT = 3;
export const MAX_MEMO = 1536;
export const TREE_DEPTH = 32;
export const EXIT_LEN = 100;
export const BIND_LEN = 36;
export const WANT_LEN = 44;
export const AUTH_KIND_WOTS = 0x01;
/** Two (key, hash-lock) slots, either of which spends: the joint note of the hash-lock swap. */
export const AUTH_KIND_JOINT = 0x02;
export const WOTS_N = 32;
export const WOTS_W = 16;
export const WOTS_LEN1 = 64;
export const WOTS_LEN2 = 3;
export const WOTS_LEN = WOTS_LEN1 + WOTS_LEN2;
export const WOTS_SIG_LEN = WOTS_LEN * WOTS_N;

const te = new TextEncoder();
export const TAGS = Object.freeze({
  leaf: 'tacit-pqpool-leaf-v1', nf: 'tacit-pqpool-nf-v1', vc: 'tacit-pqpool-vc-v1', nk: 'tacit-pqpool-nk-v1',
  auth: 'tacit-pqpool-auth-v1', pk: 'tacit-pqpool-pk-v1', spend: 'tacit-pqpool-spend-v1', sk: 'tacit-pqpool-sk-v1',
});
/** Wallet-only tag: never inside the relation. */
export const WALLET_TAG = 'tacit-pqpool-wallet-v1';
const T = Object.fromEntries(Object.entries(TAGS).map(([k, v]) => [k, te.encode(v)]));

export const NO_BIND = new Uint8Array(BIND_LEN);

const asBytes = (b) => (b instanceof Uint8Array ? b : Uint8Array.from(b));
function len(b, n, what) {
  const v = asBytes(b);
  if (v.length !== n) throw new Error(`btc-pool-pq: ${what} must be ${n} bytes, got ${v.length}`);
  return v;
}
function u64(v, what) {
  const x = BigInt(v);
  if (x < 0n || x >= 1n << 64n) throw new Error(`btc-pool-pq: ${what} out of u64 range`);
  return x;
}
function u32(v, what) {
  const x = Number(v);
  if (!Number.isInteger(x) || x < 0 || x > 0xffffffff) throw new Error(`btc-pool-pq: ${what} out of u32 range`);
  return x;
}
const be64 = (x) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(x)); return b; };
const le = (x, n) => { const b = new Uint8Array(n); let v = BigInt(x); for (let i = 0; i < n; i++) { b[i] = Number(v & 0xffn); v >>= 8n; } return b; };
const readLE = (b) => { let v = 0n; for (let i = b.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]); return v; };
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export const h = (...parts) => sha256(concatBytes(...parts.map(asBytes)));

export const toHex = (b) => '0x' + Array.from(asBytes(b), (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(s) {
  const t = String(s).replace(/^0x/, '');
  if (t.length % 2 || /[^0-9a-fA-F]/.test(t)) throw new Error('btc-pool-pq: not hex');
  return Uint8Array.from(t.match(/../g) ?? [], (x) => parseInt(x, 16));
}

// ------------------------------------------------------------------------------------------- note pieces

export const valueCommitment = (value, blinding) => h(T.vc, be64(u64(value, 'value')), len(blinding, 32, 'blinding'));
export const nkTag = (nk) => h(T.nk, len(nk, 32, 'nk'));
export const authWots = (pubSeed, pkRoot) => h(T.auth, Uint8Array.of(AUTH_KIND_WOTS), len(pubSeed, 32, 'pub_seed'), len(pkRoot, 32, 'pk_root'));
/** auth = H(tag ‖ 0x02 ‖ auth_0 ‖ lock_0 ‖ auth_1 ‖ lock_1). In the swap, slot 0 is (B's key, N's lock), slot 1 (N's key, B's lock). */
export const authJoint = (auth0, lock0, auth1, lock1) => h(T.auth, Uint8Array.of(AUTH_KIND_JOINT), len(auth0, 32, 'auth_0'), len(lock0, 32, 'lock_0'), len(auth1, 32, 'auth_1'), len(lock1, 32, 'lock_1'));
/** SHA-256(x), untagged: the value Bitcoin's OP_SHA256 checks. A preimage is exactly 32 bytes. */
export const hashLock = (x) => sha256(len(x, 32, 'preimage'));
/**
 * The authority an input proves: its key's own (kind 1), or the kind-2 authority its key and preimage open
 * in `joint.slot`, given the other slot's { otherAuth, otherLock }.
 */
export function inputAuth(keyAuth, joint) {
  if (!joint) return len(keyAuth, 32, 'auth');
  const lock = hashLock(joint.preimage);
  if (joint.slot === 0) return authJoint(keyAuth, lock, joint.otherAuth, joint.otherLock);
  if (joint.slot === 1) return authJoint(joint.otherAuth, joint.otherLock, keyAuth, lock);
  throw new Error('btc-pool-pq: joint slot');
}
export const noteLeaf = (asset, vc, auth, nkt) => h(T.leaf, len(asset, 32, 'asset'), len(vc, 32, 'vc'), len(auth, 32, 'auth'), len(nkt, 32, 'nk_tag'));
export const nullifier = (leaf, nk, index) => h(T.nf, len(leaf, 32, 'leaf'), len(nk, 32, 'nk'), be64(u64(index, 'leaf_index')));
export const spendMsg = (body) => h(T.spend, asBytes(body));

// ------------------------------------------------------------------------------------------- W-OTS

function chains(pubSeed) {
  const block = new Uint8Array(64);
  block.set(len(pubSeed, 32, 'pub_seed'));
  const base = sha256.create().update(block);
  const f = (i, j, x) => base.clone().update(Uint8Array.of(0x01, i, j, 0x00)).update(x).digest();
  return (i, from, to, x) => { let cur = x; for (let j = from; j < to; j++) cur = f(i, j, cur); return cur; };
}

/** The 67 base-16 digits a key signs: 64 from the message, then 3 of the checksum Σ(15 − d). */
export function wotsDigits(msg) {
  const m = len(msg, 32, 'message');
  const d = [];
  for (const b of m) d.push(b >> 4, b & 0x0f);
  const csum = d.reduce((a, x) => a + (WOTS_W - 1 - x), 0);
  d.push((csum >> 8) & 0x0f, (csum >> 4) & 0x0f, csum & 0x0f);
  return d;
}

const wotsSk = (skSeed, pubSeed, i) => h(T.sk, skSeed, pubSeed, Uint8Array.of(i >> 8, i & 0xff));

function pkRootOf(pubSeed, ends) {
  return h(T.pk, pubSeed, ...ends);
}

export function wotsKeygen(skSeed, pubSeed) {
  len(skSeed, 32, 'sk_seed');
  const c = chains(pubSeed);
  const ends = [];
  for (let i = 0; i < WOTS_LEN; i++) ends.push(c(i, 0, WOTS_W - 1, wotsSk(skSeed, pubSeed, i)));
  return pkRootOf(pubSeed, ends);
}

/** 67 × 32 bytes, concatenated. Deterministic: see ONE KEY SIGNS ONE BODY above. */
export function wotsSign(skSeed, pubSeed, msg) {
  len(skSeed, 32, 'sk_seed');
  const c = chains(pubSeed);
  const d = wotsDigits(msg);
  const out = new Uint8Array(WOTS_SIG_LEN);
  for (let i = 0; i < WOTS_LEN; i++) out.set(c(i, 0, d[i], wotsSk(skSeed, pubSeed, i)), i * WOTS_N);
  return out;
}

/** The key root a signature implies for `msg`, or null for a signature of the wrong length. */
export function wotsPkFromSig(pubSeed, msg, sig) {
  const s = asBytes(sig);
  if (s.length !== WOTS_SIG_LEN) return null;
  const c = chains(pubSeed);
  const d = wotsDigits(msg);
  const ends = [];
  for (let i = 0; i < WOTS_LEN; i++) ends.push(c(i, d[i], WOTS_W - 1, s.subarray(i * WOTS_N, (i + 1) * WOTS_N)));
  return pkRootOf(pubSeed, ends);
}

// ------------------------------------------------------------------------------------------- wallet keys

/**
 * Every per-note secret from one 32-byte wallet root and a note counter: the one-time key (sk_seed, pub_seed),
 * the nullifier key and the value blinding. A counter is never reused for a second note.
 */
export function noteKeys(root, counter) {
  const r = len(root, 32, 'wallet root');
  const c = le(u64(counter, 'counter'), 8);
  const part = (name) => h(te.encode(WALLET_TAG), te.encode(name), r, c);
  const skSeed = part('sk'), pubSeed = part('ps');
  // `preimage` is the hash-lock secret this counter would put in a swap; a plain note never uses it.
  return { skSeed, pubSeed, nk: part('nk'), blinding: part('r'), preimage: part('x'), auth: authWots(pubSeed, wotsKeygen(skSeed, pubSeed)) };
}

/** A note's public pieces from its value and keys. */
export function note({ asset, value, keys, memo = new Uint8Array(0) }) {
  const vc = valueCommitment(value, keys.blinding);
  const nkt = nkTag(keys.nk);
  const auth = keys.auth ?? authWots(keys.pubSeed, wotsKeygen(keys.skSeed, keys.pubSeed));
  return { value: u64(value, 'value'), vc, auth, nkTag: nkt, memo: asBytes(memo), leaf: noteLeaf(asset, vc, auth, nkt) };
}

// ------------------------------------------------------------------------------------------- tree

export const ZEROS = (() => {
  const z = [new Uint8Array(32)];
  for (let i = 1; i <= TREE_DEPTH; i++) z.push(h(z[i - 1], z[i - 1]));
  return z;
})();

export function rootFromPath(leaf, index, path) {
  let cur = len(leaf, 32, 'leaf');
  const idx = BigInt(index);
  path.forEach((sib, d) => { cur = ((idx >> BigInt(d)) & 1n) === 0n ? h(cur, sib) : h(sib, cur); });
  return cur;
}

export function tree(leaves) {
  const levels = [leaves.map((l, i) => len(l, 32, `leaf ${i}`))];
  for (let d = 0; d < TREE_DEPTH; d++) {
    const cur = levels[d], next = [];
    for (let k = 0; 2 * k < cur.length; k++) next.push(h(cur[2 * k], 2 * k + 1 < cur.length ? cur[2 * k + 1] : ZEROS[d]));
    levels.push(next);
  }
  const root = levels[0].length ? levels[TREE_DEPTH][0] : ZEROS[TREE_DEPTH];
  const path = (index) => Array.from({ length: TREE_DEPTH }, (_, d) => levels[d][Number((BigInt(index) >> BigInt(d)) ^ 1n)] ?? ZEROS[d]);
  return { root, path, size: levels[0].length };
}

// ------------------------------------------------------------------------------------------- body

export function encodeBody({ asset, hAnchor, bind = NO_BIND, nullifiers, outputs = [], exit = null, want = null }) {
  if (!Array.isArray(nullifiers) || nullifiers.length < 1 || nullifiers.length > MAX_IN) throw new Error('btc-pool-pq: n_in out of range');
  if (!Array.isArray(outputs) || outputs.length > MAX_OUT) throw new Error('btc-pool-pq: n_out out of range');
  if (outputs.length === 0 && !exit) throw new Error('btc-pool-pq: spend has no outputs');
  const parts = [Uint8Array.of(OPCODE), len(asset, 32, 'asset'), le(u32(hAnchor, 'h_anchor'), 4), len(bind, BIND_LEN, 'bind'),
    Uint8Array.of(nullifiers.length), ...nullifiers.map((n, i) => len(n, 32, `nullifier ${i}`)), Uint8Array.of(outputs.length)];
  for (const o of outputs) {
    const memo = asBytes(o.memo ?? new Uint8Array(0));
    if (memo.length > MAX_MEMO) throw new Error('btc-pool-pq: memo too long');
    parts.push(len(o.vc, 32, 'vc'), len(o.auth, 32, 'auth'), len(o.nkTag, 32, 'nk_tag'), le(memo.length, 2), memo);
  }
  if (!exit) parts.push(Uint8Array.of(0));
  else {
    pointXY(exit.cx, exit.cy);
    parts.push(Uint8Array.of(1), le(u32(exit.exitVout, 'exit_vout'), 4), len(exit.cx, 32, 'exit cx'), len(exit.cy, 32, 'exit cy'), len(exit.destSpkHash, 32, 'dest_spk_hash'));
  }
  if (!want) parts.push(Uint8Array.of(0));
  else parts.push(Uint8Array.of(1), le(u32(want.vout, 'want vout'), 4), le(u64(want.value, 'want value'), 8), len(want.spkHash, 32, 'spk_hash'));
  return concatBytes(...parts);
}

/** The guest's canonical parse, with its refusals. */
export function decodeBody(bytes) {
  const b = asBytes(bytes);
  let p = 0;
  const take = (n) => { if (p + n > b.length) throw new Error('btc-pool-pq: body truncated'); const s = b.subarray(p, p + n); p += n; return s.slice(); };
  if (take(1)[0] !== OPCODE) throw new Error('btc-pool-pq: body opcode');
  const asset = take(32);
  const hAnchor = Number(readLE(take(4)));
  const bind = take(BIND_LEN);
  const nIn = take(1)[0];
  if (nIn === 0 || nIn > MAX_IN) throw new Error('btc-pool-pq: n_in out of range');
  const nullifiers = Array.from({ length: nIn }, () => take(32));
  const nOut = take(1)[0];
  if (nOut > MAX_OUT) throw new Error('btc-pool-pq: n_out out of range');
  const outputs = [];
  for (let i = 0; i < nOut; i++) {
    const vc = take(32), auth = take(32), nkt = take(32);
    const ml = Number(readLE(take(2)));
    if (ml > MAX_MEMO) throw new Error('btc-pool-pq: memo too long');
    outputs.push({ vc, auth, nkTag: nkt, memo: take(ml) });
  }
  const hasExit = take(1)[0];
  let exit = null;
  if (hasExit === 1) {
    exit = { exitVout: Number(readLE(take(4))), cx: take(32), cy: take(32), destSpkHash: take(32) };
    pointXY(exit.cx, exit.cy);
  } else if (hasExit !== 0) throw new Error('btc-pool-pq: bad has_exit');
  const hasWant = take(1)[0];
  let want = null;
  if (hasWant === 1) want = { vout: Number(readLE(take(4))), value: readLE(take(8)), spkHash: take(32) };
  else if (hasWant !== 0) throw new Error('btc-pool-pq: bad has_want');
  if (nOut === 0 && !exit) throw new Error('btc-pool-pq: spend has no outputs');
  if (p !== b.length) throw new Error('btc-pool-pq: trailing bytes in body');
  return { asset, hAnchor, bind, nullifiers, outputs, exit, want };
}

// ------------------------------------------------------------------------------------------- relation

/** abi.encode(uint16 2, bytes32 root, bytes32 sha256(body)). */
export function publicValues(root, body) {
  const out = new Uint8Array(96);
  out[31] = PV_VERSION;
  out.set(len(root, 32, 'root'), 32);
  out.set(sha256(asBytes(body)), 64);
  return out;
}

/**
 * The spend relation, check for check with btc-pool-pq-core::verify_spend. `w` is the host format
 * ({ body, root, inputs:[{ value, blinding, pubSeed, nk, leafIndex, path, sig, joint? }], outputs:[{ value, blinding }] }),
 * bytes or hex. Throws on any refusal; returns the public values the guest would commit.
 */
export function verifySpend(w) {
  const B = (x) => (typeof x === 'string' ? fromHex(x) : asBytes(x));
  const body = B(w.body), root = len(B(w.root), 32, 'root');
  const parsed = decodeBody(body);
  if (w.inputs.length !== parsed.nullifiers.length) throw new Error('btc-pool-pq: input count does not match body');
  const seen = new Set(parsed.nullifiers.map(toHex));
  if (seen.size !== parsed.nullifiers.length) throw new Error('btc-pool-pq: repeated nullifier');
  const msg = spendMsg(body);
  let sumIn = 0n;
  w.inputs.forEach((inp, k) => {
    const idx = BigInt(inp.leafIndex ?? inp.leaf_index);
    const path = inp.path.map(B);
    if (path.length !== TREE_DEPTH || idx >> 32n !== 0n) throw new Error('btc-pool-pq: input membership');
    const pubSeed = B(inp.pubSeed ?? inp.pub_seed), nk = B(inp.nk), value = u64(inp.value, 'input value');
    const pkRoot = wotsPkFromSig(pubSeed, msg, B(inp.sig));
    if (!pkRoot) throw new Error('btc-pool-pq: signature length');
    const j = inp.joint;
    const joint = j ? { slot: j.slot, preimage: B(j.preimage), otherAuth: B(j.otherAuth ?? j.other_auth), otherLock: B(j.otherLock ?? j.other_lock) } : null;
    const leaf = noteLeaf(parsed.asset, valueCommitment(value, B(inp.blinding)), inputAuth(authWots(pubSeed, pkRoot), joint), nkTag(nk));
    if (!eq(rootFromPath(leaf, idx, path), root)) throw new Error('btc-pool-pq: input membership or signature');
    if (!eq(nullifier(leaf, nk, idx), parsed.nullifiers[k])) throw new Error('btc-pool-pq: nullifier mismatch');
    sumIn += value;
  });
  if (w.outputs.length !== parsed.outputs.length + (parsed.exit ? 1 : 0)) throw new Error('btc-pool-pq: output count does not match body');
  let sumOut = 0n;
  parsed.outputs.forEach((o, k) => {
    const op = w.outputs[k], value = u64(op.value, 'output value');
    if (!eq(valueCommitment(value, B(op.blinding)), o.vc)) throw new Error('btc-pool-pq: output opening');
    sumOut += value;
  });
  if (parsed.exit) {
    const op = w.outputs[parsed.outputs.length], value = u64(op.value, 'exit value');
    if (!pedersenOpens({ cx: parsed.exit.cx, cy: parsed.exit.cy, value, blinding: B(op.blinding) })) throw new Error('btc-pool-pq: exit opening');
    sumOut += value;
  }
  if (sumIn !== sumOut) throw new Error('btc-pool-pq: conservation');
  return publicValues(root, body);
}

/**
 * Builds and signs a spend in the host format. `inputs` are notes the wallet owns:
 * { keys, value, index } with `keys` from noteKeys(); `outputs` are { value, blinding, auth, nkTag, memo }.
 * A joint (kind-2) input adds `joint: { slot, preimage, otherAuth, otherLock }`, and its `keys` hold this
 * side's one-time key (skSeed, pubSeed) with the joint note's shared `blinding` and `nk`.
 * `exit`, when given, is { exitVout, cx, cy, destSpkHash, value, blinding }.
 */
export function buildSpend({ asset, hAnchor, bind = NO_BIND, tree: t, inputs, outputs = [], exit = null, want = null }) {
  const notesIn = inputs.map((i) => {
    const auth = i.joint ? inputAuth(authWots(i.keys.pubSeed, wotsKeygen(i.keys.skSeed, i.keys.pubSeed)), i.joint) : i.keys.auth;
    return { ...i, n: note({ asset, value: i.value, keys: { ...i.keys, auth } }) };
  });
  const nullifiers = notesIn.map((i) => nullifier(i.n.leaf, i.keys.nk, i.index));
  const outs = outputs.map((o) => ({ vc: valueCommitment(o.value, o.blinding), auth: o.auth, nkTag: o.nkTag, memo: o.memo ?? new Uint8Array(0) }));
  const body = encodeBody({ asset, hAnchor, bind, nullifiers, outputs: outs, exit, want });
  const msg = spendMsg(body);
  const witness = {
    body: toHex(body), root: toHex(t.root),
    inputs: notesIn.map((i) => ({
      value: String(i.value), blinding: toHex(i.keys.blinding), pub_seed: toHex(i.keys.pubSeed), nk: toHex(i.keys.nk),
      leaf_index: String(i.index), path: t.path(i.index).map(toHex), sig: toHex(wotsSign(i.keys.skSeed, i.keys.pubSeed, msg)),
      ...(i.joint ? { joint: { slot: i.joint.slot, preimage: toHex(i.joint.preimage), other_auth: toHex(i.joint.otherAuth), other_lock: toHex(i.joint.otherLock) } } : {}),
    })),
    outputs: [...outputs.map((o) => ({ value: String(o.value), blinding: toHex(o.blinding) })),
      ...(exit ? [{ value: String(exit.value), blinding: toHex(exit.blinding) }] : [])],
  };
  return { body, msg, witness, nullifiers };
}
