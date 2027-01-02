// The slow steps of finding one's own notes, a batch at a time: the secp256k1 shared point of each memo, whole memos of the pool and of the Tacit chain, and the notes a bridge mint or
// a deposit of the key could have made. They run in a small WebAssembly module that works on many at once (source: build/scan-simd), constant-time in the key and some fifty times faster
// than the script. A browser without 128-bit vectors (Safari before 16.4) gets an older module, which does one at a time and no whole memos (source: build/scan-wasm).
//
//   const fast = await scanFast();                       // null where WebAssembly cannot run: the caller does every memo in script, as it always did
//   fast.shared(scan, [point33, …])                      // → [Uint8Array(33) | null, …] | null     null for a point the module does not read
//   fast.pool(scan, [memo169, …])                        // → [Uint8Array(168) | null, …] | null    the opening as this key reads it (136), and the owner its secret makes (32)
//   fast.chain({ scan, kem }, [memo1152, …])             // → [Uint8Array(48) | null, …] | null     the tag this key makes for the memo (16), and the note's shared secret after its first byte (32)
//   fast.decapsulate(kemSecret, [ciphertext1088, …])     // → [Uint8Array(32), …] | null            in the older module only
//   fast.walk({ grid, pairs, blinding, leaves, check })  // → [[pair, point], …] | null    (confidential-bridge-walk.js)
//   fast.deposits({ grid, worth, blinding, owner, asset, check })     // → Uint8Array, 8 bytes of each deposit's id | null    (confidential-recovery.js walkWraps)
//
// A wrong answer here would hide a note from its owner, so the module is never taken at its word: with each key, its first answer is worked out in script as well
// (`checkShared`, `checkPool`, `checkChain`, `checkKem`; `check` looks at every answer of `walk` and `deposits`), and one that differs turns the module off for good. null for a whole answer
// means "do these in script". The key is held for the length of a call and wiped.
import { WASM } from './vendor/tacit-scan-simd.js';

const MAX = 64, CT = 1088, DK = 2400, CHAIN = 1152, POOL = 169, NOT_HERE = 0xffffffff;
const same = (a, b) => { if (!a || !b || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]; return d === 0; };
const be32 = (n) => { const o = new Uint8Array(32); for (let i = 31; i >= 0; i--) { o[i] = Number(n & 255n); n >>= 8n; } return o; };

// x: the module's exports. checkShared(scan: bigint, point33) → bytes, checkPool(scan, memo169) → bytes, checkChain({ scan, kem }, memo1152) → bytes and checkKem(kemSecret, ct) → bytes:
// the same answers in script. Without its check a kind of answer is not given.
export function makeScanFast(x, { checkShared, checkPool, checkChain, checkKem } = {}) {
  let off = false, sharedOk = [], poolOk = [], chainOk = null, kemOk = null, gridIn = null, worthIn = null;      // sharedOk, poolOk: the last few keys whose first answer was checked (a wallet has more than one)
  const SIZE = MAX * (x.chain ? CHAIN : CT);
  const io = () => new Uint8Array(x.memory.buffer, x.buf(), SIZE);
  const run = (f) => {
    if (off) return null;
    try { return f(); } catch { off = true; return null; } finally { try { x.clear(); } catch { off = true; } }
  };
  const agrees = (got, want) => { let w = null; try { w = want(); } catch { /* the script refuses what the module answered */ } if (!same(got, w)) { off = true; return false; } return true; };
  const scalar = (k) => typeof k === 'bigint' && k > 0n && k >> 256n === 0n;
  const give = (bytes, take) => { io().set(bytes); return take() === 1; };

  function shared(scan, points) {
    return run(() => {
      if (!scalar(scan) || !give(be32(scan), x.set_scalar)) return null;
      const out = new Array(points.length).fill(null);
      for (let from = 0; from < points.length; from += MAX) {
        const part = points.slice(from, from + MAX);
        io().fill(0, 0, part.length * 33);
        part.forEach((p, i) => { if (p && p.length === 33) io().set(p, i * 33); });
        if (x.ecdh(part.length) !== 1) return null;
        for (let i = 0; i < part.length; i++) { const at = io().slice(i * 33, i * 33 + 33); if (at[0] === 2 || at[0] === 3) out[from + i] = at; }
      }
      const k = out.findIndex(Boolean);
      if (k >= 0 && !sharedOk.includes(scan)) { if (!agrees(out[k], () => checkShared(scan, points[k]))) return null; sharedOk = [scan, ...sharedOk].slice(0, 4); }
      return out;
    });
  }

  // Whole memos of `size` bytes each through `f`: `bytes` of answer for each, after a byte that is 0 where the memo's key is not a point.
  const memosBy = (f, memos, size, bytes) => {
    const out = [];
    for (let from = 0; from < memos.length; from += MAX) {
      const part = memos.slice(from, from + MAX);
      part.forEach((m, i) => io().set(m, i * size));
      if (f(part.length) !== 1) return null;
      const got = io().slice(0, part.length * (bytes + 1));
      for (let i = 0; i < part.length; i++) { const at = i * (bytes + 1); out.push(got[at] === 1 ? got.subarray(at + 1, at + 1 + bytes) : null); }
    }
    return out;
  };
  const sized = (memos, size) => memos.length > 0 && memos.every((m) => m && m.length === size);

  function pool(scan, memos) {
    if (!x.pool || !checkPool) return null;
    return run(() => {
      if (!scalar(scan) || !sized(memos, POOL) || !give(be32(scan), x.set_scalar)) return null;
      const out = memosBy(x.pool, memos, POOL, 168), k = out ? out.findIndex(Boolean) : -1;
      if (k >= 0 && !poolOk.includes(scan)) { if (!agrees(out[k], () => checkPool(scan, memos[k]))) return null; poolOk = [scan, ...poolOk].slice(0, 4); }
      return out;
    });
  }

  function chain({ scan, kem }, memos) {
    if (!x.chain || !checkChain) return null;
    return run(() => {
      if (!scalar(scan) || !kem || kem.length !== DK || !sized(memos, CHAIN) || !give(be32(scan), x.set_scalar) || !give(kem, x.set_kem)) return null;
      const out = memosBy(x.chain, memos, CHAIN, 48), k = out ? out.findIndex(Boolean) : -1;
      if (k >= 0 && !(chainOk && chainOk.scan === scan && same(chainOk.kem, kem))) { if (!agrees(out[k], () => checkChain({ scan, kem }, memos[k]))) return null; chainOk = { scan, kem: kem.slice() }; }
      return out;
    });
  }

  function decapsulate(secret, cts) {
    if (!x.decapsulate) return null;
    return run(() => {
      if (!secret || secret.length !== DK || !sized(cts, CT) || !give(secret, x.set_kem)) return null;
      const out = [];
      for (let from = 0; from < cts.length; from += MAX) {
        const part = cts.slice(from, from + MAX);
        part.forEach((c, i) => io().set(c, i * CT));
        if (x.decapsulate(part.length) !== 1) return null;
        for (let i = 0; i < part.length; i++) out.push(io().slice(i * 32, i * 32 + 32));
      }
      if (!same(kemOk, secret)) { if (!agrees(out[0], () => checkKem(secret, cts[0]))) return null; kemOk = secret.slice(); }
      return out;
    });
  }

  // The points to add to the blinding, x and y of 32 bytes each in one Uint8Array, and what each is worth, 8 bytes each: given to the module once, and kept there while it is the same array.
  const put = (bytes, each, take) => {
    for (let at = 0; at < bytes.length; at += SIZE) {
      const part = bytes.subarray(at, at + SIZE);
      io().set(part);
      if (take(at, part.length / each) !== (at + part.length) / each) return false;
    }
    return bytes.length > 0;
  };
  const hold = (grid) => gridIn === grid || (gridIn = null, put(grid, 64, (at, n) => x.grid(at ? 0 : 1, n)) && (gridIn = grid, true));
  const believed = (answer, check) => { if (check(answer)) return answer; off = true; return null; };

  // pairs: [asset id, owner], 64 bytes each, and leaves, 32 bytes each, likewise in one array. check(hits) → whether the answer is to be believed.
  function walk({ grid, pairs, blinding, leaves, check }) {
    return run(() => {
      if (!scalar(blinding) || 32 + pairs.length + leaves.length > SIZE || !hold(grid)) return null;
      io().set(be32(blinding)); io().set(pairs, 32); io().set(leaves, 32 + pairs.length);
      const n = x.walk(pairs.length / 64, leaves.length / 32) >>> 0;
      if (n === NOT_HERE) return null;
      const out = new DataView(io().slice(0, n * 8).buffer);
      return believed(Array.from({ length: n }, (_, i) => [out.getUint32(i * 8, true), out.getUint32(i * 8 + 4, true)]), check);
    });
  }

  // owner and asset: 32 bytes each. check(ids) likewise.
  function deposits({ grid, worth, blinding, owner, asset, check }) {
    return run(() => {
      if (!scalar(blinding) || owner.length !== 32 || asset.length !== 32 || worth.length * 8 !== grid.length || worth.length > SIZE || !hold(grid)) return null;
      if (worthIn !== worth) { worthIn = null; if (!put(worth, 8, (_, n) => x.worth(n))) return null; worthIn = worth; }
      io().set(be32(blinding)); io().set(owner, 32); io().set(asset, 64);
      const n = x.deposits() >>> 0;
      return n * 8 === worth.length ? believed(io().slice(0, n * 8), check) : null;
    });
  }
  return { shared, pool, chain, decapsulate, walk, deposits, get off() { return off; } };
}

// Whether this browser has the vectors the module is made of: the smallest module with one in it.
const vectors = () => WebAssembly.validate(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11));

let made = null;
export function scanFast(checks) {
  return made ||= (async () => {
    try {
      const code = vectors() ? WASM : (await import('./vendor/tacit-scan.js')).WASM;
      const { instance } = await WebAssembly.instantiate(Uint8Array.from(atob(code), (c) => c.charCodeAt(0)), {});
      return makeScanFast(instance.exports, checks);
    } catch { return null; }
  })();
}
