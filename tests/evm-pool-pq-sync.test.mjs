// A wallet with a post-quantum root (keys.pq) finds, on a pool with a real tree, the notes tacit.wei seals against a quantum computer (a hybrid memo
// paid to it, a self-form note of its own) beside a classical one, and can spend them: the proof's input is built from the note's keys. Without the
// root the same wallet sees only the classical note, and its saved state is kept under another name.
//   node tests/evm-pool-pq-sync.test.mjs
import assert from 'node:assert/strict';
import { makeEvmPoolWallet, evmPoolKeys, sealNote, sealSelf, sealHybrid, pqTag, REFUND_BASE, openNote, paymentKey, pqReceiveKeys } from '../dapp/evm-pool-wallet.js';
import { receiveBoxAddress, receiveRho, receiveKeys } from '../dapp/evm-pool-gateway.js';
import { createHmac } from 'node:crypto';
import { makeEvmPoolZk, poolAsset, publicSignals } from '../dapp/evm-pool-zk.js';
import { pqKeys, encaps, kemHash } from '../dapp/evm-pool-pq.js';
import { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } from 'poseidon-lite';
import { keccak_256 } from '@noble/hashes/sha3';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 };
const zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) });
const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', ROUTER = '0x0000006C96Afa6f1cD4DF8FE19bc0d8B6A6Cd7B5';
const topic = (sig) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig))).toString('hex');
const T_TRANSACT = topic('Transact(bytes32,bytes32,bytes32,bytes32,uint256,bytes32,address,int256,address,uint256,bytes,bytes)');
const w64 = (x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0');
const asset = poolAsset({ chainId: 1n, pool: POOL, token: '0x0000000000000000000000000000000000000000' });
const E = 10n ** 16n;

// A pool whose tree is real: each transaction is one block, its leaves go into the tree and its Transact into the logs.
function fakePool() {
  const tree = zk.incTree(), sizeOf = new Map([[tree.root, 0]]), logs = [];
  let block = 0;
  return {
    get tip() { return block; }, get root() { return tree.root; }, get size() { return tree.size; }, push: (l) => logs.push(l),
    transact({ out, memo = [null, null] }) {
      block++;
      const firstIndex = tree.size, [o0, o1] = out, tx = '0x' + w64(block);
      tree.append(out.map(BigInt)); sizeOf.set(tree.root, tree.size);
      const m = memo.map((x) => Buffer.from(x ?? []).toString('hex')), pad = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64);
      const body0 = w64(m[0].length / 2) + pad(m[0]);
      logs.push({ address: POOL, blockNumber: '0x' + block.toString(16), transactionHash: tx, logIndex: '0x0', topics: [T_TRANSACT, '0x' + w64(0), '0x' + w64(0)],
        data: '0x' + [o0, o1, firstIndex, 0, 0, 0, 0, 0, 320, 320 + body0.length / 2].map(w64).join('') + body0 + w64(m[1].length / 2) + pad(m[1]) });
      return tx;
    },
    node: async (m, p) => {
      if (m === 'eth_blockNumber') return '0x' + block.toString(16);
      if (m === 'eth_getLogs') {
        const f = p[0], at = [f.address].flat().map((a) => a.toLowerCase()), t0 = [f.topics?.[0] ?? []].flat().map((t) => t.toLowerCase());
        return logs.filter((l) => at.includes(l.address.toLowerCase()) && (!t0.length || t0.includes(l.topics[0])) && Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Number(f.toBlock));
      }
      if (m === 'eth_call') return '0x' + w64(sizeOf.get(BigInt('0x' + p[0].data.slice(-64))) ?? 0);
      if (m === 'eth_getTransactionReceipt') { const l = logs.filter((x) => x.transactionHash === p[0]); return l.length ? { status: '0x1', logs: l } : null; }
      return '0x0';
    },
  };
}


const mem = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), keys: () => [...m.keys()] }; };
const walletOn = (pool, keys, store = null, prove = null) => makeEvmPoolWallet({ zk, keys, keeper: null, store, feed: false, prove, chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: pool.node, deployBlock: 1, confirmations: 0, logChunk: 50000 } });

const me = evmPoolKeys(zk, new Uint8Array(32).fill(7)); me.pq = pqKeys(new Uint8Array(32).fill(8));
const plain = { ...me, pq: undefined };
const other = evmPoolKeys(zk, new Uint8Array(32).fill(3)); other.pq = pqKeys(new Uint8Array(32).fill(4));
const pool = fakePool();
const classical = sealNote(zk, { to: me, value: 1n * E, asset });
const hybrid = sealHybrid(zk, { to: me, ek: me.pq.ek, value: 2n * E, asset, encaps });            // paid by someone with no root
const self = sealSelf(zk, { keys: me, value: 4n * E, asset });
const theirs = sealHybrid(zk, { to: other, ek: other.pq.ek, value: 8n * E, asset, encaps });
const dummy = sealHybrid(zk, { to: evmPoolKeys(zk, new Uint8Array(32).fill(5)), ek: other.pq.ek, value: 0n, asset, encaps });
pool.transact({ out: [classical.leaf, self.leaf], memo: [classical.memo, self.memo] });
pool.transact({ out: [hybrid.leaf, theirs.leaf], memo: [hybrid.memo, theirs.memo] });
pool.transact({ out: [dummy.leaf, 0n], memo: [dummy.memo, null] });

await check('with the root, the classical, hybrid and self-form notes are all in the balance; another person\'s hybrid note is not', async () => {
  const W = walletOn(pool, me);
  const s = await W.sync();
  assert.equal(s.balance, 7n * E);
  assert.deepEqual(W.notes().map((x) => BigInt(x.v)).sort(), [1n * E, 2n * E, 4n * E]);
});
await check('without the root the same key sees only the classical note', async () => {
  const s = await walletOn(pool, plain).sync();
  assert.equal(s.balance, 1n * E);
});
await check('the state with a root is kept under its own name, the plain one under the name it always had', async () => {
  const store = mem();
  await walletOn(pool, me, store).sync(); await walletOn(pool, plain, store).sync();
  const names = store.keys().filter((k) => k.startsWith('tacit-evm-pool-v1:'));
  assert.ok(names.some((k) => k.endsWith(pqTag(me))) && names.some((k) => k.endsWith(me.address)), names.join(', '));
});
await check('a hybrid-memo note and a self-form note are spent like any other: the proof\'s input carries their keys and paths', async () => {
  let input = null;
  const W = walletOn(pool, me, null, async (i) => { input = i; return { proof: { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] }, publicSignals: publicSignals(i) }; });
  W.connect({ address: '0x' + '11'.repeat(20), send: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  await W.sync();
  await W.withdraw({ to: '0x' + '22'.repeat(20), amount: 6n * E, via: 'self' }).catch(() => {});
  assert.ok(input, 'a proof was asked for');
  const spent = input.inV.map(BigInt);
  assert.ok(spent.includes(2n * E) && spent.includes(4n * E), `the two post-quantum notes are the inputs (${spent})`);
  const nk = input.inNk.map(BigInt), owned = W.notes().filter((x) => [2n * E, 4n * E].includes(BigInt(x.v)));
  for (const o of owned) assert.ok(nk.includes(BigInt(o.nk)), 'each input\'s nullifier key is the note\'s own, from its 33-byte secret');
});

// A box paid and swept by the relay: the pool's Transact (the note, no memo) and the router's Received in one block.
const T_RECEIVED = topic('Received(address,uint256,uint256,uint256,uint256,uint256)');
const pqBox = (keys, i) => { const s = Buffer.concat([Buffer.from([5]), createHmac('sha256', Buffer.from(keys.pq.box)).update(Buffer.from(w64(i), 'hex')).digest()]); return zk.ownedKeys(keys.zkWallet, new Uint8Array(s)).npk; };
function sweep(pool, npk, value, n = 1n) {
  const box = receiveBoxAddress(npk, 25, ROUTER), rho = receiveRho(box, n), leaf = zk.leafOf(asset, value, npk, rho), index = pool.size;
  const tx = pool.transact({ out: [leaf, 0n] });
  pool.push({ address: ROUTER, blockNumber: '0x' + pool.tip.toString(16), transactionHash: tx, logIndex: '0x1', topics: [T_RECEIVED, '0x' + w64(BigInt(box)), '0x' + w64(n)], data: '0x' + [index, value, rho, 0].map(w64).join('') });
  return box;
}

await check('a payment into a box of the root\'s (the deposit address tacit.wei shows once it has the words, and a refund in its own range) is in the balance; without the root it is not', async () => {
  const p2 = fakePool();
  p2.transact({ out: [classical.leaf, self.leaf], memo: [classical.memo, self.memo] });
  sweep(p2, pqBox(me, 0), 3n * E);
  sweep(p2, pqBox(me, REFUND_BASE), 5n * E);
  sweep(p2, receiveKeys(zk, me.zkWallet, REFUND_BASE).npk, 6n * E);            // a classical refund in tacit.wei's range
  sweep(p2, pqBox(other, 0), 9n * E);                                          // someone else's
  const W = walletOn(p2, me);
  assert.equal((await W.sync()).balance, (1n + 4n + 3n + 5n + 6n) * E);
  const plainW = walletOn(p2, plain);
  assert.equal((await plainW.sync()).balance, (1n + 6n) * E, 'without the root: the classical note and the classical refund');
});
await check('a note from a box of the root\'s is spent with its own keys', async () => {
  const p3 = fakePool();
  sweep(p3, pqBox(me, 0), 3n * E);
  let input = null;
  const W = walletOn(p3, me, null, async (i) => { input = i; return { proof: { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] }, publicSignals: publicSignals(i) }; });
  W.connect({ address: '0x' + '11'.repeat(20), send: async () => { throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  await W.sync();
  const [note] = W.notes();
  assert.ok(note.s && note.kind === 'receive', 'it keeps its secret, as tacit.wei stores it');
  await W.withdraw({ to: '0x' + '22'.repeat(20), amount: 2n * E, via: 'self' }).catch(() => {});
  assert.ok(input && input.inNk.map(BigInt).includes(BigInt(note.nk)));
});

// Sends from a wallet holding the hybrid, self and classical notes above: the signer keeps the pool call it is asked to send (and refuses it, so nothing
// lands), and the memos are read out of that call: the pool's transact(…, bytes memo0, bytes memo1), its last two dynamic arguments.
const memosOf = (data) => {
  const h = data.replace(/^0x/, '').slice(8), w = (i) => BigInt('0x' + h.slice(64 * i, 64 * i + 64)), words = h.length / 64;
  const out = [];
  for (let i = 0; i < words - 1 && out.length < 2; i++) {      // the two memos: a length word followed by exactly that many bytes, at the end of the call
    const len = Number(w(i));
    if ((len === 65 || len === 1153) && 64 * (i + 1) + len * 2 <= h.length) { out.push(Buffer.from(h.slice(64 * (i + 1), 64 * (i + 1) + len * 2), 'hex')); i += Math.ceil(len / 32); }
  }
  return out;
};
async function sendFrom(keys, to, amount, extra = {}) {
  const sent = [], leaves = [];
  const W = walletOn(pool, keys, null, async (i) => (leaves.push(i.outLeaf), { proof: { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] }, publicSignals: publicSignals(i) }));
  W.connect({ address: '0x' + '11'.repeat(20), send: async (c) => { sent.push(c); throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  await W.sync();
  const err = await W.send({ to, amount, via: 'self', ...extra }).then(() => null, (e) => e);
  return { err, data: sent[0]?.data || null, leaves: (leaves[0] || []).map(BigInt) };
}
const otherPq = { kemHash: other.pq.hash, ek: other.pq.ek, encaps, kemHashOf: kemHash };

await check('a payment to an address whose post-quantum key is known: both memos are hybrid, the payee opens one, the sender opens the change with its root', async () => {
  const { data, leaves } = await sendFrom(me, other.address, 1n * E, { pq: otherPq });
  const ms = memosOf(data);
  assert.deepEqual(ms.map((m) => m.length), [1153, 1153]);
  const pay = openNote(zk, other, { memo: ms[0], leaf: leaves[0], asset }), change = openNote(zk, me, { memo: ms[1], leaf: leaves[1], asset });
  assert.equal(pay?.v, 1n * E, 'the payee opens the payment');
  assert.ok(change !== null, 'the sender opens its change (here 0: the 1 ETH note paid it exactly)');
  assert.equal(openNote(zk, { ...other, pq: undefined }, { memo: ms[0], leaf: leaves[0], asset }), null, 'not without the payee\'s root');
  assert.equal(openNote(zk, me, { memo: ms[0], leaf: leaves[0], asset }), null, 'the payment is not the sender\'s');
});
await check('the payee\'s address names a key this page does not have: nothing is sent, unless the person says to send an ordinary memo', async () => {
  const r = await sendFrom(me, other.address, 1n * E, { pq: { kemHash: other.pq.hash, ek: null, encaps, kemHashOf: kemHash } });
  assert.ok(r.err?.pqPlain && !r.data, 'refused before anything was asked of the wallet');
  const p = await sendFrom(me, other.address, 1n * E, { pq: { kemHash: other.pq.hash, ek: null, encaps, kemHashOf: kemHash }, plain: true });
  assert.deepEqual(memosOf(p.data).map((m) => m.length), [65, 65], 'an ordinary memo to them, the change in the self form');
});
await check('a key that is not the one the address names is not used', async () => {
  const r = await sendFrom(me, other.address, 1n * E, { pq: { kemHash: other.pq.hash, ek: me.pq.ek, encaps, kemHashOf: kemHash } });
  assert.ok(r.err?.pqPlain, 'treated as unknown');
});
await check('a payment to a classical address: an ordinary memo to them, the change in the self form; without a root both are classical', async () => {
  const c = evmPoolKeys(zk, new Uint8Array(32).fill(6));
  const withRoot = memosOf((await sendFrom(me, c.address, 1n * E)).data);
  assert.deepEqual(withRoot.map((m) => m.length), [65, 65]);
  const plainMemos = memosOf((await sendFrom(plain, c.address, 5n * 10n ** 15n)).data);
  assert.deepEqual(plainMemos.map((m) => m.length), [65, 65]);
});
await check('with hybrid memos switched off (the registry\'s bit 7), a payee with a known key is refused unless an ordinary memo is asked for', async () => {
  const W = makeEvmPoolWallet({ zk, keys: me, keeper: null, store: null, feed: false, prove: async (i) => ({ proof: { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] }, publicSignals: publicSignals(i) }),
    chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: pool.node, deployBlock: 1, confirmations: 0, logChunk: 50000, pqWrite: () => false } });
  let data = null;
  W.connect({ address: '0x' + '11'.repeat(20), send: async (c) => { data = c.data; throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); } });
  await W.sync();
  const e = await W.send({ to: other.address, amount: 1n * E, via: 'self', pq: otherPq }).then(() => null, (x) => x);
  assert.ok(e?.pqPlain && !data);
  await W.send({ to: other.address, amount: 1n * E, via: 'self', pq: otherPq, plain: true }).catch(() => {});
  assert.deepEqual(memosOf(data).map((m) => m.length), [65, 65]);
});
await check('a spend\'s one-time keys come from the root when there is one (so the key in the address does not lead to them), and from the view key without', () => {
  const a = paymentKey(me, { chainId: 1, nf: 5n, k: 0 }), b = paymentKey(plain, { chainId: 1, nf: 5n, k: 0 });
  assert.notEqual(a, b);
  assert.equal(a, paymentKey({ ...plain, pq: me.pq }, { chainId: 1, nf: 5n, k: 0 }));
});

await check('with a root the deposit address and the boxes given out are the root\'s, as tacit.wei shows them; the classical ones are still there to ask for', async () => {
  const W = walletOn(pool, me), P0 = walletOn(pool, plain);
  assert.equal(W.receiveBox.toLowerCase(), receiveBoxAddress(pqBox(me, 0), 25, ROUTER).toLowerCase());
  assert.equal(W.receiveBoxAt(3).toLowerCase(), receiveBoxAddress(pqBox(me, 3), 25, ROUTER).toLowerCase());
  assert.equal(W.receiveBoxAt(0, true).toLowerCase(), P0.receiveBox.toLowerCase());
  for (const i of [0, 1, 7, REFUND_BASE]) assert.equal(pqReceiveKeys(zk, me, i).npk, pqBox(me, i), `the exported derivation is the wallet's (box ${i})`);
  assert.notEqual(W.receiveBox.toLowerCase(), P0.receiveBox.toLowerCase());
});

await check('a root kept for reading only (write false): its notes are found, but notes are written and boxes given out as without it', async () => {
  const ro = { ...me, pq: { ...me.pq, write: false } };
  const s0 = await walletOn(pool, ro).sync();
  assert.equal(s0.balance, 7n * E, 'the hybrid and self-form notes are read');
  const W = walletOn(pool, ro), P0 = walletOn(pool, plain);
  assert.equal(W.receiveBox.toLowerCase(), P0.receiveBox.toLowerCase(), 'the classical deposit address is given out');
  assert.equal(paymentKey(ro, { chainId: 1, nf: 5n, k: 0 }), paymentKey(plain, { chainId: 1, nf: 5n, k: 0 }), 'one-time keys from the view key');
  const c = evmPoolKeys(zk, new Uint8Array(32).fill(6));
  const { data, leaves } = await sendFrom(ro, c.address, 1n * E);
  const ms = memosOf(data);
  assert.deepEqual(ms.map((m) => m.length), [65, 65]);
  const change = ms.map((m, i) => openNote(zk, plain, { memo: m, leaf: leaves[i], asset })).find(Boolean);
  assert.ok(change !== undefined && change !== null, 'the change opens without the root: written as before');
});

console.log(`${n} checks passed`);
