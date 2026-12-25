// A poll that has nothing for its asker is kept open, and the worker is asked again on the asker's behalf, so the asker does not come back for every ask.
//
// The prover fleet asks POST /prover/community/claim from each machine every few seconds, and nearly every answer is `{}`: nothing to prove. That is most of the
// requests this service answers, each one a trip through the platform's edge. Held, a machine's request stays open for up to CLAIM_HOLD_MS and the harness puts
// the same request to the worker every CLAIM_HOLD_ASK_MS (the fleet's own pace). The worker sees the asks it saw before: the same headers, body and client
// address, through the same limits, so what the board keeps of a machine (when it was seen, whose turn it is, the draw) does not change. The first answer that is
// not `{}` (a job, a refusal, an error) goes back at once; at the deadline the last `{}` goes back and the machine asks again after its own pause.
//
// What ends a hold early, each with the answer the machine would have had anyway:
//   - the client goes away: nothing more is asked for it;
//   - the service shuts down (`release`);
//   - another process of this service has started (`mark`): the board's lock is this process's own, so only the newest process holds. A process writes its name
//     to storage when it starts and holds nothing until CLAIM_HOLD_WARM_MS after it has read that name back; every process reads the name every two seconds,
//     and one that reads a name that is not its own stops holding for good, one that cannot read it for ten seconds stops until it can.
//   - too many holds are open (CLAIM_HOLD_MAX): the request is answered as it comes.
// CLAIM_HOLD_MS=0, the default, turns all of it off. Only a request that came to the server's own socket is held, never one carried by the private route.
import { randomBytes } from 'node:crypto';

const HELD_PATH = '/prover/community/claim';
const pathOf = (url) => { const i = String(url).indexOf('?'); return i < 0 ? String(url) : String(url).slice(0, i); };
// the answer that says "nothing for you": 200 and an empty object (worker/src/index.js, the board's claim route)
export const isIdle = (a) => !!a && a.status === 200 && a.body.byteLength === 2 && a.body[0] === 0x7b && a.body[1] === 0x7d;

// `mark`: { read(): the name in storage or null, write(name) } (the harness gives the database's; a test its own, or none). `timers`: a test's clock.
export function makeClaimHold({ env = {}, mark = null, now = () => Date.now(), timers = { set: setTimeout, clear: clearTimeout }, log = () => {} } = {}) {
  const num = (k, d) => { const v = Number(env[k]); return env[k] != null && env[k] !== '' && Number.isFinite(v) && v >= 0 ? v : d; };
  // 45 s is the most a hold may be: the fleet's client gives a request 60 s.
  const holdMs = Math.min(num('CLAIM_HOLD_MS', 0), 45_000);
  const askMs = Math.max(250, num('CLAIM_HOLD_ASK_MS', 4000)), maxOpen = num('CLAIM_HOLD_MAX', 4000), warmMs = num('CLAIM_HOLD_WARM_MS', 15_000);
  const watchMs = num('CLAIM_HOLD_WATCH_MS', 2000), staleMs = 5 * watchMs;
  const on = holdMs > 0;
  const name = randomBytes(8).toString('hex');
  const open = new Set();
  // held: holds begun; served: ended by an answer that was not `{}`; idle: ran to the deadline (or were let go); gone: the client left; lost: an answer that was not `{}`
  // came for a client that had left (the board gives a job back to the machine that asks again); full: not held for want of room; asks, skipped: the asks made, and not made
  const stats = { held: 0, served: 0, idle: 0, gone: 0, lost: 0, full: 0, asks: 0, skipped: 0 };
  // mineSince: when this process first read its own name back; seenAt: the last time it did
  let closing = false, down = null, wrote = false, mineSince = mark ? null : now(), seenAt = mark ? 0 : Infinity, watch = null, looking = null;

  function letGo(why) { for (const h of [...open]) h.wake(why); }
  function standDown(why) { if (down) return; down = why; log(`holds stopped: ${why}`); letGo(why); if (watch) clearInterval(watch); }
  function look() {
    return (looking ||= (async () => {
      try {
        if (!wrote) { await mark.write(name); wrote = true; }
        const v = await mark.read();
        if (v === name) { seenAt = now(); if (mineSince == null) mineSince = seenAt; }
        else if (v) standDown('a newer process holds');
        else wrote = false;                              // the name is gone from storage: written again at the next look
      } catch { /* storage did not answer: the last sight of the name ages */ }
      if (!down && now() - seenAt >= staleMs) letGo('storage not read');
    })().finally(() => { looking = null; }));
  }
  const ready = on && mark ? look() : Promise.resolve();
  if (on && mark) { watch = setInterval(() => { if (!down && !closing) look(); }, watchMs); watch.unref?.(); }

  const mayHold = () => on && !closing && !down && mineSince != null && now() - mineSince >= warmMs && now() - seenAt < staleMs;
  const takes = (method, url) => on && method === 'POST' && pathOf(url) === HELD_PATH;

  // `first`: the worker's answer to the request itself ({ status, headers, body: Uint8Array }, server/guard.mjs's snapshot). `ask()`: the same request put to the
  // worker again, as a snapshot, or null when the turn was not taken (the service is behind). → the answer to send, or null when the client has gone.
  async function hold(nodeRes, first, ask) {
    if (!isIdle(first) || !mayHold()) return first;
    if (open.size >= maxOpen) { stats.full++; return first; }
    const until = now() + holdMs;
    let last = first, gone = false, wake = null;
    const left = () => gone || nodeRes.destroyed;
    const h = { wake() { if (wake) wake(); } };
    const onClose = () => { gone = true; h.wake(); };
    nodeRes.once('close', onClose);
    open.add(h); stats.held++;
    try {
      for (;;) {
        const ms = until - now();
        if (ms <= 0 || left() || !mayHold()) break;
        let woken = false;
        await new Promise((r) => {
          const t = timers.set(() => { wake = null; r(); }, Math.min(askMs, ms));
          wake = () => { woken = true; timers.clear(t); wake = null; r(); };
        });
        if (woken || left() || !mayHold()) break;        // let go: the client left, the service is closing, or this process no longer holds
        const a = await ask();
        if (!a) { stats.skipped++; continue; }
        stats.asks++;
        if (!isIdle(a)) { if (left()) { stats.lost++; return null; } stats.served++; return a; }
        last = a;
      }
    } finally { open.delete(h); nodeRes.off('close', onClose); }
    if (left()) { stats.gone++; return null; }
    stats.idle++;
    return last;
  }

  return {
    on, name, takes, hold, ready,
    // every open hold answers now, and nothing more is held (shutdown)
    release() { closing = true; letGo('closing'); if (watch) clearInterval(watch); },
    state: () => ({ on, holdMs, askMs, open: open.size, holding: mayHold(), ...(down ? { stopped: down } : {}), ...stats }),
  };
}

// The name's place in storage, through the database driver itself (the KV shim keeps what it has read; this must be read fresh).
export const markIn = (driver, ns = 'REGISTRY_KV', key = '__claim_hold__') => ({
  async read() { const row = await driver.get(ns, key); return row && row.value != null ? Buffer.from(row.value).toString('utf8') : null; },
  async write(v) { await driver.put(ns, key, Buffer.from(String(v), 'utf8')); },
});
