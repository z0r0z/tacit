// A page's reads of the Bitcoin explorers for a person's own script, address or transaction (the history of a cBTC wallet, an address's coins, a transaction's status), through the
// private route: the relay's /chain/main reads, carried by the API gateway (dapp/private-route.js esploraFetch). The explorer sees the relay, the relay sees a forwarder, and no
// service sees both a person's address and the script it asks about.
//
// A read the road cannot carry is not sent straight to an explorer or to the relay: it fails, and the page shows the view as not available right now (never as empty).
// Only reads that name nothing of the person (a fee rate, the chain tip) are not carried; they go where they always did.
import { ROUTE, enabled, esploraFetch, esploraCarries, ESPLORA_DOWN } from './private-route.js';

export { esploraCarries, ESPLORA_DOWN };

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
