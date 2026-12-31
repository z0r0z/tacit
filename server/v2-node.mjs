// The v2 node (TacitBlocks v2's leader and node, starfish-leader/) behind the relay's API, so a page reaches it through the private route
// (server/sealed-api.mjs) and the node sees this service, never the person. V2_NODE_URL names the node; without it /v2/ is not served.
//
// Only what a wallet asks of the node is carried: its fee and state, the blocks and deposits it scans, a spend's receipt, the exodus reads,
// the address book and registrations, and the posting of a spend, a forced spend, an address or a registration. The leader's own calls
// (build, landed, caps, ...) are not reachable this way. Each request goes on with the caller's address as this service counts it (behind a
// forwarder: the day's token address) in one header the node is told to read (TACIT_NODE_CLIENT_HEADER), so the node's per-client limits
// still tell callers apart without learning who they are. With TACIT_NODE_PROXY_SECRET (the same value on the node) the request also carries it in x-tacit-proxy,
// and the node reads the client header from a request that holds it alone: any other caller is its own address, so no one can name another's.
import { clientIpFrom } from './harness.mjs';

export const V2_CARRIED = [
  ['GET', /^\/v2\/(fee|state|blocks|deposits|pending-notes|exodus)$/],
  // an id starts with a letter or a digit: `.` and `..` are dot segments, which the forwarded address would resolve away (`/receipt/..` is the node's `/`)
  ['GET', /^\/v2\/(receipt|address|register)\/\w[\w:.-]{0,159}$/],
  ['POST', /^\/v2\/(spend|forced|address|register)$/],
];
// the same calls for the node of the Starfish beta, served under /v2-beta/ (V2_BETA_NODE_URL names it); /v2/ stays the alpha's
export const V2_BETA_CARRIED = V2_CARRIED.map(([m, re]) => [m, new RegExp(re.source.replace('v2', 'v2-beta'))]);
// and for the Tide Pool's node, served under /tide/ (TIDE_NODE_URL names it)
export const TIDE_NODE_CARRIED = V2_CARRIED.map(([m, re]) => [m, new RegExp(re.source.replace('v2', 'tide'))]);
export const V2_CLIENT_HEADER = 'x-tacit-v2-client';
const BODY_MAX = 1 << 20;   // the node's own limit on a body
const json = (res, code, body) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

// → (nodeReq, nodeRes) => Promise, for a request under /v2/; null when no node is named.
/// Other seat holders' nodes that a posted spend is also handed to (V2_PEER_NODES, comma apart): https origins on a DNS name only. A spend names no leader,
/// so a copy in each leader's mempool lets whichever leads the slot land it, and the one that does not drops it when the block lands.
export function peerBases(list) {
  const out = [];
  for (const raw of String(list || '').split(',')) {
    let u; try { u = new URL(raw.trim()); } catch { continue; }
    if (u.protocol !== 'https:' || u.username || u.password || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]*$/i.test(u.hostname)) continue;
    if (!out.includes(u.origin)) out.push(u.origin);
  }
  return out;
}

/// Posts a spend to the node from this service itself (the Starfish relay bringing a swap's coin in for its owner, server/starfish-swap.mjs): as the proxy
/// below forwards a page's, with `client` in the one header the node counts callers by, and handed on to the peers once the node has taken it.
/// → (payload hex, client) => { status, body: the node's JSON answer or null }; null when no node is named.
export function makeV2NodePoster({ url, env = {}, fetchImpl = (u, i) => fetch(u, i), timeoutMs = 15_000, peers = peerBases(env.V2_PEER_NODES), peerTimeoutMs = 15_000 }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  return async (payload, client) => {
    const body = JSON.stringify({ payload });
    const r = await fetchImpl(`${base}/spend`, {
      method: 'POST', body, signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', 'content-type': 'application/json', [V2_CLIENT_HEADER]: client, ...(env.TACIT_NODE_PROXY_SECRET ? { 'x-tacit-proxy': env.TACIT_NODE_PROXY_SECRET } : {}) },
    });
    const answer = await r.json().catch(() => null);
    // (what a peer says changes nothing, and the proxy's secret is never sent to one)
    if (r.status >= 200 && r.status < 300) for (const peer of peers) fetchImpl(`${peer}/spend`, { method: 'POST', body, signal: AbortSignal.timeout(peerTimeoutMs), headers: { accept: 'application/json', 'content-type': 'application/json', [V2_CLIENT_HEADER]: client } }).then((x) => x.arrayBuffer(), () => {}).catch(() => {});
    return { status: r.status, body: answer };
  };
}

export function makeV2NodeProxy({ url, env = {}, prefix = '/v2', carried = prefix === '/v2-beta' ? V2_BETA_CARRIED : prefix === '/tide' ? TIDE_NODE_CARRIED : V2_CARRIED, fetchImpl = (u, i) => fetch(u, i), timeoutMs = 60_000, peers = peerBases(env.V2_PEER_NODES), peerTimeoutMs = 15_000, what = 'the v2 node' }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  return async (nodeReq, nodeRes) => {
    const method = String(nodeReq.method || 'GET').toUpperCase();
    const [path, query = ''] = String(nodeReq.url).split(/\?(.*)/s);
    // what is forwarded is what was allowed: no dot segment (the address would resolve it away) and no fragment, whatever the list says
    if (!carried.some(([m, re]) => m === method && re.test(path)) || path.split('/').some((x) => x === '.' || x === '..') || query.includes('#')) { nodeReq.resume(); return json(nodeRes, 404, { error: 'not a v2 node call' }); }
    let body;
    if (method === 'POST') {
      const chunks = []; let n = 0;
      for await (const c of nodeReq) { n += c.length; if (n > BODY_MAX) return json(nodeRes, 413, { error: `request body exceeds ${BODY_MAX} bytes` }); chunks.push(c); }
      body = Buffer.concat(chunks);
    }
    try {
      const r = await fetchImpl(`${base}${path.slice(prefix.length)}${query ? `?${query}` : ''}`, {
        method, body, signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), [V2_CLIENT_HEADER]: clientIpFrom(nodeReq, env).replace(/\/64$/, ''), ...(env.TACIT_NODE_PROXY_SECRET ? { 'x-tacit-proxy': env.TACIT_NODE_PROXY_SECRET } : {}) },
      });
      const answer = Buffer.from(await r.arrayBuffer());
      nodeRes.writeHead(r.status, { 'Access-Control-Allow-Origin': '*', 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
      nodeRes.end(answer);
      // a spend the node took is handed on to the peers, after the caller has its answer; what a peer says changes nothing, and the proxy's secret is never sent to one
      if (method === 'POST' && path === `${prefix}/spend` && r.status >= 200 && r.status < 300) {
        const client = clientIpFrom(nodeReq, env).replace(/\/64$/, '');
        for (const peer of peers) fetchImpl(`${peer}/spend`, { method: 'POST', body, signal: AbortSignal.timeout(peerTimeoutMs), headers: { accept: 'application/json', 'content-type': 'application/json', [V2_CLIENT_HEADER]: client } }).then((x) => x.arrayBuffer(), () => {}).catch(() => {});
      }
    } catch {
      json(nodeRes, 502, { error: `${what} did not answer` });
    }
  };
}
