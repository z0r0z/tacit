// The standalone private-ETH wallet (dapp/evm-pool/tacit-evm-pool-wallet.js, built from build/entry-evm-pool-wallet.mjs) hands
// what a caller gives it on to the wallet core: an action's maxFee and once, quote(gas), prove, and partial. The core's own behaviour is tested in
// tests/evm-pool-wallet-rpc.test.mjs and tests/evm-pool-wallet-points.test.mjs; this holds the built file to the wrapper's contract, so a bundle built before a change
// to either one fails here.
//   node tests/evm-pool-bundle-wrapper.test.mjs

import assert from 'node:assert/strict';
import { evmPoolKeys, sealNote } from '../dapp/evm-pool-wallet.js';
import { makeEvmPoolZk, poolAsset, publicSignals } from '../dapp/evm-pool-zk.js';
import { poseidon2, poseidon3, poseidon4, poseidon5, poseidon7 } from 'poseidon-lite';
import { keccak_256 } from '@noble/hashes/sha3';

const POOL = '0x000000c2A20657CE25f2Ba99737933D031AFBEE9', RELAYER = '0x7c9f8aE4e48Cbb2727F95b6477a1cf92bCFc43D0';
const FEE = 5_000_000_000_000n, TOO_LOW = FEE - 1n;
const asked = [];
let relay = null;      // a check's own relay: what it answers, or null for the one below

// A chain with nothing in it and a relayer that quotes FEE for anything.
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.startsWith('https://rpc.test')) {
    const body = JSON.parse(init.body);
    const one = (x) => ({ jsonrpc: '2.0', id: x.id, result: { eth_chainId: '0x1', eth_blockNumber: '0x64', eth_getLogs: [], eth_getCode: '0x' }[x.method] ?? '0x0' });
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { 'content-type': 'application/json' } });
  }
  if (relay) return relay(url.replace('https://k.test', '').split('?')[0], init);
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

const FROM = '0x' + '44'.repeat(20), PROOF = { pi_a: ['101', '102', '1'], pi_b: [['103', '104'], ['105', '106'], ['1', '0']], pi_c: ['107', '108', '1'] };
// A wallet with a prover of its own and no proving files. Its provider refuses to send, and keeps what it was asked to.
async function withProver(prove, extra = {}, answers = {}) {
  const sent = [];
  const request = async ({ method, params }) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [FROM];
    if (method === 'eth_sendTransaction') { sent.push(params[0]); throw new Error('not sent'); }
    return { eth_chainId: '0x1', eth_blockNumber: '0x64', eth_getLogs: [], eth_getCode: '0x', ...answers }[method] ?? '0x0';
  };
  return { sent, v: await makeEvmPoolWallet({ chainId: 1, provider: { request }, identityKey: '05'.repeat(32), confirmations: 0, prove, ...extra }) };
}
const hex32 = (x) => BigInt(x).toString(16).padStart(64, '0');

await check('with `prove`, an action is proved by the caller, with no proving files and no Worker', async () => {
  assert.equal(globalThis.Worker, undefined);
  let signals;
  const { v, sent } = await withProver(async (input) => ({ proof: PROOF, publicSignals: (signals = publicSignals(input)) }));
  await assert.rejects(() => v.deposit(10n ** 12n), /not sent/);
  assert.equal(sent.length, 1);
  assert.equal(BigInt(sent[0].value), 10n ** 12n);
  for (const x of ['101', '102', '103', '104', '105', '106', '107', '108', ...signals]) assert.ok(sent[0].data.includes(hex32(x)), `${x} is in the call`);
});

const refusedBy = async (prove, why) => {
  const { v, sent } = await withProver(prove);
  await assert.rejects(() => v.deposit(10n ** 12n), why);
  assert.equal(sent.length, 0);
};

await check('an answer from `prove` for another statement is refused, whichever public signal differs, and nothing is sent', async () => {
  const other = (f) => refusedBy(async (input) => ({ proof: PROOF, publicSignals: f(publicSignals(input)) }), /the prover answered for another statement/);
  for (let i = 0; i < 11; i++) await other((s) => s.with(i, String(BigInt(s[i]) + 1n)));
  await other((s) => s.slice(1));
  await other((s) => [...s, '0']);
});

await check('a prover that rewrites its input and answers for that is refused too', async () => {
  for (const key of ['root', 'extDataHash', 'nf', 'outLeaf']) {
    await refusedBy(async (input) => {
      if (Array.isArray(input[key])) input[key][0] = '5'; else input[key] = '5';
      return { proof: PROOF, publicSignals: publicSignals(input) };
    }, /the prover answered for another statement/);
  }
});

await check('an answer from `prove` in another shape is refused, and so is a `prove` that is not a function', async () => {
  const shape = /prove must answer \{ proof, publicSignals \}/;
  await refusedBy(async () => undefined, shape);
  await refusedBy(async (input) => ({ publicSignals: publicSignals(input) }), shape);
  await refusedBy(async (input) => ({ proof: new Uint8Array(256), publicSignals: publicSignals(input) }), shape);
  await refusedBy(async () => ({ proof: PROOF }), shape);
  for (const part of [{ pi_a: undefined }, { pi_b: undefined }, { pi_c: undefined }, { pi_a: [] }, { pi_b: [['1'], ['2']] }, { pi_c: ['a', 'b'] }]) {
    await refusedBy(async (input) => ({ proof: { ...PROOF, ...part }, publicSignals: publicSignals(input) }), shape);
  }
  for (const prove of [{}, 0, '']) await assert.rejects(() => withProver(prove), /prove must be a function/);
});

await check('the public signals from `prove` may be decimal, hex or BigInt, and the call carries them the same', async () => {
  for (const as of [String, BigInt, (x) => '0x' + BigInt(x).toString(16)]) {
    let signals;
    const { v, sent } = await withProver(async (input) => ({ proof: { ...PROOF, protocol: 'groth16', curve: 'bn128' }, publicSignals: (signals = publicSignals(input)).map(as) }));
    await assert.rejects(() => v.deposit(10n ** 12n), /not sent/);
    for (const x of signals) assert.ok(sent[0].data.includes(hex32(x)));
  }
  await refusedBy(async (input) => ({ proof: PROOF, publicSignals: publicSignals(input).map(() => 'x') }), /the prover answered for another statement/);
});

await check('the call carries the public signals the wallet asked for, not the objects `prove` answered with', async () => {
  let signals;
  const { v, sent } = await withProver(async (input) => {
    signals = publicSignals(input);
    return { proof: PROOF, publicSignals: signals.map((x) => ({ valueOf: () => BigInt(x), toString: () => '5' })) };
  });
  await assert.rejects(() => v.deposit(10n ** 12n), /not sent/);
  for (const x of signals) assert.ok(sent[0].data.includes(hex32(x)));
});

await check('with `prove`, proving files are not needed: a loader is not called, and files that are not the pinned ones are refused at open', async () => {
  let loads = 0;
  const bad = { wasm: new Uint8Array(1), zkey: new Uint8Array(1), vk: {} }, prove = async (input) => ({ proof: PROOF, publicSignals: publicSignals(input) });
  const { v, sent } = await withProver(prove, { artifacts: async () => { loads++; return bad; } });
  await assert.rejects(() => v.deposit(10n ** 12n), /not sent/);
  assert.equal(sent.length, 1);
  assert.equal(loads, 0);
  await assert.rejects(() => withProver(prove, { artifacts: bad }), /does not match the ceremony pin/);
});

await check('terminate() leaves a `prove` of the caller in place', async () => {
  const { v, sent } = await withProver(async (input) => ({ proof: PROOF, publicSignals: publicSignals(input) }));
  v.terminate();
  await assert.rejects(() => v.deposit(10n ** 12n), /not sent/);
  assert.equal(sent.length, 1);
});

await check('receive.sweep() is proved with `prove` too, and refuses its answer for another statement', async () => {
  for (const honest of [true, false]) {
    let signals;
    const prove = async (input) => ({ proof: PROOF, publicSignals: honest ? (signals = publicSignals(input)) : publicSignals(input).with(9, '5') });
    const { v, sent } = await withProver(prove, {}, { eth_getBalance: '0xe8d4a51000' });
    await assert.rejects(() => v.receive.sweep(), honest ? /not sent/ : /the prover answered for another statement/);
    assert.equal(sent.length, honest ? 1 : 0);
    if (honest) for (const x of signals) assert.ok(sent[0].data.includes(hex32(x)));
  }
});

await check('an error from `prove` reaches the caller', async () => {
  const { v, sent } = await withProver(async () => { throw new Error('prover is down'); });
  await assert.rejects(() => v.deposit(10n ** 12n), /prover is down/);
  assert.equal(sent.length, 0);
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

await check('send() and withdraw() spend with `prove` too, and refuse its answer for another statement', async () => {
  for (const act of [(v) => v.send(v.address, 50n, { via: 'self' }), (v) => v.withdraw('0x' + '22'.repeat(20), 50n, { via: 'self' })]) {
    for (const honest of [true, false]) {
      const node = pointedPool(viewKey), sent = [];
      let signals;
      const request = async (call) => {
        if (call.method === 'eth_requestAccounts') return [FROM];
        if (call.method === 'eth_sendTransaction') { sent.push(call.params[0]); throw new Error('not sent'); }
        return node.request(call);
      };
      const prove = async (input) => ({ proof: PROOF, publicSignals: honest ? (signals = publicSignals(input)) : publicSignals(input).with(9, '5') });
      const v = await openPointed({ request }, { prove });
      assert.equal((await v.sync()).balance, 107n);
      await assert.rejects(() => act(v), honest ? /not sent/ : /the prover answered for another statement/);
      assert.equal(sent.length, honest ? 1 : 0);
      if (honest) for (const x of signals) assert.ok(sent[0].data.includes(hex32(x)));
    }
  }
});

await check('with `once`, a payment whose answer was lost is kept in `store`: the error says to press again, unanswered() and lastPress() say the rest', async () => {
  const set = globalThis.setTimeout, now = Date.now, json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  const TRANSACT = '0x' + Buffer.from(keccak_256(new TextEncoder().encode('Transact(bytes32,bytes32,bytes32,bytes32,uint256,bytes32,address,int256,address,uint256,bytes,bytes)'))).toString('hex');
  let skew = 0, lost = true, spends = [];
  globalThis.setTimeout = (f, ms = 0, ...a) => { skew += Number(ms) || 0; return set(f, 0, ...a); };      // (a wait costs nothing here: the clock moves on by it)
  Date.now = () => now() + skew;
  relay = async (path, init) => { if (path === '/quote') return json({ chainId: 8453, pool: POOL, relayer: RELAYER, fee: '0' }); if (path !== '/relay') return json({ error: 'no queue here' }, 500); spends = JSON.parse(init.body).tx.publicInputs.slice(7, 9);
    if (lost) throw new TypeError('Failed to fetch'); return json({ txHash: '0x' + 'ab'.repeat(32) }); };
  try {
    for (const [kind, to, act] of [['withdraw', '0x' + '22'.repeat(20), (v, to, o) => v.withdraw(to, 50n, o)], ['send', null, (v, to, o) => v.send(to, 50n, o)]]) {
      const mem = new Map(), store = { get: (k) => mem.get(k) ?? null, set: (k, x) => { mem.set(k, x); } }, node = pointedPool(viewKey);
      const request = async (c) => (c.method === 'eth_getTransactionReceipt' ? { status: '0x1', logs: [{ address: POOL, topics: [TRANSACT, ...spends.map((x) => '0x' + hex32(x))] }], transactionHash: c.params[0], blockNumber: '0x6' } : node.request(c)), open = () => openPointed({ request }, { prove: async (input) => ({ proof: PROOF, publicSignals: publicSignals(input) }), relay: 'https://k.test', store });
      const v = await open(), payee = to ?? v.address;
      lost = true;
      await assert.rejects(() => act(v, payee, { via: 'relay' }), (e) => e.maybeSent === true && !e.again, `${kind}: without it nothing is kept for a second press`);
      assert.equal(v.unanswered(kind, payee, 50n), '');
      await assert.rejects(() => act(v, payee, { via: 'relay', once: true }), (e) => e.again === true && e.said === true, kind);
      const later = await open();      // the page was closed and opened again
      assert.match(later.unanswered(kind, payee, 50n), /pressed this same payment before/i, kind);
      assert.equal(later.unanswered(kind, payee, 51n), '', 'another amount is another payment');
      lost = false;
      const h = await act(later, payee, { via: 'relay', once: true });
      assert.match(h, /^0x[0-9a-f]{64}$/);
      assert.equal(later.lastPress(h), '', 'this press sent it, not the one before');
    }
  } finally { relay = null; globalThis.setTimeout = set; Date.now = now; }
});

console.log(`\n${n} checks passed`);
