// A gateway for a wallet's own chain reads on the private route (docs/EVM-POOL.md). The pool relay (the keepers) answers the reads of a wallet's private
// side; this answers the reads of its public side (the connected account's balance, the simulation of a deposit, the receipt of a transaction, a name the wallet
// looks up), and it is a different service with a different key, so the relay never sees the wallet's reads and this never sees a box's. A forwarder carries the
// sealed request to it as it does to the relay (id "r"); it answers from public nodes.
//
// RPC_GATEWAY_KEY    the gateway key: 32 bytes of hex (node worker-relay/src/sealed-keygen.js); the public half is what a page pins
// RPC_GATEWAY_NODES  JSON, { "<chainId>": ["<node url>", …] }: the nodes it reads from, asked in order: the first leads, the rest stand behind it. Name three operators or more
//                    (`?n=`, below, deals them into three groups)
// RPC_GATEWAY_FORWARDERS  addresses of the forwarders that carry many callers (they may send sixty times as much)
// RPC_GATEWAY_RATE_PER_MIN  what one address may send a minute, times six (a listed forwarder, times sixty); default 60
// RPC_GATEWAY_HISTORY_SEED  where a pool's deposit history is first read from, once, when the server starts (default: the published cache the page used to read; empty: from the chain only)
// PORT               default 10000
//   POST /sealed             a sealed request: the calls inside are POST /<chainId>/evm-pool/keeper/rpc, a JSON-RPC call or batch (evm-pool-keeper-rpc.js; `?n=1`, 2 or 3: by that group of nodes),
//                            POST …/bundler-pimlico|candide, a bundler's call, and GET …/history?pool=&from=&n=, a page of a fixed pool's deposit history (lib/fixed-pool-history.js)
//   GET  /sealed/key         the gateway key
//   GET  /health             { ok, nodes: { "<chainId>": how many of the VOICES groups have a node } }: counts only, no address
import { createServer } from 'node:http';
import { makeServiceGateway } from './lib/evm-pool-keeper-sealed.js';
import { makeRpcPassthrough, MAX_BODY } from './lib/evm-pool-keeper-rpc.js';
import { makePoolHistory, POOLS as HISTORY_POOLS, PAGE as HISTORY_PAGE } from './lib/fixed-pool-history.js';
import { parseUrl, badRequest } from './lib/safe-url.js';

// The public nodes this reads from have limits of their own, so a log read may span more here than on a relay's paid node: a day of a busy token is about 7,200 blocks.
const MAX_LOG_RANGE = 20_000;

// The ERC-4337 bundlers a wallet sends a fixed pool's gasless withdrawal to (dapp/fixed-pool-paymaster.js bundlersOf): sent from here, the bundler sees this service, not the person.
// The hosts are fixed (this is not a proxy to any url) and only the bundler's own methods are carried.
export const BUNDLERS = Object.freeze({
  pimlico: (chainId) => `https://public.pimlico.io/v2/${chainId}/rpc`,
  candide: (chainId) => `https://api.candide.dev/public/v3/${chainId}`,
});
export const BUNDLER_METHODS = new Set(['eth_sendUserOperation', 'eth_estimateUserOperationGas', 'eth_getUserOperationByHash', 'eth_getUserOperationReceipt', 'pimlico_getUserOperationGasPrice', 'eth_supportedEntryPoints', 'eth_chainId']);
const CARRIED = [['POST', /^\/(rpc|bundler-pimlico|bundler-candide)$/], ['GET', /^\/history$/]];
const MAX_BUNDLER_REPLY = 256 * 1024;

const log = (...a) => console.log(`[evm-pool-rpc-gateway ${new Date().toISOString()}]`, ...a);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Cache-Control': 'no-store' };
const JSON_TYPE = { 'Content-Type': 'application/json', ...CORS };

export function nodesOf(raw) {
  let n;
  try { n = JSON.parse(raw); } catch { throw new Error('RPC_GATEWAY_NODES is not JSON'); }
  if (!n || typeof n !== 'object' || Array.isArray(n)) throw new Error('RPC_GATEWAY_NODES is an object of chain id → node urls');
  const out = new Map();
  for (const [id, urls] of Object.entries(n)) {
    if (!/^\d{1,10}$/.test(id) || !Array.isArray(urls) || !urls.length) throw new Error(`RPC_GATEWAY_NODES: "${id}" needs a list of urls`);
    for (const u of urls) if (new URL(u).protocol !== 'https:') throw new Error(`RPC_GATEWAY_NODES: ${id}: a node must be https`);
    out.set(Number(id), urls.slice());
  }
  return out;
}

// A read may name which of its nodes answer it (`?n=1`, 2 or 3): the list is dealt into VOICES groups by operator, so two voices never come from the same one, and a page that compares
// answers (dapp/private-route.js `voice`) compares nodes that are apart. Two addresses of one operator are one: a host counts by its last two labels, and our own gateway is our own node.
export const VOICES = 3;
const OURS = new Set(['node.tacit.finance', 'tacit-node-gw.onrender.com']);
const operatorOf = (url) => { const h = new URL(url).hostname; return OURS.has(h) ? 'ours' : h.split('.').slice(-2).join('.'); };
export function voiceNodes(urls, voice) {
  const operators = [...new Set(urls.map(operatorOf))];
  return urls.filter((u) => operators.indexOf(operatorOf(u)) % VOICES === voice - 1);
}

// A JSON-RPC request over a list of nodes, asked in the list's order: the first leads and the rest stand behind it. A node that does not answer (refused, timed out, 401, 403, 429, 5xx)
// is asked last for REST_MS and then leads again; a log read never moves a node, for the nodes differ in the range and the history they take. A node's own error (a revert, a bad
// parameter) is the answer, not a reason to ask the next (a log read is the exception again). → request(method, params)
// The reads of one envelope are answered together and the page gives up on it after 6 s (dapp/private-route.js RPC_WAIT_MS), so a node that does not answer is left after QUICK_MS and
// a read spends at most BUDGET_MS over all its nodes: a stuck node can fail its own group's vote, never the other votes beside it. A log read keeps `timeoutMs`.
const REST_MS = 30_000, QUICK_MS = 2500, BUDGET_MS = 4000;
const spent = (e) => e.code !== 3 && !/revert/i.test(e.message || '') && (e.code === -32005 || /usage limit|rate.?limit|too many requests|quota|current plan/i.test(e.message || ''));
export function makeNodeRequest(urls, { fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs = 8000, now = () => Date.now() } = {}) {
  const resting = new Map();   // url → until when it is asked last
  let id = 0;
  return async (method, params = []) => {
    let last = new Error('no node answered');
    const t = now(), up = urls.filter((u) => !(resting.get(u) > t));
    const rest = (url) => { if (method !== 'eth_getLogs') resting.set(url, now() + REST_MS); };
    for (const url of [...up, ...urls.filter((u) => !up.includes(u))]) {
      const wait = method === 'eth_getLogs' ? timeoutMs : Math.min(QUICK_MS, t + BUDGET_MS - now());
      if (wait <= 0) break;
      try {
        const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(wait) });
        if (!r.ok) { if ([401, 403, 429].includes(r.status) || r.status >= 500) rest(url); last = new Error(`HTTP ${r.status}`); continue; }
        const j = await r.json();
        // (a node out of its allowance says so as an rpc error: that is no answer about the chain, so the next is asked and this one rests)
        if (j.error && spent(j.error)) { rest(url); last = new Error(j.error.message || 'rpc error'); continue; }
        if (j.error) throw Object.assign(new Error(j.error.message || 'rpc error'), { code: j.error.code, data: j.error.data, answered: true, rpc: method !== 'eth_getLogs' });   // a log range one node refuses is another's to answer
        resting.delete(url);
        return j.result === undefined ? null : j.result;
      } catch (e) {
        if (e.rpc) throw e;
        if (!e.answered) rest(url);
        last = e;
      }
    }
    throw last;
  };
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const c = []; let size = 0;
    req.on('data', (d) => { size += d.length; if (size <= max) c.push(d); });
    req.on('end', () => (size > max ? reject(new Error('too large')) : resolve(Buffer.concat(c))));
    req.on('error', reject);
  });
}

export function makeRpcGateway({ secret, nodes, forwarders = [], fetchImpl, ratePerMin = 60, historyFetch, historySeed, historyOpts = {} }) {
  const passes = new Map();
  // a fixed pool's deposit history for a chain that has pools and a node: kept here, read from the chain's logs (seeded once from `historySeed`)
  const histories = new Map();
  const historyOf = (chainId) => {
    if (!HISTORY_POOLS[chainId] || !nodes.has(chainId)) return null;
    if (!histories.has(chainId)) histories.set(chainId, makePoolHistory({ chainId, request: makeNodeRequest(nodes.get(chainId), { fetchImpl }), ...(historyFetch ? { seedFetch: historyFetch } : {}), ...(historySeed !== undefined ? { seedBase: historySeed } : {}), log, ...historyOpts }));
    return histories.get(chainId);
  };
  // `voice` 0: the whole list. A group with no node in it answers each call with an error, never with another group's word.
  const passFor = (chainId, voice = 0) => {
    if (!nodes.has(chainId)) return null;
    const k = `${chainId}|${voice}`, list = nodes.get(chainId);
    if (!passes.has(k)) passes.set(k, makeRpcPassthrough({ request: makeNodeRequest(voice ? voiceNodes(list, voice) : list, { fetchImpl }), chainId, maxLogRange: MAX_LOG_RANGE }));
    return passes.get(k);
  };
  const json = (res, code, body) => { res.writeHead(code, JSON_TYPE); res.end(JSON.stringify(body)); };
  // what a request that came through the sealed route reaches: /<chainId>/evm-pool/keeper/rpc (the path shape the gateway carries), nothing else
  const serve = async (req, res) => {
    const url = (req.url || '').split('?')[0];
    const b = /^\/(\d{1,10})\/evm-pool\/keeper\/bundler-(pimlico|candide)$/.exec(url);
    if (b && req.method === 'POST') {
      if (!nodes.has(Number(b[1]))) return json(res, 404, { error: 'no such chain' });
      let call;
      try { call = JSON.parse(String(await readBody(req, MAX_BODY))); } catch { return json(res, 400, { error: 'not JSON' }); }
      if (!call || typeof call !== 'object' || Array.isArray(call) || !BUNDLER_METHODS.has(call.method)) return json(res, 403, { error: 'that call is not carried' });
      let up;
      try { up = await (fetchImpl || globalThis.fetch)(BUNDLERS[b[2]](Number(b[1])), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(call), signal: AbortSignal.timeout(20_000) }); } catch { return json(res, 502, { error: 'the bundler could not be reached' }); }
      const text = (await up.text()).slice(0, MAX_BUNDLER_REPLY);
      res.writeHead(up.status, JSON_TYPE); return res.end(text);
    }
    const hm = /^\/(\d{1,10})\/evm-pool\/keeper\/history$/.exec(url);
    if (hm && req.method === 'GET') {
      const hist = historyOf(Number(hm[1]));
      if (!hist) return json(res, 404, { error: 'no history on this chain' });
      const u = parseUrl(req, 'http://gateway');
      if (!u) return badRequest(res);
      const q = u.searchParams, pool = String(q.get('pool') || '');
      if (!/^0x[0-9a-fA-F]{40}$/.test(pool) || !hist.has(pool)) return json(res, 404, { error: 'not a pool' });
      const from = Number(q.get('from') ?? 0), n = Number(q.get('n') ?? HISTORY_PAGE);
      if (!Number.isInteger(from) || !Number.isInteger(n) || from < 0 || n < 1) return json(res, 400, { error: 'bad range' });
      const out = await hist.page(pool, from, n);
      return out ? json(res, 200, out) : json(res, 503, { error: 'the history is being read' });
    }
    const m = /^\/(\d{1,10})\/evm-pool\/keeper\/rpc$/.exec(url);
    if (!m || req.method !== 'POST') return json(res, 404, { error: 'not found' });
    const pass = passFor(Number(m[1]), Number(/\?n=([1-3])$/.exec(req.url || '')?.[1] || 0));
    if (!pass) return json(res, 404, { error: 'no such chain' });
    let body;
    try { body = JSON.parse(String(await readBody(req, MAX_BODY))); } catch { return json(res, 400, { error: 'not JSON' }); }
    // behind a forwarder (isolate, below) each envelope has an address of its own: the forwarder limits each person it carries, and the sealed gateway limits the forwarder, so a crowd does not share one allowance
    const out = await pass.handle(body, req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || 'sender');
    return json(res, out.status, out.body);
  };
  const take = makeServiceGateway({ secret, serve, json, forwarders, ratePerMin, log, carried: CARRIED, isolate: true });
  return {
    key: take.key,
    // each pool's history read once, one after another, so the first page asked for does not wait for it
    warm: async () => { for (const id of nodes.keys()) await historyOf(id)?.warm(); },
    handler: (req, res) => {
      const path = (req.url || '').split('?')[0];
      if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
      if (path === '/health') return json(res, 200, { ok: true, nodes: Object.fromEntries([...nodes].map(([id, urls]) => [id, [1, 2, 3].filter((v) => voiceNodes(urls, v).length).length])) });
      if (path === '/sealed/key' && req.method === 'GET') return json(res, 200, { kid: take.key.kid, key: take.key.key });
      if (take(req, res)) return;
      return json(res, 404, { error: 'not found' });
    },
  };
}

function main() {
  if (!process.env.RPC_GATEWAY_KEY) { log('RPC_GATEWAY_KEY is not set: no gateway to run'); return; }
  const nodes = nodesOf(process.env.RPC_GATEWAY_NODES || '{}');
  if (!nodes.size) throw new Error('RPC_GATEWAY_NODES names no chain');
  const forwarders = String(process.env.RPC_GATEWAY_FORWARDERS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const seed = process.env.RPC_GATEWAY_HISTORY_SEED;
  const gw = makeRpcGateway({ secret: process.env.RPC_GATEWAY_KEY, nodes, forwarders, ratePerMin: Number(process.env.RPC_GATEWAY_RATE_PER_MIN) || 60, ...(seed !== undefined ? { historySeed: seed === '' ? null : seed } : {}) });
  const port = Number(process.env.PORT || 10000);
  createServer((req, res) => { Promise.resolve(gw.handler(req, res)).catch((e) => { log('request failed:', String(e?.message || e).slice(0, 120)); try { if (!res.headersSent) { res.writeHead(500, JSON_TYPE); res.end('{"error":"internal error"}'); } } catch { /* gone */ } }); }).listen(port, () => log(`listening on ${port}: chains ${[...nodes.keys()].join(', ')}, key id ${gw.key.kid}`));
  gw.warm().then(() => log('the fixed pools\' histories are read'), (e) => log(`reading the fixed pools' histories: ${String(e?.message || e).slice(0, 80)}`));
}

import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (e) { log('failed:', e.message); process.exit(1); }
}
