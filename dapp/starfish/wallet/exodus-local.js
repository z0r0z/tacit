// Rebuilds the beta chain's state, and the nullifier absence witnesses an emergency exit needs, from the landing contract's own
// `Published` logs: no leader is asked. Every block's log carries its public values (the digest of the state after it, the note root,
// the queue, the pools), its new note leaves and its nullifiers; replayed in order they give back the 2,264 bytes `freeze` takes and
// the whole nullifier tree. Each block is held to the digest the contract recorded for it, and the wallet holds the final bytes to the
// contract's `state()` as `freeze` does, so the logs are not trusted: a wrong or missing record stops the rebuild.
//
// Everything here is the block program's own arithmetic, in plain JavaScript (no WebAssembly): the note tree's Poseidon2 over KoalaBear,
// SHA-256's compression function for the nullifier tree, and the state's layout (`tacit_block_v2::State::to_bytes`).

export const STATE_LEN = 2264;
export const WITNESS_LEN = 32 * 3 + 8 + 32 * 32;
export const PUBLISHED_TOPIC = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4';
const TREE_DEPTH = 32, NF_LEVELS = 32, RECENT = 32, BLOCK_WORDS = 18;
// the state's layout: the note tree (root, count, the node each level pairs the next leaf with), the nullifier tree (root, count) and the
// last RECENT note roots, the chain's binding, the landing contract's queue, and every asset's pool and shares
const AT_FILLED = 40, AT_NF = AT_FILLED + 32 * TREE_DEPTH, AT_RECENT = AT_NF + 40, AT_CHAIN = AT_RECENT + 32 * RECENT, AT_QUEUE = AT_CHAIN + 32, AT_QHASH = AT_QUEUE + 8, AT_POOLS = AT_QHASH + 32;
if (AT_POOLS + 64 !== STATE_LEN) throw new Error('exodus-local: the state layout is not 2,264 bytes');

// ──────────────────── bytes ────────────────────

const te = new TextEncoder();
const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));
const hex32 = (u, o = 0) => { let s = ''; for (let i = 0; i < 32; i++) s += HEX[u[o + i]]; return s; };
const unhex = (s) => {
  const h = String(s).replace(/^0x/i, '');
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('malformed hexadecimal data');
  const u = new Uint8Array(h.length / 2);
  for (let i = 0; i < u.length; i++) u[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return u;
};
const same = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const concat = (...xs) => { const u = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of xs) { u.set(x, at); at += x.length; } return u; };
// a count as eight big-endian bytes
function put64(u, at, n) { const hi = Math.floor(n / 4294967296), lo = n >>> 0; u[at] = hi >>> 24; u[at + 1] = hi >>> 16; u[at + 2] = hi >>> 8; u[at + 3] = hi; u[at + 4] = lo >>> 24; u[at + 5] = lo >>> 16; u[at + 6] = lo >>> 8; u[at + 7] = lo; }

// ──────────────────── SHA-256 ────────────────────

const K256 = Int32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const IV256 = Int32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
const W = new Int32Array(64), H = new Int32Array(8);

// One block of SHA-256: W[0..15] hold its words; H is the state, which the block is added to.
function block256() {
  for (let i = 16; i < 64; i++) {
    const x = W[i - 15], y = W[i - 2];
    W[i] = (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 7] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 16] | 0;
  }
  let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
  for (let i = 0; i < 64; i++) {
    const t1 = h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K256[i] + W[i] | 0;
    const t2 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c)) | 0;
    h = g; g = f; f = e; e = d + t1 | 0; d = c; c = b; b = a; a = t1 + t2 | 0;
  }
  H[0] = H[0] + a | 0; H[1] = H[1] + b | 0; H[2] = H[2] + c | 0; H[3] = H[3] + d | 0; H[4] = H[4] + e | 0; H[5] = H[5] + f | 0; H[6] = H[6] + g | 0; H[7] = H[7] + h | 0;
}
const load = (u, at, to) => { for (let i = 0; i < 8; i++) { const j = at + 4 * i; W[to + i] = (u[j] << 24) | (u[j + 1] << 16) | (u[j + 2] << 8) | u[j + 3]; } };
function store(out, at) { for (let i = 0; i < 8; i++) { const v = H[i]; out[at + 4 * i] = v >>> 24; out[at + 4 * i + 1] = v >>> 16; out[at + 4 * i + 2] = v >>> 8; out[at + 4 * i + 3] = v; } }

/// SHA-256's compression function on the one 64-byte block a ‖ b from SHA-256's initial state, with no padding (`tacit_block_v2::h64`):
/// the nullifier tree's hash.
export function h64(a, b) {
  load(a, 0, 0); load(b, 0, 8); H.set(IV256);
  block256();
  const out = new Uint8Array(32); store(out, 0);
  return out;
}

export function sha256(data) {
  H.set(IV256);
  const n = data.length, padded = new Uint8Array(Math.ceil((n + 9) / 64) * 64);
  padded.set(data); padded[n] = 0x80; put64(padded, padded.length - 8, n * 8);
  for (let at = 0; at < padded.length; at += 64) {
    for (let i = 0; i < 16; i++) { const j = at + 4 * i; W[i] = (padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3]; }
    block256();
  }
  const out = new Uint8Array(32); store(out, 0);
  return out;
}

// ──────────────────── Poseidon2 over KoalaBear (the note tree's hash) ────────────────────

const P = 2130706433;   // 0x7f000001
// The round constants and the internal layer's diagonal (V_i), as `contracts/starfish/test/fixtures/exodus-hashes.json` has them (the file
// the on-chain hasher is generated from); tests/starfish-exodus-local.test.mjs holds these, and the permutation they make, to it.
const RC_INITIAL = Uint32Array.from([
  2128964168, 288780357, 316938561, 2126233899, 426817493, 1714118888, 1045008582, 1738510837,
  889721787, 8866516, 681576474, 419059826, 1596305521, 1583176088, 1584387047, 1529751136,
  1863858111, 1072044075, 517831365, 1464274176, 1138001621, 428001039, 245709561, 1641420379,
  1365482496, 770454828, 693167409, 757905735, 136670447, 436275702, 525466355, 1559174242,
  1030087950, 869864998, 322787870, 267688717, 948964561, 740478015, 679816114, 113662466,
  2066544572, 1744924186, 367094720, 1380455578, 1842483872, 416711434, 1342291586, 1692058446,
  1493348999, 1113949088, 210900530, 1071655077, 610242121, 1136339326, 2020858841, 1019840479,
  678147278, 1678413261, 1361743414, 61132629, 1209546658, 64412292, 1936878279, 1980661727,
]);
const RC_INTERNAL = Uint32Array.from([
  1423960925, 2101391318, 1915532054, 275400051, 1168624859, 1141248885, 356546469, 1165250474, 1320543726, 932505663,
  1204226364, 1452576828, 1774936729, 926808140, 1184948056, 1186493834, 843181003, 185193011, 452207447, 510054082,
]);
const RC_FINAL = Uint32Array.from([
  1139268644, 630873441, 669538875, 462500858, 876500520, 1214043330, 383937013, 375087302,
  636912601, 307200505, 390279673, 1999916485, 1518476730, 1606686591, 1410677749, 1581191572,
  1004269969, 143426723, 1747283099, 1016118214, 1749423722, 66331533, 1177761275, 1581069649,
  1851371119, 852520128, 1499632627, 1820847538, 150757557, 884787840, 619710451, 1651711087,
  505263814, 212076987, 1482432120, 1458130652, 382871348, 417404007, 2066495280, 1996518884,
  902934924, 582892981, 1337064375, 1199354861, 2102596038, 1533193853, 1436311464, 2012303432,
  839997195, 1225781098, 2011967775, 575084315, 1309329169, 786393545, 995788880, 1702925345,
  1444525226, 908073383, 1811535085, 1531002367, 1635653662, 1585100155, 867006515, 879151050,
]);
const DIAG = Uint32Array.from([
  2130706431, 1, 2, 1065353217, 3, 4, 1065353216, 2130706430,
  2130706429, 2122383361, 1864368129, 2130706306, 8323072, 266338304, 133169152, 127,
]);

if (DIAG[1] !== 1) throw new Error('exodus-local: the internal layer assumes V_1 = 1');
// a·b mod P for a, b < 2^31, in doubles: b is split in 16-bit halves so no product passes 2^53
const mul = (a, b) => (((a * (b >>> 16)) % P) * 65536 + a * (b & 0xffff)) % P;
const cube = (x) => mul(mul(x, x), x);
const S = new Float64Array(16);

// The external layer: the 4x4 block [2 3 1 1; 1 2 3 1; 1 1 2 3; 3 1 1 2] on each four elements, then each element plus the sum of the elements
// at its place in the four blocks. The elements are left unreduced (below 35 P).
function external() {
  for (let o = 0; o < 16; o += 4) {
    const x0 = S[o], x1 = S[o + 1], x2 = S[o + 2], x3 = S[o + 3];
    const t01 = x0 + x1, t23 = x2 + x3, t0123 = t01 + t23, t01123 = t0123 + x1, t01233 = t0123 + x3;
    S[o + 3] = t01233 + x0 + x0; S[o + 1] = t01123 + x2 + x2; S[o] = t01123 + t01; S[o + 2] = t01233 + t23;
  }
  for (let j = 0; j < 4; j++) {
    const sum = S[j] + S[j + 4] + S[j + 8] + S[j + 12];
    S[j] += sum; S[j + 4] += sum; S[j + 8] += sum; S[j + 12] += sum;
  }
}
function full(rc, at) {
  for (let i = 0; i < 16; i++) S[i] = cube((S[i] + rc[at + i]) % P);
  external();
}
// A partial round: element 0 plus the round's constant, cubed; then every element becomes the sum of all plus V_i times itself (V_1 = 1).
function partial(rc) {
  const x = cube((S[0] + rc) % P);
  let sum = x;
  for (let i = 1; i < 16; i++) sum += S[i];
  S[0] = (sum + mul(x, DIAG[0])) % P;
  S[1] = (sum + S[1]) % P;
  for (let i = 2; i < 16; i++) S[i] = (sum + mul(S[i] % P, DIAG[i])) % P;
}
/// The permutation of sixteen elements below P, in place (each comes out below P).
export function permute(state) {
  S.set(state);
  external();
  for (let r = 0; r < 4; r++) full(RC_INITIAL, 16 * r);
  for (let r = 0; r < 20; r++) partial(RC_INTERNAL[r]);
  for (let r = 0; r < 4; r++) full(RC_FINAL, 16 * r);
  for (let i = 0; i < 16; i++) state[i] = S[i] % P;
}
const T = new Float64Array(16);
/// A node of the note tree: the first eight elements of the permutation of a ‖ b, each plus the same element of a (`tacit_spend_v2::compress`).
/// `a` and `b` are digests as eight elements.
export function compress(a, b) {
  for (let i = 0; i < 8; i++) { T[i] = a[i]; T[8 + i] = b[i]; }
  permute(T);
  const out = new Uint32Array(8);
  for (let j = 0; j < 8; j++) out[j] = (T[j] + a[j]) % P;
  return out;
}
/// A 32-byte digest as eight elements (four bytes each, big-endian); each must be below P, as the contract's hasher requires.
export function elements(u, at = 0) {
  const e = new Uint32Array(8);
  for (let i = 0; i < 8; i++) {
    const j = at + 4 * i, x = ((u[j] << 24) | (u[j + 1] << 16) | (u[j + 2] << 8) | u[j + 3]) >>> 0;
    if (x >= P) throw new Error('a note leaf or root is not a canonical digest');
    e[i] = x;
  }
  return e;
}
export function digestBytes(e) {
  const u = new Uint8Array(32);
  for (let i = 0; i < 8; i++) { u[4 * i] = e[i] >>> 24; u[4 * i + 1] = e[i] >>> 16; u[4 * i + 2] = e[i] >>> 8; u[4 * i + 3] = e[i]; }
  return u;
}
// the note tree's empty subtree roots, the empty leaf first
const NOTE_ZEROS = [new Uint32Array(8)];
for (let d = 1; d <= TREE_DEPTH; d++) NOTE_ZEROS.push(compress(NOTE_ZEROS[d - 1], NOTE_ZEROS[d - 1]));
export const noteZeros = () => NOTE_ZEROS.map(digestBytes);

// The note tree as a block carries it: the node at each level that a later leaf pairs with on its left, the leaf count and the root.
// `append` is `tacit_block_v2::Notes::append`: one pass per level, about k + 32 hashes for k leaves.
class Notes {
  constructor() { this.filled = Array.from({ length: TREE_DEPTH }, () => new Uint32Array(8)); this.len = 0; this.root = NOTE_ZEROS[TREE_DEPTH]; }
  append(leaves) {
    if (!leaves.length) return;
    if (this.len + leaves.length > 2 ** TREE_DEPTH) throw new Error('the note tree is full');
    let pos = this.len, level = leaves;
    for (let d = 0; d < TREE_DEPTH; d++) {
      const up = [];
      let i = 0;
      if (pos % 2 === 1) { up.push(compress(this.filled[d], level[0])); i = 1; }
      for (; i < level.length; i += 2) {
        this.filled[d] = level[i];
        up.push(compress(level[i], i + 1 < level.length ? level[i + 1] : NOTE_ZEROS[d]));
      }
      level = up;
      pos = Math.floor(pos / 2);
    }
    this.root = level[0];
    this.len += leaves.length;
  }
}

// ──────────────────── the nullifier tree ────────────────────

const ZERO32 = new Uint8Array(32), ZERO_HEX = '0'.repeat(64);
// the nullifier tree's empty subtree roots, the empty slot (32 zero bytes) first
const NF_ZEROS = [ZERO32];
for (let d = 1; d <= NF_LEVELS; d++) NF_ZEROS.push(h64(NF_ZEROS[d - 1], NF_ZEROS[d - 1]));
export const nfZeros = () => NF_ZEROS.map((u) => u.slice());

// The keys entered so far, in order, as 64-character lowercase hex (which compares as the 32-byte numbers do): sorted chunks, so that finding
// the greatest key below one stays quick as the tree grows.
class SortedKeys {
  constructor() { this.chunks = [[]]; }
  // the chunk `key` belongs in: the last whose first key is not above it
  locate(key) {
    let lo = 0, hi = this.chunks.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.chunks[mid][0] <= key) lo = mid; else hi = mid - 1; }
    return lo;
  }
  at(ch, key) { let lo = 0, hi = ch.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (ch[mid] < key) lo = mid + 1; else hi = mid; } return lo; }
  // the greatest key strictly below `key`, or null
  below(key) {
    for (let c = this.locate(key); c >= 0; c--) { const ch = this.chunks[c], i = this.at(ch, key); if (i > 0) return ch[i - 1]; }
    return null;
  }
  insert(key) {
    const c = this.locate(key), ch = this.chunks[c];
    ch.splice(this.at(ch, key), 0, key);
    if (ch.length > 512) this.chunks.splice(c + 1, 0, ch.splice(ch.length >> 1));
  }
}

// The nullifier tree kept in full (`tacit_block_v2::NfTree`): a sorted list of values, each record (value, next value up, zero after the
// largest) at the slot its value entered, and a binary tree of SHA-256 hashes over the slots, 32 levels deep. A record changed is marked
// and the paths above it are hashed together when the tree is next read, so a block's keys cost one pass over the levels, not one each.
class NfTree {
  constructor() {
    this.val = []; this.next = []; this.valHex = []; this.index = new Map(); this.sorted = new SortedKeys();
    this.levels = Array.from({ length: NF_LEVELS + 1 }, () => []);
    this.dirty = new Set();
    this.add(ZERO32);
    this.sorted.insert(ZERO_HEX);
  }
  get size() { return this.val.length; }
  add(v, next = ZERO32) { const i = this.val.length, h = hex32(v); this.val.push(v); this.next.push(next); this.valHex.push(h); this.index.set(h, i); this.dirty.add(i); }
  has(v) { return this.index.has(hex32(v)); }
  // Enters `v`: the record just below it now points at it, and a new record takes the next free slot and points where that one did.
  insert(v) {
    const h = hex32(v);
    if (h === ZERO_HEX || this.index.has(h)) throw new Error('a nullifier entered twice, or is zero');
    const low = this.index.get(this.sorted.below(h));
    const lowNext = this.next[low];
    this.next[low] = v; this.dirty.add(low);
    this.add(v, lowNext);
    this.sorted.insert(h);
  }
  node(d, i) { return this.levels[d][i] || NF_ZEROS[d]; }
  settle() {
    if (!this.dirty.size) return;
    let cur = Array.from(this.dirty);
    for (const i of cur) this.levels[0][i] = h64(this.val[i], this.next[i]);
    for (let d = 0; d < NF_LEVELS; d++) {
      cur = Array.from(new Set(cur.map((i) => i >> 1)));
      for (const p of cur) this.levels[d + 1][p] = h64(this.node(d, 2 * p), this.node(d, 2 * p + 1));
    }
    this.dirty.clear();
  }
  root() { this.settle(); return this.node(NF_LEVELS, 0); }
  path(i) { this.settle(); return Array.from({ length: NF_LEVELS }, (_, d) => this.node(d, (i >> d) ^ 1)); }
  // The record that shows `v` never entered, when it has not: the record just below it, which points past it.
  absent(v) {
    const h = hex32(v);
    if (h === ZERO_HEX || this.index.has(h)) return null;
    const i = this.index.get(this.sorted.below(h));
    return { value: this.val[i], next: this.next[i], index: i, path: this.path(i) };
  }
}

// ──────────────────── the state ────────────────────

const STATE_DOMAIN = te.encode('tacit-v2-state'), CHAIN_DOMAIN = te.encode('tacit-v2-chain');
/// The binding a deployment's spends carry: SHA-256("tacit-v2-chain" ‖ chain id (32 bytes, big-endian) ‖ the landing contract).
export function chainBinding(chainId, landing) {
  const id = new Uint8Array(32); put64(id, 24, Number(chainId));
  const l = typeof landing === 'string' ? unhex(landing) : landing;
  if (l.length !== 20) throw new Error('the landing contract is 20 bytes');
  return sha256(concat(CHAIN_DOMAIN, id, l));
}
/// SHA-256("tacit-v2-state" ‖ state): the digest the landing contract holds for the state after a block.
export const stateDigest = (state) => sha256(concat(STATE_DOMAIN, state));
const word = (pv, i) => pv.subarray(32 * i, 32 * i + 32);

/// The chain's state, replayed block by block from the genesis of a deployment (`chainId`, `landing`). `apply` takes each block's public
/// values and its published lists (the new note leaves and the nullifiers, each 32 bytes, joined), in height order. A block is refused when the
/// state it leads to does not hash to the digest in its public values: after a refusal the replay is spent, and a new one starts again.
export class Replay {
  constructor({ chainId, landing }) {
    this.height = 0; this.refused = false;
    this.chain = chainBinding(chainId, landing);
    this.notes = new Notes();
    this.nf = new NfTree();
    this.recent = Array.from({ length: RECENT }, () => new Uint8Array(32));
    this.queueLen = new Uint8Array(8); this.queueHash = new Uint8Array(32); this.pools = new Uint8Array(64);
    this.remember(digestBytes(this.notes.root));
    this.last = this.digest();
  }
  // keeps `root` as the newest of the recent roots, dropping the oldest (a root already newest is kept once)
  remember(root) { if (!same(this.recent[RECENT - 1], root)) { this.recent.shift(); this.recent.push(root); } }
  /// The 2,264 bytes `freeze` takes.
  stateBytes() {
    const s = new Uint8Array(STATE_LEN);
    s.set(digestBytes(this.notes.root), 0); put64(s, 32, this.notes.len);
    for (let d = 0; d < TREE_DEPTH; d++) s.set(digestBytes(this.notes.filled[d]), AT_FILLED + 32 * d);
    s.set(this.nf.root(), AT_NF); put64(s, AT_NF + 32, this.nf.size);
    this.recent.forEach((r, i) => s.set(r, AT_RECENT + 32 * i));
    s.set(this.chain, AT_CHAIN); s.set(this.queueLen, AT_QUEUE); s.set(this.queueHash, AT_QHASH); s.set(this.pools, AT_POOLS);
    return s;
  }
  digest() { return stateDigest(this.stateBytes()); }
  apply({ height, pv, leaves, nullifiers }) {
    const fail = (what) => Object.assign(new Error(`Block ${height}'s record does not rebuild to the state Ethereum holds for it (${what}).`), { code: 'EXODUS_REPLAY_MISMATCH', height, what });
    if (this.refused) throw new Error('This replay refused a block and cannot go on: a new one has to start again.');
    if (height !== this.height + 1) throw new Error(`The rebuild expected block ${this.height + 1}, not ${height}.`);
    this.refused = true;   // until the block is through: a refusal anywhere below leaves the trees half changed, and the replay spent
    if (pv.length !== 32 * BLOCK_WORDS || leaves.length % 32 || nullifiers.length % 32) throw fail('malformed record');
    if (!same(word(pv, 0), this.last)) throw fail('the state before it');
    this.notes.append(Array.from({ length: leaves.length / 32 }, (_, i) => elements(leaves, 32 * i)));
    if (!same(word(pv, 3), digestBytes(this.notes.root))) throw fail('note root');
    for (let i = 0; i < nullifiers.length; i += 32) this.nf.insert(nullifiers.slice(i, i + 32));
    this.remember(digestBytes(this.notes.root));
    if (word(pv, 10).subarray(0, 24).some(Boolean)) throw fail('queue length');
    this.queueLen = pv.slice(32 * 10 + 24, 32 * 11); this.queueHash = pv.slice(32 * 11, 32 * 12);
    this.pools = pv.slice(32 * 13, 32 * 15);
    const next = this.digest();
    if (!same(word(pv, 1), next)) throw fail('state');
    this.last = next; this.height = height; this.refused = false;
  }
  /// Whether `nullifier` is already spent: in the tree.
  spent(nullifier) { return this.nf.has(nullifier); }
  /// The absence witness `exit` takes for an unspent note's nullifier: nullifier ‖ low value ‖ low next ‖ low index (8 bytes) ‖ 32 path words;
  /// null when the nullifier is in the tree (the note was spent).
  witness(nullifier) {
    const low = this.nf.absent(nullifier);
    if (!low) return null;
    const w = new Uint8Array(WITNESS_LEN);
    w.set(nullifier, 0); w.set(low.value, 32); w.set(low.next, 64); put64(w, 96, low.index);
    low.path.forEach((p, d) => w.set(p, 104 + 32 * d));
    return w;
  }
}

// ──────────────────── the landing contract's logs ────────────────────

const num = (d, at) => {
  if (!(at >= 0 && at + 32 <= d.length)) throw new Error('a Published log is shorter than it says');
  let v = 0n;
  for (let i = 0; i < 32; i++) v = (v << 8n) | BigInt(d[at + i]);
  if (v > 0xffffffffn) throw new Error('an offset in a Published log is out of range');
  return Number(v);
};
const inside = (d, at, len) => { if (at < 0 || len < 0 || at + len > d.length) throw new Error('a Published log is shorter than it says'); };
const bytesAt = (d, at) => { inside(d, at, 32); const n = num(d, at); inside(d, at + 32, n); return d.subarray(at + 32, at + 32 + n); };
const wordsAt = (d, at) => { inside(d, at, 32); const n = num(d, at); inside(d, at + 32, n * 32); return d.subarray(at + 32, at + 32 + n * 32); };
/// One `Published(uint256 indexed height, bytes publicValues, Lists lists)` log -> what a replay applies (its height, public values, the
/// leaves of its new notes and its nullifiers) and what a wallet scans for its own notes (the notes' memos and the deposit records).
export function decodePublished(log) {
  const d = typeof log.data === 'string' ? unhex(log.data) : log.data;
  const height = Number(BigInt(log.topics[1]));
  const lists = num(d, 32), member = (i) => num(d, lists + 32 * i) + lists;   // offsets in the Lists tuple are from its start
  return { height, pv: bytesAt(d, num(d, 0)).slice(), leaves: bytesAt(d, member(0)).slice(), memos: bytesAt(d, member(1)).slice(), nullifiers: wordsAt(d, member(2)).slice(), deposits: bytesAt(d, member(4)).slice() };
}

const tick = () => new Promise((ok) => setTimeout(ok, 0));
/// Replays blocks 1 to `height` of the landing contract from its logs. `getLogs` takes `{ address, topics, fromBlock, toBlock }` as
/// `eth_getLogs` does (the page's own reader of logs); `chunk` heights are asked at a time. `onProgress({ done, of })` is called after each
/// chunk, and the event loop is given back every few tens of milliseconds, so the page stays usable. A `replay` already made goes on from its
/// own height. -> the Replay, at `height`.
export async function replayFromEthereum({ landing, chainId, height, getLogs, fromBlock = '0x0', chunk = 100, onProgress, signal, replay = null }) {
  if (typeof getLogs !== 'function') throw new Error('This page cannot read Ethereum logs.');
  const rp = replay || new Replay({ chainId, landing });
  const aborted = () => { if (signal?.aborted) throw new DOMException('The rebuild was cancelled.', 'AbortError'); };
  let rested = Date.now();
  for (let from = rp.height + 1; from <= height; from += chunk) {
    aborted();
    const to = Math.min(from + chunk - 1, height), heights = [];
    for (let h = from; h <= to; h++) heights.push(h);
    const logs = await getLogs({ address: landing, topics: [PUBLISHED_TOPIC, heights.map((h) => `0x${h.toString(16).padStart(64, '0')}`)], fromBlock, toBlock: 'latest' });
    const by = new Map();
    for (const l of logs || []) {
      const h = Number(BigInt(l.topics[1])), old = by.get(h);
      if (old && String(old.data).toLowerCase() !== String(l.data).toLowerCase()) throw new Error(`Ethereum's endpoints gave two different records for block ${h}. Nothing was rebuilt.`);
      by.set(h, l);
    }
    for (const h of heights) {
      const l = by.get(h);
      if (!l) throw new Error(`Ethereum gave no record of block ${h}, so the chain's state cannot be rebuilt yet. Nothing was sent.`);
      rp.apply(decodePublished(l));
      if (Date.now() - rested > 40) { aborted(); onProgress?.({ done: h, of: height }); await tick(); rested = Date.now(); }
    }
    onProgress?.({ done: to, of: height });
  }
  return rp;
}

export const __test = { Notes, NfTree, SortedKeys, NOTE_ZEROS, NF_ZEROS, constants: { RC_INITIAL, RC_INTERNAL, RC_FINAL, DIAG } };
