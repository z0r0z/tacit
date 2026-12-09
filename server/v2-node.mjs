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
  ['GET', /^\/v2\/(receipt|address|register)\/[\w:.-]{1,160}$/],
  ['POST', /^\/v2\/(spend|forced|address|register)$/],
];
export const V2_CLIENT_HEADER = 'x-tacit-v2-client';
const BODY_MAX = 1 << 20;   // the node's own limit on a body
const json = (res, code, body) => { res.writeHead(code, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

// → (nodeReq, nodeRes) => Promise, for a request under /v2/; null when no node is named.
export function makeV2NodeProxy({ url, env = {}, fetchImpl = (u, i) => fetch(u, i), timeoutMs = 60_000 }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  return async (nodeReq, nodeRes) => {
    const method = String(nodeReq.method || 'GET').toUpperCase();
    const [path, query = ''] = String(nodeReq.url).split(/\?(.*)/s);
    if (!V2_CARRIED.some(([m, re]) => m === method && re.test(path))) { nodeReq.resume(); return json(nodeRes, 404, { error: 'not a v2 node call' }); }
    let body;
    if (method === 'POST') {
      const chunks = []; let n = 0;
      for await (const c of nodeReq) { n += c.length; if (n > BODY_MAX) return json(nodeRes, 413, { error: `request body exceeds ${BODY_MAX} bytes` }); chunks.push(c); }
      body = Buffer.concat(chunks);
    }
    try {
      const r = await fetchImpl(`${base}${path.slice(3)}${query ? `?${query}` : ''}`, {
        method, body, signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), [V2_CLIENT_HEADER]: clientIpFrom(nodeReq, env).replace(/\/64$/, ''), ...(env.TACIT_NODE_PROXY_SECRET ? { 'x-tacit-proxy': env.TACIT_NODE_PROXY_SECRET } : {}) },
      });
      nodeRes.writeHead(r.status, { 'Access-Control-Allow-Origin': '*', 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store' });
      nodeRes.end(Buffer.from(await r.arrayBuffer()));
    } catch {
      json(nodeRes, 502, { error: 'the v2 node did not answer' });
    }
  };
}
