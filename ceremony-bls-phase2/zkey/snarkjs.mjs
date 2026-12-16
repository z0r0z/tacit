// snarkjs's own steps for a zkey chain (tacit-bls-p2ceremony runs them; snarkjs 0.7.6, pinned in package.json here):
//
//   node snarkjs.mjs new <circuit.r1cs> <ptau> <out.zkey>              the chain's first file (no randomness: anyone re-runs it)
//   node snarkjs.mjs verify-init <first.zkey> <ptau> <zkey>             snarkjs's verifyFromInit: every record and every section
//   node snarkjs.mjs verify <circuit.r1cs> <ptau> <zkey>                snarkjs's verifyFromR1cs: the whole chain from the circuit
//   node snarkjs.mjs beacon <in.zkey> <out.zkey> <beacon-hex> <exp>     the seal's last record (snarkjs's beacon step)
//   node snarkjs.mjs vk <zkey> <out.json>                               the verifying key
//   node snarkjs.mjs contribute <in.zkey> <out.zkey>                    a contribution by snarkjs itself (as the browser makes it)
//   node snarkjs.mjs hash2g2 <hex>...                                   snarkjs's hashToG2, uncompressed (tests)
//
// Exit 0 on success; a check that fails exits 1 with snarkjs's reason on stderr.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import * as snarkjs from 'snarkjs';

const require = createRequire(import.meta.url);
const pkgDir = join(dirname(require.resolve('snarkjs')), '..');
const quiet = { debug() {}, info() {}, warn: (m) => process.stderr.write(`${m}\n`), error: (m) => process.stderr.write(`${m}\n`) };
const [cmd, ...a] = process.argv.slice(2);
const done = async (ok) => { await globalThis.curve_bls12381?.terminate?.(); process.exit(ok ? 0 : 1); };

const run = {
  async new([r1cs, ptau, out]) { await snarkjs.zKey.newZKey(r1cs, ptau, out, quiet); return true; },
  async 'verify-init'([init, ptau, zkey]) { return (await snarkjs.zKey.verifyFromInit(init, ptau, zkey, quiet)) === true; },
  async verify([r1cs, ptau, zkey]) { return (await snarkjs.zKey.verifyFromR1cs(r1cs, ptau, zkey, quiet)) === true; },
  async beacon([inp, out, hex, exp]) {
    if (!/^[0-9a-f]{64}$/.test(hex) || !/^\d+$/.test(exp)) throw new Error('beacon <in> <out> <64 hex digits> <iterations exponent>');
    return (await snarkjs.zKey.beacon(inp, out, 'beacon', hex, Number(exp), quiet)) !== false;
  },
  async vk([zkey, out]) { writeFileSync(out, JSON.stringify(await snarkjs.zKey.exportVerificationKey(zkey, quiet), null, 1)); return true; },
  async contribute([inp, out]) { await snarkjs.zKey.contribute(inp, out, undefined, randomBytes(32).toString('hex'), quiet); return true; },
  async hash2g2(hexes) {
    const { hashToG2 } = await import(pathToFileURL(join(pkgDir, 'src/keypair.js')).href);
    const { getCurveFromName } = await import(pathToFileURL(join(pkgDir, 'src/curves.js')).href);
    const curve = await getCurveFromName('bls12381');
    for (const h of hexes) {
      const p = curve.G2.toAffine(hashToG2(curve, Uint8Array.from(Buffer.from(h, 'hex'))));
      const b = new Uint8Array(curve.G2.F.n8 * 2);
      curve.G2.toRprUncompressed(b, 0, p);
      console.log(Buffer.from(b).toString('hex'));
    }
    await curve.terminate();
    return true;
  },
};
if (!run[cmd]) { console.error('usage: snarkjs.mjs new|verify-init|verify|beacon|vk|contribute|hash2g2 ...'); process.exit(2); }
try { await done(await run[cmd](a)); } catch (e) { console.error(e?.message || e); await done(false); }
