// The private route for the Bitcoin shielded pool's relayer (dapp/private-route.js btcPoolFetch, docs/EVM-POOL.md "Private route"): POST /sealed takes a request sealed to this
// service's gateway key, runs it through the relayer's own handler (btc-pool-relayer.js handle), and seals the answer. A forwarder carries it, so the relayer (and the host that serves it)
// sees the forwarder's address, not the person's, and not the exit script or the spend a request holds.
//
// The relayer limits and counts callers by address (token-bucket.js clientKey: cf-connecting-ip). Behind a forwarder that address would be the forwarder's for every person. A listed
// forwarder sends a token for each caller (evm-pool-forwarder.js senderToken); the envelope is counted under an address made from it (sealed-sender.js), as the relay API counts it
// (server/sealed-api.mjs). A token is believed only from a listed forwarder; anyone else is counted under the address they came from. A caller never chooses the headers of the request
// that is run: they are made here from the outer request.
//
// Only what a page asks of the relayer is carried: its info, a quote, a submission and the status of a payload.
import { makeServiceGateway } from './evm-pool-keeper-sealed.js';
import { clientKey, ipKey } from './token-bucket.js';
import { TOKEN, NOSTR_ROAD, senderAddress, makeRoadSender } from './sealed-sender.js';

export const BTC_POOL_RELAY_CARRIED = [
  ['GET', /^\/btc-pool\/relay\/info$/],
  ['POST', /^\/btc-pool\/relay\/(quote|submit)$/],
  ['GET', /^\/btc-pool\/relay\/status\/[0-9a-f]{32}$/],
];
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const v4 = (k) => String(k).replace(/^::ffff:/, '');

// → (nodeReq, nodeRes, handle) => true when the request was for the gateway. `handle(req, res)` is the relayer's. `forwarders`: the addresses of the forwarders whose tokens are believed.
export function makeBtcPoolRelaySealed({ secret, forwarders = [], ratePerMin = 20, log = () => {} }) {
  if (!secret) return null;
  const named = forwarders.map((a) => String(a).trim()).filter(Boolean);
  const listed = new Set(named.map((a) => v4(ipKey(a))));
  const fromListed = (outer) => listed.has(v4(clientKey(outer)));
  const roadSender = makeRoadSender();
  const innerHeaders = (outer, { method } = {}) => {
    const token = String(outer.headers['x-tacit-sender'] || '');
    // An envelope that came by the Nostr road (evm-pool-keeper-nostr.js) has no sender at all: see ROAD_WRITERS (sealed-sender.js) for how its requests are counted.
    const road = outer.socket?.remoteAddress === NOSTR_ROAD;
    // Anyone else keeps the address the edge gave. The relayer counts an IPv6 caller by its /64, which clientKey writes as `<net>::/64`; the header holds the network alone.
    const own = clientKey(outer).replace(/\/64$/, '');
    const ip = road ? roadSender(method) : fromListed(outer) && TOKEN.test(token) ? senderAddress(token) : own;
    return /^[0-9a-f:.]{1,45}$/i.test(ip) ? { 'cf-connecting-ip': ip } : {};
  };
  let take = null;
  return (nodeReq, nodeRes, handle) => {
    take ||= makeServiceGateway({ secret, serve: (inner, out) => handle(inner, out), json, forwarders: named, ratePerMin, log, idPrefixed: false, carried: BTC_POOL_RELAY_CARRIED, innerHeaders });
    return take(nodeReq, nodeRes);
  };
}
