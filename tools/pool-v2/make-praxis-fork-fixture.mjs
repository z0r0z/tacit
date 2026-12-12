#!/usr/bin/env node
// Fixture for contracts/poolv2/test/PraxisAdapterFork.t.sol: the real PraxisPool on a Sepolia fork, fed the real signet
// payment behind Sepolia's first txBTC mint (5 Dec), and a real DEV-key proof that redeems the note it makes.
//
//   node tools/pool-v2/make-praxis-fork-fixture.mjs [--rpc <sepolia rpc>] [--block <n>]
//
// Reads from Sepolia (default: the public node the repo already uses): the live deposit's calldata (rawTx, merkle path,
// index, vout), and the signet relay's tip at the fork block. Reads from mempool.space's signet API: every header from
// the payment's block to that tip, each checked against its block id, the chain, the original deposit's first two
// headers and the relay's tip hash. Then proves the redeem spend with the DEV key (dapp/circuits/pool-v2/build/).
// The fork block must still be served by the RPC the test uses (a pruned node keeps about a day of state; Foundry's
// cache in ~/.foundry/cache/rpc/sepolia/<block> keeps a run's reads after that).
import { writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import * as snarkjs from 'snarkjs';
import { keccak_256 } from '@noble/hashes/sha3';
import { encodeProof } from '../../dapp/pool-v2/groth16-bls.js';
import { ASSET, Tree, npkOf, innerOf, leafOf, extHashOf, transactInput } from './model.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const build = join(ROOT, 'dapp/circuits/pool-v2/build');
const wasm = join(build, 'transact_js/transact.wasm');
const zkey = join(build, 'transact_dev.zkey');
const CAST = existsSync(join(homedir(), '.foundry/bin/cast')) ? join(homedir(), '.foundry/bin/cast') : 'cast';
const cast = (...a) => execFileSync(CAST, a, { encoding: 'utf8' }).trim();

const argv = process.argv.slice(2);
const opt = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const RPC = opt('--rpc', 'https://ethereum-sepolia-rpc.publicnode.com');

// Sepolia, recorded in dapp/praxis/signet/rounds.json
const PRAXIS_POOL = '0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2';
const LOCKS = '0x000000000005fb0093b26898f37B09CB97F17Ab1';
const RELAY = '0xa6A1072527111133d3653CbA4738f66B6fC17dAE';
const TOKEN = '0x595A87F1d67B0399DC5e11d8E1e6F16E53a620dB';
const DEPOSIT_TX = '0x6ea12cff4668fc2e5ef5c8d47b173749c42f963808f4c56c3f6a981e7f32b118'; // the first live mint, 5 Dec
const CHAIN_ID = 11155111n;

// Where the fork test puts the pool and the adapter (deployCodeTo), so extHash matches.
const at = (label) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(label))).subarray(12).toString('hex');
const POOL = at('pool-v2 fork: pool');
const ADAPTER = at('pool-v2 fork: adapter');

const word = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const dsha = (b) => createHash('sha256').update(createHash('sha256').update(b).digest()).digest();
const rev = (h) => Buffer.from(h, 'hex').reverse();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${JSON.stringify(j.error)}`);
  return j.result;
}

// 1. The live deposit's arguments.
const tx = await rpc('eth_getTransactionByHash', [DEPOSIT_TX]);
if (tx.to.toLowerCase() !== PRAXIS_POOL.toLowerCase()) throw new Error('deposit tx is not to PraxisPool');
const dec = cast('calldata-decode', 'deposit(bytes32,bytes,bytes,uint256,bytes,bytes32[],uint256,uint256)', tx.input).split('\n');
const [outputKey, , headers0, heightS, rawTx, proofS, indexS, voutS] = dec;
const height = Number(heightS.split(' ')[0]);
const merkle = proofS.replace(/^\[|\]$/g, '').split(',').map((s) => s.trim());

// 2. The relay's tip at the fork block.
const block = BigInt(opt('--block', BigInt(await rpc('eth_blockNumber', [])) - 5n));
const tag = '0x' + block.toString(16);
const call = async (sig, args = '') => rpc('eth_call', [{ to: RELAY, data: cast('calldata', sig, ...(args ? [args] : [])) }, tag]);
const tipHeight = Number(BigInt(await call('tipHeight()')));
const tipHash = (await call('tip()')).toLowerCase();

// 3. Signet headers [height, tipHeight] from mempool.space, ten a request, checked.
const want = tipHeight - height + 1;
const got = new Map();
for (let top = tipHeight; top >= height; top -= 10) {
  let blocks;
  for (let tries = 0; ; tries++) {
    const r = await fetch(`https://mempool.space/signet/api/blocks/${top}`);
    if (r.ok) { blocks = await r.json(); break; }
    if (tries > 4) throw new Error(`mempool.space ${r.status} at ${top}`);
    await sleep(2000 * (tries + 1));
  }
  for (const b of blocks) {
    if (b.height < height || b.height > tipHeight) continue;
    const h = Buffer.alloc(80);
    h.writeInt32LE(b.version, 0);
    rev(b.previousblockhash).copy(h, 4);
    rev(b.merkle_root).copy(h, 36);
    h.writeUInt32LE(b.timestamp, 68);
    h.writeUInt32LE(b.bits, 72);
    h.writeUInt32LE(b.nonce, 76);
    if (Buffer.from(dsha(h)).reverse().toString('hex') !== b.id) throw new Error(`header ${b.height} does not hash to its id`);
    got.set(b.height, h);
  }
  await sleep(300);
}
const chain = [];
for (let n = height; n <= tipHeight; n++) {
  const h = got.get(n);
  if (!h) throw new Error(`missing header ${n}`);
  if (chain.length && !h.subarray(4, 36).equals(dsha(chain[chain.length - 1]))) throw new Error(`header ${n} does not link`);
  chain.push(h);
}
if (chain.length !== want) throw new Error('header count');
const headers = Buffer.concat(chain);
if (!headers.subarray(0, 160).equals(Buffer.from(headers0.slice(2), 'hex'))) throw new Error('first headers differ from the live deposit');
if (hex(dsha(chain[chain.length - 1])) !== tipHash) throw new Error('last header is not the relay tip');

// 4. The note the adapter makes, and a real proof that redeems it.
const nk = 0x5e9011a000000000000000000000000000000000000000000000000000000001n;
const rho = 7n;
const inner = innerOf(npkOf(nk), rho);
const size = 10_000n;
const tree = new Tree();
tree.insertPair(leafOf(ASSET.TXBTC, size, inner), 0n);
const root = tree.root();
const REDEEM_KEY = '0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'; // the secp256k1 generator's x
const exitData = cast('abi-encode', 'f(uint8,bytes32,bytes32)', '2', outputKey, REDEEM_KEY);
const EMPTY = new Uint8Array(0);
const zero = '0x' + '00'.repeat(20);
const ext = extHashOf({ chainId: CHAIN_ID, pool: POOL, asset: ASSET.TXBTC, recipient: ADAPTER, exit: size, relayer: zero, fee: 0n, caller: ADAPTER, memo0: EMPTY, memo1: EMPTY, exitData });
const { input, pub } = transactInput({
  root, asset: ASSET.TXBTC, ins: [{ v: size, nk, rho, index: 0n, path: tree.path(0n) }, null], outs: [null, null], publicOut: size, extHash: ext,
});
const t0 = Date.now();
const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
if (publicSignals.map(BigInt).join() !== pub.join()) throw new Error('public signals differ from the model');

const fixture = {
  note: 'tools/pool-v2/make-praxis-fork-fixture.mjs: the real 5 Dec signet payment, the Sepolia relay at forkBlock, a DEV-key proof (not a ceremony)',
  forkBlock: Number(block), chainId: CHAIN_ID.toString(),
  praxis: { pool: PRAXIS_POOL, locks: LOCKS, relay: RELAY, token: TOKEN, depositTx: DEPOSIT_TX, liveBooker: tx.from },
  pool: POOL, adapter: ADAPTER,
  outputKey, height, rawTx, merkle, index: Number(indexS.split(' ')[0]), vout: Number(voutS.split(' ')[0]),
  tipHeight, tipHash, headerCount: chain.length, headers: hex(headers),
  inner: word(inner), leaf: word(leafOf(ASSET.TXBTC, size, inner)), root: word(root),
  redeem: {
    proof: encodeProof(proof), root: word(root), nf: [word(pub[2]), word(pub[3])], redeemKey: REDEEM_KEY, exitData, extHash: word(ext),
  },
};
writeFileSync(join(ROOT, 'contracts/poolv2/test/fixtures/praxis-fork.json'), JSON.stringify(fixture, null, 1));
console.log(`fork block ${block}, relay tip ${tipHeight}, ${chain.length} headers, proof ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(0);
