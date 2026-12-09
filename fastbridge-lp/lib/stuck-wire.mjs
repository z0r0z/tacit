// How the daemon starts the stuck TAC loop (lib/stuck-loop.mjs): which asset it recovers, which adapters it gets, and who schedules it.
// The loop recovers TAC, so it is bound to an explicit TAC asset. A standard TAC provider's is its `btcAsset`. A pair provider's `btcAsset` is the sats asset
// (lib/pair.mjs replaces it), so a pair provider must name its TAC in `stuckLoop.tacAsset`; the sats asset is never accepted in its place.
import { resolve } from 'node:path';
import { SATS_ASSET } from '../../dapp/fastbridge-pair.js';
import { makeFileStore } from './store.mjs';
import { busyOutpoints } from './recycle.mjs';
import { stuckLoopConfig, makeStuckLoop } from './stuck-loop.mjs';
import { makeReverseInventory } from './reverse.mjs';

const assetHex = (h) => String(h || '').trim().replace(/^0x/i, '').toLowerCase();

export function stuckTacAsset(C, { pair = false } = {}) {
  const named = assetHex(C?.stuckLoop?.tacAsset), own = assetHex(C?.btcAsset);
  const tac = named || (pair ? '' : own);
  if (!/^[0-9a-f]{64}$/.test(tac)) throw new Error(pair ? 'stuckLoop.tacAsset (the 64 hex characters of the TAC asset) is required for a pair provider: its own asset is sats' : 'the stuck loop needs the TAC asset: set btcAsset (or stuckLoop.tacAsset)');
  if (tac === assetHex(SATS_ASSET)) throw new Error('the stuck loop recovers TAC: the sats asset cannot be its asset');
  if (!pair && named && named !== own) throw new Error('stuckLoop.tacAsset must be this provider\'s btcAsset');
  return tac;
}

// A call that never answers must not hold the loop's look forever. A read that times out fails the look (it is made again next time); a send that times out is
// an uncertain send, which the loop already halts on, with its record kept. The call itself is not cancelled (the wallet and chain calls take no signal).
const READS = new Set(['notes', 'verdicts', 'book', 'reconcile', 'reconcileOpen']);
export function withDeadlines(deps, { readMs = 5 * 60_000, sendMs = 30 * 60_000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const out = {};
  for (const [name, fn] of Object.entries(deps)) {
    if (typeof fn !== 'function') { out[name] = fn; continue; }
    const ms = READS.has(name) ? readMs : sendMs;
    out[name] = (...a) => new Promise((resolve, reject) => {
      const t = setTimer(() => reject(new Error(`${name} did not answer within ${Math.round(ms / 1000)} s`)), ms);
      Promise.resolve().then(() => fn(...a)).then(resolve, reject).finally(() => clearTimer(t));
    });
  }
  return out;
}

// The adapters for the loop, or null when it is off, or in a dry run of the daemon (which sends nothing).
// A standard provider's reverse side holds the process's wallet for its own key, which the loop's signing would take over: the two are not run together.
// The live adapters (lib/stuck-live.mjs, which pull in the dapp's bridge and order-book code) are loaded only when the loop is on: a daemon with it off never imports them.
const loadStuckLive = async () => (await import('./stuck-live.mjs')).makeStuckLive;
export async function stuckDepsFor({ C, pair = false, dry = false, env = process.env, tacit, key, prims, btc, network, storage, log = () => {}, reverseOn = false, makeLive = null, loadLive = loadStuckLive }) {
  const cfg = stuckLoopConfig(C, env);
  if (cfg.mode === 'off' || dry) return null;
  const tac = stuckTacAsset(C, { pair });
  if (!pair && reverseOn) throw new Error('the stuck loop and the reverse side both use the process wallet: turn one of them off');
  tacit.wallet.priv = key; tacit.wallet.pub = prims.wallet.pub;
  const live = (makeLive || await loadLive())({ cfg, C: { ...C, btcAsset: tac }, tacit, key, prims, btc, inventory: makeReverseInventory({ tacit, asset: tac, log }), network, storage });
  log({ level: 'info', msg: 'the stuck loop is bound to the TAC asset', mode: cfg.mode, asset: tac });
  return withDeadlines({ notes: live.notes, verdicts: live.verdicts, book: live.book, sell: live.sell, list: live.list, cancel: live.cancel, buy: live.buy, bridgeHome: live.bridgeHome, reconcile: live.reconcile, reconcileOpen: live.reconcileOpen });
}

// Builds the loop over a durable store and schedules it (first look after 25 s, then every `everySecs`, one look at a time).
export function startStuckLoop({ cfg, stuckDeps, kv, swapStore, rside = null, log, alert, setTimer = setTimeout, setEvery = setInterval }) {
  if (!stuckDeps) throw new Error('stuck loop is enabled but its book, inventory, signing and bridge-home adapters are not wired');
  const loop = makeStuckLoop({
    cfg, load: () => kv.get('stuck-loop'), save: (r) => kv.put({ ...r, id: 'stuck-loop' }),
    swaps: () => swapStore.list(), reverseSwaps: () => (rside ? rside.swaps.list() : []), busyOutpoints,
    log, alert, ...stuckDeps,
  });
  let busy = false;
  const go = () => { if (busy) return Promise.resolve(); busy = true; return loop.step().catch((e) => alert({ level: 'alert', msg: 'stuck loop: a look failed', error: String(e.message || e).slice(0, 180) })).finally(() => { busy = false; }); };
  setTimer(go, 25000)?.unref?.();
  setEvery(go, cfg.everySecs * 1000)?.unref?.();
  return { loop, go };
}

// The standard (TAC) provider's own start: the pair provider's goes through lib/automation-wire.mjs.
export async function startStandardStuckLoop({ C, env = process.env, data, swapStore, log, alert, ...deps }) {
  const stuckDeps = await stuckDepsFor({ C, pair: false, env, log, ...deps });
  if (!stuckDeps) return null;
  return startStuckLoop({ cfg: stuckLoopConfig(C, env), stuckDeps, kv: makeFileStore(resolve(data, 'upkeep')), swapStore, rside: null, log, alert, setTimer: deps.setTimer, setEvery: deps.setEvery });
}
