// Leaders: the nodes a spend is sent to. The list is the user's (add, remove, switch on); suggestions come from the registry and from the seats'
// own `Endpoint` announcements. Nothing is contacted until a leader is switched on or its Check is pressed.
export const HOUSE = Object.freeze({ url: 'https://api.tacit.finance/v2-beta', name: 'House leader' });
// the page's policy lets it reach http://localhost and http://127.0.0.1 only (a browser takes no IPv6 literal there), so http://[::1] is refused here
const isLocal = (h) => ['localhost', '127.0.0.1'].includes(h);
export const goodLeader = (u) => { try { const x = new URL(u); return !x.username && !x.password && !!x.hostname && (x.protocol === 'https:' || (x.protocol === 'http:' && isLocal(x.hostname))); } catch { return false; } };
// An address the user did not type (the registry, a seat's announcement) must be a public https host: never this machine or its local network.
const PRIVATE_HOST = /^(localhost|.*\.local|.*\.localhost|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|\[.*\])$/i;
export const publicLeader = (u) => { try { const x = new URL(u); return goodLeader(u) && x.protocol === 'https:' && !PRIVATE_HOST.test(x.hostname) && x.hostname.includes('.'); } catch { return false; } };
// Why an address typed in is refused, or '' when it is taken.
export function leaderRefusal(u, have = []) {
  if (!u) return 'Type a leader address first.';
  let x; try { x = new URL(u); } catch { return `"${u.slice(0, 60)}" is not a web address. A leader address looks like https://leader.example/v2-beta.`; }
  if (x.protocol !== 'https:' && !(x.protocol === 'http:' && isLocal(x.hostname))) return `A leader address must start with https:// (http:// only for this computer, localhost). "${x.protocol}" is refused.`;
  if (!x.hostname || x.username || x.password) return 'That address has no host name, or carries a user name or password.';
  if (have.includes(u)) return 'That leader is already in your list.';
  return '';
}
export const cleanLeaders = (xs) => {
  const seen = new Set(), out = [];
  for (const x of Array.isArray(xs) ? xs : []) {
    const url = String(x?.url || '').trim().replace(/\/+$/, '');
    if (!goodLeader(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ url, name: String(x?.name || new URL(url).host).slice(0, 40), on: x?.on === true });
  }
  return out;
};
const get = async (url, path, fetcher, ms = 7000) => {
  const res = await fetcher(url + path, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`http ${res.status}`);
  return res.json();
};
// Online or not, its height, how many spends wait, and what it charges now (its /fee, in value units per asset).
// (`fetcher`: how a leader is reached; the page's own reaches the house leader over the private route)
export async function probe(url, fetcher = (...a) => fetch(...a)) {
  const t0 = Date.now();
  const [s, f] = await Promise.allSettled([get(url, '/state', fetcher), get(url, '/fee', fetcher)]);
  const count = (x) => (Number.isSafeInteger(x) && x >= 0 ? x : null);
  const state = s.status === 'fulfilled' && s.value && typeof s.value === 'object' && count(s.value.height) != null ? s.value : null;
  const fee = f.status === 'fulfilled' && Array.isArray(f.value?.assets) && f.value.assets.every((a) => a && typeof a.name === 'string' && /^\d{1,30}$/.test(String(a.fee)) && /^\d{1,30}$/.test(String(a.depositFee))) ? f.value : null;
  const answered = s.status === 'fulfilled' || f.status === 'fulfilled';
  return { online: !!state, starfish: !!state, ms: Date.now() - t0, height: count(state?.height), pending: count(state?.pending), fee,
    error: state ? '' : answered ? 'not a Starfish leader: its answer has no block height' : String(s.reason?.message || f.reason?.message || 'no answer').slice(0, 80) };
}

// A spend goes to every leader that is on, and the first good answer is the wallet's. The same signed bytes go to each: a leader that already holds it,
// or refuses it, changes nothing for the others. Reads (fees, receipts, the pending list, addresses) take the first good answer, and fall through to the
// next leader on an error status as well as on no answer. Every request gives up after ROUTE_TIMEOUT_MS, so one leader that hangs holds nothing up.
export const ROUTE_TIMEOUT_MS = 15_000;
const transient = (r) => r.status >= 500 || r.status === 429;
export function makeRouter({ onLeaders, timeoutMs = ROUTE_TIMEOUT_MS, fetcher = (...a) => fetch(...a) }) {
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const limit = (init) => { const t = AbortSignal.timeout(timeoutMs); return init.signal && AbortSignal.any ? AbortSignal.any([init.signal, t]) : t; };
  // an answer's body is read as it arrives, within its own time limit: a reply kept while a slower leader is waited for could no longer be read once that limit passed
  const call = async (l, rel, init) => { const r = await fetcher(l.url + rel, { ...init, signal: limit(init) }); return new Response([101, 204, 205, 304].includes(r.status) ? null : await r.arrayBuffer(), { status: r.status, headers: r.headers }); };
  // the first answer `good` picks out of those still coming, or null when none is
  const firstOf = (asked, good) => new Promise((resolve) => { let left = asked.length; const miss = () => { if (--left === 0) resolve(null); }; for (const p of asked) p.then((x) => (good(x) ? resolve(x) : miss()), miss); });
  const statusOf = async (r) => { try { return (await r.clone().json())?.status; } catch { return null; } };
  // a spend is taken only when the leader names its id: a 200 without one took nothing
  const took = async (r) => { if (!r.ok) return false; try { const id = (await r.clone().json())?.id; return typeof id === 'string' ? id.length > 0 : id != null; } catch { return false; } };
  return async function route(rel, init = {}) {
    const on = onLeaders();
    if (!on.length) throw Object.assign(new Error('No leader is on. Turn one on in Settings → Leaders to send. Reading the chain and posting a spend yourself work without one.'), { noLeader: true });
    const path = rel.split('?')[0], post = String(init.method || 'GET').toUpperCase() === 'POST';
    // a JSON body is sent as text/plain, as the main site sends it: a content type a browser does not preflight, since leaders answer no
    // OPTIONS request (a preflighted POST fails before it is sent). The leader reads the body as JSON either way.
    if (post) init = { ...init, headers: { ...Object.fromEntries(new Headers(init.headers || {})), 'content-type': 'text/plain;charset=UTF-8' } };
    // an address published goes to every leader that is on: a payer's wallet asks its own leader for it
    if (post && path === '/address' && on.length > 1) {
      const asked = on.map((l) => call(l, rel, init).catch(() => null));
      Promise.all(asked).then((all) => { try { globalThis.dispatchEvent?.(new CustomEvent('tacit:v2-published', { detail: { taken: all.filter((r) => r?.ok).length, of: on.length } })); } catch { /* no events here */ } });
      // taken by one is published: the others are still asked, and none that hangs holds the answer back
      const good = (await firstOf(asked, (r) => r?.ok)) || (await Promise.all(asked)).find(Boolean);
      if (good) return good;
      throw new Error('No leader answered.');
    }
    if (post && (path === '/spend' || path === '/forced') && on.length > 1) {
      // every leader is asked at once with the same bytes, and the first to take the spend is the wallet's answer at once: a slow leader does not hold it up (it is given up
      // on at the timeout, and its answer is still counted). `tacit:v2-post` then says how many took it, for the card.
      const asked = on.map((l) => call(l, rel, init).then(async (r) => ({ r, took: await took(r) }), () => null));
      const counted = Promise.all(asked).then((all) => { try { globalThis.dispatchEvent?.(new CustomEvent('tacit:v2-post', { detail: { path, taken: all.filter((x) => x?.took).length, of: on.length } })); } catch { /* no events here */ } return all; });
      const first = await firstOf(asked, (x) => x?.took);
      if (first) return first.r;
      // none took it: a leader that is starting (it will be asked again) over one that refused
      const all = (await counted).filter(Boolean).map((x) => x.r);
      const good = all.find(transient) || all[0];
      if (good) return good;
      throw new Error('No leader answered.');
    }
    // a receipt: one leader's "refused" does not hide another that holds the spend
    const receipt = path.startsWith('/receipt/');
    let last = null, refused = null, down = null, silent = false;
    for (const l of on) {
      let r;
      // no answer: the next leader that is on (`routeDown`: the house leader was not asked, since its private route carried nothing; said below when no other leader answers)
      try { r = await call(l, rel, init); } catch (e) { silent = true; if (e?.routeDown) down = e; continue; }
      if (!r.ok) { silent ||= transient(r); last = r; continue; }
      if (receipt && on.length > 1 && (await statusOf(r)) === 'refused') { refused ||= r; continue; }
      return r;
    }
    // a receipt one leader does not have, with another that did not answer: that other may hold the spend, so "not here" is not the answer
    if (receipt && silent && !refused && last && !transient(last)) last = null;
    return refused || last || json(down ? { error: down.message, routeDown: true } : { error: 'No leader answered.' }, 502);
  };
}
