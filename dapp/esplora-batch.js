// Many reads of Bitcoin in few requests, for a wallet that reads hundreds of transactions in a pass (dapp/esplora-route.js, dapp/tacit.js).
//
// A read (`read('/tx/<txid>')`) waits a few milliseconds for others, and the ones that came together go out as one POST /chain/main/batch { paths: [...] } through the private route
// (worker/src/index.js handleChainMainBatch answers each as a read alone would be answered): at most `maxPaths` to a request, a few requests at a time, and no faster than the API's allowance
// for one sender. A read that comes alone goes as a plain read. The same path asked twice while it is waiting or on its way is one read.
//
// This module never reads anything itself and never goes direct: `get(path, init)` and `post(body)` are the caller's fetches (esploraFetch), which fail rather than send in the open when the
// road does. Whatever they throw is what every read waiting on that request is told; a read is never answered with an empty list, a 404 or a zero it was not given.
// A read that is not answered as a whole (an answer that does not fit its request, which the API marks `alone`) is asked again by itself.

// -> { read(path, init?) -> Promise<Response>, stats() }
//   post(bodyJson) -> Promise<Response>      the batch request
//   get(path, init) -> Promise<Response>     one read, as a plain GET (a read that came alone, or one asked again by itself)
//   prefix: what a path is given in a batch ('/chain/main')
//   down: the message of a request whose answer cannot be read
export function makeEsploraBatcher({
  post, get, prefix = '/chain/main', windowMs = 5, maxPaths = 40, maxBodyBytes = 15_000, inflight = 3,
  burst = 240, perSec = 3.5, tries = 3, maxWaitSec = 30, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  down = 'Bitcoin history is not available right now. Try again in a minute.',
} = {}) {
  if (typeof post !== 'function' || typeof get !== 'function') throw new Error('esplora batcher: post and get are needed');
  const pending = new Map();       // path -> { path, waiters: [{ resolve, reject }] }: asked and not yet answered
  let waiting = [];                // entries not yet sent
  const groups = [];               // entries sent together, not yet started
  let timer = null, running = 0, pumping = false, sent = 0, requests = 0;
  const te = new TextEncoder();
  const size = (path) => te.encode(JSON.stringify(prefix + path)).length + 1;

  // the allowance, as the API keeps it for one sender (a burst, then a steady rate: 300 then 4 a second at the door), kept a little under, so a long scan is slowed here and not refused there
  let tokens = burst, at = now(), pauseP = null;
  const take = async (n) => {
    for (;;) {
      while (pauseP) await pauseP;
      const t = now();
      tokens = Math.min(burst, tokens + ((t - at) / 1000) * perSec); at = t;
      if (tokens >= n) { tokens -= n; return; }
      await sleep(Math.ceil(((n - tokens) / perSec) * 1000) + 10);
    }
  };

  const asResponse = (o) => {
    const status = Number(o?.status);
    if (!Number.isInteger(status) || status < 200 || status > 599 || status === 204 || status === 205 || status === 304) throw new Error(down);
    const text = typeof o.body === 'string' ? o.body : JSON.stringify(o.body ?? null);
    const headers = { 'content-type': typeof o.body === 'string' ? 'text/plain' : 'application/json' };
    if (Number(o.retry) > 0) headers['retry-after'] = String(Math.floor(Number(o.retry)));
    return () => new Response(text, { status, headers });
  };
  const settle = (entry, fn) => {
    pending.delete(entry.path);
    for (const w of entry.waiters) { try { w.resolve(fn()); } catch (e) { w.reject(e); } }
  };
  const fail = (entry, e) => { pending.delete(entry.path); for (const w of entry.waiters) w.reject(e); };

  // A read the API answered 429 is asked again after the wait it named (at most `tries` times in all), and every read waits meanwhile; it is answered with the 429 only when it is still refused after that.
  const retryable = (entry, status) => status === 429 && (entry.tries = (entry.tries || 0) + 1) < tries;
  const waitSec = (v) => { const n = Number(v); return Math.min(maxWaitSec, Number.isFinite(n) && n > 0 ? n : 2); };

  // asks the group once; resolves to the entries to ask again and the wait (in seconds) the API named for them
  async function run(group) {
    requests++; sent += group.length;
    const again = []; let wait = 0;
    // one read alone is a plain read (and a plain read can be kept by the API's own cache and the page's)
    if (group.length === 1) {
      const [entry] = group;
      try {
        const r = await get(entry.path, {}); const text = await r.text();
        if (retryable(entry, r.status)) { again.push(entry); wait = waitSec(r.headers.get('retry-after')); }
        else settle(entry, () => new Response(text, { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'application/json', ...(r.headers.get('retry-after') ? { 'retry-after': r.headers.get('retry-after') } : {}) } }));
      } catch (e) { fail(entry, e); }
      return { again, wait };
    }
    let list;
    try {
      const r = await post(JSON.stringify({ paths: group.map((e) => prefix + e.path) }));
      if (!r.ok) throw Object.assign(new Error(r.status === 429 ? 'rate limited' : `batch ${r.status}`), { status: r.status });
      list = await r.json();
      if (!Array.isArray(list) || list.length !== group.length) throw new Error(down);
    } catch (e) { for (const entry of group) fail(entry, e); return { again, wait }; }
    await Promise.all(group.map(async (entry, i) => {
      const o = list[i];
      try {
        if (o && o.alone === true) {
          const r = await get(entry.path, {});
          const text = await r.text();
          settle(entry, () => new Response(text, { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'application/json' } }));
          return;
        }
        if (retryable(entry, Number(o?.status))) { again.push(entry); wait = Math.max(wait, waitSec(o.retry)); return; }
        settle(entry, asResponse(o));
      } catch (e) { fail(entry, e); }
    }));
    return { again, wait };
  }

  async function runAll(group) {
    let g = group;
    for (;;) {
      const { again, wait } = await run(g);
      if (!again.length) return;
      // the API's bucket for this sender is empty: nothing goes out until the wait is over
      const p = pauseP = sleep(wait * 1000);
      await p;
      if (pauseP === p) pauseP = null;
      await take(again.length);
      g = again;
    }
  }

  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (groups.length && running < inflight) {
        const g = groups.shift();
        await take(g.length);
        running++;
        runAll(g).catch((e) => { for (const entry of g) if (pending.has(entry.path)) fail(entry, e); }).finally(() => { running--; pump(); });
      }
    } finally { pumping = false; }
  }

  function flush() {
    clearTimeout(timer); timer = null;
    while (waiting.length) {
      const group = [];
      let bytes = 40;
      while (waiting.length && group.length < maxPaths && bytes + size(waiting[0].path) <= maxBodyBytes) { const e = waiting.shift(); bytes += size(e.path); group.push(e); }
      if (!group.length) { const e = waiting.shift(); fail(e, new Error('esplora batcher: a path too long to ask')); continue; }
      groups.push(group);
    }
    pump();
  }

  function read(path) {
    const p = String(path);
    return new Promise((resolve, reject) => {
      const known = pending.get(p);
      if (known) { known.waiters.push({ resolve, reject }); return; }
      const entry = { path: p, waiters: [{ resolve, reject }] };
      pending.set(p, entry);
      waiting.push(entry);
      if (waiting.length >= maxPaths) flush();
      else if (!timer) timer = setTimeout(flush, windowMs);
    });
  }
  return { read, stats: () => ({ requests, sent, waiting: waiting.length, running }) };
}
