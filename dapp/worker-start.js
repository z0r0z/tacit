// Starting a module worker from a page, whatever the page's isolation. `name`: which of the scanners in the file it is to be (build/build.mjs); a worker reads it as self.name.
//
// A page that is cross-origin isolated (the front page and TAC's page) is only allowed to load a worker script that is sent with its own
// embedder-policy header, and this one is not (the site's header rules name each worker). A worker started from a blob inherits the page's
// policy instead, and what it imports is an ordinary same-origin load, so there such a worker is started as a one-line module that imports
// the real one. Anywhere else the script is started directly.
// One blob per script for the page: making a blob URL waits on the browser process, and a login starts a few dozen workers of three scripts. The blob is
// a line of text and is kept, not revoked, for as long as the page lives.
const blobs = new WeakMap();
export function startWorker(url, name, env = globalThis) {
  const how = { type: 'module', name };
  if (!env.crossOriginIsolated || typeof env.Blob !== 'function' || !env.URL || typeof env.URL.createObjectURL !== 'function') return new env.Worker(url, how);
  const key = String(url);
  let made = blobs.get(env.URL);
  if (!made) blobs.set(env.URL, (made = new Map()));
  let blob = made.get(key);
  if (!blob) made.set(key, (blob = env.URL.createObjectURL(new env.Blob([`import ${JSON.stringify(key)};`], { type: 'text/javascript' }))));
  try { return new env.Worker(blob, how); } catch (e) { made.delete(key); try { env.URL.revokeObjectURL(blob); } catch { } throw e; }
}

// Asks a worker one thing: `msg` (with its `id`) → what it answers, or null when it failed or said nothing for `ms`; it is then `bad`, and owes nothing more. Several may be waiting at
// once: a worker that has its next piece while it is still at the one before never waits between them for the page's own thread, which has other work (half of a first scan went to that).
const owing = new WeakMap();
export function askWorker(w, msg, ms) {
  return new Promise((done) => {
    let owed = owing.get(w);
    if (!owed) {
      owing.set(w, (owed = new Map()));
      w.onmessage = (e) => { if (e.data) owed.get(e.data.id)?.(e.data); };
      w.onerror = () => { w.bad = true; for (const end of [...owed.values()]) end(null); };
    }
    const end = (answer) => { clearTimeout(timer); owed.delete(msg.id); done(answer); };
    const timer = setTimeout(() => { w.bad = true; end(null); }, ms);
    owed.set(msg.id, end);
    try { w.postMessage(msg); } catch { w.bad = true; end(null); }
  });
}
