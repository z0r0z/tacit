// What /starfish keeps between visits: one record per landed height deeper than SAFE Ethereum blocks (its landing, its checked lists, its time, its gas), and
// the chain state it last drew. They live in IndexedDB. localStorage holds about 5 MB for all of tacit.finance, which a year of blocks (about 2 KB each, ~28 a
// day) would pass four times over, so the tracker used to keep only its newest 600 blocks there and read every older one again on each visit, and wrote its
// whole store again every round. Here each round writes only the records that changed, and nothing caps the history.
// A browser without IndexedDB, or one where it will not open, keeps the old localStorage store (newest LS_KEEP blocks). A store kept there by an earlier
// version is read once, written to IndexedDB, and then removed from localStorage.

const DB_NAME = 'starfish', DB_VERSION = 1, ROWS = 'rows', META = 'meta';
export const LS_KEEP = 600;

const toJson = (x) => JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? { $b: v.toString() } : v));
const fromJson = (t) => JSON.parse(t, (_, v) => (v && typeof v === 'object' && typeof v.$b === 'string' && Object.keys(v).length === 1 ? BigInt(v.$b) : v));
export { toJson, fromJson };

// The records a round should write: every landed height at or under `safe` whose record holds something the last write did not (`saved`: height -> sig).
// A deep block's landing, lists, time and gas never change once read, so what a record holds is all that can make it differ.
export function changedRows({ landed, published, times, gas }, safe, saved) {
  const out = [];
  for (const l of landed.values()) {
    if (!(l.block <= safe)) continue;
    const p = published.get(l.height) || null, t = times.get(l.block) ?? null, g = gas.get(l.tx) ?? null;
    const sig = `${p ? 1 : 0}${t == null ? 0 : 1}${g == null ? 0 : 1}`;
    if (saved.get(l.height) !== sig) out.push({ h: l.height, sig, rec: { l, p, t, g } });
  }
  return out;
}

// The old localStorage shape { start, safe, landed, published, times, gas, state }, to and from records.
export function fromLocal(k) {
  if (!k || !Array.isArray(k.landed)) return null;
  const pub = new Map((k.published || []).map((p) => [p.height, p])), times = new Map(k.times || []), gas = new Map(k.gas || []);
  return { start: k.start, safe: k.safe, state: k.state || null, recs: k.landed.map((l) => ({ l, p: pub.get(l.height) || null, t: times.get(l.block) ?? null, g: gas.get(l.tx) ?? null })) };
}
export function toLocal({ landed, published, times, gas }, start, safe, state, keep = LS_KEEP) {
  const ls = [...landed.values()].filter((l) => l.block <= safe), ok = new Set(ls.map((l) => l.height));
  const pub = [...published.values()].filter((p) => ok.has(p.height)).sort((a, b) => b.height - a.height).slice(0, keep);
  const blocks = new Set(ls.map((l) => l.block)), txs = new Set(ls.map((l) => l.tx));
  return { start, safe, landed: ls, published: pub, times: [...times].filter(([b]) => blocks.has(b)), gas: [...gas].filter(([tx]) => txs.has(tx)), state };
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const done = (tx) => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error('aborted')); });
const TIMEOUT = Symbol('timeout');
const within = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(TIMEOUT), ms))]);

// { load(): { start, safe, state, recs: [{ l, p, t, g }] } | null, save(S, safe, state) }. load runs once, before the first save.
export function openStore(chain, start, { idb = globalThis.indexedDB, ls = (() => { try { return globalThis.localStorage; } catch { return null; } })(), timeoutMs = 2500 } = {}) {
  const LS_KEY = 'sft:v2:' + chain, saved = new Map();
  let mode = idb ? 'idb' : 'ls', db = null, lsLeft = false;
  const lsRead = () => { try { return fromLocal(fromJson(ls.getItem(LS_KEY) || 'null')); } catch { return null; } };
  const lsDrop = () => { try { ls.removeItem(LS_KEY); lsLeft = false; } catch {} };
  const open = () => (db ??= new Promise((resolve, reject) => {
    const q = idb.open(DB_NAME, DB_VERSION);
    q.onupgradeneeded = () => { const d = q.result; if (!d.objectStoreNames.contains(ROWS)) d.createObjectStore(ROWS); if (!d.objectStoreNames.contains(META)) d.createObjectStore(META); };
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
    q.onblocked = () => reject(new Error('blocked'));
  }));
  const range = () => IDBKeyRange.bound([chain, 0], [chain, Number.MAX_SAFE_INTEGER]);
  async function idbLoad() {
    const d = await open(), tx = d.transaction([ROWS, META], 'readonly');
    const [meta, rows] = await Promise.all([req(tx.objectStore(META).get(chain)), req(tx.objectStore(ROWS).getAll(range()))]);
    if (meta == null) return null;
    const m = fromJson(meta), recs = rows.map(fromJson);
    for (const { l, p, t, g } of recs) saved.set(l.height, `${p ? 1 : 0}${t == null ? 0 : 1}${g == null ? 0 : 1}`);
    return { start: m.start, safe: m.safe, state: m.state || null, recs };
  }
  return {
    get mode() { return mode; },
    async load() {
      try { lsLeft = !!ls && ls.getItem(LS_KEY) != null; } catch { lsLeft = false; }
      if (mode === 'idb') {
        try {
          const k = await within(idbLoad(), timeoutMs);
          if (k) { if (lsLeft) lsDrop(); return k; }
          return lsLeft ? lsRead() : null;          // an earlier version's store: read once here, written to IndexedDB by the first save
        } catch (e) {
          if (e === TIMEOUT) return null;           // slow to open: this visit reads the chain afresh, and saves go to IndexedDB once it opens
          mode = 'ls'; db = null;                    // no IndexedDB here (private windows in some browsers): the localStorage store, as before
        }
      }
      return ls ? lsRead() : null;
    },
    save(S, safe, state) {
      safe = Math.max(start - 1, safe);
      if (mode === 'ls') { try { ls.setItem(LS_KEY, toJson(toLocal(S, start, safe, state))); } catch {} return Promise.resolve(); }
      const rows = changedRows(S, safe, saved);
      for (const r of rows) saved.set(r.h, r.sig);   // marked now so the next round does not write them again while this write is under way
      return open().then((d) => {
        const tx = d.transaction([ROWS, META], 'readwrite'), rs = tx.objectStore(ROWS);
        for (const r of rows) rs.put(toJson(r.rec), [chain, r.h]);
        tx.objectStore(META).put(toJson({ start, safe, state }), chain);
        return done(tx);
      }).then(() => { if (lsLeft) lsDrop(); }, () => { for (const r of rows) if (saved.get(r.h) === r.sig) saved.delete(r.h); });
    },
  };
}
