// A deposit box's refund (dapp/swap/later.js into-pool paths) goes to one fixed receive box per pool wallet, INTO_REFUND_INDEX: a wallet restored from
// its seed alone watches it, however many deposit boxes were made and never refunded, and taking it moves no sequential refund index.
//   node tests/evm-pool-into-refund.test.mjs
import assert from 'node:assert/strict';
import { makeEvmPoolWallet, evmPoolKeys, INTO_REFUND_INDEX, REFUND_BASE } from '../dapp/evm-pool-wallet.js';
import { poolAsset, makeEvmPoolZk } from '../dapp/evm-pool-zk.js';
import { receiveKeys, receiveBoxAddress, RECEIVE_FEE_BPS } from '../dapp/evm-pool-gateway.js';
import { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } from 'poseidon-lite';
import { keccak_256 } from '@noble/hashes/sha3';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 };
const zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) });
const POOLF = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', ROUTERF = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5';
const ASSETF = poolAsset({ chainId: 8453n, pool: POOLF, token: '0x0000000000000000000000000000000000000000' });
const topic = (sig) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig))).toString('hex');
const T_TRANSACT = topic('Transact(bytes32,bytes32,bytes32,bytes32,uint256,bytes32,address,int256,address,uint256,bytes,bytes)');
const T_RECEIVED = topic('Received(address,uint256,uint256,uint256,uint256,uint256)');
const w64 = (x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0');
// A pool kept as chain logs, one sweep of a receive box a block (its Transact and the router's Received).
function fakePool() {
  const tree = zk.incTree(), sizeOf = new Map([[tree.root, 0]]), logs = [];
  let block = 0;
  return {
    logs, sizeOf, get tip() { return block; }, set tip(b) { block = b; },
    sweep(keys, i, value, rho = 77n) {
      const { npk } = receiveKeys(zk, keys.zkWallet, i), box = receiveBoxAddress(npk, RECEIVE_FEE_BPS, ROUTERF);
      block++;
      const firstIndex = tree.size, leaf = zk.leafOf(ASSETF, value, npk, rho), tx = '0x' + w64(block);
      tree.append([leaf, 0n]); sizeOf.set(tree.root, tree.size);
      const body0 = w64(0);
      logs.push({ address: POOLF, blockNumber: '0x' + block.toString(16), transactionHash: tx, logIndex: '0x0', topics: [T_TRANSACT, '0x' + w64(0), '0x' + w64(0)],
        data: '0x' + [leaf, 0, firstIndex, 0, 0, 0, 0, 0, 320, 320 + body0.length / 2].map(w64).join('') + body0 + w64(0) });
      logs.push({ address: ROUTERF, blockNumber: '0x' + block.toString(16), transactionHash: tx, logIndex: '0x1', topics: [T_RECEIVED, '0x' + w64(BigInt(box)), '0x' + w64(0)],
        data: '0x' + [firstIndex, value, rho, 3].map(w64).join('') });
    },
  };
}
const nodeOf = (pool) => async (m, p) => {
  if (m === 'eth_blockNumber') return '0x' + pool.tip.toString(16);
  if (m === 'eth_getLogs') {
    const f = p[0], at = [f.address].flat().map((a) => a.toLowerCase()), t0 = [f.topics?.[0] ?? []].flat().map((t) => t.toLowerCase());
    return pool.logs.filter((l) => at.includes(l.address.toLowerCase()) && (!t0.length || t0.includes(l.topics[0]))
      && Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Number(f.toBlock));
  }
  if (m === 'eth_call') return '0x' + w64(pool.sizeOf.get(BigInt('0x' + p[0].data.slice(-64))) ?? 0);
  if (m === 'eth_getTransactionReceipt') { const l = pool.logs.filter((x) => x.transactionHash === p[0]); return l.length ? { status: '0x1', logs: l } : null; }
  return '0x0';
};
const walletOn = (pool, keys) => makeEvmPoolWallet({ zk, keys, prove: null, store: null, chain: { chainId: 8453, pool: POOLF, router: ROUTERF, rpc: nodeOf(pool), deployBlock: 1, confirmations: 0 } });

await check('the refund box is the fixed index\'s, the same every time, outside both sequential ranges', async () => {
  const keys = evmPoolKeys(zk, new Uint8Array(32).fill(12)), w = walletOn(fakePool(), keys);
  assert.ok(INTO_REFUND_INDEX > REFUND_BASE + 1000);
  const a = await w.intoRefundBox();
  assert.equal(a, receiveBoxAddress(receiveKeys(zk, keys.zkWallet, INTO_REFUND_INDEX).npk, RECEIVE_FEE_BPS, ROUTERF));
  for (let i = 0; i < 30; i++) assert.equal(await w.intoRefundBox(), a);
  assert.equal(w.watchThrough(21), true, 'thirty deposit-box refunds moved no sequential index: box 21 still lies past what is watched');
});

await check('a refund paid to it is found by a wallet restored from its seed alone, and moves no window', async () => {
  const keys = evmPoolKeys(zk, new Uint8Array(32).fill(13)), pool = fakePool();
  pool.sweep(keys, INTO_REFUND_INDEX, 4321n);
  pool.sweep(keys, INTO_REFUND_INDEX, 1000n, 78n);
  pool.tip += 5;
  const w = walletOn(pool, keys), s = await w.sync();
  assert.equal(s.notes, 2);
  assert.equal(s.balance, 5321n);
  assert.equal(w.watchThrough(21), true, 'the sequential window is where it was');
});

console.log(`${n} passed`);
