// The garnish prover as the dapp serves it (dapp/pool-v2/garnish/, built by tools/pool-v2/bundle-garnish.mjs), with no fixed table (the
// first proof of a visit builds it). On a cross-origin isolated page (the front page: tools/site-isolation-rules.mjs) it runs `defaultThreads()`
// threads, the mobile kernel over shared memory with fri-worker.js and pow-worker.js beside it; elsewhere one thread and the serial kernel.
// The kernel files are checked against PINS before use; PINS are those of contracts/poolv2/garnish/pins.json (tests/pool-v2-garnish-dapp.test.mjs
// holds them equal).
//
//   const garnish = lazyGarnish()            // a { prove, close } that loads on the first prove and loads again after a failed load
//   const g = await loadGarnish({ fetchBytes, importKernel, threads })    // the same, loaded now (Node tests pass their own readers)
import { makeGarnish } from './garnish.js';

export const PINS = Object.freeze({
  profile: 'Tacit/PoolV2/FRI32G23/v1',
  grind_bits: 23,
  max_packet_bytes: 123964,
  sha256: Object.freeze({
    kernel_mobile: '172e354d524f4e0d433d070ab032f8bde303abc4a8df7e25eaf463667492b14f',
    kernel_serial: 'a84e851008765856edd7f3eb11b4909d3ab979cbeb15837242d285ef7d5aa5c1',
    pow: '5e5aa65c2d96298cf580f51bebac8705c60e5ca10cd08337b3a2b835c2bf88ef',
    tree: 'e659bdb2801ae33ba7d9ed0ca9d836ed21eb47eb53c4e2d59083d56336701f44',
  }),
});

const base = new URL('./garnish/', import.meta.url);
const fetchServed = async (name) => {
  const r = await fetch(new URL(name, base));
  if (!r.ok) throw new Error(`garnish: ${name}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};

/** Threads for this page: one less than the device's cores, 2 to 8, when the page is cross-origin isolated (shared memory); else 1. */
export const defaultThreads = (g = globalThis) => (g.crossOriginIsolated ? Math.min(8, Math.max(2, (g.navigator?.hardwareConcurrency ?? 2) - 1)) : 1);

/** Loads the kernel module and the wasm files for `threads` and returns makeGarnish's prover. */
export async function loadGarnish({ fetchBytes = fetchServed, importKernel = () => import('./garnish/kernel.js'), threads = defaultThreads() } = {}) {
  const [{ fri, grind }, kernel, pow] = await Promise.all([importKernel(), fetchBytes(threads > 1 ? 'mobile.wasm' : 'serial.wasm'), fetchBytes('pow.wasm')]);
  return makeGarnish({ fri, grind, kernel, pow, pins: PINS, threads });
}

/**
 * A prover that loads itself on its first proof (nothing is fetched for a page that never spends fast). A threaded proof that fails (its
 * workers refused, say, when the site sends them without the embedder policy) is made again on one thread, which needs no workers; that
 * prover is kept for the rest of the visit.
 */
export function lazyGarnish(opts = {}) {
  let g = null, threads = opts.threads ?? defaultThreads();
  const get = () => (g ??= loadGarnish({ ...opts, threads }).catch((e) => { g = null; throw e; }));
  const drop = async () => { const p = g; g = null; if (p) try { (await p).close(); } catch {} };
  return {
    prove: async (input, pub, o) => {
      try { return await (await get()).prove(input, pub, o); } catch (e) {
        if (threads === 1) throw e;
        await drop();
        threads = 1;
        return (await get()).prove(input, pub, o);
      }
    },
    close: drop,
    get threads() { return threads; },
  };
}
