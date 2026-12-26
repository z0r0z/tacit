// glyph-art-start.js: hands a canvas to the one worker that draws a page's small glyph pictures (glyph-art.js). Where a worker cannot draw (the browser has no canvases for
// workers, or it does not start) the same player is loaded on the page and draws there. chrome.js and front/coins.js load this when a picture of theirs is near.
const WORKER = '/glyph-art-worker.js?cb=91ba16f5', STILL = matchMedia('(prefers-reduced-motion: reduce)');
const heard = new Map();        // a picture's id -> what waits for its first frame
let player = null, count = 0;
const hear = (msg) => { if (msg.shown) { heard.get(msg.shown)?.(); heard.delete(msg.shown); } };

/* A page that is cross-origin isolated may only start a worker sent with an embedder policy of its own; one started from a blob has the page's policy, and what it imports is
   an ordinary load (as lander.js and worker-start.js do). The canvases are given away only once it says it is ready, so a worker that never starts takes none with it. */
const away = () => new Promise((done, fail) => {
  if (typeof Worker !== 'function' || !HTMLCanvasElement.prototype.transferControlToOffscreen) return fail();
  const blob = self.crossOriginIsolated && URL.createObjectURL(new Blob([`import ${JSON.stringify(new URL(WORKER, location.href).href)};`], { type: 'text/javascript' }));
  const worker = new Worker(blob || WORKER, { type: 'module' }), late = setTimeout(stop, 10000);
  function stop() { clearTimeout(late); worker.terminate(); fail(); }
  worker.onerror = stop;
  worker.onmessage = ({ data }) => {
    if (data !== 'ready') return hear(data);
    clearTimeout(late); worker.onerror = null; if (blob) URL.revokeObjectURL(blob);
    done({ away: true, send: (msg, moved) => worker.postMessage(msg, moved) });
  };
});
const here = () => import('/glyph-art.js?cb=b269bc6e').then((m) => { m.listen(hear); return { away: false, send: m.handle }; });
const start = () => (player ??= away().catch(here).then((p) => {
  const tell = () => p.send({ page: { hidden: document.hidden, still: STILL.matches } });
  tell(); document.addEventListener('visibilitychange', tell); STILL.addEventListener('change', tell);
  return p;
}));

/** Draws `what` (its kind and what that needs: glyph-art.js) on `canvas`. `set` tells the picture what has changed, `drop` ends it, and `shown` settles with its first frame. */
export async function draw(canvas, what) {
  const p = await start(), id = ++count, surface = p.away ? canvas.transferControlToOffscreen() : canvas, shown = new Promise((r) => heard.set(id, r));
  p.send({ id, add: { ...what, canvas: surface } }, p.away ? [surface] : []);
  return { shown, set: (set) => p.send({ id, set }), drop: () => p.send({ id, drop: true }) };
}
