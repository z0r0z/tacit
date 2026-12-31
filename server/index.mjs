// Entry point: the tacit worker on plain Node. Storage comes from
// DATABASE_URL (Postgres) when set, otherwise the in-memory driver — enough
// for local runs against live mempool.space without any local services.
//
//   node server/index.mjs
//
// Env knobs: PORT (default 8787), DATABASE_URL, TRUST_PROXY=1 (behind
// Render's proxy), PROXY_TRUST_KEY (workers.dev proxy handshake),
// CACHE_MAX_MB (defaults to 1/8 of the container memory limit, 16-256 MB),
// CRON_DISABLED=1, MEM_GUARD_DISABLED=1, MEM_SOFT_RATIO / MEM_HARD_RATIO /
// MEM_CHECK_MS (memory guard tuning), plus every var/secret the worker reads
// (wrangler.toml [vars] supply the defaults).

import fs from 'node:fs';
import os from 'node:os';
import { createMemDriver } from './driver-mem.mjs';
import { createCacheStorage } from './cache-mem.mjs';
import { buildEnv, createCtxFactory, createTacitServer, startCron } from './harness.mjs';
import { startMemoryGuard } from './memory-guard.mjs';

// Bytes the container is actually allowed, from the cgroup limit rather than
// os.totalmem() — inside a container the latter reports the host's RAM, which
// on a 512 MB instance overstates the budget by an order of magnitude. cgroup
// v2 writes "max" when unlimited; v1 uses a sentinel near 2^63.
function containerMemoryBytes() {
  for (const p of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const raw = fs.readFileSync(p, 'utf8').trim();
      if (raw === 'max') continue;
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0 && n < Number.MAX_SAFE_INTEGER) return n;
    } catch { /* not this cgroup version, or not containerized */ }
  }
  return os.totalmem();
}

// The cache holds response bodies as Buffers, which live outside the V8 heap:
// they count fully against the container's memory limit but barely register as
// heap pressure, so V8 will not collect its way out of an over-budget cache —
// the container is OOM-killed first. Hence a share of the real limit.
const CACHE_SHARE = 0.125;
const CACHE_FLOOR_MB = 16;
const CACHE_CEIL_MB = 256;

const rawDriver = process.env.DATABASE_URL
  ? await (await import('./driver-pg.mjs')).createPgDriver(process.env.DATABASE_URL, { maintain: true })
  : createMemDriver();
// KV_STATS=1: a temporary meter of reads and writes by what asked and the key's shape, logged each minute (server/kv-stats.mjs). Off by default: the driver is then the driver.
const kvStats = (await import('./kv-stats.mjs')).kvStatsFromEnv();
const driver = kvStats ? kvStats.wrap(rawDriver) : rawDriver;
kvStats?.start();
if (!process.env.DATABASE_URL && process.env.RENDER) {
  console.warn('[tacit-api] DATABASE_URL is unset on a Render instance — running on IN-MEMORY storage; all data is lost on restart');
}

// caches.default must exist before the worker module evaluates.
const cacheMaxMb = Number(process.env.CACHE_MAX_MB) > 0
  ? Number(process.env.CACHE_MAX_MB)
  : Math.min(CACHE_CEIL_MB, Math.max(CACHE_FLOOR_MB,
      Math.floor((containerMemoryBytes() * CACHE_SHARE) / (1024 * 1024))));
const cacheStorage = createCacheStorage({ maxBytes: cacheMaxMb * 1024 * 1024 });
globalThis.caches = cacheStorage;

const workerModule = (await import('../worker/src/index.js')).default;

const env = buildEnv(driver);
const ctxFactory = createCtxFactory();
// The team's private pidgin, from secret files on this service if they are there (never from this repository): server/netspek-host.mjs. env.netspek is null when they are not.
env.netspek = await (await import('./netspek-host.mjs')).loadNetspek(process.env.NETSPEK_DIR || '/etc/secrets');
// The private route for the relay's API (server/sealed-api.mjs), off until RELAY_API_GATEWAY_KEY is set; RELAY_API_FORWARDERS names the forwarders whose caller tokens it believes.
const sealed = process.env.RELAY_API_GATEWAY_KEY
  ? (await import('./sealed-api.mjs')).makeApiSealed({ env, secret: process.env.RELAY_API_GATEWAY_KEY, forwarders: String(process.env.RELAY_API_FORWARDERS || '').split(','), log: (m) => console.log(`[tacit-api] ${m}`) })
  : null;
if (sealed) console.log('[tacit-api] the private route for the relay API is on at POST /sealed');
// The v2 node behind this service (server/v2-node.mjs), off until V2_NODE_URL names it; the node reads the caller from TACIT_NODE_CLIENT_HEADER=x-tacit-v2-client.
// V2_PEER_NODES (optional, comma apart): other seat holders' nodes, each handed every spend the node accepts.
const v2 = (await import('./v2-node.mjs')).makeV2NodeProxy({ url: process.env.V2_NODE_URL, env });
if (v2) console.log('[tacit-api] the v2 node is served under /v2/');
// The Starfish beta's node, under /v2-beta/, off until V2_BETA_NODE_URL names it. It takes the same proxy secret and client header; peers are named by V2_BETA_PEER_NODES.
const v2Beta = (await import('./v2-node.mjs')).makeV2NodeProxy({ url: process.env.V2_BETA_NODE_URL, prefix: '/v2-beta', env: { ...env, V2_PEER_NODES: process.env.V2_BETA_PEER_NODES || '' } });
if (v2Beta) console.log('[tacit-api] the Starfish beta node is served under /v2-beta/');
// The relay that completes Starfish beta TAC deposit boxes, under /starfish-move/ (server/starfish-move.mjs), off until STARFISH_MOVE_RELAY_KEY is set.
// With it, the same account runs private swaps for their owner (server/starfish-swap.mjs), kept in the key-value store; STARFISH_MOVE_SWAPS=0 turns that off.
const swapDesk = await import('./starfish-swap.mjs');
const move = swapDesk.withStarfishSwaps((await import('./starfish-move.mjs')).makeStarfishMove({ env: process.env }), { env: process.env, store: swapDesk.kvSwapStore(driver) });
if (move) console.log(`[tacit-api] the Starfish move relay is served under /starfish-move/ from ${move.relay}${move.swaps ? ', running private swaps' : ''}`);
// The relay that completes Tide Pool deposit boxes (the SPX page's move), under /tide-move/ (server/tide-move.mjs), off until TIDE_MOVE_RELAY_KEY and TIDE_MOVE_BOXES are set.
const tide = (await import('./tide-move.mjs')).makeTideMove({ env: process.env, exitStore: (await import('./tide-exit.mjs')).kvExitStore(driver) });
if (tide) console.log(`[tacit-api] the Tide Pool move relay is served under /tide-move/ from ${tide.relay} for ${tide.boxes}${tide.sweep ? ', turning its tips into ETH' : ''}`);
// The Tide Pool's node, under /tide/, off until TIDE_NODE_URL names it (same proxy secret and client header; peers: TIDE_PEER_NODES).
const tideNode = (await import('./v2-node.mjs')).makeV2NodeProxy({ url: process.env.TIDE_NODE_URL, prefix: '/tide', env: { ...env, V2_PEER_NODES: process.env.TIDE_PEER_NODES || '' } });
if (tideNode) console.log('[tacit-api] the Tide Pool node is served under /tide/');
// The pool v2 swap provider (fastbridge-lp/v2), under /swap-lp/, off until SWAP_LP_URL names it. A page reaches it through the private route, so the provider sees this service. It takes the
// caller's address in x-tacit-v2-client (its config's `clientIp`), and SWAP_LP_PROXY_SECRET (its FB2_LP_PROXY_SECRET), never the v2 node's.
const swapLp = (await import('./v2-node.mjs')).makeV2NodeProxy({ url: process.env.SWAP_LP_URL, prefix: '/swap-lp', carried: (await import('./sealed-api.mjs')).SWAP_LP_CARRIED, what: 'the swap provider', peers: [], env: { ...env, TACIT_NODE_PROXY_SECRET: process.env.SWAP_LP_PROXY_SECRET || '' } });
if (swapLp) console.log('[tacit-api] the swap provider is served under /swap-lp/');
const server = createTacitServer({ workerModule, env, driver, ctxFactory, sealed, kvStats, v2, v2Beta, move, tide, tideNode, swapLp });
// The same gateway over public Nostr relays, for when no forwarder answers a page (docs/PRIVATE-ROUTE-NOSTR.md): off until RELAY_API_NOSTR_RELAYS names them (wss://…,wss://…).
if (sealed && process.env.RELAY_API_NOSTR_RELAYS) {
  const relays = process.env.RELAY_API_NOSTR_RELAYS.split(',').map((x) => x.trim()).filter((x) => /^wss:\/\//.test(x));
  try {
    if (typeof WebSocket !== 'function') throw new Error('this Node has no WebSocket');
    const { gatewayKeys } = await import('../dapp/sealed-request.js');
    const { bytesToHex } = await import('../dapp/vendor/tacit-deps.min.js');
    const { makeNostrRoad } = await import('../worker-relay/src/lib/evm-pool-keeper-nostr.js');
    makeNostrRoad({ take: (rq, rs) => sealed(rq, rs, server.handle), kidHex: bytesToHex(gatewayKeys(process.env.RELAY_API_GATEWAY_KEY).kid), relays, WS: WebSocket, minBits: Number(process.env.RELAY_API_NOSTR_BITS || 12), log: (m) => console.log(`[tacit-api] ${m}`) }).start();
    console.log(`[tacit-api] the private route for the relay API is on over Nostr: ${relays.length} relays`);
  } catch (e) { console.log(`[tacit-api] the Nostr road did not start: ${String(e?.message || e).slice(0, 120)}`); }
}
const cron = process.env.CRON_DISABLED === '1'
  ? null
  : startCron({ workerModule, env, driver, ctxFactory, kvStats });

// Reclaim the cache under pressure and recycle cleanly before the container
// limit is hit — the platform's alternative is SIGKILL mid-request.
const memGuard = process.env.MEM_GUARD_DISABLED === '1' ? null : startMemoryGuard({
  limitBytes: containerMemoryBytes(),
  cacheStorage,
  onShutdown: (reason) => shutdown(reason),
});
server.memGuard = memGuard;
// Late-wired for the same reason srv.memGuard is: worker/src/index.js only ever sees `env`, never `srv`,
// and a pre-request memory check (handleReflectionJob) needs it there.
env.memGuard = memGuard;
// Chain-TAC governance votes (worker/src/gov-chain.js) are Halo2 spend proofs: checked here against the chain's pinned spend key, in process through the
// same wasm the wallets prove with. Built on the first vote, so a service that never sees one never loads it.
let chainVerifier = null;
env.chainSpendVerify = async ({ proof, publics }) => {
  chainVerifier ||= (async () => {
    const { makeBtcPoolVerifier } = await import('../worker-relay/src/lib/btc-pool-verify.js');
    const v = makeBtcPoolVerifier({ network: 'mainnet', log: (m) => console.log(`[tacit-api] ${m}`) });
    if (!v.enabled) throw new Error(v.reason);
    await v.ready();
    return v;
  })();
  let v;
  try { v = await chainVerifier; } catch (e) { chainVerifier = null; throw e; }
  return v.verify({ proof, publics });
};
if (process.env.DATABASE_URL) {
  const { runReflectionJob } = await import('./reflection-job-thread.mjs');
  env.assembleReflectionJobOffThread = runReflectionJob;
  // The burn-deposit pre-flight check verifies a whole lineage in JavaScript; on this thread a deep one held every
  // request and the health check for over a minute (2026-10-16).
  const { runBurnDepositCheck } = await import('./burndep-check-thread.mjs');
  env.burnDepositCheckOffThread = runBurnDepositCheck;
}

const port = Number(process.env.PORT) || 8787;
server.listen(port, () => {
  // The heap ceiling is logged beside the container limit because it, not the
  // container, is usually what binds: V8 aborts the moment old-space is
  // exhausted, however much of the instance is still free.
  const heapMb = memGuard?.snapshot?.().heapLimitMb;
  console.log(`[tacit-api] listening on :${port} (storage: ${process.env.DATABASE_URL ? 'postgres' : 'memory'}, cron: ${cron ? 'on' : 'off'}, cache: ${cacheMaxMb}MB, heap: ${heapMb ?? '?'}MB of ${Math.floor(containerMemoryBytes() / (1024 * 1024))}MB)`);
});

// Render sends SIGTERM on deploy; finish in-flight responses and drain
// waitUntil work so background KV writes aren't cut mid-flight.
async function shutdown(signal) {
  console.log(`[tacit-api] ${signal}, shutting down`);
  cron?.stop();
  memGuard?.stop();
  // every held poll is answered (over a short spread), so its connection is idle by the time the idle ones are closed
  if (server.claimHold?.on) {
    server.claimHold.release();
    for (const end = Date.now() + server.claimHold.spreadMs + 1000; server.claimHold.state().open && Date.now() < end;) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 100));
  }
  server.closeIdleConnections?.();
  const closed = new Promise((resolve) => server.close(resolve));
  const left = await ctxFactory.drainAll(Number(process.env.SHUTDOWN_GRACE_MS) || 10_000);
  if (left > 0) console.warn(`[tacit-api] exiting with ${left} background tasks unsettled`);
  // Give in-flight responses a moment to finish, then cut any stragglers so
  // close() can't hold the process past the deploy window.
  await Promise.race([closed, new Promise((r) => setTimeout(r, 2_000))]);
  server.closeAllConnections?.();
  await driver.close();
  process.exit(0);
}
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

// Node ends the process on an unhandled rejection, and almost none of the
// background work here reaches it through waitUntil -- cron stages, scan
// retries, upstream timeouts -- so one stray rejection stops the service with
// no attribution beyond whatever the platform prints. Restarting is also the
// wrong trade for a rejection the request path has already recovered from.
// Log it and keep serving: an unexplained restart is worse than either.
process.on('unhandledRejection', (reason) => {
  console.error('[unhandled-rejection]', reason?.stack || reason);
});
// An uncaught exception is not the same bargain. The stack that threw is gone
// and anything it was midway through updating stays that way, so continuing
// would be guessing. Shut down the way a deploy does -- finish in-flight
// responses, drain background writes -- and exit non-zero so the restart reads
// as a fault rather than a recycle.
process.on('uncaughtException', (err) => {
  console.error('[uncaught-exception]', err?.stack || err);
  Promise.resolve(shutdown('uncaughtException')).finally(() => process.exit(1));
});
