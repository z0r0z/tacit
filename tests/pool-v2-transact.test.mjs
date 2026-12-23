// Pool v2's spend circuit (dapp/circuits/pool-v2/transact.circom): honest spends satisfy it, and each way of cheating
// is refused by its constraints. Build first: dapp/circuits/pool-v2/build.sh
//   node tests/pool-v2-transact.test.mjs
//
// A refusal here means the witness calculator hit a failed constraint. The cases where the circuit alone does not
// refuse (an unknown root, a spent nullifier) are the contract's job and are tested in contracts/poolv2 (forge test).
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  R, DEPTH, ASSET, MAX_UNITS, Tree, ZEROS, npkOf, innerOf, leafOf, transactInput,
} from '../tools/pool-v2/model.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = join(ROOT, 'dapp/circuits/pool-v2/build/transact_js');
if (!existsSync(join(BUILD, 'transact.wasm'))) {
  console.log('skip pool-v2 transact: not built (dapp/circuits/pool-v2/build.sh)');
  process.exit(0);
}
const require = createRequire(import.meta.url);
const wc = await require(join(BUILD, 'witness_calculator.cjs'))(readFileSync(join(BUILD, 'transact.wasm')));

// The empty tree's root is the zero table's top.
assert.equal(new Tree().root(), ZEROS[DEPTH]);

let ok = 0, refused = 0;
async function accepts(name, args) {
  const { input } = transactInput(args);
  await wc.calculateWitness(input, true).catch((e) => { throw new Error(`${name}: refused: ${e.message}`); });
  ok++;
}
async function refuses(name, args, patch = (i) => i) {
  const { input } = transactInput(args);
  let threw = false;
  try { await wc.calculateWitness(patch(structuredClone(input)), true); } catch { threw = true; }
  assert.ok(threw, `${name}: accepted, should be refused`);
  refused++;
}

// A tree with a few notes. Alice owns two ETH notes and one txBTC note.
const tree = new Tree();
const alice = { nk: 0x1111n }, bob = { nk: 0x2222n };
const aInner = (rho) => innerOf(npkOf(alice.nk), rho);
const bInner = (rho) => innerOf(npkOf(bob.nk), rho);
const notes = [
  { asset: ASSET.ETH, v: 100_000_000n, rho: 7n },  // 1 ETH
  { asset: ASSET.ETH, v: 25_000_000n, rho: 8n },   // 0.25 ETH
  { asset: ASSET.TXBTC, v: 50_000n, rho: 9n },     // 50,000 sats
];
for (const n of notes) n.index = tree.insertPair(leafOf(n.asset, n.v, aInner(n.rho)), 0n);
tree.insertPair(leafOf(ASSET.ETH, 5n, bInner(1n)), leafOf(ASSET.ETH, 6n, bInner(2n)));
const root = tree.root();
const spend = (n, over = {}) => ({ v: n.v, nk: alice.nk, rho: n.rho, index: n.index, path: tree.path(n.index), ...over });
const EXT = 0x1234n;

// ---- honest spends ----
await accepts('1 in, 2 out, exit', {
  root, asset: ASSET.ETH, ins: [spend(notes[0]), null],
  outs: [{ v: 30_000_000n, inner: bInner(3n) }, { v: 60_000_000n, inner: aInner(10n) }], publicOut: 10_000_000n, extHash: EXT,
});
await accepts('2 in, 2 out, no exit', {
  root, asset: ASSET.ETH, ins: [spend(notes[0]), spend(notes[1])],
  outs: [{ v: 1n, inner: bInner(4n) }, { v: 124_999_999n, inner: aInner(11n) }], publicOut: 0n, extHash: EXT,
});
await accepts('2 in, exit all, no outputs', {
  root, asset: ASSET.ETH, ins: [spend(notes[0]), spend(notes[1])], outs: [null, null], publicOut: 125_000_000n, extHash: EXT,
});
await accepts('txBTC, input in slot 1, output in slot 1', {
  root, asset: ASSET.TXBTC, ins: [null, spend(notes[2])], outs: [null, { v: 50_000n, inner: bInner(5n) }], publicOut: 0n, extHash: EXT,
});
await accepts('dummy input (v = 0, no membership) beside a real one', {
  root, asset: ASSET.ETH, ins: [spend(notes[1]), { v: 0n, nk: 0x9999n, rho: 1n, index: 12345 }],
  outs: [{ v: 25_000_000n, inner: aInner(12n) }, null], publicOut: 0n, extHash: EXT,
});
await accepts('extHash at R - 1, values at their ceilings', {
  root: 1n, asset: ASSET.ETH, ins: [{ v: 0n, nk: 1n, rho: 1n, index: 0 }, null],
  outs: [{ v: 0n, inner: 1n }, null], publicOut: 0n, extHash: R - 1n,
});
{
  // Largest values: a 2^64 - 1 note exits whole (publicOut is 65 bits wide, so exit + fee fits).
  const t = new Tree();
  const big = { v: MAX_UNITS, rho: 1n };
  big.index = t.insertPair(leafOf(ASSET.ETH, big.v, aInner(big.rho)), 0n);
  const big2 = { v: MAX_UNITS, rho: 2n };
  big2.index = t.insertPair(leafOf(ASSET.ETH, big2.v, aInner(big2.rho)), 0n);
  const sp = (n) => ({ v: n.v, nk: alice.nk, rho: n.rho, index: n.index, path: t.path(n.index) });
  await accepts('two 2^64 - 1 notes exit whole', {
    root: t.root(), asset: ASSET.ETH, ins: [sp(big), sp(big2)], outs: [null, null], publicOut: 2n * MAX_UNITS, extHash: EXT,
  });
}

// ---- cheating ----
const base = {
  root, asset: ASSET.ETH, ins: [spend(notes[0]), null],
  outs: [{ v: 30_000_000n, inner: bInner(3n) }, { v: 60_000_000n, inner: aInner(10n) }], publicOut: 10_000_000n, extHash: EXT,
};
await refuses('more out than in', { ...base, publicOut: 10_000_001n });
await refuses('less out than in (value would vanish)', { ...base, publicOut: 9_999_999n });
await refuses('wrong root', { ...base, root: root + 1n });
await refuses('wrong asset (an ETH note spent as txBTC)', { ...base, asset: ASSET.TXBTC });
await refuses('someone else\'s note (wrong nk)', { ...base, ins: [spend(notes[0], { nk: bob.nk }), null] });
await refuses('wrong value claimed for a note', { ...base, ins: [spend(notes[0], { v: notes[0].v + 1n }), null], publicOut: 10_000_001n });
await refuses('wrong index for the path', { ...base, ins: [spend(notes[0], { index: notes[1].index }), null] });
await refuses('index past 2^32 (nullifier alias)', base, (i) => {
  i.inIndex[0] = (BigInt(i.inIndex[0]) + (1n << 32n)).toString(); return i;
});
await refuses('published nullifier not the note\'s', base, (i) => { i.nf[0] = (BigInt(i.nf[0]) + 1n).toString(); return i; });
await refuses('nullifier from another index (same leaf)', base, (i) => {
  const other = transactInput({ ...base, ins: [spend(notes[0], { index: 999 }), null] });
  i.nf[0] = other.input.nf[0]; return i;
});
await refuses('empty input slot (nf = 0) carrying value', base, (i) => {
  i.nf[0] = '0'; return i;
});
await refuses('membership skipped with v != 0 (bad path)', { ...base, ins: [spend(notes[0], { path: tree.path(notes[1].index) }), null] });
await refuses('input value 2^64 (range)', {
  root: 1n, asset: ASSET.ETH, ins: [{ v: 1n << 64n, nk: 1n, rho: 1n, index: 0 }, null], outs: [null, null], publicOut: 1n << 64n, extHash: EXT,
});
await refuses('value wrap: an output of R - 1 (that is, -1) pays for a bigger one', {
  ...base, outs: [{ v: 100_000_000n, inner: bInner(3n) }, { v: R - 1n, inner: aInner(10n) }], publicOut: 1n,
});
await refuses('value wrap: publicOut of R - 1 pays for a bigger output', {
  ...base, outs: [{ v: 100_000_001n, inner: bInner(3n) }, null], publicOut: R - 1n,
});
await refuses('publicOut of 2^65', {
  ...base, ins: [spend(notes[0]), spend(notes[1])], outs: [null, null], publicOut: 1n << 65n,
});
await refuses('output leaf not the one published', base, (i) => { i.out[0] = (BigInt(i.out[0]) + 1n).toString(); return i; });
await refuses('output leaf for another asset', base, (i) => {
  i.out[0] = leafOf(ASSET.TXBTC, 30_000_000n, bInner(3n)).toString(); return i;
});
await refuses('empty output slot (out = 0) carrying value', base, (i) => { i.out[1] = '0'; return i; });
await refuses('empty input slot with a non-zero value and no nullifier', {
  ...base, ins: [spend(notes[0]), null],
}, (i) => { i.inV[1] = '5'; i.outV[1] = (BigInt(i.outV[1]) + 5n).toString(); return i; });

// The same note in both slots gives equal nullifiers: the circuit refuses it (and the contract refuses nf0 == nf1 too).
{
  const { pub } = transactInput({
    root, asset: ASSET.ETH, ins: [spend(notes[1]), spend(notes[1])], outs: [{ v: 50_000_000n, inner: aInner(13n) }, null],
    publicOut: 0n, extHash: EXT,
  });
  assert.equal(pub[2], pub[3]);
  await refuses('same note twice (equal nullifiers), the value counted twice into an output', {
    root, asset: ASSET.ETH, ins: [spend(notes[1]), spend(notes[1])], outs: [{ v: 50_000_000n, inner: aInner(13n) }, null],
    publicOut: 0n, extHash: EXT,
  });
  await refuses('same note twice, withdrawing double: a 0.25 ETH note pays out 0.5 ETH', {
    root, asset: ASSET.ETH, ins: [spend(notes[1]), spend(notes[1])], outs: [null, null], publicOut: 50_000_000n, extHash: EXT,
  });
  // Two different notes with different nullifiers are still fine, in either order.
  await accepts('two different notes, slots swapped', {
    root, asset: ASSET.ETH, ins: [spend(notes[1]), spend(notes[0])], outs: [null, null], publicOut: 125_000_000n, extHash: EXT,
  });
}

console.log(`pool-v2 transact: ${ok} honest spends accepted, ${refused} cheats refused`);
