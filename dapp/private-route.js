// A page's side of the private route (docs/EVM-POOL.md "Private route"): whether it is available and on, and the fetch that carries a
// keeper's requests through it. The route hides a person's address from the relay (the keeper service and whatever hosts it); it does
// not hide it from the chain nodes a page reads through, or from any other service a page asks.
//
// Every request to a keeper goes through a forwarder, whoever makes it, and none is sent directly: a forwarder that does not answer is tried
// against the next one, and when none answers the request fails rather than show the address it hides.

import { isOnion, onionHttp, onTor } from './evm-pool-relays.js';

export const ROUTE = {
  keeper: 'https://tacit-evm-pool-keepers.onrender.com',   // the service whose pools (/<id>/evm-pool/keeper) the route carries
  id: 'k',                                                  // what the forwarders call that service
  gateway: '03dcc0e9c8f2f3f283831159600a0f1db2f615003a4d939999ff0e911894265a70',   // its gateway key, 33 bytes of hex (node worker-relay/src/sealed-keygen.js), key id 5c246719
  forwarders: ['https://tacit-evm-pool-forwarder.onrender.com', 'https://tacit-evm-pool-forwarder-2.onrender.com'],   // each forwarder's address
  nostr: ['wss://relay.primal.net', 'wss://nos.lol', 'wss://offchain.pub'],   // public Nostr relays that carry a request when no forwarder answers (docs/PRIVATE-ROUTE-NOSTR.md); empty: not used
  // the gateway for a wallet's own chain reads (worker-relay/src/evm-pool-rpc-gateway.js): a different service and key from the relay's, so the relay never sees them
  rpc: { url: 'https://tacit-evm-pool-rpc.onrender.com', id: 'r', gateway: '033b728ecb1b4ff06af1eaf111c0efe54e2cccedcb8febc458842f1f45cd79073a' },
  // the gateway for the relay's API (server/sealed-api.mjs): what a page asks of the relay (its quote, status, a job's submission) goes through a forwarder, so the API sees the forwarder's address
  api: { url: 'https://api.tacit.finance', id: 'a', gateway: '02e3ba0385d0b26d62b00ca895c8ab97ca1daa9cf7bd94b3770d244f72301b398c' },
  // the gateway for the Bitcoin shielded pool's relayer (worker-relay/src/lib/btc-pool-relay-sealed.js): its quote, submission and status carry an exit script and a spend. With no key named the
  // page asks the relayer directly, as it did before the route reached it
  btcPool: { url: 'https://tacit-btc-pool-relay-mainnet.onrender.com', id: 'b', gateway: '0271215c0818ffd9aa1db4a5b50ee38e66088080121198e8a1d2de65b81fdc9348' },
};

// Always on while the page names a gateway key and a forwarder: there is no setting to turn it off and no direct fallback. A request to the
// relay that no forwarder can carry fails, and is never sent in the open, which would show the address the route exists to hide.
export const available = () => !!(ROUTE.gateway && ROUTE.forwarders.length);
export const enabled = available;

let made = null;
const sealedModule = () => import('/sealed-request.js?cb=0d895f8f');
// Nostr, behind the forwarders, when the page names relays and this browser has a WebSocket. Its code and the signing it needs are four files, one behind the other, and it is
// asked only when no forwarder answers: so no request waits for it. It is fetched a few seconds after the route is first used, to be at hand if the site cannot be reached by the
// time it is needed, or at once when it is needed sooner.
let nostrCode = null;
const nostrModule = () => (nostrCode ||= import('/route-nostr.js?cb=1f088c3e').catch((e) => { nostrCode = null; throw e; }));
function nostrCarrier() {
  if (!ROUTE.nostr?.length || typeof WebSocket !== 'function') return null;
  const relays = ROUTE.nostr;
  let carrier = null;
  setTimeout(() => { nostrModule().catch(() => { /* asked for again when it is needed */ }); }, 6000)?.unref?.();
  return { relays, async carry(bytes, init) { carrier ||= (await nostrModule()).makeNostrCarrier({ relays }); return carrier.carry(bytes, init); } };
}
// The sealed fetch, made when it is first asked for
const sealed = () => (made ||= sealedModule()
  .then((m) => m.makeSealedFetch({ keeper: ROUTE.keeper, chainId: ROUTE.id, gateway: ROUTE.gateway, forwarders: ROUTE.forwarders, nostr: nostrCarrier() }))
  .catch((e) => { made = null; throw e; }));

// fetch for a keeper's URLs. Off, it is fetch. On, a request to the route's service goes through a forwarder, and a request to any other
// keeper is refused, not sent.
export function keeperFetch(url, init) {
  // A relay at an onion address is reached over Tor itself, as plain http (Tor encrypts it): no forwarder can carry it, and none is needed, for the relay sees
  // only Tor. A page that is not on Tor does not ask.
  if (isOnion(url)) return onTor() ? fetch(onionHttp(url), init) : Promise.reject(new Error('This relay is on Tor, and this page is not.'));
  if (!enabled()) return fetch(url, init);
  const u = String(url);
  if (u.startsWith(`${ROUTE.keeper}/`)) return sealed().then((f) => f(u, init));
  if (/\/evm-pool\/keeper(?:\/|$)/.test(u)) {
    // a relay the page has read from the relay registry goes the same way, sealed to its own key (dapp/route-community.js); any other is refused
    if (RELAYS.some((r) => u.startsWith(`${r.url}/`))) return community().then((c) => c.fetch(u, init));
    return Promise.reject(new Error('The private route does not reach this relay.'));
  }
  return fetch(url, init);
}

// Endpoints from the page's own curated registry (dapp/pay-registry.js): its forwarders and Nostr relays go first and the page's own stay behind them,
// so a dead one is passed over and none of the page's own is lost. Only a host this page's policy lets it reach is taken (the policy stays closed: a new
// host needs a page that names it). A change before the route is first used costs nothing; after, the route is built again on its next request.
const OWN_FORWARDERS = [...ROUTE.forwarders], OWN_NOSTR = [...ROUTE.nostr];
const policyHosts = () => {
  try {
    const m = globalThis.document?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
    const c = /(?:^|;)\s*connect-src([^;]*)/.exec(m);
    return c ? c[1].trim().split(/\s+/) : null;
  } catch { return null; }
};
const allowedHere = (u) => { const hs = policyHosts(); if (!hs) return true; try { const o = new URL(u).origin; return hs.includes(o) || hs.includes(`${new URL(u).protocol}//${new URL(u).host}`); } catch { return false; } };
export function setRouteEndpoints({ forwarders = [], nostr = [] } = {}) {
  const f = [...new Set([...(forwarders || []).filter((u) => /^https:\/\/[\w.-]+(?::\d{1,5})?$/.test(u) && allowedHere(u)), ...OWN_FORWARDERS])].slice(0, 8);
  const n = [...new Set([...(nostr || []).filter((u) => /^wss:\/\/[\w.-]+(?::\d{1,5})?$/.test(u) && allowedHere(u)), ...OWN_NOSTR])].slice(0, 8);
  const same = f.join() === ROUTE.forwarders.join() && n.join() === ROUTE.nostr.join();
  if (same) return false;
  ROUTE.forwarders = f; ROUTE.nostr = n; made = null; community_ = null; for (const k of Object.keys(routedMade)) delete routedMade[k];
  return true;
}

// The relays the relay registry lists that this page may reach through the route: { chainId, url, relayer }. A page names them as it reads the registry; the
// private route's key for each is fetched, and checked against the relayer's address, when it is asked for (and once ahead, now).
const RELAYS = [];
let community_ = null;
const community = () => (community_ ||= Promise.all([import('/route-community.js?cb=9d14649c'), sealedModule()])
  .then(([c, m]) => c.makeCommunityRoute({ relays: RELAYS, makeSealedFetch: m.makeSealedFetch, forwarders: ROUTE.forwarders }))
  .catch((e) => { community_ = null; throw e; }));
export function listRelays(chainId, list) {
  if (!enabled()) return;
  for (const k of list || []) {
    const url = String(k?.url ?? '').replace(/\/+$/, '');
    if (isOnion(url) || !/^https:\/\/[\w.-]+(?:\/[\w./-]*)?\/evm-pool\/keeper$/.test(url) || !/^0x[0-9a-fA-F]{40}$/.test(String(k?.relayer))) continue;
    if (!RELAYS.some((r) => r.url === url && r.chainId === Number(chainId))) RELAYS.push({ chainId: Number(chainId), url, relayer: k.relayer });
  }
  if (RELAYS.length) community().then((c) => c.warm()).catch(() => {});
}
// A wallet reads this to send without a reservation, which the route does not carry.
Object.defineProperty(keeperFetch, 'sealed', { get: enabled });

// A fetch for a JSON-RPC reader's nodes (dapp/json-rpc.js): each read goes to the keeper's /rpc through the route, so the node that answers sees the keeper's
// request and the keeper sees a forwarder, not the wallet; and only a read the route cannot carry goes to the node the reader named. That is the one place a request
// may go direct: a chain read is public data, and a page that stopped reading the chain whenever the route did would be of no use. A route that fails is left alone for
// a minute, so the page does not wait on it for every read. A refusal of a particular call (403: not a carried method, too wide a range) falls back for that call only, except a read that names the person's own (below).
const RPC_PAUSE_MS = 60_000, RPC_WAIT_MS = 6000;
// That minute, for one reader. It is not taken where the person's own connection was down or has only just come back: that says nothing of the route, and what they read next would go to a node in the open.
// A connection that comes back ends every rest there is. `start(true)`: the route itself answered that it cannot.
const LINE_SETTLES_MS = 10_000;
let lineUps = 0, lineUpAt = -Infinity;
globalThis.addEventListener?.('online', () => { lineUps++; lineUpAt = Date.now(); });
function roadRest(now) {
  let until = 0, ups = 0;
  return {
    get until() { return ups === lineUps ? until : 0; },
    get on() { return now() < this.until; },
    start(said = false) { if (!said && (globalThis.navigator?.onLine === false || Date.now() - lineUpAt < LINE_SETTLES_MS)) return; until = now() + RPC_PAUSE_MS; ups = lineUps; },
  };
}
const isLocal = (u) => { try { const h = new URL(u).hostname; return h === 'localhost' || h === '[::1]' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h); } catch { return true; } };

// A chain read that names something of the person's own: a fixed-pool note's commitment or nullifier hash, or a transaction they made. A node that answered it would learn which note or
// transaction is theirs, next to the address it was asked from, so a read like that is never asked of a node in the open: when the route cannot carry it, it fails (`RPC_OWN_DOWN`, `routeDown`) and the
// page shows the view as not checked, to be tried again. It is never answered as "not found" or "zero". `sensitive` of rpcFetch takes the request body and says whether to hold it so.
export const RPC_OWN_DOWN = 'The private route is not answering, so this was not checked. Try again in a minute.';
const ownDown = () => Object.assign(new Error(RPC_OWN_DOWN), { routeDown: true });
// fixed pools (dapp/fixed-pool-flow.js SEL, dapp/fixed-pool-pay.js DEPOSIT_TOPIC): commitments(bytes32), isSpent(bytes32), and the Deposit(bytes32,uint32,uint256) event, whose first argument is the commitment
const NOTE_SELECTORS = ['0x839df945', '0xe5285dcc'];
const DEPOSIT_TOPIC = '0xa945e51eec50ab98c161376f0db4cf2aeba3ec92755fe2fcd388bdbbb80ff196';
const callsOf = (body) => { try { const j = JSON.parse(typeof body === 'string' ? body : new TextDecoder().decode(body)); return (Array.isArray(j) ? j : [j]).filter((c) => c && typeof c === 'object'); } catch { return []; } };
// a read that carries a note commitment or a nullifier hash: an eth_call of a pool's `commitments`/`isSpent`, or a Deposit log filter that names a commitment
export const namesNote = (body) => callsOf(body).some((c) => {
  const p = Array.isArray(c.params) ? c.params : [];
  if (c.method === 'eth_call') return NOTE_SELECTORS.some((sel) => String(p[0]?.data ?? p[0]?.input ?? '').toLowerCase().startsWith(sel));
  if (c.method === 'eth_getLogs') { const t = p[0]?.topics; return Array.isArray(t) && String(t[0] ?? '').toLowerCase() === DEPOSIT_TOPIC && t.slice(1).some((x) => x != null); }
  return false;
});
// the same, and a transaction's receipt or body (the person's own deposit or withdrawal, named by its hash)
export const namesNoteOrTx = (body) => namesNote(body) || callsOf(body).some((c) => c.method === 'eth_getTransactionReceipt' || c.method === 'eth_getTransactionByHash');

// The person's own deposit boxes: whoever derives or loads a box's address (or its owner key) notes it here (the wallet: starfish-v2-wallet.js `markBox`), and any read that carries
// one is held like a `sensitive` one, by every reader, whatever it was made with. On globalThis, so copies of this module and of the wallet share one set.
export const namesBox = (body) => {
  const boxes = globalThis.__tacitBoxes;
  if (!boxes?.size || body == null) return false;
  const text = (typeof body === 'string' ? body : new TextDecoder().decode(body)).toLowerCase();
  for (const a of boxes) if (text.includes(a)) return true;
  return false;
};

export function rpcFetch(keeperBase, { fetchImpl = (u, i) => fetch(u, i), now = () => Date.now(), send = (u, i) => keeperFetch(u, i), ready = () => true, sensitive = null, voice = 0 } = {}) {
  const rest = roadRest(now);   // a route that fails is left alone for a minute, for this reader only
  return async (url, init = {}) => {
    const post = String(init.method || 'GET').toUpperCase() === 'POST', local = isLocal(url);
    // a read that names the person's own (see `namesNote`) is not given to a node when the road fails: it fails, and nothing is sent in the open
    const hold = post && !local && (namesBox(init.body) || !!sensitive?.(init.body));
    const direct = () => (hold ? Promise.reject(ownDown()) : fetchImpl(url, init));
    if (!keeperBase || !enabled() || !ready() || !post || local) return direct();
    if (rest.on) return direct();
    try {
      let timer;
      const r = await Promise.race([
        send(`${String(keeperBase).replace(/\/+$/, '')}/rpc${voice ? `?n=${voice}` : ''}`, { method: 'POST', body: init.body, signal: init.signal }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the route did not answer a chain read')), RPC_WAIT_MS); }),
      ]).finally(() => clearTimeout(timer));
      if (r.status === 200) return r;
      if (r.status >= 500 || r.status === 429) rest.start(true);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      rest.start();
    }
    return direct();
  };
}

// A wallet's own reads (the connected account's balance, the simulation of its deposit, a transaction's receipt, a name it looks up) go to a gateway of their
// own, sealed to its own key and carried by the same forwarders, and not to the relay: the relay sees a wallet's private side, this sees its public side, and no
// one service sees both. Anything it cannot carry goes to the node the reader named, as rpcFetch does.
// On the road the gateway picks the node, whatever url the reader names. A reader that compares answers gives each of its readers a `voice` (1 to 3): the gateway answers each from
// nodes of its own.
let walletMade = null;
const walletSealed = () => (walletMade ||= sealedModule().then((m) => m.makeSealedFetch({ keeper: ROUTE.rpc.url, chainId: ROUTE.rpc.id, gateway: ROUTE.rpc.gateway, forwarders: ROUTE.forwarders }))
  .catch((e) => { walletMade = null; throw e; }));
export function walletRpcFetch(chainId, opts = {}) {
  const base = ROUTE.rpc?.url ? `${ROUTE.rpc.url}/${chainId}/evm-pool/keeper` : null;
  return rpcFetch(base, { ...opts, ready: () => !!ROUTE.rpc?.gateway, send: (u, i) => walletSealed().then((f) => f(u, i)) });
}

// A fixed pool's withdrawal goes to a public ERC-4337 bundler (fixed-pool-paymaster.js), which would see the person's address and the recipient. Through the route the wallet-read gateway sends
// it, and the bundler sees the gateway. When the road fails, the person is asked (once a visit, by `ask`; the browser's confirm by default) whether to send it straight to the bundler, so the
// withdrawal stays possible; a "no" sends nothing and fails with "try again", and is not asked again while the road rests. A user operation sent twice is one (the EntryPoint runs it once),
// which the flow already relies on when a reply is lost.
const BUNDLER_URL = [[/^https:\/\/public\.pimlico\.io\/v2\/(\d{1,10})\/rpc$/, 'pimlico'], [/^https:\/\/api\.candide\.dev\/public\/v3\/(\d{1,10})$/, 'candide']];
export const BUNDLER_DIRECT_ASK = 'The private route to the bundler is not answering. Send the withdrawal to the bundler directly? The bundler will see your IP address.';
export const BUNDLER_DIRECT_NO = 'The private route to the bundler is not answering, so nothing was sent. Try again in a minute.';
const browserAsk = (text) => (typeof globalThis.confirm === 'function' ? !!globalThis.confirm(text) : true);
export function bundlerFetch({ fetchImpl = (u, i) => fetch(u, i), now = () => Date.now(), ask = browserAsk } = {}) {
  let skipUntil = 0, agreed = false, declinedUntil = 0;
  return async (url, init = {}) => {
    const hit = BUNDLER_URL.map(([re, name]) => [re.exec(String(url)), name]).find(([m]) => m);
    if (!hit || !ROUTE.rpc?.gateway || !enabled() || String(init.method || 'GET').toUpperCase() !== 'POST') return fetchImpl(url, init);
    if (now() >= skipUntil) {
      try {
        const f = await walletSealed();
        const r = await f(`${ROUTE.rpc.url}/${hit[0][1]}/evm-pool/keeper/bundler-${hit[1]}`, init);
        // a gateway that was refused or throttled by the bundler (every caller leaves from its one address) or that could not carry the call
        if (r.status === 404 || r.status === 403 || r.status === 429 || r.status >= 500) throw new Error('the route did not carry the bundler call');
        return r;
      } catch (e) {
        if (init.signal?.aborted) throw e;
        skipUntil = now() + RPC_PAUSE_MS;
      }
    }
    if (!agreed && (now() < declinedUntil || !(agreed = !!(await ask(BUNDLER_DIRECT_ASK))))) { declinedUntil = skipUntil; throw new Error(BUNDLER_DIRECT_NO); }
    return fetchImpl(url, init);
  };
}

// A fixed pool's deposit history through the route (dapp/fixed-pool-sync.js): the wallet-read gateway keeps it from the chain's logs and serves it in pages, so no outside host sees which
// pool a person reads or when. A page not ready yet (503) gives null, which sends the read to the next source; a road that fails does the same and is left alone for a minute.
export function poolHistory(chainId, { now = () => Date.now() } = {}) {
  let skipUntil = 0;
  return async ({ pool, from, n }) => {
    if (!ROUTE.rpc?.gateway || !enabled() || now() < skipUntil) return null;
    try {
      const f = await walletSealed();
      const r = await f(`${ROUTE.rpc.url}/${chainId}/evm-pool/keeper/history?pool=${pool}&from=${from}&n=${n}`);
      if (r.status === 503) return null;
      if (!r.ok) { skipUntil = now() + RPC_PAUSE_MS; return null; }
      return await r.json();
    } catch { skipUntil = now() + RPC_PAUSE_MS; return null; }
  };
}

// What a page asks of the relay's API, through the route: the same paths server/sealed-api.mjs carries. A request for one of them goes to a forwarder, sealed to the API's gateway key, and
// the API answers it as it would a direct one (an answer of its own, an error included, is the answer). A read the road fails to carry (no forwarder answers, or the gateway does not
// carry the path yet) goes straight to the API, and the road is left alone for a minute: a read names no one. A write (a job's submission, a vote) is never sent straight on its own:
// the road is tried each time, and when it fails the person is asked (once a visit, by `ask`), as bundlerFetch asks; a "no" prevents a direct retry, reports uncertain delivery, and is not asked
// again while the road rests. A job submitted twice is one job (its id is a hash of what it holds) and a vote sent twice is one vote, so a write the road dropped after the API had it is
// safe to send again.
const API_PATHS = [['GET', /^\/confidential\/(status|quote|relay|open|index|armed)$/], ['POST', /^\/confidential\/(submit|landed|arm|cancel)$/], ['POST', /^\/prover\/pool\/hold$/], ['POST', /^\/shop\/order$/], ['GET', /^\/prover\/board$/], ['POST', /^\/take-presig$/],
  ['POST', /^\/governance\/(proposal\/[0-9a-f]{64}\/vote|proposals)$/], ['POST', /^\/prover\/pool\/request$/], ['GET', /^\/prover\/pool\/result$/],
  ['GET', /^\/crossout\/(relay|minted)$/], ['POST', /^\/crossout\/relay$/], ['GET', /^\/reflection\/eth-state\/covers$/],
  // pool v2's relayer (dapp/pool-v2/relay.js): its terms, a spend's state (asked by the job's id, a hash of the spend) and a quote (the asset about to be spent) are reads that
  // name what the person does, so when the road fails they are asked about like a write ('named'); a submission (the proven spend) is a write
  ['GET', /^\/pool-v2\/relay\/(info|status)$/, 'named'], ['POST', /^\/pool-v2\/relay\/quote$/, 'named'], ['POST', /^\/pool-v2\/relay\/submit$/],
  // the v2 node (server/v2-node.mjs): what a wallet reads of it (fee, state, blocks, deposits, a spend's receipt, the address book) and the posting of a spend, a forced spend, an address or a registration
  ['GET', /^\/v2\/(fee|state|blocks|deposits|pending-notes|exodus)$/], ['GET', /^\/v2\/(receipt|address|register)\/\w[\w:.-]{0,159}$/], ['POST', /^\/v2\/(spend|forced|address|register)$/],
  ['GET', /^\/v2-beta\/(fee|state|blocks|deposits|pending-notes|exodus)$/], ['GET', /^\/v2-beta\/(receipt|address|register)\/\w[\w:.-]{0,159}$/], ['POST', /^\/v2-beta\/(spend|forced|address|register)$/],
  // the relay that completes a Starfish deposit box (server/starfish-move.mjs)
  // the Tide Pool's node (under /tide/, server/v2-node.mjs) and the relay that completes its deposit boxes (server/tide-move.mjs)
  ['GET', /^\/tide\/(fee|state|blocks|deposits|pending-notes|exodus)$/], ['GET', /^\/tide\/(receipt|address|register)\/\w[\w:.-]{0,159}$/], ['POST', /^\/tide\/(spend|forced|address|register)$/],
  ['GET', /^\/tide-move\/(quote(?:-[234])?|owed-[1-4]\/0x[0-9a-f]{40}|status\/[0-9a-f]{64})$/], ['POST', /^\/tide-move\/complete$/],
  ['GET', /^\/tide-move\/(exit-quote-[124]|exit\/0x[0-9a-f]{40})$/], ['POST', /^\/tide-move\/exit$/],
  ['GET', /^\/starfish-move\/(quote|quote-eth|quote-dai|quote-wsteth|status\/[0-9a-f]{64})$/], ['POST', /^\/starfish-move\/complete$/],
  // a private swap handed to that relay to run (server/starfish-swap.mjs): its quote, the hand-over, the deposits prepared ahead for what it pays, and where it stands
  ['GET', /^\/starfish-move\/(swap-quote-[134]-[134]|swap-quote-any-[1-4]|swap-quote-buy-[12]|swap\/0x[0-9a-f]{40})$/], ['POST', /^\/starfish-move\/swap(-arrive)?$/]];
export const API_DIRECT_ASK = 'The private route to the relay is not answering. Send this request to the relay directly? The relay will see your IP address.';
export const API_DIRECT_NO = 'No direct request was sent. The private request may still have reached the relay. Check its status before retrying.';
// the gateway's answer for a path it does not carry (worker-relay/src/lib/evm-pool-keeper-sealed.js): the request did not reach the API
const NOT_CARRIED = 'this request is not carried on the private route';
const notCarried = async (r) => r.status === 403 && (await r.clone().json().catch(() => null))?.error === NOT_CARRIED;
// The sealed fetch for a service the page reaches through its own gateway (ROUTE[name]: its url, id and key), made when first asked for and kept; a route that is built again after
// setRouteEndpoints changes the forwarders is made anew. `nostr: false`: one that goes by the forwarders alone.
const routedMade = {};
const routedSealed = (name, nostr = true, key = nostr ? name : `${name} near`) => (routedMade[key] ||= sealedModule()
  .then((m) => m.makeSealedFetch({ keeper: ROUTE[name].url, chainId: ROUTE[name].id, gateway: ROUTE[name].gateway, forwarders: ROUTE.forwarders, nostr: nostr ? nostrCarrier() : null }))
  .catch((e) => { delete routedMade[key]; throw e; }));
// fetch for a service's carried paths (`paths`: [method, anchored path pattern]) through its gateway, ROUTE[name]. A request to another host or path is fetched as it was.
// `readDirect: false`: a read the road cannot carry fails ("not available right now") instead of going straight, for a read that names the person's own script or address.
// `readWait`: how long a read is waited on before it counts as the road not answering. `restOnSlow: false`: a read slower than that fails without leaving the road alone for a minute (a slow explorer
// behind the road is not a road that failed), so one slow read does not switch off every other.
// `nostr: false`: a read no page needs, which fails when no forwarder answers and opens no socket to the public relays.
// The fetch it returns has `carries(url, init)`: whether that request is one of the carried ones, for a caller that sends nothing the road does not carry (dapp/pool-v2/relay.js).
function routedFetch(name, paths, { fetchImpl = (u, i) => fetch(u, i), now = () => Date.now(), ask = browserAsk, readDirect = true, readWait = RPC_WAIT_MS * 2, restOnSlow = true, nostr = true } = {}) {
  const rest = roadRest(now);
  let agreed = false, declinedUntil = 0, asking = null;
  const consent = () => (asking ||= Promise.resolve().then(() => ask(API_DIRECT_ASK)).then((answer) => {
    agreed = !!answer;
    if (!agreed) declinedUntil = now() + RPC_PAUSE_MS;
    return agreed;
  }).finally(() => { asking = null; }));
  const waitForConsent = (signal) => {
    signal?.throwIfAborted();
    const decision = consent();
    if (!signal) return decision;
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      decision.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
  };
  // the carried path's entry, or null for another host, another path, or a page with no road
  const carried = (url, init = {}) => {
    const u = String(url), base = ROUTE[name]?.url;
    if (!base || !ROUTE[name].gateway || !enabled() || !u.startsWith(`${base}/`)) return null;
    const method = String(init.method || 'GET').toUpperCase(), path = u.slice(base.length).split('?')[0];
    return paths.find(([m, re]) => m === method && re.test(path)) ?? null;
  };
  return Object.assign(async (url, init = {}) => {
    init.signal?.throwIfAborted();
    const direct = () => fetchImpl(url, init);
    const u = String(url), method = String(init.method || 'GET').toUpperCase();
    const hit = carried(url, init);
    if (!hit) return direct();
    // a POST that only reads (an entry marked 'read') is a read: it is waited on, and when the road fails it fails, not asks (its optional fourth member is how long it is waited on).
    // A read marked 'named' names what the person does: it is waited on like a read, but when the road fails the person is asked, as for a write.
    const named = hit[2] === 'named';
    const read = method === 'GET' || hit[2] === 'read' || named;
    const wait = hit[3] || readWait;
    if (!read || !rest.on) {
      try {
        let timer;
        const go = routedSealed(name, nostr).then((f) => f(u, init));
        // a read is not waited on for long; a write is, by the caller's own deadline
        const r = read
          ? await Promise.race([go, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('the route did not answer a read of the relay'), { slow: true })), wait); })]).finally(() => clearTimeout(timer))
          : await go;
        if (await notCarried(r)) throw new Error('the route does not carry this request');
        return r;
      } catch (e) {
        if (init.signal?.aborted) throw e;
        if (!(e?.slow && !restOnSlow)) rest.start();
      }
    }
    if (read && !named) { if (!readDirect) throw new Error(ESPLORA_DOWN); return direct(); }
    if (!agreed && (now() < declinedUntil || !(await waitForConsent(init.signal)))) {
      // Keep a refusal quiet while failed writes continue, as before consent was shared.
      declinedUntil = Math.max(declinedUntil, rest.until);
      throw Object.assign(new Error(API_DIRECT_NO), { routeDown: true });
    }
    init.signal?.throwIfAborted();
    return direct();
  }, { carries: (url, init) => !!carried(url, init) });
}
// A Bitcoin read (/chain/main/...) is esploraFetch's, never this one's: it is refused here, so it cannot be sent straight to the API when the road fails.
export const apiFetch = (opts) => {
  const f = routedFetch('api', API_PATHS, opts);
  return Object.assign((url, init) => (ROUTE.api?.url && String(url).startsWith(`${ROUTE.api.url}/chain/main/`) ? Promise.reject(new Error('A Bitcoin read goes through esploraFetch.')) : f(url, init)), { carries: f.carries });
};

// A read of the person's own Bitcoin script, address or transaction (dapp/esplora-route.js): the relay's /chain reads, carried by the same gateway, so the explorer behind them sees the relay and the relay
// sees a forwarder. These never go straight when the road fails (a read names no one here, but this one does): they fail, and the page shows the view as not available right now.
// `allowDirect: true` is for a caller that has asked the person.
export const ESPLORA_DOWN = 'Bitcoin history is not available right now. Try again in a minute.';
// Kept out of API_PATHS, so a plain apiFetch can never fall back direct for these (the same pattern as server/sealed-api.mjs API_CARRIED; tests/route-api.test.mjs checks the two lists together).
const ESPLORA_PATHS = [
  ['GET', /^\/chain\/main\/(?:scripthash\/[0-9a-f]{64}\/txs(?:\/chain\/[0-9a-f]{64})?|tx\/[0-9a-f]{64}(?:\/(?:status|hex|outspends|outspend\/\d{1,6}))?|address\/[a-zA-Z0-9]{14,90}(?:\/(?:utxo|txs|txs\/mempool|txs\/chain(?:\/[0-9a-f]{64})?))?)$/],
  // a transaction as two different explorers show it (the API asks both and answers 200 only when they agree): what a page reads before it locks funds on another chain against a Bitcoin lock
  ['GET', /^\/chain\/main\/lock\/[0-9a-f]{64}$/],
  // many of those reads in one POST (dapp/esplora-batch.js): a read, so it fails rather than asks when the road does, and waited on for as long as the API gives a batch
  ['POST', /^\/chain\/main\/batch$/, 'read', 50_000],
  // a signed transaction to broadcast (the API sends it to the explorers): a write, so when the road fails the person is asked before it goes straight to the API, and a "no" prevents a direct retry
  ['POST', /^\/chain\/main\/broadcast$/],
  // what the wallet reads of the API's own index of Tacit transactions for its coins (the same road, so the API sees a forwarder): a note's history in one answer, and the notes an address holds
  ['POST', /^\/chain\/tac\/ancestry$/, 'read', 40_000],
  ['GET', /^\/chain\/tac\/notes$/]];
// whether an esplora path (/tx/<txid>, /address/<addr>/utxo, /scripthash/<hash>/txs ...) is one the road carries: a path that names the person's own script, address or transaction
export const esploraCarries = (path) => ESPLORA_PATHS.some(([m, re]) => m === 'GET' && re.test(`/chain/main${String(path).split('?')[0]}`));
// An explorer read may be slow (the relay asks several): it is waited on past the page's own 20 s read limit (dapp/esplora-route.js), and a read that runs long does not leave the road alone, so one slow
// explorer does not switch off every other read.
const ESPLORA_WAIT_MS = 25_000;
export const esploraFetch = ({ allowDirect = false, ...opts } = {}) => routedFetch('api', ESPLORA_PATHS, { readWait: ESPLORA_WAIT_MS, restOnSlow: false, ...opts, readDirect: allowDirect });

// What a page asks of the Bitcoin shielded pool's relayer, through the route: the same paths worker-relay/src/lib/btc-pool-relay-sealed.js carries, under the same policy as apiFetch. A
// quote or a submission holds the exit script and the spend, so a write is asked about before it is ever sent straight. A payload submitted twice is one (its id is a hash of what it holds).
const BTC_POOL_PATHS = [['GET', /^\/btc-pool\/relay\/info$/], ['POST', /^\/btc-pool\/relay\/(quote|submit)$/], ['GET', /^\/btc-pool\/relay\/status\/[0-9a-f]{32}$/]];
export const btcPoolFetch = (opts) => routedFetch('btcPool', BTC_POOL_PATHS, opts);

// The pool v2 swap provider (fastbridge-lp/v2), which the relay's API carries under /swap-lp/ (server/index.mjs, off until SWAP_LP_URL names it): the provider sees the API, the API a
// forwarder. A request names the person's swap (its amounts, its Bitcoin lock, its escrow lock), so none ever goes straight: when the road fails it fails, and so does a request for
// any other host or path. The same list is in server/sealed-api.mjs (tests/route-api.test.mjs checks the two together).
export const SWAP_LP_BASE = `${ROUTE.api.url}/swap-lp`;
const SWAP_LP_PATHS = [
  ['GET', /^\/swap-lp\/v2\/info$/, 'named'], ['POST', /^\/swap-lp\/v2\/(quote|swaps)$/, 'named'],
  ['GET', /^\/swap-lp\/v2\/swaps\/(?:[0-9a-f]{64}-0|0x[0-9a-f]{64})$/, 'named'], ['POST', /^\/swap-lp\/v2\/swaps\/(?:[0-9a-f]{64}-0|0x[0-9a-f]{64})\/(nonce|sign|refund)$/, 'named']];
export const SWAP_LP_DOWN = 'The private route to the swap provider is not answering, so nothing was sent to it. Try again in a minute.';
export function swapLpFetch(opts = {}) {
  const refuse = () => Promise.reject(Object.assign(new Error(SWAP_LP_DOWN), { routeDown: true }));
  const f = routedFetch('api', SWAP_LP_PATHS, { ...opts, fetchImpl: refuse, ask: () => false });
  return (url, init) => (f.carries(url, init) ? f(url, init).catch((e) => (init?.signal?.aborted ? Promise.reject(e) : refuse())) : refuse());
}

// A wallet's NFTs, their pictures and the one it has chosen as its own (dapp/own-nfts.js, dapp/pfp.js), through the same gateway. Each of them names the wallet, the list and the choice by its
// address and the pictures by who holds them, so none ever goes straight: when the road fails they fail, nobody is asked to send them in the open, and the page says so. The same list is in
// server/sealed-api.mjs.
const NFT_PATHS = [['GET', /^\/nft\/holdings$/], ['GET', /^\/nft\/art$/], ['GET', /^\/profile\/pfps$/], ['POST', /^\/profile\/pfp$/]];
export const NFT_DOWN = 'The private route is not answering. Try again in a minute.';
function strictFetch(paths, opts) {
  const refuse = () => Promise.reject(Object.assign(new Error(NFT_DOWN), { routeDown: true }));
  const f = routedFetch('api', paths, { readWait: ESPLORA_WAIT_MS, restOnSlow: false, ...opts, fetchImpl: refuse, ask: () => false });      // (a picture made for the first time can take its collection's server many seconds)
  return (url, init) => (f.carries(url, init) ? f(url, init).catch((e) => (init?.signal?.aborted ? Promise.reject(e) : refuse())) : refuse());
}
export const nftFetch = (opts = {}) => strictFetch(NFT_PATHS, opts);

// What our services say of one wallet (dapp/own-reads.js): its points, their days and its claim in either season, its part in a season's campaign, who it votes through, and whether it may post in the
// chat. Each names the wallet, so none ever goes straight, as with its NFTs. The same list is in server/sealed-api.mjs.
const OWN_PATHS = [
  ['GET', /^\/(?:s2\/)?(?:points\/0x[0-9a-fA-F]{40}(?:\/days)?|claim\/0x[0-9a-fA-F]{40})$/], ['GET', /^\/s[12]\/(?:lp|mine|tethbtc(?:\/pool)?)$/],
  ['GET', /^\/governance\/delegation$/], ['GET', /^\/chat\/eligible$/], ['POST', /^\/chat\/eligible$/, 'read'],
  // and what it signs or sends: a vote, a delegation, a count asked for a proposal, a chat post and the rest of what the chat takes, and what the points service is handed
  ['POST', /^\/governance\/(proposal\/[0-9a-f]{64}\/vote|proposals)$/], ['POST', /^\/governance\/delegate$/], ['POST', /^\/governance\/proposal\/[0-9a-f]{64}\/finalize$/], ['POST', /^\/chat(?:\/(?:mod|here|revoke|link))?$/],
  ['POST', /^\/s1\/(?:tethbtc(?:\/pool)?\/register|starfish\/box-(?:bind|claim)|tasks\/claim)$/]];
export const ownFetch = (opts = {}) => strictFetch(OWN_PATHS, opts);
