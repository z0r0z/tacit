// The relay's read endpoints as one transport that remembers which of them are failing.
//
// viem's fallback() starts every call at the first endpoint and walks down the list, so an endpoint that is over its quota or
// rate-limited is asked again, and fails again, on every call, before the next one is tried; and when the whole list fails only the
// last endpoint's error is left, which hid what was wrong (2026-11-28: the primary was a Tenderly gateway over its plan's quota, the
// next a public endpoint the shared Render address had rate-limited, the third a host that no longer resolves, and what surfaced was
// the last one's "You reached Public endpoint rate limit").
//
// Here an endpoint that fails the way a host fails (unreachable, a server fault, a rate limit, a quota) is put aside for a while and the
// calls go to the others; one asked about something it cannot serve (a log range too wide, a proof too old, an archive request) is only
// passed over for that call, since it is not unwell; a verdict about the call itself (a revert, a nonce) is the same everywhere and is
// thrown at once. When every endpoint is put aside they are all asked anyway, in order, so a list that has all recovered is not left
// waiting out the clock. Each endpoint put aside is said once in the log with its host and the reason, never its URL (it can carry a key).

import { isRateLimited, errDetail } from './landed-elsewhere.js';

export const hostOf = (url) => { try { return new URL(url).host; } catch { return 'rpc'; } };

// What the same call would get from any node: not a fault of the endpoint, so no other is asked.
const VERDICT = /execution reverted|reverted with|nonce too (low|high)|already known|known transaction|replacement transaction underpriced|insufficient funds|intrinsic gas too low|exceeds block gas limit|invalid (sender|signature)/i;
export function isVerdict(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    if (x.name === 'ContractFunctionRevertedError' || x.name === 'ExecutionRevertedError' || x.name === 'TransactionRejectedRpcError') return true;
    if (VERDICT.test(`${x.shortMessage || ''} ${x.details || ''} ${x.message || ''}`)) return true;
  }
  return false;
}

// A provider telling us the plan is used up (Tenderly: HTTP 403 "You've reached the quota limit for your current plan"; others 402): it will not clear in a minute.
const QUOTA = /quota|upgrade|plan limit|monthly|capacity|payment required|exceeded/i;
export function isQuota(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    const status = x.status ?? x.code;
    if ((status === 402 || status === 403) && QUOTA.test(`${x.shortMessage || ''} ${x.details || ''} ${x.message || ''}`)) return true;
    if (status === 402) return true;
  }
  return false;
}

// A host that is down or erroring on its own account: nothing reached it, it timed out, or it answered with a server fault.
const FAULT = /fetch failed|econn|enotfound|etimedout|socket hang up|took too long|timed? ?out|service unavailable|bad gateway|gateway time-?out|internal error|temporarily unavailable|header not found|missing trie/i;
export function serverFault(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) {
    if (x.name === 'TimeoutError') return true;
    if (x.name === 'HttpRequestError' && (x.status == null || x.status >= 500)) return true;
    if (FAULT.test(`${x.shortMessage || ''} ${x.details || ''} ${x.message || ''}`)) return true;
  }
  return false;
}
// A refusal of this request that says nothing about the endpoint's health: a log range or a proof depth it does not serve, an archive request
// without its token, a method its free tier leaves out. The next endpoint is asked; this one stays in the list.
const LIMITED = /archive|personal token|range|too large|too many (logs|results)|not supported|unsupported|not available|proof window|invalid (params|argument)|limited to \d|free plan|10000 blocks|missing or invalid parameters/i;
export function limitedRequest(e) {
  for (let x = e, d = 0; x && d < 8; x = x.cause, d++) if (LIMITED.test(`${x.shortMessage || ''} ${x.details || ''} ${x.message || ''}`)) return true;
  return false;
}
const forbidden = (e) => { for (let x = e, d = 0; x && d < 8; x = x.cause, d++) if (x.status === 403) return true; return false; };

// `endpoints`: [{ url, request({ method, params }) }]. -> { request, state }
export function makeFailover(endpoints, { cooldownMs = 45_000, quotaCooldownMs = 10 * 60_000, now = Date.now, log = () => {} } = {}) {
  const until = new Map();      // url -> when it may be asked first again
  const said = new Map();       // url -> when it was last said, so a long outage is one line a minute
  const aside = (e, err) => {
    const quota = isQuota(err);
    const wait = quota ? quotaCooldownMs : cooldownMs;
    until.set(e.url, now() + wait);
    if (now() - (said.get(e.url) || 0) >= 60_000) {
      said.set(e.url, now());
      log(`[rpc] ${hostOf(e.url)} put aside for ${Math.round(wait / 1000)}s: ${quota ? 'over its quota' : isRateLimited(err) ? 'rate limited' : 'failing'} (${errDetail(err, 140)})`);
    }
  };
  async function request(args) {
    const t = now();
    const live = endpoints.filter((e) => (until.get(e.url) || 0) <= t);
    const resting = endpoints.filter((e) => !live.includes(e));
    let last;
    for (const e of [...live, ...resting]) {
      try {
        const out = await e.request(args);
        if (until.has(e.url)) { until.delete(e.url); log(`[rpc] ${hostOf(e.url)} answered again`); }
        return out;
      } catch (err) {
        if (isVerdict(err)) throw err;
        last = err;
        if (isQuota(err) || isRateLimited(err) || serverFault(err) || (forbidden(err) && !limitedRequest(err))) aside(e, err);
      }
    }
    throw last;
  }
  return { request, state: () => endpoints.map((e) => ({ host: hostOf(e.url), asideForMs: Math.max(0, (until.get(e.url) || 0) - now()) })) };
}
