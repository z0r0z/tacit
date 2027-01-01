// Pool v2 wallet end to end on a real node, with real DEV-key proofs: anvil --hardfork prague, the contracts from forge's artifacts, and the
// wallet modules the card uses (dapp/pool-v2/). Alice shields twice from her Ethereum account, sends Bob a private note through a relayer,
// Bob withdraws part to an Ethereum address, Alice locks a note in SwapEscrow to Bob's adaptor point and Bob claims it (the claim note is
// found by Bob's deposit numbers), Alice crosses out 1,000,000 units to a BridgeGate through the relayer and 500,000 from her own account
// (the destination is bound by the proof, so a swapped one reverts), a stranger mints 800,000 units back to her from a mock Bitcoin burn
// (the SP1 verifier and the header relay are the test mocks: the Bitcoin side is NOT proved here), and both wallets are then rebuilt from
// their roots alone and find the same balances. On the way the header relay is made to leave the lane's block: the gate shuts, stays shut
// after the block is back until a `noteAnchor` call, and the wallet has to say so each time.
//
// The development key and the verifier are a pair generated together. A checkout whose own key was not kept can run this with another
// checkout's pair of the same circuit: POOL_V2_E2E_BUILD=<its dapp/circuits/pool-v2/build> POOL_V2_E2E_VERIFIER=<its
// contracts/poolv2/out/TransactVerifierDEV.sol/TransactVerifierDEV.json>.
//
// The relayer is the production code (tests/pool-v2-anvil.mjs startRelay: the API on the Node harness and the sender's loop, sharing one
// store); the page reaches the same API through the private route (here the wallet fetches it directly). tests/pool-v2-relay.test.mjs
// checks the relayer's refusals and nonces.
//   (cd contracts/poolv2 && forge build) && dapp/circuits/pool-v2/build.sh && node tools/pool-v2/make-transact-fixture.mjs --reuse   # once
//   node tests/pool-v2-wallet-e2e.mjs
import assert from 'node:assert/strict';
import * as snarkjs from 'snarkjs';
import { secp, keccak_256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { makeRelay } from '../dapp/pool-v2/relay.js';
import { makeProver } from '../dapp/pool-v2/spend.js';
import { escrowLockExit } from '../dapp/pool-v2/exits.js';
import { xonlyOf, crossoutDest, crossoutKeyProof } from '../dapp/pool-v2/btc-envelopes.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { selector, word, escrowTerms, topicOf, exitData as exitDataOf, txCall, decodeTxCall } from '../dapp/pool-v2/abi.js';
import { startPool, startRelay, missing, WASM, ZKEY, UNIT } from './pool-v2-anvil.mjs';

if (missing().length) { console.log(`skip: ${missing().join(', ')} missing (see the header for the build steps)`); process.exit(0); }
const ETH = ASSET.ETH;
const P = await startPool({ port: Number(process.env.PORT || 18547), gate: true });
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
const make = (root, store = memStore()) => createPoolV2Wallet({ root, chainId, pool, deployBlock, rpc, relay, prove, store, layout: 'bls' }); // the DEV verifier is the pool's verifier
const alice = make(rootA), bob = make(rootB);
const steps = [];
const step = (name, extra = '') => { steps.push(name); console.log(`ok - ${name}${extra ? `  (${extra})` : ''}`); };

// 1. Alice shields 0.1 ETH and 0.05 ETH from her account: public deposits into numbered notes (no memo)
await alice.sync();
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
const claimData = '0x' + selector('claim(uint256,(uint256,uint64,uint256,uint8,bytes32,uint64,uint256,bytes32,address,uint256,bytes32,address),uint256,bytes)')
  + word(nf0) + escrowTerms(terms) + word(tSecret) + word(15 * 32) + word(0);
const rc = await send(bobEoa, escrow, claimData);
const claimed = rc.logs.find((l) => l.topics[0] === topicOf('Claimed(bytes32,uint256)'));
assert.equal(BigInt(claimed.data), tSecret, 'the claim publishes t');
step('Bob claims with t; the escrow shields to his numbered note and publishes t', `gas ${BigInt(rc.gasUsed)}`);
await alice.sync(); await bob.sync();
assert.equal(alice.balance(ETH), 15_000_000n - 6_000_000n - s1.fee - 2_000_000n - s3.fee);
assert.equal(bob.balance(ETH), 6_000_000n - 5_000_000n - s2.fee + 2_000_000n);

// 5. Alice crosses out to the BridgeGate: an ordinary pool spend with the gate as recipient and caller, the Bitcoin destination bound by the proof
const G = P.bridge.gate;
const te = new TextEncoder();
const keccakHex = (x) => '0x' + bytesToHex(keccak_256(typeof x === 'string' ? te.encode(x) : x));
const view = (to, sig, ...args) => rpc('eth_call', [{ to, data: '0x' + selector(sig) + args.map(word).join('') }, 'latest']);
const gateOwes = async (id) => BigInt(await view(G, 'escrowUnits(bytes32)', id));
const crossOuts = async () => BigInt(await view(G, 'crossOutCount()'));
const reverts = async (from, to, data) => { try { await send(from, to, data); } catch (e) { return /reverted/.test(e.message); } return false; };
const bridgeId = await view(G, 'bridgeIdFor(address)', 0);
assert.notEqual(BigInt(bridgeId), 0n);
assert.equal(BigInt(await view(G, 'poolAssetOf(bytes32)', bridgeId)), 0n);
const aliceBefore4 = alice.balance(ETH);
// the wallet works the destination out for the gate's own bridge id: the leaf of the Bitcoin note of these units at this key
// a key that is not the wallet's own goes beside its holder's signature for this chain, pool and gate (wallet.js crossOut)
const btcPriv1 = keccak_256(te.encode('e2e bitcoin key 1')), btcKey1 = xonlyOf(btcPriv1);
const heldAt = (priv) => crossoutKeyProof({ chainId, pool, gate: G, priv });
const dest1 = '0x' + bytesToHex(crossoutDest({ bridgeId, units: 1_000_000n, destKey: btcKey1 }));
t0 = Date.now();
await assert.rejects(alice.crossOut({ gate: G, units: 1_000_000n, destKey: btcKey1 }), /needs that key's signature/);
const s4 = await alice.crossOut({ gate: G, units: 1_000_000n, destKey: btcKey1, destProof: heldAt(btcPriv1) });
const r4 = await landed(s4);
const rec = r4.logs.find((l) => l.address.toLowerCase() === G.toLowerCase() && l.topics[0] === topicOf('CrossOutRecorded(bytes32,bytes32,bytes32,uint64)'));
assert.ok(rec, 'the gate recorded the cross-out');
const claimId1 = keccakHex(hexToBytes('0001' + dest1.slice(2) + word(s4.tx.nf[0]) + bridgeId.slice(2)));
assert.equal(rec.topics[1], claimId1, 'the claim id is keccak(chain 1, destination, the spend\'s first nullifier, bridge id)');
assert.equal(rec.topics[2], bridgeId);
assert.equal(BigInt(rec.data.slice(0, 66)), BigInt(dest1), 'the destination the proof bound');
assert.equal(BigInt('0x' + rec.data.slice(66)), 1_000_000n);
assert.equal(await balanceOf(G), 1_000_000n * UNIT, 'the exit is held by the gate');
assert.equal(await gateOwes(bridgeId), 1_000_000n);
assert.equal(BigInt(await view(G, 'poolAssetOf(bytes32)', bridgeId)), ETH, 'the first cross-out records the asset for the mints: there is no listing step');
assert.equal(await crossOuts(), 1n);
assert.notEqual(BigInt(await view(G, 'crossOutHashAt(uint256)', '0x' + '1'.padStart(64, '0'))), 0n);
await alice.sync();
assert.equal(alice.balance(ETH), aliceBefore4 - 1_000_000n - s4.fee);
step('Alice crosses 1,000,000 units out to the gate through the relayer', `proof + relay ${Date.now() - t0} ms, gas ${BigInt(r4.gasUsed)}, fee ${s4.fee} units`);

// from her own account (no relayer): a swapped destination or the wrong contract reverts, the genuine call lands
const btcPriv2 = keccak_256(te.encode('e2e bitcoin key 2')), btcKey2 = xonlyOf(btcPriv2);
const aliceBefore5 = alice.balance(ETH);
const s5 = await alice.crossOut({ gate: G, units: 500_000n, destKey: btcKey2, destProof: heldAt(btcPriv2), self: { from: aliceEoa } });
assert.equal(s5.call.to, G);
const parsed = decodeTxCall(s5.call.data);
assert.equal(parsed.fn, 'crossOut');
assert.equal(bytesToHex(parsed.tx.exitData), bytesToHex(crossoutDest({ bridgeId, units: 500_000n, destKey: btcKey2 })));
await assert.rejects(alice.exitTo({ router: G, fn: 'crossOut', asset: ETH, units: 1n, exitData: exitDataOf.crossOut(keccakHex('a destination by hand')) }), /goes through crossOut/);
assert.ok(await reverts(aliceEoa, G, txCall('crossOut', { ...parsed.tx, exitData: exitDataOf.crossOut(keccakHex('attacker destination')) })), 'a swapped destination fails the proof');
assert.ok(await reverts(aliceEoa, P.pool, txCall('transact', parsed.tx)), 'the pool refuses a spend that names the gate as caller from anyone else');
assert.equal(await crossOuts(), 1n, 'the refused calls recorded nothing');
const r5 = await send(aliceEoa, s5.call.to, s5.call.data);
assert.equal(await crossOuts(), 2n);
assert.equal(await gateOwes(bridgeId), 1_500_000n);
assert.equal(await balanceOf(G), 1_500_000n * UNIT);
await alice.sync();
assert.equal(alice.balance(ETH), aliceBefore5 - 500_000n, 'no fee when she sends it herself');
step('Alice crosses 500,000 units out from her own account; a swapped destination and the wrong contract revert', `gas ${BigInt(r5.gasUsed)}`);

// 5b. Bitcoin side (MOCK): attest a reflection that folded both cross-outs, then a stranger submits a burn's mint; Alice's wallet finds the note
const chainBinding = keccakHex(hexToBytes(word(chainId) + G.slice(2).toLowerCase()));
const tipHash = await view(P.bridge.headers, 'at(uint256)', 10);
const poolRoot = keccakHex('e2e bitcoin pool root'), burnRoot = keccakHex('e2e burn root');
const pad = (h) => h.padEnd(Math.ceil(h.length / 64) * 64, '0');
const bytesArg = (h) => word(h.length / 2) + pad(h);
// the gate anchors a batch to a matured relay block that has stood 100 Ethereum blocks, and takes log entries 15 minutes old
await send(bobEoa, G, '0x' + selector('noteAnchor()'));
await rpc('anvil_mine', ['0x65']);
await send(bobEoa, G, '0x' + selector('noteAnchor()'));
await rpc('evm_increaseTime', [1000]);
await rpc('evm_mine', []);
const cutoff = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp) - 900n;
const logHash = await view(G, 'crossOutHashAt(uint256)', 2);
const reflection = [chainBinding, P.bridge.digest, keccakHex('e2e digest 1'), P.bridge.anchor, tipHash, 800_010n, poolRoot, burnRoot, 2n, logHash, cutoff]
  .map((x) => word(x)).join('');
const attest = '0x' + selector('attestReflection(bytes,bytes)') + word(64) + word(64 + 32 + reflection.length / 2) + bytesArg(reflection) + bytesArg('');
await send(bobEoa, G, attest);
assert.equal(await view(G, 'knownReflectionDigest()'), keccakHex('e2e digest 1'));
const mintTo = alice.reserveInner();
const burn1 = keccakHex('e2e bitcoin burn 1');
const mintPV = (units, fee, burnId = burn1) => word(32) + [1n, chainBinding, burnRoot, poolRoot, 160n].map(word).join('')
  + word(1) + [bridgeId, burnId, units, fee, mintTo.inner, noMemo, 0n].map(word).join(''); // no memo, and whoever submits is paid
const mintCall = (pv) => '0x' + selector('bridgeMint(bytes,bytes,bytes[])') + word(96) + word(96 + 32 + pv.length / 2) + word(96 + 32 + pv.length / 2 + 32)
  + bytesArg(pv) + bytesArg('') + word(1) + word(32) + word(0);
assert.ok(await reverts(bobEoa, G, mintCall(mintPV(1_600_000n, 0n, keccakHex('e2e bitcoin burn 2')))), 'a mint past the 1,500,000 units the gate holds is refused');
await alice.sync();
const aliceBefore6 = alice.balance(ETH), bobWeiBefore = await balanceOf(bobEoa);
const rm = await send(bobEoa, G, mintCall(mintPV(800_000n, 50_000n)));
await alice.sync();
assert.equal(alice.balance(ETH), aliceBefore6 + 800_000n, 'Alice\'s wallet finds the minted note by its deposit number');
assert.equal(await balanceOf(bobEoa), bobWeiBefore + 50_000n * UNIT - BigInt(rm.gasUsed) * BigInt(rm.effectiveGasPrice), 'the submitter is paid the fee the burner fixed');
assert.equal(await gateOwes(bridgeId), 1_500_000n - 850_000n);
assert.ok(await reverts(bobEoa, G, mintCall(mintPV(800_000n, 50_000n))), 'a burn mints once');
step('a stranger mints 800,000 units from a (mock) Bitcoin burn into Alice\'s private balance, once', `gas ${BigInt(rm.gasUsed)}`);

// the relay leaves the lane's last block and a `noteAnchor` sees it: the gate stays shut after the block is back, until another one.
// `asker` is Alice's wallet again, saying no at the confirmation: getting that far is the wallet finding the lane open
const asker = createPoolV2Wallet({ root: rootA, chainId, pool, deployBlock, rpc, relay, prove, store: memStore(), layout: 'bls', confirm: async () => false });
const ask = () => asker.crossOut({ gate: G, units: 100_000n, destKey: btcKey1, destProof: heldAt(btcPriv1) });
const relayAt = P.bridge.headers, tipWas = await view(relayAt, 'tip()');
const branch = '0x' + selector('fork(bytes32,uint256,uint256)') + word(await view(relayAt, 'at(uint256)', 5)) + word(60) + word(1);
const branchHead = await rpc('eth_call', [{ from: bobEoa, to: relayAt, data: branch }, 'latest']);
await send(bobEoa, relayAt, branch);
const moveTip = (h) => send(bobEoa, relayAt, '0x' + selector('setTip(bytes32)') + word(h));
const anchorNote = () => send(bobEoa, G, '0x' + selector('noteAnchor()'));
await assert.rejects(ask(), /Cancelled/, 'an open lane: the wallet gets as far as asking the person');
await moveTip(branchHead);
await assert.rejects(ask(), /no longer on its header relay's chain/);
await anchorNote();
await moveTip(tipWas);
await assert.rejects(ask(), /taking no cross-outs for now/, 'the block is back and the gate has not seen it there yet');
await anchorNote();
await assert.rejects(ask(), /Cancelled/);
step('a relay that left the lane\'s block and came back: the gate stays shut until a noteAnchor call, and the wallet tells the cases apart');

// 6. Recovery from keys alone: new wallets from the same roots, no stored state
const alice2 = make(rootA), bob2 = make(rootB);
await alice2.sync(); await bob2.sync();
assert.equal(alice2.balance(ETH), alice.balance(ETH));
assert.equal(bob2.balance(ETH), bob.balance(ETH));
assert.equal(alice2.nextDeposit(), 4, 'the scan finds every deposit number used on chain (her reserved refund number 2 never was; the mint took 3)');
assert.equal(bob2.nextDeposit(), bob.nextDeposit(), 'the claim note took Bob\'s deposit number 0');
assert.equal(bob2.notes(ETH).length, bob.notes(ETH).length);
step('Alice and Bob rebuilt from their roots alone find the same notes', `Alice ${alice2.balance(ETH)} units, Bob ${bob2.balance(ETH)} units`);

await globalThis.curve_bls12381?.terminate?.();
R.stop(); P.stop();
console.log(`pool-v2 wallet e2e: ${steps.length} steps passed`);
process.exit(0);
