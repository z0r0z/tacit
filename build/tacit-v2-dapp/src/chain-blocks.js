// Reads Starfish beta blocks from Ethereum alone. Every landing emits `Published(uint256 indexed height, bytes publicValues, Lists lists)` on the
// landing contract, so the note leaves, memos, nullifiers and deposit records of every block are public chain data. This turns those logs into
// the same block objects the leader node serves at /blocks, so the wallet can scan with no leader involved.
import { note as markAway, reachable } from './rpc.js';

export const PUBLISHED_TOPIC = '0x48e8ae899223da1e5ce9475cb52ee864ebe68cc2f92e86ed0c97fe7af17be6e4';
export const HEIGHT_SELECTOR = '0x0ef26743';   // height()
export const BORN_BLOCK = 26645808;            // the landing contract's deployment block
export const WINDOW = 9500;                    // blocks per getLogs call (public nodes cap the range)
const MEMO_LEN = 1152, LEAF_LEN = 32, DEPOSIT_LEN = 128, WORD = 32;

const unhex = (h) => {
  const s = String(h).replace(/^0x/, '');
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('malformed hexadecimal data');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
};
const hex = (u) => '0x' + Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
const num = (u, at) => {
  let v = 0n;
  for (let i = 0; i < WORD; i++) v = (v << 8n) | BigInt(u[at + i]);
  if (v > 0xffffffffn) throw new Error('an offset in a Published log is out of range');
  return Number(v);
};
const inside = (d, at, len) => { if (at < 0 || len < 0 || at + len > d.length) throw new Error('a Published log is shorter than it says'); };
const bytesAt = (d, at) => { inside(d, at, WORD); const n = num(d, at); inside(d, at + WORD, n); return d.subarray(at + WORD, at + WORD + n); };
const wordsAt = (d, at) => { inside(d, at, WORD); const n = num(d, at); inside(d, at + WORD, n * WORD); return d.subarray(at + WORD, at + WORD + n * WORD); };
const split = (u, size, what) => {
  if (u.length % size) throw new Error(`a Published log has ${what} that are not whole`);
  const out = [];
  for (let i = 0; i < u.length; i += size) out.push(hex(u.subarray(i, i + size)));
  return out;
};

// One Published log -> the block the leader serves (`height`, `noteRoot`, `leaves`, `memos`, `nullifiers`, `deposits`).
export function blockFromLog(log) {
  const d = unhex(log.data);
  const height = Number(BigInt(log.topics[1]));
  const pv = bytesAt(d, num(d, 0));
  if (pv.length < WORD * 17) throw new Error('A Published log with malformed public values.');
  const lists = num(d, WORD);
  const member = (i) => num(d, lists + WORD * i) + lists;   // offsets inside the Lists tuple are from its start
  const leaves = bytesAt(d, member(0)), memos = bytesAt(d, member(1)), nullifiers = wordsAt(d, member(2)), deposits = bytesAt(d, member(4));
  return {
    height,
    noteRoot: hex(pv.subarray(WORD * 3, WORD * 4)),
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
export function makeVerifiedChain({ urls, landing, born = BORN_BLOCK, window = WINDOW, conf = 2, overlap = 64, concurrency = 3, fetchImpl = (u, i) => fetch(u, i), timeoutMs = 20000, hedgeMs = 2500, callsOnly = [], store = null, trusted = () => null, solo = () => false, onReorg = () => {}, minGapMs = 0 }) {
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

  // how fast each endpoint answers (a moving average in ms; a timeout or a failure counts as the whole timeout), so reads go to the quick ones first
  const speed = new Map();
  const note = (url, ms) => speed.set(url, speed.has(url) ? 0.6 * speed.get(url) + 0.4 * ms : ms);
  const bySpeed = (list) => [...list].sort((x, y) => (omits.has(x) - omits.has(y)) || (speed.get(x) ?? timeoutMs / 2) - (speed.get(y) ?? timeoutMs / 2));
  async function post(url, body) {
    const t0 = Date.now();
    try { const j = await post1(url, body); note(url, Date.now() - t0); return j; } catch (e) { note(url, timeoutMs); markAway(url, e); throw e; }
  }
  async function post1(url, body) {
    for (let tries = 0; ; tries++) {
      const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      if ((res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) && tries < 2) { await sleep(800 * (tries + 1)); continue; }
      const text = await res.text();
      let j; try { j = JSON.parse(text); } catch { throw Object.assign(new Error(`http ${res.status}`), { status: res.status }); }
      if (!res.ok && !Array.isArray(j) && !j?.error) throw Object.assign(new Error(`http ${res.status}`), { status: res.status });
      return j;
    }
  }
  async function call(url, method, params) {
    const j = await post(url, { jsonrpc: '2.0', id: ++id, method, params });
    if (j?.error) throw Object.assign(new Error(String(j.error.message || 'rpc error')), { rpc: j.error });
    if (j?.result === undefined || j?.result === null) throw new Error('no result');
    return j.result;
  }
  // several calls in one request; an endpoint that will not take a batch gets them one at a time
  async function batch(url, list) {
    const ids = list.map(() => ++id);
    let j = null;
    try { j = await post(url, list.map(([method, params], i) => ({ jsonrpc: '2.0', id: ids[i], method, params }))); } catch { j = null; }
    if (!Array.isArray(j)) return Promise.all(list.map(([m, p]) => call(url, m, p).then((r) => ({ result: r }), (e) => ({ error: e }))));
    const got = new Map(j.map((x) => [x.id, x]));
    return ids.map((k) => { const x = got.get(k); return x && !x.error && x.result != null ? { result: x.result } : { error: new Error(x?.error?.message || 'no result') }; });
  }
  async function onMainnet(url) {
    if (!chainOf.has(url)) chainOf.set(url, call(url, 'eth_chainId', []).then((c) => BigInt(c) === 1n ? 'ok' : `chain ${BigInt(c)}`, () => { chainOf.delete(url); return 'no answer'; }));
    return chainOf.get(url);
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
    const list = bySpeed(order.filter((u) => !noLogs.has(u) || order.every((x) => noLogs.has(x)))).filter((url, _, all) => !((caps.get(url) || window) < Math.min(b - a + 1, 1000) && all.some((u) => (caps.get(u) || window) >= b - a + 1 && u !== url)));
    return new Promise((resolve, reject) => {
      const errors = []; let next = 0, live = 0, done = false, timer = null;
      const start = () => {
        clearTimeout(timer);
        if (done) return;
        if (next >= list.length) { if (!live) { done = true; reject(new Error(`No endpoint served Ethereum blocks ${a}..${b} (${errors.join('; ') || 'none set'}).`)); } return; }
        const url = list[next++]; live++;
        rangeFrom(url, filter, a, b).then((logs) => { live--; if (!done) { done = true; clearTimeout(timer); resolve({ url, logs }); } },
          (e) => { live--; errors.push(`${host(url)}: ${e?.message || e}`); start(); });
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

  async function sync() {
    if (!loaded) await loadKept();
    const q = solo() ? 1 : 2;
    // one URL per host: two paths on one server are one witness
    const list = [], hostsSeen = new Set();
    for (const u of reachable(urls())) { const k = host(u); if (!hostsSeen.has(k)) { hostsSeen.add(k); list.push(u); } }
    // an endpoint's chain id and its head are asked together (one round trip, not two); a head from an endpoint that is not on Ethereum mainnet is not used
    const probes = list.map((u) => ({ u, chain: onMainnet(u), head: call(u, 'eth_blockNumber', []).then((r) => ({ u, n: Number(BigInt(r)) }), () => null) }));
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
    const ask = (data) => Promise.all(current.map((u) => call(u, 'eth_call', [{ to: landing, data }, at]).then((r) => ({ host: host(u), trusted: isTrusted(u), result: r }), () => ({ host: host(u), trusted: isTrusted(u), result: null }))));
    const [hA, rA, sA] = (await Promise.all([ask(HEIGHT_SELECTOR), ask(NOTE_ROOT_SELECTOR), ask(STATE_SELECTOR)])).map((x) => agreement(x, q));
    const dissent = [...new Set([...hA.differ, ...rA.differ, ...sA.differ])];
    const base = { pinned, behind, ahead, dissent, quorum: q, asked: current.length, at: Date.now() };
    if (![hA, rA, sA].every((x) => x.taken)) {
      const why = dissent.length ? `endpoints disagree about the contract at Ethereum block ${pinned} (${dissent.join(', ')})`
        : Math.min(hA.agree, rA.agree, sA.agree) < q ? `${q === 1 ? 'no endpoint' : 'fewer than two endpoints'} answered for Ethereum block ${pinned}`
        : `no endpoint from your list or the page's own answered for Ethereum block ${pinned}`;
      st = { ...st, ...base, agree: Math.min(hA.agree, rA.agree, sA.agree), error: ahead.length ? `${why}; set aside, far ahead of the others: ${ahead.join(', ')}` : why };
      return;
    }
    const height = Number(BigInt(hA.result));
    if (top > height) dropFrom(height + 1);
    // read the new range (and an overlap below it, to see a reorg) from the endpoints that have reached the pinned block
    const from = Math.max(born, covered - overlap + 1), cands = new Map(), changed = new Map();
    const order = bySpeed(current);
    const windows = [];
    for (let a = from; a <= pinned; a += window) windows.push([a, Math.min(pinned, a + window - 1)]);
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
    (await pool(windows.map(([a, b]) => () => readRange(order, a, b).catch((e) => ({ error: e }))), concurrency)).forEach(take);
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
      for (const url of bySpeed(order.filter((u) => !noLogs.has(u)))) {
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
