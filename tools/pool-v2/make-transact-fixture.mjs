#!/usr/bin/env node
// Real-proof fixture for contracts/poolv2: a DEV Groth16 key for transact.circom (one local contribution, NOT a
// ceremony), its EIP-2537 verifier, and the proofs for a fixed scenario that ShieldedPoolV2.t.sol replays step by step
// on the same fixed addresses (so chain id, pool and router in extHash match).
//
//   node tools/pool-v2/make-transact-fixture.mjs <dev.ptau>          # new DEV key, verifier and proofs
//   node tools/pool-v2/make-transact-fixture.mjs --reuse              # new proofs on the existing DEV key
// Needs dapp/circuits/pool-v2/build.sh first, and `cast` (Foundry) for ABI encoding.
// Writes contracts/poolv2/test/TransactVerifierDEV.sol and contracts/poolv2/test/fixtures/transact.json; the zkey stays
// in dapp/circuits/pool-v2/build/ (git-ignored).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import * as snarkjs from 'snarkjs';
import { encodeProof } from '../../dapp/pool-v2/groth16-bls.js';
import {
  ASSET, Tree, npkOf, innerOf, leafOf, memoBytes, extHashOf, transactInput, MEMO_BYTES,
} from './model.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const build = join(ROOT, 'dapp/circuits/pool-v2/build');
const r1cs = join(build, 'transact.r1cs');
const wasm = join(build, 'transact_js/transact.wasm');
const zkey0 = join(build, 'transact_0.zkey'), zkey = join(build, 'transact_dev.zkey');
const vkPath = join(build, 'transact_vk.json');
const CAST = existsSync(join(homedir(), '.foundry/bin/cast')) ? join(homedir(), '.foundry/bin/cast') : 'cast';

const arg = process.argv[2];
if (!arg) { console.error('usage: make-transact-fixture.mjs <dev.ptau> | --reuse'); process.exit(2); }
if (arg !== '--reuse') {
  let t = Date.now();
  await snarkjs.zKey.newZKey(r1cs, arg, zkey0);
  await snarkjs.zKey.contribute(zkey0, zkey, 'DEV pool-v2 transact', randomBytes(32).toString('hex'));
  const vk = await snarkjs.zKey.exportVerificationKey(zkey);
  writeFileSync(vkPath, JSON.stringify(vk, null, 1));
  console.log(`DEV key: ${((Date.now() - t) / 1000).toFixed(1)} s`);
  execFileSync('node', [join(ROOT, 'tools/pool-v2/gen-verifier.mjs'), vkPath, 'TransactVerifierDEV',
    join(ROOT, 'contracts/poolv2/test/TransactVerifierDEV.sol'), 'DEV key for transact.circom (one local contribution, not a ceremony): tests only'],
  { stdio: 'inherit' });
}
const vk = JSON.parse(readFileSync(vkPath, 'utf8'));

// Fixed addresses. The contracts sit where anvil's dev account 0 (0xf39F...2266) deploys them with nonces 0-5, in
// this order, so ShieldedPoolV2.t.sol (deployCodeTo) and a real node (script/PoolV2Scenario.s.sol) both match extHash.
const A = (n) => '0x' + n.toString(16).padStart(40, '0');
const ADDR = {
  hasher: '0x5FbDB2315678afecb367f032d93F642f64180aa3', verifier: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
  txbtc: '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0', pool: '0xCf7Ed3AccA5a467e9e704C703E8D87F634fB0Fc9',
  router: '0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9', venue: '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707',
  recipient: A(0xb001), relayer: A(0xb002),
};
const CHAIN_ID = 31337n;
const DEADLINE = 2_000_000_000n;
const RATE = 30_000_000_000_012_345n; // txBTC base units per 1e18 wei: 1 ETH = 0.03 BTC, plus a little (dust)
const MIN_OUT = 14_500_000_000_000_000n; // 1,450,000 sats
const EMPTY = new Uint8Array(0);
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const word = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');

const alice = { nk: 0xa11ce0000000000000000000000000000000000000000000000000000001n };
const bob = { nk: 0xb0b0000000000000000000000000000000000000000000000000000000002n };
const innerFor = (who, rho) => innerOf(npkOf(who.nk), rho);

const tree = new Tree();
const steps = [];
const proveTimes = [];

function shieldStep(name, who, asset, units, rho) {
  const inner = innerFor(who, rho);
  const leaf = leafOf(asset, units, inner);
  const index = tree.insertPair(leaf, 0n);
  steps.push({ kind: 'shield', name, who: who === alice ? 'alice' : 'bob', asset: word(asset), units: units.toString(), inner: word(inner), leaf: word(leaf), index: Number(index), rootAfter: word(tree.root()) });
  return { asset, v: units, rho, index, who };
}

async function txStep(name, { asset, ins, outs, recipient = A(0), exit = 0n, relayer = A(0), fee = 0n, caller = A(0), exitData = EMPTY, insertsAfter = [] }) {
  const memo0 = outs[0] ? memoBytes(`${name}:0`) : EMPTY;
  const memo1 = outs[1] ? memoBytes(`${name}:1`) : EMPTY;
  const root = tree.root();
  const ext = extHashOf({ chainId: CHAIN_ID, pool: ADDR.pool, asset, recipient, exit, relayer, fee, caller, memo0, memo1, exitData });
  const spendIns = ins.map((n) => n && { v: n.v, nk: n.who.nk, rho: n.rho, index: n.index, path: tree.path(n.index) });
  const outsIn = outs.map((o) => o && { v: o.v, inner: innerFor(o.who, o.rho) });
  const { input, pub } = transactInput({ root, asset, ins: spendIns, outs: outsIn, publicOut: exit + fee, extHash: ext });
  const t0 = Date.now();
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
  proveTimes.push(Date.now() - t0);
  if (publicSignals.map(BigInt).join() !== pub.join()) throw new Error(`${name}: public signals differ from the model`);
  if (!(await snarkjs.groth16.verify(vk, publicSignals, proof))) throw new Error(`${name}: snarkjs refused its own proof`);

  let index = null;
  if (pub[4] !== 0n || pub[5] !== 0n) index = Number(tree.insertPair(pub[4], pub[5]));
  const made = outs.map((o, k) => o && { asset, v: o.v, rho: o.rho, who: o.who, index: index + k });
  for (const f of insertsAfter) f();
  steps.push({
    kind: 'transact', name,
    tx: {
      proof: encodeProof(proof), root: word(root), asset: word(asset), nf: [word(pub[2]), word(pub[3])], out: [word(pub[4]), word(pub[5])],
      recipient, exit: exit.toString(), relayer, fee: fee.toString(), caller, memo0: hex(memo0), memo1: hex(memo1), exitData: hex(exitData),
    },
    extHash: word(ext), index, rootAfter: word(tree.root()),
  });
  return made;
}

const castOut = (...a) => execFileSync(CAST, a, { encoding: 'utf8' }).trim();

// S1-S3: shields.
const a1 = shieldStep('S1 alice 1 ETH', alice, ASSET.ETH, 100_000_000n, 1n);
const b1 = shieldStep('S2 bob 0.5 ETH', bob, ASSET.ETH, 50_000_000n, 1n);
const a2 = shieldStep('S3 alice 100,000 sats', alice, ASSET.TXBTC, 100_000n, 2n);

// T1: 1 in, 2 out (0.3 ETH to bob, 0.6 change), 0.09 ETH out to a recipient, 0.01 ETH to the relayer.
const [b2, a3] = await txStep('T1', {
  asset: ASSET.ETH, ins: [a1, null],
  outs: [{ v: 30_000_000n, who: bob, rho: 2n }, { v: 60_000_000n, who: alice, rho: 3n }],
  recipient: ADDR.recipient, exit: 9_000_000n, relayer: ADDR.relayer, fee: 1_000_000n,
});

// T2: through the router: 0.5 ETH swapped to txBTC and shielded to alice, 0.09 ETH change, 0.01 ETH fee.
const swapUnits = (50_000_000n * 10n ** 10n * RATE) / 10n ** 18n / 10n ** 10n;
const innerSwap = innerFor(alice, 5n);
const venueCall = castOut('calldata', 'ethForToken()');
const exitData = castOut('abi-encode', 'f(uint8,(address,bytes,uint256,uint256,uint256,uint256,bytes))', '1',
  `(${ADDR.venue},${venueCall},${ASSET.TXBTC},${MIN_OUT},${DEADLINE},${innerSwap},0x)`);
let a5;
const [a4] = await txStep('T2 router swap', {
  asset: ASSET.ETH, ins: [a3, null], outs: [{ v: 9_000_000n, who: alice, rho: 4n }, null],
  recipient: ADDR.router, exit: 50_000_000n, relayer: ADDR.relayer, fee: 1_000_000n, caller: ADDR.router,
  exitData: Buffer.from(exitData.slice(2), 'hex'),
  insertsAfter: [() => {
    const index = tree.insertPair(leafOf(ASSET.TXBTC, swapUnits, innerSwap), 0n);
    a5 = { asset: ASSET.TXBTC, v: swapUnits, rho: 5n, who: alice, index };
  }],
});

// T3: 2 in (txBTC), everything out: 1,599,000 sats to the recipient, 1,000 to the relayer, no outputs.
await txStep('T3 txBTC exit', {
  asset: ASSET.TXBTC, ins: [a2, a5], outs: [null, null],
  recipient: ADDR.recipient, exit: 100_000n + swapUnits - 1_000n, relayer: ADDR.relayer, fee: 1_000n,
});

// T4: bob joins his two ETH notes into one, no exit and no fee (he submits it himself).
await txStep('T4 bob join', {
  asset: ASSET.ETH, ins: [b1, b2], outs: [{ v: 80_000_000n, who: bob, rho: 3n }, null],
});
void a4;

const fixture = {
  note: 'DEV key (one local contribution, not a ceremony): tests only. tools/pool-v2/make-transact-fixture.mjs',
  chainId: CHAIN_ID.toString(), addresses: ADDR, deadline: DEADLINE.toString(), rate: RATE.toString(), minOut: MIN_OUT.toString(),
  swapUnits: swapUnits.toString(), memoBytes: MEMO_BYTES, emptyRoot: word(new Tree().root()), steps,
};
writeFileSync(join(ROOT, 'contracts/poolv2/test/fixtures/transact.json'), JSON.stringify(fixture, null, 1));
console.log(`fixture: ${steps.length} steps; proving ${proveTimes.map((t) => (t / 1000).toFixed(1)).join(', ')} s`);
process.exit(0);
