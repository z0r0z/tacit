// A page's reads of the Bitcoin explorers for a person's own script, address or transaction (the history of a cBTC wallet, an address's coins, a transaction's status), through the
// private route: the relay's /chain/main reads, carried by the API gateway (dapp/private-route.js esploraFetch). The explorer sees the relay, the relay sees a forwarder, and no
// service sees both a person's address and the script it asks about.
//
// A read the road cannot carry is not sent straight to an explorer or to the relay: it fails, and the page shows the view as not available right now (never as empty).
// Only reads that name nothing of the person (a fee rate, the chain tip) are not carried; they go where they always did.
import { ROUTE, enabled, esploraFetch, esploraCarries, ESPLORA_DOWN, API_DIRECT_NO } from './private-route.js';
import { makeEsploraBatcher } from './esplora-batch.js';

export { esploraCarries, ESPLORA_DOWN, API_DIRECT_NO };

// With no API gateway named by the page, the reads go as they always did.
export const esploraRouted = () => !!(ROUTE.api?.url && ROUTE.api.gateway && enabled());

let shared = null;
const fetcher = () => (shared ||= esploraFetch());   // one for the page: a road that failed rests for every read

// { bases, fetchImpl } for makeBtcHistoryProvider (dapp/confidential-recovery-btc.js), or null for a page the route does not reach. Mainnet only.
export function esploraRoute(hrp = 'bc') {
  if (hrp !== 'bc' || !esploraRouted()) return null;
  return { bases: [`${ROUTE.api.url}/chain/main`], fetchImpl: (u, i) => fetcher()(u, i) };
}

// One read of an esplora path ('/tx/<txid>/status', '/address/<addr>/utxo'): the Response when the path is one the road carries, or null when the page reads it the way it did (a path that names
// nothing of the person, or a page the route does not reach). A road that fails throws ESPLORA_DOWN.
export function esploraRead(path, init = {}) {
  if (!esploraRouted() || !esploraCarries(path)) return null;
  return fetcher()(`${ROUTE.api.url}/chain/main${path}`, init);
}

// The parsed answer of one read, as { value }, or null when the page reads this path the way it did. A refusal of the explorer (a transaction it does not know: 404) throws with its status, and
// a road that fails throws ESPLORA_DOWN, so a caller that treats a thrown read as "unknown" shows the view as not available right now and never as empty.
export async function esploraGet(path, as = 'json', init = {}) {
  const p = esploraRead(path, { signal: AbortSignal.timeout(20_000), ...init });
  if (!p) return null;
  const r = await p;
  if (!r.ok) throw Object.assign(new Error(`explorer ${r.status}`), { status: r.status });
  return { value: await (as === 'json' ? r.json() : r.text()) };
}

// A read of an esplora path ('/tx/<txid>', '/address/<addr>/utxo') that goes with the others asked at the same moment in one request (dapp/esplora-batch.js): for a pass that reads
// hundreds (the wallet's holdings scan). The Response when the path is one the road carries, null when the page reads it the way it did; a road that fails throws ESPLORA_DOWN, as above.
let batcher = null;
const batched = () => (batcher ||= makeEsploraBatcher({
  down: ESPLORA_DOWN,
  get: (path, init) => fetcher()(`${ROUTE.api.url}/chain/main${path}`, init),
  post: (body) => fetcher()(`${ROUTE.api.url}/chain/main/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
}));
export function esploraBatchRead(path) {
  if (!esploraRouted() || !esploraCarries(path)) return null;
  return batched().read(String(path));
}

// A read of the API's own index of Tacit transactions for the wallet's coins (/chain/tac/ancestry: a note's history in one answer; /chain/tac/notes?address=: the notes an address holds), by the
// full URL the page would have asked directly. The Response when the URL is the API's and the road carries it, null when the page reads it the way it did; a road that fails throws ESPLORA_DOWN.
export function esploraTacRead(url, init = {}) {
  if (!esploraRouted() || !String(url).startsWith(`${ROUTE.api.url}/chain/tac/`)) return null;
  return fetcher()(String(url), init);
}

// A signed Bitcoin transaction (hex) broadcast through the private route: the API sends it to the explorers (worker/src/index.js handleChainMainBroadcast), so no explorer sees the person's address
// with the transaction. `esploraBroadcaster({ ask, fetchImpl })` makes the sender (a page keeps one: a road that failed rests for every send, and a "no" is not asked again while it rests). It gives
// null when the page names no API gateway (the page then sends as it did), else a promise of:
//   - the Response (the explorer's own answer: 200 and the txid, or its status and words), or
//   - null when the person agreed to send it straight to the public explorers: the caller then sends it the way it did before the route (to the explorers, with the person's IP address).
// When the road fails the person is asked (`ask`, the browser's confirm by default; with no way to ask the answer is no) whether to send it straight to the API, which then sees the IP address; a "no"
// sends nothing and throws API_DIRECT_NO. When that call to the API fails too (no answer, 429, a 5xx) they are asked a second time whether to send it straight to the public explorers; a "no" again
// sends nothing and throws API_DIRECT_NO. A transaction too large for the road (the sealed request holds 64 KiB) is not tried on it: they are asked once, with that said. In every case the caller keeps the
// signed transaction to send later. A transaction sent twice is one (an explorer answers "already known").
export const BROADCAST_DIRECT_ASK = 'The private route is not answering. Send this Bitcoin transaction to the relay directly? The relay will see your IP address with it.';
export const BROADCAST_EXPLORERS_ASK = 'The relay did not take this Bitcoin transaction. Send it straight to the public Bitcoin explorers? They will see your IP address with it.';
export const BROADCAST_BIG_ASK = 'This Bitcoin transaction is too large for the private route. Send it straight to the public Bitcoin explorers? They will see your IP address with it.';
export const BROADCAST_BIG_NO = 'This Bitcoin transaction is too large for the private route and was not sent to the public explorers, so nothing was sent.';
// the most hex characters the road carries (the sealed request holds 65536 bytes, with the method, the path and the quoting around the hex)
export const BROADCAST_ROAD_MAX_HEX = 65_000;
const confirmAsk = (text = BROADCAST_DIRECT_ASK) => (typeof globalThis.confirm === 'function' ? !!globalThis.confirm(text) : false);
export function esploraBroadcaster({ ask = confirmAsk, fetchImpl = (u, i) => fetch(u, i), now = () => Date.now(), ...opts } = {}) {
  const calls = new WeakMap();   // each send's own record, found by the init it passes down
  // the road's fallback to the API itself: a call that gets no answer, a 429 or a 5xx did not take the transaction
  const direct = async (u, i) => {
    const st = calls.get(i);
    try { const r = await fetchImpl(u, i); if (st && (r.status === 429 || r.status >= 500)) st.apiFailed = true; return r; } catch (e) { if (st) st.apiFailed = true; throw e; }
  };
  const send = esploraFetch({ ...opts, now, fetchImpl: direct, ask: async () => !!(await ask(BROADCAST_DIRECT_ASK)) });
  let explorersAgreed = false, declinedUntil = 0;
  const askExplorers = async (text) => {
    if (explorersAgreed) return true;
    if (now() < declinedUntil) return false;
    if (await ask(text)) return (explorersAgreed = true);
    declinedUntil = now() + 60_000;
    return false;
  };
  return (hex, init = {}) => {
    if (!esploraRouted()) return null;
    const h = String(hex);
    return (async () => {
      if (h.length > BROADCAST_ROAD_MAX_HEX) { if (await askExplorers(BROADCAST_BIG_ASK)) return null; throw new Error(BROADCAST_BIG_NO); }
      const st = { apiFailed: false };
      const i = { signal: AbortSignal.timeout(60_000), ...init, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(h) };
      calls.set(i, st);
      let r = null;
      try { r = await send(`${ROUTE.api.url}/chain/main/broadcast`, i); } catch (e) { if (!st.apiFailed) throw e; }
      if (!st.apiFailed) return r;
      if (await askExplorers(BROADCAST_EXPLORERS_ASK)) return null;
      throw new Error(API_DIRECT_NO);
    })();
  };
}
let casting = null;
export const esploraBroadcast = (hex, init) => (casting ||= esploraBroadcaster())(hex, init);
// What a Bitcoin driver (dapp/fastbridge-btc.js, dapp/cbtc-lock-mint.js) is given by a page that reaches the route: its reads of a transaction, an output or an address, and its broadcast. Each is null where the
// page does not reach the route, and the driver then reads and sends as it did.
export const esploraBtcRoute = { read: (path, init) => esploraRead(path, init), broadcast: (hex, init) => esploraBroadcast(hex, init) };
