// A relay whose own rules refuse a spend (12-06 on mainnet: an outside relay quoted a one-time withdrawal, then answered 403 "only one-call canonical bridge
// intents are accepted"): the wallet hands the spend to the next relay, which lands it, and leaves the refusing relay out of that kind of spend's quotes for a
// day, so the next one does not prove for it again. A fake pool with a real tree (as tests/evm-pool-wallet-ahead.test.mjs) and two fake relays.
//   node tests/evm-pool-relay-ruled.test.mjs
import assert from 'node:assert/strict';
import { makeEvmPoolWallet, evmPoolKeys } from '../dapp/evm-pool-wallet.js';
import { makeEvmPoolZk, publicSignals } from '../dapp/evm-pool-zk.js';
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
const bytes = (h) => Buffer.from(String(h ?? '').replace(/^0x/, ''), 'hex');
const PROOF = { pi_a: ['1', '2', '1'], pi_b: [['3', '4'], ['5', '6'], ['1', '0']], pi_c: ['7', '8', '1'] };
const E16 = 10n ** 16n;

function fakePool() {
  const tree = zk.incTree(), sizeOf = new Map([[tree.root, 0]]), logs = [];
  let block = 0;
  return {
    get root() { return tree.root; }, get size() { return tree.size; },
    transact({ out, memo = [null, null], nf = [0n, 0n] }) {
      block++;
      const firstIndex = tree.size, [o0, o1] = out, tx = '0x' + w64(block);
      tree.append(out.map(BigInt)); sizeOf.set(tree.root, tree.size);
      const m = memo.map((x) => Buffer.from(x ?? []).toString('hex')), pad = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64);
      const body0 = w64(m[0].length / 2) + pad(m[0]);
      logs.push({ address: POOL, blockNumber: '0x' + block.toString(16), transactionHash: tx, logIndex: '0x0', topics: [T_TRANSACT, '0x' + w64(nf[0]), '0x' + w64(nf[1])],
        data: '0x' + [o0, o1, firstIndex, 0, 0, 0, 0, 0, 320, 320 + body0.length / 2].map(w64).join('') + body0 + w64(m[1].length / 2) + pad(m[1]) });
      return tx;
    },
    node: async (m, p) => {
      if (m === 'eth_blockNumber') return '0x' + block.toString(16);
      if (m === 'eth_getLogs') {
        const f = p[0], at = [f.address].flat().map((a) => a.toLowerCase()), t0 = [f.topics?.[0] ?? []].flat().map((t) => t.toLowerCase());
        return logs.filter((l) => at.includes(l.address.toLowerCase()) && (!t0.length || t0.includes(l.topics[0])) && Number(l.blockNumber) >= Number(f.fromBlock) && Number(l.blockNumber) <= Number(f.toBlock));
      }
      if (m === 'eth_call') return p[0]?.from ? '0x' : '0x' + w64(sizeOf.get(BigInt('0x' + p[0].data.slice(-64))) ?? 0);
      if (m === 'eth_getTransactionReceipt') { const l = logs.filter((x) => x.transactionHash === p[0]); return l.length ? { status: '0x1', logs: l } : null; }
      return '0x0';
    },
  };
}

const A = 'https://ruled.example/evm-pool/keeper', B = 'https://open.example/evm-pool/keeper';
const RA = '0x' + 'a1'.repeat(20), RB = '0x' + 'b2'.repeat(20);
function setup() {
  const pool = fakePool(), asked = { [A]: [], [B]: [] };
  let stash = null;
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, headers: { get: () => null } });
  const fetchImpl = async (url, init = {}) => {
    const base = url.startsWith(A) ? A : B, path = url.slice(base.length).split('?')[0];
    asked[base].push(path);
    if (path === '/quote') return json(200, { chainId: 1, pool: POOL, relayer: base === A ? RA : RB, fee: base === A ? '1000' : '900000000000' });
    if (path === '/reserve') return json(500, { error: 'no queue here' });
    if (path === '/relay') {
      if (base === A) return json(403, { error: 'Classic Tornado Cash containment: only one-call canonical bridge intents are accepted' });
      const { tx } = JSON.parse(init.body);
      return json(200, { txHash: pool.transact({ out: [BigInt(tx.publicInputs[9]), BigInt(tx.publicInputs[10])], memo: [bytes(tx.memo0), bytes(tx.memo1)], nf: [BigInt(tx.publicInputs[7]), BigInt(tx.publicInputs[8])] }) });
    }
    return json(404, { error: 'not found' });
  };
  const prove = async (input) => ({ proof: PROOF, publicSignals: publicSignals(input) });
  const signer = { address: '0x' + '11'.repeat(20), send: async () => pool.transact({ out: [BigInt(stash.publicInputs[9]), BigInt(stash.publicInputs[10])], memo: [bytes(stash.memo0), bytes(stash.memo1)] }) };
  const keys = evmPoolKeys(zk, new Uint8Array(32).fill(7));
  const store = new Map(), kv = { get: (k) => store.get(k) ?? null, set: (k, v) => store.set(k, v) };
  const W = makeEvmPoolWallet({ zk, keys, keeper: A, store: kv, feed: false, prove, fetchImpl,
    chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: pool.node, deployBlock: 1, confirmations: 0, logChunk: 50000, keepers: [{ url: B }] } });
  W.connect(signer);
  const selfCall = (tx) => { stash = tx; return { to: POOL, data: '0x00000000' }; };
  return { W, pool, asked, store, deposit: (amount) => W.deposit({ amount, selfCall }) };
}

const { W, asked, store, deposit } = setup();
await deposit(5n * E16);
await deposit(5n * E16);

await check('a relay that refuses the spend under its own rules (403) hands it to the next relay, which lands it', async () => {
  const steps = [];
  const h = await W.withdraw({ to: '0x' + '5e'.repeat(20), amount: E16, via: 'relay', onStep: (s) => steps.push(s) });
  assert.match(h, /^0x[0-9a-f]{64}$/);
  assert.deepEqual(asked[A].filter((p) => p === '/relay').length, 1, 'the cheaper relay was asked first, once');
  assert.deepEqual(asked[B].filter((p) => p === '/relay').length, 1, 'the next one sent it');
  assert.ok(steps.includes('trying another relay'), 'and the person is told');
});

await check('that relay is then left out of the quotes for that kind of spend, here and in the store', async () => {
  assert.ok(JSON.parse(store.get('tacit-evm-pool-ruled-relays-v1'))[`1:spend:${A}`] > Date.now());
  const before = asked[A].length;
  await W.withdraw({ to: '0x' + '5e'.repeat(20), amount: E16, via: 'relay' });
  assert.equal(asked[A].length, before, 'not even asked for a quote');
  assert.equal(asked[B].filter((p) => p === '/relay').length, 2);
});

await check('with no relay chosen, a spend that makes a call goes to the chain\'s own relay when its quote is near the cheapest; a plain spend may go to either', async () => {
  const HOUSE = 'https://house.example/evm-pool/keeper', OUT = 'https://outside.example/evm-pool/keeper';
  const json = (body) => ({ ok: true, status: 200, json: async () => body, headers: { get: () => null } });
  // the outside relay a little cheaper, within the near band
  const fetchImpl = async (url) => json({ chainId: 1, pool: POOL, relayer: url.startsWith(HOUSE) ? RA : RB, fee: url.startsWith(HOUSE) ? '1010000' : '1000000' });
  const W2 = makeEvmPoolWallet({ zk, keys: evmPoolKeys(zk, new Uint8Array(32).fill(3)), keeper: HOUSE, store: null, feed: false, prove: async () => null, fetchImpl,
    chain: { chainId: 1, pool: POOL, router: ROUTER, rpc: fakePool().node, deployBlock: 1, confirmations: 0, logChunk: 50000, keepers: [{ url: OUT }] } });
  const calls = new Set(), plain = new Set();
  for (let i = 0; i < 40; i++) {
    calls.add((await W2.spendQuote(950_000)).relay.url);
    plain.add((await W2.spendQuote()).relay.url);
  }
  assert.deepEqual([...calls], [HOUSE], 'a call: the chain\'s own relay every time');
  assert.equal(plain.size, 2, 'a plain spend: either, by fee and weight');
});

console.log(`${n} passed`);
