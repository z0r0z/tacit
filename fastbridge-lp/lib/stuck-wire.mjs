// Wiring the stuck-TAC screen into the fast-bridge daemon (fastbridge-lp/server.mjs). Keeps the server thin: it builds the
// policy.screen and the anyTac flag from the config, and the real burndep-trace client. Pure logic lives in ./stuck.mjs.
//
//   buildStuckScreen({ C, env, trace, track, alert }) -> { screen | null, anyTac }
//     `trace(input) -> verdict` and `track(notes) -> Map<noteId, 'tracked'|'bound'|'untracked'|'new'>` are injected so this
//     is testable with stubs. A note the reflection already tracks bridges home in one transaction, so it is accepted with no
//     trace (mirrors dapp/burndep-ux.js `lineage()`, which checks the live set first). Settled verdicts are cached per
//     outpoint so a re-screened lock does not re-POST the rate-limited trace. When stuck is off: { screen:null, anyTac:true }
//     (unchanged). When on: a policy.screen and anyTac:false, so the page stops routing notes the proof cannot follow here.
//   makeBurndepTrace({ base, assetId }) -> async (input) => verdict     the real trace for server.mjs (not used by tests)

import { stuckConfig, makeStuckScreen, verdictFromTrace } from './stuck.mjs';

export function buildStuckScreen({ C, env = process.env, trace, track = null, alert = () => {} }) {
  const cfg = stuckConfig(C, env);
  if (!cfg.enabled) return { screen: null, anyTac: true, cfg };
  const cache = new Map();                         // outpoint -> settled verdict (never caches 'unread')
  const vet = async (inputs) => {
    const ns = inputs || [];
    let tracking = new Map();
    try { if (track) tracking = await track(ns); } catch { /* reflection unreadable: fall to the trace, which fails closed */ }
    const out = new Map();
    await Promise.all(ns.map(async (n) => {
      const id = `${n.txid}:${n.vout}`;
      if (cache.has(id)) { out.set(id, cache.get(id)); return; }
      const t = tracking.get(id);
      let v;
      if (t === 'tracked' || t === 'bound') v = { state: 'tracked' };   // in the live set: one-transaction bridge home, no trace
      else v = await trace(n);
      if (v.state !== 'unread') cache.set(id, v);                       // an unreadable trace is retried next tick, not cached
      out.set(id, v);
    }));
    return out;
  };
  return { screen: makeStuckScreen({ vet, cfg, alert }), anyTac: false, cfg };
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
