// A small JSON-RPC reader over a list of endpoints. Each call tries them in turn, each call starting one further along the list (so single reads
// are spread over every endpoint, not all sent to the first); a node that fails to
// answer in `timeoutMs` or returns an HTTP error is skipped, and a node's own JSON-RPC error (a revert, a range refusal) moves on to the next
// too, so that one node that limits log ranges does not block a read another one serves. It throws only when every endpoint failed.
// An endpoint the browser could not reach at all (a CORS refusal or a dead host: fetch throws a TypeError, not an HTTP error or a timeout) is set
// aside for five minutes, so a page served from a local file does not ask it on every read and fill the console with the browser's own
// CORS errors. It is still asked when every endpoint is set aside.
const AWAY_MS = 5 * 60 * 1000, away = new Map();
const hostOf = (u) => { try { return new URL(u).host; } catch { return String(u); } };
const unreachable = (e) => e instanceof TypeError || e?.name === 'TypeError';
export const note = (url, e) => { if (unreachable(e)) away.set(hostOf(url), Date.now()); };
export const isAway = (url) => { const t = away.get(hostOf(url)); return t != null && Date.now() - t < AWAY_MS; };
export const reachable = (list) => { const ok = list.filter((u) => !isAway(u)); return ok.length ? ok : list; };

export function jsonRpc(getUrls, { timeoutMs = 20000, fetchImpl = (u, i) => fetch(u, i) } = {}) {
  let id = 0, first = 0;
  return async function rpc(method, params = []) {
    const list = reachable(typeof getUrls === 'function' ? getUrls() : getUrls);
    if (!list.length) throw new Error('No Ethereum RPC endpoint is set. Add one under Settings.');
    const errors = [], start = first++ % list.length;
    let data = null;   // what a contract's refusal carried (its error's selector and words), for a caller that must tell one refusal from another
    for (let k = 0; k < list.length; k++) {
      const at = (start + k) % list.length, url = list[at];
      try {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) throw new Error(`http ${res.status}`);
        const j = await res.json();
        if (j.error) throw Object.assign(new Error(j.error.message || 'rpc error'), { rpc: j.error });
        if (j.result === undefined) throw new Error('no result');
        return j.result;
      } catch (e) { note(url, e); if (!data && /^0x[0-9a-f]{8,}$/i.test(e?.rpc?.data || '')) data = e.rpc.data; errors.push(`${new URL(url).host}: ${e?.message || e}`); }
    }
    throw Object.assign(new Error(`Every Ethereum endpoint failed (${errors.join('; ')}).`), { all: errors, ...(data ? { data } : {}) });
  };
}

// Answers to one call, for a caller that counts them: an endpoint outside `trusted` (one only the on-chain registry lists) can only back the one answer
// the trusted ones give, so it can neither outvote them nor stand in for them. -> the answers, null where one is missing or set aside
// (the whole answer is compared, not its first word: an answer of several words, or a string, whose first word is the same for every value would otherwise be
// "backed" by any other answer of that shape, and two endpoints of the registry's could then make up an agreement between themselves)
export function onlyBacking(urls, trusted, values) {
  const word = (v) => String(v).toLowerCase();
  const own = new Set(values.filter((v, i) => v != null && trusted.has(urls[i])).map(word));
  return values.map((v, i) => (v != null && (trusted.has(urls[i]) || (own.size === 1 && own.has(word(v)))) ? v : null));
}

// One question put to several endpoints at once. `pick` turns an answer into the value that must match (default: the whole answer); the reply names how
// many endpoints agreed on the most common value, which hosts they were, which gave another value and which did not answer. Nothing is trusted here:
// the caller decides what an agreement of how many is worth.
// Ask several endpoints the same question and keep every answer apart: [{ host, result }] or [{ host, failed }].
export async function readEach(urls, method, params = [], { timeoutMs = 15000, fetchImpl = (u, i) => fetch(u, i), limit = 5 } = {}) {
  const list = reachable([...new Set(urls)]).slice(0, limit);
  return Promise.all(list.map(async (url) => {
    const host = new URL(url).host;
    try {
      const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`http ${res.status}`);
      const j = await res.json();
      if (j.error || j.result === undefined || j.result === null) throw new Error(j.error?.message || 'no result');
      return { host, result: j.result };
    } catch (e) { note(url, e); return { host, failed: e?.message || String(e) }; }
  }));
}

// One call put to several endpoints, for a read that decides whether something irreversible is sent (an emergency exit's steps): the answer is taken when
// `need` endpoints gave it and more than gave any other. A contract's refusal is an answer too: endpoints that refuse alike make the error thrown, which
// carries what the refusal said (`data`). Anything else (too few answers, a split) throws, and the caller sends nothing.
export async function agreedRead(urls, need, method, params = [], { pick = (r) => r, timeoutMs = 20000, fetchImpl } = {}) {
  const list = [...new Set(urls)];
  const got = await Promise.allSettled(list.map((u) => jsonRpc(() => [u], { timeoutMs, ...(fetchImpl ? { fetchImpl } : {}) })(method, params)));
  const tally = new Map();
  const add = (key, value) => { const t = tally.get(key) || { n: 0, ...value }; t.n++; tally.set(key, t); };
  for (const g of got) {
    if (g.status === 'fulfilled') { if (g.value != null) add(`ok:${JSON.stringify(pick(g.value))}`, { result: g.value }); }
    else if (g.reason?.data) add(`no:${String(g.reason.data).toLowerCase()}`, { refused: g.reason });
  }
  const ranked = [...tally.values()].sort((a, b) => b.n - a.n), best = ranked[0];
  if (!best || best.n < need || (ranked[1] && ranked[1].n >= best.n)) throw new Error('Too few Ethereum endpoints agreed on a read this step stands on. Nothing was sent. Try again in a minute, or add a node of your own under Settings.');
  if (best.refused) throw best.refused;
  return best.result;
}

export async function crossRead(urls, method, params = [], { pick = (r) => r, ...opts } = {}) {
  const list = reachable([...new Set(urls)]).slice(0, opts.limit || 5);
  const got = (await readEach(urls, method, params, opts)).map((x) => (x.failed ? x : { ...x, key: JSON.stringify(pick(x.result)) }));
  const ok = got.filter((x) => x.key !== undefined), tally = new Map();
  for (const x of ok) tally.set(x.key, [...(tally.get(x.key) || []), x]);
  const best = [...tally.values()].sort((a, b) => b.length - a.length)[0] || [];
  return {
    result: best[0]?.result ?? null,
    agree: best.length,
    answered: ok.length,
    asked: list.length,
    hosts: best.map((x) => x.host),
    differ: ok.filter((x) => !best.includes(x)).map((x) => x.host),
    failed: got.filter((x) => x.failed).map((x) => x.host),
  };
}
