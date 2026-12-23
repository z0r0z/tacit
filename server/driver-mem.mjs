// In-memory KV driver. Backs tests and dependency-free local runs; state is
// process-lifetime only. Mirrors driver-pg.mjs semantics exactly — the shim
// conformance suite (tests/server-kv-shim.test.mjs) runs against both.

import { dedupBatch } from './kv-store.mjs';

export function createMemDriver() {
  const spaces = new Map(); // ns -> Map(key -> { value: Buffer, metadata, expiresAt })
  const locks = new Map(); // ns\0key -> tail promise of that key's lock queue, process-lifetime

  const space = (ns) => {
    let m = spaces.get(ns);
    if (!m) { m = new Map(); spaces.set(ns, m); }
    return m;
  };

  const live = (row) => row && (row.expiresAt == null || row.expiresAt > Date.now());

  return {
    // Real mutual exclusion here, same technique as worker/src/kv-counter.js's withKeyLock — fine since
    // tests never run this driver as more than one process. driver-pg.mjs's version is the one that has
    // to survive two processes sharing the one thing a process-local lock can't reach: the database.
    async withLock(ns, key, fn, { expiresAt = null } = {}) {
      const lockKey = ns + '\u0000' + key;
      const prev = locks.get(lockKey) || Promise.resolve();
      const step = async () => {
        const row = space(ns).get(key);
        const value = await fn(live(row) ? row.value : null);
        space(ns).set(key, { value, metadata: null, expiresAt });
        return value;
      };
      const run = prev.then(step, step);
      const settled = run.then(() => {}, () => {});
      locks.set(lockKey, settled);
      settled.then(() => { if (locks.get(lockKey) === settled) locks.delete(lockKey); });
      return run;
    },

    async get(ns, key) {
      const row = space(ns).get(key);
      if (!row) return null;
      if (!live(row)) { space(ns).delete(key); return null; }
      return row;
    },

    async put(ns, key, value, { metadata = null, expiresAt = null } = {}) {
      await this.putMany([{ ns, key, value, metadata, expiresAt }]);
    },

    // Batched upsert; last write wins on a duplicate (ns,key) within the
    // batch, and the returned count is post-dedup — same as driver-pg.
    async putMany(rows) {
      const uniq = dedupBatch(rows);
      for (const r of uniq) {
        space(r.ns).set(r.key, { value: r.value, metadata: r.metadata ?? null, expiresAt: r.expiresAt ?? null });
      }
      return uniq.length;
    },

    async delete(ns, key) {
      return space(ns).delete(key);
    },

    async count(ns, { prefix = '' } = {}) {
      let n = 0;
      for (const [k, row] of space(ns)) {
        if (prefix && !k.startsWith(prefix)) continue;
        if (!live(row)) continue;
        n++;
      }
      return n;
    },

    async list(ns, { prefix = '', limit = 1000, after = null } = {}) {
      const m = space(ns);
      const names = [];
      for (const [k, row] of m) {
        if (!k.startsWith(prefix)) continue;
        if (after != null && k <= after) continue;
        if (!live(row)) continue;
        names.push(k);
      }
      names.sort();
      const slice = names.slice(0, limit);
      const entries = slice.map((name) => {
        const row = m.get(name);
        return { name, metadata: row.metadata, expiresAt: row.expiresAt };
      });
      return { entries, complete: slice.length === names.length };
    },

    async databaseSize() { return null; },   // memory has no disk to fill

    async sweepExpired() {
      let n = 0;
      const now = Date.now();
      for (const m of spaces.values()) {
        for (const [k, row] of m) {
          if (row.expiresAt != null && row.expiresAt <= now) { m.delete(k); n++; }
        }
      }
      return n;
    },

    async close() {},
  };
}
