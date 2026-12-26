// Reads Starfish beta blocks from Ethereum alone. Every landing emits `Published(uint256 indexed height, bytes publicValues, Lists lists)` on the
// landing contract, so the note leaves, memos, nullifiers and deposit records of every block are public chain data. This turns those logs into
// the same block objects the leader node serves at /blocks, so the wallet can scan with no leader involved.
import { note as markAway, reachable, patient, early, roll, within, LIGHT_MS } from './rpc.js';

export const PUBLISHED_TOPIC = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4';
export const HEIGHT_SELECTOR = '0x0ef26743';   // height()
export const BORN_BLOCK = 26645808;            // the landing contract's deployment block
export const WINDOW = 9500;                    // blocks per getLogs call (public nodes cap the range)
const MEMO_LEN = 1152, LEAF_LEN = 32, DEPOSIT_LEN = 128, WORD = 32;

// A Published log's data is hexadecimal text, and so is everything a block is made of (leaves, memos, nullifiers, deposit records): each is cut out of the
// log's own text where the log says it lies. (It used to be turned into bytes and then back into text, a byte at a time: for a chain of four hundred blocks
// that was half a second in which the page neither drew nor answered, at every visit.) Places and lengths are in bytes, as the log counts them: the text has
// two characters to a byte.
const hexText = (h) => {
  const s = String(h).replace(/^0x/, '');
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('malformed hexadecimal data');
  return s.toLowerCase();
};
const inside = (s, at, len) => { if (!(at >= 0 && len >= 0 && 2 * (at + len) <= s.length)) throw new Error('a Published log is shorter than it says'); };
const cut = (s, at, len) => { inside(s, at, len); return s.slice(2 * at, 2 * (at + len)); };
// a 32-byte number of the log (an offset or a count): no more than 32 bits of it may be set
const num = (s, at) => {
  const w = cut(s, at, WORD);
  if (!/^0{56}/.test(w)) throw new Error('an offset in a Published log is out of range');
  return parseInt(w.slice(56), 16);
};
const bytesAt = (s, at) => cut(s, at + WORD, num(s, at));
const wordsAt = (s, at) => cut(s, at + WORD, num(s, at) * WORD);
const split = (t, size, what) => {
  if (t.length % (2 * size)) throw new Error(`a Published log has ${what} that are not whole`);
  const out = [];
  for (let i = 0; i < t.length; i += 2 * size) out.push('0x' + t.slice(i, i + 2 * size));
  return out;
};

// One Published log -> the block the leader serves (`height`, `noteRoot`, `leaves`, `memos`, `nullifiers`, `deposits`).
export function blockFromLog(log) {
  const d = hexText(log.data);
  const height = Number(BigInt(log.topics[1]));
  const pv = bytesAt(d, num(d, 0));
  if (pv.length < 2 * WORD * 17) throw new Error('A Published log with malformed public values.');
  const lists = num(d, WORD);
  const member = (i) => num(d, lists + WORD * i) + lists;   // offsets inside the Lists tuple are from its start
  const leaves = bytesAt(d, member(0)), memos = bytesAt(d, member(1)), nullifiers = wordsAt(d, member(2)), deposits = bytesAt(d, member(4));
  return {
    height,
    noteRoot: '0x' + pv.slice(2 * WORD * 3, 2 * WORD * 4),
    leaves: split(leaves, LEAF_LEN, 'leaves'),
    memos: split(memos, MEMO_LEN, 'memos'),
    nullifiers: split(nullifiers, WORD, 'nullifiers'),
    deposits: split(deposits, DEPOSIT_LEN, 'deposits'),
  };
}

export const NOTE_ROOT_SELECTOR = '0xaec543b9';   // noteRoot()
export const STATE_SELECTOR = '0xc19d93fb';       // state()
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
const keyOf = (l) => [l.blockNumber, l.transactionHash, ...(l.topics || []), l.data].map((x) => String(x).toLowerCase()).join('|');
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
export const SPREAD = 64;   // Ethereum blocks an endpoint's head may stand off the pinned one and still be asked
const RANGE_REFUSED = /range|limit|too many|exceed|max(imum)? .*block|block .*max|-32005|-32602|response size|query returned more/i;

// Bounded parallelism: runs `jobs` (functions returning promises) at most `n` at a time, in order of start.
async function pool(jobs, n) {
  const out = new Array(jobs.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => { while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); } }));
  return out;
}

// Starfish blocks read from Ethereum and taken only once two endpoints agree. Every height's Published log must come back byte-identical
// from at least two endpoints (one host counts once, and one of them must be on `trusted()`: the page's own list or one the user typed, never
// the registry's alone) before a block is served; the chain's height, note root and state digest are read at one pinned Ethereum block (the
// head most endpoints have reached, less `conf` blocks; a head more than SPREAD blocks off it is set aside) from endpoints that agree the same
// way, and no block above that height is served. Blocks are served only in an unbroken run from 1, and only up to a tip whose note root is the
// contract's. A log that changes at a height already held drops that height and everything above it, and `onReorg(height)` is told, once two
// endpoints serve the new log alike. With `solo()` true (the user turned on "Trust only my own node" and lists one endpoint) one endpoint is enough.
export function makeVerifiedChain({ urls, landing, born = BORN_BLOCK, window = WINDOW, conf = 2, overlap = 64, concurrency = 3, fetchImpl = (u, i) => fetch(u, i), timeoutMs = 20000, hedgeMs = 2500, callsOnly = [], store = null, trusted = () => null, solo = () => false, onReorg = () => {}, onPin = () => {}, minGapMs = 0, lagMs = 5 * 60_000, clock = () => Date.now() }) {
  landing = String(landing).toLowerCase();
  const byHeight = new Map(), rawByHeight = new Map(), keyByHeight = new Map();
  const caps = new Map(), chainOf = new Map(), servedBy = new Set(), noLogs = new Set(callsOnly);
  // `top` is the newest height taken; `served` the newest one handed out (a run whose tip carries the contract's note root)
  let top = 0, served = 0, covered = born - 1, running = null, id = 0, loaded = !store, kept = 0;
  let st = { pinned: 0, height: 0, top: 0, noteRoot: null, state: null, agree: 0, asked: 0, quorum: 2, hosts: [], logHosts: [], behind: [], ahead: [], dissent: [], error: 'not read yet', at: 0 };
  const host = (u) => { try { return new URL(u).host; } catch { return String(u); } };
  const isTrusted = (u) => { const t = trusted(); return !t || t.has(u); };
  // an endpoint that left out a log another one served is asked last from then on
  const omits = new Set();

  // Range reads go to the endpoints in the order of the list (the page's own first, with the house node at its head; in a reader's list, theirs): how fast an
  // endpoint answers a small read says little of how it serves a range, and which of two quick ones came first changed from one visit to the next. An endpoint
  // that left a log out comes last; one only the registry lists comes after the page's own and the reader's (a log only the registry's served is not taken
  // until one of the others has served it too, so asking those first would read every block twice); and one whose range read failed, or was still unanswered
  // when an endpoint asked after it had served the range, comes after the others for five minutes.
  const lagged = new Map();
  const lag = (url) => lagged.set(url, clock() + lagMs);
  const slow = (url) => (lagged.get(url) || 0) > clock();
  const inOrder = (list) => {
    const listed = urls(), place = (u) => { const i = listed.indexOf(u); return i < 0 ? listed.length : i; };
    return [...list].sort((x, y) => (omits.has(x) - omits.has(y)) || (isTrusted(y) - isTrusted(x)) || (slow(x) - slow(y)) || (place(x) - place(y)));
  };
  async function post(url, body, enough) {
    try { return await post1(url, body, enough); } catch (e) { markAway(url, e); throw e; }
  }
  // A read that is no log range (a head, the contract's figures at the pinned block) answers in well under a second, and every one of them is waited for from
  // every endpoint: it is asked again of the same endpoint when that is slow (a public endpoint now and then leaves a request without any answer, and the
  // whole read then stood still for the full timeout: rpc.js `patient`), and an endpoint that is slow is given up on after LIGHT_MS once two others of the
  // same round have answered (`enough`: rpc.js `early`; while they have not, it is waited for). A busy endpoint (429, 502..504) is asked again after a
  // pause: once for such a read, twice for a log range.
  async function post1(url, body, enough) {
    const light = (Array.isArray(body) ? body : [body]).every((c) => c?.method !== 'eth_getLogs'), ms = timeoutMs;
    const once = (wait, outer) => within(wait, async (signal) => {
      for (let tries = 0; ; tries++) {
        const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
        if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && tries < (light ? 1 : 2)) { await sleep(light ? 500 : 800 * (tries + 1)); continue; }
        const text = await res.text();
        let j; try { j = JSON.parse(text); } catch { throw Object.assign(new Error(`http ${res.status}`), { status: res.status }); }
        if (!res.ok && !Array.isArray(j) && !j?.error) throw Object.assign(new Error(`http ${res.status}`), { status: res.status });
        return j;
      }
    }, outer);
    return light ? early(url, patient(url, ms, once), Math.min(ms, LIGHT_MS), enough) : once(ms);
  }
  async function call(url, method, params, enough) {
    const j = await post(url, { jsonrpc: '2.0', id: ++id, method, params }, enough);
    if (j?.error) throw Object.assign(new Error(String(j.error.message || 'rpc error')), { rpc: j.error });
    if (j?.result === undefined || j?.result === null) throw new Error('no result');
    return j.result;
  }
  // several calls in one request; an endpoint that will not take a batch gets them one at a time.
  // `small` (the reads every endpoint is waited for: its chain and head, the contract's figures): an endpoint that gave the request no answer at all is not
  // asked again a call at a time (it was given the whole wait already), and a call an endpoint left out of its answer, or answered with an error, is asked of
  // it once more, alone (a public endpoint may apply a limit inside one request).
  async function batch(url, list, small = false, enough = null) {
    const ids = list.map(() => ++id);
    let j = null, unanswered = false;
    // (an answer that is an HTTP error with no JSON in it is still an answer: such an endpoint may take the calls one at a time)
    try { j = await post(url, list.map(([method, params], i) => ({ jsonrpc: '2.0', id: ids[i], method, params })), enough); } catch (e) { j = null; unanswered = !e?.status; }
    const alone = ([m, p]) => call(url, m, p, enough).then((r) => ({ result: r }), (e) => ({ error: e }));
    if (!Array.isArray(j)) return small && unanswered ? list.map(() => ({ error: new Error('no answer') })) : Promise.all(list.map(alone));
    const got = new Map(j.map((x) => [x?.id, x]));
    const out = ids.map((k) => { const x = got.get(k); return x && !x.error && x.result != null ? { result: x.result } : { error: new Error(x?.error?.message || 'no result') }; });
    return small ? Promise.all(out.map((x, i) => (x.error ? alone(list[i]) : x))) : out;
  }
  // An endpoint's chain id and its head, in one request (a public endpoint now and then leaves a request without any answer: one request is one such chance,
  // where two were two). The chain id is asked once a visit, unless it went unanswered.
  const onChain = (c) => { try { return BigInt(c.result) === 1n ? 'ok' : `chain ${BigInt(c.result)}`; } catch { return null; } };
  const headOf = (u, h) => { try { return h.error ? null : { u, n: Number(BigInt(h.result)) }; } catch { return null; } };
  function probe(u, enough) {
    if (chainOf.has(u)) return { u, chain: chainOf.get(u), head: call(u, 'eth_blockNumber', [], enough).then((result) => headOf(u, { result }), () => null) };
    const both = batch(u, [['eth_chainId', []], ['eth_blockNumber', []]], true, enough).catch(() => [{ error: true }, { error: true }]);
    const chain = both.then(([c]) => { const said = c.error ? null : onChain(c); if (!said) chainOf.delete(u); return said || 'no answer'; });
    chainOf.set(u, chain);
    return { u, chain, head: both.then(([, h]) => headOf(u, h)) };
  }
  // the answer most endpoints gave: taken when at least `q` gave it, one of them trusted, and more gave it than any other answer (the rest are named)
  function agreement(answers, q) {
    const ok = answers.filter((x) => x.result != null), tally = new Map();
    for (const x of ok) { const k = String(x.result).toLowerCase(); tally.set(k, [...(tally.get(k) || []), x]); }
    const ranked = [...tally.entries()].sort((a, b) => b[1].length - a[1].length);
    const [best, who] = ranked[0] || [null, []];
    const taken = who.length >= q && who.some((x) => x.trusted) && (ranked.length < 2 || who.length > ranked[1][1].length);
    return { result: best, taken, agree: who.length, hosts: who.map((x) => x.host), differ: ranked.slice(1).flatMap((r) => r[1].map((x) => x.host)), asked: answers.length };
  }

  // Logs of [a, b] from one endpoint, the whole range or (if it refuses a range that long) in pieces its cap allows.
  async function rangeFrom(url, filter, a, b) {
    const cap = caps.get(url) || window;
    if (b - a + 1 > cap) {
      const out = [];
      for (let x = a; x <= b; x += cap) out.push(...await rangeFrom(url, filter, x, Math.min(b, x + cap - 1)));
      return out;
    }
    try {
      const got = await call(url, 'eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: '0x' + b.toString(16) }]);
      if (!Array.isArray(got)) throw new Error('logs that are not a list');
      return got;
    } catch (e) {
      const m = String(e?.rpc?.message || e?.message || '');
      if (/archive/i.test(m) || e?.status === 403) { noLogs.add(url); throw Object.assign(new Error(`${host(url)} does not serve old logs`), { archive: true }); }
      if (b > a && (RANGE_REFUSED.test(m) || e?.rpc?.code === -32005 || e?.status === 413)) {
        const said = Number((m.match(/(\d{2,6})\s*(-| )?block/i) || m.match(/limited to (?:a )?(\d{2,6})/i) || [])[1]);
        caps.set(url, Math.max(1, said && said < b - a + 1 ? said : Math.floor((b - a + 1) / 2)));
        return rangeFrom(url, filter, a, b);
      }
      throw e;
    }
  }
  // Published logs of [a, b] from the first endpoint (in `order`) that serves the range; each log is noted with who served it.
  // A slow endpoint does not hold the read up: if the first has not answered within `hedgeMs`, the next is asked as well, and the first good answer wins.
  function readRange(order, a, b, filter = { address: landing, topics: [PUBLISHED_TOPIC] }) {
    const list = inOrder(order.filter((u) => !noLogs.has(u) || order.every((x) => noLogs.has(x)))).filter((url, _, all) => !((caps.get(url) || window) < Math.min(b - a + 1, 1000) && all.some((u) => (caps.get(u) || window) >= b - a + 1 && u !== url)));
    return new Promise((resolve, reject) => {
      const errors = []; let next = 0, live = 0, done = false, timer = null;
      const start = () => {
        clearTimeout(timer);
        if (done) return;
        if (next >= list.length) { if (!live) { done = true; reject(new Error(`No endpoint served Ethereum blocks ${a}..${b} (${errors.join('; ') || 'none set'}).`)); } return; }
        const at = next, url = list[next++]; live++;
        // (the endpoint that serves the range is asked first again; those asked before it, which failed or have still not answered, are asked after the others)
        rangeFrom(url, filter, a, b).then((logs) => { live--; if (!done) { done = true; clearTimeout(timer); lagged.delete(url); for (const u of list.slice(0, at)) lag(u); resolve({ url, logs }); } },
          (e) => { live--; if (!e?.archive) lag(url); errors.push(`${host(url)}: ${e?.message || e}`); start(); });
        timer = setTimeout(start, hedgeMs);
      };
      start();
    });
  }

  // blocks this browser checked on an earlier visit: taken in an unbroken run from 1, each decoding and in Ethereum order; the rest is dropped.
  // `covered` is set to the newest one's Ethereum block, so the next read re-reads the `overlap` below it and a reorg there is still seen.
  async function loadKept() {
    loaded = true;
    let rows; try { rows = await store.load(); } catch { return; }
    let h = 0, lastBn = born - 1;
    for (const l of rows) {
      if (String(l?.address).toLowerCase() !== landing || String(l?.topics?.[0]).toLowerCase() !== PUBLISHED_TOPIC) break;
      let n, bn, blk;
      try { n = Number(BigInt(l.topics[1])); bn = Number(BigInt(l.blockNumber)); blk = blockFromLog(l); } catch { break; }
      if (n !== h + 1 || bn < lastBn) break;
      byHeight.set(n, blk); rawByHeight.set(n, l); keyByHeight.set(n, keyOf(l)); h = n; lastBn = bn;
    }
    if (h) { top = h; served = h; covered = lastBn; kept = h; }
    if (h < rows.length) store.dropFrom(h + 1).catch(() => {});
  }

  let keptRead = null, pin = null, unagreed = false;
  const FIGURES = [HEIGHT_SELECTOR, NOTE_ROOT_SELECTOR, STATE_SELECTOR];
  async function sync() {
    // what this browser kept is read while the endpoints are asked for their heads (opening the store took as long as the asking), and is waited for below,
    // before anything is made of the answers
    if (!loaded) keptRead = loadKept();
    const q = solo() ? 1 : 2;
    // one URL per host: two paths on one server are one witness
    const list = [], hostsSeen = new Set();
    for (const u of reachable(urls())) { const k = host(u); if (!hostsSeen.has(k)) { hostsSeen.add(k); list.push(u); } }
    // an endpoint's chain id and its head are asked together; a head from an endpoint that is not on Ethereum mainnet is not used
    const round1 = roll(list.length);
    const probes = list.map((u, i) => { const x = probe(u, round1.enough(i)); x.head.then((h) => { if (h) round1.said(i); }, () => {}); return x; });
    const chains = await Promise.all(probes.map(async (x) => [x.u, await x.chain]));
    const fit = chains.filter(([, c]) => c === 'ok').map(([u]) => u);
    const wrong = chains.filter(([, c]) => /^chain/.test(c)).map(([u, c]) => `${host(u)} (${c})`);
    const heads = (await Promise.all(probes.filter((x) => fit.includes(x.u)).map((x) => x.head))).filter(Boolean).sort((x, y) => y.n - x.n);
    const few = q === 1 ? 'no Ethereum endpoint answered' : 'fewer than two Ethereum endpoints answered';
    if (heads.length < q) { st = { ...st, quorum: q, error: `${few}${wrong.length ? `; not Ethereum mainnet: ${wrong.join(', ')}` : ''}`, at: Date.now() }; return; }
    // the head most endpoints have reached: endpoints that claim a head far past it, or have fallen far behind it, are not asked
    const mid = heads[Math.floor(heads.length / 2)].n, pinned = mid - conf, at = '0x' + pinned.toString(16);
    const ahead = heads.filter((x) => x.n > mid + SPREAD).map((x) => host(x.u));
    const current = heads.filter((x) => x.n >= pinned && x.n <= mid + SPREAD).map((x) => x.u), behind = heads.filter((x) => x.n < pinned).map((x) => host(x.u));
    // the contract's height, note root and state digest at the pinned block: one request to each endpoint
    const round2 = roll(current.length);
    const figures = Promise.all(current.map(async (u, i) => {
      const got = await batch(u, FIGURES.map((data) => ['eth_call', [{ to: landing, data }, at]]), true, round2.enough(i)).catch(() => FIGURES.map(() => ({ error: true })));
      if (got.every((g) => !g.error)) round2.said(i);
      return got.map((g) => ({ host: host(u), trusted: isTrusted(u), result: g.error ? null : g.result }));
    }));
    // The logs this read needs are asked for while the figures are on their way: which Ethereum blocks they lie in follows from what this browser kept and from
    // the pinned block, not from the figures (they were asked for only once the figures were agreed: a round trip to every endpoint in which the slowest set
    // the pace). Nothing is made of a log until the figures are agreed, and nothing at all if they are not; after a read in which they were not, the logs wait
    // for them as before, so a page that cannot verify does not fetch the chain's whole history again at every try.
    await keptRead;
    const order = inOrder(current);
    const spans = () => { const out = []; for (let a = Math.max(born, covered - overlap + 1); a <= pinned; a += window) out.push([a, Math.min(pinned, a + window - 1)]); return out; };
    const read = (list) => pool(list.map(([a, b]) => () => readRange(order, a, b).catch((e) => ({ error: e }))), concurrency);
    let windows = spans(), reading = unagreed ? null : read(windows), readFor = covered;
    const answers = await figures;
    const [hA, rA, sA] = FIGURES.map((_, i) => agreement(answers.map((x) => x[i]), q));
    const dissent = [...new Set([...hA.differ, ...rA.differ, ...sA.differ])];
    const base = { pinned, behind, ahead, dissent, quorum: q, asked: current.length, at: Date.now() };
    unagreed = ![hA, rA, sA].every((x) => x.taken);
    if (unagreed) {
      const why = dissent.length ? `endpoints disagree about the contract at Ethereum block ${pinned} (${dissent.join(', ')})`
        : Math.min(hA.agree, rA.agree, sA.agree) < q ? `${q === 1 ? 'no endpoint' : 'fewer than two endpoints'} answered for Ethereum block ${pinned}`
        : `no endpoint from your list or the page's own answered for Ethereum block ${pinned}`;
      st = { ...st, ...base, agree: Math.min(hA.agree, rA.agree, sA.agree), error: ahead.length ? `${why}; set aside, far ahead of the others: ${ahead.join(', ')}` : why };
      return;
    }
    // (the Ethereum block the contract's figures were agreed at is told at once: what else the page reads at that block need not wait for the logs)
    pin = { pinned, quorum: q };
    try { onPin(pin); } catch { /* the caller's own business */ }
    const height = Number(BigInt(hA.result));
    if (top > height) dropFrom(height + 1);
    // read the new range (and an overlap below it, to see a reorg) from the endpoints that have reached the pinned block
    // (what this browser kept ran past the chain's height and was dropped just now: the range begins lower than the one already asked for)
    if (!reading || covered !== readFor) { windows = spans(); reading = read(windows); }
    const cands = new Map(), changed = new Map();
    let readErr = null;
    const served1 = windows.map(() => new Set());   // which endpoints served each window
    const take = (g, wi) => {
      if (g.error) { readErr ||= g.error.message; return; }
      served1[wi].add(g.url);
      for (const l of g.logs) {
        if (String(l.address).toLowerCase() !== landing || String(l.topics?.[0]).toLowerCase() !== PUBLISHED_TOPIC) continue;
        const h = Number(BigInt(l.topics[1]));
        if (h < 1 || h > height) continue;
        if (keyByHeight.has(h)) { if (keyByHeight.get(h) !== keyOf(l) && !changed.has(h)) changed.set(h, { log: l, url: g.url }); continue; }
        if (!cands.has(h)) cands.set(h, { log: l, url: g.url, wi });
      }
    };
    (await reading).forEach(take);
    // a height no endpoint served yet: its window is read again from endpoints that have not served it (one endpoint can leave a log out)
    const missing = () => { const out = []; for (let h = top + 1; h <= height; h++) if (!cands.has(h)) out.push(h); return out; };
    for (let pass = 0; pass < 2 && missing().length && !readErr; pass++) {
      const before = new Set(cands.keys());
      await pool(windows.map(([a, b], wi) => async () => {
        const rest = order.filter((u) => !served1[wi].has(u));
        if (!rest.length) return;
        take(await readRange(rest, a, b).catch((e) => ({ error: e })), wi);
      }), concurrency);
      // an endpoint whose window held none of the logs found now is asked last from now on
      for (const [h, c] of cands) if (!before.has(h)) { const bn = Number(BigInt(c.log.blockNumber)); windows.forEach(([a, b], wi) => { if (bn >= a && bn <= b) for (const u of served1[wi]) if (u !== c.url) omits.add(u); }); }
    }
    // confirm each new height (and each held height whose log came back changed) from a second endpoint, asking for that one Ethereum block
    const need = [...changed.keys()].sort((x, y) => x - y);
    for (let h = top + 1; h <= height; h++) need.push(h);
    const votes = new Map(need.map((h) => { const c = changed.get(h) || cands.get(h); return [h, c ? [{ url: c.url, key: keyOf(c.log), log: c.log }] : []]; }));
    const verdict = (h) => {
      const t = new Map(); for (const x of votes.get(h)) t.set(x.key, [...(t.get(x.key) || []), x]);
      const r = [...t.values()].sort((a, b) => b.length - a.length), win = r[0] || [];
      return { ok: win.length >= q && win.some((x) => isTrusted(x.url)) && (r.length < 2 || win.length > r[1].length), win, differ: r.slice(1).flat().map((x) => host(x.url)) };
    };
    const settled = (h) => verdict(h).ok;
    // a public endpoint often drops a few calls of a batch (a rate limit inside the batch): what is still unconfirmed after one pass is asked again, twice at most
    for (let round = 0; round < 3 && need.some((h) => !settled(h) && votes.get(h).length); round++) {
      if (round) await sleep(700 * round);
      for (const url of inOrder(order.filter((u) => !noLogs.has(u)))) {
        const ask2 = need.filter((h) => !settled(h) && votes.get(h).length && !votes.get(h).some((x) => x.url === url));
        const chunks = [];
        for (let i = 0; i < ask2.length; i += 20) chunks.push(ask2.slice(i, i + 20));
        await pool(chunks.map((hs) => async () => {
          const res = await batch(url, hs.map((h) => { const bn = votes.get(h)[0].log.blockNumber; return ['eth_getLogs', [{ address: landing, topics: [PUBLISHED_TOPIC, word(h)], fromBlock: bn, toBlock: bn }]]; }));
          hs.forEach((h, i) => { const l = Array.isArray(res[i]?.result) ? res[i].result.find((x) => Number(BigInt(x.topics?.[1] ?? 0)) === h) : null; if (l) votes.get(h).push({ url, key: keyOf(l), log: l }); });
        }), concurrency);
      }
    }
    const logDissent = new Set();
    // a held height whose new log two endpoints serve alike: Ethereum changed there (one endpoint alone is not believed, only named)
    for (const h of changed.keys()) {
      const v = verdict(h);
      if (v.ok && v.win[0].key !== keyByHeight.get(h)) {
        dropFrom(h); onReorg(h);
        st = { ...st, ...base, height, top, error: `Ethereum changed at Starfish block ${h}; reading from there again` };
        return;
      }
      logDissent.add(host(changed.get(h).url));
    }
    // take heights in order while each is settled and decodes
    let stop = null;
    const taken = served;
    for (let h = top + 1; h <= height; h++) {
      const v = votes.get(h), vd = verdict(h);
      vd.differ.forEach((x) => logDissent.add(x));
      if (!v.length) { stop = `no endpoint served block ${h}`; break; }
      if (!vd.ok) { stop = v.length === 1 ? `only one endpoint (${host(v[0].url)}) served block ${h}` : vd.win.some((x) => isTrusted(x.url)) || !vd.win.length ? `endpoints disagree about block ${h}` : `no endpoint from your list or the page's own served block ${h}`; break; }
      let blk; try { blk = blockFromLog(vd.win[0].log); } catch (e) { stop = `block ${h} is malformed (${e.message})`; break; }
      byHeight.set(h, blk); rawByHeight.set(h, vd.win[0].log); keyByHeight.set(h, vd.win[0].key); top = h;
      for (const x of vd.win) servedBy.add(host(x.url));
    }
    if (!stop && !readErr) covered = pinned;
    const tip = top ? byHeight.get(top) : null;
    const rootOk = top === height && (!height || String(tip?.noteRoot).toLowerCase() === String(rA.result).toLowerCase());
    const reached = top === height;
    if (rootOk) {
      // the run up to the contract's height leads to its note root: hand it out, and keep the new part for the next visit
      served = top;
      if (store && served > taken) store.put(Array.from({ length: served - taken }, (_, i) => [taken + 1 + i, rawByHeight.get(taken + 1 + i)])).catch(() => {});
    } else if (top === height) {
      // blocks that do not lead to the contract's note root are not handed out; what this browser kept is forgotten and read again
      if (store && kept) { store.clear().catch(() => {}); dropFrom(1); kept = 0; } else dropFrom(served + 1);
    }
    st = { ...base, height, top: served, noteRoot: rA.result, state: sA.result, agree: Math.min(hA.agree, rA.agree, sA.agree), hosts: hA.hosts, logHosts: [...servedBy], dissent: [...new Set([...dissent, ...logDissent])],
      error: stop || readErr || (reached && !rootOk ? `block ${height}'s note root differs from the contract's` : !reached ? `held up to block ${served} of ${height}` : null) };
  }
  function dropFrom(h) {
    for (const k of [...byHeight.keys()]) if (k >= h) { byHeight.delete(k); rawByHeight.delete(k); keyByHeight.delete(k); }
    top = Math.min(top, h - 1); served = Math.min(served, top); kept = Math.min(kept, top);
    if (store) store.dropFrom(h).catch(() => {});
    const below = rawByHeight.get(top);
    covered = below ? Number(BigInt(below.blockNumber)) : born - 1;
  }
  // `minGapMs`: a read that finished without a fault less than that long ago answers the next refresh as it is (the page asks for the chain several times in one
  // pass: the wallet's scan, the badge and the leader reads each do), since Ethereum has a new block every 12 s and Starfish one every few minutes. A read that
  // found a fault, or `refresh({ force: true })`, reads again at once.
  let doneAt = 0;
  const refresh = (o) => {
    if (running) return running;
    if (minGapMs && !o?.force && doneAt && Date.now() - doneAt < minGapMs) return Promise.resolve();
    return (running = sync().catch((e) => { st = { ...st, error: e?.message || String(e), at: Date.now() }; }).finally(() => { running = null; doneAt = st.error ? 0 : Date.now(); }));
  };
  return {
    refresh,
    // forget the blocks kept in this browser (they are read from Ethereum again)
    async forget() { if (running) await running; if (store) await store.clear().catch(() => {}); dropFrom(1); kept = 0; },
    kept: () => kept,
    status: () => ({ ...st }),
    // the newest Ethereum block the contract's figures were agreed at, and how many endpoints had to agree ({ pinned, quorum }), known before the logs are read
    pin: () => pin,
    height: () => served,
    page(from, limit = 100) {
      const out = [];
      for (let h = from; h < from + limit && h <= served && byHeight.has(h); h++) out.push(byHeight.get(h));
      return out;
    },
    logsFor(heights) { return heights.map((h) => (h <= served ? rawByHeight.get(h) : null)).filter(Boolean); },
    has: (h) => h <= served && byHeight.has(h),
    // any other logs (not checked by a second endpoint): [a, b] in windows, each from the endpoint that serves it
    async logs(filter, a, b) {
      const list = reachable([...new Set(urls())]), order = [...list].sort((x, y) => (caps.get(y) || window) - (caps.get(x) || window));
      if (b == null) b = Number(BigInt(await call(order[0], 'eth_blockNumber', []).catch(() => call(order[1] || order[0], 'eth_blockNumber', []))));
      const windows = [];
      for (let x = a; x <= b; x += window) windows.push([x, Math.min(b, x + window - 1)]);
      return (await pool(windows.map(([x, y]) => () => readRange(order, x, y, filter)), concurrency)).flatMap((g) => g.logs);
    },
  };
}
