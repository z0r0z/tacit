// A poll that has nothing for its asker is kept open, and the worker is asked again on the asker's behalf, so the asker does not come back for every ask.
//
// The prover fleet asks POST /prover/community/claim from each machine every few seconds, and nearly every answer is `{}`: nothing to prove. That is most of the
// requests this service answers, each one a trip through the platform's edge. Held, a machine's request stays open for up to CLAIM_HOLD_MS and the harness puts
// the same request to the worker every CLAIM_HOLD_ASK_MS (the fleet's own pace): the same headers, body and client address, so what the board keeps of a
// machine (when it was seen, whose turn it is, the draw) does not change. One thing differs: the route's per-address limiter is charged for the machine's own
// request and not for the asks made again (HELD_AGAIN marks those), which are this service's doing: charged, they used up a machine's allowance until it was
// refused. The first answer that is not `{}` (a job, a refusal, an error) goes back at once; after the last ask of a hold its `{}` goes back and the machine
// asks again after its own pause.
//
// A client is held only when it is one known to wait (CLAIM_HOLD_AGENTS, the start of its user agent): some give a request five seconds. A hold is a whole
// number of asks; how many, and the pace, vary by a random part, so machines that were once answered together drift apart again.
//
// What ends a hold early, each with the answer the machine would have had anyway:
//   - the client goes away: nothing more is asked for it;
//   - the service shuts down (`release`): the held polls are answered over a short spread, not in one instant, so the fleet does not come back in one;
//   - another process of this service has started (`mark`): the board's lock is this process's own, so only the newest process holds. A process writes its name
//     to storage when it starts and holds nothing until CLAIM_HOLD_WARM_MS after it has read that name back; every process reads the name every two seconds,
//     and one that reads a name that is not its own stops holding for good, one that cannot read it for ten seconds stops until it can. Each held poll
//     learns of it at its next turn to ask.
//   - too many holds are open (CLAIM_HOLD_MAX): the request is answered as it comes.
// CLAIM_HOLD_MS=0, the default, turns all of it off. Only a request that came to the server's own socket is held, never one carried by the private route.
import { randomBytes } from 'node:crypto';

const HELD_PATH = '/prover/community/claim';
// Set on the request of an ask made again for a held poll, and read by the claim route (worker/src/index.js). A property of the object, not a header:
// nothing a client sends can set it.
export const HELD_AGAIN = Symbol.for('tacit.claim-held-again');
const pathOf = (url) => { const i = String(url).indexOf('?'); return i < 0 ? String(url) : String(url).slice(0, i); };
// the answer that says "nothing for you": 200 and an empty object (worker/src/index.js, the board's claim route)
export const isIdle = (a) => !!a && a.status === 200 && a.body.byteLength === 2 && a.body[0] === 0x7b && a.body[1] === 0x7d;

// `mark`: { read(): the name in storage or null, write(name) } (the harness gives the database's; a test its own, or none). `timers`: a test's clock.
export function makeClaimHold({ env = {}, mark = null, now = () => Date.now(), timers = { set: setTimeout, clear: clearTimeout }, log = () => {}, random = Math.random } = {}) {
  const num = (k, d) => { const v = Number(env[k]); return env[k] != null && env[k] !== '' && Number.isFinite(v) && v >= 0 ? v : d; };
  // 30 s is the most a hold may be: the longest any client of the fleet waits is 60 s, and an ask can itself wait some seconds for the board.
  const holdMs = Math.min(num('CLAIM_HOLD_MS', 0), 30_000);
  const askMs = Math.max(250, num('CLAIM_HOLD_ASK_MS', 4000)), maxOpen = num('CLAIM_HOLD_MAX', 4000), warmMs = num('CLAIM_HOLD_WARM_MS', 15_000);
  const watchMs = num('CLAIM_HOLD_WATCH_MS', 2000) || 2000, staleMs = 5 * watchMs;
  const spreadMs = num('CLAIM_HOLD_SPREAD_MS', 5000);   // over how long a shutdown answers the held polls
  const agents = String(env.CLAIM_HOLD_AGENTS ?? 'tacit-fleet/,ureq/').split(',').map((s) => s.trim()).filter(Boolean);
  const on = holdMs > 0;
  const name = randomBytes(8).toString('hex');
  const open = new Set();
  // held: holds begun; served: ended by an answer that was not `{}`; idle: ran to the deadline (or were let go); gone: the client left; lost: an answer that was not `{}`
  // came for a client that had left (the board offers that machine a Bitcoin turn or a drawn block again, not a raced job: others race that); full: not held for want
  // of room; asks, skipped: the asks made, and not made
  const stats = { held: 0, served: 0, idle: 0, gone: 0, lost: 0, full: 0, asks: 0, skipped: 0 };
  // mineSince: when this process first read its own name back; seenAt: the last time it did
  let closing = false, down = null, wrote = false, mineSince = mark ? null : now(), seenAt = mark ? 0 : Infinity, watch = null, looking = null;

  function standDown(why) { if (down) return; down = why; log(`holds stopped: ${why}`); if (watch) clearInterval(watch); }
  function look() {
    return (looking ||= (async () => {
      try {
        if (!wrote) { await mark.write(name); wrote = true; }
        const v = await mark.read();
        if (v === name) { seenAt = now(); if (mineSince == null) mineSince = seenAt; }
        else if (v) standDown('a newer process holds');
        else wrote = false;                              // the name is gone from storage: written again at the next look
      } catch { /* storage did not answer: the last sight of the name ages */ }
    })().finally(() => { looking = null; }));
  }
  const ready = on && mark ? look() : Promise.resolve();
  if (on && mark) { watch = setInterval(() => { if (!down && !closing) look(); }, watchMs); watch.unref?.(); }

  const mayHold = () => on && !closing && !down && mineSince != null && now() - mineSince >= warmMs && now() - seenAt < staleMs;
  const takes = (method, url, agent = '') => on && method === 'POST' && pathOf(url) === HELD_PATH && agents.some((p) => String(agent).startsWith(p));

  // `first`: the worker's answer to the request itself ({ status, headers, body: Uint8Array }, server/guard.mjs's snapshot). `ask()`: the same request put to the
  // worker again, as a snapshot, or null when the turn was not taken (the service is behind). → the answer to send, or null when the client has gone.
  async function hold(nodeRes, first, ask) {
    if (!isIdle(first) || !mayHold()) return first;
    if (open.size >= maxOpen) { stats.full++; return first; }
    const pace = askMs * (1 + 0.1 * random());   // this hold's wait between asks: never under askMs
    let turns = Math.max(1, Math.floor(holdMs * (1 - 0.25 * random()) / pace));
    let last = first, gone = false, wake = null;
    const left = () => gone || nodeRes.destroyed;
    const h = { wake(after = 0) { if (wake) wake(after); } };
    const onClose = () => { gone = true; h.wake(); };
    nodeRes.once('close', onClose);
    open.add(h); stats.held++;
    try {
      while (turns-- > 0) {
        if (left() || !mayHold()) break;
        let woken = false;
        await new Promise((r) => {
          let t = timers.set(() => { wake = null; r(); }, pace);
          wake = (after) => { woken = true; timers.clear(t); wake = null; if (after > 0) t = timers.set(r, after); else r(); };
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
    // nothing more is held, and every open hold answers within CLAIM_HOLD_SPREAD_MS, each at its own moment (shutdown)
    release() { closing = true; for (const h of [...open]) h.wake(spreadMs * random()); if (watch) clearInterval(watch); },
    spreadMs,
    state: () => ({ on, holdMs, askMs, open: open.size, holding: mayHold(), ...(down ? { stopped: down } : {}), ...stats }),
  };
}

// The name's place in storage, through the database driver itself (the KV shim keeps what it has read; this must be read fresh).
export const markIn = (driver, ns = 'REGISTRY_KV', key = '__claim_hold__') => ({
  async read() { const row = await driver.get(ns, key); return row && row.value != null ? Buffer.from(row.value).toString('utf8') : null; },
  async write(v) { await driver.put(ns, key, Buffer.from(String(v), 'utf8')); },
});
