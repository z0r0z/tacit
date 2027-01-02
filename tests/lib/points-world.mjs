// A stand-in world for the pages that read the points program's two seasons: season 1's service, season 2's service (behind /s2/ on the
// api host), a chain that answers eth_call and receipts, and a wallet that records what it is asked to send. Nothing here reaches a network.
//
//   const w = world();                       // w.s1 / w.s2 are what each service answers; w.events is the order of chain reads and sends
//   w.s2.claim = { body: {...} };            // or { status: 502 }, { hang: true }, { throws: true }, { empty: true }, { defer }
//   ...call the page...
//   w.log                                    // every request: { url, init }; one that came by the private route has init.road, 'all' or 'near' (the forwarders alone)
//   w.own                                    // the pages' own reads of a wallet (dapp/own-reads.js, the file itself) over that route; w.roadDown = true takes the route away
//   w.open()                                 // what named an account and did not come by the route (the zero address is nobody's: the pages ask it for the day's public figures)
//   w.at('2026-12-22T00:00:00Z')            // the clock (Date.now) stands still at that time; the world starts on 2026-12-20, before season 2
//   w.restore()
import { readFileSync } from 'node:fs';
import { JSDOM } from '../_jsdom.mjs';

export const USER = '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20';
export const D1 = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9', D2 = '0x6B310f010041d0865DC9b1bAbF83F8Cf6bA6eAe0';
export const S1_HOST = 'https://tacit-points.onrender.com', S2_BASE = 'https://api.tacit.finance/s2', API = 'https://api.tacit.finance';
export const E18 = 10n ** 18n;
export const TX = '0x' + 'ab'.repeat(32);
export const h32 = (byte) => '0x' + byte.repeat(32);                       // 0x + 64 hex digits
export const wordHex = (n) => BigInt(n).toString(16).padStart(64, '0');
export const claimData = (cum, proof) => '0x2f52ebb7' + wordHex(cum) + wordHex(64) + wordHex(proof.length) + proof.map((p) => p.slice(2)).join('');
export const claimBody = (distributor, cum, claimed, proof, address = USER) => ({ address, distributor, cumulativeAmount: String(cum), claimedWei: String(claimed), unclaimedWei: String(cum > claimed ? cum - claimed : 0n), proof });
export const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const defer = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// dapp/own-reads.js as it is, but for the road: `road(url, init, near)` carries each request.
const OWN_SRC = readFileSync(new URL('../../dapp/own-reads.js', import.meta.url), 'utf8'), ROUTE_LINE = /^const route = .*$/m;
if (!ROUTE_LINE.test(OWN_SRC)) throw new Error('dapp/own-reads.js no longer takes its route the way this stand-in expects');
export const ownReads = (road) => new Function('road', `${OWN_SRC.replace(ROUTE_LINE, 'const route = async () => ({ ownFetch: (o) => (url, init) => road(url, init, o?.nostr === false) });').replace(/^export /gm, '')}
return { ownFetch, ownFetchNear, ownJson };`)(road);

// One answer of a service: a body, or a failure of one of the ways a service fails.
function reply(spec, init) {
  if (spec && spec.hang) {
    // a service that never answers: it ends when the caller's own signal gives up on it. A timer is held while it waits (the timer behind AbortSignal.timeout does not keep a process
    // alive, so a test that only awaits the read would otherwise end with nothing to wake it), and a caller that set no signal at all fails the test after 3 s instead of hanging it.
    return new Promise((_, rej) => {
      const guard = setTimeout(() => rej(new Error('a request without a time limit was left waiting')), 3000);
      const end = () => { clearTimeout(guard); rej(Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' })); };
      if (init?.signal?.aborted) end(); else init?.signal?.addEventListener('abort', end, { once: true });
    });
  }
  if (spec && spec.defer) return spec.defer.promise.then((s) => reply(s, init));
  if (spec && spec.throws) return Promise.reject(new TypeError('Failed to fetch'));
  const status = spec?.status ?? 200;
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => { if (spec?.empty) throw new SyntaxError('Unexpected end of JSON input'); return spec ? spec.body : null; } });
}

export function world() {
  const w = {
    log: [], events: [], calls: [], sent: [],
    reads: [],                         // every claimed(address) the chain was asked, { to, data } (calls has the other eth_calls, the checks made before a claim)
    s1: { points: null, claim: null }, s2: { claim: { body: null }, points: { body: null } },
    claimed: {},                       // lower-case distributor -> lower-case account -> what claimed(account) answers
    revert: null,                      // (call) => a revert selector (without 0x) to answer an eth_call with, or null
    timeoutMs: 40,                     // what AbortSignal.timeout(n) is cut to, so a hanging service is given up on quickly
  };
  w.roadDown = false;
  w.own = ownReads((url, init = {}, near = false) => (w.roadDown ? Promise.reject(Object.assign(new Error('The private route is not answering. Try again in a minute.'), { routeDown: true }))
    : globalThis.fetch(url, { ...init, road: near ? 'near' : 'all' })));
  w.open = () => w.log.filter((r) => /0x(?!0{40})[0-9a-fA-F]{40}/.test(r.url) && !r.init.road).map((r) => r.url);
  const realFetch = globalThis.fetch, realTimeout = AbortSignal.timeout, realNow = Date.now;
  AbortSignal.timeout = (ms) => realTimeout.call(AbortSignal, Math.min(ms, w.timeoutMs));
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    w.log.push({ url, init });
    if (init.method === 'POST') {
      const q = JSON.parse(init.body);
      const ok = (result) => reply({ body: { jsonrpc: '2.0', id: q.id, result } }, init);
      if (q.method === 'eth_call') {
        const call = q.params[0];
        w.calls.push(call);
        const sel = String(call.data || '').slice(2, 10);
        if (sel === 'c884ef83') {                                                         // claimed(address): what the chain says this distributor paid out to the account
          w.reads.push(call);
          const who = ('0x' + String(call.data).slice(-40)).toLowerCase();
          return ok('0x' + wordHex(w.claimed[call.to.toLowerCase()]?.[who] ?? 0n));
        }
        w.events.push(['eth_call', call.to, call.data]);
        const bad = w.revert && w.revert(call);
        if (bad) return reply({ body: { jsonrpc: '2.0', id: q.id, error: { code: 3, message: 'execution reverted', data: '0x' + bad } } }, init);
        return ok('0x');
      }
      if (q.method === 'eth_getTransactionReceipt') return ok({ status: '0x1', transactionHash: q.params[0] });
      return ok('0x');
    }
    const u = new URL(url);
    let m;
    // /claim?chain=0, as the service answers it: the proof without its own read of the distributor, so the two amounts that need the read are null.
    // (w.flagIgnored: a service from before the flag, which answers in full.)
    const asked = (spec, kind) => (kind === 'claim' && u.searchParams.get('chain') === '0' && !w.flagIgnored && spec?.body && typeof spec.body === 'object' && !Array.isArray(spec.body) && 'claimedWei' in spec.body
      ? { ...spec, body: { ...spec.body, claimedWei: null, unclaimedWei: null } } : spec);
    if ((u.origin === S1_HOST || u.origin === API) && (m = u.pathname.match(/^\/(points|claim)\/(0x[0-9a-fA-F]{40})$/))) return reply(asked(w.s1[m[1]], m[1]), init);
    if (u.origin === API && (m = u.pathname.match(/^\/s2\/(points|claim)\/(0x[0-9a-fA-F]{40})$/))) return reply(asked(w.s2[m[1]], m[1]), init);
    return reply({ status: 404 }, init);
  };
  // the chain, as a page's own `call({ to, data, from })` reads it: the result, or a revert with its data (code 3, as the rewards page reports one)
  w.call = async (call) => {
    const sel = String(call.data || '').slice(2, 10);
    if (sel === 'c884ef83') {                                                           // claimed(address): what this distributor says it paid the account
      w.reads.push(call);
      if (w.claimedFails) throw new Error('rpc down');
      return '0x' + wordHex(w.claimed[call.to.toLowerCase()]?.[('0x' + String(call.data).slice(-40)).toLowerCase()] ?? 0n);
    }
    w.calls.push(call); w.events.push(['eth_call', call.to, call.data]);
    const bad = w.revert && w.revert(call);
    if (bad) throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' + bad });
    return '0x';
  };
  // the clock the pages read: held still, by default on a day before season 2 starts (2026-12-22 00:00 UTC), so no test depends on the day it is run
  w.at = (when) => { const ms = typeof when === 'number' ? when : Date.parse(when); Date.now = () => ms; };
  w.at('2026-12-20T12:00:00Z');
  w.restore = () => { globalThis.fetch = realFetch; AbortSignal.timeout = realTimeout; Date.now = realNow; };
  w.eth = {
    address: () => USER,
    connect: async () => USER,
    sendTx: async (tx) => { w.sent.push(tx); w.events.push(['send', tx.to, tx.data]); return TX; },
  };
  return w;
}

// A page with the one element the Points tab draws into.
export function mount() {
  const dom = new JSDOM('<!doctype html><body><div id="points-body"></div></body>');
  globalThis.document = dom.window.document;
  return { dom, body: dom.window.document.getElementById('points-body') };
}
