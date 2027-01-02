// A gateway for a wallet's own chain reads on the private route (docs/EVM-POOL.md). The pool relay (the keepers) answers the reads of a wallet's private
// side; this answers the reads of its public side (the connected account's balance, the simulation of a deposit, the receipt of a transaction, a name the wallet
// looks up), and it is a different service with a different key, so the relay never sees the wallet's reads and this never sees a box's. A forwarder carries the
// sealed request to it as it does to the relay (id "r"); it answers from public nodes.
//
// RPC_GATEWAY_KEY    the gateway key: 32 bytes of hex (node worker-relay/src/sealed-keygen.js); the public half is what a page pins
// RPC_GATEWAY_NODES  JSON, { "<chainId>": ["<node url>", …] }: the nodes it reads from. Our own leads; the public ones take turns (a log read asks in the list's order). Name three
//                    operators or more (`?n=`, below, deals them into three groups)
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

// A JSON-RPC request over a group of nodes. Our own node leads whenever it is up; the public nodes take turns. A node that has not answered after HEDGE_MS (our own gets twice that) is raced by
// the next (the first answer wins and the rest are dropped), and one that fails is passed over at once; one that only said it was busy is asked once more after a pause if nothing else answered.
// A node that was slow or failed is asked last for a while, one out of its allowance for longer. What a node says about the chain (a revert, a halt) is the answer; any other error is about the
// node, so the next is asked, and if they all say it the last word is returned.
// Reads that came in together go to one node together (SHARE of them; the rest to the next in turn), TOGETHER[0] in a request at most: a node works through a request one read after another, so a
// long list is cut and its parts go side by side. Each read is still judged by itself, and one left without an answer is asked again in smaller company, then alone, of the next node or, where there
// is no other, of the same: a read that stalls a node holds up the ones beside it, and never fails them. A read with a lot in it (BULKY characters) goes alone from the start.
// Our own node is given whatever is asked of it at the same moment. A public one is given together only what came in one request of a page, so it is not told that reads a page kept apart belong together.
// The reads of one envelope are answered together and the page gives up on it after 6 s (dapp/private-route.js RPC_WAIT_MS), so a read spends at most BUDGET_MS
// over all its nodes: a stuck group can fail its own vote, never the other votes beside it. A log read goes alone and keeps the list's order, one node at a time, `timeoutMs`
// each, and rests nobody: the nodes differ in the range and the history they take.
const HEDGE_MS = 500, BUDGET_MS = 4000, PAUSE_MS = 500, REST_MS = 30_000, SLOW_REST_MS = 60_000, OWN_SLOW_REST_MS = 10_000, SPENT_REST_MS = 300_000;
const TOGETHER = [10, 3, 1], SHARE = 20, BULKY = 4000;
const SPENT = /usage limit|quota|current plan|units per (hour|day)|no longer available/i;
const BUSY = /rate.?limit|too many requests|unavailable|over capacity|compute units/i;
// (reth says every halt as "EVM error: StackUnderflow", geth as "stack underflow (0 <=> 2)")
const CHAIN_SAYS = /revert|evm error|out of gas|invalid opcode|invalid jump|stack (under|over)flow|stack limit reached|insufficient funds|intrinsic gas|gas required exceeds|vm execution|exceeds (the )?block gas limit/i;
// A node that takes fewer reads in one request than it was sent says so, for the lot or for each of them ("Batch of more than 3 requests are not allowed", "maximum allowed is 10 requests per batch"),
// or gives a list one answer → how many it takes: the number it named, else one. 0: it said something else.
function fewerOf(j, ok, sent) {
  const list = Array.isArray(j), errors = (list ? j : [j]).map((x) => x?.error ?? x), about = (e) => /batch/i.test(e?.message || '') && e.code !== 3 && !CHAIN_SAYS.test(e.message);
  if (errors.length && errors.every(about)) return Math.max(1, ...(errors[0].message.match(/\b\d{1,3}\b/g) || []).map(Number).filter((n) => n < sent));
  return !list && j && ((ok && !j.error) || [-32600, -32601].includes(j.error?.code)) ? 1 : 0;
}

// → request(method, params, batch): `batch` is the list the read came in (any object of its own), none for a read by itself. `takes`: how many reads a node takes at a time, where it has said so.
export function makeNodeRequest(urls, { fetchImpl = globalThis.fetch.bind(globalThis), timeoutMs = 8000, hedgeMs = HEDGE_MS, budgetMs = BUDGET_MS, now = () => Date.now(), resting = new Map(), takes = new Map() } = {}) {
  const own = urls.filter((u) => operatorOf(u) === 'ours'), pub = urls.filter((u) => operatorOf(u) !== 'ours');
  let id = 0, turn = 0, batches = 0;
  const up = (u) => !(resting.get(u) > now());
  const rest = (url, ms) => { if (ms) resting.set(url, Math.max(resting.get(url) || 0, now() + ms)); };

  // what a node answered a read with → the result. A throw with `chain` is the chain's own answer; any other is the node's failure, `rest` saying for how long to ask it last.
  function judge(j) {
    if (!j.error) return j.result === undefined ? null : j.result;
    const e = Object.assign(new Error(j.error.message || 'rpc error'), { code: j.error.code, data: j.error.data, answered: true });
    if (e.code === 3 || CHAIN_SAYS.test(e.message)) e.chain = true;
    else {
      const spent = SPENT.test(e.message);
      e.busy = !spent && (BUSY.test(e.message) || e.code === -32005 || e.code === 429);
      e.rest = spent ? SPENT_REST_MS : e.busy ? REST_MS : 0;
    }
    throw e;
  }

  // one request to one node: each of `reads` gets its own answer, or the failure of the whole. It is dropped when nobody waits for any of them any more.
  async function post(url, reads) {
    const stop = new AbortController(), many = reads.length > 1, calls = reads.map(({ method, params }) => ({ jsonrpc: '2.0', id: ++id, method, params }));
    let waiting = reads.length;
    for (const r of reads) { r.many = many; r.drop = () => { if (!--waiting) stop.abort(); }; }
    try {
      const r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(many ? calls : calls[0]), signal: stop.signal });
      const text = await r.text();
      let j; try { j = JSON.parse(text); } catch { /* said below */ }
      const fewer = many ? fewerOf(j, r.ok, reads.length) : 0;
      if (fewer) { takes.set(url, fewer); return send(url, reads.filter((x) => !x.signal.aborted), fewer); }
      if (!r.ok) {
        const spent = r.status === 402 || SPENT.test(text);
        throw Object.assign(new Error(`HTTP ${r.status}`), { busy: !spent && r.status === 429, rest: spent ? SPENT_REST_MS : [401, 403, 429].includes(r.status) || r.status >= 500 ? REST_MS : 0 });
      }
      if (!j) throw new Error('an answer that is not JSON');
      // one error for the lot is the node's, whatever it says: it does not name the read it is about, so its words are not handed on as an answer to each
      if (many && !Array.isArray(j)) { try { judge(j); } catch ({ busy, rest }) { throw Object.assign(new Error('one error for a list of reads'), { busy, rest }); } }
      const byId = many && new Map(j.map((x) => [x?.id, x])), failed = [];
      reads.forEach((read, i) => { try { read.ok(judge(many ? byId.get(calls[i].id) || { error: { message: 'no answer to this read' } } : j)); } catch (e) { failed.push([read, e]); } });
      for (const [read, e] of failed) read.no(e);   // last, so a node too busy for one of them does rest
    } catch (e) { for (const read of reads) read.no(Object.assign(e, { together: many })); }
  }

  // `reads` to one node, in as few requests as it takes and all of one length
  function send(url, reads, most) {
    const n = Math.ceil(reads.length / Math.ceil(reads.length / Math.min(most, takes.get(url) ?? most)));
    for (let i = 0; i < reads.length; i += n) post(url, reads.slice(i, i + n));
  }

  // one read of one node (`read`: its { url, signal }) → its answer, as `judge` has it. It leaves when this turn of the loop is over, with the others it may go with (`many`: it had company).
  const lines = new Map();
  const ask = (read, method, params, party, most) => new Promise((ok, no) => {
    const { url, signal } = Object.assign(read, { method, params, ok, no, many: false, drop: null }), key = `${own.includes(url) ? 0 : party.id} ${most} ${url}`;
    signal.addEventListener('abort', () => { no(signal.reason); read.drop?.(); }, { once: true });
    if (lines.has(key)) { lines.get(key).push(read); return; }
    lines.set(key, [read]);
    setImmediate(() => { const reads = lines.get(key).filter((x) => !x.signal.aborted); lines.delete(key); send(url, reads, most); });
  });

  // the reads of one list: the turn they have, and how many have had it
  const parties = new WeakMap();
  const partyOf = (batch) => { if (!parties.has(batch)) parties.set(batch, { id: ++batches, reads: 0, turn: 0 }); return parties.get(batch); };

  // who is asked, in order: our own node, then the public ones from whoever's turn it is, then the resting ones
  const inTurn = (party) => {
    if (party.reads++ % SHARE === 0) party.turn = turn++;
    const free = pub.filter(up), k = free.length ? party.turn % free.length : 0;
    const first = [...own.filter(up), ...free.slice(k), ...free.slice(0, k)];
    return [...first, ...urls.filter((u) => !first.includes(u))];
  };

  const race = (method, params, party) => new Promise((resolve, reject) => {
    const bulky = JSON.stringify(params).length > BULKY, list = inTurn(party), first = list.length, again = new Set(), until = now() + budgetMs, out = new Set();   // out: the asks still waited on, oldest first
    let i = 0, hedge = null, done = false, last = new Error('no node answered');
    const end = (settle, value) => {
      done = true; clearTimeout(hedge);
      for (const a of out) { clearTimeout(a.timer); a.stop.abort(); }
      settle(value);
    };
    const silence = () => next([...out].some((a) => a.many));
    const next = (smaller = false, paused = false) => {
      clearTimeout(hedge);
      const left = until - now();
      if (smaller && i === list.length && i < TOGETHER.length) list.push(list[0]);   // it had company, and there is no other node to ask: the first again, in smaller company
      if (i >= list.length || left <= 0) { if (!out.size) end(reject, last); return; }
      if (i >= first && !smaller && !paused) { hedge = setTimeout(next, PAUSE_MS, false, true); return; }   // a second round: a busy node gets its pause
      const url = list[i++], ours = own.includes(url), stop = new AbortController();
      const one = { url, ours, stop, signal: stop.signal, timer: setTimeout(() => stop.abort(new DOMException('no answer in time', 'TimeoutError')), left) };
      out.add(one);
      if (i < Math.max(list.length, TOGETHER.length)) hedge = setTimeout(silence, ours ? hedgeMs * 2 : hedgeMs);
      ask(one, method, params, party, bulky ? 1 : TOGETHER[Math.min(i, TOGETHER.length) - 1]).then((result) => {
        if (done) return;
        for (const a of out) { if (a === one) break; rest(a.url, a.ours ? OWN_SLOW_REST_MS : SLOW_REST_MS); }   // asked before the one that answered, and still silent
        clearTimeout(one.timer); out.delete(one); resting.delete(url);
        end(resolve, result);
      }, (e) => {
        clearTimeout(one.timer); out.delete(one);
        if (done) return;
        if (e.chain) { resting.delete(url); return end(reject, e); }
        last = e; rest(url, e.rest ?? REST_MS);
        if (e.busy && !again.has(url)) { again.add(url); list.push(url); }
        next(!!e.together && !e.busy);
      });
    };
    next();
  });

  const logs = async (method, params, party) => {
    let last = new Error('no node answered');
    for (const url of [...urls.filter(up), ...urls.filter((u) => !up(u))]) {
      try { const result = await ask({ url, signal: AbortSignal.timeout(timeoutMs) }, method, params, party, 1); resting.delete(url); return result; } catch (e) { last = e; }
    }
    throw last;
  };

  return (method, params = [], batch = {}) => (method === 'eth_getLogs' ? logs : race)(method, params, partyOf(batch));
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
  const resting = new Map(), takes = new Map();   // a node's health is the node's, whichever group or reader found it out, and so is how many reads it takes at a time
  // a fixed pool's deposit history for a chain that has pools and a node: kept here, read from the chain's logs (seeded once from `historySeed`)
  const histories = new Map();
  const historyOf = (chainId) => {
    if (!HISTORY_POOLS[chainId] || !nodes.has(chainId)) return null;
    if (!histories.has(chainId)) histories.set(chainId, makePoolHistory({ chainId, request: makeNodeRequest(nodes.get(chainId), { fetchImpl, resting, takes }), ...(historyFetch ? { seedFetch: historyFetch } : {}), ...(historySeed !== undefined ? { seedBase: historySeed } : {}), log, ...historyOpts }));
    return histories.get(chainId);
  };
  // `voice` 0: the whole list. A group with no node in it answers each call with an error, never with another group's word.
  const passFor = (chainId, voice = 0) => {
    if (!nodes.has(chainId)) return null;
    const k = `${chainId}|${voice}`, list = nodes.get(chainId);
    if (!passes.has(k)) passes.set(k, makeRpcPassthrough({ request: makeNodeRequest(voice ? voiceNodes(list, voice) : list, { fetchImpl, resting, takes }), chainId, maxLogRange: MAX_LOG_RANGE }));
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
