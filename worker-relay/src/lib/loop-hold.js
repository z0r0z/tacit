// The points service is one process and one thread: its scanners, the daily settlement and every request take turns, so whatever computes for a
// second without a pause holds every request for that second. Two things did so on every turn of the loop to 2026-12-25 (the reward tree, built again
// to compare a root; a big pool's events, folded again to check them), 4 to 5 s each, and nothing said so: requests were just slow now and then.
// This says so. A timer due every `everyMs` that comes `minMs` late or more means nothing else could run for that long; the hold is logged with the
// loop's stage and the routes that were being answered when it began, and the last few are given in /health.
//   stage(name)        the loop is starting a stage
//   enter(route) -> leave()   a request is being answered (route: its path with addresses and numbers taken out, see routeOf)
//   start() / stop()
//   report() -> { sinceSec, minMs, holds, worstMs, recent: [{ at, ms, stage, routes }] }
// A hold is put down to what was going on when it began, not when it is noticed: by then the loop has moved to its next stage and the request is answered.

// A request's path as a route: no address, no number, no query. What a log line or /health may carry of it.
export function routeOf(pathname) {
  return String(pathname || '').split('?')[0].slice(0, 120)
    .replace(/0x[0-9a-fA-F]{6,}/g, ':hex').replace(/\/\d+(?=\/|$)/g, '/:n').replace(/[^\w\-./:]/g, '').slice(0, 60) || '/';
}

export function makeLoopHoldWatch({ everyMs = 100, minMs = 500, keep = 10, linesPerMin = 6, log = () => {}, now = () => performance.now(), wallSec = () => Math.floor(Date.now() / 1000), setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  const stages = [];                 // { name, at }, the last few, newest last
  const open = new Map();            // a request being answered: token -> { route, at }
  const done = [];                   // { route, at, end }, the last few answered
  const recent = [];
  let timer = null, due = 0, sinceSec = null, holds = 0, worstMs = 0, minute = -1, lines = 0, unsaid = 0;

  const stageAt = (t) => { let name = null; for (const s of stages) { if (s.at <= t) name = s.name; else break; } return name; };
  const routesAt = (t) => {
    const out = new Set();
    for (const r of open.values()) if (r.at <= t) out.add(r.route);
    for (const r of done) if (r.at <= t && r.end >= t) out.add(r.route);
    return [...out].sort();
  };
  // The timer's turn. Late by minMs or more: nothing ran from about when it was due until now.
  function tick() {
    const t = now(), late = t - due, began = due;
    due = t + everyMs;
    if (!(late >= minMs)) return null;
    const hold = { at: wallSec(), ms: Math.round(late), stage: stageAt(began), routes: routesAt(began) };
    holds += 1;
    worstMs = Math.max(worstMs, hold.ms);
    recent.push(hold);
    if (recent.length > keep) recent.shift();
    const m = Math.floor(hold.at / 60);
    if (m !== minute) { minute = m; lines = 0; }
    if (lines < linesPerMin) {
      lines += 1;
      log(`loop held ${hold.ms} ms${hold.stage ? ` in stage "${hold.stage}"` : ''}${hold.routes.length ? `, answering ${hold.routes.join(' ')}` : ''}${unsaid ? ` (and ${unsaid} more not said)` : ''}`);
      unsaid = 0;
    } else unsaid += 1;
    return hold;
  }
  return {
    stage(name) { stages.push({ name: String(name), at: now() }); if (stages.length > 12) stages.shift(); },
    enter(route) {
      const token = {}, entry = { route: String(route), at: now() };
      open.set(token, entry);
      return () => {
        if (!open.delete(token)) return;
        done.push({ ...entry, end: now() });
        if (done.length > 24) done.shift();
      };
    },
    start() {
      if (timer || !(minMs > 0)) return;
      sinceSec = wallSec();
      due = now() + everyMs;
      timer = setIntervalFn(tick, everyMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    },
    stop() { if (timer) { clearIntervalFn(timer); timer = null; } },
    tick,
    report() { return { sinceSec, minMs, holds, worstMs, recent: recent.slice() }; },
  };
}
