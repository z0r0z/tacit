// The standalone private-ETH wallet (dapp/evm-pool/tacit-evm-pool-wallet.js, built from build/entry-evm-pool-wallet.mjs) hands
// what a caller gives it on to the wallet core: an action's maxFee, quote(gas), and partial. The core's own behaviour is tested in
// tests/evm-pool-wallet-rpc.test.mjs and tests/evm-pool-wallet-points.test.mjs; this holds the built file to the wrapper's contract, so a bundle built before a change
// to either one fails here.
//   node tests/evm-pool-bundle-wrapper.test.mjs

import assert from 'node:assert/strict';
import { evmPoolKeys, sealNote } from '../dapp/evm-pool-wallet.js';
import { makeEvmPoolZk, poolAsset } from '../dapp/evm-pool-zk.js';
import { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } from 'poseidon-lite';
import { keccak_256 } from '@noble/hashes/sha3';

const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', RELAYER = '0x7c9f8aE4e48Cbb2727F95b6477a1cf92bCFc43D0';
const FEE = 5_000_000_000_000n, TOO_LOW = FEE - 1n;
const asked = [];

// A chain with nothing in it and a relayer that quotes FEE for anything.
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.startsWith('https://rpc.test')) {
    const body = JSON.parse(init.body);
    const one = (x) => ({ jsonrpc: '2.0', id: x.id, result: { eth_chainId: '0x1', eth_blockNumber: '0x64', eth_getLogs: [], eth_getCode: '0x' }[x.method] ?? '0x0' });
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { 'content-type': 'application/json' } });
  }
  asked.push(url.replace('https://k.test', ''));
  return new Response(JSON.stringify({ chainId: 1, pool: POOL, relayer: RELAYER, fee: FEE.toString() }), { headers: { 'content-type': 'application/json' } });
};

const { makeEvmPoolWallet } = await import(new URL('../dapp/evm-pool/tacit-evm-pool-wallet.js', import.meta.url));
const w = await makeEvmPoolWallet({ chainId: 1, identityKey: '05'.repeat(32), relay: 'https://k.test', rpc: 'https://rpc.test', confirmations: 0 });

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const moved = (e) => e.feeMoved === FEE && /fee went up/.test(e.message);

await check('quote() is the plain quote and quote(gas) is priced for a spend that burns that gas', async () => {
  await w.quote();
  await w.quote(700_000);
  assert.deepEqual(asked.filter((u) => u.startsWith('/quote')), ['/quote', '/quote?gas=700000']);
});

await check('a relayed send, withdrawal and move to V1 are refused above maxFee, with the fee that moved', async () => {
  await assert.rejects(() => w.send(w.address, 10n ** 12n, { via: 'relay', maxFee: TOO_LOW }), moved);
  await assert.rejects(() => w.withdraw('0x' + '22'.repeat(20), 10n ** 12n, { via: 'relay', maxFee: TOO_LOW }), moved);
  await assert.rejects(() => w.toV1(10n ** 12n, '0x' + '11'.repeat(32), { via: 'relay', maxFee: TOO_LOW }), moved);
});

await check('a bridge out is refused above maxFee, priced for its own gas', async () => {
  await assert.rejects(() => w.bridgeOut(8453, 10n ** 12n, { maxFee: TOO_LOW }), moved);
  assert.ok(asked.some((u) => /^\/quote\?gas=\d+$/.test(u) && u !== '/quote?gas=700000'), 'its quote is priced for the bridge call');
});

await check('without maxFee the same spends are not refused for their fee', async () => {
  // Nothing in the pool, so they stop at the balance, after the quote, and not at the fee.
  await assert.rejects(() => w.send(w.address, 10n ** 12n, { via: 'relay' }), (e) => e.feeMoved === undefined && /not enough in the pool/.test(e.message));
});

await check('depositTo() takes the payee and the amount, and goes on to prove the deposit', async () => {
  const payee = (await makeEvmPoolWallet({ chainId: 1, identityKey: '06'.repeat(32), rpc: 'https://rpc.test', confirmations: 0 })).address;
  const steps = [];
  await assert.rejects(() => w.depositTo('bp1nope', 10n ** 12n), /malformed address/);
  await assert.rejects(() => w.depositTo(payee, 0n), /enter an amount/);
  // No proving files here, so a good call stops at the prover.
  await assert.rejects(() => w.depositTo(payee, 10n ** 12n, { onStep: (m) => steps.push(m) }), /proving files are not set/);
  assert.deepEqual(steps, ['proving on this device']);
});

// A pool of six transactions, one a block, with a catch-up point after the fourth: the wallet's notes are 100 at block 2 (before the
// point) and 7 at block 5 (after it). `down` makes the node refuse logs from before the point.
function pointedPool(identityKey) {
  const P = { 2: poseidon2, 3: poseidon3, 4: poseidon4, 5: poseidon5, 7: poseidon7 };
  const zk = makeEvmPoolZk({ poseidon: (xs) => P[xs.length](xs) }), tree = zk.incTree();
  const keys = evmPoolKeys(zk, identityKey), asset = poolAsset({ chainId: 8453n, pool: POOL, token: '0x' + '00'.repeat(20) });
  const word = (x) => BigInt(x).toString(16).padStart(64, '0');
  const topic = (sig) => '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig))).toString('hex'), sel = (sig) => topic(sig).slice(2, 10);
  const transact = topic('Transact(bytes32,bytes32,bytes32,bytes32,uint256,bytes32,address,int256,address,uint256,bytes,bytes)');
  const logs = [], sizeOf = new Map(), sizeAt = [0], asked = [], LAST = 6, AT = 4;
  let point = null;
  for (let block = 1; block <= LAST; block++) {
    const value = { 2: 100n, 5: 7n }[block], o = value && sealNote(zk, { to: { V: keys.V, A: keys.A, N: keys.N }, value, asset });
    const leaves = [o ? o.leaf : BigInt(block), 5n], memo = o ? Buffer.from(o.memo).toString('hex') : '', first = tree.size;
    const body = word(memo.length / 2) + memo.padEnd(Math.ceil(memo.length / 64) * 64, '0');
    tree.append(leaves); sizeOf.set(tree.root, tree.size); sizeAt.push(tree.size);
    if (block === AT) point = { size: tree.size, words: [block, 0, ...tree.toJSON().filled] };
    logs.push({ address: POOL, blockNumber: '0x' + block.toString(16), transactionHash: '0x' + word(block), logIndex: '0x0', topics: [transact, '0x' + word(0), '0x' + word(0)],
      data: '0x' + [...leaves, first, 0, 0, 0, 0, 0, 320, 320 + body.length / 2].map(word).join('') + body + word(0) });
  }
  const node = {
    asked, down: false, size: tree.size, point: { size: point.size, block: AT },
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return '0x2105';
      if (method === 'eth_blockNumber') return '0x' + LAST.toString(16);
      if (method === 'eth_getLogs') {
        const from = Number(params[0].fromBlock), to = Number(params[0].toBlock);
        asked.push(from);
        if (node.down && from <= AT) throw new Error('no such history');
        return logs.filter((l) => Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
      }
      if (method !== 'eth_call') return '0x0';
      const data = params[0].data.slice(2), is = (sig) => data.startsWith(sel(sig));
      if (is('latest()')) return '0x' + word(point.size);
      if (is('pointAt(uint256)')) return '0x' + point.words.map(word).join('');
      if (is('nextIndex()')) return '0x' + word(sizeAt[params[1] === 'latest' ? LAST : Number(params[1])]);
      return '0x' + word(sizeOf.get(BigInt('0x' + data.slice(-64))) ?? 0);
    },
  };
  return node;
}
const viewKey = new Uint8Array(32).fill(21);
const openPointed = (provider, extra) => makeEvmPoolWallet({ chainId: 8453, provider, identityKey: viewKey, deployBlock: 1, confirmations: 0, ...extra });

await check('without partial, sync() reads from the first block and returns the whole balance', async () => {
  const node = pointedPool(viewKey), v = await openPointed(node);
  const s = await v.sync();
  assert.equal(s.balance, 107n);
  assert.equal(s.behind, null);
  assert.equal(Math.min(...node.asked), 1);
});

await check('with partial, sync() starts at the newest catch-up point and backfill() brings the notes before it', async () => {
  const node = pointedPool(viewKey), v = await openPointed(node, { partial: true });
  const s = await v.sync();
  assert.equal(s.balance, 7n, 'only the note after the point');
  assert.deepEqual(s.behind, node.point);
  assert.equal(s.leaves, node.size);
  assert.equal(Math.min(...node.asked), node.point.block + 1, 'nothing before the point is read for it');
  const whole = await v.backfill();
  assert.equal(whole.balance, 107n);
  assert.equal(whole.behind, null);
  assert.equal(v.balance(), 107n, 'balance() is the one backfill() read');
});

await check('a backfill() that cannot read the older history leaves `behind` set, and a later one finishes', async () => {
  const node = pointedPool(viewKey), v = await openPointed(node, { partial: true });
  await v.sync();
  node.down = true;
  const s = await v.backfill();
  assert.equal(s.balance, 7n);
  assert.deepEqual(s.behind, node.point);
  node.down = false;
  assert.equal((await v.backfill()).balance, 107n);
});

console.log(`\n${n} checks passed`);
