// The boards of Q-Day (the game on /pq/). A run is the day's date as its seed plus the player's inputs, and the rules are in dapp/pq/sim.js, which
// the page and this file share: a posted run is replayed here and its score is the one the replay reaches, never a number the player sent, so a
// score on a board is one the game really gives. A name is a label, not an account: anyone can post under any name, and the best score a name has
// is kept, one per day and one overall (every day plays the same rules, so a score from one day stands fairly against another's).
//
//   GET  /qday/top?seed=YYYYMMDD     -> { seed, top: [{ n, s, w }] }        (today's best 10, or the named day's)
//   GET  /qday/alltime                -> { top: [{ n, s, w, d }] }          (the best 10 ever, one per name, the day of that run)
//   POST /qday/score  { seed, name, log }  -> { rank, allRank, score, wave, top, allTop }   (the seed must be today's or yesterday's, UTC)
import { replay, inputsOk, dayOf, MAX_STEPS } from '../../dapp/pq/sim.js';
import { withKeyLock, reserve } from './kv-counter.js';
import { ipBucket } from './ip-bucket.js';

const KEEP = 50, SHOW = 10, TTL = 14 * 86400, MAX_BODY = 1.5e6, POSTS_PER_HOUR = 20;
const dayKey = (seed) => `qday:day:${seed}`;
const ALL_KEY = 'qday:alltime:v1';
const clean = (v) => String(v ?? '').replace(/[^\w .-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
const ADDR_RE = /^0x[0-9a-f]{40}$/;
const addrOf = (v) => (typeof v === 'string' && ADDR_RE.test(v.toLowerCase()) ? v.toLowerCase() : null);
const seedOk = (seed, now) => Number.isInteger(seed) && (seed === dayOf(new Date(now)) || seed === dayOf(new Date(now - 86400e3)));
const readList = async (env, k) => { try { const v = JSON.parse((await env.REGISTRY_KV.get(k)) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const named = (list, name) => list.find((e) => e.n.toLowerCase() === name.toLowerCase());
const rankOf = (list, name) => named(list, name) && list.findIndex((e) => e.n.toLowerCase() === name.toLowerCase()) + 1;
const viewDay = (list) => list.slice(0, SHOW).map(({ n, s, w, addr }) => (addr ? { n, s, w, addr } : { n, s, w }));
const viewAll = (list) => list.slice(0, SHOW).map(({ n, s, w, d, addr }) => (addr ? { n, s, w, d, addr } : { n, s, w, d }));

// Keeps one entry per name, the best score (ties keep the earlier run), sorted best first, at most KEEP long. The address shown is always the most
// recent post's: it is only a label next to a name, not a score, so a run that does not beat the kept best still moves it to wherever the name's
// owner is posting from now, and a post with no address kept attached leaves an earlier one alone rather than taking it away.
function merged(list, entry) {
  const had = named(list, entry.n);
  if (!had) { list.push(entry); return list.sort((a, b) => b.s - a.s || a.at - b.at).slice(0, KEEP); }
  if (entry.s > had.s || (entry.s === had.s && entry.at < had.at)) { had.s = entry.s; had.w = entry.w; had.at = entry.at; if ('d' in entry) had.d = entry.d; }
  if (entry.addr) had.addr = entry.addr;
  list.sort((a, b) => b.s - a.s || a.at - b.at);
  return list.slice(0, KEEP);
}

export async function handleQday(req, env, url, cors, { now = Date.now(), ip = 'anon' } = {}) {
  const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json', ...extra } });
  if (!env.REGISTRY_KV) return json({ error: 'no kv' }, 500);
  if (url.pathname === '/qday/top' && req.method === 'GET') {
    const seed = Number(url.searchParams.get('seed')) || dayOf(new Date(now));
    return json({ seed, top: viewDay(await readList(env, dayKey(seed))) }, 200, { 'Cache-Control': 'public, max-age=10' });
  }
  if (url.pathname === '/qday/alltime' && req.method === 'GET') {
    return json({ top: viewAll(await readList(env, ALL_KEY)) }, 200, { 'Cache-Control': 'public, max-age=20' });
  }
  if (url.pathname !== '/qday/score' || req.method !== 'POST') return json({ error: 'not found' }, 404);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  const name = clean(body?.name), seed = body?.seed;
  const addr = addrOf(body?.addr);
  if (!name) return json({ error: 'a name is needed' }, 400);
  if (!seedOk(seed, now)) return json({ error: 'that day is closed' }, 400);
  if (!inputsOk(body?.log)) return json({ error: 'bad run' }, 400);
  const gate = await reserve(env.REGISTRY_KV, [{ key: `qday:rl:${ipBucket(env, ip)}:${Math.floor(now / 3600e3)}`, limit: POSTS_PER_HOUR, reason: 'too many posts, try later' }], { ttl: 3700 });
  if (!gate.ok) return json({ error: gate.reason }, 429, { 'Retry-After': '600' });
  // one replay at a time: a replay is the only costly thing here
  const S = await withKeyLock('qday:replay', async () => replay(seed, body.log));
  if (!S.over) return json({ error: 'the run did not finish' }, 400);
  if (!S.score) return json({ error: 'no score' }, 400);
  // Both boards are one key every poster that day (or ever) shares, so a plain read-then-put races: two
  // posts landing close enough together can each write back a copy that never saw the other's. withKeyLock
  // only ever stopped that within the one process handling it — no help across a redeploy's old and new
  // instance briefly running together, which is exactly how the all-time board lost rows once. withJsonLock
  // is the real lock: the database enforces it, not this process's memory.
  const mergeIn = (entry) => (list) => merged((Array.isArray(list) ? list : []).filter((e) => e && Number.isFinite(e.s)), entry);
  const top = await env.REGISTRY_KV.withJsonLock(dayKey(seed), [], mergeIn({ n: name, s: S.score, w: S.wave, at: now, addr }), { expirationTtl: TTL });
  const allTop = await env.REGISTRY_KV.withJsonLock(ALL_KEY, [], mergeIn({ n: name, s: S.score, w: S.wave, at: now, d: String(seed), addr }));
  return json({ rank: rankOf(top, name) || null, allRank: rankOf(allTop, name) || null, score: S.score, wave: S.wave, top: viewDay(top), allTop: viewAll(allTop) });
}
