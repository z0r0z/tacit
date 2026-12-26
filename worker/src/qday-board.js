// The boards of Q-Day (the game on /pq/). A run is the day's date as its seed plus the player's inputs, and the rules are in dapp/pq/sim.js, which
// the page and this file share: a posted run is replayed here and its score is the one the replay reaches, never a number the player sent, so a
// score on a board is one the game really gives. A name is a label, not an account: anyone can post under any name, and the best score a name has
// is kept, one per day and one overall (every day plays the same rules, so a score from one day stands fairly against another's).
//
//   GET  /qday/top?seed=YYYYMMDD[&limit=N]  -> { seed, total, top: [{ n, s, w }] }   (the day's best N, 10 unless asked, 200 at most)
//   GET  /qday/alltime[?limit=N]            -> { total, top: [{ n, s, w, d }] }      (the best N ever, one per name, the day of that run)
//   POST /qday/score  { seed, name, log[, limit] } -> { rank, allRank, score, wave, total, allTotal, top, allTop }   (the seed must be today's or yesterday's, UTC)
//
// What keeps a board honest, beyond the replay: a run can be posted once, under one name (the same recorded run cannot fill the board under twenty
// names); replays run one at a time, a slice at a time, and a post that would wait behind too many is told to come back; the posts one address
// may send an hour are capped; and a name is a short plain label, not an offensive one or one that speaks for the team.
import { replayer, inputsOk, dayOf } from '../../dapp/pq/sim.js';
import { withKeyLock, reserve } from './kv-counter.js';
import { ipBucket } from './ip-bucket.js';

const KEEP = 200, SHOW = 10, TTL = 14 * 86400, MAX_BODY = 1.5e6, POSTS_PER_HOUR = 40, RUN_TTL = 3 * 86400;
const SLICE = 3000, MAX_WAITING = 8;
const dayKey = (seed) => `qday:day:${seed}`;
const ALL_KEY = 'qday:alltime:v1';
const clean = (v) => String(v ?? '').replace(/[^\w .-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
const ADDR_RE = /^0x[0-9a-f]{40}$/;
const addrOf = (v) => (typeof v === 'string' && ADDR_RE.test(v.toLowerCase()) ? v.toLowerCase() : null);
const seedOk = (seed, now) => Number.isInteger(seed) && (seed === dayOf(new Date(now)) || seed === dayOf(new Date(now - 86400e3)));
const readList = async (env, k) => { try { const v = JSON.parse((await env.REGISTRY_KV.get(k)) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const named = (list, name) => list.find((e) => e.n.toLowerCase() === name.toLowerCase());
const rankOf = (list, name) => named(list, name) && list.findIndex((e) => e.n.toLowerCase() === name.toLowerCase()) + 1;
const want = (v) => { const n = Math.floor(Number(v)); return n >= 1 ? Math.min(n, KEEP) : SHOW; };
const viewDay = (list, n = SHOW) => list.slice(0, n).map(({ n, s, w, addr }) => (addr ? { n, s, w, addr } : { n, s, w }));
const viewAll = (list, n = SHOW) => list.slice(0, n).map(({ n, s, w, d, addr }) => (addr ? { n, s, w, d, addr } : { n, s, w, d }));

// Names that a board should not carry. A name is folded the way a person would read it (look-alike digits and symbols, no spaces or dots) and a few
// stems that are never a harmless word are refused wherever they appear; a name that would pass for the team (no dot: a real .wei name is somebody's
// own) is refused whole. The list is short on purpose: it stops the plainly offensive, it is not a moderation system.
const FOLD = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
const fold = (s) => String(s).toLowerCase().replace(/[01345 7@$!]/g, (c) => FOLD[c] || c).replace(/[^a-z]/g, '');
const BAD = ['nigg', 'fagg', 'retard', 'kike', 'chink', 'tranny', 'hitler', 'kkk', 'whitepower', 'cunt', 'rapist', 'molest'];
const TEAM = ['tacit', 'tacitfinance', 'admin', 'administrator', 'moderator', 'support', 'official'];
export const nameOk = (name) => { const f = fold(name); return f.length > 0 && !BAD.some((b) => f.includes(b)) && (name.includes('.') || !TEAM.includes(f)); };

// Keeps one entry per name, the best score (ties keep the earlier run), sorted best first, at most KEEP long. The address shown is the one posted with
// the kept best run or a better one: a name is not an account, so another run that only ties it cannot move it, and a post with no address leaves an earlier one alone.
function merged(list, entry) {
  const had = named(list, entry.n);
  if (!had) { list.push(entry); return list.sort((a, b) => b.s - a.s || a.at - b.at).slice(0, KEEP); }
  // the address moves with a better score, with the same run posted again, or onto a name that has none
  const takesAddr = entry.s > had.s || (entry.s === had.s && (!had.addr || entry.at === had.at));
  if (entry.s > had.s || (entry.s === had.s && entry.at < had.at)) { had.s = entry.s; had.w = entry.w; had.at = entry.at; if ('d' in entry) had.d = entry.d; }
  if (entry.addr && takesAddr) had.addr = entry.addr;
  list.sort((a, b) => b.s - a.s || a.at - b.at);
  return list.slice(0, KEEP);
}

// The run as the game sees it: what the sim does not read is left out, so two recordings of one run that differ only in what the sim never looks at
// (an input repeated, two inputs on one step where the later wins, an aim while a direction key is held, anything after the run's last step) are the same run.
function canonical(log, steps) {
  const out = []; let cur = '0,-1,0';
  for (let i = 0; i < log.length; i++) {
    const [t, dir, aim, fire] = log[i];
    if (t >= steps) break;
    if (i + 1 < log.length && log[i + 1][0] === t) continue;
    const eff = dir ? `${dir},-1,${fire}` : `0,${aim},${fire}`;
    if (eff !== cur) { cur = eff; out.push(`${t},${eff}`); }
  }
  return out.join(';');
}
const sha256 = async (s) => [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

// A replay is the one costly thing here, so they go one at a time (also across posts handled by this process), each a slice of steps then back to the
// event loop so a long run never holds the process for the others, and only so many wait: past that, the post is told to come back.
let waiting = 0;
async function playRun(seed, log) {
  if (waiting >= MAX_WAITING) return null;
  waiting++;
  try {
    return await withKeyLock('qday:replay', async () => {
      const r = replayer(seed, log);
      while (r.advance(SLICE)) await new Promise((done) => setTimeout(done, 0));
      return r.S;
    });
  } finally { waiting--; }
}

export async function handleQday(req, env, url, cors, { now = Date.now(), ip = 'anon' } = {}) {
  const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json', ...extra } });
  if (!env.REGISTRY_KV) return json({ error: 'no kv' }, 500);
  if (url.pathname === '/qday/top' && req.method === 'GET') {
    const seed = Number(url.searchParams.get('seed')) || dayOf(new Date(now)), list = await readList(env, dayKey(seed));
    return json({ seed, total: list.length, top: viewDay(list, want(url.searchParams.get('limit'))) }, 200, { 'Cache-Control': 'public, max-age=10' });
  }
  if (url.pathname === '/qday/alltime' && req.method === 'GET') {
    const list = await readList(env, ALL_KEY);
    return json({ total: list.length, top: viewAll(list, want(url.searchParams.get('limit'))) }, 200, { 'Cache-Control': 'public, max-age=20' });
  }
  if (url.pathname !== '/qday/score' || req.method !== 'POST') return json({ error: 'not found' }, 404);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  const name = clean(body?.name), seed = body?.seed;
  const addr = addrOf(body?.addr), show = want(body?.limit);
  if (!name) return json({ error: 'a name is needed' }, 400);
  if (!nameOk(name)) return json({ error: 'pick another name' }, 400);
  if (!seedOk(seed, now)) return json({ error: 'that day is closed' }, 400);
  if (!inputsOk(body?.log)) return json({ error: 'bad run' }, 400);
  const gate = await reserve(env.REGISTRY_KV, [{ key: `qday:rl:${ipBucket(env, ip)}:${Math.floor(now / 3600e3)}`, limit: POSTS_PER_HOUR, reason: 'too many posts, try later' }], { ttl: 3700 });
  if (!gate.ok) return json({ error: gate.reason }, 429, { 'Retry-After': '600' });
  const S = await playRun(seed, body.log);
  if (!S) return json({ error: 'busy, try again in a moment' }, 503, { 'Retry-After': '5' });
  if (!S.over) return json({ error: 'the run did not finish' }, 400);
  if (!S.score) return json({ error: 'no score' }, 400);
  // One run, one name: the first post of a run claims it, and the same run under another name is refused. The claim is taken under the database's
  // lock (two posts of one run at once cannot both win it); the same name posting its own run again just gets the board back.
  const mine = { n: name, s: S.score, at: now };
  const claim = await env.REGISTRY_KV.withJsonLock(`qday:run:${await sha256(`${seed}|${canonical(body.log, S.steps)}`)}`, null, (cur) => cur || mine, { expirationTtl: RUN_TTL });
  if (claim.n.toLowerCase() !== name.toLowerCase()) return json({ error: 'that run was already posted' }, 409);
  // Both boards are one key every poster that day (or ever) shares, so a plain read-then-put races: two
  // posts landing close enough together can each write back a copy that never saw the other's. withKeyLock
  // only ever stopped that within the one process handling it — no help across a redeploy's old and new
  // instance briefly running together, which is exactly how the all-time board lost rows once. withJsonLock
  // is the real lock: the database enforces it, not this process's memory.
  const mergeIn = (entry) => (list) => merged((Array.isArray(list) ? list : []).filter((e) => e && Number.isFinite(e.s)), { ...entry });
  const top = await env.REGISTRY_KV.withJsonLock(dayKey(seed), [], mergeIn({ n: name, s: S.score, w: S.wave, at: claim.at, addr }), { expirationTtl: TTL });
  const allTop = await env.REGISTRY_KV.withJsonLock(ALL_KEY, [], mergeIn({ n: name, s: S.score, w: S.wave, at: claim.at, d: String(seed), addr }));
  return json({ rank: rankOf(top, name) || null, allRank: rankOf(allTop, name) || null, score: S.score, wave: S.wave, total: top.length, allTotal: allTop.length, top: viewDay(top, show), allTop: viewAll(allTop, show) });
}
