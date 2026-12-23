// The keeper's side of the private route (dapp/sealed-request.js, docs/EVM-POOL.md "Private route"). POST /sealed opens a
// request sealed to the gateway key, runs it through the handler a direct request reaches, as if from the address that sent
// the envelope, and seals the answer. A forwarder in front hides the caller's address from the keeper, and the envelope
// hides the request from the forwarder and from whatever hosts the keeper.
//
// Nothing here widens what the handler accepts: the caller's address is the envelope's sender's, so every limit applies
// to it as to a direct request, and a reservation is not carried (the private route sends without one).

import { Readable } from 'node:stream';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { bytesToHex } from '../../../dapp/vendor/tacit-deps.min.js';
import { makeTokenBucket, ipKey, clientKey } from './token-bucket.js';
import { safeErr } from './safe-err.js';
import { gatewayKeys, openRequest, SealedError, MAX_REQUEST, MAX_REPLY } from '../../../dapp/sealed-request.js';
import { makeDoc } from '../../../dapp/relay-gateway-doc.js';

const gzipped = promisify(gzip);

// What a wallet asks of a keeper, less /reserve and /cancel.
const CARRIED = [
  ['GET', /^\/(info|head|quote|events|point|totals)$/],
  ['GET', /^\/status\/0x[0-9a-fA-F]{40}$/],
  ['POST', /^\/(relay|receive|deposit|wrap|rpc)$/],
];
// A gateway in front of several keepers (the multi-keeper service) carries paths that name the keeper: /<id>/evm-pool/keeper/events.
const KEEPER_PATH = /^(?:\/\d+(?:-[a-z][a-z0-9]*)?)?\/evm-pool\/keeper(?=\/)/;
const FORWARDED = ['cf-connecting-ip', 'x-forwarded-for'];
const MAX_SEEN = 100_000;
const JSON_TYPE = { 'content-type': 'application/json' };
const ALONE = { status: 502, headers: { ...JSON_TYPE, 'x-sealed': 'alone' }, body: Buffer.from('{"error":"the answer is too large to share an envelope"}'), gzip: false };

function readBytes(req, max) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > max) { req.resume(); return Promise.reject(new Error('too large')); }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= max) chunks.push(c); });
    req.on('end', () => (size > max ? reject(new Error('too large')) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

// Runs `inner` through the keeper's handler and collects its answer: { status, headers, body }.
function run(handle, inner, timeoutMs) {
  return new Promise((resolve) => {
    const chunks = [];
    let status = 200, headers = {}, done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => finish({ status: 504, headers: JSON_TYPE, body: Buffer.from('{"error":"the keeper did not answer in time"}') }), timeoutMs);
    const res = {
      writeHead(code, h = {}) {
        status = code;
        headers = {};
        for (const [k, v] of Object.entries(h)) if (/^(content-type|retry-after)$/i.test(k)) headers[k.toLowerCase()] = String(v);
      },
      write(d) { chunks.push(Buffer.from(d)); },
      end(d) { if (d) chunks.push(Buffer.from(d)); finish({ status, headers, body: Buffer.concat(chunks) }); },
    };
    Promise.resolve(handle(inner, res)).catch(() => finish({ status: 500, headers: JSON_TYPE, body: Buffer.from('{"error":"internal error"}') }));
  });
}

// { key, handle(req, res, send) }: `handle` is the keeper's own request handler, `prefix` the path its routes live under, `send`
// the handler's way of answering with JSON. `idPrefixed` is for a gateway in front of several keepers: the paths it carries name
// the keeper (/<id>/evm-pool/keeper/…), and it hands them to `handle` as they are.
// `carried`: the [method, path pattern] pairs this gateway carries (the relay's by default). `innerHeaders(outerRequest, { method, path })`: the headers an inner request gets in place of
// the outer request's address headers: for a service that must count each caller without being told who it is.
export function makeSealedGateway({ secret, handle, prefix, now = () => Math.floor(Date.now() / 1000), timeoutMs = 200_000, maxSeen = MAX_SEEN, idPrefixed = false, carried: carriedList = CARRIED, innerHeaders = null }) {
  const keys = gatewayKeys(secret);
  const seen = new Map();   // one-time key and nonce → until when the gateway remembers it
  // A request seen before is refused. The memory is bounded: when full it drops what has expired and then its oldest tenth, and does not
  // refuse new requests (anyone can make a valid one, so refusing would let a flood shut real callers out). A request replayed after it was
  // dropped gets a new keystream for its answer, and is the keeper's to dedupe as it dedupes any resend.
  const fresh = (id, until) => {
    if (seen.has(id)) return false;
    if (seen.size >= maxSeen) {
      const t = now();
      for (const [k, u] of seen) if (u <= t) seen.delete(k);
      let drop = seen.size - Math.floor(maxSeen * 0.9);
      for (const k of seen.keys()) { if (drop-- <= 0) break; seen.delete(k); }
    }
    seen.set(id, until);
    return true;
  };
  return {
    key: { kid: bytesToHex(keys.kid), key: bytesToHex(keys.pub) },
    async handle(req, res, send, settle = null) {
      let bytes;
      try { bytes = await readBytes(req, MAX_REQUEST); } catch { return send(413, { error: 'body too large' }); }
      let opened;
      try { opened = await openRequest(keys, bytes, { now, seen: fresh }); } catch (e) {
        if (!(e instanceof SealedError)) throw e;
        return send(400, { error: 'bad request', t: now() });
      }
      // `settle(requests)`: the service's last say once the envelope is open (a different allowance for a kind of read): a { status, body } refuses the envelope.
      if (settle) { const no = settle(opened.requests); if (no) return send(no.status, no.body); }
      const respond = (sealed) => {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
        res.end(Buffer.from(sealed));
      };
      const carried = (method, path) => {
        if (path.length > 512) return false;
        let route = path.split('?')[0];
        if (idPrefixed) { if (!KEEPER_PATH.test(route)) return false; route = route.replace(KEEPER_PATH, ''); }
        return carriedList.some(([m, re]) => m === method && re.test(route));
      };
      // One request, run through the handler as if from the envelope's sender → { status, headers, body }.
      const runOne = ({ method, path, body }) => {
        if (!carried(method, path)) return { status: 403, headers: JSON_TYPE, body: Buffer.from('{"error":"this request is not carried on the private route"}') };
        const json = body == null ? null : Buffer.from(JSON.stringify(body));
        const inner = Readable.from(json ? [json] : []);
        inner.method = method;
        inner.url = `${prefix}${path}`;
        inner.socket = req.socket;
        inner.headers = { ...(json ? { 'content-type': 'application/json', 'content-length': String(json.length) } : {}) };
        if (innerHeaders) Object.assign(inner.headers, innerHeaders(req, { method, path }));
        else for (const h of FORWARDED) if (req.headers[h] !== undefined) inner.headers[h] = req.headers[h];
        return run(handle, inner, timeoutMs);
      };
      const pack = async (out) => {
        const zip = out.body.length > 1024;
        return { status: out.status, headers: out.headers, body: zip ? await gzipped(out.body) : out.body, gzip: zip };
      };
      if (!opened.batch) {
        const out = await pack(await runOne(opened.requests[0]));
        let sealed;
        try { sealed = await opened.reply(out.status, out.headers, out.body, { gzip: out.gzip }); } catch (e) {
          if (!(e instanceof SealedError)) throw e;
          sealed = await opened.reply(502, JSON_TYPE, Buffer.from('{"error":"the answer is too large for the private route"}'));
        }
        return respond(sealed);
      }
      const parts = await Promise.all((await Promise.all(opened.requests.map(runOne))).map(pack));
      // The answers must fit one envelope: the largest are told to come alone (the caller asks for them again by themselves).
      let total = 4 + 64 + parts.reduce((a, x) => a + x.body.length + 160, 0);
      while (total > MAX_REPLY && parts.length > 1) {
        let big = 0;
        parts.forEach((x, i) => { if (x.body.length > parts[big].body.length) big = i; });
        total -= parts[big].body.length - ALONE.body.length;
        parts[big] = ALONE;
      }
      return respond(await opened.replyMany(parts));
    },
  };
}

// The private route of a service that serves several keepers under /<id>/evm-pool/keeper (evm-pool-keepers.js): `serve` is the
// service's own request handler, `json(res, code, body)` its way of answering with JSON. The result takes POST /sealed and returns
// true when the request was for it. One gateway key and one forwarder target carry every pool, so a wallet's burst of reads for a
// dozen pools is one envelope. An envelope is counted against its sender before it is opened, as a keeper counts its own reads (an
// address in `forwarders` may send ten times as much); each request inside it is counted by the keeper it names, as if the sender
// had made it alone.
//
// GET /sealed/key answers { docs: [...] }: the gateway key, signed for by each of `accounts` (the service's keepers' own keys, read when asked, as
// a keeper starts after this does), so a wallet that knows only a relayer's address, from the relay registry, can seal to this gateway and be sure
// it is the relayer's (dapp/relay-gateway-doc.js). Anyone may read it; it holds nothing private.
// `isolate`: what the keeper counts a request against is the address it came from, and behind a forwarder that is the forwarder's, so every person behind it
// would share one small allowance. With `isolate` an envelope from a listed forwarder is counted under an address made for it alone: the forwarder already limits
// each person it carries (FORWARDER_RATE_PER_MIN), and this gateway limits the forwarder's envelopes (below), so the keeper's own limits then bind a caller, not a crowd.
// An address that is not a listed forwarder keeps its own.
// `bulkClock`: () => milliseconds, the clock of the two `bulk` buckets (the wall clock when absent).
// `bulk`: { carried: [[method, pattern]…], perMin, burst, allPerMin, allBurst, sender(req), cost?(request) }: reads that are many by nature (a page walking a history) and so should not use the allowance the
// writes need. An envelope that holds nothing but these is counted, once opened, against a bucket for its sender (`sender(req)`, a key for the one asking) and one for all senders, and the
// allowance it took before opening is given back (a refused one too, from a listed forwarder); any other envelope is counted as before. `cost(request)`: how many reads one request is (default 1): a request that asks
// for many reads at once (a batch of them) is counted for each.
export function makeServiceGateway({ secret, serve, json, forwarders = [], ratePerMin = 20, log = () => {}, now, accounts = [], isolate = false, idPrefixed = true, carried, innerHeaders, bulk = null, bulkClock = null }) {
  let gateway;
  try { gateway = makeSealedGateway({ secret, handle: serve, prefix: '', idPrefixed, ...(carried ? { carried } : {}), ...(innerHeaders ? { innerHeaders } : {}), ...(now ? { now } : {}) }); } catch (e) { throw new Error(`EVM_POOL_KEEPER_GATEWAY_KEY: ${e.message}`); }
  const v4 = (k) => String(k).replace(/^::ffff:/, '');
  const listed = new Set(forwarders.map((a) => v4(ipKey(a))));
  const burst = Math.max(1, Math.min(30, ratePerMin * 3));
  const one = makeTokenBucket({ perMin: ratePerMin * 6, burst }), many = makeTokenBucket({ perMin: ratePerMin * 60, burst: burst * 10 });
  const allowed = (req) => { const key = clientKey(req); return listed.has(v4(key)) ? many(key) : one(key); };
  const giveBack = (req) => { const key = clientKey(req); (listed.has(v4(key)) ? many : one)(key, -1); };
  const bulkOne = bulk && makeTokenBucket({ perMin: bulk.perMin, burst: bulk.burst, ...(bulkClock ? { now: bulkClock } : {}) }), bulkAll = bulk && makeTokenBucket({ perMin: bulk.allPerMin, burst: bulk.allBurst, ...(bulkClock ? { now: bulkClock } : {}) });
  const isBulk = (r) => { const route = String(r?.path || '').split('?')[0]; return bulk.carried.some(([m, re]) => m === r?.method && re.test(route)); };
  const settleFor = (req, res) => !bulk ? null : (requests) => {
    if (!Array.isArray(requests) || !requests.length || !requests.every(isBulk)) return null;
    const cost = requests.reduce((a, r) => a + (bulk.cost ? Math.max(1, Math.floor(Number(bulk.cost(r))) || 1) : 1), 0);
    const ok = bulkOne(String(bulk.sender(req)), cost) && bulkAll('all', cost);
    // A refused read from a listed forwarder is given back too (the forwarder limits each person it carries): a loop of reads must not use up what the writes behind it need. Anyone else's refused read stays counted.
    if (ok || listed.has(v4(clientKey(req)))) giveBack(req);
    if (ok) return null;
    res.setHeader('Retry-After', '10');
    return { status: 429, body: { error: 'rate limited' } };
  };
  const docs = new Map();
  const docsOf = async () => {
    for (const a of accounts) {
      const k = String(a.address).toLowerCase();
      if (!docs.has(k)) docs.set(k, await makeDoc({ relayer: a.address, key: gateway.key.key, sign: (hash) => a.sign({ hash: `0x${bytesToHex(hash)}` }) }));
    }
    return [...docs.values()];
  };
  const take = (req, res) => {
    const path = (req.url || '').split('?')[0];
    if (path === '/sealed/key' && req.method === 'GET') {
      if (!allowed(req)) { res.setHeader('Retry-After', '10'); json(res, 429, { error: 'rate limited' }); return true; }
      docsOf().then((d) => json(res, 200, { docs: d }), (e) => { log(`private route key: ${safeErr(e)}`); json(res, 500, { error: 'internal error' }); });
      return true;
    }
    if (path !== '/sealed') return false;
    if (req.method !== 'POST') { json(res, 404, { error: 'not found' }); return true; }
    if (!allowed(req)) { res.setHeader('Retry-After', '10'); json(res, 429, { error: 'rate limited' }); return true; }
    if (isolate && listed.has(v4(clientKey(req)))) { const b = crypto.getRandomValues(new Uint8Array(3)); req.headers = { ...req.headers, 'cf-connecting-ip': `10.${b[0]}.${b[1]}.${b[2]}` }; delete req.headers['x-forwarded-for']; }
    gateway.handle(req, res, (code, body) => json(res, code, body), settleFor(req, res)).catch((e) => {
      log(`private route: ${safeErr(e)}`);
      if (!res.headersSent) json(res, 500, { error: 'internal error' }); else res.end();
    });
    return true;
  };
  take.key = gateway.key;
  return take;
}
