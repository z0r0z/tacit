// A provider reached through a board (fastbridge-board.js) instead of a server of its own: the user's calls are sealed to the
// provider's gateway key and left on the board, the provider's answers are sealed back to the call's one-time key, and each side
// polls. The requests are the ones of the HTTP API (fastbridge-provider.js `handle`), so a provider in a browser tab, which
// cannot serve a request, answers the same calls a daemon does. The sealing is the private route's (sealed-request.js).
//
//   const counter = makeMailboxCounter({ board, gateway })            the user's side: a counter for the Bitcoin locker
//   const mail = makeMailboxServer({ board, keys, handle, signReply })  the provider's side: mail.pump() answers what has arrived
//   const ads = makeAdPublisher({ board, handle, claimPriv, claimPub, keys })   ads.publish() posts the provider's current terms
//   const provider = makeProvider({ service, board, claimPriv, claimPub, keys })  all three on timers, with the service's tick
//
//   board   { post(gateway, bytes), reply(id), inbox(gateway, after), putReply(id, bytes, sig), putAd(ad), ads() }: a Board object
//           (fastbridge-board.js), or the same calls over HTTP (makeBoardClient)

import { sealRequest, openRequest, gatewayKeys, SealedError } from './sealed-request.js';
import { makeCounter } from './fastbridge-http.js';
import { checkAd, messageId, replyDigest, dropDigest, signAd, adLabel } from './fastbridge-board.js';
import { signSchnorr, bigintToBytes32 } from './bulletproofs.js';
import { hmac, sha256, bytesToHex, hexToBytes } from './vendor/tacit-deps.min.js';

const te = new TextEncoder();
const td = new TextDecoder();
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const scalar32 = (priv) => (priv instanceof Uint8Array ? priv : typeof priv === 'bigint' ? bigintToBytes32(priv) : hexToBytes(strip(priv)));

// The gateway key a provider opens requests with, made from its own key and not the key its swaps are signed with.
export const gatewayOf = (claimPriv) => gatewayKeys(bytesToHex(hmac(sha256, scalar32(claimPriv), te.encode('tacit-fastbridge-gateway-v1'))));

// ── the user's side ──

// `claimPub`: the provider the page chose, so the board takes the request for that provider's ad alone.
export function makeMailboxCall({ board, gateway, claimPub = null, now, pollMs = 1500, timeoutMs = 45000, sleep = sleepMs, clock = () => Date.now() }) {
  return async (method, path, body) => {
    const sealed = await sealRequest(gateway, { method, path, body: body === undefined ? null : body }, now ? { now } : undefined);
    const { id } = await (claimPub ? board.post(gateway, sealed.bytes, claimPub) : board.post(gateway, sealed.bytes));
    if (id !== messageId(sealed.bytes)) throw new Error('the board kept the request under another name');
    for (const start = clock(); clock() - start < timeoutMs;) {
      await sleep(pollMs);
      const bytes = await board.reply(id);
      if (!bytes) continue;
      // a provider's answer is never compressed, so one that says it is is not opened
      const out = await sealed.open(bytes, { inflate: false });
      let json = null;
      try { json = JSON.parse(td.decode(out.body)); } catch { /* an answer with no body */ }
      return { status: out.status, body: json };
    }
    throw new Error('the provider did not answer');
  };
}
export const makeMailboxCounter = (opts) => makeCounter(makeMailboxCall(opts));

// The providers whose ads are on the board and check out: signed by their key, current, and naming the gateway key their
// requests are to be sealed to. Each comes with a counter for the Bitcoin locker.
export async function readProviders({ board, now = () => Math.floor(Date.now() / 1000), call = {} }) {
  const out = [];
  for (const ad of await board.ads()) {
    try { checkAd(ad, now()); } catch { continue; }
    out.push({ id: ad.claimPub, kind: 'mailbox', name: adLabel(ad), ad, counter: makeMailboxCounter({ board, gateway: ad.gateway, claimPub: ad.claimPub, now, ...call }) });
  }
  return out;
}

// ── the provider's side ──

// `concurrency`: how many requests are answered at once. One at a time, a slow request (a lock judged against explorers, a status read) held every
// request behind it, the board's queue for the provider filled to its limit of 64, and the board turned new requests away with a 503
// ("the provider has all the requests it takes") on 2026-11-12 while a dozen pages polled.
export function makeMailboxServer({ board, keys, handle, signReply, now = () => Math.floor(Date.now() / 1000), pollMs = 2000, concurrency = 6, log = () => {}, handleMs = 60000, stuckMs = 180000, clock = () => Date.now() }) {
  const gw = bytesToHex(keys.pub);
  const seen = new Map();
  let after = 0, boot = null, busy = false, busySince = 0, timer = null;
  // a request whose handler never returns (a node that does not answer) is let go of after `handleMs`, so it holds up neither the lane nor the next read; and a read
  // that has held the loop for `stuckMs` (a hang nothing above bounds) is given up on, so the inbox is read again. Nothing is answered twice: `fresh` drops a request seen.
  const bounded = (p, ms, what) => { let t; return Promise.race([Promise.resolve(p), new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} took over ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(t)); };
  // The claim key signs what the provider posts to the board. A request posted under another ad that names this gateway is not the claim key's to answer
  // or set aside, and the board refuses it; the gateway key, which opened it, then signs it (a board that takes only the claim key refuses that too, as before).
  const gwSign = (digest) => signSchnorr(digest, bigintToBytes32(keys.g));
  const either = async (post, digest) => { try { return await post(bytesToHex(signReply(digest))); } catch (e) { if (typeof keys.g !== 'bigint') throw e; return post(bytesToHex(gwSign(digest))); } };
  // a request is answered once: a one-time key and nonce seen again is dropped
  const fresh = (id, until) => {
    const t = now();
    for (const [k, u] of seen) if (u <= t) seen.delete(k);
    if (seen.has(id)) return false;
    seen.set(id, until);
    return true;
  };
  async function pump() {
    if (busy && clock() - busySince > stuckMs) { log({ level: 'warn', msg: 'the inbox read has been stuck: reading it again', secs: Math.round((clock() - busySince) / 1000) }); busy = false; }
    if (busy) return 0;
    busy = true; busySince = clock();
    let n = 0;
    try {
      let r = await board.inbox(gw, after);
      // a board that has restarted numbers its messages from the start: a cursor from before it would skip every new one, so a changed run is read from 0 (a request already answered is dropped by `fresh`)
      if (r.boot && r.boot !== boot) { if (boot) { after = 0; r = await board.inbox(gw, 0); } boot = r.boot; }
      const { next, items } = r;
      // up to `concurrency` at once, each answered or logged on its own: one that fails, or is slow, holds up none of the others
      let i = 0;
      const lane = async () => {
        for (let m = items[i++]; m; m = items[i++]) {
          n++;
          try {
            let req;
            try { req = await openRequest(keys, m.bytes, { now, seen: fresh }); } catch (e) {
              // a request this gateway cannot open can never be answered: it is set aside so it does not wait in the queue (a board without `drop` keeps it)
              if (e instanceof SealedError && board.drop) await either((sig) => board.drop(m.id, sig), dropDigest(m.id)).catch(() => {});
              throw e;
            }
            // (the board's tag of the client address, when it gives one: the provider's holds are then shared out per client and not among all of the board's)
            const out = await bounded(handle({ method: req.method, path: req.path, body: req.body, ...(typeof m.from === 'string' && /^[0-9a-f]{16}$/.test(m.from) ? { client: `board:${m.from}` } : {}) }), handleMs, 'the provider\'s handler');
            const bytes = await req.reply(out.status, {}, te.encode(JSON.stringify(out.body)));
            await either((sig) => board.putReply(m.id, bytes, sig), replyDigest(m.id, bytes));
          } catch (e) { log({ level: 'warn', msg: 'a request was not answered', error: String((e && e.message) || e).slice(0, 120) }); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, lane));
      for (const m of items) after = Math.max(after, m.seq);
      if (!items.length) after = Math.max(after, next);
    } finally { busy = false; }
    return n;
  }
  return {
    pump,
    start() { if (!timer) timer = setInterval(() => { pump().catch((e) => log({ level: 'warn', msg: 'the board could not be read', error: String((e && e.message) || e).slice(0, 120) })); }, pollMs); },
    stop() { clearInterval(timer); timer = null; },
  };
}

// The provider's ad: its terms and what it can take now, read from its own handler, signed with its claim key. Each ad stands for
// AD_SECS (inside the board's 600 s), several times the posting interval, so a late or failed post (a throttled tab, a board that
// did not answer once) never leaves a gap in which a bridger finds no provider.
const AD_SECS = 360;
// What a provider is called when nobody named it: the first six hex digits of its key. Two providers that never chose a name still read as two,
// on the page's own provider panel and on a daemon that left its name out, instead of all being "Provider" (or the example config's placeholder).
export const defaultAdName = (claimPub) => `Provider ${String(claimPub).replace(/^0x/, '').slice(2, 8)}`;
export function makeAdPublisher({ board, handle, claimPriv, claimPub, keys, name = null, now = () => Math.floor(Date.now() / 1000), everySecs = 60, log = () => {} }) {
  let timer = null;
  const label = name || defaultAdName(claimPub);
  async function publish() {
    const r = await handle({ method: 'GET', path: '/info', body: null });
    if (r.status !== 200 || !r.body) return null;
    const i = r.body, t = now();
    // a provider that also sells the other way answers /reverse/info as well; one that does not (or does not answer) posts the ad it always did
    let ri = null;
    try {
      const rr = await handle({ method: 'GET', path: '/reverse/info', body: null });
      const b = rr && rr.status === 200 ? rr.body : null;
      if (b && b.direction === 'out' && strip(b.btcAsset) === strip(i.btcAsset) && strip(b.evmAsset) === strip(i.evmAsset)) ri = b;
    } catch { /* it posts the forward ad alone */ }
    const ad = signAd({
      claimPub, gateway: bytesToHex(keys.pub), btcAsset: strip(i.btcAsset), evmAsset: strip(i.evmAsset), minAmount: String(i.minAmount), maxAmount: String(i.maxAmount),
      available: i.available == null ? null : String(i.available), feeBps: i.feeBps, flatFee: String(i.flatFee), csvBlocks: i.csvBlocks, evmWindowSecs: i.evmWindowSecs,
      ...(i.anyTac === true ? { anyTac: true } : {}),
      ...(i.anyTac !== true && Number.isInteger(i.lineageBps) && i.lineageBps > 0 ? { lineageBps: i.lineageBps } : {}),
      ...(i.anyTac !== true && Number.isInteger(i.longHistoryBps) && i.longHistoryBps > 0 ? { longHistoryBps: i.longHistoryBps } : {}),
      ...(i.anyTac !== true && Number.isInteger(i.poolExitBps) && i.poolExitBps > 0 ? { poolExitBps: i.poolExitBps } : {}),
      ...(ri ? { reverse: { minAmount: String(ri.minAmount), maxAmount: String(ri.maxAmount), available: ri.available == null ? null : String(ri.available), feeBps: ri.feeBps, flatFee: String(ri.flatFee), csvBlocks: ri.csvBlocks, evmWindowSecs: ri.evmWindowSecs } } : {}),
      name: label, at: t, until: t + Math.min(600, Math.max(AD_SECS, 2 * everySecs + 60)),
    }, claimPriv);
    await board.putAd(ad);
    return ad;
  }
  return {
    publish,
    start() { if (!timer) { const go = () => publish().catch((e) => log({ level: 'warn', msg: 'the ad was not posted', error: String((e && e.message) || e).slice(0, 120) })); go(); timer = setInterval(go, everySecs * 1000); } },
    stop() { clearInterval(timer); timer = null; },
  };
}

// The whole of a provider: its service ticking, its mailbox answered and its ad kept current.
export function makeProvider({ service, board, claimPriv, claimPub, keys, name = null, now, tickSecs = 15, pollMs = 2000, adEverySecs = 60, log = () => {} }) {
  const priv = scalar32(claimPriv);
  const mail = makeMailboxServer({ board, keys, handle: service.handle, signReply: (d) => signSchnorr(d, priv), now, pollMs, log });
  const ads = makeAdPublisher({ board, handle: service.handle, claimPriv: priv, claimPub, keys, name, now, everySecs: adEverySecs, log });
  let ticker = null, busy = false;
  return {
    mail, ads,
    async start() {
      await service.start();
      mail.start(); ads.start();
      ticker = setInterval(async () => { if (busy) return; busy = true; try { await service.tick(); } finally { busy = false; } }, tickSecs * 1000);
    },
    stop() { mail.stop(); ads.stop(); clearInterval(ticker); ticker = null; },
  };
}
