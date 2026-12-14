// Pool v2 wallet end to end on a real node, with real DEV-key proofs: anvil --hardfork prague, the contracts from forge's artifacts, and the
// wallet modules the card uses (dapp/pool-v2/). Alice shields twice from her Ethereum account, sends Bob a private note through a relayer,
// Bob withdraws part to an Ethereum address, Alice locks a note in SwapEscrow to Bob's adaptor point and Bob claims it (the claim note is
// found by Bob's deposit numbers), and both wallets are then rebuilt from their roots alone and find the same balances.
//
// The relayer is the production code (tests/pool-v2-anvil.mjs startRelay: the API on the Node harness and the sender's loop, sharing one
// store); the page reaches the same API through the private route (here the wallet fetches it directly). tests/pool-v2-relay.test.mjs
// checks the relayer's refusals and nonces.
//   (cd contracts/poolv2 && forge build) && dapp/circuits/pool-v2/build.sh && node tools/pool-v2/make-transact-fixture.mjs --reuse   # once
//   node tests/pool-v2-wallet-e2e.mjs
import assert from 'node:assert/strict';
import * as snarkjs from 'snarkjs';
import { secp, keccak_256, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { makeRelay } from '../dapp/pool-v2/relay.js';
import { makeProver } from '../dapp/pool-v2/spend.js';
import { escrowLockExit } from '../dapp/pool-v2/exits.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { selector, word, escrowTerms, topicOf } from '../dapp/pool-v2/abi.js';
import { startPool, startRelay, missing, WASM, ZKEY, UNIT } from './pool-v2-anvil.mjs';

if (missing().length) { console.log(`skip: ${missing().join(', ')} missing (see the header for the build steps)`); process.exit(0); }
const ETH = ASSET.ETH;
const P = await startPool({ port: Number(process.env.PORT || 18547) });
const R = await startRelay(P);
const { rpc, send, accounts, chainId, pool, escrow, deployBlock, balanceOf } = P;
const relayer = R.relayer;
const [, aliceEoa, bobEoa] = accounts;
const relay = makeRelay({ api: R.api, chainId: Number(chainId), fetchImpl: (u, i) => fetch(u, i) });
// a spend is kept by the API and sent on the sender's next round: follow it until it lands
const landed = async (s) => {
  const st = await s.settled({ everyMs: 300, timeoutMs: 120_000 });
  assert.equal(st.state, 'landed', JSON.stringify(st));
  return rpc('eth_getTransactionReceipt', [st.txHash]);
};
const prove = makeProver({ snarkjs, wasm: WASM, zkey: ZKEY, singleThread: true });
const memStore = () => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };
const rootA = new Uint8Array(32).fill(0xa1), rootB = new Uint8Array(32).fill(0xb0);
const make = (root, store = memStore()) => createPoolV2Wallet({ root, chainId, pool, deployBlock, rpc, relay, prove, store });
const alice = make(rootA), bob = make(rootB);
const steps = [];
const step = (name, extra = '') => { steps.push(name); console.log(`ok - ${name}${extra ? `  (${extra})` : ''}`); };

// 1. Alice shields 0.1 ETH and 0.05 ETH from her account: public deposits into numbered notes (no memo)
for (const units of [10_000_000n, 5_000_000n]) {
  const c = alice.shieldCall(ETH, units, UNIT);
  const r = await send(aliceEoa, c.to, c.data, c.value);
  step(`Alice shields ${units} units (deposit ${c.deposit})`, `gas ${BigInt(r.gasUsed)}`);
}
await alice.sync();
assert.equal(alice.balance(ETH), 15_000_000n);
assert.equal(alice.nextDeposit(), 2);

// 2. Alice sends Bob 6,000,000 units through the relayer; the fee (the relayer's quote) comes out of her notes
let t0 = Date.now();
const relayerBefore = await balanceOf(relayer);
const s1 = await alice.send({ to: bob.address, asset: ETH, units: 6_000_000n });
const r1 = await landed(s1);
step('Alice sends Bob 6,000,000 units privately', `proof + relay ${Date.now() - t0} ms, gas ${BigInt(r1.gasUsed)}, fee ${s1.fee} units`);
await alice.sync(); await bob.sync();
assert.equal(bob.balance(ETH), 6_000_000n);
assert.equal(alice.balance(ETH), 15_000_000n - 6_000_000n - s1.fee);
assert.equal(await balanceOf(relayer), relayerBefore + s1.fee * UNIT - BigInt(r1.gasUsed) * BigInt(r1.effectiveGasPrice));

// 3. Bob withdraws 5,000,000 units to an Ethereum address
const payee = '0x00000000000000000000000000000000000b0b01';
t0 = Date.now();
const s2 = await bob.withdraw({ recipient: payee, asset: ETH, units: 5_000_000n });
const r2 = await landed(s2);
step('Bob withdraws 5,000,000 units to an Ethereum address', `proof + relay ${Date.now() - t0} ms, gas ${BigInt(r2.gasUsed)}`);
assert.equal(await balanceOf(payee), 5_000_000n * UNIT);
await bob.sync();
assert.equal(bob.balance(ETH), 6_000_000n - 5_000_000n - s2.fee);

// 4. Alice locks 2,000,000 units in SwapEscrow to T = t·G (Bob holds t, as the Bitcoin locker would); Bob claims into a numbered note
const tSecret = BigInt('0x' + bytesToHex(keccak_256(new TextEncoder().encode('pool-v2 e2e adaptor secret')))) % secp.CURVE.n;
const T = secp.ProjectivePoint.BASE.multiply(tSecret).toRawBytes(true);
const now = Number(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp));
const noMemo = '0x' + bytesToHex(keccak_256(new Uint8Array()));
const claimSide = bob.reserveInner(), refundSide = alice.reserveInner();
const { terms, exitData } = escrowLockExit({
  asset: ETH, units: 2_000_000n, T, deadline: now + 3600,
  claimInner: claimSide.inner, claimMemoHash: noMemo, claimFallback: bobEoa,
  refundInner: refundSide.inner, refundMemoHash: noMemo, refundFallback: aliceEoa,
  btc: { lockHeight: 900_000, tipHeight: 900_000, csvBlocks: 144, confs: 1 }, nowSecs: now,
});
t0 = Date.now();
const s3 = await alice.exitTo({ router: escrow, fn: 'lock', asset: ETH, units: 2_000_000n, exitData });
const r3 = await landed(s3);
step('Alice locks 2,000,000 units in SwapEscrow to Bob\'s adaptor point', `proof + relay ${Date.now() - t0} ms, gas ${BigInt(r3.gasUsed)}`);
const nf0 = s3.tx.nf[0];
const claimData = '0x' + selector('claim(uint256,(uint256,uint64,address,bytes32,uint64,uint256,bytes32,address,uint256,bytes32,address),uint256,bytes)')
  + word(nf0) + escrowTerms(terms) + word(tSecret) + word(14 * 32) + word(0);
const rc = await send(bobEoa, escrow, claimData);
const claimed = rc.logs.find((l) => l.topics[0] === topicOf('Claimed(bytes32,uint256)'));
assert.equal(BigInt(claimed.data), tSecret, 'the claim publishes t');
step('Bob claims with t; the escrow shields to his numbered note and publishes t', `gas ${BigInt(rc.gasUsed)}`);
await alice.sync(); await bob.sync();
assert.equal(alice.balance(ETH), 15_000_000n - 6_000_000n - s1.fee - 2_000_000n - s3.fee);
assert.equal(bob.balance(ETH), 6_000_000n - 5_000_000n - s2.fee + 2_000_000n);

// 5. Recovery from keys alone: new wallets from the same roots, no stored state
const alice2 = make(rootA), bob2 = make(rootB);
await alice2.sync(); await bob2.sync();
assert.equal(alice2.balance(ETH), alice.balance(ETH));
assert.equal(bob2.balance(ETH), bob.balance(ETH));
assert.equal(alice2.nextDeposit(), 2, 'the scan finds every deposit number used on chain (her reserved refund number 2 never was)');
assert.equal(bob2.nextDeposit(), bob.nextDeposit(), 'the claim note took Bob\'s deposit number 0');
assert.equal(bob2.notes(ETH).length, bob.notes(ETH).length);
step('Alice and Bob rebuilt from their roots alone find the same notes', `Alice ${alice2.balance(ETH)} units, Bob ${bob2.balance(ETH)} units`);

await globalThis.curve_bls12381?.terminate?.();
R.stop(); P.stop();
console.log(`pool-v2 wallet e2e: ${steps.length} steps passed`);
process.exit(0);
