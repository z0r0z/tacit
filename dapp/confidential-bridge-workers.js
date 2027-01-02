// Runs the bridge-mint walk's nullifier chunks (confidential-recovery.js walkBridgeMints) in a few workers (confidential-bridge-worker.js), so a
// first opening of a wallet on a device neither holds the page's thread nor takes one core's time over it.
//
//   const bridgeWorkers = makeBridgeWorkers();        // given to makeConfidentialRecovery({ bridgeWorkers })
//   await bridgeWorkers(job, chunks) → [{ found, tried } | null, …]    one entry per chunk, null where a worker did not answer it
//
// null (the whole answer): no Workers or none could be made; the page then searches every chunk itself, as it always did. A walk is many
// slices one after the other, so the workers are kept for `idleMs` after the last job rather than made again for each; they hold the key until then.
// The same job asked for twice at once (the front page and its swap card both open the balance) is run once.
// The chunks of every job wait in one line, and each worker has the next few with it before it is done with the one in hand: between two it waited for the page's own thread, which has other
// work while a wallet opens, and half of a first walk went to that.
import { workerCount } from './worker-count.js';
import { startWorker, askWorker } from './worker-start.js';

export const CHUNK_MS = 120e3;
export const IDLE_MS = 8e3;
export const WITH_IT = 6;

const running = new Map();

// A name for what is asked, for telling that two asks are the same and for the worker to keep its setup under: a hash of the text (nothing is kept of it).
async function digest(text) {
  try {
    const h = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('');
  } catch { return null; }
}
const hexOf = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

// what a worker is sent, with nothing in it a message cannot carry
function setupOf({ p, owners, values, roundValues, maxExp, most }) {
  return {
    p: Uint8Array.from(p), values: (values || []).map((v) => String(v)), roundValues: !!roundValues, maxExp: Number(maxExp), most: most == null ? null : String(most),
    owners: owners.map((o) => ({ asset: { assetId: o.asset.assetId }, idBytes: Uint8Array.from(o.idBytes), notes: o.notes.map((n) => ({ i: n.i, secret: n.secret, owner: n.owner, ownerBytes: Uint8Array.from(n.ownerBytes) })) })),
  };
}
const setupText = (s) => JSON.stringify([hexOf(s.p), s.values, s.roundValues, s.maxExp, s.most, s.owners.map((o) => [o.asset.assetId, hexOf(o.idBytes), o.notes.map((n) => [n.i, n.secret, n.owner])])]);

export function makeBridgeWorkers({
  url = new URL('./btc-pool/workers/scan-worker.js?cb=ae9a07ba', import.meta.url),   // confidential-bridge-worker.js among the other scanners, with all it imports (build/build.mjs)
  count = () => workerCount(4),
  make = (u) => startWorker(u, 'confidential-bridge'),
  available = () => typeof Worker === 'function',
  chunkMs = CHUNK_MS, idleMs = IDLE_MS, withIt = WITH_IT,
} = {}) {
  let pool = [], parked = null, seq = 0, failed = 0;
  const line = [];      // the chunks no worker has yet: { job, i }
  const endAll = () => { for (const w of pool) { try { w.terminate(); } catch { } } pool = []; };
  const park = () => { clearTimeout(parked); parked = setTimeout(endAll, idleMs); };
  const settle = (job, i, r) => { job.results[i] = r; if (!--job.left) job.done(job.results); };

  function give(w) {
    const { job, i } = line.shift(), { setup, setupKey, chunks } = job;
    w.has++;
    askWorker(w, { id: ++seq, setupKey, setup, nulls: chunks[i].map((x) => ({ n: x.n, want: [...x.want] })) }, chunkMs).then((r) => {
      w.has--;
      const ok = r && Array.isArray(r.found) && Number.isFinite(r.tried);
      if (!ok && !w.failed) { w.bad = w.failed = true; failed++; }
      settle(job, i, ok ? { found: r.found, tried: r.tried } : null);
      pump();
    });
  }
  // Hands out what waits. One that failed is given no more, is ended once it owes nothing, and is not replaced before the line is empty; with none left, what waits is the page's.
  function pump() {
    clearTimeout(parked);
    pool = pool.filter((w) => { if (!w.bad || w.has) return true; try { w.terminate(); } catch { } return false; });
    const most = Math.max(1, Number(count()) || 1) - failed;
    while (line.length > pool.length && pool.length < most) { try { const w = make(url); w.has = 0; pool.push(w); } catch { break; } }
    for (let has = 0; has < withIt; has++) for (const w of pool) if (line.length && !w.bad && w.has <= has) give(w);
    if (line.length && !pool.some((w) => !w.bad)) for (const { job, i } of line.splice(0)) settle(job, i, null);
    if (!line.length && !pool.some((w) => w.has)) { failed = 0; if (pool.length) park(); }
  }

  async function run(job, chunks) {
    const setup = setupOf(job), setupKey = (await digest(setupText(setup))) || String(++seq);
    return new Promise((done) => {
      const mine = { setup, setupKey, chunks, results: new Array(chunks.length).fill(null), left: chunks.length, done };
      chunks.forEach((_, i) => line.push({ job: mine, i }));
      pump();
    });
  }

  return async function bridgeWorkers(job, chunks) {
    if (!available() || !Array.isArray(chunks) || !chunks.length) return null;
    const id = await digest(setupText(setupOf(job)) + '\n' + JSON.stringify(chunks.map((c) => c.map((x) => [x.n, [...x.want]]))));
    const held = id && running.get(id);
    if (held) return held;
    const mine = run(job, chunks);
    if (id) { running.set(id, mine); mine.then(() => running.delete(id), () => running.delete(id)); }
    return mine;
  };
}
