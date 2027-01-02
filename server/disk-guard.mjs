// Stops anonymous writes before the database disk is full. On 2026-11-27 the Postgres behind this API filled its disk (23 million `sl:seen` rows from salt shares), PANICked,
// and every route went down with it for 38 minutes. A full disk takes everything with it, so the process watches the size of its own database and, as it nears the
// disk, refuses the writes that grow it, so reads, withdrawals and recoveries keep working while someone makes room.
//
//   soft   (DISK_SOFT_BYTES, default 20 GB, 80% of a 25 GB disk)   the routes in GROWTH are refused with a 503 and a Retry-After: the open writers that cost the service
//                                                                  nothing to lose (shares, hints, signatures, listings, uploads). Expired rows are swept at once.
//   hard   (DISK_HARD_BYTES, default 23.5 GB, 94%)                 every other anonymous write is refused too, except the routes in KEEP (the ones that move or save
//                                                                  someone's funds, and the operator's own).
//
// A request that carries one of our secrets (the relays, the prover boxes, the operator: see carriesCredential in harness.mjs) is never refused here: it is not anonymous, and it is what makes room. Reads are never
// refused. Render grows the disk by itself at about 90%, so hard sits just past that; if the disk is grown, set DISK_SOFT_BYTES and DISK_HARD_BYTES to match (the numbers are
// bytes of the database as Postgres counts it, `pg_database_size`, not of the disk). DISK_GUARD=off turns it off. The state is in /healthz (`disk`) so a monitor can watch it.
// A size that cannot be read leaves the state as it was (a database that is down is a bigger problem than this one's).

// anonymous writers whose loss costs a retry: shares, hints, signatures, listings, uploads, reports
export const GROWTH = [
  ['POST', /^\/prover\/salt\/share$/], ['POST', /^\/prover\/pool\/request$/],
  ['POST', /^\/zombi\/support$/], ['POST', /^\/(assets|amm|drops|wrappers)\/hint$/], ['POST', /^\/(amm\/swap|drops|wrappers|swap)-?hint$/],
  ['POST', /^\/ceremony\//], ['POST', /^\/pin(-[a-z-]+)?$/], ['POST', /^\/drip$/],
  ['POST', /^\/assets\/[^/]+\/(listings|listings-range|atomic-intents|preauth-sales|bid-intents|bids|attest|mints)(\/|$)/],
  ['POST', /^\/shop\/(order|listings)$/], ['POST', /^\/gas\/order$/], ['POST', /^\/profile\/pfp$/], ['POST', /^\/governance\//],
  ['POST', /^\/watchtower\//], ['POST', /^\/crossout\/relay$/], ['POST', /^\/take-presig$/], ['POST', /^\/chat$/], ['POST', /^\/chat\/link$/], ['POST', /^\/(bugs\/report|mod\/flag|metrics\/event)$/],
  ['POST', /^\/drops(\/|$)/], ['POST', /^\/airdrops?(\/|$)/], ['POST', /^\/asset-book$/],
];
// what must keep working when the disk is nearly full: funds in flight, proofs, relays, operator routes
export const KEEP = [
  /^\/bridge\/recover/, /^\/confidential\//, /^\/reflection\//, /^\/prover\/(pool\/(result|submit|lease|hold)|community\/|result|claim|jobs|upload|board|rollup)/,
  /^\/prover-heartbeat$/, /^\/chain\//, /^\/holdings$/, /^\/outpoints\/classify$/, /^\/oracle\//, /^\/discord\//, /^\/pr-agent\//, /^\/admin\//, /^\/nudger\//,
  /^\/chat\/(mod|revoke|here)$/, /^\/(scan|rescan|recount-pool)$/, /^\/gas\/done$/, /^\/shop\/done$/, /^\/sealed/, /^\/nodes\//,
];
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// The path the worker will route on: its Request is built as `${proto}://${host}${url}` (server/harness.mjs), and the URL parser resolves `..`, `.`, `%2e%2e` and a backslash
// before the worker reads the pathname. Classifying the raw string let `/chain/../prover/salt/share` pass as a kept route while the worker served the growth route.
const pathOf = (url) => {
  const s = String(url);
  try { return new URL('http://x' + s).pathname; } catch { const i = s.search(/[?#]/); return i < 0 ? s : s.slice(0, i); }
};

// 'growth' | 'keep' | 'other' for a request
export function classify(method, url) {
  const m = String(method).toUpperCase(), p = pathOf(url);
  if (!WRITES.has(m)) return 'read';
  if (GROWTH.some(([gm, re]) => gm === m && re.test(p))) return 'growth';
  if (KEEP.some((re) => re.test(p))) return 'keep';
  return 'other';
}

export function makeDiskGuard({ env = {}, size = async () => null, sweep = async () => 0, now = () => Date.now(), every = null, log = (m) => console.log(m) } = {}) {
  const off = String(env.DISK_GUARD || '').toLowerCase() === 'off';
  const num = (k, d) => { const v = Number(env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
  const soft = num('DISK_SOFT_BYTES', 20e9), hard = Math.max(soft, num('DISK_HARD_BYTES', 23.5e9)), period = every ?? (env.DISK_CHECK_MS !== undefined && Number(env.DISK_CHECK_MS) === 0 ? 0 : num('DISK_CHECK_MS', 60_000));   // 0: no timer (a test looks by hand)
  let state = 'ok', bytes = null, at = 0, timer = null, inflight = null;
  // the state for a size, leaving a level only when 3% below its line (so a size that hovers on it does not flap)
  function next(b, from) {
    const h = from === 'hard' ? hard * 0.97 : hard, s = from !== 'ok' ? soft * 0.97 : soft;
    return b >= h ? 'hard' : b >= s ? 'soft' : 'ok';
  }
  // one look at a time; one asked for while another is under way gets that one's answer
  function look() {
    if (off) return Promise.resolve(state);
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const b = await size();
        if (Number.isFinite(b)) {
          bytes = b; at = now();
          const was = state; state = next(b, was);
          if (state !== was) log(`[disk-guard] database ${(b / 1e9).toFixed(2)} GB: ${was} -> ${state} (soft ${(soft / 1e9).toFixed(1)}, hard ${(hard / 1e9).toFixed(1)} GB)`);
          if (state !== 'ok') { const n = await sweep().catch(() => 0); if (n > 0) log(`[disk-guard] swept ${n} expired rows`); }
        }
      } catch (e) { log(`[disk-guard] could not read the database size: ${(e && e.message) || e}`); }
      return state;
    })().finally(() => { inflight = null; });
    return inflight;
  }
  if (!off && period > 0) { timer = setInterval(look, period); timer.unref?.(); look(); }

  // null: go on; else { status, retryAfter } to answer with
  function check(method, url, { authed = false } = {}) {
    if (off || state === 'ok' || authed) return null;
    const kind = classify(method, url);
    if (kind === 'read' || kind === 'keep') return null;
    if (kind === 'growth' || state === 'hard') return { status: 503, retryAfter: 300, state };
    return null;
  }
  return { check, look, stop() { if (timer) clearInterval(timer); }, snapshot: () => ({ state, gb: bytes == null ? null : Math.round(bytes / 1e7) / 100, softGb: soft / 1e9, hardGb: hard / 1e9, ageSec: at ? Math.round((now() - at) / 1000) : null }), get state() { return state; } };
}
