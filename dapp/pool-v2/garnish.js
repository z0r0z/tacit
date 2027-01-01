// The garnish leg of a fast spend: a garnish v2 (FRI32G23) packet for the spend's eight public words, made on this device with the
// pinned WASM kernels (contracts/poolv2/garnish: fri.mjs, grind.mjs, pins.json). DualMode's fast mode needs it beside the BLS proof
// (dapp/pool-v2/dualmode.js fastProof).
//
//   const g = await makeGarnish({ fri, grind, kernel, pow, pins, threads })
//   const packet = await g.prove(input, pub, { onProgress })
//
// `fri` and `grind` are those two modules, loaded by the caller (Node imports them as they are; a page loads them bundled, with
// worker.js and pow-worker.js served beside it for threads > 1). `kernel` is serial.wasm (threads = 1) or mobile.wasm (threads > 1,
// cross-origin isolated pages only), `pow` is pow.wasm and `tree` the optional 14 MB fixed table, each as bytes checked against `pins`
// before use. `input` is the circuit input (model.js transactInput), `pub` its eight public words; the trace's own public words must
// be the same.
//
// onProgress({ stage, tries, expected }): stage 'setup' (the first proof builds the fixed table), 'prove' (the FRI), then 'grind' with
// the nonces tried so far and the 2^23 expected. The grind is a geometric search: about one run in twenty takes three times the
// mean, and nothing bounds it, so there is no timeout here; a page shows the count and lets the person cancel by leaving.
import { sha256, bytesToHex } from '../vendor/tacit-deps.min.js';
import { MAX_PACKET } from './dualmode.js';

export const GRIND_BITS = 23;
const own = (b) => (b.byteOffset === 0 && b.byteLength === b.buffer.byteLength ? b.buffer : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

export async function makeGarnish({ fri, grind, kernel, pow, tree = null, pins, threads = 1 }) {
  if (!Number.isInteger(threads) || threads < 1 || threads > 8) throw new Error('garnish: threads is 1 to 8');
  if (pins?.grind_bits !== GRIND_BITS || pins?.max_packet_bytes !== MAX_PACKET) throw new Error('garnish: not the garnish v2 pins');
  const check = (name, bytes, want) => {
    if (!(bytes instanceof Uint8Array) || bytesToHex(sha256(bytes)) !== want) throw new Error(`garnish: ${name} is not the pinned file`);
  };
  check(threads === 1 ? 'serial.wasm' : 'mobile.wasm', kernel, pins.sha256[threads === 1 ? 'kernel_serial' : 'kernel_mobile']);
  check('pow.wasm', pow, pins.sha256.pow);
  if (tree) check('tree.bin', tree, pins.sha256.tree);
  grind.setPow(await WebAssembly.compile(pow));
  let ctx = null, busy = false, closed = false;
  return {
    /** The packet for `input`, whose public words must be `pub`. */
    async prove(input, pub, { onProgress = null } = {}) {
      if (closed || busy) throw new Error('garnish: closed or busy');
      busy = true;
      try {
        const want = Array.from(pub, BigInt);
        const t = fri.trace(structuredClone(input));
        if (want.length !== 8 || t.pub.length !== 8 || !t.pub.every((x, i) => x === want[i])) throw new Error('garnish: the trace is for other public inputs');
        if (!ctx) {
          onProgress?.({ stage: 'setup' });
          ctx = await fri.prepare(own(kernel), t, threads, tree ? own(tree) : null);
        }
        onProgress?.({ stage: 'prove' });
        const expected = 2 ** GRIND_BITS;
        let res;
        try {
          res = await fri.fast(t, ctx, undefined, onProgress ? (tries) => onProgress({ stage: 'grind', tries, expected }) : null);
        } catch (e) { ctx = null; throw e; } // fri.fast disposes its context on a failure: the next proof prepares again
        const packet = res.proof;
        if (!(packet instanceof Uint8Array) || packet.length === 0 || packet.length > MAX_PACKET) throw new Error('garnish: the packet is not 1 to MAX_PACKET bytes');
        return packet;
      } finally { busy = false; }
    },
    close() {
      if (busy) throw new Error('garnish: busy');
      closed = true;
      ctx?.dispose();
      ctx = null;
    },
  };
}
