// A small JSON-RPC reader over a list of endpoints. Each call tries them in turn, each call starting one further along the list (so single reads
// are spread over every endpoint, not all sent to the first); a node that fails to
// answer in time or returns an HTTP error is skipped, and a node's own JSON-RPC error (a revert, a range refusal) moves on to the next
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

// ---- one endpoint, one question ---------------------------------------------------------------------------------------------------------
// A public endpoint now and then leaves a request without any answer (measured: about one in seven on one of the page's own, whatever else was
// asked), and a read that waits for every endpoint then stood still for the whole timeout. So a read is asked again of the same endpoint when it
// is slow to answer, and the first answer wins. Only reads are asked twice: LIGHT lists them (each changes nothing and answers in well under a second).
// Reads put to one endpoint in the same instant go out together as one request (a JSON-RPC batch): fewer requests for an endpoint to limit or lose.
const LIGHT = new Set(['eth_call', 'eth_getCode', 'eth_getBalance', 'eth_blockNumber', 'eth_chainId', 'eth_getTransactionReceipt', 'eth_getTransactionByHash',
  'eth_getBlockByNumber', 'eth_getTransactionCount', 'eth_getStorageAt', 'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_feeHistory']);
// HEAVY_MS: how long an endpoint is given to answer. LIGHT_MS: how long a read that asks several endpoints goes on waiting for one of them from the
// moment it can do without it (`early`, below). PROBE_MS: the same, for an endpoint that let two asks in a row go unanswered: it is still asked every
// time, and waited for as any other once it answers again.
export const LIGHT_MS = 8000, HEAVY_MS = 20000;
const PROBE_MS = 2500;
const BATCH_MAX = 10;
const defaultFetch = (u, i) => fetch(u, i);
// what each host did lately: `ms` how long an answer takes (a moving average that comes down fast and goes up slowly: the first ask of a host also opens the
// connection, and one slow answer is not how long it usually takes), `late` how many asks in a row it left unanswered, `batched` once it answered
// a batch, `single` once it would not, `tried` once call by call was tried after a batch that failed
const hosts = new Map();
const seen = (url) => { const k = hostOf(url); let h = hosts.get(k); if (!h) hosts.set(k, h = { ms: 0, late: 0, batched: false, single: false, tried: false }); return h; };
const timedOut = (ms) => Object.assign(new Error(`no answer in ${Math.round(ms / 100) / 10} s`), { name: 'TimeoutError' });

// `run(signal)`, settled by `ms` whatever it does with its signal (a fetch that ignores one is still given up on). `outer` stops it early.
export function within(ms, run, outer) {
  return new Promise((resolve, reject) => {
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    let over = false;
    const end = (fn, v, stop) => { if (over) return; over = true; clearTimeout(timer); outer?.removeEventListener?.('abort', onOuter); if (stop) try { ctl?.abort(); } catch { /* nothing to stop */ } fn(v); };
    const onOuter = () => end(reject, Object.assign(new Error('not needed'), { name: 'AbortError' }), true);
    const timer = setTimeout(() => end(reject, timedOut(ms), true), Math.max(0, ms));
    if (outer?.aborted) return onOuter();
    outer?.addEventListener?.('abort', onOuter, { once: true });
    Promise.resolve().then(() => run(ctl?.signal)).then((v) => end(resolve, v), (e) => end(reject, e));
  });
}
// One POST -> the JSON it answered with
const post = (url, body, ms, fetchImpl, outer) => within(ms, async (signal) => {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  if (!res.ok) throw Object.assign(new Error(`http ${res.status}`), { status: res.status });
  return res.json();
}, outer);

// Runs `start(signal, n)` now, and again after each of `delays` (ms from the start) while nothing has answered: the first answer wins and the others are
// stopped. A failure ends it only when no other run is still out, so an endpoint that refuses at once is not asked again here. `outer` stops every run.
export function hedged(start, delays = [], outer) {
  return new Promise((resolve, reject) => {
    const stops = [], timers = [];
    let out = 0, over = false;
    const end = (fn, v) => { if (over) return; over = true; timers.forEach(clearTimeout); outer?.removeEventListener?.('abort', onOuter); for (const c of stops) try { c.abort(); } catch { /* already over */ } fn(v); };
    const onOuter = () => end(reject, Object.assign(new Error('not needed'), { name: 'AbortError' }));
    const go = (n) => {
      if (over) return;
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      if (ctl) stops.push(ctl);
      out++;
      Promise.resolve().then(() => start(ctl?.signal, n)).then((v) => end(resolve, v), (e) => { if (--out === 0) end(reject, e); });
    };
    if (outer?.aborted) return onOuter();
    outer?.addEventListener?.('abort', onOuter, { once: true });
    go(0);
    delays.forEach((ms, i) => timers.push(setTimeout(() => go(i + 1), ms)));
  });
}

// One read of one endpoint, under the rules above: `run(ms, signal)` is given `ms`, is run again while the endpoint is slow, and what the endpoint does is
// noted for the next ask. With `again` false it is run once (what is not a read).
// It is run again after three times what an answer of this endpoint usually takes (0.6 s at least, 1.5 s at most), then after twice and three times that:
// measured, an ask left unanswered stays unanswered, and each new ask is answered four times in five. An endpoint that usually takes longer than that
// 1.5 s (as every endpoint does on a poor connection) is asked again only once it is three times as late as usual: asking a slow endpoint the same thing
// four times over makes it slower. All of the runs together are given `ms`, from the first. `stop` (a signal) ends them at once: a read that has its
// answer from other endpoints asks this one nothing more, and that says nothing about the endpoint.
export function patient(url, ms, run, again = true, stop) {
  const h = seen(url), usual = h.ms || 500;
  const d = usual > 1500 ? 3 * usual : Math.min(1500, Math.max(600, 3 * usual));
  const delays = again ? [d, 2 * d, 3 * d].filter((x) => x <= ms - 1000) : [];
  const one = (signal) => { const t0 = Date.now(); return run(ms, signal).then((v) => { const took = Date.now() - t0; h.ms = !h.ms ? took : took < h.ms ? 0.3 * h.ms + 0.7 * took : 0.8 * h.ms + 0.2 * took; return v; }); };
  return within(ms, (outer) => hedged(one, delays, outer), stop)
    .then((v) => { h.late = 0; return v; }, (e) => { if (e?.name !== 'AbortError') h.late = e?.name === 'TimeoutError' ? h.late + 1 : 0; note(url, e); throw e; });
}
// A read that asks several endpoints waits for each of them, and one that is slow would hold it for that endpoint's whole time. So an ask is given up on
// when the read has been able to do without it for `ms` (for PROBE_MS, with an endpoint that let two asks in a row go unanswered): `enough()` gives the
// moment from which it can, which is when two other endpoints of the same read had answered (`roll`), or `true` for "from the start". So an endpoint is
// given up on for being much slower than two others, never for being slow: when every endpoint is slow (a poor connection, a busy hour) a late answer is
// the only answer there is, the third answer is what breaks a tie between the first two, and giving up early would turn a slow read into a failed one.
// The ask itself is not stopped: an endpoint that answers after all is in good standing again. With no `enough` the ask is left as it is.
export function early(url, asked, ms, enough) {
  if (typeof enough !== 'function') return asked;
  const h = seen(url), soft = h.late >= 2 ? Math.min(ms, PROBE_MS) : ms, t0 = Date.now();
  return new Promise((ok, no) => {
    let over = false, timer = null;
    const end = (fn, v) => { if (over) return; over = true; clearTimeout(timer); fn(v); };
    const look = () => {
      if (over) return;
      let at = null;   // since when the read can do without this endpoint
      // (`true`: from the start, and this look is already `soft` after it)
      try { const v = enough(); at = v === true ? -Infinity : typeof v === 'number' && v >= 0 ? Math.max(v, t0) : null; } catch { /* a caller's own trouble: the endpoint is waited for */ }
      const left = at == null ? 250 : at + soft - Date.now();
      if (at != null && left <= 0) { h.late++; end(no, timedOut(soft)); } else timer = setTimeout(look, Math.max(20, Math.min(left, 250)));
    };
    timer = setTimeout(look, soft);
    asked.then((v) => end(ok, v), (e) => end(no, e));
  });
}
// What a read that asks `n` endpoints keeps for `early`: `said(i)` once endpoint i has answered, `enough(i)` the moment `need` of the others had
// (false while they have not).
export const roll = (n, need = 2) => {
  const said = new Array(n).fill(-1);
  return {
    said: (i) => { if (said[i] < 0) said[i] = Date.now(); },
    enough: (i) => () => { const t = said.filter((x, j) => x >= 0 && j !== i).sort((a, b) => a - b); return t.length >= need ? t[need - 1] : false; },
  };
};
const request = (url, body, ms, fetchImpl, again, stop) => patient(url, ms, (wait, signal) => post(url, body, wait, fetchImpl, signal), again, stop);
const resultOf = (j) => {
  if (j?.error) throw Object.assign(new Error(j.error.message || 'rpc error'), { rpc: j.error });
  if (j?.result === undefined) throw new Error('no result');
  return j.result;
};
let ids = 0;
const single = (url, c, ms, fetchImpl, again = true) => request(url, { jsonrpc: '2.0', id: ++ids, method: c.method, params: c.params }, ms, fetchImpl, again, c.stop).then(resultOf);
// a signal that fires once every one of `signals` has: a request that carries several reads is stopped only when none of them is waited for any more
const allStopped = (signals) => {
  if (typeof AbortController !== 'function' || signals.some((x) => !x)) return undefined;
  const ctl = new AbortController();
  let left = signals.length;
  const one = () => { if (!--left) ctl.abort(); };
  for (const x of signals) { if (x.aborted) one(); else x.addEventListener('abort', one, { once: true }); }
  return ctl.signal;
};

// Reads gathered for one endpoint in one instant. A lone read goes out as it always did; several go out as one batch, each answered by its id.
// An endpoint that will not take the batch (an answer that is no list, a refusal of every entry, a refusal of the request, a failure of an endpoint that never
// answered one) is asked call by call, and from then on always is. An entry the endpoint left out of its answer, or refused for a
// reason of its own (a limit inside the batch, not the contract's refusal), is asked alone as well.
let gathering = [];
const soon = (fn) => { let hops = 3; const hop = () => (hops-- ? Promise.resolve().then(hop) : fn()); hop(); };   // no timer: a tab in the background runs its timers late
function gather(url, method, params, ms, fetchImpl, stop) {
  return new Promise((ok, no) => {
    let q = gathering.find((x) => x.url === url && x.fetchImpl === fetchImpl && x.ms === ms && x.calls.length < BATCH_MAX);
    if (!q) { gathering.push(q = { url, fetchImpl, ms, calls: [] }); soon(() => { gathering = gathering.filter((x) => x !== q); send(q); }); }
    q.calls.push({ method, params, ok, no, stop });
  });
}
const contractSaid = (err) => err?.code === 3 || /revert|vm execution|invalid opcode|out of gas/i.test(String(err?.message || ''));
async function send({ url, fetchImpl, ms, calls }) {
  const h = seen(url);
  // (`refused`: the batch was not taken. The first call it answers alone settles that this endpoint is asked call by call, and is not one to set aside.)
  const alone = (list, refused) => { for (const c of list) single(url, c, ms, fetchImpl).then((r) => { if (refused) { h.single = true; away.delete(hostOf(url)); } c.ok(r); }, c.no); };
  if (calls.length === 1 || h.single) { alone(calls); return; }
  let j;
  try { j = await request(url, calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 1, method: c.method, params: c.params })), ms, fetchImpl, true, allStopped(calls.map((c) => c.stop))); }
  catch (e) {
    // stopped (none of its reads is waited for any more): nothing is learnt about the endpoint
    if (e?.name === 'AbortError') { for (const c of calls) c.no(e); return; }
    // silent: nothing more is asked of it now (and one that never answered a batch is asked call by call from here on)
    if (e?.name === 'TimeoutError') { if (!h.batched) h.single = true; for (const c of calls) c.no(e); return; }
    // busy (429, 503) or unreachable: nothing more is asked of it now either, except, once, of an endpoint that never answered a batch: it may be the batch it will not take
    if ((unreachable(e) || e?.status === 429 || e?.status === 503) && (h.batched || h.tried)) { for (const c of calls) c.no(e); return; }
    h.tried = true;
    alone(calls, true);
    return;
  }
  const by = new Map(Array.isArray(j) ? j.filter((x) => x && typeof x === 'object').map((x) => [Number(x.id), x]) : []);
  const got = calls.map((_, i) => by.get(i + 1));
  if (got.every((x) => !x || x.error)) { alone(calls, true); return; }
  h.batched = true;
  const left = [];
  calls.forEach((c, i) => {
    const x = got[i];
    if (!x || (x.error && !contractSaid(x.error))) { left.push(c); return; }
    try { c.ok(resultOf(x)); } catch (e) { c.no(e); }
  });
  if (left.length) alone(left);
}

// One question to one endpoint -> its answer; throws what went wrong (`rpc` carries the endpoint's own JSON-RPC error, a revert's data in it).
// `enough`: from a read that asks several endpoints, whether it can do without this one (`early`). `signal`: fired by a read that has its answer, so
// that this endpoint is asked nothing more for it (a read only: what is not a read is never stopped once it is out).
export function ask(url, method, params = [], { timeoutMs, fetchImpl = defaultFetch, enough, signal } = {}) {
  const ms = timeoutMs ?? HEAVY_MS;
  if (!LIGHT.has(method)) return single(url, { method, params }, ms, fetchImpl, false);
  return early(url, gather(url, method, params, ms, fetchImpl, signal), Math.min(ms, LIGHT_MS), enough);
}

// How long one endpoint is given before the next one is asked as well (the first is still listened to)
const NEXT_MS = 2500;
export function jsonRpc(getUrls, { timeoutMs, fetchImpl = defaultFetch, enough } = {}) {
  let first = 0;
  return function rpc(method, params = []) {
    const list = reachable(typeof getUrls === 'function' ? getUrls() : getUrls);
    if (!list.length) return Promise.reject(new Error('No Ethereum RPC endpoint is set. Add one under Settings.'));
    const errors = [], start = first++ % list.length;
    let data = null;   // what a contract's refusal carried (its error's selector and words), for a caller that must tell one refusal from another
    // (once one endpoint has answered, the others still out are asked nothing more)
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    return new Promise((resolve, reject) => {
      let next = 0, out = 0, over = false, timer = null;
      const go = () => {
        clearTimeout(timer);
        if (over) return;
        if (next >= list.length) {
          if (!out) { over = true; reject(Object.assign(new Error(`Every Ethereum endpoint failed (${errors.join('; ')}).`), { all: errors, ...(data ? { data } : {}) })); }
          return;
        }
        const url = list[(start + next++) % list.length];
        out++;
        ask(url, method, params, { timeoutMs, fetchImpl, enough, signal: ctl?.signal }).then(
          (r) => { out--; if (!over) { over = true; clearTimeout(timer); resolve(r); try { ctl?.abort(); } catch { /* nothing out */ } } },
          (e) => { out--; if (!data && /^0x[0-9a-f]{8,}$/i.test(e?.rpc?.data || '')) data = e.rpc.data; errors.push(`${hostOf(url)}: ${e?.message || e}`); go(); });
        if (next < list.length) timer = setTimeout(go, NEXT_MS);
      };
      go();
    });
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

// One call put to every endpoint in `urls`, for a caller that counts the answers itself (`onlyBacking` applied) -> each endpoint's answer, null where it
// gave none. Every `trusted` endpoint is waited for (one that is slow, for less long once two other trusted ones have answered: `early`). One outside
// `trusted` can only back the single answer the trusted ones give, so those are waited for only while that can still matter: while that single answer has
// fewer than two endpoints behind it. What comes back is what waiting for all of them would have given, less answers that would only have repeated it.
// An endpoint outside `trusted` that is no longer waited for is asked nothing more for this read (its ask is stopped, and is not sent again). A trusted
// one that was given up on as slow is left to answer: that is how it comes back into good standing.
export function backedRead(urls, trusted, method, params = [], opts = {}) {
  const got = urls.map(() => undefined), word = (v) => String(v).toLowerCase(), heard = roll(urls.length);
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  return new Promise((done) => {
    let left = urls.length, over = false;
    const out = () => { if (!over) { over = true; done(onlyBacking(urls, trusted, got.map((v) => v ?? null))); try { ctl?.abort(); } catch { /* nothing out */ } } };
    const look = () => {
      if (!left) return out();
      if (urls.some((u, i) => trusted.has(u) && got[i] === undefined)) return;
      const own = new Set(got.filter((v, i) => v != null && trusted.has(urls[i])).map(word));
      if (own.size !== 1 || got.filter((v) => v != null && own.has(word(v))).length >= 2) out();
    };
    if (!left) return out();
    urls.forEach((u, i) => ask(u, method, params, { ...opts, enough: heard.enough(i), signal: trusted.has(u) ? undefined : ctl?.signal }).then((v) => v ?? null, () => null).then((v) => { got[i] = v; if (v != null && trusted.has(u)) heard.said(i); left--; look(); }));
  });
}

// One question put to several endpoints at once. `pick` turns an answer into the value that must match (default: the whole answer); the reply names how
// many endpoints agreed on the most common value, which hosts they were, which gave another value and which did not answer. Nothing is trusted here:
// the caller decides what an agreement of how many is worth.
// Ask several endpoints the same question and keep every answer apart: [{ host, result }] or [{ host, failed }].
export async function readEach(urls, method, params = [], { timeoutMs, fetchImpl = defaultFetch, limit = 5 } = {}) {
  const list = reachable([...new Set(urls)]).slice(0, limit), heard = roll(list.length);
  return Promise.all(list.map((url, i) => ask(url, method, params, { timeoutMs, fetchImpl, enough: heard.enough(i) }).then(
    (result) => { if (result === null) throw new Error('no result'); heard.said(i); return { host: hostOf(url), result }; }).catch((e) => ({ host: hostOf(url), failed: e?.message || String(e) }))));
}

// One call put to several endpoints, for a read that decides whether something irreversible is sent (an emergency exit's steps): the answer is taken when
// `need` endpoints gave it and more than gave any other. A contract's refusal is an answer too: endpoints that refuse alike make the error thrown, which
// carries what the refusal said (`data`). Anything else (too few answers, a split) throws, and the caller sends nothing.
export async function agreedRead(urls, need, method, params = [], { pick = (r) => r, timeoutMs, fetchImpl } = {}) {
  // (an endpoint that is slow is given up on early only when the answer could be taken without it: `early`)
  const list = [...new Set(urls)], heard = roll(list.length, Math.max(2, need));
  const got = await Promise.allSettled(list.map((u, i) => jsonRpc(() => [u], { timeoutMs, enough: heard.enough(i), ...(fetchImpl ? { fetchImpl } : {}) })(method, params)
    .then((v) => { if (v != null) heard.said(i); return v; }, (e) => { if (e?.data) heard.said(i); throw e; })));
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
