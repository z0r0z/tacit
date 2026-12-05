// The daily board of Q-Day (the game on /pq/). A run is the day's date as its seed plus the player's inputs, and the rules are in dapp/pq/sim.js, which the
// page and this file share: a posted run is replayed here and its score is the one the replay reaches, never a number the player sent, so a score on the
// board is one the game really gives. A name is a label, not an account: anyone can post under any name, and the best score a name has today is kept.
//
//   GET  /qday/top?seed=YYYYMMDD     -> { seed, top: [{ n, s, w }] }  (the best 10; the day's seed, today's by default)
//   POST /qday/score  { seed, name, log }  -> { rank, score, wave, top }   (the seed must be today's or yesterday's, UTC)
import { replay, inputsOk, dayOf, MAX_STEPS } from '../../dapp/pq/sim.js';
import { withKeyLock, reserve } from './kv-counter.js';
import { ipBucket } from './ip-bucket.js';

const KEEP = 50, SHOW = 10, TTL = 14 * 86400, MAX_BODY = 1.5e6, POSTS_PER_HOUR = 20;
const key = (seed) => `qday:day:${seed}`;
const clean = (v) => String(v ?? '').replace(/[^\w .-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16);
const seedOk = (seed, now) => Number.isInteger(seed) && (seed === dayOf(new Date(now)) || seed === dayOf(new Date(now - 86400e3)));
const read = async (env, seed) => { try { const v = JSON.parse((await env.REGISTRY_KV.get(key(seed))) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const view = (list) => list.slice(0, SHOW).map(({ n, s, w }) => ({ n, s, w }));

export async function handleQday(req, env, url, cors, { now = Date.now(), ip = 'anon' } = {}) {
  const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json', ...extra } });
  if (!env.REGISTRY_KV) return json({ error: 'no kv' }, 500);
  if (url.pathname === '/qday/top' && req.method === 'GET') {
    const seed = Number(url.searchParams.get('seed')) || dayOf(new Date(now));
    return json({ seed, top: view(await read(env, seed)) }, 200, { 'Cache-Control': 'public, max-age=10' });
  }
  if (url.pathname !== '/qday/score' || req.method !== 'POST') return json({ error: 'not found' }, 404);
  const text = await req.text();
  if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  const name = clean(body?.name), seed = body?.seed;
  if (!name) return json({ error: 'a name is needed' }, 400);
  if (!seedOk(seed, now)) return json({ error: 'that day is closed' }, 400);
  if (!inputsOk(body?.log)) return json({ error: 'bad run' }, 400);
  const gate = await reserve(env.REGISTRY_KV, [{ key: `qday:rl:${ipBucket(env, ip)}:${Math.floor(now / 3600e3)}`, limit: POSTS_PER_HOUR, reason: 'too many posts, try later' }], { ttl: 3700 });
  if (!gate.ok) return json({ error: gate.reason }, 429, { 'Retry-After': '600' });
  // one replay at a time: a replay is the only costly thing here
  const S = await withKeyLock('qday:replay', async () => replay(seed, body.log));
  if (!S.over) return json({ error: 'the run did not finish' }, 400);
  if (!S.score) return json({ error: 'no score' }, 400);
  const top = await withKeyLock(key(seed), async () => {
    const list = (await read(env, seed)).filter((e) => e && Number.isFinite(e.s));
    const had = list.find((e) => e.n.toLowerCase() === name.toLowerCase());
    if (!had) list.push({ n: name, s: S.score, w: S.wave, at: now });
    else if (S.score > had.s) Object.assign(had, { s: S.score, w: S.wave, at: now });
    list.sort((a, b) => b.s - a.s || a.at - b.at);
    const kept = list.slice(0, KEEP);
    await env.REGISTRY_KV.put(key(seed), JSON.stringify(kept), { expirationTtl: TTL });
    return kept;
  });
  const rank = top.findIndex((e) => e.n.toLowerCase() === name.toLowerCase()) + 1;
  return json({ rank: rank || null, score: S.score, wave: S.wave, top: view(top) });
}
