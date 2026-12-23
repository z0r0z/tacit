// dapp/pq-keys.js: the post-quantum key set every page puts on its Ethereum-pool wallets. No root kept: nothing. A root the passkey sign-in keeps (a PQ ID,
// with its credential): read with only. Words typed on the Pay page (no credential), or the switch there: written with too.
//   node tests/pq-keys.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx); return next(spec, ctx); }`));
const { pqFor, withPqKeys, PQ_WRITE } = await import('../dapp/pq-keys.js');
const { keepRoot } = await import('../dapp/tacit-chain-root.js');
const { secp, bytesToHex } = await import('../dapp/vendor/tacit-deps.min.js');
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const priv = new Uint8Array(32).fill(7), pub = bytesToHex(secp.getPublicKey(priv, true)), root = new Uint8Array(32).fill(9);

await check('no root kept: no key set, and the keys are left as they were', async () => {
  const s = mem();
  assert.equal(await pqFor(priv, s), null);
  const keys = { v: 1n };
  assert.equal((await withPqKeys(keys, priv, s)).pq, undefined);
});
await check('a root the passkey keeps (a PQ ID): read with, not written with, until the switch is on', async () => {
  const s = mem();
  keepRoot(priv, root, 'cred-1', s);
  const pq = await pqFor(priv, s);
  assert.ok(pq && pq.ek.length === 1184 && typeof pq.decaps === 'function');
  assert.equal(pq.write, false);
  s.setItem(PQ_WRITE(pub), '1');
  assert.equal((await pqFor(priv, s)).write, true);
});
await check('words typed on the Pay page (kept with no credential): written with', async () => {
  const s = mem();
  keepRoot(priv, root, null, s);
  assert.equal((await pqFor(priv, s)).write, true);
});
await check('a hex key works as the bytes do', async () => {
  const s = mem();
  keepRoot(priv, root, null, s);
  assert.equal((await pqFor(bytesToHex(priv), s))?.write, true);
});
console.log(`${n} checks passed`);
