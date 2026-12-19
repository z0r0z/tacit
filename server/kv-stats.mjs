// A temporary meter on the storage driver: how many reads and writes each part of the service makes, by what asked (a route, the cron tick, background work) and by the key's
// shape, so a load that the database shows but the code does not explain can be traced to its source. Off unless KV_STATS=1; with it off nothing here runs and the driver is the
// driver. It keeps counts only: never a value, and a key is cut down to its shape (an address, a hash, an id, a number becomes #) before it is counted. Nothing is exposed over
// HTTP: every KV_STATS_SECS (60) the busiest lines are logged, `[kvstats] ctx=… op=… key=… n=… rows=…`, and the counts start again.
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();
const MAX_ENTRIES = 4000;

// `/assets/ab12…/bid-intents` → `/assets/#/bid-intents`; the query string is dropped.
export function shapeOfPath(url) {
  const p = String(url || '').split('?')[0];
  return p.split('/').map((s) => maskSegment(s)).join('/').slice(0, 80);
}
// One piece of a key or path: an address, a hash, a long id, a number, an address-like word with digits in it, or an IP becomes #.
function maskSegment(s) {
  if (!s) return s;
  if (/^0x[0-9a-fA-F]+$/.test(s) || /^[0-9a-fA-F]{12,}$/.test(s) || /^\d{3,}$/.test(s) || /^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return '#';
  if (s.length > 24) return '#';
  return s.replace(/\d{4,}/g, '#');
}
export function shapeOfKey(key) {
  return String(key ?? '').split(':').slice(0, 5).map(maskSegment).join(':').slice(0, 80);
}

export function makeKvStats({ log = (m) => console.log(m), secs = 60, top = 40, now = Date.now } = {}) {
  let counts = new Map(), since = now();
  const bump = (ctx, op, key, rows = 1) => {
    const id = `${ctx}\u0000${op}\u0000${key}`;
    let e = counts.get(id);
    if (!e && counts.size >= MAX_ENTRIES) { key = '(other)'; const o = `${ctx}\u0000${op}\u0000(other)`; e = counts.get(o); if (!e) { e = { ctx, op, key, n: 0, rows: 0 }; counts.set(o, e); } }
    else if (!e) { e = { ctx, op, key, n: 0, rows: 0 }; counts.set(id, e); }
    e.n++; e.rows += rows;
  };
  const here = () => als.getStore() || '(none)';
  function flush() {
    const t = now(), took = Math.max(1, Math.round((t - since) / 1000));
    const all = [...counts.values()];
    counts = new Map(); since = t;
    let reads = 0, writes = 0;
    for (const e of all) { if (e.op === 'put' || e.op === 'delete' || e.op === 'lock') writes += e.n; else reads += e.n; }
    log(`[kvstats] ${took}s calls: reads=${reads} (${(reads / took).toFixed(1)}/s) writes=${writes} (${(writes / took).toFixed(1)}/s) shapes=${all.length}`);
    const byCtx = new Map();
    for (const e of all) byCtx.set(e.ctx, (byCtx.get(e.ctx) || 0) + e.n);
    for (const [c, n] of [...byCtx].sort((a, b) => b[1] - a[1]).slice(0, 15)) log(`[kvstats] ctx=${c} calls=${n} (${(n / took).toFixed(1)}/s)`);
    for (const e of all.sort((a, b) => b.n - a.n).slice(0, top)) log(`[kvstats] ctx=${e.ctx} op=${e.op} key=${e.key} n=${e.n}${e.rows !== e.n ? ` rows=${e.rows}` : ''}`);
  }
  return {
    // Everything the callback does, however deep and however late (a waitUntil it starts keeps the label), is counted under `label`.
    run: (label, fn) => als.run(label, fn),
    shapeOfPath,
    flush,
    snapshot: () => [...counts.values()].map((e) => ({ ...e })),
    start() { const t = setInterval(flush, secs * 1000); t.unref?.(); return t; },
    wrap(driver) {
      const o = (name) => driver[name]?.bind(driver);
      const get = o('get'), put = o('put'), putMany = o('putMany'), del = o('delete'), count = o('count'), list = o('list'), withLock = o('withLock');
      const w = Object.create(driver);
      if (get) w.get = (ns, key, ...r) => { bump(here(), 'get', `${ns}:${shapeOfKey(key)}`); return get(ns, key, ...r); };
      if (put) w.put = (ns, key, ...r) => { bump(here(), 'put', `${ns}:${shapeOfKey(key)}`); return put(ns, key, ...r); };
      if (putMany) w.putMany = (rows, ...r) => { for (const x of rows || []) bump(here(), 'put', `${x.ns}:${shapeOfKey(x.key)}`); return putMany(rows, ...r); };
      if (del) w.delete = (ns, key, ...r) => { bump(here(), 'delete', `${ns}:${shapeOfKey(key)}`); return del(ns, key, ...r); };
      if (count) w.count = (ns, opts, ...r) => { bump(here(), 'count', `${ns}:${shapeOfKey(opts?.prefix)}*`); return count(ns, opts, ...r); };
      if (list) w.list = async (ns, opts, ...r) => { const out = await list(ns, opts, ...r); bump(here(), 'list', `${ns}:${shapeOfKey(opts?.prefix)}*`, Math.max(1, out?.entries?.length ?? 1)); return out; };
      if (withLock) w.withLock = (ns, key, ...r) => { bump(here(), 'lock', `${ns}:${shapeOfKey(key)}`); return withLock(ns, key, ...r); };
      return w;
    },
  };
}

export const kvStatsFromEnv = (env = process.env) => (env.KV_STATS === '1' ? makeKvStats({ secs: Math.max(10, Number(env.KV_STATS_SECS) || 60) }) : null);
