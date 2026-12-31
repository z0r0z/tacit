// Pool v2 on Sepolia, for real: the wallet modules the card uses, DEV-key proofs, and the relayer's own code (the API on the Node harness
// and the sender's loop, sharing one store, as tests/pool-v2-anvil.mjs startRelay runs them) signing with the preview's relayer key.
// The funder (the testnet deployer) pays a test account, which shields 0.001 ETH; Alice sends Bob a private note through the relayer, and
// Bob withdraws to the funder's address. Prints each transaction's hash and gas, and the relayer's fee.
//
// Keys come from files and are never printed (only addresses):
//   POOL_V2_FUNDER_KEY_FILE    default ~/.tacit-sepolia-deploy.key
//   POOL_V2_RELAYER_KEY_FILE   default ~/.tacit-sepolia-poolv2-relayer.key
//   POOL_V2_SMOKE_STATE        default ~/.tacit-sepolia-poolv2-smoke.json: the test account's key and the two wallet roots, made on the
//                              first run (mode 600) and kept, so a run that stops halfway leaves nothing out of reach
//   POOL_V2_SEPOLIA_RPC        default https://ethereum-sepolia-rpc.publicnode.com
//   POOL_V2_SMOKE_API          the hosted relay instead (e.g. https://api.tacit.finance): no local relay is started and the relayer key
//                              is not read; each spend must land from the relayer its /pool-v2/relay/info names, and, when
//                              POOL_V2_SMOKE_RELAYER is set, that relayer must be this address
// Needs the DEV circuit build (tests/pool-v2-wallet-e2e.mjs header).
//   node tests/pool-v2-sepolia-smoke.mjs
//   POOL_V2_SMOKE_API=https://api.tacit.finance POOL_V2_SMOKE_RELAYER=0x… node tests/pool-v2-sepolia-smoke.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as snarkjs from 'snarkjs';
import { secp, keccak_256, bytesToHex, hmac, sha256 } from '../dapp/vendor/tacit-deps.min.js';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { makeRelay } from '../dapp/pool-v2/relay.js';
import { makeProver } from '../dapp/pool-v2/spend.js';
import { POOL_V2_DEPLOYMENTS } from '../dapp/pool-v2/deployments.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import { makeEthRpc } from '../fulfiller/pool-v2-relay.mjs';
import { startRelay, WASM, ZKEY, UNIT } from './pool-v2-anvil.mjs';

const CHAIN = 11155111, ETH = ASSET.ETH;
const SHIELD_UNITS = 100_000n, SEND_UNITS = 60_000n, WITHDRAW_UNITS = 40_000n; // 0.001, 0.0006, 0.0004 ETH
const home = (f) => f.replace(/^~/, homedir());
const url = process.env.POOL_V2_SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com';
const readKey = (file) => {
  const k = readFileSync(home(file), 'utf8').trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]{64}$/.test(k)) throw new Error(`${file} does not hold a 32-byte hex key`);
  return k;
};
const addressOf = (k) => '0x' + bytesToHex(keccak_256(secp.getPublicKey(k, false).subarray(1)).subarray(12));
if (secp.etc && !secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));

const D = POOL_V2_DEPLOYMENTS[CHAIN];
assert.ok(D?.contracts?.pool, 'no Sepolia entry in dapp/pool-v2/deployments.js');
for (const f of [WASM, ZKEY]) assert.ok(existsSync(f), `${f} missing (see tests/pool-v2-wallet-e2e.mjs)`);
const hostedApi = (process.env.POOL_V2_SMOKE_API || '').trim();
const funderKey = readKey(process.env.POOL_V2_FUNDER_KEY_FILE || '~/.tacit-sepolia-deploy.key');
const relayerKey = hostedApi ? null : readKey(process.env.POOL_V2_RELAYER_KEY_FILE || '~/.tacit-sepolia-poolv2-relayer.key');
const stateFile = home(process.env.POOL_V2_SMOKE_STATE || '~/.tacit-sepolia-poolv2-smoke.json');
if (!existsSync(stateFile)) {
  const fresh = () => bytesToHex(secp.utils.randomPrivateKey());
  writeFileSync(stateFile, JSON.stringify({ userKey: fresh(), rootA: fresh(), rootB: fresh() }), { mode: 0o600 });
}
const state = JSON.parse(readFileSync(stateFile, 'utf8'));
const funder = addressOf(funderKey), user = addressOf(state.userKey);

const rpc = makeEthRpc([url], { timeoutMs: 20e3 });
assert.equal(Number(await rpc('eth_chainId', [])), CHAIN, 'the node is not Sepolia');
const signer = makeEvmTx({ secp, keccak256: keccak_256 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const receipt = async (hash, timeoutMs = 300e3) => {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(3000)) {
    const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) { assert.equal(r.status, '0x1', `${hash} reverted`); return r; }
  }
  throw new Error(`${hash} not mined in ${timeoutMs / 1e3} s`);
};
// A public node answers from several machines, and one may be a block or two behind the one that gave a receipt: wait until the node's
// height is two past the receipt's block before the next step reads or sends, and read a wallet again until it sees what it should.
const settledPast = async (r) => {
  for (let i = 0; i < 40 && BigInt(await rpc('eth_blockNumber', []).catch(() => '0x0')) < BigInt(r.blockNumber) + 2n; i++) await sleep(3000);
  return r;
};
const syncUntil = async (w, ok, what) => {
  for (let i = 0; ; i++) { await w.sync(); if (ok()) return; if (i >= 20) throw new Error(`the wallet never saw ${what}`); await sleep(4000); }
};
// a transaction from one of our own accounts (the funder or the test account): EIP-1559 at twice the base fee plus the node's tip. A node
// behind the last block may not see the funds yet: asked again a few times.
async function sendFrom(priv, to, data, value) {
  for (let i = 0; ; i++) {
    try { return await sendOnce(priv, to, data, value); } catch (e) { if (i >= 8 || !/insufficient funds/i.test(String(e?.message))) throw e; await sleep(5000); }
  }
}
async function sendOnce(priv, to, data, value) {
  const from = addressOf(priv);
  const [nonce, block, tip, est] = await Promise.all([
    rpc('eth_getTransactionCount', [from, 'pending']), rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_maxPriorityFeePerGas', []),
    rpc('eth_estimateGas', [{ from, to, data, value: '0x' + value.toString(16) }]),
  ]);
  const prio = BigInt(tip) > 0n ? BigInt(tip) : 1n;
  const tx = { chainId: BigInt(CHAIN), nonce: BigInt(nonce), maxPriorityFeePerGas: prio, maxFeePerGas: 2n * BigInt(block.baseFeePerGas) + prio, gasLimit: (BigInt(est) * 12n) / 10n, to, value, data };
  const { raw, txHash } = signer.signEip1559(tx, priv);
  const sent = await rpc('eth_sendRawTransaction', [raw]);
  assert.equal(String(sent).toLowerCase(), txHash.toLowerCase());
  return settledPast(await receipt(txHash));
}
const balance = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));

const results = [];
const step = (name, r, extra = {}) => {
  const row = { step: name, tx: r?.transactionHash ?? null, block: r ? Number(r.blockNumber) : null, gas: r ? Number(BigInt(r.gasUsed)) : null, ...extra };
  results.push(row);
  console.log(`ok - ${name}${r ? `  tx ${row.tx}  block ${row.block}  gas ${row.gas}` : ''}${Object.keys(extra).length ? `  ${JSON.stringify(extra)}` : ''}`);
};

// the relayer: the hosted one (POOL_V2_SMOKE_API), or the API and the sender run here, on Sepolia with the preview's relayer key (it was
// funded by z; the anvil harness's own funding is skipped)
let R;
if (hostedApi) {
  const info = await makeRelay({ api: hostedApi, chainId: CHAIN, fetchImpl: (u, i) => fetch(u, i) }).info();
  console.log(`hosted relay ${hostedApi}: ${JSON.stringify(info)}`);
  assert.ok(info.ready, 'the hosted relay is not ready on Sepolia');
  assert.equal(String(info.contracts?.pool).toLowerCase(), D.contracts.pool.toLowerCase(), 'the hosted relay serves another pool');
  if (process.env.POOL_V2_SMOKE_RELAYER) assert.equal(String(info.relayer).toLowerCase(), process.env.POOL_V2_SMOKE_RELAYER.toLowerCase(), 'the hosted relayer is not the expected address');
  R = { api: hostedApi, relayer: String(info.relayer).toLowerCase(), stop: () => {} };
} else {
  const P = { chainId: CHAIN, url, pool: D.contracts.pool, escrow: D.contracts.escrow, accounts: [null], send: async () => {} };
  R = await startRelay(P, { tickMs: 3000, priv: relayerKey });
}
console.log(`relayer ${R.relayer}, funder ${funder}, test account ${user}; pool ${D.contracts.pool} from block ${D.deployBlock}`);
const relayerBefore = await balance(R.relayer);
// a relayed spend's transaction must come from the relayer
const fromRelayer = (r) => { assert.equal(String(r.from).toLowerCase(), String(R.relayer).toLowerCase(), `${r.transactionHash} was sent by ${r.from}`); return r; };
try {
  const relay = makeRelay({ api: R.api, chainId: CHAIN, fetchImpl: (u, i) => fetch(u, i) });
  const prove = makeProver({ snarkjs, wasm: WASM, zkey: ZKEY, singleThread: true });
  const memStore = () => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };
  const make = (root) => createPoolV2Wallet({ root: Uint8Array.from(Buffer.from(root, 'hex')), chainId: String(CHAIN), pool: D.contracts.pool, deployBlock: BigInt(D.deployBlock), rpc, relay, prove, store: memStore(), memoRho: D.memoRho ?? 'bound', layout: D.layout ?? 'dual' });
  const alice = make(state.rootA), bob = make(state.rootB);
  await alice.sync(); await bob.sync();
  const a0 = alice.balance(ETH), b0 = bob.balance(ETH);
  console.log(`start: Alice ${a0} units, Bob ${b0} units in pool v2`);

  // 1. the funder pays the test account what one shield and its gas need
  const need = SHIELD_UNITS * UNIT + 10n ** 14n;
  if ((await balance(user)) < need) step('the funder pays the test account', await sendFrom(funderKey, user, '0x', need));

  // 2. the test account shields 0.001 ETH into Alice's next numbered deposit (a public transaction of its own)
  const c = alice.shieldCall(ETH, SHIELD_UNITS, UNIT);
  step(`shield ${SHIELD_UNITS} units (0.001 ETH) to Alice's deposit ${c.deposit}`, await sendFrom(state.userKey, c.to, c.data, c.value));
  await syncUntil(alice, () => alice.balance(ETH) === a0 + SHIELD_UNITS, 'the deposit');

  // 3. Alice sends Bob a private note through the relayer; the fee comes out of her notes
  let t0 = Date.now();
  const s1 = await alice.send({ to: bob.address, asset: ETH, units: SEND_UNITS });
  const st1 = await s1.settled({ everyMs: 3000, timeoutMs: 600e3 });
  assert.equal(st1.state, 'landed', JSON.stringify(st1));
  step(`Alice sends Bob ${SEND_UNITS} units privately`, fromRelayer(await settledPast(await receipt(st1.txHash))), { from: R.relayer, feeUnits: String(s1.fee), proofAndRelayMs: Date.now() - t0 });
  await syncUntil(bob, () => bob.balance(ETH) === b0 + SEND_UNITS, 'the note Alice sent');
  await syncUntil(alice, () => alice.balance(ETH) === a0 + SHIELD_UNITS - SEND_UNITS - s1.fee, 'her change');

  // 4. Bob withdraws to the funder's address (the testnet ETH goes back where it came from)
  const before = await balance(funder);
  t0 = Date.now();
  const s2 = await bob.withdraw({ recipient: funder, asset: ETH, units: WITHDRAW_UNITS });
  const st2 = await s2.settled({ everyMs: 3000, timeoutMs: 600e3 });
  assert.equal(st2.state, 'landed', JSON.stringify(st2));
  step(`Bob withdraws ${WITHDRAW_UNITS} units to ${funder}`, fromRelayer(await settledPast(await receipt(st2.txHash))), { from: R.relayer, feeUnits: String(s2.fee), proofAndRelayMs: Date.now() - t0 });
  assert.equal((await balance(funder)) - before, WITHDRAW_UNITS * UNIT);
  await syncUntil(bob, () => bob.balance(ETH) === b0 + SEND_UNITS - WITHDRAW_UNITS - s2.fee, 'his change');

  // the relayer's gas, from the two receipts, against the fees the pool paid it
  let gasWei = 0n;
  for (const h of [st1.txHash, st2.txHash]) { const r = await rpc('eth_getTransactionReceipt', [h]); gasWei += BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice); }
  const net = (await balance(R.relayer)) - relayerBefore;
  console.log(`end: Alice ${alice.balance(ETH)} units, Bob ${bob.balance(ETH)} units; the relayer paid ${gasWei} wei of gas, was paid ${(s1.fee + s2.fee) * UNIT} wei (${s1.fee + s2.fee} units), net ${net} wei`);
  console.log(JSON.stringify({ chainId: CHAIN, pool: D.contracts.pool, relay: hostedApi || 'local', relayer: R.relayer, results }, null, 2));
} finally {
  R.stop();
}
