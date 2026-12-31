// A pool v2 spend goes to a relayer, which sends it and pays the gas for the fee the proof binds (its address is in extHash, so a copier
// who lands the transaction itself still pays this relayer). What the page asks the relayer goes through the private route only: the
// relay API's sealed fetch (`globalThis.__tacitRelayFetch`, dapp/private-route.js apiFetch, whose carried paths include /pool-v2/relay/*),
// so the relayer sees a forwarder, not the person. With no route loaded nothing is sent, and a relay the route does not carry (an API on
// another host, which that fetch would ask in the open) is asked nothing either, unless it runs on this machine (a local test stack). A
// caller that passes its own `fetchImpl` answers for its route itself.
//
//   GET  /pool-v2/relay/info?chain=<id>                 -> { relayer, pools: [...] }
//   POST /pool-v2/relay/quote  { chainId, to, asset, mode?, exitBytes? } -> { relayer, fee, fees, until }  fee in the asset's units; fees by
//                                                       notes out (0, 1, 2); mode 'fast' / 'alone' / 'slow' for a DualMode pool (none: the bare
//                                                       BLS proof). 'alone' is the garnish packet by itself, the form every spend takes once
//                                                       DualMode's fastOff switch is thrown. A quote binds nothing: the relayer prices a
//                                                       submission by its own proof bytes, so a fee quoted for another mode must still cover it.
//                                                       A relayer that has no such mode answers 400 "mode is ..." (wallet.js then says to send
//                                                       from the person's own account)
//   POST /pool-v2/relay/submit { chainId, to, data }    -> { id, state }                  data: the call (transact / run / lock / redeem)
//   GET  /pool-v2/relay/status?chain=<id>&id=<id>       -> { id, state, txHash?, error? }   state: queued, signed, sent, landed, failed, refused
// The server side: worker/src/pool-v2-relay.js (checks, shared), worker/src/index.js (takes spends), fulfiller/pool-v2-relay.mjs (sends).
const onThisMachine = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(String(url));
const routeFetch = (fetchImpl) => {
  if (fetchImpl) return fetchImpl;
  const f = globalThis.__tacitRelayFetch;
  if (typeof f !== 'function') throw Object.assign(new Error('The private route is not loaded, so nothing was sent.'), { unsent: true });
  return async (url, init) => {
    if (typeof f.carries === 'function' && !f.carries(url, init) && !onThisMachine(url)) {
      throw Object.assign(new Error('This relay is not reached through the private route, so nothing was sent.'), { rejected: true, offRoute: true });
    }
    return f(url, init);
  };
};
// A 4xx answer means the relayer surely did not keep the spend (`rejected`: the wallet frees its notes); a 402 carries the fee it needs now.
const asJson = async (r) => {
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { // a 200 may carry `error`: a job's status says why it failed or was refused
    throw Object.assign(new Error(j?.error || `The relayer answered ${r.status}`), { status: r.status, rejected: r.status >= 400 && r.status < 500 && r.status !== 429, ...(j?.needFee ? { needFee: j.needFee } : {}) });
  }
  return j;
};
const post = (fetchImpl, url, body) => routeFetch(fetchImpl)(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(asJson);
const get = (fetchImpl, url) => routeFetch(fetchImpl)(url, { cache: 'no-store' }).then(asJson);

const DONE = new Set(['landed', 'failed', 'refused']);
export function makeRelay({ api, chainId, fetchImpl = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const base = `${String(api).replace(/\/+$/, '')}/pool-v2/relay`;
  const status = (id) => get(fetchImpl, `${base}/status?chain=${chainId}&id=${encodeURIComponent(id)}`);
  return {
    info: () => get(fetchImpl, `${base}/info?chain=${chainId}`),
    quote: ({ to, asset, mode, exitBytes }) => post(fetchImpl, `${base}/quote`, {
      chainId: String(chainId), to, asset: String(asset), ...(mode ? { mode } : {}), ...(exitBytes != null ? { exitBytes: String(exitBytes) } : {}),
    }),
    submit: ({ to, data }) => post(fetchImpl, `${base}/submit`, { chainId: String(chainId), to, data }),
    status,
    /**
     * Polls a job until it is mined, failed or refused, or `timeoutMs` passes (then its last state, which may still be `queued` or `sent`,
     * or `unknown` when no read got through). A read that fails (the route is down and the person did not agree to ask the relay directly)
     * is tried again at twice the wait, up to `maxEveryMs`; the relay's own refusal (a 4xx) ends it.
     */
    async wait(id, { timeoutMs = 180_000, everyMs = 2_000, maxEveryMs = 30_000 } = {}) {
      const until = Date.now() + timeoutMs;
      let st = null, gap = everyMs, err = null;
      for (;;) {
        try { st = await status(id); gap = everyMs; err = null; } catch (e) {
          if (e?.rejected) throw e;
          err = e; gap = Math.min(gap * 2, maxEveryMs);
        }
        if (st && DONE.has(st.state)) return st;
        if (Date.now() >= until) return st ?? { id, state: 'unknown', error: String(err?.message || err) };
        await sleep(gap);
      }
    },
  };
}
