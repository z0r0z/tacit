// Wiring the stuck-TAC screen into the fast-bridge daemon (fastbridge-lp/server.mjs). Keeps the server thin: it builds the
// policy.screen and the anyTac flag from the config, and the real burndep-trace client. Pure logic lives in ./stuck.mjs.
//
//   buildStuckScreen({ C, env, trace }) -> { screen | null, anyTac }
//     `trace(input) -> verdict` is injected so this is testable with a stub. When stuck is off: { screen:null, anyTac:true }
//     (the daemon is unchanged — it keeps advertising anyTac). When on: a policy.screen and anyTac:false, so the page stops
//     routing notes the proof cannot follow to this provider (dapp/fast/wire.js `begin`).
//   makeBurndepTrace({ base, assetId }) -> async (input) => verdict     the real trace for server.mjs (not used by tests)

import { stuckConfig, makeStuckScreen, verdictFromTrace } from './stuck.mjs';

export function buildStuckScreen({ C, env = process.env, trace }) {
  const cfg = stuckConfig(C, env);
  if (!cfg.enabled) return { screen: null, anyTac: true, cfg };
  const vet = async (inputs) => new Map(await Promise.all((inputs || []).map(async (n) => [`${n.txid}:${n.vout}`, await trace(n)])));
  return { screen: makeStuckScreen({ vet, cfg }), anyTac: false, cfg };
}

export function makeBurndepTrace({ base, assetId, fetchImpl = (...a) => fetch(...a), maxDepth = 256, timeoutMs = 120000 }) {
  const url = `${String(base).replace(/\/$/, '')}/reflection/burndep/trace`;
  return async (input) => {
    try {
      const r = await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ note: { txid: String(input.txid).replace(/^0x/, ''), vout: input.vout }, assetId, maxDepth }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const j = await r.json().catch(() => ({}));
      if (j && j.pending) return { state: 'unread' };   // still reading the history: fail closed, the locker screens again later
      return verdictFromTrace({ ok: !!j.ok, hops: j.hops, error: j.error || (r.ok ? '' : `status ${r.status}`), status: r.status });
    } catch { return { state: 'unread' }; }
  };
}
