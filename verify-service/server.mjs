import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import * as snarkjs from 'snarkjs';

const PORT = parseInt(process.env.PORT || '8080', 10);
const AUTH_TOKEN = process.env.VERIFY_SERVICE_TOKEN || '';
// Without a token /verify is off, unless the operator says the service is to be open (VERIFY_SERVICE_OPEN=1).
const OPEN = process.env.VERIFY_SERVICE_OPEN === '1';
// 500 MB default ceiling — comfortable headroom over pot18 (288 MB), the
// largest blob the service handles today. Operator can tighten via env if
// a smaller circuit's ptau is the only thing in use.
const MAX_BYTES = parseInt(process.env.MAX_BYTES || String(500 * 1024 * 1024), 10);
// Default 3 min per gateway. pot18 is 288 MB and the slowest public
// gateway typically completes the full download in 5–15 s
// once it gets going, but cold-cache misses can add a minute or two of
// indirect lookup.
const FETCH_TIMEOUT_MS = parseInt(process.env.FETCH_TIMEOUT_MS || '180000', 10);

const GATEWAYS = (process.env.IPFS_GATEWAYS || 'https://ipfs.filebase.io/ipfs/,https://ipfs.orbitor.dev/ipfs/,https://gateway.pinata.cloud/ipfs/')
  .split(',').map(s => s.trim()).filter(Boolean);

// A failure that says nothing about the contribution (a gateway down, a timeout, no memory): the caller must NOT read it as "the zkey is bad".
// The API rolls a ceremony's head back on ok:false, so only a verify that ran and said no may answer ok:false; this answers ok:null and is never cached.
class InfraError extends Error {}
const isInfra = (e) => e instanceof InfraError || e?.name === 'TimeoutError' || e?.name === 'AbortError' || /ENOMEM|out of memory|ENOSPC|EMFILE|Array buffer allocation failed/i.test(String(e?.message || e));
const infraResult = (e) => ({ ok: null, retry: true, error: (e && e.message) || String(e) });

const CID_RE = /^[A-Za-z0-9]{46,80}$/;

// Single-flight gate. snarkjs verify holds the full r1cs + ptau + zkey in
// memory; running two in parallel doubles peak RSS and is a quick way to
// OOM a small VM. Queue everything serially — verify is rare (one per
// contribute) and fast enough (5-60s) that latency from queueing is fine.
let _inflight = Promise.resolve();
function serial(fn) {
  const next = _inflight.catch(() => null).then(fn);
  _inflight = next.catch(() => null);
  return next;
}

// Per-(r1cs,ptau,head) verify result cache, in-memory, 1 hour TTL. Lets
// the worker's scheduled handler poll {async:true} every 5 min without
// re-running the underlying verify — first poll kicks it off and returns
// {pending:true}, subsequent polls hit the cache (running → pending,
// done → result). Bounded eviction on each access keeps RAM in check.
const CACHE_TTL_MS = 60 * 60 * 1000;
const verifyCache = new Map();
function _verifyCacheKey({ r1cs_cid, ptau_cid, new_cid }) {
  return `${r1cs_cid}:${ptau_cid}:${new_cid}`;
}
function _verifyCacheEvictStale() {
  const cutoff = Date.now() - CACHE_TTL_MS;
  for (const [k, v] of verifyCache.entries()) {
    if (v.startedAt < cutoff) verifyCache.delete(k);
  }
}

async function fetchToFile(cid, dest) {
  if (!CID_RE.test(cid)) throw new Error(`bad cid: ${cid}`);
  const errs = [];
  for (const gw of GATEWAYS) {
    const url = gw + cid;
    const t0 = Date.now();
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!r.ok) {
        errs.push(`${gw}: HTTP ${r.status}`);
        console.log(`[fetch] ${gw} cid=${cid.slice(0,12)}… HTTP ${r.status} (${Date.now()-t0}ms)`);
        continue;
      }
      const len = Number(r.headers.get('content-length') || '0');
      if (len > MAX_BYTES) {
        errs.push(`${gw}: content-length ${len} > MAX_BYTES ${MAX_BYTES}`);
        console.log(`[fetch] ${gw} cid=${cid.slice(0,12)}… content-length ${len} too big`);
        continue;
      }
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length === 0) {
        errs.push(`${gw}: empty body`);
        console.log(`[fetch] ${gw} cid=${cid.slice(0,12)}… empty body`);
        continue;
      }
      if (buf.length > MAX_BYTES) {
        errs.push(`${gw}: body ${buf.length} > MAX_BYTES ${MAX_BYTES}`);
        console.log(`[fetch] ${gw} cid=${cid.slice(0,12)}… body too big`);
        continue;
      }
      fs.writeFileSync(dest, buf);
      console.log(`[fetch] ${gw} cid=${cid.slice(0,12)}… OK ${buf.length}B (${Date.now()-t0}ms)`);
      return { gw, bytes: buf.length };
    } catch (e) {
      errs.push(`${gw}: ${(e && e.message) || e}`);
      console.log(`[fetch] ${gw} cid=${cid.slice(0,12)}… throw: ${(e && e.message) || e}`);
    }
  }
  throw new InfraError(`all gateways failed for ${cid}: ${errs.join(' | ')}`);
}

async function runVerify({ r1cs_cid, ptau_cid, new_cid }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tacit-verify-'));
  const r1csPath = path.join(tmp, 'circuit.r1cs');
  const ptauPath = path.join(tmp, 'pot.ptau');
  const zkeyPath = path.join(tmp, 'head.zkey');
  const cleanup = () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} };
  const startMs = Date.now();
  try {
    await Promise.all([
      fetchToFile(r1cs_cid, r1csPath),
      fetchToFile(ptau_cid, ptauPath),
      fetchToFile(new_cid,  zkeyPath),
    ]);
    // snarkjs's CLI logger interface — just need an .info/.warn/.error
    // sink so its progress messages don't blow up. Capture .error so the
    // response can surface a useful failure reason instead of just false.
    const captured = [];
    const logger = {
      info:  () => {},
      warn:  (m) => captured.push(`WARN: ${m}`),
      error: (m) => captured.push(`ERROR: ${m}`),
      debug: () => {},
    };
    const ok = await snarkjs.zKey.verifyFromR1cs(r1csPath, ptauPath, zkeyPath, logger);
    const ms = Date.now() - startMs;
    if (ok) return { ok: true, ms };
    return { ok: false, error: captured.find(s => s.startsWith('ERROR')) || 'verify returned false', ms };
  } finally {
    cleanup();
  }
}

function send(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
  });
  res.end(data);
}

// Per-client token bucket in front of /verify (standalone: this image carries only this directory). Counted before the auth check, so a
// token-guessing flood is throttled too. VERIFY_RATE_PER_MIN (default 120) with a burst of a quarter of it; async polls are cheap, a
// fresh verify is serialised behind them anyway.
const RATE_PER_MIN = Number(process.env.VERIFY_RATE_PER_MIN) || 120, RATE_BURST = Math.max(10, Math.round(RATE_PER_MIN / 4));
const buckets = new Map();
function clientOf(req) {
  const cf = String(req.headers['cf-connecting-ip'] || '').trim();
  if (cf && cf.length <= 45 && /^[0-9a-f:.]+$/i.test(cf)) return cf.toLowerCase();
  const f = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return f || req.socket?.remoteAddress || 'unknown';
}
function rateOk(key, t = Date.now()) {
  let b = buckets.get(key);
  if (!b) {
    if (buckets.size >= 10_000) for (const [k, v] of buckets) if (t - v.at > 600_000) buckets.delete(k);
    if (buckets.size >= 10_000) return false;
    b = { tokens: RATE_BURST, at: t }; buckets.set(key, b);
  }
  b.tokens = Math.min(RATE_BURST, b.tokens + ((t - b.at) * RATE_PER_MIN) / 60_000); b.at = t;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    return send(res, 200, { ok: true });
  }
  if (req.method === 'POST' && !rateOk(clientOf(req))) {
    req.resume();
    res.setHeader('retry-after', '30');
    return send(res, 429, { ok: false, error: 'rate limited' });
  }
  if (req.method !== 'POST' || req.url !== '/verify') {
    return send(res, 404, { ok: false, error: 'not found' });
  }
  // Constant-time-ish token check so brute force from the open internet
  // doesn't yield timing oracles. Both strings get compared via timingSafeEqual.
  if (!AUTH_TOKEN && !OPEN) return send(res, 503, { ok: false, error: 'VERIFY_SERVICE_TOKEN is not set' });
  if (AUTH_TOKEN) {
    const hdr = String(req.headers.authorization || '');
    const supplied = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
    const a = Buffer.from(supplied.padEnd(AUTH_TOKEN.length, '\0'));
    const b = Buffer.from(AUTH_TOKEN);
    let okAuth = a.length === b.length && supplied.length === AUTH_TOKEN.length;
    try { if (okAuth) okAuth = crypto.timingSafeEqual(a, b); } catch { okAuth = false; }
    if (!okAuth) return send(res, 401, { ok: false, error: 'unauthorized' });
  }
  let body;
  try {
    const chunks = [];
    let len = 0;
    for await (const c of req) {
      chunks.push(c);
      len += c.length;
      if (len > 4096) return send(res, 413, { ok: false, error: 'request body too large' });
    }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return send(res, 400, { ok: false, error: 'expected JSON body' });
  }
  const { r1cs_cid, ptau_cid, new_cid, async: isAsync } = body || {};
  if (!CID_RE.test(String(r1cs_cid || '')) || !CID_RE.test(String(ptau_cid || '')) || !CID_RE.test(String(new_cid || ''))) {
    return send(res, 400, { ok: false, error: 'r1cs_cid, ptau_cid, new_cid all required and must be CID-shaped' });
  }
  _verifyCacheEvictStale();
  const key = _verifyCacheKey({ r1cs_cid, ptau_cid, new_cid });
  if (isAsync) {
    // Poll mode: first call starts the verify and returns {pending:true};
    // subsequent calls return {pending:true} while it's running, or the
    // cached result once done.
    const cached = verifyCache.get(key);
    if (cached && cached.state === 'done') return send(res, 200, cached.result);
    if (cached && cached.state === 'running') {
      return send(res, 200, { pending: true, runningMs: Date.now() - cached.startedAt });
    }
    verifyCache.set(key, { state: 'running', startedAt: Date.now() });
    serial(() => runVerify({ r1cs_cid, ptau_cid, new_cid })).then(
      result => verifyCache.set(key, { state: 'done', result, startedAt: Date.now() }),
      err   => {
        // A verify that could not run is not a verdict: forget it, so the next poll starts it again.
        if (isInfra(err)) { console.log(`[verify] infra failure, not cached: ${(err && err.message) || err}`); verifyCache.delete(key); return; }
        verifyCache.set(key, { state: 'done', result: { ok: false, error: (err && err.message) || String(err) }, startedAt: Date.now() });
      },
    );
    return send(res, 200, { pending: true, runningMs: 0 });
  }
  // Sync path. Cache the result so a follow-up {async:true} poll returns
  // instantly instead of re-running the same verify.
  try {
    const result = await serial(() => runVerify({ r1cs_cid, ptau_cid, new_cid }));
    verifyCache.set(key, { state: 'done', result, startedAt: Date.now() });
    return send(res, 200, result);
  } catch (e) {
    if (isInfra(e)) return send(res, 503, infraResult(e));
    return send(res, 502, { ok: false, error: (e && e.message) || String(e) });
  }
});

server.headersTimeout = 10_000; server.requestTimeout = 30_000; server.keepAliveTimeout = 5_000; server.maxConnections = 200;
server.listen(PORT, () => {
  console.log(`tacit-verify-service listening on :${PORT} (gateways=${GATEWAYS.length}, auth=${AUTH_TOKEN ? 'enabled' : OPEN ? 'open' : 'no token: /verify is off'})`);
});
