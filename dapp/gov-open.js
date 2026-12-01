// Which governance votes are open, kept in the browser for the dot on $TAC (chrome.js reads these two keys and asks for nothing itself).
//   GOV_OPEN  { at, open: [{ id, ends }] }   the proposals still taking votes, as last read (ends: voting_ends_at, in seconds)
//   GOV_SEEN  [id, …]                         the ones the Govern page has listed or opened in this browser
// The Govern page writes both as it reads its list; any other page that already talks to the API may call refreshOpen, which asks at most
// once in EVERY, whether or not it got an answer (a proposal is open for days: the dot can be a few hours late, and the list is not a cheap
// read for the API). A write tells the page it happened on ('tacit:votes'); other tabs hear it through the storage event.
// A browser may refuse a page its storage (cookies blocked, a sandboxed frame): reading `localStorage` itself throws there. Nothing here may
// throw for that, since the Govern page calls this on its way to showing its list: with no storage there is simply no dot.
export const GOV_OPEN = 'tacit-gov-open-v1', GOV_SEEN = 'tacit-gov-seen-v1';
const EVERY = 6 * 3600e3, SEEN_MAX = 200;
const storage = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const read = (mem, k) => { try { return JSON.parse(mem.getItem(k)); } catch { return null; } };
const write = (mem, k, v) => { try { mem.setItem(k, JSON.stringify(v)); } catch { } };
const tell = () => { try { document.dispatchEvent(new Event('tacit:votes')); } catch { } };

// the open ones of a list of proposals
export const openOf = (list, now = Date.now()) => (Array.isArray(list) ? list : [])
  .filter((p) => p && typeof p.id === 'string' && p.status === 'active' && Number(p.voting_ends_at) * 1000 > now)
  .map((p) => ({ id: p.id, ends: Number(p.voting_ends_at) }));

export function keepOpen(list, { mem = storage(), now = Date.now() } = {}) {
  if (!mem) return;
  write(mem, GOV_OPEN, { at: now, open: openOf(list, now) });
  tell();
}
export function markSeen(ids, { mem = storage() } = {}) {
  if (!mem) return;
  const had = read(mem, GOV_SEEN), all = [...new Set([...(Array.isArray(had) ? had : []), ...(ids || []).map(String)])];
  if (Array.isArray(had) && all.length === had.length) return;
  write(mem, GOV_SEEN, all.slice(-SEEN_MAX));
  tell();
}
// how many open votes this browser has not shown (what chrome.js counts)
export function unseen({ mem = storage(), now = Date.now() } = {}) {
  if (!mem) return 0;
  const had = read(mem, GOV_SEEN), open = read(mem, GOV_OPEN)?.open, seen = new Set(Array.isArray(had) ? had : []);
  return (Array.isArray(open) ? open : []).filter((p) => p && Number(p.ends) * 1000 > now && !seen.has(p.id)).length;
}
// for a page that is not the Govern page: read the list once in a while. true when it asked and kept an answer.
export async function refreshOpen({ api, network = 'mainnet', mem = storage(), fetchImpl = fetch, now = Date.now() } = {}) {
  if (!mem) return false;
  const had = read(mem, GOV_OPEN);
  if (had && now - Math.max(Number(had.at) || 0, Number(had.tried) || 0) < EVERY) return false;
  // said before the ask, so a read that fails or never answers is not made again by the next page load
  write(mem, GOV_OPEN, { at: Number(had?.at) || 0, open: Array.isArray(had?.open) ? had.open : [], tried: now });
  const r = await fetchImpl(`${api}/governance/proposals?status=active&network=${network}`, { signal: AbortSignal.timeout(15e3) });
  if (!r.ok) return false;
  keepOpen((await r.json()).proposals, { mem, now });
  return true;
}
