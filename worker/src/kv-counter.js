// Counters that stay right when a burst of requests arrives together. The KV has no compare-and-swap, and a limiter that reads a count, compares it, and
// writes count + 1 later lets every request of a burst read the same count: fifty at once all see 0 and all go through, and the counter ends at 1. Node runs the
// worker in one process, so a promise chain per key serialises the read and the write exactly (the same mechanism as `withKvKeyLock` in index.js; counters here
// are only ever touched through this file, so they have one lock table of their own).
//
//   reserve(kv, gates, { ttl, peek })   gates: [{ key, limit, reason }]. Every counter must have room; then all of them are counted, as one step.
//                                       -> { ok: true } | { ok: false, reason }   (peek: check the limits and count nothing)
//   credit(kv, key, ttl)                count one more, from what is there now (for a limiter that checks first and counts after the work has succeeded)
//   release(kv, key, ttl)               give one back (a reserved slot whose work failed), never below zero
//
// Keys are locked in sorted order, so two calls with overlapping sets of keys cannot wait on each other.
const locks = new Map();
export function withKeyLock(key, fn) {
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const settled = run.then(() => {}, () => {});
  locks.set(key, settled);
  settled.then(() => { if (locks.get(key) === settled) locks.delete(key); });
  return run;
}

const count = (v) => { const n = Number.parseInt(v ?? '0', 10); return Number.isFinite(n) && n > 0 ? n : 0; };
const put = (kv, key, n, ttl) => kv.put(key, String(n), ttl ? { expirationTtl: ttl } : undefined);

export async function reserve(kv, gates, { ttl = 90000, peek = false } = {}) {
  const keys = [...new Set(gates.map((g) => g.key))].sort();
  const run = (i) => (i < keys.length ? withKeyLock(keys[i], () => run(i + 1)) : step());
  async function step() {
    const prior = new Map();
    for (const g of gates) {
      if (!prior.has(g.key)) prior.set(g.key, count(await kv.get(g.key)));
      if (prior.get(g.key) >= g.limit) return { ok: false, reason: g.reason };
    }
    if (!peek) for (const k of keys) await put(kv, k, prior.get(k) + 1, ttl);
    return { ok: true };
  }
  return run(0);
}

export const credit = (kv, key, ttl = 90000) => withKeyLock(key, async () => { const n = count(await kv.get(key)) + 1; await put(kv, key, n, ttl); return n; });
export const release = (kv, key, ttl = 90000) => withKeyLock(key, async () => { const n = Math.max(0, count(await kv.get(key)) - 1); await put(kv, key, n, ttl); return n; });
