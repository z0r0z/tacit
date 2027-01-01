// a spend that makes no note (an exact withdrawal) read in a block that is then reorganised away and not mined again leaves its input
// marked spent in the wallet's scan for ever: no tree index or root changed, so neither the scan's own check nor the wallet's root check sees it.
//   node tests/pool-v2-zero-output-reorg.test.mjs
import assert from 'node:assert/strict';
import { poolKeys } from '../dapp/pool-v2/keys.js';
import { TOPIC } from '../dapp/pool-v2/abi.js';
import { leafOf, ASSET, Tree } from '../dapp/pool-v2/model.js';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { SEL } from '../dapp/pool-v2/abi.js';
import { Scanner } from '../dapp/pool-v2/scan.js';
const ETH = ASSET.ETH;
const P = '0x' + '79'.repeat(20), DEPLOY = 3n, root = new Uint8Array(32).fill(5);
const me = poolKeys(root, { chainId: 11155111n, pool: P });
const w32 = (x) => BigInt(x).toString(16).padStart(64, '0');
const shieldLog = (block, index, units, inner) => ({ block, leaf: leafOf(ETH, units, inner),
  raw: { topics: [TOPIC.Shielded, '0x' + w32(ETH), '0x' + '0'.repeat(24) + '44'.repeat(20)], blockNumber: '0x' + block.toString(16), logIndex: '0x0', transactionHash: '0x00',
    data: '0x' + [leafOf(ETH, units, inner), index, units, inner, 160n, 0n].map(w32).join('') } });
// Transacted(asset, nf0, nf1, out0, out1, index, memo0, memo1) with no output and empty memos
const spendLog = (block, nf0, index) => ({ block, raw: { topics: [TOPIC.Transacted, '0x' + w32(ETH)], blockNumber: '0x' + block.toString(16), logIndex: '0x1', transactionHash: '0x01',
  data: '0x' + [nf0, 0n, 0n, 0n, index, 224n, 256n, 0n, 0n].map(w32).join('') } });

let logs = [], head = 10n;
const rootAt = (b) => { const tr = new Tree(); for (const l of logs) if (l.leaf !== undefined && l.block <= b) tr.insertPair(l.leaf, 0n); return tr.root(); };
const rpc = async (m, p) => {
  if (m === 'eth_blockNumber') return '0x' + head.toString(16);
  if (m === 'eth_getLogs') return logs.filter((l) => l.block >= BigInt(p[0].fromBlock) && l.block <= BigInt(p[0].toBlock)).map((l) => l.raw);
  if (m === 'eth_call') { assert.equal(p[0].data, '0x' + SEL.root); return '0x' + w32(rootAt(BigInt(p[1]))); }
  throw new Error(m);
};

// the note: deposit 0, 100 units, at block 5; its nullifier is what a spend names
const probe = new Scanner(me, { fromBlock: DEPLOY });
const dep = shieldLog(5n, 0n, 100n, me.depositInner(0));
logs = [dep];
await probe.sync(rpc, P);
const nf = probe.notes[0].nf;

const w = createPoolV2Wallet({ root, chainId: 11155111n, pool: P, deployBlock: DEPLOY, rpc, relay: {}, prove: async () => { throw new Error('no'); } });
logs = [dep]; head = 8n;
await w.sync();
assert.equal(w.balance(ETH), 100n);

// an exact withdrawal of the note in block 9 is read
logs = [dep, spendLog(9n, nf, 2n)]; head = 10n; // the spend is in block 9
await w.sync();
assert.equal(w.balance(ETH), 0n, 'the spend is read');

// an answer without the spend while block 9 is young says nothing: a node a block behind gives the same answer. The note stays spent
logs = [dep]; head = 11n;
await w.sync();
assert.equal(w.balance(ETH), 0n, 'one answer without a young spend does not bring the note back');
logs = [dep, spendLog(9n, nf, 2n)]; head = 12n;
await w.sync();
assert.equal(w.balance(ETH), 0n);

// block 9 is reorganised away and the spend is not mined again (it was replaced, or its sender dropped it): the note is unspent on chain.
// Once block 9 is 64 old, two reads in a row without the spend bring the note back
logs = [dep]; head = 72n;
await w.sync();
assert.equal(w.balance(ETH), 0n, 'block 9 is 63 old: still young');
head = 73n;
await w.sync();
assert.equal(w.balance(ETH), 0n, 'the first read at depth without it');
head = 74n;
await w.sync();
assert.equal(w.balance(ETH), 100n, 'the second: the note is unspent on chain, and the wallet has it again');
// and it stays right when the spend does come back in a later block, then is final
logs = [dep, spendLog(80n, nf, 2n)]; head = 81n;
await w.sync();
assert.equal(w.balance(ETH), 0n, 'the spend mined again in block 80');
head = 200n;
await w.sync();
assert.equal(w.balance(ETH), 0n);
logs = [dep]; head = 300n; // settled: a later answer without it changes nothing
await w.sync();
head = 301n;
await w.sync();
assert.equal(w.balance(ETH), 0n);

// a spend read at the tip and reorganised away while the wallet was closed: the next visit reads its block again whatever its age
{
  const sc = new Scanner(me, { fromBlock: DEPLOY });
  logs = [dep, spendLog(9n, nf, 2n)];
  await sc.sync(rpc, P, 10n);
  assert.equal(sc.balance(ETH), 0n);
  const later = Scanner.restore(me, JSON.parse(JSON.stringify(sc.snapshot())), { fromBlock: DEPLOY });
  logs = [dep];
  await later.sync(rpc, P, 5_000n);
  await later.sync(rpc, P, 5_001n);
  assert.equal(later.balance(ETH), 100n, 'not dropped by age alone');
}
console.log('ok - pool-v2 zero-output reorg');
