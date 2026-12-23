// Makes tests/fixtures/gov-chain-vote-2026-11-30.json: a small synthetic chain (a few notes under one root) and the real Halo2 vote proofs the
// governance tests (tests/governance-chain.test.mjs) verify. Run once; two proofs, one after the other, about 30 s in all:
//   node tests/gen-gov-chain-fixture.mjs
// Written from the circuit's own helpers, not from the dapp's wallet code, so the tests also pin that the two agree.

import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { poseidon2, poseidon3, poseidon4, poseidon5 } from '../dapp/vendor/tacit-poseidon.min.js';
import { makeBtcPoolZk, assetField, bodyHash, L_BJJ } from '../dapp/btc-pool-zk.js';
import { makeHalo2System } from '../dapp/btc-pool-halo2-prover.js';
import { loadBtcPoolKey } from '../worker-relay/src/lib/btc-pool-verify.js';
import { govChainBodyBytes, govChainNeedShares } from '../worker/src/gov-chain.js';

const POSEIDON = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5 };
const Z = makeBtcPoolZk({ poseidon: (xs) => POSEIDON[xs.length](xs) });
const key = loadBtcPoolKey({ network: 'mainnet' });
const sys = makeHalo2System({ vk: key.vk, params: key.params, wasm: key.wasm, pinnedVkHash: key.vkHash, worker: null });

const hex = (b) => Buffer.from(b).toString('hex');
const rnd = (n) => new Uint8Array(randomBytes(n));
const field = () => BigInt('0x' + hex(rnd(31)));
const blinding = () => { for (;;) { const r = BigInt('0x' + hex(rnd(32))) % L_BJJ; if (r > 0n && r < (1n << 250n)) return r; } };

const TOKEN = rnd(32);                                   // a stand-in for the TAC token the chain's asset is made from
const assetF = assetField(TOKEN);
const chain = '0x' + hex(rnd(32));
const id = hex(rnd(32));                                 // a proposal id
const choice = 1;
const issued = Math.floor(Date.now() / 1000);
const pool = 52458411551843n, shares = 51572950353496n;  // the live chain's pool and shares on 2026-11-29: a share is worth about 1.017 TAC
const UNIT = 100_000_000n;

// the holder's wallet, and the note values (in shares) of the holder and of strangers
const seed = rnd(32);
const wallet = Z.walletKeys(seed, 'mainnet');
const holder = [
  { index: 1, v: 60n * UNIT },      // + 50 shares: 110 shares, worth about 111.9 TAC: a proof of at least 100
  { index: 3, v: 50n * UNIT },
  { index: 5, v: 20n * UNIT },      // alone: about 20.3 TAC, a proof of at least 10
  { index: 6, v: 5n * UNIT },       // alone: under 10 TAC (a note that proves a tier of 1)
];
const leaves = [];
const notes = new Map();
for (let i = 0; i < 9; i++) {
  const h = holder.find((x) => x.index === i);
  if (h) {
    const s = rnd(33);
    const own = Z.ownedKeys(wallet, s);
    const leaf = Z.leafOf(assetF, h.v, own.npk, own.rho);
    notes.set(i, { ...h, s: hex(s), own, leaf });
    leaves.push(leaf);
  } else {
    leaves.push(Z.leafOf(assetF, BigInt(1 + i) * UNIT, field(), field()));   // somebody else's note
  }
}
const tree = Z.tree(leaves);

async function voteProof(indexes, tier) {
  const exitShares = govChainNeedShares(tier, pool, shares);
  const body = govChainBodyBytes({ chain, id, choice, issued, exitShares });
  const bh = bodyHash(body);
  const ins = indexes.map((i) => {
    const n = notes.get(i);
    return { v: n.v, rho: n.own.rho, nk: n.own.nk, Ak: n.own.Ak, index: BigInt(i), path: tree.path(i), sig: Z.sign(n.own.sk, bh) };
  });
  while (ins.length < 2) ins.push(null);
  const total = indexes.reduce((t, i) => t + notes.get(i).v, 0n);
  const r = blinding();
  const w = Z.buildWitness({ root: tree.root, bodyHash: bh, assetF, inputs: ins, outputs: [{ v: total - exitShares, npk: field(), rho: field() }, null, null], exit: { v: exitShares, r } });
  const t0 = Date.now();
  const out = await sys.prove(w.input);
  console.log(`proof for notes ${indexes} tier ${tier / UNIT}: ${Date.now() - t0} ms`);
  if (!(await sys.verify(out.publicSignals, out.wire))) throw new Error('the proof does not verify');
  return { tier: tier.toString(), proof: '0x' + hex(out.wire), publics: out.publicSignals, exit: { v: exitShares.toString(), r: r.toString() }, notes: indexes };
}

const A = await voteProof([1, 3], 100n * UNIT);
const B = await voteProof([5], 10n * UNIT);
const nullifier = (i) => '0x' + BigInt(Z.nullifier(notes.get(i).own.nk, notes.get(i).leaf, i)).toString(16).padStart(64, '0');
const fixture = {
  note: 'Synthetic chain and real vote proofs for tests/governance-chain.test.mjs. Regenerate with node tests/gen-gov-chain-fixture.mjs.',
  chain, id, choice, issued, asset: assetF.toString(), token: '0x' + hex(TOKEN),
  pool: pool.toString(), shares: shares.toString(),
  root: '0x' + tree.root.toString(16).padStart(64, '0'), leaves: leaves.length,
  nullifiers: Object.fromEntries([...notes.keys()].map((i) => [i, nullifier(i)])),
  proofs: { A, B },
};
mkdirSync(fileURLToPath(new URL('./fixtures/', import.meta.url)), { recursive: true });
writeFileSync(fileURLToPath(new URL('./fixtures/gov-chain-vote-2026-11-30.json', import.meta.url)), JSON.stringify(fixture, null, 1) + '\n');
console.log('written, issued', issued);
process.exit(0);
