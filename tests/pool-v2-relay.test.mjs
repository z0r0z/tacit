// Pool v2's relayer, the production code end to end against a real node with real DEV-key proofs: the API (worker/src/index.js on the Node
// harness) takes spends at /pool-v2/relay/*, the sender (fulfiller/pool-v2-relay.mjs) sends them from its own funded key, and the wallet
// (dapp/pool-v2/) quotes, proves, submits and follows its spends. What is checked:
//   info and quote come from the sender's terms; bad asks are refused (wrong chain, not a pool contract, an asset it takes no fee in);
//   a spend lands and the relayer is paid the quoted fee and pays the gas; the same calldata sent again is the same job (no second
//   transaction); a second spend of a note an open job spends is refused (409); a spend that would revert is refused before it is kept
//   (400); two spends queued together go out with consecutive nonces; a spend whose fee the gas outgrew before it was sent is refused by
//   the sender (its notes are freed in the wallet), and sent again it is refused by the API (402, with the fee it needs now).
//   (cd contracts/poolv2 && forge build) && dapp/circuits/pool-v2/build.sh && node tools/pool-v2/make-transact-fixture.mjs --reuse   # once
//   node tests/pool-v2-relay.test.mjs
import assert from 'node:assert/strict';
import * as snarkjs from 'snarkjs';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { makeRelay } from '../dapp/pool-v2/relay.js';
import { makeProver } from '../dapp/pool-v2/spend.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { startPool, startRelay, missing, WASM, ZKEY, UNIT } from './pool-v2-anvil.mjs';
import { gasOf, limitOf } from '../worker/src/pool-v2-relay.js';

if (missing().length) { console.log(`skip: ${missing().join(', ')} missing (see the header for the build steps)`); process.exit(0); }
const ETH = ASSET.ETH;
const P = await startPool({ port: Number(process.env.PORT || 18549) });
const R = await startRelay(P);
const { rpc, send, accounts, chainId, pool, escrow, deployBlock, balanceOf } = P;
const chain = String(chainId);
const steps = [];
const step = (name, extra = '') => { steps.push(name); console.log(`ok - ${name}${extra ? `  (${extra})` : ''}`); };

// every submission the wallets make is kept here, so the test can send the same bytes again
const submitted = [];
const fetchImpl = async (u, init) => {
  if (init?.method === 'POST' && u.endsWith('/submit')) submitted.push(JSON.parse(init.body));
  return fetch(u, init);
};
const relay = makeRelay({ api: R.api, chainId: Number(chainId), fetchImpl });
const prove = makeProver({ snarkjs, wasm: WASM, zkey: ZKEY, singleThread: true });
const rootA = new Uint8Array(32).fill(0xa1), rootB = new Uint8Array(32).fill(0xb0);
const make = (root) => createPoolV2Wallet({ root, chainId, pool, deployBlock, rpc, relay, prove, layout: 'bls' }); // the DEV verifier is the pool's verifier
const alice = make(rootA), bob = make(rootB);
const call = async (method, path, body) => {
  const r = await fetch(R.api + path, method === 'POST' ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  return [r.status, await r.json()];
};
const fast = { everyMs: 300, timeoutMs: 120_000 };
const receipt = (h) => rpc('eth_getTransactionReceipt', [h]);
const nonceOf = async (h) => Number(BigInt((await rpc('eth_getTransactionByHash', [h])).nonce));
const relayerStart = await balanceOf(R.relayer);
let paidGas = 0n, earned = 0n;
async function account(st, fee) {
  const r = await receipt(st.txHash);
  assert.ok(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice) <= fee * UNIT, 'a spend\'s gas never costs the relayer more than its fee');
  paidGas += BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
  earned += fee * UNIT;
  return r;
}

// 0. what anyone can ask without a proof
{
  const [s, info] = await call('GET', `/pool-v2/relay/info?chain=${chain}`);
  assert.equal(s, 200); assert.equal(info.ready, true); assert.equal(info.relayer, R.relayer);
  assert.deepEqual(info.assets, [String(ETH)]);
  const [qs, q] = await call('POST', '/pool-v2/relay/quote', { chainId: chain, to: pool, asset: String(ETH) });
  assert.equal(qs, 200); assert.equal(q.relayer, R.relayer); assert.ok(BigInt(q.fee) > 0n);
  const terms = R.sender.terms();
  const want = (k) => (limitOf(gasOf(terms, 'pool', k)) * BigInt(terms.gasPriceWei) * 12_500n + UNIT * 10_000n - 1n) / (UNIT * 10_000n);
  assert.equal(BigInt(q.fee), want(2), 'the fee is a two-note pool spend\'s gas limit at the quoted price, with 25% margin, rounded up');
  assert.deepEqual(q.fees, [0, 1, 2].map((k) => String(want(k))), 'and one for each shape');
  assert.equal((await call('POST', '/pool-v2/relay/quote', { chainId: chain, to: accounts[5], asset: String(ETH) }))[0], 400);
  assert.equal((await call('POST', '/pool-v2/relay/quote', { chainId: chain, to: pool, asset: '2' }))[0], 400);
  assert.equal((await call('POST', '/pool-v2/relay/submit', { chainId: '1', to: pool, data: '0x00' }))[0], 503, 'no relayer on mainnet here');
  assert.equal((await call('POST', '/pool-v2/relay/submit', { chainId: chain, to: pool, data: '0x1234' }))[0], 400);
  assert.equal((await call('GET', `/pool-v2/relay/status?chain=${chain}&id=${'ab'.repeat(32)}`))[0], 404);
  step('info, quote and bad asks', `quote ${q.fee} units for the pool at ${terms.gasPriceWei} wei per gas`);
}

// 1. Alice shields three notes of 0.05 ETH from her account
await alice.sync();
for (let i = 0; i < 3; i++) { const c = alice.shieldCall(ETH, 5_000_000n, UNIT); await send(accounts[1], c.to, c.data, c.value); }
await alice.sync();
assert.equal(alice.balance(ETH), 15_000_000n);

// 2. Alice sends Bob 1,000,000 units: proven, submitted, sent by the relayer's loop, landed
let t0 = Date.now();
const s1 = await alice.send({ to: bob.address, asset: ETH, units: 1_000_000n });
assert.equal(s1.state, 'queued');
const st1 = await s1.settled(fast);
assert.equal(st1.state, 'landed', JSON.stringify(st1));
await account(st1, s1.fee);
await alice.sync(); await bob.sync();
assert.equal(bob.balance(ETH), 1_000_000n);
assert.equal(alice.balance(ETH), 15_000_000n - 1_000_000n - s1.fee);
step('a private send lands through the API and the sender', `${Date.now() - t0} ms, fee ${s1.fee} units, tx ${st1.txHash.slice(0, 12)}…`);

// 3. the same calldata again is the same job: no second transaction
{
  const [s, j] = await call('POST', '/pool-v2/relay/submit', submitted[0]);
  assert.equal(s, 200); assert.equal(j.id, s1.id); assert.equal(j.state, 'landed'); assert.equal(j.txHash, st1.txHash);
  await R.tick();
  assert.equal(Number(BigInt(await rpc('eth_getTransactionCount', [R.relayer, 'latest']))), 1);
  step('the same spend submitted again is one job, sent once');
}

// 4. with the loop paused: Bob withdraws (queued); the same note spent again from a second copy of Bob's wallet is refused (409);
//    Alice withdraws too (queued); then the loop runs and both go out together on consecutive nonces
await R.pause();
const payee = '0x00000000000000000000000000000000000b0b03';
await rpc('anvil_mine', ['0x42']); await R.tick(); await R.tick();
const s3 = await bob.withdraw({ recipient: payee, asset: ETH, units: 300_000n });
assert.equal(s3.state, 'queued');
const bob2 = make(rootB);
await assert.rejects(bob2.withdraw({ recipient: payee, asset: ETH, units: 200_000n }), (e) => e.status === 409 && e.rejected === true);
const p4 = submitted.at(-1);
assert.equal(bob2.balance(ETH), 1_000_000n, 'a refused submission frees the notes it would have spent');
const s5 = await alice.withdraw({ recipient: payee, asset: ETH, units: 400_000n });
assert.equal(s5.state, 'queued');
const { sent } = await R.tick();
assert.equal(sent, 2);
R.resume();
const [st3, st5] = await Promise.all([s3.settled(fast), s5.settled(fast)]);
assert.equal(st3.state, 'landed'); assert.equal(st5.state, 'landed');
await account(st3, s3.fee); await account(st5, s5.fee);
assert.deepEqual([await nonceOf(st3.txHash), await nonceOf(st5.txHash)], [1, 2]);
assert.equal(await balanceOf(payee), 700_000n * UNIT);
step('a second spend of a note being sent is refused; two queued spends go out on nonces 1 and 2');

// 5. that refused spend sent now (its note is spent on chain): refused before it is kept
{
  const [s, j] = await call('POST', '/pool-v2/relay/submit', p4);
  assert.equal(s, 400); assert.match(j.error, /would fail/);
  step('a spend that would revert is refused, not queued', j.error);
}

// 6. a spend whose fee the gas outgrew before the sender took it: the sender refuses it (the wallet frees its notes), and the API
//    refuses the same bytes sent again, with the fee it needs now
await alice.sync();
const before6 = alice.balance(ETH);
await R.pause();
await rpc('anvil_mine', ['0x42']); await R.tick(); await R.tick();
const s6 = await alice.withdraw({ recipient: payee, asset: ETH, units: 100_000n });
assert.equal(s6.state, 'queued');
assert.equal(alice.balance(ETH) < before6, true, 'its notes are held while it is open');
await rpc('anvil_setNextBlockBaseFeePerGas', ['0x' + (200n * 10n ** 9n).toString(16)]);
await rpc('evm_mine', []);
await R.tick();
const st6 = await s6.settled(fast);
assert.equal(st6.state, 'refused'); assert.ok(BigInt(st6.needFee) > s6.fee);
assert.equal(alice.balance(ETH), before6, 'a refused spend frees its notes');
{
  const [s, j] = await call('POST', '/pool-v2/relay/submit', submitted.at(-1));
  assert.equal(s, 402); assert.ok(BigInt(j.needFee) > s6.fee);
}
step('a spend the gas outgrew is refused by the sender, then by the API (402)', `fee ${s6.fee}, needs ${st6.needFee} units now`);

// 7. the relayer's books: three transactions, paid the fees, paid the gas
assert.equal(Number(BigInt(await rpc('eth_getTransactionCount', [R.relayer, 'latest']))), 3);
assert.equal(await balanceOf(R.relayer), relayerStart + earned - paidGas);
step('the relayer sent three transactions, was paid each fee and paid each gas', `${earned - paidGas} wei net`);

await globalThis.curve_bls12381?.terminate?.();
R.stop(); P.stop();
console.log(`pool-v2 relay: ${steps.length} steps passed`);
process.exit(0);
