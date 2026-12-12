// A pool v2 spend goes to a relayer, which sends it and pays the gas for the fee the proof binds (its address is in extHash, so a copier
// who lands the transaction itself still pays this relayer). What the page asks the relayer goes through the private route only: the
// relay API's sealed fetch (`globalThis.__tacitRelayFetch`, dapp/private-route.js apiFetch, whose carried paths include /pool-v2/relay/*),
// so the relayer sees a forwarder, not the person. With no route loaded nothing is sent.
//
//   GET  /pool-v2/relay/info?chain=<id>                 -> { relayer, pools: [...] }
//   POST /pool-v2/relay/quote  { chainId, to, asset }   -> { relayer, fee, until }        fee in the asset's units
//   POST /pool-v2/relay/submit { chainId, to, data }    -> { id, state }                  data: the call (transact / run / lock / redeem)
//   GET  /pool-v2/relay/status?chain=<id>&id=<id>       -> { id, state, txHash?, error? }   state: queued, signed, sent, landed, failed, refused
// The server side: worker/src/pool-v2-relay.js (checks, shared), worker/src/index.js (takes spends), fulfiller/pool-v2-relay.mjs (sends).
const routeFetch = (fetchImpl) => {
  const f = fetchImpl ?? globalThis.__tacitRelayFetch;
  if (typeof f !== 'function') throw new Error('The private route is not loaded, so nothing was sent.');
  return f;
};
// A 4xx answer means the relayer surely did not keep the spend (`rejected`: the wallet frees its notes); a 402 carries the fee it needs now.
const asJson = async (r, jobStatus = false) => {
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { // a 200 may carry `error`: a job's status says why it failed or was refused
    if (jobStatus && r.status === 404 && j?.error === 'no such job') {
      throw Object.assign(new Error(j.error), { status: 404, missingJob: true });
    }
    throw Object.assign(new Error(j?.error || `The relayer answered ${r.status}`), { status: r.status, rejected: r.status >= 400 && r.status < 500 && r.status !== 429, ...(j?.needFee ? { needFee: j.needFee } : {}) });
  }
  return j;
};
const post = (fetchImpl, url, body) => routeFetch(fetchImpl)(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(asJson);
const get = (fetchImpl, url, jobStatus = false) => routeFetch(fetchImpl)(url, { cache: 'no-store' }).then(r => asJson(r, jobStatus));

const DONE = new Set(['landed', 'failed', 'refused']);
export function makeRelay({ api, chainId, fetchImpl = null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const base = `${String(api).replace(/\/+$/, '')}/pool-v2/relay`;
  const status = (id) => get(fetchImpl, `${base}/status?chain=${chainId}&id=${encodeURIComponent(id)}`, true);
  return {
    info: () => get(fetchImpl, `${base}/info?chain=${chainId}`),
    quote: ({ to, asset }) => post(fetchImpl, `${base}/quote`, { chainId: String(chainId), to, asset: String(asset) }),
    submit: ({ to, data }) => post(fetchImpl, `${base}/submit`, { chainId: String(chainId), to, data }),
    status,
    /** Polls a job until it is mined, failed or refused, or `timeoutMs` passes (then its last state, which may still be `queued` or `sent`). */
    async wait(id, { timeoutMs = 180_000, everyMs = 2_000 } = {}) {
      const until = Date.now() + timeoutMs;
      let st = await status(id);
      while (!DONE.has(st.state) && Date.now() < until) { await sleep(everyMs); st = await status(id); }
      return st;
    },
  };
}
