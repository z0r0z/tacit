// The price line under "Receive as" on Withdraw: when a price is asked for, and how long one is kept.
// A coin picked, or the tab opened, is priced at once; while an amount is being typed the price waits for a pause in the typing, and an amount typed
// over is never priced. A price read in the last twenty seconds is given again without asking (a press back and forth between two coins asks no
// endpoint); one that could not be read is not kept. What is kept is what the line says and no more: a withdrawal reads its own price when it is made.
//   fresh(key): the price kept for `key`, or null. drop(): forget an ask that has not started.
//   ask(key, typing, read, done): `read()` gives { q, thin, ... }; `done(price)` is told once it has, the price marked with its key and its time.
export function makeQuotes({ now = () => Date.now(), pauseMs = 250, keptMs = 20_000, most = 40, later = (f, ms) => setTimeout(f, ms), never = (t) => clearTimeout(t) } = {}) {
  const kept = new Map();
  let timer = null;
  const drop = () => { if (timer != null) { never(timer); timer = null; } };
  return {
    fresh(key) { const p = kept.get(key); return p && now() - p.at < keptMs ? p : null; },
    drop,
    ask(key, typing, read, done) {
      drop();
      timer = later(async () => {
        timer = null;
        let got = null;
        try { got = await read(); } catch { /* no price: the line says so */ }
        const price = { q: null, thin: false, ...(got || {}), key, at: now() };
        if (price.q || price.thin) {
          kept.set(key, price);
          if (kept.size > most) for (const [k, p] of kept) if (now() - p.at >= keptMs) kept.delete(k);
        }
        done(price);
      }, typing ? pauseMs : 0);
    },
  };
}
