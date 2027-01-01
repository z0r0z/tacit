// What the scan does when a node answers wrongly or late. A spend that makes no note (an exact withdrawal) changes neither the tree's size
// nor its root, so the two checks the scan relies on (each insertion at the index the tree is at; the pool's root at the block reached)
// cannot see it. Each case here was a wrong balance before the scan read young blocks again (scan.js `settled`), and is the right one now.
//   node tests/wallet-audit/scan.test.mjs
import assert from 'node:assert/strict';
import { poolKeys } from '../../dapp/pool-v2/keys.js';
import { createPoolV2Wallet } from '../../dapp/pool-v2/wallet.js';
import { decodeTxCall } from '../../dapp/pool-v2/abi.js';
import { Scanner, REORG_DEPTH, LOG_STEP, readLogs } from '../../dapp/pool-v2/scan.js';
import { seal } from '../../dapp/pool-v2/memo.js';
import { leafOf, innerOf } from '../../dapp/pool-v2/model.js';
import { fakeChain, stubProve, stubRelay, RELAYER, ETH, t, done } from './harness.mjs';

const CHAIN = 11155111n, POOL = '0x' + '79'.repeat(20), TO = '0x' + '31'.repeat(20), ROOT = new Uint8Array(32).fill(5);
const keys = poolKeys(ROOT, { chainId: CHAIN, pool: POOL });
const memStore = () => { const m = new Map(); return { get: async (k) => m.get(k), set: async (k, v) => { m.set(k, v); } }; };
const open = (chain, { relay = stubRelay({ fee: 10n }), scanStore = null } = {}) =>
  ({ relay, w: createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay, prove: stubProve, relayers: [RELAYER], layout: 'bls', scanStore }) });

/** Two notes (100 and 500 units), and the 100 withdrawn exactly (90 out, 10 to the relayer: no note made) in block 9. */
async function exactWithdrawal({ scanStore = null } = {}) {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const { w, relay } = open(chain, { scanStore });
  await w.sync();
  assert.equal(w.balance(ETH), 600n);
  await w.withdraw({ recipient: TO, asset: ETH, units: 90n });
  const { tx } = decodeTxCall(relay.sent[0].data);
  assert.deepEqual(tx.out, [0n, 0n], 'an exact withdrawal makes no note');
  const spend = chain.transact(9n, tx);
  return { chain, w, relay, tx, spend };
}

await t('a short answer for a spend already read does not bring its note back, then or later, and the kept scan has it spent', async () => {
  const scanStore = memStore();
  const { chain, w, tx } = await exactWithdrawal({ scanStore });
  chain.head = 9n;
  await w.sync();
  assert.equal(w.balance(ETH), 500n, 'the spend is read: 100 gone, 500 left');
  // the next read is answered by a node one block behind the one that gave the height. It does not refuse the range, it answers with the
  // logs it has (go-ethereum returns the logs up to its own head for a range that runs past it): nothing for block 9.
  const honest = chain.getLogs;
  chain.getLogs = (from, to) => honest(from, to).filter((l) => BigInt(l.blockNumber) <= 8n);
  chain.head = 10n;
  await w.sync();
  assert.equal(w.balance(ETH), 500n, 'an answer without a young spend says nothing');
  chain.getLogs = honest;
  for (const head of [11n, 12n, 100n, 100n + REORG_DEPTH, 5000n]) { chain.head = head; await w.sync(); }
  assert.equal(w.balance(ETH), 500n);
  // the next visit opens the kept scan: the same balance, and a spend of 50 units takes the live note, not the spent one
  const again = open(chain, { scanStore });
  await again.w.sync();
  assert.equal(again.w.balance(ETH), 500n);
  await again.w.withdraw({ recipient: TO, asset: ETH, units: 50n });
  const next = decodeTxCall(again.relay.sent[0].data).tx;
  assert.notEqual(next.nf[0], tx.nf[0], 'not the nullifier of the spend in block 9');
});

await t('a spend that makes no note, missed at the tip by a node one block behind, is read at the next sync', async () => {
  const { chain } = await exactWithdrawal();
  // another device of the same wallet (no memory of the spend) reads at height 9 from a node that has block 8
  const honest = chain.getLogs;
  chain.getLogs = (from, to) => honest(from, to).filter((l) => BigInt(l.blockNumber) <= 8n);
  chain.head = 9n;
  const { w } = open(chain);
  await w.sync();
  assert.equal(w.block, 9n);
  assert.equal(w.balance(ETH), 600n, 'the node did not have block 9');
  chain.getLogs = honest;
  chain.head = 10n; await w.sync();
  assert.equal(w.balance(ETH), 500n, 'block 9 was not settled: it is read again');
  for (const head of [11n, 500n]) { chain.head = head; await w.sync(); }
  assert.equal(w.balance(ETH), 500n);
});

await t('a deposit missed the same way is found, and no log is counted twice when its block is read again', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(9n, 500n, keys.depositInner(1));
  const honest = chain.getLogs;
  chain.getLogs = (from, to) => honest(from, to).filter((l) => BigInt(l.blockNumber) <= 8n);
  chain.head = 9n;
  const { w } = open(chain);
  await w.sync().catch(() => {}); // the pool's root at block 9 is not the scan's: refused, or scanned again
  chain.getLogs = honest; chain.shield(11n, 7n, keys.depositInner(2)); chain.head = 12n;
  await w.sync();
  assert.equal(w.balance(ETH), 607n);
  for (const head of [13n, 14n, 60n, 90n, 91n]) { chain.head = head; await w.sync(); }
  assert.equal(w.balance(ETH), 607n);
  assert.equal(w.notes(ETH).length, 3);
  // the reads start at the first block that is not settled: the deploy block while the chain is short, then 64 behind the last head
  assert.deepEqual(chain.asked.slice(-3).map(([a]) => a), [3n, 3n, 27n]);
});

await t('old and new snapshots wait for a settled spend before releasing retry protection', async () => {
  const { chain, tx } = await exactWithdrawal();
  const scan = new Scanner(keys, { fromBlock: 3n });
  chain.head = 10n;
  await scan.sync(chain.rpc, POOL);
  // Check before another sync can reconstruct a missing height from the logs.
  const saved = JSON.parse(JSON.stringify(scan.snapshot()));
  assert.deepEqual(saved.notes.filter(n => n.spent).map(n => n.spentAt), ['9']);
  assert.ok(saved.notes.filter(n => !n.spent).every(n => !('spentAt' in n)));
  const legacy = structuredClone(saved);
  for (const n of legacy.notes) delete n.spentAt;
  for (const snap of [saved, legacy]) {
    const restored = Scanner.restore(keys, snap, { fromBlock: 3n });
    assert.equal(restored.byNf.get(tx.nf[0]).spentAt, snap === saved ? 9n : 10n);
    assert.equal(restored.settledSpend(tx.nf[0]), false);
    chain.head = 9n + REORG_DEPTH - 1n;
    await restored.sync(chain.rpc, POOL);
    assert.equal(restored.settledSpend(tx.nf[0]), false);
    chain.head++;
    await restored.sync(chain.rpc, POOL);
    assert.equal(restored.settledSpend(tx.nf[0]), true);
  }
});

await t('a spend that makes no note, reorganised away while the wallet was closed, is read again whatever its age: the note comes back', async () => {
  const scanStore = memStore();
  const { chain, w, spend } = await exactWithdrawal({ scanStore });
  chain.head = 9n;
  await w.sync();
  assert.equal(w.balance(ETH), 500n);
  // the tab is closed. Block 9 is reorganised away and the spend is not mined again: on chain the 100 is unspent.
  chain.logs = chain.logs.filter((l) => l !== spend);
  // the person comes back more than REORG_DEPTH blocks later
  chain.head = 9n + REORG_DEPTH + 30n;
  const back = open(chain, { scanStore });
  await back.w.sync();
  assert.equal(back.w.balance(ETH), 500n, 'one read without it: asked again');
  chain.head += 1n; await back.w.sync();
  assert.equal(back.w.balance(ETH), 600n, 'two reads without it at this depth: the note is unspent, with no scan from the first block');
  chain.head += 1000n; await back.w.sync();
  assert.equal(back.w.balance(ETH), 600n);
});

await t('one answer without a settled-age spend is not enough: the spend is there in the next, and stays', async () => {
  const { chain, w } = await exactWithdrawal();
  chain.head = 9n;
  await w.sync();
  const honest = chain.getLogs;
  chain.getLogs = (from, to) => honest(from, to).filter((l) => BigInt(l.blockNumber) !== 9n); // one answer leaves block 9 out
  chain.head = 9n + REORG_DEPTH;
  await w.sync();
  chain.getLogs = honest;
  for (const head of [chain.head + 1n, chain.head + 2n, chain.head + 500n]) { chain.head = head; await w.sync(); }
  assert.equal(w.balance(ETH), 500n);
});

const nodeError = (message, code = -32005) => Object.assign(new Error(message), { rpc: { code, message } }); // as makeRpc throws a node's own error

await t('a node that will not answer 5,000 blocks of logs in one read is asked for fewer, and the scan completes', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(15_000n, 7n, keys.depositInner(1)); chain.head = 20_000n;
  const honest = chain.getLogs;
  chain.getLogs = (from, to) => { if (to - from >= 1000n) throw nodeError('query returned more than 10000 results'); return honest(from, to); };
  const { w } = open(chain);
  await w.sync();
  assert.equal(w.balance(ETH), 107n);
  assert.equal(w.block, 20_000n);
  const widths = chain.asked.map(([a, b]) => b - a + 1n);
  assert.deepEqual(widths.slice(0, 4), [5000n, 2500n, 1250n, 625n], 'half as many blocks after each refusal');
  assert.ok(widths.slice(4).every((x) => x <= 625n), 'and that width for the rest of the scan');
  // a node that refuses one block is an error; so is a node without that history, at once (no narrower read would have it)
  chain.getLogs = () => { throw nodeError('query returned more than 10000 results'); };
  chain.asked.length = 0;
  await assert.rejects(readLogs(chain.rpc, POOL, 1n, 4n), /more than 10000 results/);
  assert.deepEqual(chain.asked, [[1n, 4n], [1n, 2n], [1n, 1n]]);
  chain.getLogs = () => { throw nodeError('pruned history unavailable', 4444); };
  chain.asked.length = 0;
  await assert.rejects(readLogs(chain.rpc, POOL, 1n, 5000n), /pruned history/);
  assert.equal(chain.asked.length, 1);
  // a request that failed (no answer from a node) is not asked again narrower either
  chain.getLogs = () => { throw new TypeError('fetch failed'); };
  chain.asked.length = 0;
  await assert.rejects(readLogs(chain.rpc, POOL, 1n, 5000n), /fetch failed/);
  assert.equal(chain.asked.length, 1);
});

await t('a node far behind the head is an error that says so; one a few blocks behind is read up to 32 blocks short', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(8000n, 500n, keys.depositInner(1)); chain.head = 20_000n;
  const honest = chain.getLogs;
  // a node that has lost (or not yet fetched) the blocks past 7,000: it answers for them as it would for a block past its head
  let has = 7000n;
  chain.getLogs = (from, to) => { if (to > has) throw new Error('header not found'); return honest(from, to); };
  const { w } = open(chain);
  for (let i = 0; i < 3; i++) await assert.rejects(w.sync(), (e) => e.behind === 20_000n - 5002n && /behind the chain/.test(e.message));
  assert.equal(w.block, 3n + LOG_STEP - 1n, 'what it had is kept: block 5,002 of 20,000');
  await assert.rejects(w.withdraw({ recipient: TO, asset: ETH, units: 50n }), /behind the chain/, 'and nothing is spent from a scan that old');
  // the same node three blocks behind the height it was asked for
  has = 19_997n;
  await w.sync();
  assert.equal(w.block, 20_000n - 32n);
  assert.equal(w.balance(ETH), 600n);
  has = 20_000n;
  await w.sync();
  assert.equal(w.block, 20_000n);
});

await t('control: an error with any other message is an error, not "no events"; nothing is applied', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0));
  chain.getLogs = () => { throw new Error('rate limit exceeded'); };
  await assert.rejects(readLogs(chain.rpc, POOL, 3n, 10n), /rate limit/);
  const sc = new Scanner(keys, { fromBlock: 3n });
  await assert.rejects(sc.sync(chain.rpc, POOL), /rate limit/);
  assert.equal(sc.block, 2n);
  chain.getLogs = () => { throw nodeError('rate limit exceeded', 429); };
  chain.asked.length = 0;
  await assert.rejects(sc.sync(chain.rpc, POOL), /rate limit/);
  assert.equal(chain.asked.length, 1, 'a rate limit is not answered with more requests');
  // an answer that is no list (a gateway's error page parsed as JSON, a null result) throws as well
  chain.getLogs = () => null;
  await assert.rejects(sc.sync(chain.rpc, POOL), /no list of logs/);
  assert.equal(sc.block, 2n);
});

await t('control: a memo that is malformed, truncated, too long or for someone else is ignored and never throws', async () => {
  const chain = fakeChain(), other = poolKeys(new Uint8Array(32).fill(9), { chainId: CHAIN, pool: POOL });
  chain.shield(5n, 100n, keys.depositInner(0));
  const mine = seal({ npk: keys.npk, scan: keys.scan, ek: keys.ek }, 40n, new Uint8Array(32).fill(1)).memo;
  const theirs = seal({ npk: other.npk, scan: other.scan, ek: other.ek }, 40n, new Uint8Array(32).fill(2)).memo;
  const flip = mine.slice(); flip[1100] ^= 1;
  const memos = [new Uint8Array(1), mine.slice(0, 1151), new Uint8Array(1152).fill(7), new Uint8Array(1153), new Uint8Array(5000).fill(3), theirs, flip,
    mine /* opens, but the output is not the note it describes */];
  let block = 6n;
  for (const m of memos) chain.transact(block++, { nf: [123n + block, 0n], out: [1000n + block, 2000n + block], memo0: m, memo1: m });
  chain.head = block;
  const { w } = open(chain);
  await w.sync();
  assert.equal(w.balance(ETH), 100n);
  assert.equal(w.notes(ETH).length, 1);
});


const counter = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v), remove: (k) => m.delete(k) }; };
const browser = (chain, store, scanStore = memStore()) => createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay: stubRelay({ fee: 10n }),
  prove: stubProve, relayers: [RELAYER], layout: 'bls', store, scanStore });

await t('a deposit at a number this browser handed out past the 20 the scan tries is found, on the next sync and by the kept scan of a later visit', async () => {
  const chain = fakeChain(), store = counter(), scanStore = memStore();
  chain.head = 4n;
  const w = browser(chain, store, scanStore);
  await w.sync();
  let last;
  for (let i = 0; i < 30; i++) last = w.reserveInner(); // prompts that were refused, quotes never funded
  assert.equal(last.deposit, 29);
  chain.shield(5n, 700n, last.inner); chain.head = 8n;
  await w.sync();
  assert.equal(w.balance(ETH), 700n);
  // the next visit of the same browser: the number it handed out is in its store, and the kept scan is read with it
  const again = browser(chain, store, scanStore);
  chain.head = 9n;
  await again.sync();
  assert.equal(again.balance(ETH), 700n);
  // another device knows nothing of the numbers: it needs "Look further for deposits", as before
  const other = browser(chain, counter());
  await other.sync();
  assert.equal(other.balance(ETH), 0n);
  await other.rescan({ gap: 500 });
  assert.equal(other.balance(ETH), 700n);
});

await t('more than 500 numbers handed out and unused: the next deposit is still found, and a lock may refund to it', async () => {
  const chain = fakeChain(), store = counter();
  chain.head = 4n;
  const w = browser(chain, store);
  await w.sync();
  let last;
  for (let i = 0; i < 600; i++) last = w.reserveInner();
  chain.shield(5n, 900n, last.inner); chain.head = 8n;
  await w.sync();
  assert.equal(w.balance(ETH), 900n);
});

await t('a kept scan from before the scan looked for every handed-out number is not taken, so a deposit it passed over is found', async () => {
  const sc = new Scanner(keys, { fromBlock: 3n });
  assert.throws(() => Scanner.restore(keys, { ...sc.snapshot(), v: 2 }), /not a snapshot/);
  assert.equal(Scanner.restore(keys, sc.snapshot()).nextDeposit, 0);
});


await t('a young insertion reorganised into an empty block is caught once its block is deep, even where the node cannot give an old root', async () => {
  const chain = fakeChain(), scanStore = memStore();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.shield(6n, 500n, keys.depositInner(1)); chain.head = 8n;
  const sc = new Scanner(keys, { fromBlock: 3n });
  await sc.sync(chain.rpc, POOL);
  assert.equal(sc.balance(ETH), 600n);
  // block 6 is reorganised away and mined again empty: the 500 is not in the pool any more
  const honest = chain.getLogs;
  chain.getLogs = (from, to) => honest(from, to).filter((l) => BigInt(l.blockNumber) !== 6n);
  // the kept copy carries what is still to be seen again
  const restored = Scanner.restore(keys, sc.snapshot(), { fromBlock: 3n });
  for (const x of [sc, restored]) {
    chain.head = 40n; await x.sync(chain.rpc, POOL); // still young: a node behind would say the same
    chain.head = 100n; await x.sync(chain.rpc, POOL); // deep: one miss
    chain.head = 101n;
    await assert.rejects(x.sync(chain.rpc, POOL), (e) => e.diverged === true && /not on the chain any more/.test(e.message));
    await assert.rejects(x.sync(chain.rpc, POOL), (e) => e.diverged === true);
  }
  // the wallet then scans afresh and shows what the chain has
  const node = async (m, p = []) => { if (m === 'eth_call') throw Object.assign(new Error('missing trie node'), { rpc: { code: -32000 } }); return chain.rpc(m, p); };
  chain.getLogs = honest; chain.head = 8n;
  const w = createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: node, relay: stubRelay(), prove: stubProve, relayers: [RELAYER], layout: 'bls', scanStore });
  await w.sync();
  assert.equal(w.balance(ETH), 600n);
  chain.getLogs = (from, to) => honest(from, to).filter((l) => BigInt(l.blockNumber) !== 6n);
  for (const head of [100n, 101n]) { chain.head = head; await w.sync(); }
  assert.equal(w.balance(ETH), 100n);
});

await t('a young insertion a node behind leaves out once is seen at the next read: no rescan, nothing lost', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.head = 8n;
  const sc = new Scanner(keys, { fromBlock: 3n });
  await sc.sync(chain.rpc, POOL);
  const honest = chain.getLogs;
  chain.getLogs = () => [];
  chain.head = 100n; await sc.sync(chain.rpc, POOL);
  chain.getLogs = honest;
  for (const head of [101n, 102n, 5000n]) { chain.head = head; await sc.sync(chain.rpc, POOL); }
  assert.equal(sc.balance(ETH), 100n);
});

await t('an output of nothing is not held as a note', async () => {
  const chain = fakeChain();
  const mk = (v, f) => { const { memo, s } = seal(keys, v, new Uint8Array(32).fill(f)); return { memo, leaf: leafOf(ETH, v, innerOf(keys.npk, keys.memoRho(s))) }; };
  const nothing = mk(0n, 1), some = mk(70n, 2);
  chain.transact(5n, { nf: [123n, 0n], out: [nothing.leaf, some.leaf], memo0: nothing.memo, memo1: some.memo });
  chain.head = 8n;
  const sc = new Scanner(keys, { fromBlock: 3n });
  await sc.sync(chain.rpc, POOL);
  assert.deepEqual(sc.notes.map((n) => n.v), [70n]);
});

await t('a deposit number is not handed out before the pool has been read', async () => {
  const chain = fakeChain();
  chain.shield(5n, 100n, keys.depositInner(0)); chain.head = 8n;
  const w = createPoolV2Wallet({ root: ROOT, chainId: CHAIN, pool: POOL, deployBlock: 3n, rpc: chain.rpc, relay: stubRelay(), prove: stubProve, relayers: [RELAYER], layout: 'bls' });
  assert.throws(() => w.reserveInner(), /has not read the pool yet/);
  assert.throws(() => w.shieldCall(ETH, 5n, 10n ** 10n), /has not read the pool yet/);
  await w.sync();
  assert.equal(w.reserveInner().deposit, 1, 'past the number the pool shows as used');
});

done('scan');
