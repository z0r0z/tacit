// The private route for the relay's API (worker-relay/src/lib/evm-pool-keeper-sealed.js, docs/EVM-POOL.md "Private route"): POST /sealed takes a request sealed to this
// service's gateway key, runs it through the API's own handler, and seals the answer. A forwarder carries it, so the API (and the host that serves it) sees the forwarder's
// address, not the person's.
//
// The API counts callers by address (rate limits, daily budgets, how a queue is shared out between senders). Behind a forwarder that address would be the forwarder's for every
// person. A listed forwarder therefore sends a token for each caller, made from the caller's network and the day with a key only it holds (worker-relay/src/lib/evm-pool-forwarder.js
// senderToken), and the API counts the envelope under an address made from that token: the same network is one sender for a day, nothing in it is an address, and a caller cannot
// be followed from one day to the next. A token is believed only from a listed forwarder; anyone else is counted under the address they came from.
//
// Only what a page asks of the relay is carried: its quote, its status and its list of open jobs, a job's submission, landing and cancelling, a bridge mint's arming, a governance vote, proposal or delegation, a wallet's NFTs and the picture it has chosen, its points, rewards, vote delegation and chat access, what it posts in the chat and hands the points service, and a read of a Bitcoin script's, address's or transaction's history. What the relay's own services call
// (the job queue, acknowledgements, refresh) is not reachable this way.
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { makeServiceGateway } from '../worker-relay/src/lib/evm-pool-keeper-sealed.js';
import { TOKEN, NOSTR_ROAD, senderAddress, ROAD_WRITERS, makeRoadSender } from '../worker-relay/src/lib/sealed-sender.js';
import { clientIpFrom } from './harness.mjs';
import { V2_CARRIED, V2_BETA_CARRIED, TIDE_NODE_CARRIED } from './v2-node.mjs';
import { MOVE_CARRIED } from './starfish-move.mjs';
import { SWAP_CARRIED } from './starfish-swap.mjs';
import { TIDE_CARRIED } from './tide-move.mjs';

// the explorer reads: many by nature (a history is walked a page at a time), so they have an allowance of their own (see `bulk` below) and do not use the one the relay's writes need
const CHAIN_MAIN_READ_ENTRY = ['GET', /^\/chain\/main\/(?:scripthash\/[0-9a-f]{64}\/txs(?:\/chain\/[0-9a-f]{64})?|tx\/[0-9a-f]{64}(?:\/(?:status|hex|outspends|outspend\/\d{1,6}))?|address\/[a-zA-Z0-9]{14,90}(?:\/(?:utxo|txs|txs\/mempool|txs\/chain(?:\/[0-9a-f]{64})?))?)$/];
// a transaction as two different explorers show it (worker/src/index.js handleChainMainLock): what a page reads before it locks funds on another chain against a Bitcoin lock. It asks two explorers, so it is counted as two reads.
const CHAIN_MAIN_LOCK_ENTRY = ['GET', /^\/chain\/main\/lock\/[0-9a-f]{64}$/];
// many of those reads in one request ({ paths: [...] }, at most 40: worker/src/index.js handleChainMainBatch): the wallet's own reads of a scan, which would otherwise be hundreds of requests
const CHAIN_MAIN_BATCH_ENTRY = ['POST', /^\/chain\/main\/batch$/];
// a signed Bitcoin transaction to broadcast (worker/src/index.js handleChainMainBroadcast): the transaction hex and nothing else. A write, so it is counted with the writes' allowance (not the explorer reads').
const CHAIN_MAIN_BROADCAST_ENTRY = ['POST', /^\/chain\/main\/broadcast$/];
// the API's own index of Tacit transactions, read for a wallet's coins: a note's history in one answer (POST), and the notes an address holds (GET)
const CHAIN_TAC_ENTRIES = [['POST', /^\/chain\/tac\/ancestry$/], ['GET', /^\/chain\/tac\/notes$/]];
// the pool v2 swap provider behind this service (server/index.mjs, SWAP_LP_URL): the page's calls of it (dapp/private-route.js SWAP_LP_PATHS)
export const SWAP_LP_CARRIED = [
  ['GET', /^\/swap-lp\/v2\/info$/], ['POST', /^\/swap-lp\/v2\/(quote|swaps)$/],
  ['GET', /^\/swap-lp\/v2\/swaps\/(?:[0-9a-f]{64}-0|0x[0-9a-f]{64})$/], ['POST', /^\/swap-lp\/v2\/swaps\/(?:[0-9a-f]{64}-0|0x[0-9a-f]{64})\/(nonce|sign|refund)$/],
];
// a wallet's NFTs (the read names its address), each one's picture (together they name it as well) and the one it has chosen as its own (dapp/private-route.js nftFetch): many by nature, as the explorer
// reads are. Setting that one (POST /profile/pfp) is a write, counted with the others.
const NFT_ENTRIES = [['GET', /^\/nft\/holdings$/], ['GET', /^\/nft\/art$/], ['GET', /^\/profile\/pfps$/]];
// what our services say of one wallet (dapp/private-route.js ownFetch): its points, their days and its claim in either season, its part in a season's campaign, who it votes through, and whether it may post in
// the chat. Each names the wallet, and a page opens with several of them, so they are counted as the explorer reads are.
const OWN_ENTRIES = [
  ['GET', /^\/(?:s2\/)?(?:points\/0x[0-9a-fA-F]{40}(?:\/days)?|claim\/0x[0-9a-fA-F]{40})$/], ['GET', /^\/s[12]\/(?:lp|mine|tethbtc(?:\/pool)?)$/],
  ['GET', /^\/governance\/delegation$/], ['GET', /^\/chat\/eligible$/], ['POST', /^\/chat\/eligible$/],
];
// what a person signs or sends that says who they are (dapp/private-route.js ownFetch): a delegation, a count asked for a proposal, a chat post and the rest of what the chat takes, and what the
// points service is handed (worker/src/index.js handlePointsSend). Each is a write, counted with the others; a vote and a proposal are listed below.
const OWN_SENDS = [
  ['POST', /^\/governance\/delegate$/], ['POST', /^\/governance\/proposal\/[0-9a-f]{64}\/finalize$/],
  ['POST', /^\/chat(?:\/(?:mod|here|revoke|link))?$/],
  ['POST', /^\/s1\/(?:tethbtc(?:\/pool)?\/register|starfish\/box-(?:bind|claim)|tasks\/claim)$/],
];
export const API_CARRIED = [
  ['GET', /^\/confidential\/(status|quote|relay|open|index|armed)$/],
  ['POST', /^\/confidential\/(submit|landed|arm|cancel)$/],
  ['POST', /^\/prover\/pool\/hold$/],
  ['POST', /^\/shop\/order$/],
  ['POST', /^\/take-presig$/],          // a pre-signed take (dapp/take-presig.js), posted where the API sees the forwarder, not the poster
  ['GET', /^\/prover\/board$/],          // which prover machine takes sealed work, asked at the moment of a private buy          // a private buy's order (dapp/shop/cards-private.js): the API sees the forwarder, not the buyer
  ['POST', /^\/governance\/(proposal\/[0-9a-f]{64}\/vote|proposals)$/],   // a vote or a proposal that carries a weight proof (note nullifiers, a Tacit key): the API sees the forwarder, not the voter
  ['POST', /^\/prover\/pool\/request$/],   // a wrap request for a note to come (its deposit id, leaf, owner) and the polls for its result (?ids=)
  ['GET', /^\/prover\/pool\/result$/],
  ['GET', /^\/crossout\/(relay|minted)$/],   // a bridge's Bitcoin step (its claim id, the Bitcoin key it pays) and the reads that follow it
  ['POST', /^\/crossout\/relay$/],
  ['GET', /^\/reflection\/eth-state\/covers$/],   // read with the block of that bridge's burn
  // pool v2's relayer (dapp/pool-v2/relay.js): a spend's quote, its submission (the proven transaction) and its state
  ['GET', /^\/pool-v2\/relay\/(info|status)$/],
  ['POST', /^\/pool-v2\/relay\/quote$/],
  ['POST', /^\/pool-v2\/relay\/submit$/],
  // a script's or an address's history and a transaction, read from the explorers (dapp/esplora-route.js): the explorer sees this service, not the person asking
  CHAIN_MAIN_READ_ENTRY,
  CHAIN_MAIN_LOCK_ENTRY,
  CHAIN_MAIN_BATCH_ENTRY,
  CHAIN_MAIN_BROADCAST_ENTRY,
  ...CHAIN_TAC_ENTRIES,
  ...NFT_ENTRIES, ['POST', /^\/profile\/pfp$/],
  ...OWN_ENTRIES,
  ...OWN_SENDS,
  ...V2_CARRIED, ...V2_BETA_CARRIED, ...TIDE_NODE_CARRIED,   // a v2 wallet's calls to the v2 node (server/v2-node.mjs): the node sees this service, the API the forwarder
  ...MOVE_CARRIED,                     // a deposit box completion and the reads that follow it (server/starfish-move.mjs)
  ...SWAP_CARRIED,                     // a private swap handed to the relay to run, its quote and where it stands (server/starfish-swap.mjs)
  ...TIDE_CARRIED,                     // the same for a Tide Pool deposit box (server/tide-move.mjs)
  ...SWAP_LP_CARRIED,                  // the pool v2 swap provider
];
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };

export { senderAddress, ROAD_WRITERS };   // (worker-relay/src/lib/sealed-sender.js: how a token and the Nostr road are counted)

// → (nodeReq, nodeRes, handle) => true when the request was for the gateway. `forwarders`: the addresses of the forwarders whose tokens are believed.
export function makeApiSealed({ env = {}, secret, forwarders = [], ratePerMin = 20, log = () => {}, bulkClock = null }) {
  if (!secret) return null;
  // What the API compares to before it believes a forwarded address (server/harness.mjs): a key no one outside knows, since these requests are made here.
  process.env.PROXY_TRUST_KEY ||= randomBytes(24).toString('hex');
  const listed = new Set(forwarders.map((a) => String(a).trim()).filter(Boolean));
  const fromListed = (outer) => listed.has(clientIpFrom(outer, env));
  const roadSender = makeRoadSender();
  const innerHeaders = (outer, { method } = {}) => {
    const token = String(outer.headers['x-tacit-sender'] || '');
    // An envelope that came by the Nostr road (worker-relay/src/lib/evm-pool-keeper-nostr.js) has no sender at all: see ROAD_WRITERS for how its requests are counted. The road's own
    // limits (a proof of work on each request, one allowance for the road) bind it too.
    const road = outer.socket?.remoteAddress === NOSTR_ROAD;
    const ip = road ? roadSender(method) : fromListed(outer) && TOKEN.test(token) ? senderAddress(token) : clientIpFrom(outer, env);
    return { 'x-tacit-proxy-key': env.PROXY_TRUST_KEY || process.env.PROXY_TRUST_KEY, 'x-tacit-forwarded-ip': ip };
  };
  // The API's handler answers by piping a response into a stream; the gateway collects an answer through writeHead/write/end. This is the stream between them.
  const serveVia = (handle) => (inner, collector) => {
    const out = new Writable({ write(chunk, _enc, cb) { collector.write(chunk); cb(); }, final(cb) { collector.end(); cb(); } });
    out.headersSent = false;
    out.writeHead = (code, headers) => { out.headersSent = true; collector.writeHead(code, headers); return out; };
    out.setHeader = () => out;
    return handle(inner, out);
  };
  // The one asking, for the explorer reads' own allowance: the forwarder's token when it is believed, else the address it came from; the Nostr road (which has no sender) shares one.
  const bulkSender = (outer) => {
    if (outer.socket?.remoteAddress === NOSTR_ROAD) return 'road';
    const token = String(outer.headers['x-tacit-sender'] || '');
    return fromListed(outer) && TOKEN.test(token) ? senderAddress(token) : clientIpFrom(outer, env);
  };
  // Walking a script's history is many reads (a page of 25 transactions each), against the few a write or a quote needs. They are counted apart, so a handful of walks cannot use up the
  // envelopes a forwarder may send and leave a submission, a landing or an arming refused: each sender has its own allowance for them, and all senders together one more.
  // A batch is counted for each read it holds (its paths), not as one request.
  // A two-explorer read of one transaction (the lock path) is counted as two.
  const batchCost = (r) => (r?.method === 'POST' && Array.isArray(r.body?.paths) ? r.body.paths.length : r?.method === 'GET' && CHAIN_MAIN_LOCK_ENTRY[1].test(String(r.path || '').split('?')[0]) ? 2 : 1);
  const bulk = { carried: [CHAIN_MAIN_READ_ENTRY, CHAIN_MAIN_LOCK_ENTRY, CHAIN_MAIN_BATCH_ENTRY, ...CHAIN_TAC_ENTRIES, ...NFT_ENTRIES, ...OWN_ENTRIES], cost: batchCost, perMin: ratePerMin * 30, burst: ratePerMin * 15, allPerMin: ratePerMin * 60, allBurst: ratePerMin * 30, sender: bulkSender };
  let take = null;
  return (nodeReq, nodeRes, handle) => {
    take ||= makeServiceGateway({ secret, serve: serveVia(handle), json, forwarders: [...listed], ratePerMin, log, idPrefixed: false, carried: API_CARRIED, innerHeaders, bulk, ...(bulkClock ? { bulkClock } : {}) });
    return take(nodeReq, nodeRes);
  };
}
