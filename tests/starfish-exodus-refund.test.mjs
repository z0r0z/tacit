// After the freeze, the escrow of a spend posted with `force` that no block took: the page reads the queue from the contract's own views (`queueDone`, `queued`,
// `forcedBy`, `forcedFee`), calls `refundForced(i)` once for each entry of the connected account that holds an escrow (one transaction each, signed in the user's wallet),
// and withdraws what that credits (`withdraw(ETH, account)`). The chain is a mock that behaves as TacitBlocksV2.refundForced does; the selectors and the credit's asset are
// held to the Solidity source.
//   node --test tests/starfish-exodus-refund.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '@noble/hashes/sha3';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { __test: T } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const UNIT = 10n ** 10n, CORE = '0x000000000000001a8f86d612db457d7c0252a282';
const ACCOUNT = '0x' + 'ab'.repeat(20), OTHER = '0x' + 'cd'.repeat(20);
const REFUND = '0x' + T.REFUND_SEL.refundForced, WITHDRAW = '0x' + T.EXODUS_SEL.withdraw;
const revert = (name) => Object.assign(new Error(`execution reverted: ${name}()`), { revert: true });

// the queue as the contract keeps it: entry i has its poster and its escrow in value units (`forcedAt`'s fee field, zeroed by a refund)
let chain;
const reset = (over = {}) => {
  chain = {
    frozen: true,
    queueDone: 1n,
    queue: [
      { by: ACCOUNT, fee: 5n },   // 0: a block took it (below queueDone): its escrow went to that block's leader
      { by: OTHER, fee: 3n },     // 1: another account's
      { by: ACCOUNT, fee: 4n },   // 2: this account's
      { by: ACCOUNT, fee: 0n },   // 3: this account's, posted with no escrow
      { by: ACCOUNT, fee: 7n },   // 4: this account's
    ],
    owed: {}, sent: [], reads: [], feeReads: {}, logs: {}, racer: null, refuse: null, ...over,
  };
};
const owedOf = (who, asset = 1n) => chain.owed[who]?.[asset] ?? 0n;
const credit = (who, wei) => { (chain.owed[who] ||= {})[1n] = owedOf(who) + wei; };
T.configure({
  owner: () => ACCOUNT,
  readAt: async (to, data) => {
    const sel = data.slice(2, 10), arg = data.slice(10);
    chain.reads.push([sel, arg]);
    if (to.toLowerCase() !== CORE) throw new Error(`unexpected read ${to}`);
    if (sel === '054f7d9c') return '0x' + word(chain.frozen ? 1 : 0);
    if (sel === T.REFUND_SEL.queueDone) return '0x' + word(chain.queueDone);
    if (sel === T.REFUND_SEL.queued) return '0x' + word(chain.queue.length);
    if (sel === T.REFUND_SEL.forcedBy) return '0x' + word(BigInt(chain.queue[Number(BigInt('0x' + arg))].by));
    if (sel === T.REFUND_SEL.forcedFee) {
      const i = Number(BigInt('0x' + arg));
      chain.feeReads[i] = (chain.feeReads[i] || 0) + 1;
      // someone else refunds this entry after the page has read it once
      if (chain.racer === i && chain.feeReads[i] === 2) { credit(chain.queue[i].by, BigInt(chain.queue[i].fee) * UNIT); chain.queue[i].fee = 0n; }
      return '0x' + word(chain.queue[i].fee);
    }
    if (sel === T.EXODUS_SEL.owed) {
      assert.equal(BigInt('0x' + arg.slice(0, 64)), 1n, 'only the ETH credit is read');
      return '0x' + word(owedOf('0x' + arg.slice(88, 128)));
    }
    throw new Error(`unexpected read ${to} ${sel}`);
  },
  sendTx: async (tx) => {
    const data = tx.data;
    if (data.startsWith(REFUND)) {
      const i = Number(BigInt('0x' + data.slice(REFUND.length)));
      if (chain.refuse === chain.sent.length) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      // the contract: only after the freeze, only an entry from queueDone up to queued, only one that still holds an escrow
      if (!chain.frozen) throw revert('NotFrozen');
      const e = chain.queue[i];
      if (!e || i < Number(chain.queueDone) || i >= chain.queue.length || e.fee === 0n) throw revert('NotPending');
      const amount = BigInt(e.fee) * UNIT;
      credit(e.by, amount); e.fee = 0n;
      chain.logs['0x' + word(chain.sent.length + 1)] = [{ address: CORE, topics: [T.FORCED_REFUNDED, '0x' + word(i), '0x' + word(BigInt(e.by))], data: '0x' + word(amount) }];
    } else if (data.startsWith(WITHDRAW)) {
      const who = '0x' + data.slice(WITHDRAW.length + 64 + 24);
      assert.equal(BigInt('0x' + data.slice(WITHDRAW.length, WITHDRAW.length + 64)), 1n);
      chain.owed[who] = { 1: 0n };
    }
    chain.sent.push({ to: tx.to, data, value: tx.value, label: tx.label });
    return '0x' + word(chain.sent.length);
  },
  waitTx: async (hash) => ({ status: '0x1', logs: chain.logs[hash] || [] }),
});

test('the queue is read from the contract: this account\'s entries with an escrow are listed, and an entry below queueDone, another account\'s and one with no escrow are not', async () => {
  reset();
  const f = await T.exodusRefunds();
  assert.equal(f.core, CORE); assert.equal(f.account, ACCOUNT); assert.ok(f.supported && f.frozen);
  assert.deepEqual(f.entries.map((e) => [e.index, e.fee, e.amount]), [[2n, 4n, 4n * UNIT], [4n, 7n, 7n * UNIT]]);
  assert.equal(f.total, 11n * UNIT);
  assert.equal(f.zero, 1, 'the entry posted with no escrow has nothing to give back');
  assert.equal(f.others, 1, 'the other account\'s entry is counted, not listed');
  assert.equal(f.waiting, 4); assert.equal(f.checked, 4);
  assert.equal(f.credited, 0n);
  const asked = (sel) => chain.reads.filter(([s]) => s === sel).map(([, a]) => Number(BigInt('0x' + a.slice(0, 64))));
  assert.deepEqual(asked(T.REFUND_SEL.forcedBy), [1, 2, 3, 4], 'entry 0 is below queueDone and is never looked at');
  assert.deepEqual(asked(T.REFUND_SEL.forcedFee), [2, 3, 4], 'an escrow is read only for this account\'s entries');
  assert.equal(chain.sent.length, 0, 'looking sends nothing');
});

test('before the freeze nothing is refundable: one read, nothing listed, and a refund is refused with nothing sent', async () => {
  reset({ frozen: false });
  const f = await T.exodusRefunds();
  assert.equal(f.frozen, false); assert.deepEqual(f.entries, []);
  assert.deepEqual(chain.reads.map(([s]) => s), ['054f7d9c'], 'the queue is not read while the chain runs');
  await assert.rejects(T.exodusRefund(), /not frozen.*Nothing was sent/);
  assert.equal(chain.sent.length, 0);
});

test('with no wallet connected the page says how many spends wait and refunds nothing', async () => {
  reset();
  T.configure({ owner: () => null });
  try {
    const f = await T.exodusRefunds();
    assert.equal(f.account, null); assert.equal(f.waiting, 4); assert.deepEqual(f.entries, []);
    assert.deepEqual(chain.reads.filter(([s]) => s === T.REFUND_SEL.forcedBy), [], 'whose they are is not asked without an account');
    await assert.rejects(T.exodusRefund(), /Connect the Ethereum wallet that posted the spends/);
    assert.equal(chain.sent.length, 0);
  } finally { T.configure({ owner: () => ACCOUNT }); }
});

test('an empty queue, and a queue every entry of which was taken, list nothing', async () => {
  reset({ queue: [], queueDone: 0n });
  let f = await T.exodusRefunds();
  assert.deepEqual([f.waiting, f.checked, f.entries.length, f.credited], [0, 0, 0, 0n]);
  reset({ queueDone: 5n });
  f = await T.exodusRefunds();
  assert.deepEqual([f.waiting, f.checked, f.entries.length], [0, 0, 0]);
});

test('a refund sends refundForced for each of this account\'s entries, in order, one transaction each, and says what each credited', async () => {
  reset();
  const stages = [];
  const r = await T.exodusRefund({ onStage: (s, x) => stages.push(s === 'refunding' ? `refunding ${x.index} (${x.at} of ${x.of})` : `refunded ${x.index}`) });
  assert.deepEqual(chain.sent.map((t) => [t.to, t.data, t.value]), [
    [CORE, REFUND + word(2), 0n],
    [CORE, REFUND + word(4), 0n],
  ], 'not the other account\'s, not the entry with no escrow, not the one below queueDone');
  assert.deepEqual(stages, ['refunding 2 (1 of 2)', 'refunded 2', 'refunding 4 (2 of 2)', 'refunded 4']);
  assert.deepEqual(r.refunds.map((x) => [x.index, x.amount, x.to]), [[2n, 4n * UNIT, ACCOUNT], [4n, 7n * UNIT, ACCOUNT]]);
  assert.equal(r.total, 11n * UNIT); assert.deepEqual(r.skipped, []);
  // the contract's own effects: the credit is the poster's, the other account's entry still holds its escrow
  assert.equal(owedOf(ACCOUNT), 11n * UNIT); assert.equal(chain.queue[1].fee, 3n);
  // looked at again: nothing left to refund, and what the refunds credited is ready to withdraw
  const f = await T.exodusRefunds();
  assert.deepEqual(f.entries, []); assert.equal(f.credited, 11n * UNIT); assert.equal(f.zero, 3, 'the two refunded entries hold no escrow now, as the one posted with none never did');
});

test('what a transaction says it credited is what is shown; a log of another entry or contract is ignored', async () => {
  reset();
  T.configure({ waitTx: async (hash) => {
    const n = Number(BigInt(hash));
    const own = [{ address: CORE, topics: [T.FORCED_REFUNDED, '0x' + word(2), '0x' + word(BigInt(ACCOUNT))], data: '0x' + word(123n) }];
    const decoys = [
      { address: OTHER, topics: [T.FORCED_REFUNDED, '0x' + word(4), '0x' + word(BigInt(ACCOUNT))], data: '0x' + word(999n) },   // another contract's
      { address: CORE, topics: [T.FORCED_REFUNDED, '0x' + word(99), '0x' + word(BigInt(ACCOUNT))], data: '0x' + word(999n) },   // another entry's
      { address: CORE, topics: ['0x' + '00'.repeat(32), '0x' + word(4)], data: '0x' + word(999n) },                              // another event
    ];
    return { status: '0x1', logs: n === 1 ? own : decoys };
  } });
  try {
    const r = await T.exodusRefund();
    assert.deepEqual(r.refunds.map((x) => x.amount), [123n, 7n * UNIT], 'the first shows its log\'s amount, the second (no log of its own) the escrow it held');
  } finally { T.configure({ waitTx: async (hash) => ({ status: '0x1', logs: chain.logs[hash] || [] }) }); }
});

test('an entry someone else refunded after it was read is passed over: no transaction for it', async () => {
  reset({ racer: 4 });
  const r = await T.exodusRefund();
  assert.deepEqual(chain.sent.map((t) => t.data), [REFUND + word(2)]);
  assert.deepEqual(r.skipped, [{ index: 4n, reason: 'refunded' }]);
  assert.equal(r.total, 4n * UNIT);
  assert.equal(owedOf(ACCOUNT), 11n * UNIT, 'it was credited all the same, by whoever sent it');
});

test('a wallet prompt refused part-way stops there: the refunds made are on the error, and looking again lists only what is left', async () => {
  reset({ refuse: 1 });
  let caught;
  await T.exodusRefund().catch((e) => { caught = e; });
  assert.equal(caught?.code, 4001);
  assert.deepEqual(caught.refunds.map((x) => [x.index, x.amount]), [[2n, 4n * UNIT]]);
  assert.deepEqual(chain.sent.map((t) => t.data), [REFUND + word(2)]);
  assert.deepEqual((await T.exodusRefunds()).entries.map((e) => e.index), [4n]);
  chain.refuse = null;
  const r = await T.exodusRefund();
  assert.deepEqual(r.refunds.map((x) => x.index), [4n], 'the refund already made is not sent again');
  assert.equal(owedOf(ACCOUNT), 11n * UNIT);
});

test('what the refunds credited is withdrawn to the account, once, and an account owed nothing sends nothing', async () => {
  reset();
  await T.exodusRefund();
  chain.sent.length = 0;
  const w = await T.exodusRefundWithdraw();
  assert.equal(w.amount, 11n * UNIT); assert.equal(w.account, ACCOUNT);
  assert.deepEqual(chain.sent.map((t) => [t.to, t.data, t.value]), [[CORE, WITHDRAW + word(1) + word(BigInt(ACCOUNT)), 0n]]);
  assert.equal(owedOf(ACCOUNT), 0n);
  const again = await T.exodusRefundWithdraw();
  assert.deepEqual([again.amount, again.tx], [0n, null]);
  assert.equal(chain.sent.length, 1);
});

test('a queue longer than one look is read in part, and the result says so', async () => {
  reset({ queueDone: 0n, queue: Array.from({ length: 2100 }, (_, i) => ({ by: i === 2099 ? ACCOUNT : OTHER, fee: 1n })) });
  const f = await T.exodusRefunds();
  assert.deepEqual([f.waiting, f.checked, f.entries.length, f.others], [2100, 2048, 0, 2048], 'the last entry is past what was read');
});

test('the alpha chain has no refund call: nothing is read or sent for it', async () => {
  reset();
  T.configure({ contracts: { chain: '0x0000000000000c9e1d42cbd694a1dd3715e22d83' } });
  try {
    const f = await T.exodusRefunds();
    assert.equal(f.supported, false); assert.equal(chain.reads.length, 0);
    await assert.rejects(T.exodusRefund(), /no call to refund a posted spend/);
    assert.equal(chain.sent.length, 0);
  } finally { T.configure({ contracts: undefined }); }
});

test('the selectors, the event and the credit\'s asset are the Solidity source\'s', () => {
  const src = readFileSync(new URL('../contracts/starfish/src/TacitBlocksV2.sol', import.meta.url), 'utf8');
  const sel = (sig) => Buffer.from(keccak_256(new TextEncoder().encode(sig))).subarray(0, 4).toString('hex');
  const has = (re) => assert.match(src, re);
  has(/function refundForced\(uint256 i\) external nonReentrant/);
  has(/function forcedFee\(uint256 i\) public view returns \(uint256\)/);
  has(/function forcedBy\(uint256 i\) public view returns \(address\)/);
  has(/uint64 public queued;/); has(/uint64 public queueDone;/);
  has(/function withdraw\(bytes32 asset, address to\) external nonReentrant/);
  has(/mapping\(bytes32 => mapping\(address => uint256\)\) public owed;/);
  has(/event ForcedRefunded\(uint256 indexed index, address indexed to, uint256 amount\);/);
  has(/bytes32 public constant ETH_ASSET = bytes32\(uint256\(1\)\);/);
  has(/owed\[ETH_ASSET\]\[to\] \+= fee \* UNIT;/);   // the refund is credited to the poster, in ETH, in units of 1e10 wei
  has(/uint256 public constant UNIT = 1e10;/);
  assert.deepEqual(T.REFUND_SEL, { refundForced: sel('refundForced(uint256)'), forcedFee: sel('forcedFee(uint256)'), forcedBy: sel('forcedBy(uint256)'), queueDone: sel('queueDone()'), queued: sel('queued()') });
  assert.equal(T.EXODUS_SEL.owed, sel('owed(bytes32,address)')); assert.equal(T.EXODUS_SEL.withdraw, sel('withdraw(bytes32,address)'));
  assert.equal(T.FORCED_REFUNDED, '0x' + Buffer.from(keccak_256(new TextEncoder().encode('ForcedRefunded(uint256,address,uint256)'))).toString('hex'));
});
