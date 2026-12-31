// Node harness for worker/src/index.js. Bridges node:http to the Web
// Request/Response pair the worker already speaks, builds `env` from
// wrangler.toml [vars] + process.env + KV/cache shims, and replaces the two
// platform services: ctx.waitUntil (floating promises on a long-lived
// process, tracked so shutdown can drain them) and the 5-minute cron
// (wall-clock-aligned so the worker's every-Nth-tick cadence matches
// Cloudflare's scheduler).

import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createKVNamespace } from './kv-store.mjs';
import { makeGuard, isMicro, snapshot, replay, replayConditional } from './guard.mjs';
import { makeClaimHold, markIn, HELD_AGAIN } from './claim-hold.mjs';
import { makeDiskGuard } from './disk-guard.mjs';
import { ipBucket } from '../worker/src/ip-bucket.js';
import { workerOf } from '../worker/src/prover-board.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const WRANGLER_TOML = path.join(__dirname, '..', 'worker', 'wrangler.toml');

// Minimal parser for the worker's wrangler.toml: [vars] KEY = "value" lines
// (the config only uses single-line quoted strings) and [[kv_namespaces]]
// binding/id pairs, which the KV export script reuses.
export function parseWranglerConfig(tomlPath = WRANGLER_TOML) {
  const vars = {};
  const kvNamespaces = [];
  let section = '';
  let current = null;
  for (const raw of fs.readFileSync(tomlPath, 'utf8').split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const sec = /^\[+([^\]]+)\]+$/.exec(line);
    if (sec) {
      section = sec[1];
      if (section === 'kv_namespaces') { current = {}; kvNamespaces.push(current); }
      continue;
    }
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"((?:[^"\\]|\\.)*)"$/.exec(line);
    if (!kv) continue;
    if (section === 'vars') vars[kv[1]] = kv[2];
    else if (section === 'kv_namespaces' && current) current[kv[1]] = kv[2];
  }
  return { vars, kvNamespaces };
}

export function buildEnv(driver, { tomlPath = WRANGLER_TOML, extra = {} } = {}) {
  const { vars } = parseWranglerConfig(tomlPath);
  return {
    ...vars,            // wrangler [vars] as defaults…
    ...process.env,     // …overridden by real env (Render env vars, secrets)
    ...extra,
    REGISTRY_KV: createKVNamespace(driver, 'REGISTRY_KV'),
    UPLOAD_KV: createKVNamespace(driver, 'UPLOAD_KV'),
    ANALYTICS: { writeDataPoint() {} },
  };
}

// --- client IP ------------------------------------------------------------
// The worker reads CF-Connecting-IP for rate-limit bucketing. Off Cloudflare
// that header is client-writable, so it is always stripped from inbound
// requests and re-derived here:
//   1. x-tacit-forwarded-ip, only when x-tacit-proxy-key matches
//      PROXY_TRUST_KEY — set by the workers.dev pass-through proxy so
//      old clients keep per-user rate-limit identity.
//   2. True-Client-IP when TRUST_PROXY=1 (Render). Render sits behind its own
//      Cloudflare, which sets that header to the address it accepted the
//      connection from. Render forwards X-Forwarded-For as
//      `<client-sent…>, <client>, <edge>` (it used to add an internal hop as well; read from the live service on 2026-12-01 with /healthz's
//      `client.seen`), so without True-Client-IP the second hop from the right is Render's own record of the client, and everything left of it is
//      the client's to write. TRUST_PROXY_HOPS (1 to 6, default 2) says how far from the right that is if the platform changes again; a count that is too
//      small gives the edge's address (every client one bucket, safe), one that is too big gives an address the client wrote.
//      TACIT_CLIENT_IP_HEADER names the header the edge sets itself (default true-client-ip); `none` where no edge sets one.
//   3. Socket peer address (direct/local).
const trustProxy = (env) => (env.TRUST_PROXY ?? process.env.TRUST_PROXY) === '1';
const proxyHops = (env) => { const n = Number(env.TRUST_PROXY_HOPS ?? process.env.TRUST_PROXY_HOPS); return Number.isInteger(n) && n >= 1 && n <= 6 ? n : 2; };

// An IPv6 client is counted by its /64, the block a single subscriber is given (worker-relay/src/lib/token-bucket.js does the same for the points service).
export function ipKey(addr) {
  const a = String(addr).trim().toLowerCase();
  if (!a.includes(':') || /^(::ffff:)?\d+\.\d+\.\d+\.\d+$/.test(a)) return a;
  const [h, t = ''] = a.split('::'), head = h ? h.split(':') : [], tail = t ? t.split(':') : [];
  const full = a.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return `${full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export function clientIpFrom(nodeReq, env) { return ipKey(rawClientIp(nodeReq, env)); }
// How the client address of a request was found, without the address: whether the proxy is trusted, whether the edge's True-Client-IP and how many X-Forwarded-For hops
// came with it, what kind of address the connection itself is from, and a keyed hash of the address the limiters will use (it differs from one process to the next, so it
// compares two requests and names no one). /healthz carries it, so the answer to "are clients told apart?" can be read from outside.
export function describeClient(nodeReq, env) {
  const h = nodeReq.headers, peer = String(nodeReq.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  const kind = !peer ? 'none' : /^(127\.|::1$)/.test(peer) ? 'loopback' : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|fc|fd|fe80:)/i.test(peer) ? 'private' : 'public';
  const hops = h['x-forwarded-for'] ? String(h['x-forwarded-for']).split(',').filter((x) => x.trim()).length : 0;
  return { trusted: trustProxy(env), trueClientIp: !!h['true-client-ip'], forwardedHops: hops, peer: kind, key: ipBucket(env, clientIpFrom(nodeReq, env)).slice(0, 8) };
}
function rawClientIp(nodeReq, env) {
  const h = nodeReq.headers;
  const trustKey = env.PROXY_TRUST_KEY || process.env.PROXY_TRUST_KEY;
  if (trustKey && h['x-tacit-proxy-key'] === trustKey && h['x-tacit-forwarded-ip']) {
    return String(h['x-tacit-forwarded-ip']).trim();
  }
  if (trustProxy(env)) {
    // what the edge sets, if it is an address; anything else is not taken for one
    const name = String(env.TACIT_CLIENT_IP_HEADER || process.env.TACIT_CLIENT_IP_HEADER || 'true-client-ip').trim().toLowerCase();
    const tc = name === 'none' ? '' : String(h[name] || '').trim();
    if (tc && tc.length <= 45 && /^[0-9a-f:.]+$/i.test(tc)) return tc;
    const hops = h['x-forwarded-for'] ? String(h['x-forwarded-for']).split(',').map((x) => x.trim()).filter(Boolean) : [];
    if (hops.length >= proxyHops(env)) return hops[hops.length - proxyHops(env)];
  }
  return nodeReq.socket?.remoteAddress || 'anon';
}

const STRIPPED_HEADERS = new Set(['cf-connecting-ip', 'x-tacit-proxy-key', 'x-tacit-forwarded-ip']);

// What a log line names of a request: its path without the query, with any segment that is an address, a key or an id
// (long hex, a Bitcoin address, a long base58 string) written as ':id'. The route stays readable.
const HEX_SEG = /^(0x)?[0-9a-f]{16,}$/i;
const BECH32_SEG = /^(bc1|tb1|bcrt1)[0-9a-z]{6,}$/i;
const B58_SEG = /^[1-9A-HJ-NP-Za-km-z]{25,}$/;
export function logPath(rawUrl) {
  const p = String(rawUrl || '').split(/[?#]/)[0];
  return p.split('/').map((s) => (HEX_SEG.test(s) || BECH32_SEG.test(s) || B58_SEG.test(s) ? ':id' : s)).join('/').slice(0, 200);
}

// --- request body ceiling ---------------------------------------------------
// On Cloudflare the platform capped an inbound body (100 MB) before the worker
// ever saw it; on Node nothing does, and `req.json()` / `req.formData()` buffer
// the whole body into the V8 heap before any handler's own size check runs. On
// a 512 MB instance with the memory guard armed, one unauthenticated POST of a
// few hundred MB to any POST route reaches the hard ratio and recycles the
// process — repeat it and the public API never stays up.
//
// Two ceilings. Anonymous requests get the small one, far above any real op or
// memo submission. The full ceiling (the largest handler-side cap is the 16 MB
// reflection snapshot) is for the relay and prover services, which send the
// box token, and for the multipart upload routes.
export const DEFAULT_MAX_REQUEST_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_ANON_REQUEST_BYTES = 1024 * 1024;
const UPLOAD_PATH = /^\/(ceremony\/[0-9a-f]{64}\/contribute|ceremony\/init)(\?|$)/i;
// The pin routes take a file the handler caps itself (MAX_BYTES, 2 MiB) and a drop snapshot a recipient's browser has to be able to store
// (a few MB), so each gets a ceiling just above what it takes rather than the full upload ceiling.
const PIN_PATH = /^\/pin(\?|$)/i;
// a chat post may carry one picture (worker/src/chat.js holds it to its own cap)
const CHAT_PATH = /^\/chat(\?|$)/;
const PIN_SNAPSHOT_PATH = /^\/pin-airdrop-snapshot(\?|$)/i;
export const PIN_SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;
// A page's program input on its way to the prover network (worker/src/prover-proxy.js caps it at the same 2 MiB).
const PROVER_UPLOAD_PATH = /^\/prover\/upload(\?|$)/i;
export const PROVER_UPLOAD_MAX_BYTES = 2 * 1024 * 1024;
// A burn-deposit bundle carries every transfer's transaction (a few KB each, up to 256 of them, more with merges), so the
// registration and the check take more than the anonymous ceiling.
const BURNDEP_PATH = /^\/reflection\/burndep(\/check)?(\?|$)/i;
export const BURNDEP_MAX_BYTES = 4 * 1024 * 1024;
// A board worker's answer (POST /prover/result, sent with its own worker token, not the box token): a compressed proof of the
// Ethereum-state guest is about 1.3 MB, 1.7 MB as base64 (worker/src/prover-board.js caps the proof at 2 MiB before base64).
const PROVER_RESULT_PATH = /^\/prover\/result(\?|$)/i;
export const PROVER_RESULT_MAX_BYTES = 4 * 1024 * 1024;

function sizeEnv(env, key, dflt) {
  const raw = Number(env?.[key] ?? process.env[key]);
  return Number.isFinite(raw) && raw > 0 ? raw : dflt;
}

function carriesBoxToken(nodeReq, env) {
  const m = String(nodeReq.headers.authorization || '').match(/^Bearer (.+)$/);
  if (!m) return false;
  const a = Buffer.from(m[1]);
  return [env?.CONFIDENTIAL_BOX_TOKEN ?? process.env.CONFIDENTIAL_BOX_TOKEN, env?.DEBUG_TOKEN ?? process.env.DEBUG_TOKEN]
    .some((t) => typeof t === 'string' && t.length >= 16 && Buffer.byteLength(t) === a.length && crypto.timingSafeEqual(a, Buffer.from(t)));
}

// The secrets a caller can show as `Authorization: Bearer ...`: the boxes and the operator, the Discord bot, the executor of passed proposals, the two watchers.
// (The prover workers' own tokens are a list in PROVER_WORKER_TOKENS.) Each of them is 16 characters or more where the worker takes it.
const BEARER_SECRETS = ['CONFIDENTIAL_BOX_TOKEN', 'DEBUG_TOKEN', 'DISCORD_BOT_SECRET', 'GOV_EXEC_TOKEN', 'MOD_WATCH_SECRET', 'NUDGER_SECRET'];
// Does this request carry one of them? A header alone is not enough: anyone can write `Authorization: x`. What the disk guard lets through is the caller that proves it is ours.
export function carriesCredential(nodeReq, env) {
  const m = String(nodeReq.headers.authorization || '').match(/^Bearer (.+)$/);
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const secret = (k) => env?.[k] ?? process.env[k];
  const same = (t) => typeof t === 'string' && t.length >= 16 && Buffer.byteLength(t) === a.length && crypto.timingSafeEqual(a, Buffer.from(t));
  return BEARER_SECRETS.some((k) => same(secret(k))) || !!workerOf(nodeReq.headers.authorization, secret('PROVER_WORKER_TOKENS'));
}

export function maxRequestBytes(env, nodeReq) {
  const full = sizeEnv(env, 'MAX_REQUEST_BYTES', DEFAULT_MAX_REQUEST_BYTES);
  if (!nodeReq || UPLOAD_PATH.test(nodeReq.url || '') || carriesBoxToken(nodeReq, env)) return full;
  if (PIN_PATH.test(nodeReq.url || '')) return Math.min(full, sizeEnv(env, 'MAX_BYTES', 2 * 1024 * 1024) + 1024 * 1024);
  if (PIN_SNAPSHOT_PATH.test(nodeReq.url || '')) return Math.min(full, sizeEnv(env, 'MAX_PIN_SNAPSHOT_REQUEST_BYTES', PIN_SNAPSHOT_MAX_BYTES));
  if (PROVER_UPLOAD_PATH.test(nodeReq.url || '')) return Math.min(full, PROVER_UPLOAD_MAX_BYTES);
  if (CHAT_PATH.test(nodeReq.url || '')) return Math.min(full, 6 * 1024 * 1024);   // a 4 MB GIF, as base64
  if (BURNDEP_PATH.test(nodeReq.url || '')) return Math.min(full, sizeEnv(env, 'MAX_BURNDEP_REQUEST_BYTES', BURNDEP_MAX_BYTES));
  if (PROVER_RESULT_PATH.test(nodeReq.url || '')) return Math.min(full, PROVER_RESULT_MAX_BYTES);
  return Math.min(full, sizeEnv(env, 'MAX_ANON_REQUEST_BYTES', DEFAULT_MAX_ANON_REQUEST_BYTES));
}

// Declared length, when the client sent an honest one. Returns null for a
// chunked body (no Content-Length) — `limitBody` still caps those as they
// stream, so a missing header buys nothing.
export function declaredBodyBytes(nodeReq) {
  const raw = nodeReq.headers['content-length'];
  if (raw == null) return null;
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Cap a Node readable at `limit` bytes: the returned stream errors as soon as
// the body runs past it, so a lying or absent Content-Length cannot buffer more
// than the ceiling. `req.json()` then rejects and the route answers 400/500
// rather than the process dying. Counting happens in a Transform rather than a
// `data` listener on the socket, which would flip it into flowing mode and lose
// the body before `Readable.toWeb` ever read it.
export const BODY_LIMIT_EXCEEDED = Symbol('bodyLimitExceeded');
export const BODY_CUT_SHORT = Symbol('bodyCutShort');
const HOLD_BODY_MAX = 4096;

export function limitBody(nodeReq, limit) {
  let seen = 0, over = false;
  const gate = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      if (seen > limit) { over = true; cb(new Error(`request body exceeds ${limit} bytes`)); return; }
      cb(null, chunk);
    },
  });
  gate.on('error', () => {
    if (!over) return; // the request ended early (below): there is no one left to answer
    // Flag it for the server handler, which answers 413 and then closes. Stop
    // piping and drain the rest to nowhere: destroying the socket here would
    // reset the connection before any response could be written, so the client
    // would see a bare connection failure instead of being told why.
    nodeReq[BODY_LIMIT_EXCEEDED] = true;
    nodeReq.unpipe(gate);
    nodeReq.resume();
  });
  // A request that ends before its whole body has arrived ends the body with an error. `pipe` passes on the end of a body, never the loss of one, so without this
  // whatever was reading the body (`req.json()`) waited for ever, and with it the request's handler and, for a poll, its place among the polls in flight.
  nodeReq.once('close', () => {
    if (nodeReq.complete || gate.destroyed || gate.writableEnded) return;
    nodeReq[BODY_CUT_SHORT] = true;
    gate.destroy(new Error('the request ended before its body did'));
  });
  nodeReq.pipe(gate);
  return gate;
}

// A request body read whole, under the same ceiling: null when it ran past the ceiling (flagged for the 413) or the client went away before its end.
export async function readBody(nodeReq, limit) {
  const chunks = [];
  try { for await (const c of limitBody(nodeReq, limit)) chunks.push(c); } catch { return null; }
  return Buffer.concat(chunks);
}

// `body`: the request's body already read whole (readBody), for a request that is put to the worker more than once; otherwise it is streamed.
export function toWebRequest(nodeReq, env, body = null) {
  const proto = trustProxy(env)
    ? (nodeReq.headers['x-forwarded-proto'] || 'https')
    : 'http';
  const host = nodeReq.headers.host || 'localhost';
  const url = `${proto}://${host}${nodeReq.url}`;

  const headers = new Headers();
  for (const [name, value] of Object.entries(nodeReq.headers)) {
    if (STRIPPED_HEADERS.has(name)) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
  }
  headers.set('CF-Connecting-IP', clientIpFrom(nodeReq, env));

  const init = { method: nodeReq.method, headers };
  if (nodeReq.method !== 'GET' && nodeReq.method !== 'HEAD') {
    if (body) init.body = body;
    else {
      init.body = Readable.toWeb(limitBody(nodeReq, maxRequestBytes(env, nodeReq)));
      init.duplex = 'half';
    }
  }
  return new Request(url, init);
}

// Three CORS headers are read by a browser only on the answer to a preflight (OPTIONS): the methods and headers that may be asked for, and how long that holds.
// On any other answer nothing reads them: about 130 bytes on every response, which for the two-byte answer to a poll is a fifth of what is sent.
// `preflight: false` leaves them off (the origin, the exposed headers and Vary stay); CORS_FULL_HEADERS=1 keeps them on everything.
const PREFLIGHT_ONLY = new Set(['access-control-allow-methods', 'access-control-allow-headers', 'access-control-max-age']);
export async function writeWebResponse(resp, nodeRes, { preflight = true } = {}) {
  const headers = {};
  for (const [k, v] of resp.headers) { if (!preflight && PREFLIGHT_ONLY.has(k)) continue; headers[k] = v; }
  nodeRes.writeHead(resp.status, headers);
  if (!resp.body) { nodeRes.end(); return; }
  // pipeline destroys both ends on either side's failure — a client abort
  // cancels the source web stream instead of pinning its socket and buffers.
  try {
    await pipeline(Readable.fromWeb(resp.body), nodeRes);
  } catch (e) {
    if (e?.code !== 'ERR_STREAM_PREMATURE_CLOSE') throw e; // client went away — routine for polling clients
  }
}

// --- waitUntil tracking -----------------------------------------------------
export function createCtxFactory() {
  const pending = new Set();
  const track = (p) => {
    const tracked = Promise.resolve(p)
      .catch((e) => console.error('[waitUntil]', e?.stack || e))
      .finally(() => pending.delete(tracked));
    pending.add(tracked);
    return tracked;
  };
  return {
    pending,
    makeCtx() {
      const own = new Set();
      return {
        waitUntil(p) { own.add(track(p)); },
        passThroughOnException() {},
        // Settle this invocation's waitUntil chain, including promises
        // registered while draining — Cloudflare keeps the invocation alive
        // the same way. Used by the cron loop's overlap guard.
        async _drain() {
          while (own.size) {
            const batch = [...own];
            await Promise.allSettled(batch);
            for (const p of batch) own.delete(p);
          }
        },
      };
    },
    async drainAll(timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs;
      while (pending.size && Date.now() < deadline) {
        await Promise.race([
          Promise.allSettled([...pending]),
          new Promise((r) => setTimeout(r, 250)),
        ]);
      }
      return pending.size;
    },
  };
}

// --- HTTP server ------------------------------------------------------------

// Names the route behind a heap jump. The cron has its own per-stage trace
// (CRON_MEM_TRACE), but the expensive work here is not all on the cron: the
// reflection batch is assembled on a request, polled by the reflection relayer, so
// growth that no cron stage accounts for is otherwise unattributable. Logs
// only requests that retain more than the threshold, so it stays quiet.
// MEM_TRACE_MB=0 turns it off.
const memTraceBytes = (() => {
  const mb = process.env.MEM_TRACE_MB === undefined ? 32 : Number(process.env.MEM_TRACE_MB);
  return Number.isFinite(mb) && mb > 0 ? mb * 1024 * 1024 : 0;
})();

// `sealed(nodeReq, nodeRes, handle)`: a gateway in front of the handler (server/sealed-api.mjs). It takes the requests meant for it and returns true, and it runs
// the requests it carries through `handle`, the handler below, as if they had come in on their own.
// Every answer the harness itself writes (shed, busy, too large, storage down, internal error) carries the same CORS headers the worker's answers do,
// so a browser reads the status and Retry-After instead of reporting a CORS failure for what is really a 503.
const CORS_HEAD = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Expose-Headers': 'Retry-After' };

// `v2`: the v2 node's proxy (server/v2-node.mjs), which answers every request under /v2/.
export function createTacitServer({ workerModule, env, driver, ctxFactory, sealed = null, kvStats = null, v2 = null, v2Beta = null, move = null, tide = null, tideNode = null, swapLp = null }) {
  // `srv` is named so the handler can read `srv.memGuard`, which the caller attaches
  // after construction — the guard needs the shutdown routine, which needs
  // the server, so one of the two has to be wired up late.
  // Load shedding and a short shared cache for the polled summaries (server/guard.mjs); API_GUARD=off removes both.
  const guard = makeGuard({ env: { ...process.env, ...env } });
  // Anonymous writes that grow the database are refused as it nears its disk (server/disk-guard.mjs); DISK_GUARD=off removes it.
  const disk = makeDiskGuard({ env: { ...process.env, ...env }, size: () => driver.databaseSize?.() ?? null, sweep: () => driver.sweepExpired?.() ?? 0 });
  const fullCors = String(env.CORS_FULL_HEADERS ?? process.env.CORS_FULL_HEADERS ?? '') === '1';
  // An idle poll of the prover fleet is kept open and asked again here rather than by its machine (server/claim-hold.mjs); off unless CLAIM_HOLD_MS is set.
  const holds = makeClaimHold({ env: { ...process.env, ...env }, mark: markIn(driver), log: (m) => console.log(`[claim-hold] ${m}`) });
  // The health check must answer inside the platform's five seconds even when the loop is busy, so the storage probe runs at most every five seconds in the
  // background and the answer is the last result: a probe that is slow is not a reason to be restarted, one that failed is.
  let dbOk = true, dbAt = 0, dbProbe = null;
  const probeDb = () => (dbProbe ||= driver.get('REGISTRY_KV', '__health__').then(() => { dbOk = true; }, () => { dbOk = false; }).finally(() => { dbAt = Date.now(); dbProbe = null; }));
  // `direct`: the request came to this server's own socket (the private route's requests and the Nostr road's did not).
  const handle = async (nodeReq, nodeRes, direct = false) => {
    let adm = null;
    try {
      if (nodeReq.url === '/healthz') {
        if (Date.now() - dbAt > 5000) await Promise.race([probeDb(), new Promise((r) => setTimeout(r, 2500))]); // cheap PK probe; fails if storage is down
        if (!dbOk) { nodeRes.writeHead(503, { ...CORS_HEAD, 'Content-Type': 'application/json' }); nodeRes.end(JSON.stringify({ ok: false, error: 'storage is down' })); return; }
        nodeRes.writeHead(200, { ...CORS_HEAD, 'Content-Type': 'application/json' });
        nodeRes.end(JSON.stringify({
          ok: true,
          pending: ctxFactory.pending.size,
          // How long this process has been up. Without it a restart can only be
          // inferred from a memory reading dropping between two polls, which
          // looks the same as a large collection and misses anything that comes
          // and goes between them entirely.
          uptimeSec: Math.round(process.uptime()),
          // which commit this process was built from (Render sets it), so a deploy can be checked from outside
          commit: String(process.env.RENDER_GIT_COMMIT || '').slice(0, 9) || null,
          mem: srv.memGuard?.snapshot?.() ?? null,
          guard: { lagMs: guard.state.lagMs, shedding: guard.state.shedding, shed: guard.state.shed, polls: guard.state.polls },
          client: describeClient(nodeReq, env),
          disk: disk.snapshot(),
          ...(holds.on ? { holds: holds.state() } : {}),
        }));
        return;
      }
      // a poll the service can do without while it is behind: told to come back later, ahead of any work
      // an anonymous write that would grow a database near its disk is turned away, before any work (a request that carries one of our secrets is not anonymous; the secrets are only compared once the disk is nearly full)
      const full = disk.check(nodeReq.method, nodeReq.url, { authed: disk.state !== 'ok' && carriesCredential(nodeReq, env) });
      if (full) {
        nodeReq.resume();
        nodeRes.writeHead(full.status, { ...CORS_HEAD, 'Content-Type': 'application/json', 'Retry-After': String(full.retryAfter), 'Cache-Control': 'no-store' });
        nodeRes.end(JSON.stringify({ error: 'the service is not taking new writes of this kind just now: try again later', retryAfter: full.retryAfter }));
        return;
      }
      adm = guard.admit(nodeReq.method, nodeReq.url, `${nodeReq.method}|${nodeReq.url}|${nodeReq.headers.origin || ''}`);
      if (!adm.ok) {
        nodeReq.resume();
        nodeRes.writeHead(adm.status, { ...CORS_HEAD, 'Content-Type': 'application/json', 'Retry-After': String(adm.retryAfter), 'Cache-Control': 'no-store' });
        nodeRes.end(JSON.stringify({ error: 'busy: try again later', retryAfter: adm.retryAfter }));
        return;
      }
      if (v2Beta && /^\/v2-beta\//.test(nodeReq.url)) { await v2Beta(nodeReq, nodeRes); return; }
      if (v2 && /^\/v2\//.test(nodeReq.url)) { await v2(nodeReq, nodeRes); return; }
      if (swapLp && /^\/swap-lp\//.test(nodeReq.url)) { await swapLp(nodeReq, nodeRes); return; }
      if (move && /^\/starfish-move\//.test(nodeReq.url)) { await move(nodeReq, nodeRes); return; }
      if (tideNode && /^\/tide\//.test(nodeReq.url)) { await tideNode(nodeReq, nodeRes); return; }
      if (tide && /^\/tide-move\//.test(nodeReq.url)) { await tide(nodeReq, nodeRes); return; }
      // Reject an oversize body on its declared length, before a byte of it is
      // read — the streaming cap in `toWebRequest` is the backstop for a body
      // that arrives chunked or under-declares itself.
      const bodyLimit = maxRequestBytes(env, nodeReq);
      const declared = declaredBodyBytes(nodeReq);
      if (declared !== null && declared > bodyLimit) {
        nodeReq.resume(); // drain so the socket closes cleanly instead of stalling the client
        nodeRes.writeHead(413, { ...CORS_HEAD, 'Content-Type': 'application/json' });
        nodeRes.end(JSON.stringify({ error: `request body exceeds ${bodyLimit} bytes` }));
        return;
      }
      const overBody = () => nodeReq[BODY_LIMIT_EXCEEDED] === true;
      const tooLarge = () => {
        if (!nodeRes.headersSent) nodeRes.writeHead(413, { ...CORS_HEAD, 'Content-Type': 'application/json', Connection: 'close' });
        if (!nodeRes.writableEnded) nodeRes.end(JSON.stringify({ error: `request body exceeds ${bodyLimit} bytes` }));
      };
      // A poll that may be held has its body read whole first (a few hundred bytes), so the same request can be put to the worker again while it is held.
      const held = direct && holds.takes(nodeReq.method, nodeReq.url, nodeReq.headers['user-agent']);
      let body = null;
      if (held) {
        body = await readBody(nodeReq, bodyLimit);
        if (body === null) { if (overBody()) tooLarge(); return; }   // too large, or the client went away mid-body
      }
      const req = held ? null : toWebRequest(nodeReq, env);
      // This is what the request retained, not what it peaked at: a handler
      // that allocates hundreds of MB and frees it before returning shows as
      // nothing here. That case still surfaces, as a mem-guard soft/hard line
      // with no request to blame, which narrows it just as usefully.
      const before = memTraceBytes ? process.memoryUsage().heapUsed : 0;
      let resp;
      try {
        const counted = (fn) => (kvStats ? kvStats.run(`${nodeReq.method} ${kvStats.shapeOfPath(nodeReq.url)}`, fn) : fn());
        if (held) {
          // Each ask is the request as it came, built again from the body that was read: to the worker it is the machine asking again. The later ones are marked.
          const once = async (again = false) => snapshot(await counted(() => {
            const ask = toWebRequest(nodeReq, env, body);
            if (again) ask[HELD_AGAIN] = true;
            return workerModule.fetch(ask, env, ctxFactory.makeCtx());
          }));
          const first = await once();
          adm.done();   // a place among the polls in flight is for an ask being answered, not for a request that waits
          // a claim is a few hundred bytes: a larger one is answered as it comes, so that what waits never keeps much
          const ans = body.length > HOLD_BODY_MAX ? first : await holds.hold(nodeRes, first, async () => {
            const turn = guard.admit(nodeReq.method, nodeReq.url);
            if (!turn.ok) return null;   // the service is behind: this ask is not made, as a machine told to come back later would not make it
            try { return await once(true); } finally { turn.done(); }
          });
          if (!ans) return;   // the client went away while its poll was held
          resp = replay(ans);
        } else {
          const serve = () => isMicro(nodeReq.method, nodeReq.url)
            ? guard.micro(`${nodeReq.method}|${nodeReq.url}|${nodeReq.headers.origin || ''}`, async () => snapshot(await workerModule.fetch(req, env, ctxFactory.makeCtx()))).then((s) => replayConditional(s, nodeReq.headers['if-none-match']))
            : workerModule.fetch(req, env, ctxFactory.makeCtx());
          resp = await counted(serve);
        }
      } catch (e) {
        if (nodeReq[BODY_CUT_SHORT]) return; // the client went away mid-body: no one to answer
        if (!overBody()) throw e;
        resp = null; // the streaming cap tripped mid-read; answered as 413 below
      }
      if (nodeReq[BODY_CUT_SHORT]) { resp?.body?.cancel?.().catch(() => {}); return; }
      // A body that ran past the ceiling while streaming (chunked, or an
      // under-declared Content-Length) reaches here either as a thrown read
      // error or as a handler's own "bad json" — neither says what happened, so
      // the flag wins and the client is told plainly.
      if (overBody()) { tooLarge(); return; }
      if (memTraceBytes && !held) {   // (a held request spans half a minute of everyone's allocations: not its own)
        const after = process.memoryUsage().heapUsed;
        if (after - before > memTraceBytes) {
          const mb = (n) => Math.round(n / (1024 * 1024));
          console.warn(`[req-mem] ${nodeReq.method} ${logPath(nodeReq.url)} +${mb(after - before)}MB heap -> ${mb(after)}MB`);
        }
      }
      await writeWebResponse(resp, nodeRes, { preflight: nodeReq.method === 'OPTIONS' || fullCors });
    } catch (e) {
      // The client went away mid-response (tab closed, a proxy timeout) — Node can no longer pipe into
      // the socket. Routine under any concurrent load, not a handler bug; nothing to write back to either.
      if (e?.code === 'ERR_STREAM_UNABLE_TO_PIPE') { console.log('[harness] client disconnected mid-response', nodeReq.method, logPath(nodeReq.url)); return; }
      console.error('[harness]', nodeReq.method, logPath(nodeReq.url), e?.stack || e);
      if (!nodeRes.headersSent) nodeRes.writeHead(500, { ...CORS_HEAD, 'Content-Type': 'application/json' });
      if (!nodeRes.writableEnded) nodeRes.end(JSON.stringify({ error: 'internal error' }));
    } finally { if (adm?.ok) adm.done(); }
  };
  const srv = http.createServer((nodeReq, nodeRes) => (sealed && sealed(nodeReq, nodeRes, handle) ? undefined : handle(nodeReq, nodeRes, true)));
  // The platform's proxy keeps its connections to this service open and uses them again. Node closes a connection that has been idle for five seconds, and a request
  // the proxy sends down one at that moment is answered 502 to its client. An idle connection is kept here for longer than the proxy keeps it, so the proxy is
  // the one that closes it (KEEP_ALIVE_MS, default 120 s; 0 leaves Node's own times), and the time allowed for a request's headers stays above that.
  const keepMs = (() => { const raw = env.KEEP_ALIVE_MS ?? process.env.KEEP_ALIVE_MS, n = Number(raw); return raw != null && raw !== '' && Number.isFinite(n) && n >= 0 ? n : 120_000; })();
  if (keepMs > 0) { srv.keepAliveTimeout = keepMs; srv.headersTimeout = Math.max(srv.headersTimeout || 0, keepMs + 1000); }
  srv.diskGuard = disk;   // for a test, and for shutdown
  srv.claimHold = holds;  // for a test, and for shutdown: `release()` answers every held poll at once
  srv.handle = handle;   // for a road that is not this server's own socket (a Nostr relay, server/index.mjs)
  return srv;
}

// --- cron -------------------------------------------------------------------
export const CRON_INTERVAL_MS = 5 * 60 * 1000;

export const nextTickDelay = (now = Date.now(), interval = CRON_INTERVAL_MS) =>
  interval - (now % interval);

export function startCron({ workerModule, env, driver, ctxFactory, intervalMs = CRON_INTERVAL_MS, kvStats = null }) {
  let timer = null;
  let running = false;
  let stopped = false;

  // A tick's waitUntil drain gets a deadline: one hung promise (a stalled
  // upstream fetch) must not leave `running` latched and silently kill every
  // future tick until restart. Stragglers stay tracked in ctxFactory.pending
  // for shutdown draining; the next tick proceeds without them.
  const drainLimitMs = Math.max(intervalMs - 30_000, 60_000);

  async function tick() {
    if (running) { console.warn('[cron] previous tick still running, skipping'); return; }
    running = true;
    const ctx = ctxFactory.makeCtx();
    try {
      await (kvStats ? kvStats.run('cron', () => workerModule.scheduled({ scheduledTime: Date.now(), cron: '*/5 * * * *' }, env, ctx)) : workerModule.scheduled({ scheduledTime: Date.now(), cron: '*/5 * * * *' }, env, ctx));
      let drainTimer;
      const timedOut = await Promise.race([
        ctx._drain().then(() => false),
        new Promise((r) => { drainTimer = setTimeout(() => r(true), drainLimitMs); }),
      ]);
      clearTimeout(drainTimer);
      if (timedOut) {
        console.warn(`[cron] waitUntil drain exceeded ${drainLimitMs}ms; abandoning stragglers (${ctxFactory.pending.size} tracked)`);
      }
      const swept = await driver.sweepExpired();
      if (swept > 0) console.log(`[cron] swept ${swept} expired kv rows`);
    } catch (e) {
      console.error('[cron]', e?.stack || e);
    } finally {
      running = false;
    }
  }

  function arm() {
    if (stopped) return;
    timer = setTimeout(() => { arm(); tick(); }, nextTickDelay(Date.now(), intervalMs));
  }
  arm();

  return {
    stop() { stopped = true; if (timer) clearTimeout(timer); },
    tick, // exposed for a manual kick (`/scan`-style unstick)
  };
}
