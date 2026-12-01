import { test } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { hmac } from '../node_modules/@noble/hashes/hmac.js';
import { sha256 as nobleSha256 } from '../node_modules/@noble/hashes/sha2.js';
import { makeConfidentialPoolUx, setExternalTacHolders } from '../dapp/confidential-pool-ux.js';
import { getConfidentialDeployment } from '../dapp/confidential-deployments.js';
import { makeConfidentialEvmLog } from '../dapp/confidential-evm-log.js';

// secp.sign (RFC 6979) needs the sync HMAC set — the dapp's vendor bundle does this; do it for the test too.
const _cat = (arrs) => { const t = arrs.reduce((s, a) => s + a.length, 0); const o = new Uint8Array(t); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };
secp.etc.hmacSha256Sync = (key, ...m) => hmac(nobleSha256, key, _cat(m));

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const deps = { secp, keccak256: keccak_256, sha256 };
// Derive the live signet config so these tests track the deploy sync instead of going stale on every
// re-pin (the DeployV1Suite manifest → confidential-deployments.generated.js overwrites pool/deployBlock).
const SIGNET = getConfidentialDeployment('signet');
const POOL = SIGNET.pool;
const DEPLOY_BLOCK = SIGNET.deployBlock;
// cETH unit math, derived from config so the tests track the live scale (1e10) instead of hardcoding it.
// A wrap of `amountWei` produces an in-system note value of amountWei / CETH_SCALE; the relay floor is the
// wei floor (1e14) ÷ scale.
const CETH_SCALE = BigInt(SIGNET.assets.find((a) => a.ticker === 'cETH').unitScale);
const inSys = (amountWei) => BigInt(amountWei) / CETH_SCALE;
const CETH_FLOOR = 100000000000000n / CETH_SCALE;

test('config: Sepolia pilot pool + cETH', () => {
  const c = getConfidentialDeployment('signet');
  assert.match(c.pool, /^0x[0-9a-fA-F]{40}$/, 'pool address pinned');
  assert.equal(c.chainId, 11155111);
  assert.ok(Number.isInteger(c.deployBlock) && c.deployBlock > 0, 'deployBlock pinned');
  const ceth = c.assets.find((a) => a.ticker === 'cETH');
  assert.ok(ceth, 'cETH registered');
  assert.equal(ceth.assetId, '0x2a0f3cb492f4add38bada8b7ef18de79445846ce7c5b7dc1c4b0d768467a04c2');
  assert.equal(ceth.underlying, '0x0000000000000000000000000000000000000000');
});

test('account: deterministic, domain-separated Sepolia EVM derivation', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const priv = '0x' + '11'.repeat(32);
  const a1 = ux.account(priv);
  const a2 = ux.account(priv);
  assert.match(a1.address, /^0x[0-9a-f]{40}$/);
  assert.equal(a1.address, a2.address, 'deterministic');
  assert.notEqual(a1.priv.toLowerCase(), priv.toLowerCase(), 'EVM key is domain-separated, not the wallet key');
});

test('fetchEvents: one read of the pool\'s events from the deploy block serves every scan, each narrowed to what it asked for', async () => {
  const ev0 = makeConfidentialEvmLog({ keccak256: keccak_256 });
  const head = Number(DEPLOY_BLOCK) + 1000;
  const w = (v) => BigInt(v).toString(16).padStart(64, '0');
  const wrapLog = { address: POOL, blockNumber: '0x' + (head - 700).toString(16), logIndex: '0x0', transactionHash: '0x' + '01'.repeat(32), topics: [ev0.TOPIC0.Wrap, '0x' + '0d'.repeat(32), '0x' + '0a'.repeat(32)], data: '0x' + w(5) };
  const reads = [];
  const ux = makeConfidentialPoolUx({
    ...deps,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.method === 'eth_blockNumber') return { ok: true, json: async () => ({ result: '0x' + head.toString(16) }) };
      reads.push(body);
      if (body.method !== 'eth_getLogs') return { ok: true, json: async () => ({ result: '0x0' }) };
      const { fromBlock, toBlock } = body.params[0], b = Number(BigInt(wrapLog.blockNumber));
      return { ok: true, json: async () => ({ result: b >= Number(BigInt(fromBlock)) && b <= Number(BigInt(toBlock)) ? [wrapLog] : [] }) };
    },
  });
  assert.deepEqual(await ux.fetchEvents(), [], 'the note stream alone leaves the deposit out');
  const q = reads[0];
  assert.equal(q.method, 'eth_getLogs');
  assert.equal(q.params[0].address, POOL);
  assert.equal(q.params[0].fromBlock, '0x' + (DEPLOY_BLOCK).toString(16));
  assert.equal(q.params[0].toBlock, '0x' + head.toString(16), 'the whole range in one request');
  for (const t of ['LeavesInserted', 'NullifiersSpent', 'LockLeavesInserted', 'Wrap', 'CdpPositionInserted', 'CrossOutRecorded']) {
    assert.ok(q.params[0].topics[0].includes(ev0.TOPIC0[t]), `the one query reads ${t}`);
  }
  const withWraps = await ux.fetchEvents({ include: ['wraps'] });
  assert.equal(withWraps.length, 1);
  assert.equal(withWraps[0].type, 'Wrap', 'a scan that asks for deposits gets them');
  const logReads = reads.filter((r) => r.method === 'eth_getLogs');
  assert.equal(logReads.length, 2);
  assert.equal(logReads[1].params[0].fromBlock, '0x' + (head - 63).toString(16), 'the second scan re-reads only the last 64 blocks, not the history');
});

test('fetchEvents: scans that ask at the same moment share one walk of the history', async () => {
  const head = Number(DEPLOY_BLOCK) + 1000;
  const reads = [];
  const ux = makeConfidentialPoolUx({
    ...deps,
    logStore: null,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.method === 'eth_blockNumber') return { ok: true, json: async () => ({ result: '0x' + head.toString(16) }) };
      if (body.method === 'eth_getLogs') { reads.push(body.params[0]); await new Promise((r) => setTimeout(r, 25)); return { ok: true, json: async () => ({ result: [] }) }; }
      return { ok: true, json: async () => ({ result: '0x0' }) };
    },
  });
  const got = await Promise.all([ux.fetchEvents(), ux.fetchEvents({ include: ['wraps'] }), ux.fetchEvents({ include: ['wraps', 'bonds'] })]);
  assert.deepEqual(got.map((g) => g.length), [0, 0, 0]);
  const full = reads.filter((r) => r.fromBlock === '0x' + DEPLOY_BLOCK.toString(16));
  assert.equal(full.length, 1, 'the history is walked once, not once for each scan that asked');
  assert.ok(reads.length >= 1 && reads.length <= 3, `the two that waited read at most what the first did not (${reads.length} reads)`);   // a waiter whose read is already covered by the one before it reads nothing
  for (const r of reads.filter((x) => !full.includes(x))) assert.equal(r.fromBlock, '0x' + (head - 63).toString(16), 'the last 64 blocks');
});

test('fetchEvents: a scan that waited, and asked for the head the first one read to, takes its answer and reads nothing more', async () => {
  const head = Number(DEPLOY_BLOCK) + 1000;
  const reads = [];
  const ux = makeConfidentialPoolUx({
    ...deps,
    logStore: null,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.method === 'eth_blockNumber') return { ok: true, json: async () => ({ result: '0x' + head.toString(16) }) };
      if (body.method === 'eth_getLogs') { reads.push(body.params[0]); await new Promise((r) => setTimeout(r, 25)); return { ok: true, json: async () => ({ result: [] }) }; }
      return { ok: true, json: async () => ({ result: '0x0' }) };
    },
  });
  await Promise.all([ux.fetchEvents(), ux.fetchEvents(), ux.fetchEvents(), ux.fetchEvents()]);
  assert.equal(reads.length, 1, `one walk of the history for four scans at the same head, and no re-read of the last 64 blocks for the ones that waited (${reads.length} reads)`);
  // a scan that asks after that read finished, and is not one that waited, still looks at the chain: the last 64 blocks, as ever
  await ux.fetchEvents();
  assert.equal(reads.length, 2);
  assert.equal(reads[1].fromBlock, '0x' + (head - 63).toString(16));
});

test('fetchEvents: a scan that waited but asked for a newer head than the first one read to reads the blocks after it again', async () => {
  let head = Number(DEPLOY_BLOCK) + 1000;
  const reads = [];
  const ux = makeConfidentialPoolUx({
    ...deps,
    logStore: null,
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      if (body.method === 'eth_blockNumber') return { ok: true, json: async () => ({ result: '0x' + (head++).toString(16) }) };   // every ask for the head finds a newer one
      if (body.method === 'eth_getLogs') { reads.push(body.params[0]); await new Promise((r) => setTimeout(r, 25)); return { ok: true, json: async () => ({ result: [] }) }; }
      return { ok: true, json: async () => ({ result: '0x0' }) };
    },
  });
  await Promise.all([ux.fetchEvents(), ux.fetchEvents(), ux.fetchEvents()]);
  const full = reads.filter((r) => r.fromBlock === '0x' + DEPLOY_BLOCK.toString(16));
  assert.equal(full.length, 1, 'the history is still walked once');
  const tails = reads.filter((r) => !full.includes(r));
  assert.ok(tails.length >= 1, `a scan whose head is newer than the finished read's looks at the chain for the blocks after it (${reads.length} reads)`);
  for (const r of tails) assert.ok(parseInt(r.toBlock, 16) > Number(DEPLOY_BLOCK) + 1000, 'and reads up to its own head');
});

// A chain of LeavesInserted logs (one leaf each, empty memos) at the given block offsets from the deploy block, served
// per endpoint by `serve(url, from, to)`: a result, or { error } for a JSON-RPC error, or a thrown error for no answer.
const LEAVES_T0 = makeConfidentialEvmLog({ keccak256: keccak_256 }).TOPIC0.LeavesInserted;
const hexw = (v) => BigInt(v).toString(16).padStart(64, '0');
const leafLog = (i, at) => ({
  address: POOL, blockNumber: '0x' + (Number(DEPLOY_BLOCK) + at).toString(16), logIndex: '0x0', transactionHash: '0x' + hexw(i + 1),
  topics: [LEAVES_T0, '0x' + hexw(i)], data: '0x' + hexw(0x40) + hexw(0x80) + hexw(1) + hexw(0xabc + i) + hexw(1) + hexw(0x20) + hexw(0),
});
function logChain({ logs, head, serve, leafCount = null }) {
  const asked = [];
  const within = (from, to) => logs.filter((l) => { const b = Number(BigInt(l.blockNumber)); return b >= from && b <= to; });
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    const reply = (obj) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, ...obj }) });
    if (body.method === 'eth_blockNumber') return reply({ result: '0x' + head().toString(16) });
    if (body.method === 'eth_call' && body.params[0].data === '0x0be4f422') {
      asked.push({ url, method: 'nextLeafIndex', block: Number(BigInt(body.params[1])) });
      return reply({ result: '0x' + hexw(leafCount == null ? logs.length : leafCount) });
    }
    if (body.method !== 'eth_getLogs') return reply({ result: '0x0' });
    const from = Number(BigInt(body.params[0].fromBlock)), to = Number(BigInt(body.params[0].toBlock));
    asked.push({ url, method: 'eth_getLogs', from, to });
    const r = serve(url, from, to);
    if (r instanceof Error) throw r;
    return reply(r && r.error ? { error: { code: -32000, message: r.error } } : { result: within(from, to) });
  };
  return { fetchImpl, asked };
}

test('log reads: the whole range where an endpoint allows it, within its cap where it names one, and an endpoint that does not answer goes to the back', async () => {
  const d = Number(DEPLOY_BLOCK), head = d + 2000;
  const logs = [leafLog(0, 5), leafLog(1, 900), leafLog(2, 1999)];
  const [capped, ...dead] = SIGNET.rpcs;
  const { fetchImpl, asked } = logChain({
    logs, head: () => head,
    serve: (url, from, to) => (url !== capped ? new Error('connect ECONNREFUSED')
      : to - from + 1 > 800 ? { error: "Invalid eth_getLogs request. 'fromBlock'-'toBlock' range too large. Max range: 800" } : null),
  });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl, logStore: null });
  const evs = await ux.fetchEvents();
  assert.deepEqual(evs.map((e) => e.firstLeafIndex), [0, 1, 2], 'every log, in chain order');
  const served = asked.filter((a) => a.method === 'eth_getLogs' && a.url === capped && a.to - a.from + 1 <= 800);
  assert.deepEqual(served.map((a) => [a.from - d, a.to - d]), [[0, 799], [800, 1599], [1600, 2000]], 'read in 800-block windows once the endpoint named its cap');
  assert.equal(asked.filter((a) => a.url === capped && a.to - a.from + 1 > 800).length, 1, 'the cap is learned once, not re-discovered per window');
  for (const u of dead) assert.equal(asked.filter((a) => a.url === u).length, 1, `${u} failed once, then waited at the back`);
});

test('log reads: an answer too large to return is split until it fits', async () => {
  const d = Number(DEPLOY_BLOCK), head = d + 1000;
  const logs = [leafLog(0, 10), leafLog(1, 400), leafLog(2, 990)];
  const { fetchImpl, asked } = logChain({
    logs, head: () => head, serve: (_url, from, to) => (to - from + 1 > 300 ? { error: 'query returned more than 10000 results' } : null),
  });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl, logStore: null });
  assert.deepEqual((await ux.fetchEvents()).map((e) => e.firstLeafIndex), [0, 1, 2]);
  const ok = asked.filter((a) => a.method === 'eth_getLogs' && a.to - a.from + 1 <= 300).sort((a, b) => a.from - b.from);
  assert.equal(ok[0].from, d, 'from the deploy block');
  assert.equal(ok.at(-1).to, head, 'to the head');
  ok.slice(1).forEach((a, i) => assert.equal(a.from, ok[i].to + 1, 'windows follow on with no gap or overlap'));
});

test('log reads: chain-final logs are kept between visits, checked against the pool\'s leaf count, and read again when they have a gap', async () => {
  const d = Number(DEPLOY_BLOCK);
  const kept = new Map();
  const logStore = { get: async (k) => kept.get(k), put: async (k, v) => { kept.set(k, structuredClone(v)); }, del: async (k) => { kept.delete(k); } };
  const logs = [leafLog(0, 5), leafLog(1, 100), leafLog(2, 450)];
  let head = d + 500;
  const first = logChain({ logs, head: () => head, serve: () => null });
  const ux1 = makeConfidentialPoolUx({ ...deps, fetchImpl: first.fetchImpl, logStore });
  assert.equal((await ux1.fetchEvents()).length, 3);
  await new Promise((r) => setTimeout(r, 0));
  const rec = [...kept.values()][0];
  assert.equal(rec.finalTo, head - 64, 'kept up to 64 blocks behind the head');
  assert.deepEqual(rec.logs.map((l) => Number(BigInt(l.topics[1]))), [0, 1], 'only what is final is kept');

  // The next visit reads only what came after the kept part, and checks the whole stream against the pool.
  head = d + 600;
  logs.push(leafLog(3, 580));
  const second = logChain({ logs, head: () => head, serve: () => null });
  const ux2 = makeConfidentialPoolUx({ ...deps, fetchImpl: second.fetchImpl, logStore });
  assert.deepEqual((await ux2.fetchEvents()).map((e) => e.firstLeafIndex), [0, 1, 2, 3]);
  const reads = second.asked.filter((a) => a.method === 'eth_getLogs');
  assert.deepEqual(reads.map((a) => [a.from - d, a.to - d]), [[500 - 64 + 1, 600]], 'one read of the unkept tail');
  assert.deepEqual(second.asked.filter((a) => a.method === 'nextLeafIndex').map((a) => a.block), [head], 'checked at the block read to');

  // A kept stream with a leaf missing does not add up: it is read again from the deploy block.
  await new Promise((r) => setTimeout(r, 0));
  for (const v of kept.values()) v.logs = v.logs.filter((l) => Number(BigInt(l.topics[1])) !== 1);
  const third = logChain({ logs, head: () => head, serve: () => null });
  const ux3 = makeConfidentialPoolUx({ ...deps, fetchImpl: third.fetchImpl, logStore });
  assert.deepEqual((await ux3.fetchEvents()).map((e) => e.firstLeafIndex), [0, 1, 2, 3], 'the gap is filled');
  assert.ok(third.asked.some((a) => a.method === 'eth_getLogs' && a.from === d), 'by reading from the deploy block');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([...kept.values()][0].logs.map((l) => Number(BigInt(l.topics[1]))), [0, 1, 2], 'and what is kept is whole again');
});

test('balance: empty pool -> zero, no off-chain storage', async () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => ({ ok: true, json: async () => ({ result: [] }) }) });
  const b = await ux.balance('0x' + '22'.repeat(32));
  assert.deepEqual(b.notes, []);
  assert.deepEqual(b.byAsset, {});
  assert.deepEqual(b.poolStats, { totalNotesCreated: 0, totalNullifiersSpent: 0, outstandingNotes: 0 }, 'an empty event stream is a real zero, not undefined');
});

// poolStatsFromEvents backs the Send tab's "shielded notes currently in the pool" line — derived from the
// SAME event stream balance() already fetches (no extra RPC round trip). Unit-tested directly on
// already-decoded event shapes (confidential-evm-log.js's own decoder is tested elsewhere), covering:
// several settles' firstLeafIndex advancing the running total, an out-of-order stream (max, not sum, of
// firstLeafIndex+leaves.length), and spends never pushing the outstanding count negative.
test('poolStatsFromEvents: derives created/spent/outstanding from a LeavesInserted+NullifiersSpent stream', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  assert.deepEqual(ux.poolStatsFromEvents([]), { totalNotesCreated: 0, totalNullifiersSpent: 0, outstandingNotes: 0 });

  const events = [
    { type: 'LeavesInserted', firstLeafIndex: 0, leaves: ['0x1', '0x2'] },   // running total → 2
    { type: 'NullifiersSpent', nullifiers: ['0xa'] },                        // spent → 1
    { type: 'LeavesInserted', firstLeafIndex: 2, leaves: ['0x3', '0x4', '0x5'] }, // running total → 5
    { type: 'NullifiersSpent', nullifiers: [] },                             // an ordinary transfer's own change leg, zero nullifiers, must not crash
  ];
  assert.deepEqual(ux.poolStatsFromEvents(events), { totalNotesCreated: 5, totalNullifiersSpent: 1, outstandingNotes: 4 });

  // Out-of-chain-order stream (a caller merging pages) — total is the MAX end index seen, not the count of
  // events, since a re-org/duplicate fetch could otherwise double count.
  const outOfOrder = [
    { type: 'LeavesInserted', firstLeafIndex: 2, leaves: ['0x3', '0x4', '0x5'] }, // end = 5
    { type: 'LeavesInserted', firstLeafIndex: 0, leaves: ['0x1', '0x2'] },        // end = 2, must not override the higher total
  ];
  assert.equal(ux.poolStatsFromEvents(outOfOrder).totalNotesCreated, 5);

  // More nullifiers than leaves (can't happen on a real chain — the contract's ReserveFloorBreach forbids
  // it — but a defensive stat must never go negative from a malformed/partial event window).
  const overspent = [
    { type: 'LeavesInserted', firstLeafIndex: 0, leaves: ['0x1'] },
    { type: 'NullifiersSpent', nullifiers: ['0xa', '0xb'] },
  ];
  assert.equal(ux.poolStatsFromEvents(overspent).outstandingNotes, 0, 'never negative');
});

test('rpc: falls over to the next endpoint on failure', async () => {
  let calls = 0;
  const ux = makeConfidentialPoolUx({
    ...deps,
    fetchImpl: async (url) => { calls++; if (calls === 1) throw new Error('down'); return { ok: true, json: async () => ({ result: '0x1' }) }; },
  });
  const r = await ux.rpc('eth_blockNumber', []);
  assert.equal(r, '0x1');
  assert.equal(calls, 2, 'used the fallback after the first RPC threw');
});

test('tickerOf: resolves cETH, null for unknown', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  assert.equal(ux.tickerOf('0x2a0f3cb492f4add38bada8b7ef18de79445846ce7c5b7dc1c4b0d768467a04c2'), 'cETH');
  assert.equal(ux.tickerOf('0xdead'), null);
});

test('buildWrap: coherent note + pool.wrap calldata', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '33'.repeat(32);
  const amountWei = '1000000000000000'; // 0.001 ETH; in-system value = amountWei / cETH scale
  const w = ux.buildWrap({ walletPriv, amountWei, ticker: 'cETH', index: 0 });
  // the commitment re-derives from the opening
  const { cx, cy } = ux.pool.commitXY(BigInt(w.note.value), w.note.blinding);
  assert.equal(cx, w.note.cx);
  assert.equal(cy, w.note.cy);
  assert.equal(BigInt(w.note.value), inSys(amountWei));
  assert.equal(w.leaf, ux.pool.leaf(w.note.asset, cx, cy, w.note.owner));
  assert.equal(w.to, POOL);
  assert.equal(w.amount, amountWei);
  // calldata = 4-byte selector + 3 × 32-byte words (assetId, amount, commit) — the raw coords + owner
  // are NOT in calldata; only commit = keccak(Cx‖Cy‖owner) is, so the note's ν stays uncomputable.
  assert.equal(w.calldata.length, 2 + 2 * (4 + 3 * 32));
  assert.equal(w.commit, ux.pool.depositCommit(cx, cy, w.note.owner));
  const cd = w.calldata.toLowerCase();
  for (const secret of [cx, cy, w.note.owner]) {
    assert.ok(!cd.includes(secret.toLowerCase().replace(/^0x/, '')), 'raw commitment coord/owner must not appear in wrap calldata');
  }
  // the depositId still binds value over the digest (the on-chain no-inflation gate)
  assert.equal(w.depositId, ux.pool.depositId(w.note.asset, BigInt(w.note.value), cx, cy, w.note.owner));
  // rejects misaligned / non-positive amounts
  assert.throws(() => ux.buildWrap({ walletPriv, amountWei: '0', ticker: 'cETH' }));
});

test('buildWrap + recovery round-trip: the wrapped note recovers seed-only from its leaf+memo', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '33'.repeat(32);
  const amountWei = '1000000000000000';
  const w = ux.buildWrap({ walletPriv, amountWei, ticker: 'cETH', index: 0 });
  // synthesize the LeavesInserted event the box emits at OP_WRAP settle, then scan with the wallet key
  const events = [{ type: 'LeavesInserted', firstLeafIndex: 0, leaves: [w.leaf], memos: [w.memo] }];
  const notes = ux.indexer.recover(events, walletPriv);
  assert.equal(notes.length, 1, 'wrapped note recovered from chain + seed alone');
  assert.equal(BigInt(notes[0].value), inSys(amountWei));
  assert.equal(notes[0].cx.toLowerCase(), w.note.cx.toLowerCase());
});

test('buildWrap: the output passes the recovery guard, and a stripped memo is caught before submit', async () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const { makeRecoveryGuard } = await import('../dapp/confidential-recovery-guard.js');
  const guard = makeRecoveryGuard({ memo: ux.indexer._memo });
  const w = ux.buildWrap({ walletPriv: '0x' + '33'.repeat(32), amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  // buildWrap routes its seal through the guard and exposes the aligned outputs/memos it validated.
  assert.equal(w.outputs.length, 1, 'one output descriptor');
  assert.equal(w.memos.length, 1, 'one aligned memo');
  assert.equal(w.memos[0], w.memo, 'singular memo == memos[0] (back-compat)');
  guard.assertOutputsRecoverable({ leaves: [w.leaf], outputs: w.outputs, memos: w.memos });
  // a memo-sealed (non-seed-derived) output with its memo stripped is an unrecoverable leaf — the
  // submit-time tripwire rejects it BEFORE it can reach the chain (= permanent fund loss).
  assert.throws(
    () => guard.assertOutputsRecoverable({ leaves: [w.leaf], outputs: w.outputs, memos: ['0x'] }),
    /unrecoverable|recovery channel/,
    'a wrap output with its memo stripped is rejected at submit'
  );
});

test('buildUnwrap: gasless exit splits value into net + relay fee, op matches the box harness', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '44'.repeat(32);
  const amountWei = '1000000000000000'; // 0.001 ETH
  const w = ux.buildWrap({ walletPriv, amountWei, ticker: 'cETH', index: 0 });
  const events = [{ type: 'LeavesInserted', firstLeafIndex: 0, leaves: [w.leaf], memos: [w.memo] }];
  const note = ux.indexer.recover(events, walletPriv)[0];

  // fee = max(floor, ceil(0.3%)); the per-asset wei floor (1e14 wei ÷ unitScale) dominates a small exit
  const q = ux.quoteUnwrapFee(note.value, 'cETH');
  assert.equal(q.fee, CETH_FLOOR, 'floor fee dominates small exit');
  assert.equal(q.net, inSys(amountWei) - CETH_FLOOR, 'user receives value − fee');
  assert.equal(q.fee + q.net, BigInt(note.value), 'fee + net == proven value (conserved)');

  const built = ux.buildUnwrap({ note, walletPriv });
  assert.equal(built.fee, q.fee);
  assert.equal(built.net, q.net);
  // op shape == the fields exec-unwrap.rs reads (same stdin order as the guest)
  assert.equal(built.op.spendRoot, note.root);
  assert.equal(built.op.asset, note.asset);
  assert.equal(built.op.value, String(note.value));
  assert.equal(built.op.fee, q.fee.toString());
  assert.equal(built.op.leafIndex, 0);
  assert.ok(Array.isArray(built.op.path) && built.op.path.length > 0, 'membership path present');
  assert.equal(built.op.recipient, ux.account(walletPriv).address.toLowerCase(), 'defaults to the user EVM account');
  // chainBinding == keccak(abi.encodePacked(chainid, pool)) — what the contract stamps + the guest commits
  const cid = (11155111n).toString(16).padStart(64, '0');
  const addr = POOL.replace(/^0x/, '').toLowerCase();
  const expect = '0x' + Buffer.from(keccak_256(Uint8Array.from((cid + addr).match(/../g).map((h) => parseInt(h, 16))))).toString('hex');
  assert.equal(built.op.chainBinding, expect, 'chainBinding = keccak(chainid‖pool)');
});

test('buildUnwrap selfSettle: no-fee exit preserved — full value to recipient, fee 0', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '55'.repeat(32);
  const w = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  const events = [{ type: 'LeavesInserted', firstLeafIndex: 0, leaves: [w.leaf], memos: [w.memo] }];
  const note = ux.indexer.recover(events, walletPriv)[0];

  const self = ux.buildUnwrap({ note, walletPriv, selfSettle: true });
  assert.equal(self.fee, 0n, 'self-settle pays no fee');
  assert.equal(self.net, BigInt(note.value), 'full value exits to the recipient');
  assert.equal(self.op.fee, '0', 'witness carries fee = 0 (guest: net = value, no FeePayment)');

  // a dust note that can't be relayed gaslessly CAN still self-settle (fee 0). Use a REAL note (proper
  // blinding + commitment) so the opening sigma is well-formed — a real note never has a zero blinding.
  const z = '0x' + '00'.repeat(32);
  const asset0 = getConfidentialDeployment('signet').assets[0].assetId;
  const idd = ux.identity(walletPriv);
  const dn = ux.pool.deriveNote(idd.priv, asset0, 7);
  const dnBlind = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0');
  const dc = ux.pool.commitXY(50000000000000n, dnBlind);
  const dust = { asset: asset0, value: '50000000000000', root: z, cx: dc.cx, cy: dc.cy, owner: idd.owner, leafIndex: 0, path: [z], secret: dn.secret, blinding: dnBlind };
  const dustSelf = ux.buildUnwrap({ note: dust, walletPriv, selfSettle: true });
  assert.equal(dustSelf.fee, 0n);
  assert.equal(dustSelf.net, 50000000000000n, 'dust note exits in full when self-settled');
});

// A note + recipient pubkey suitable for driving ux.transfer with a mocked relay/RPC. Builds a REAL
// single-leaf Merkle tree so buildTransferOp's local membership self-check (input i must reconstruct
// spendRoot from leafIndex/path) passes — an arbitrary placeholder root/path throws "note witness is
// stale" for every caller of this fixture.
function transferFixture(ux, walletPriv) {
  const w = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  const events = [{ type: 'LeavesInserted', firstLeafIndex: 0, leaves: [w.leaf], memos: [w.memo] }];
  const note = ux.indexer.recover(events, walletPriv)[0];
  const tree = new ux.pool.Tree();
  const leafIndex = tree.insert(w.leaf);
  note.root = tree.root();
  note.path = tree.rootAndPath(leafIndex).path;
  note.leafIndex = leafIndex;
  // SELF-send: a native note's owner is keccak(nk ‖ dom), so only the holder of nk can mint a spendable
  // owner. These cases exercise relay DISPATCH (prove-vs-settle, who broadcasts), for which a self-send
  // is the valid vehicle; third-party payment is the stealth lock/claim path and is asserted separately.
  const recipientPubHex = ux.identity(walletPriv).pubHex;
  return { note, recipientPubHex };
}

// Routes relay submit / status / RPC through one fetch mock; records which legs fired.
function relayRpcMock(seen, submitStatus = 'proven', receiptStatus = '0x1') {
  return async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) { seen.submitMode = body && body.mode; obj = { jobId: 'j1', status: submitStatus }; }
    else if (String(url).includes('/confidential/status')) { obj = { jobId: 'j1', status: submitStatus, publicValues: '0xaa', proof: '0xbb' }; }
    else { const m = body && body.method; if (m === 'eth_sendRawTransaction') seen.broadcast = true; obj = { result: m === 'eth_gasPrice' ? '0x3b9aca00' : m === 'eth_sendRawTransaction' ? '0x' + 'cd'.repeat(32) : m === 'eth_getTransactionReceipt' ? { blockNumber: '0x1', status: receiptStatus } : '0x0' }; }
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  };
}

// A relay's proof carries the op's output leaves in its public values (the pool's PublicValues.leaves, which it emits as LeavesInserted):
// the answer a relay gives for the op it was sent. `honestLeaves` makes the mocked relay answer so; `pvWithLeaves` is that encoding.
const w32pv = (n) => BigInt(n).toString(16).padStart(64, '0');
const pvWithLeaves = (leaves) => '0x' + w32pv(32) + w32pv(0).repeat(4) + w32pv(160) + w32pv(leaves.length) + leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0')).join('');
function honestLeaves(ux, leavesOf = (spec) => spec.leaves || []) {
  const real = ux.relay.prove;
  ux.relay.prove = async (spec, w) => { const p = await real(spec, w); return p && p.publicValues ? { ...p, publicValues: pvWithLeaves(leavesOf(spec)) } : p; };
  return ux;
}

test('transfer selfRelay: a proof whose public values do not carry the op\'s leaves is not sent from the account', async () => {
  const seen = {};
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen, 'proven') });
  const walletPriv = '0x' + '66'.repeat(32);
  const { note, recipientPubHex } = transferFixture(ux, walletPriv);
  honestLeaves(ux, (spec) => ['0x' + '77'.repeat(32), ...spec.leaves.slice().reverse()]);
  const r = await ux.transfer({ walletPriv, notes: [note], recipientPubHex, amount: 40000n, selfRelay: true });
  assert.equal(seen.broadcast, true, 'every leaf of the op is there (others beside it too): sent');
  assert.match(r.txHash, /^0x[0-9a-f]{64}$/);
  for (const other of [(spec) => spec.leaves.slice(1), () => ['0x' + '77'.repeat(32)], () => []]) {
    const seen2 = {};
    const ux2 = makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen2, 'proven') });
    const f = transferFixture(ux2, walletPriv);
    honestLeaves(ux2, other);
    await assert.rejects(ux2.transfer({ walletPriv, notes: [f.note], recipientPubHex: f.recipientPubHex, amount: 40000n, selfRelay: true }), (e) => e.code === 'wrong_proof' && /nothing was sent/.test(e.message));
    assert.equal(seen2.broadcast, undefined, 'nothing broadcast');
  }
  const seen3 = {};
  const ux3 = makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen3, 'proven') });
  const f3 = transferFixture(ux3, walletPriv);
  await assert.rejects(ux3.transfer({ walletPriv, notes: [f3.note], recipientPubHex: f3.recipientPubHex, amount: 40000n, selfRelay: true }), (e) => e.code === 'wrong_proof');
  assert.equal(seen3.broadcast, undefined, 'public values that do not read as the pool\'s are not sent either');
});

test('transfer selfRelay: box proves (mode=prove) then broadcasts settle from the user EOA', async () => {
  const seen = {};
  const ux = honestLeaves(makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen, 'proven') }));
  const walletPriv = '0x' + '66'.repeat(32);
  const { note, recipientPubHex } = transferFixture(ux, walletPriv);
  const r = await ux.transfer({ walletPriv, notes: [note], recipientPubHex, amount: 40000n, selfRelay: true });
  assert.equal(seen.submitMode, 'prove', 'self-relay submits a PROVE-only job (no settler)');
  assert.equal(seen.broadcast, true, 'self-relay broadcasts settle() from the user EOA');
  assert.equal(r.from, ux.account(walletPriv).address, 'settle sent from the user EVM account');
  assert.match(r.txHash, /^0x[0-9a-f]{64}$/);
});

test('transfer selfRelay: a settle that reverts on chain is an error, not a success with a hash', async () => {
  const seen = {};
  const ux = honestLeaves(makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen, 'proven', '0x0') }));
  const walletPriv = '0x' + '66'.repeat(32);
  const { note, recipientPubHex } = transferFixture(ux, walletPriv);
  await assert.rejects(
    () => ux.transfer({ walletPriv, notes: [note], recipientPubHex, amount: 40000n, selfRelay: true }),
    (e) => e.reverted === true && /reverted on chain/.test(e.message),
  );
  assert.equal(seen.broadcast, true, 'it was sent; the receipt said it changed nothing');
});

test('transfer self-send: every output is spendable with the nk sealed into its own memo', () => {
  // Same class of check as buildWrapTransferOp's spendability assertion: the recipient output's owner is
  // H(recvNk) (fresh per send), and its memo must carry recvNk — not id.secret, the wallet-constant nk the
  // CHANGE output correctly uses. The leaf-hash authenticator never checks `secret`, so a mismatch here
  // decrypts fine and looks recovered, then is permanently unspendable only once someone tries to spend it.
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '44'.repeat(32);
  const { note, recipientPubHex } = transferFixture(ux, walletPriv);
  const built = ux.buildTransferOp({ walletPriv, notes: [note], recipientPubHex, amount: 40000n });
  assert.equal(built.outputs.length, 2, 'recipient + change (note value exceeds the sent amount)');
  for (const o of built.outputs) {
    assert.equal(ux.pool.nkToOwner(o.secret).toLowerCase(), String(o.owner).toLowerCase(),
      `output owned by ${o.owner} must be spendable with the nk sealed into its own memo`);
  }
});

test('transfer refuses a third-party recipient (it would mint an unspendable note)', () => {
  // A native note's owner is keccak(nk ‖ dom) — a hash, not a curve point — so a sender cannot derive an
  // owner without knowing nk, and nk is spend authority. Publishing the recipient's pubkey as owner mints a
  // note no nk hashes to: unspendable forever, on an immutable vkey. The client must fail closed and send
  // callers to stealth lock/claim, where the RECIPIENT chooses the owner.
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '33'.repeat(32);
  const { note } = transferFixture(ux, walletPriv);
  const stranger = ux.identity('0x' + '77'.repeat(32)).pubHex;
  assert.throws(
    () => ux.buildTransferOp({ walletPriv, notes: [note], recipientPubHex: stranger, amount: 40000n }),
    /third party|stealth/i,
  );
});

test('transfer default: relays the settle (no prove, no user broadcast)', async () => {
  const seen = {};
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen, 'settled') });
  const walletPriv = '0x' + '66'.repeat(32);
  const { note, recipientPubHex } = transferFixture(ux, walletPriv);
  await ux.transfer({ walletPriv, notes: [note], recipientPubHex, amount: 40000n });
  assert.equal(seen.submitMode, undefined, 'default path submits a settle job (no prove mode)');
  assert.notEqual(seen.broadcast, true, 'default path never broadcasts from the user EOA');
});

test('quoteUnwrapFee: percent dominates a large exit; a dust note is rejected for gasless exit', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  // 1 ETH: 0.3% = 3e15 > floor 1e14 → percent applies
  const big = ux.quoteUnwrapFee(1000000000000000000n, 'cETH');
  assert.equal(big.fee, 3000000000000000n, '0.3% of 1e18');
  assert.equal(big.net, 997000000000000000n);
  // a note at/under the floor can't be relayed (the fee would eat it) → buildUnwrap throws
  const z = '0x' + '00'.repeat(32);
  const dust = { asset: getConfidentialDeployment("signet").assets[0].assetId, value: "5000", root: z, cx: z, cy: z, owner: z, leafIndex: 0, path: [z], secret: z, blinding: z };
  assert.throws(() => ux.buildUnwrap({ note: dust, walletPriv: '0x' + '44'.repeat(32) }), /too small/);
});

test('wrap: signs an EIP-1559 deposit tx (no broadcast)', async () => {
  const ux = makeConfidentialPoolUx({
    ...deps,
    fetchImpl: async (_url, opts) => {
      const m = JSON.parse(opts.body).method;
      const result = m === 'eth_getTransactionCount' ? '0x0' : m === 'eth_gasPrice' ? '0x3b9aca00' : m === 'eth_blockNumber' ? '0x' + Number(DEPLOY_BLOCK).toString(16) : m === 'eth_getLogs' ? [] : '0x';
      return { ok: true, json: async () => ({ result }) };
    },
  });
  const walletPriv = '0x' + '33'.repeat(32);
  const r = await ux.wrap({ walletPriv, amountWei: '1000000000000000', broadcast: false });
  assert.match(r.signedRaw, /^0x02/, 'EIP-1559 typed-tx envelope');
  assert.equal(r.txHash, null);
  assert.equal(r.from, ux.account(walletPriv).address);
});

// A chain that serves the pool's Wrap logs (filtered by the requested topics) and the reads a wrap needs.
const evmLogForWrap = makeConfidentialEvmLog({ keccak256: keccak_256 });
const wrapWord = (v) => BigInt(v).toString(16).padStart(64, '0');
function wrapChain({ deposits = [], failLogs = false } = {}) {
  const logs = deposits.map((d, i) => ({
    address: POOL, blockNumber: '0x' + (Number(DEPLOY_BLOCK) + 1 + i).toString(16), logIndex: '0x0', transactionHash: '0x' + String(i + 1).padStart(64, '0'),
    topics: [evmLogForWrap.TOPIC0.Wrap, d.depositId, d.assetId], data: '0x' + wrapWord(d.amount),
  }));
  const seen = { getLogs: [] };
  const fetchImpl = async (_url, opts) => {
    const { method, params } = JSON.parse(opts.body);
    if (method === 'eth_getLogs') {
      seen.getLogs.push(params[0]);
      if (failLogs) return { ok: false, status: 500, json: async () => ({}) };
      const t = params[0].topics;
      const from = Number(BigInt(params[0].fromBlock)), to = Number(BigInt(params[0].toBlock));
      const hit = logs.filter((l) => Number(BigInt(l.blockNumber)) >= from && Number(BigInt(l.blockNumber)) <= to
        && (t[0] == null || t[0] === l.topics[0]) && (t[2] == null || t[2] === l.topics[2]));
      return { ok: true, json: async () => ({ result: hit }) };
    }
    const result = method === 'eth_blockNumber' ? '0x' + (Number(DEPLOY_BLOCK) + 20).toString(16)
      : method === 'eth_getTransactionCount' ? '0x0' : method === 'eth_gasPrice' ? '0x3b9aca00' : '0x0';
    return { ok: true, json: async () => ({ result }) };
  };
  return { fetchImpl, seen };
}

test('wrap: takes the next unused derivation index, and honors an explicit one', async () => {
  const walletPriv = '0x' + '34'.repeat(32);
  const probe = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const assetId = probe.assetByTicker.cETH.assetId;
  const first = probe.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  const second = probe.buildWrap({ walletPriv, amountWei: '3000000000000000', ticker: 'cETH', index: 1 });
  assert.equal(first.index, 0);
  assert.notEqual(first.note.secret, second.note.secret, 'each index derives its own note secret');
  assert.notEqual(first.note.blinding, second.note.blinding, 'and its own blinding');

  // No deposits yet: index 0. Another wallet's deposit at index 0 does not use this wallet's index.
  const other = probe.buildWrap({ walletPriv: '0x' + '35'.repeat(32), amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  let chain = wrapChain({ deposits: [{ depositId: other.depositId, assetId, amount: 10n ** 15n }] });
  let ux = makeConfidentialPoolUx({ ...deps, fetchImpl: chain.fetchImpl });
  assert.equal((await ux.wrap({ walletPriv, amountWei: '1000000000000000', broadcast: false })).index, 0);

  // Index 0 already holds a deposit (of another amount): the next wrap moves to 1, and 1 is used once it lands.
  chain = wrapChain({ deposits: [{ depositId: first.depositId, assetId, amount: 10n ** 15n }] });
  ux = makeConfidentialPoolUx({ ...deps, fetchImpl: chain.fetchImpl });
  const w = await ux.wrap({ walletPriv, amountWei: '3000000000000000', broadcast: false });
  assert.equal(w.index, 1);
  assert.equal(w.depositId, second.depositId, 'the deposit is the one index 1 derives');
  assert.ok(chain.seen.getLogs.every((f) => f.topics[2] === assetId), 'only this asset\'s deposits are read');
  chain = wrapChain({ deposits: [{ depositId: first.depositId, assetId, amount: 10n ** 15n }, { depositId: second.depositId, assetId, amount: 3n * 10n ** 15n }] });
  ux = makeConfidentialPoolUx({ ...deps, fetchImpl: chain.fetchImpl });
  assert.equal((await ux.wrap({ walletPriv, amountWei: '5000000000000000', broadcast: false })).index, 2);

  // An explicit index is used as given and reads no deposits.
  chain = wrapChain({ deposits: [{ depositId: first.depositId, assetId, amount: 10n ** 15n }] });
  ux = makeConfidentialPoolUx({ ...deps, fetchImpl: chain.fetchImpl });
  const pinned = await ux.wrap({ walletPriv, amountWei: '1000000000000000', index: 0, broadcast: false });
  assert.equal(pinned.index, 0);
  assert.equal(chain.seen.getLogs.length, 0);
});

test('wrap: wraps sent back to back take different indexes before the first one lands', async () => {
  const walletPriv = '0x' + '36'.repeat(32);
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: wrapChain().fetchImpl });
  const a = await ux.wrap({ walletPriv, amountWei: '1000000000000000', broadcast: false });
  const b = await ux.wrap({ walletPriv, amountWei: '1000000000000000', broadcast: false });
  const [c, d] = await Promise.all([
    ux.wrap({ walletPriv, amountWei: '1000000000000000', broadcast: false }),
    ux.wrap({ walletPriv, amountWei: '1000000000000000', broadcast: false }),
  ]);
  assert.deepEqual([a.index, b.index].concat([c.index, d.index].sort()), [0, 1, 2, 3]);
  assert.equal(new Set([a, b, c, d].map((w) => w.depositId)).size, 4, 'four distinct deposit ids');
  assert.equal(new Set([a, b, c, d].map((w) => w.note.secret)).size, 4, 'four distinct note secrets');
});

test('wrap: an unreadable deposit history fails the wrap instead of guessing an index; an explicit index still wraps', async () => {
  // The device hint cannot see indexes another device used, so without the chain scan no index is known safe.
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: wrapChain({ failLogs: true }).fetchImpl });
  await assert.rejects(
    ux.wrap({ walletPriv: '0x' + '37'.repeat(32), amountWei: '1000000000000000', broadcast: false }),
    /could not read this asset's wrap deposits.*pass an explicit index/,
  );
  const r = await ux.wrap({ walletPriv: '0x' + '37'.repeat(32), amountWei: '1000000000000000', broadcast: false, index: 0 });
  assert.equal(r.index, 0);
});

test('buildWrapTransferOp: deposit consumed into hidden recipient + change, conservation self-verifies', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '88'.repeat(32);
  // Self-send: a third-party recipient is refused (see the guard test below), because a pubkey-derived
  // owner would mint a note no nk hashes to and burn the wrapped ETH.
  const recipientPubHex = ux.identity(walletPriv).pubHex;
  const amountWei = '1000000000000000'; // 0.001 ETH; at cETH scale 1e10 the in-system value = amountWei/1e10
  // build() throws on conservation/range/recovery failure, so a returned op IS self-verified.
  const b = ux.buildWrapTransferOp({ walletPriv, amountWei, ticker: 'cETH', recipientPubHex, amount: 60000n });
  // recipient + change outputs sum to the deposit value inSys(amountWei) (fee 0): 60000 + 40000 = 100000
  assert.equal(b.op.outputs.length, 2, 'recipient + change');
  assert.equal(b.amount, 60000n);
  assert.equal(b.change, 40000n);
  assert.equal(b.fee, 0n);
  // deposit binding is identical to a plain buildWrap of the same deposit (same wallet-derived blinding) —
  // so the guest's deposit_id + opening sigma match either entrypoint.
  const w = ux.buildWrap({ walletPriv, amountWei, ticker: 'cETH', index: 0 });
  assert.equal(b.depositCommit, w.commit, 'deposit commit == buildWrap commit (reproducible deposit)');
  assert.equal(b.depositId, w.depositId, 'deposit id matches buildWrap');
  assert.ok(b.op.deposit.sigR && b.op.deposit.sigZ, 'deposit opening sigma present');
  // The received output is owned by keccak(nk ‖ dom) for a FRESH per-note nk — never the raw pubkey, which
  // is the shape the guest rejects (and which would strand the note forever). Asserting "not the pubkey"
  // is the point.
  const pubkeyOwner = '0x' + recipientPubHex.replace(/^0x/, '').slice(2, 66);
  assert.notEqual(b.op.outputs[0].owner, pubkeyOwner, 'received note must NOT be bound to a raw pubkey');
  assert.match(b.op.outputs[0].owner, /^0x[0-9a-f]{64}$/, 'owner is a 32-byte nk-derived digest');
  assert.notEqual(b.op.outputs[0].owner, b.op.outputs[1].owner, 'received and change notes use distinct nk (unlinkable)');
  // one aligned recovery memo per output (guard tripwire already ran inside build)
  assert.equal(b.memos.length, 2, 'one memo per output');
  assert.equal(b.leaves.length, 2);
  // SPENDABILITY, not just presence: the memo's sealed `secret` must be the nk that actually hashes to the
  // leaf's own `owner` — confidential-memo.js's leaf-hash authenticator checks (asset, cx, cy, owner) only,
  // never `secret`, so a wrong secret here would still decrypt and pass recovery, then be permanently
  // unspendable (nk_to_owner mismatch in the guest) only once someone tried to actually spend it. Sealing
  // the wallet-constant id.secret against this freshly-nk-owned output would be exactly that: recoverable,
  // never spendable.
  for (const o of b.outputs) {
    assert.equal(ux.pool.nkToOwner(o.secret).toLowerCase(), String(o.owner).toLowerCase(),
      `output owned by ${o.owner} must be spendable with the nk sealed into its own memo`);
  }
  // rejects an over-spend (amount + fee > deposit)
  assert.throws(() => ux.buildWrapTransferOp({ walletPriv, amountWei, ticker: 'cETH', recipientPubHex, amount: 2000000000000000n }), /exceeds the deposit/);
});

test('wrap-and-send refuses a third-party recipient instead of burning the deposit', () => {
  // A native note's owner is keccak(nk ‖ dom). Deriving the recipient's owner from their PUBKEY mints a note
  // no nk hashes to — unspendable forever against an immutable vkey, taking the wrapped ETH with it. A
  // sender-chosen nk is no better: whoever picks nk can spend the note. Third-party sends belong on the
  // stealth lock/claim path, so this must fail closed rather than produce a burning op.
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '88'.repeat(32);
  const stranger = ux.identity('0x' + '99'.repeat(32)).pubHex;
  assert.throws(
    () => ux.buildWrapTransferOp({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', recipientPubHex: stranger, amount: 60000n }),
    /third party|stealth/i,
  );
});

test('wrapAndSend (native, fee 0): prove-only then user broadcasts router.wrapAndSettleETH{value}', async () => {
  const seen = {};
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: relayRpcMock(seen, 'proven') });
  const walletPriv = '0x' + 'a1'.repeat(32);
  const recipientPubHex = ux.identity(walletPriv).pubHex; // self-send; third-party is refused (guard test below)
  const amountWei = '1000000000000000';
  const r = await ux.wrapAndSend({ walletPriv, amountWei, ticker: 'cETH', recipientPubHex, amount: 60000n });
  assert.equal(r.index, 0, 'first wrap of the wallet and asset');
  assert.equal(seen.submitMode, 'prove', 'wrap-and-send submits a PROVE-only job (proof embedded in the user tx)');
  assert.equal(seen.broadcast, true, 'the user broadcasts the wrap-and-settle tx themselves');
  assert.equal(r.from, ux.account(walletPriv).address, 'sent from the user EVM account');
  assert.equal(r.to, ux.cfg.router, 'targets the ConfidentialRouter');
  assert.equal(r.value, amountWei, 'the ETH deposit rides as msg.value');
  assert.match(r.txHash, /^0x[0-9a-f]{64}$/);
  // the fee-bearing relayed path is a follow-up — the user-sent router gate is fee-free
  await assert.rejects(() => ux.wrapAndSend({ walletPriv, amountWei, ticker: 'cETH', recipientPubHex, amount: 1n, fee: 5n }), /fee-free|fee must be 0/);
});

test('buildLpBondOp: fused add+bond witness — canonical order, derived shares, A/B sigmas self-verify', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + 'c3'.repeat(32);
  const id = ux.identity(walletPriv);
  const controller = '0x' + 'fa'.repeat(20);
  const z = '0x' + '00'.repeat(32);
  // Two real notes of a canonical pair (assetA < assetB), each with a proper blinding so the opening sigma
  // is well-formed. Reserves/shares 10000 each → an in-ratio 1000/1000 add.
  const assetLow = '0x0a' + 'a'.repeat(62);
  const assetHigh = '0x' + 'b0'.repeat(32);
  const mkNote = (asset, val, idx) => {
    const dn = ux.pool.deriveNote(id.priv, asset, idx);
    const blind = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0');
    const { cx, cy } = ux.pool.commitXY(BigInt(val), blind);
    return { asset, value: String(val), cx, cy, owner: id.owner, blinding: blind, leafIndex: idx, path: [z], root: '0x' + '00'.repeat(31) + '01' };
  };
  const aNote = mkNote(assetLow, 1000, 0);
  const bNote = mkNote(assetHigh, 1000, 1);
  // Pass the notes in REVERSE (high, low) to exercise canonicalization.
  const b = ux.buildLpBondOp({
    walletPriv, controller, aNote: bNote, bNote: aNote, feeBps: 30,
    reserveAPre: 10000n, reserveBPre: 10000n, sharesPre: 10000n,
  });
  assert.equal(b.assetA, assetLow, 'canonicalized: assetA is the lex-smaller id');
  assert.equal(b.assetB, assetHigh);
  assert.equal(b.dShares, ux.pool.lpAddShares(10000n, 1000n, 1000n, 10000n, 10000n), 'shares = lpAddShares(...)');
  assert.equal(b.op.controller, controller, '20-byte controller in the op');
  assert.ok(b.op.a.sigR && b.op.a.sigZ && b.op.b.sigR && b.op.b.sigZ, 'A + B opening sigmas present');
  // both legs re-verify against the SAME bound context the build assembled
  const bondPid = ux.pool.evmPoolId(assetLow, assetHigh, 30), bondLpAsset = ux.pool.evmLpShareId(bondPid);
  const ctx = ux.pool.intentContext('tacit-lp-bond-v1', b.op.chainBinding, assetLow, assetHigh,
    [[aNote.cx, aNote.cy, id.owner], [bNote.cx, bNote.cy, id.owner], ['0x' + '00'.repeat(12) + controller.replace(/^0x/, ''), b.bondNonce, b.receiptOwner], [bondLpAsset, bondPid, b.receiptOwner]],
    [1000n, 1000n, b.dShares, 0n, 0n]); // guest form: [d_a, d_b, d_shares, op_deadline, fee] — no rps words
  assert.ok(ux.pool.verifyOpeningSigma(aNote.cx, aNote.cy, 1000n, b.op.a.sigR, b.op.a.sigZ, ctx), 'A sigma opens under the bound bond context');
  assert.ok(ux.pool.verifyOpeningSigma(bNote.cx, bNote.cy, 1000n, b.op.b.sigR, b.op.b.sigZ, ctx), 'B sigma opens under the bound bond context');
  // a missing controller is refused (no silent unbonded add)
  assert.throws(() => ux.buildLpBondOp({ walletPriv, aNote, bNote, reserveAPre: 10000n, reserveBPre: 10000n, sharesPre: 10000n }), /controller/);
});

test('buildLpBondOp: the pool reserves are canonical (low asset first) whichever order the notes come in', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + 'c3'.repeat(32);
  const id = ux.identity(walletPriv);
  const controller = '0x' + 'fa'.repeat(20);
  const z = '0x' + '00'.repeat(32);
  const assetLow = '0x0a' + 'a'.repeat(62), assetHigh = '0x' + 'b0'.repeat(32);
  const mkNote = (asset, val, idx) => {
    const dn = ux.pool.deriveNote(id.priv, asset, idx);
    const blind = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0');
    const { cx, cy } = ux.pool.commitXY(BigInt(val), blind);
    return { asset, value: String(val), cx, cy, owner: id.owner, blinding: blind, leafIndex: idx, path: [z], root: '0x' + '00'.repeat(31) + '01' };
  };
  // The low asset's reserve is 10000 and the high asset's 20000: 1000 of the low asset goes with 2000 of the high one.
  const lowNote = mkNote(assetLow, 1000, 0), highNote = mkNote(assetHigh, 2000, 1);
  const args = { walletPriv, controller, feeBps: 30, reserveAPre: 10000n, reserveBPre: 20000n, sharesPre: 10000n };
  const want = ux.pool.lpAddShares(10000n, 1000n, 2000n, 10000n, 20000n);
  const inOrder = ux.buildLpBondOp({ ...args, aNote: lowNote, bNote: highNote });
  const reversed = ux.buildLpBondOp({ ...args, aNote: highNote, bNote: lowNote });
  assert.equal(inOrder.dShares, want, 'notes in canonical order');
  assert.equal(reversed.dShares, want, 'notes in reverse order: the same add against the same reserves');
  assert.equal(reversed.assetA, assetLow);
});

// OP_LP_BOND → OP_FARM_HARVEST → OP_FARM_UNBOND at the witness level: the receipt a bond emits is owned by a real
// BIP-340 key that re-derives from the wallet key + the position, so the harvest and unbond the guest authorizes
// against that receipt can actually be signed, and the bond ships the one memo its one receipt leaf needs.
test('lpBond: receipt key + nonce re-derive from the wallet, and the bond → harvest → unbond witnesses verify', async () => {
  const { makeConfidentialFarm } = await import('../dapp/confidential-farm.js');
  const { verifySchnorr } = await import('../dapp/bulletproofs.js');
  const submitted = [];
  const w = (n) => BigInt(n).toString(16).padStart(64, '0');
  const reserves = '0x' + [1n, 0n, 0n, 10000n, 10000n, 30n, 10000n].map(w).join('');
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    const obj = String(url).includes('/confidential/submit') ? (submitted.push(body), { jobId: 'j', status: 'settled' })
      : String(url).includes('/confidential/status') ? { jobId: 'j', status: 'settled' }
      : { result: body && body.method === 'eth_call' ? reserves : '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  const pool = ux.pool;
  const farm = makeConfidentialFarm({ keccak256: keccak_256, pool });
  const walletPriv = '0x' + 'c4'.repeat(32);
  const id = ux.identity(walletPriv);
  const controller = '0x' + 'fa'.repeat(20);
  const assetLow = '0x0a' + 'a'.repeat(62), assetHigh = '0x' + 'b0'.repeat(32);
  const tree = new pool.Tree();
  const mk = (asset, idx) => {
    const dn = pool.deriveNote(id.priv, asset, idx);
    const blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0');
    const owner = pool.nkToOwner(dn.secret);
    const c = pool.commitXY(1000n, blinding);
    const leafIndex = tree.insert(pool.leaf(asset, c.cx, c.cy, owner));
    return { asset, value: '1000', ...c, owner, secret: dn.secret, blinding, leafIndex };
  };
  const aNote = mk(assetLow, 0), bNote = mk(assetHigh, 1);
  for (const n of [aNote, bNote]) { n.path = tree.rootAndPath(n.leafIndex).path; n.root = tree.root(); }

  const r = await ux.lpBond({ walletPriv, controller, aNote, bNote, feeBps: 30 });
  const sub = submitted.at(-1);
  assert.equal(sub.type, 'lpbond');
  assert.equal(sub.memos.length, 1, 'one memo for the one receipt leaf');
  assert.equal(sub.memos[0], '0x', 'the receipt memo is the seed-derived empty memo');
  assert.equal(sub.op.owner, r.receiptOwner);
  assert.notEqual(r.receiptOwner.toLowerCase(), id.owner.toLowerCase(), 'receipt is not owned by the wallet nk-hash owner');

  // Recovery: the position re-derives from the wallet key + (controller, lpAsset, spent A note leaf) alone.
  const pos = ux.lpBondPosition({ walletPriv, controller, lpAsset: r.lpAsset, anchorLeaf: pool.leaf(assetLow, aNote.cx, aNote.cy, aNote.owner) });
  assert.equal(pos.owner, r.receiptOwner, 'receipt owner re-derives');
  assert.equal(pos.nonce, r.bondNonce, 'bond nonce re-derives');
  const again = ux.buildLpBondOp({ walletPriv, controller, aNote, bNote, feeBps: 30, reserveAPre: 10000n, reserveBPre: 10000n, sharesPre: 10000n });
  assert.equal(again.bondNonce, r.bondNonce, 'deterministic nonce');
  const other = ux.lpBondPosition({ walletPriv, controller, lpAsset: r.lpAsset, anchorLeaf: '0x' + '99'.repeat(32) });
  assert.notEqual(other.owner, pos.owner, 'a different position gets a different key');
  assert.notEqual(other.nonce, pos.nonce, 'and a different nonce');
  // The owner is a real x-only key whose discrete log is ownerPriv.
  const xOnly = '0x' + Buffer.from(secp.getPublicKey(Buffer.from(pos.ownerPriv.slice(2), 'hex'), true).slice(1)).toString('hex');
  assert.equal(xOnly, pos.owner, 'owner = x(ownerPriv·G)');

  const controller32 = '0x' + '00'.repeat(12) + controller.slice(2);
  const receipt = pool.farmReceiptLeaf(controller32, r.lpAsset, r.dShares, pos.owner, pos.nonce);
  assert.equal(receipt, r.receiptLeaf, 'the receipt the bond emits');
  const rTree = new pool.Tree(); const ri = rTree.insert(receipt); const { root: rRoot, path: rPath } = rTree.rootAndPath(ri);
  const b32 = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, '').padStart(64, '0'), 'hex'));

  const rewardAsset = farm.debtAssetId(controller), reward = 250n, rb = 9n;
  const rewardOwner = pool.nkToOwner('0x' + '11'.repeat(32));
  const hv = farm.buildHarvestOp({ chainBinding: '0x' + '00'.repeat(32), spendRoot: rRoot, controller, owner: pos.owner, ownerPriv: pos.ownerPriv, rewardOwner, shares: r.dShares, nonce: pos.nonce, harvestNonce: '0x' + 'b2'.repeat(32), reward, oldIndex: ri, oldPath: rPath, lpAsset: r.lpAsset, rewardAsset, rewardNote: { ...pool.commitXY(reward, rb), blinding: rb } });
  assert.equal(pool.merkleRootFrom(receipt, ri, rPath).toLowerCase(), rRoot.toLowerCase(), 'harvest proves the bond receipt');
  const hMsg = pool.evmLpHarvestOwnerMsg({ farmId: controller32, oldLeaf: receipt, reward, fee: 0n, newNonce: '0x' + 'b2'.repeat(32), rewardAsset, rewardCx: hv.rewardCx, rewardCy: hv.rewardCy, rewardOwner });
  assert.ok(verifySchnorr(Uint8Array.from(Buffer.from(hv.ownerSig.slice(2), 'hex')), hMsg, b32(pos.owner)), 'harvest owner signature verifies under the receipt owner');

  const lpOwner = pool.nkToOwner('0x' + '22'.repeat(32)), ub = 11n;
  const un = farm.buildUnbondOp({ chainBinding: '0x' + '00'.repeat(32), spendRoot: rRoot, controller, owner: pos.owner, ownerPriv: pos.ownerPriv, lpOwner, shares: r.dShares, nonce: pos.nonce, lpAsset: r.lpAsset, oldIndex: ri, oldPath: rPath, releaseNote: { ...pool.commitXY(r.dShares, ub), blinding: ub } });
  const uMsg = pool.evmLpUnbondOwnerMsg({ farmId: controller32, receipt, shares: r.dShares, fee: 0n, lpAsset: r.lpAsset, releaseCx: un.releaseCx, releaseCy: un.releaseCy, releaseOwner: lpOwner });
  assert.ok(verifySchnorr(Uint8Array.from(Buffer.from(un.ownerSig.slice(2), 'hex')), uMsg, b32(pos.owner)), 'unbond owner signature verifies under the receipt owner');
  // A signature from the wallet-constant identity key does not authorize the receipt.
  const { signSchnorr } = await import('../dapp/bulletproofs.js');
  assert.ok(!verifySchnorr(signSchnorr(uMsg, id.priv), uMsg, b32(pos.owner)), 'the identity key cannot unbond');
});

test('buildUnwrap: the opening sigma binds recipient + fee, and no raw blinding reaches the settler', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const walletPriv = '0x' + '55'.repeat(32);
  const w = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  const events = [{ type: 'LeavesInserted', firstLeafIndex: 0, leaves: [w.leaf], memos: [w.memo] }];
  const note = ux.indexer.recover(events, walletPriv)[0];

  const recip = '0x' + 'cc'.repeat(20);
  const built = ux.buildUnwrap({ note, walletPriv, recipient: recip, selfSettle: true }); // fee = 0
  const op = built.op;
  // the gasless-exit op hands the box the SIGMA, never the raw blinding (the redirect/fee-pad surface)
  assert.equal(op.blinding, undefined, 'no raw blinding handed to the settler');
  assert.ok(op.sigR && op.sigZ, 'opening sigma (R, z) present');

  const pool = ux.pool;
  const dl = BigInt(op.deadline);
  const ctxOf = (recipientHex, feeUnits, deadlineUnits = dl) => pool.intentContext(
    'tacit-unwrap-intent-v1', op.chainBinding, note.asset,
    '0x' + '0'.repeat(24) + recipientHex.replace(/^0x/, ''),
    [[note.cx, note.cy, note.owner]], [BigInt(note.value), feeUnits, deadlineUnits],
  );
  // verifies against the committed (recipient, value, fee, deadline)
  assert.ok(pool.verifyOpeningSigma(note.cx, note.cy, BigInt(note.value), op.sigR, op.sigZ, ctxOf(recip, 0n)),
    'sigma opens the note under the committed intent');
  // a settler redirecting the recipient to itself yields a DIFFERENT context → the sigma fails
  assert.ok(!pool.verifyOpeningSigma(note.cx, note.cy, BigInt(note.value), op.sigR, op.sigZ, ctxOf('0x' + 'ee'.repeat(20), 0n)),
    'redirecting the recipient breaks the sigma (no settler theft)');
  // padding the fee (moving value from the recipient leg to the settler) also breaks the sigma
  assert.ok(!pool.verifyOpeningSigma(note.cx, note.cy, BigInt(note.value), op.sigR, op.sigZ, ctxOf(recip, BigInt(note.value))),
    'padding the fee breaks the sigma');
  // stretching the expiry (a box submitting the exit past its deadline) also breaks the sigma
  assert.ok(!pool.verifyOpeningSigma(note.cx, note.cy, BigInt(note.value), op.sigR, op.sigZ, ctxOf(recip, 0n, dl + 86400n)),
    'stretching the deadline breaks the sigma (no stale-submit grief)');
});

// wrapLp / wrapSwap spend PENDING deposits created by buildWrap, so the deposit id they recompute (and the owner
// every sigma binds) must be the per-note owner that wrap committed — nkToOwner(deriveNote(asset, index).secret) —
// or the guest looks up a deposit that was never made and the settle reverts.
function depositOpMock(captured) {
  const w = (n) => BigInt(n).toString(16).padStart(64, '0');
  const reserves = '0x' + [1n, 0n, 0n, 10_000_000n, 10_000_000n, 30n, 10_000_000n].map(w).join('');
  return async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) { captured.push(body); obj = { jobId: 'j1', status: 'settled' }; }
    else if (String(url).includes('/confidential/status')) obj = { jobId: 'j1', status: 'settled' };
    else obj = { result: body && body.method === 'eth_call' ? reserves : '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  };
}

test('wrapSwap / wrapLp: deposit ids and deposit owners match the notes buildWrap committed', async () => {
  const captured = [];
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: depositOpMock(captured) }); // mainnet registers several pool assets
  const walletPriv = '0x' + '77'.repeat(32);
  const amountWei = '1000000000000000';
  const id = ux.identity(walletPriv);
  const other = ux.assets.find((a) => a.ticker !== 'cETH' && a.ticker !== 'TAC').ticker;

  const wEth = ux.buildWrap({ walletPriv, amountWei, ticker: 'cETH', index: 3 });
  await ux.wrapSwap({ walletPriv, fromTicker: 'cETH', toTicker: other, amountWei, index: 3 });
  const swapOp = captured.at(-1).op;
  assert.equal(swapOp.depositIds[0], wEth.depositId, 'wrap-swap spends the deposit wrap created');
  assert.equal(swapOp.deposit.owner, wEth.note.owner, 'wrap-swap deposit owner is the per-note wrap owner');
  assert.notEqual(swapOp.deposit.owner, id.owner, 'not the wallet-constant identity owner');

  const wUsd = ux.buildWrap({ walletPriv, amountWei, ticker: other, index: 1 });
  const lpRes = await ux.wrapLp({ walletPriv, aTicker: 'cETH', bTicker: other, aAmountWei: amountWei, bAmountWei: amountWei, aIndex: 3, bIndex: 1 });
  const lpOp = captured.at(-1).op;
  const byAsset = { [wEth.note.asset.toLowerCase()]: wEth, [wUsd.note.asset.toLowerCase()]: wUsd };
  const legA = byAsset[lpOp.assetA.toLowerCase()], legB = byAsset[lpOp.assetB.toLowerCase()];
  assert.deepEqual(lpOp.depositIds, [legA.depositId, legB.depositId], 'wrap-lp spends both wrap deposits, in canonical order');
  assert.equal(lpOp.a.owner, legA.note.owner, 'leg A owner is its wrap owner');
  assert.equal(lpOp.b.owner, legB.note.owner, 'leg B owner is its wrap owner');
  // The leg sigmas open under the context the guest rebuilds from those owners.
  const pool = ux.pool;
  const ctx = pool.intentContext('tacit-wrap-lp-v1', lpOp.chainBinding, lpOp.assetA, lpOp.assetB,
    [[lpOp.a.cx, lpOp.a.cy, legA.note.owner], [lpOp.b.cx, lpOp.b.cy, legB.note.owner], [lpOp.share.cx, lpOp.share.cy, lpOp.share.owner], [lpRes.lpAsset, lpRes.pid, lpOp.share.owner]],
    [BigInt(lpOp.a.value), BigInt(lpOp.b.value), lpRes.dShares, 0n, 0n]);
  assert.ok(pool.verifyOpeningSigma(lpOp.a.cx, lpOp.a.cy, BigInt(lpOp.a.value), lpOp.a.sigR, lpOp.a.sigZ, ctx), 'leg A sigma binds the wrap owner');
  assert.ok(pool.verifyOpeningSigma(lpOp.b.cx, lpOp.b.cy, BigInt(lpOp.b.value), lpOp.b.sigR, lpOp.b.sigZ, ctx), 'leg B sigma binds the wrap owner');
});

// Every note a route mints gets its own fresh nk (sealed in its memo), never the wallet-constant identity owner
// whose nk would reach the relay on the note's next spend. buildRoute refuses a partial spend today, so the
// change path is asserted to fail closed and the routed output is checked on a whole-note route.
test('route: minted notes use a fresh per-note nk, never the identity owner', async () => {
  const captured = [];
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: depositOpMock(captured) });
  const walletPriv = '0x' + '78'.repeat(32);
  const id = ux.identity(walletPriv);
  const w = ux.buildWrap({ walletPriv, amountWei: '10000000000000000', ticker: 'cETH', index: 0 });
  const tree = new ux.pool.Tree();
  const leafIndex = tree.insert(w.leaf);
  const inNote = { ...w.note, leafIndex, path: tree.rootAndPath(leafIndex).path, root: tree.root() };
  const other = ux.assets.find((a) => a.ticker !== 'cETH' && a.ticker !== 'TAC').assetId;
  const path = [{ assetNext: other, feeBps: 30 }];
  // a swap from a larger note is one route with a change leg (it used to be refused as a partial spend): both outputs are sealed to the wallet, and
  // neither is minted to the identity owner
  await ux.route({ walletPriv, inNote, amountIn: BigInt(inNote.value) / 2n, path, minOut: 0n });
  const partial = captured.at(-1);
  assert.equal(partial.memos.length, 2, 'partial-spend route: the routed output and the change, each sealed');
  assert.equal(partial.op.change.length, 1, 'one change leg');
  assert.notEqual(String(partial.op.out.owner).toLowerCase(), id.owner.toLowerCase(), 'the routed output is not minted to the identity owner');
  assert.notEqual(String(partial.op.change[0].owner).toLowerCase(), id.owner.toLowerCase(), 'nor is the change');
  await ux.route({ walletPriv, inNote, amountIn: BigInt(inNote.value), path, minOut: 0n });
  const sub = captured.at(-1);
  assert.equal(sub.memos.length, 1, 'whole-note route: one routed output, sealed');
  const out = sub.op.out;
  assert.notEqual(String(out.owner).toLowerCase(), id.owner.toLowerCase(), 'output is not minted to the identity owner');
  const opened = ux.indexer._memo.openMemo(walletPriv, ux.pool.leaf(other, out.cx, out.cy, out.owner), sub.memos[0]);
  assert.ok(opened, 'the output memo opens for the wallet');
  assert.equal(String(ux.pool.nkToOwner(opened.secret)).toLowerCase(), String(out.owner).toLowerCase(), 'the sealed nk owns the output leaf');
});

// A route's proof binds the pool's reserves as they stood at build time, and the pool refuses it unless they are still exact at settle. A trade landing
// while the relay proves ends that job for good with the note unspent: route() builds it again on the reserves now (bounded by the holder's least), and
// only when the chain shows the pool did move, so a refusal for any other reason is still the error it was.
function movingPool({ moves = 1, fail = 'Execution reverted for an unknown reason.', failFirst = 1, stay = false, stall = false } = {}) {
  const w = (n) => BigInt(n).toString(16).padStart(64, '0');
  const captured = [], seen = { reads: 0 };
  let reserveB = 10_000_000n;
  const fetchImpl = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) {
      captured.push(body);
      const n = captured.length;
      if (!stay && n <= moves) reserveB -= 500_000n; // a trade lands while this one is being proved
      obj = { jobId: 'j' + n, status: 'pending' };
    } else if (String(url).includes('/confidential/status')) {
      const n = Number(new URL(String(url)).searchParams.get('id').slice(1));
      obj = stall ? { jobId: 'j' + n, status: 'pending' } : n <= failFirst ? { jobId: 'j' + n, status: 'failed', error: fail } : { jobId: 'j' + n, status: 'settled' };
    } else {
      seen.reads++;
      obj = { result: body && body.method === 'eth_call' ? '0x' + [1n, 0n, 0n, 10_000_000n, reserveB, 30n, 10_000_000n].map(w).join('') : '0x0' };
    }
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  };
  return { captured, seen, fetchImpl };
}
async function routeFixture(mock) {
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const walletPriv = '0x' + '7a'.repeat(32);
  const w = ux.buildWrap({ walletPriv, amountWei: '10000000000000000', ticker: 'cETH', index: 0 });
  const tree = new ux.pool.Tree();
  const leafIndex = tree.insert(w.leaf);
  const inNote = { ...w.note, leafIndex, path: tree.rootAndPath(leafIndex).path, root: tree.root() };
  const other = ux.assets.find((a) => a.ticker !== 'cETH' && a.ticker !== 'TAC').assetId;
  const path = [{ assetNext: other, feeBps: 30 }];
  const waitOpts = { intervalMs: 0, sleep: async () => {} };
  const first = await ux.quoteRoute({ asset0: inNote.asset, amountIn: BigInt(inNote.value), path });
  return { ux, walletPriv, inNote, path, waitOpts, first, args: { walletPriv, inNote, amountIn: BigInt(inNote.value), path, waitOpts } };
}

test('route: a settle the pool refused after it moved is built again on the reserves now', async () => {
  const mock = movingPool({ moves: 1 });
  const { ux, args, first } = await routeFixture(mock);
  const r = await ux.route({ ...args, minOut: 0n });
  assert.equal(mock.captured.length, 2, 'the same swap was sent twice: the refused build and the one on the new reserves');
  const [a, b] = mock.captured.map((c) => c.op.hops[0]);
  assert.notEqual(String(a.reserveBPre), String(b.reserveBPre), 'the second build binds the reserves the pool holds now');
  assert.equal(String(b.reserveBPre), '9500000');
  assert.ok(r.amountOut < first.amountOut, 'the result says what the swap on the new reserves pays');
  assert.equal(BigInt(mock.captured[1].op.amountOut), r.amountOut);
});

test('route: a refusal while the pool has not moved is the error it was', async () => {
  const mock = movingPool({ moves: 0 });
  const { ux, args } = await routeFixture(mock);
  await assert.rejects(ux.route({ ...args, minOut: 0n }), /^Error: settle failed: Execution reverted for an unknown reason\.$/);
  assert.equal(mock.captured.length, 1, 'nothing was sent again');
});

test('route: a broadcast that may still land, or a wait that ran out, is never sent again', async () => {
  const pendingTx = 'Execution reverted for an unknown reason. — broadcast and possibly still pending: 0x' + 'ab'.repeat(32);
  const a = movingPool({ moves: 1, fail: pendingTx });
  const fa = await routeFixture(a);
  await assert.rejects(fa.ux.route({ ...fa.args, minOut: 0n }), /settle failed.*possibly still pending/);
  assert.equal(a.captured.length, 1, 'a broadcast that may still land');
  const b = movingPool({ moves: 1, stall: true });
  const fb = await routeFixture(b);
  await assert.rejects(fb.ux.route({ ...fb.args, waitOpts: { ...fb.waitOpts, timeoutMs: 30 }, minOut: 0n }), /settle timed out/);
  assert.equal(b.captured.length, 1, 'a wait that ran out');
});

test('route: the relay naming the revert is enough to build again, even when the reserves read the same', async () => {
  // the revert named after a settle, and the relay's refusal before it proves (worker-relay/src/lib/reserves-precheck.js), word for word
  for (const fail of ['Execution reverted for an unknown reason. (0x29b3c833)', 'swap not proved: the pool moved after this was built, so it was not proved and nothing was spent (0x29b3c833)']) {
    const mock = movingPool({ moves: 0, fail });
    const { ux, args } = await routeFixture(mock);
    await ux.route({ ...args, minOut: 0n });
    assert.equal(mock.captured.length, 2, fail);
  }
});

test('route: a price that fell past the least the holder takes stops the second build', async () => {
  const mock = movingPool({ moves: 1 });
  const { ux, args, first } = await routeFixture(mock);
  await assert.rejects(ux.route({ ...args, minOut: first.amountOut }), (e) => e.moved === true && /price moved past what was quoted/.test(e.message));
  assert.equal(mock.captured.length, 1, 'no second proof was asked for');
});

test('route: a pool that keeps moving is built again four times, then said plainly', async () => {
  const mock = movingPool({ moves: 9, failFirst: 9 });
  const { ux, args } = await routeFixture(mock);
  await assert.rejects(ux.route({ ...args, minOut: 0n }), (e) => e.moved === true && e.said === true && /pool kept moving/.test(e.message));
  assert.equal(mock.captured.length, 5, 'the first build and four more');
});

// The same for a wrap-swap: the swap proved against the pool's reserves and the deposit it spends. A settle the pool refused because it moved leaves the deposit waiting in the pool,
// so the swap is built again on the reserves now (spending that same deposit), bounded by the holder's least. A caller that gives no `rebuild` gets the error as it was.
async function wrapFixture(mock) {
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const walletPriv = '0x' + '7b'.repeat(32);
  const toAsset = ux.assets.find((a) => a.ticker !== 'cETH' && a.ticker !== 'TAC').assetId;
  const args = { walletPriv, toAsset, amountWei: '10000000000000000', feeBps: 30, fee: 0n, index: 2 };
  const waitOpts = { intervalMs: 0, sleep: async () => {} };
  const build = (extra = {}) => ux.buildWrapSwap({ ...args, minOut: 0n, ...extra });
  return { ux, args, build, waitOpts, walletPriv };
}

test('wrap-swap: a settle the pool refused after it moved is built again on the reserves now, spending the same deposit', async () => {
  const mock = movingPool({ moves: 1 });
  const { ux, build, waitOpts, walletPriv } = await wrapFixture(mock);
  const first = await build();
  let again = null;
  const r = await ux.submitWrapSwap({ walletPriv, built: first, rebuild: async () => (again = await build()), waitOpts });
  assert.equal(mock.captured.length, 2, 'the refused build and the one on the new reserves');
  const [a, b] = mock.captured.map((c) => c.op);
  assert.equal(a.reserveBPre, '10000000');
  assert.equal(b.reserveBPre, '9500000', 'the second build binds the reserves the pool holds now');
  assert.deepEqual(b.depositIds, a.depositIds, 'it spends the deposit the first one did');
  assert.ok(again.amountOut > 0n && again.amountOut < first.amountOut, 'on the lower reserves it pays less');
  assert.equal(r.amountOut, again.amountOut, 'the answer says what the swap that was sent pays, not what the first one would have');
});

test('wrap-swap: wrapSwap builds again by itself', async () => {
  const mock = movingPool({ moves: 1 });
  const { ux, args, waitOpts } = await wrapFixture(mock);
  await ux.wrapSwap({ ...args, fromTicker: 'cETH', minOut: 0n, waitOpts });
  assert.equal(mock.captured.length, 2);
});

test('wrap-swap: a refusal while the pool has not moved, or with no way to build again, is the error it was', async () => {
  const still = movingPool({ moves: 0 });
  const f1 = await wrapFixture(still);
  await assert.rejects(f1.ux.submitWrapSwap({ walletPriv: f1.walletPriv, built: await f1.build(), rebuild: () => f1.build(), waitOpts: f1.waitOpts }), /^Error: settle failed: Execution reverted for an unknown reason\.$/);
  assert.equal(still.captured.length, 1, 'the pool had not moved');
  const moved = movingPool({ moves: 1 });
  const f2 = await wrapFixture(moved);
  await assert.rejects(f2.ux.submitWrapSwap({ walletPriv: f2.walletPriv, built: await f2.build(), waitOpts: f2.waitOpts }), /settle failed/);
  assert.equal(moved.captured.length, 1, 'no rebuild was given');
});

test('wrap-swap: a broadcast that may still land, or a wait that ran out, is never sent again', async () => {
  const a = movingPool({ moves: 1, fail: 'Execution reverted for an unknown reason. — broadcast and possibly still pending: 0x' + 'ab'.repeat(32) });
  const fa = await wrapFixture(a);
  await assert.rejects(fa.ux.submitWrapSwap({ walletPriv: fa.walletPriv, built: await fa.build(), rebuild: () => fa.build(), waitOpts: fa.waitOpts }), /possibly still pending/);
  assert.equal(a.captured.length, 1, 'a broadcast that may still land');
  const b = movingPool({ moves: 1, stall: true });
  const fb = await wrapFixture(b);
  await assert.rejects(fb.ux.submitWrapSwap({ walletPriv: fb.walletPriv, built: await fb.build(), rebuild: () => fb.build(), waitOpts: { ...fb.waitOpts, timeoutMs: 30 } }), /settle timed out/);
  assert.equal(b.captured.length, 1, 'a wait that ran out');
});

test('wrap-swap: the relay naming the revert is enough to build again, whether it came after a settle or before a proof', async () => {
  for (const fail of ['Execution reverted for an unknown reason. (0x29b3c833)', 'swap not proved: the pool moved after this was built, so it was not proved and nothing was spent (0x29b3c833)']) {
    const mock = movingPool({ moves: 0, fail });
    const { ux, build, waitOpts, walletPriv } = await wrapFixture(mock);
    await ux.submitWrapSwap({ walletPriv, built: await build(), rebuild: () => build(), waitOpts });
    assert.equal(mock.captured.length, 2, fail);
  }
});

test('wrap-swap: a price that fell past the least the holder takes stops the second build', async () => {
  const mock = movingPool({ moves: 1 });
  const { ux, build, waitOpts, walletPriv } = await wrapFixture(mock);
  const first = await build();
  await assert.rejects(ux.submitWrapSwap({ walletPriv, built: await build({ minOut: first.amountOut }), rebuild: () => build({ minOut: first.amountOut }), waitOpts }), (e) => e.moved === true && e.said === true && /price moved past what was quoted/.test(e.message));
  assert.equal(mock.captured.length, 1, 'no second proof was asked for');
});

test('wrap-swap: a pool that keeps moving is built again four times, then said plainly without claiming nothing was spent', async () => {
  const mock = movingPool({ moves: 9, failFirst: 9 });
  const { ux, build, waitOpts, walletPriv } = await wrapFixture(mock);
  await assert.rejects(ux.submitWrapSwap({ walletPriv, built: await build(), rebuild: () => build(), waitOpts }), (e) => e.moved === true && e.said === true && e.poolMoving === true && /pool kept moving/.test(e.message) && !/Nothing was spent/.test(e.message));
  assert.equal(mock.captured.length, 5, 'the first build and four more');
});

// How hard a swap the pool moved under is chased depends on what the refusal cost: before any proof (the relay's check) it cost the relay nothing and the holder some seconds, so it is tried again promptly
// and several times; after the proof it cost about a minute, so fewer times. A page is told each time, so the wait has words.
const GATE = 'swap not proved: the pool moved after this was built, so it was not proved and nothing was spent (0x29b3c833)';
const BOARD = 'route: the pool refused this op as it stands (PoolReserveMismatch 0x29b3c833); it was not proved again and nothing was spent';
const settle = (text) => Object.assign(new Error(`settle failed: ${text}`));

test('retry policy: a refusal before any proof is tried again six times, each after a pause, and says so each time', async () => {
  const { ux } = await routeFixture(movingPool());
  const said = [], slept = [], again = ux.swapRetry({ onAgain: (x) => said.push(x), sleep: async (ms) => { slept.push(ms); } });
  for (let i = 1; i <= 6; i++) assert.equal(await again(settle(GATE)), true, `retry ${i}`);
  assert.equal(await again(settle(GATE)), false, 'the seventh is the end');
  assert.deepEqual(slept, [1500, 1500, 1500, 1500, 1500, 1500], 'a pause for the chain to move on, before each');
  assert.deepEqual(said.map((x) => [x.cheap, x.attempt]), [[true, 1], [true, 2], [true, 3], [true, 4], [true, 5], [true, 6]]);
});

test('retry policy: a refusal after the proof, which cost a minute, is tried again four times with no pause; the two kinds are counted apart', async () => {
  const { ux } = await routeFixture(movingPool());
  const said = [], slept = [], again = ux.swapRetry({ onAgain: (x) => said.push(x), sleep: async (ms) => { slept.push(ms); } });
  for (let i = 1; i <= 4; i++) assert.equal(await again(settle(BOARD)), true, `retry ${i}`);
  assert.equal(await again(settle(BOARD)), false, 'the fifth is the end');
  assert.deepEqual(slept, [], 'no pause: the proof already took its time');
  assert.deepEqual(said.map((x) => x.cheap), [false, false, false, false]);
  for (let i = 0; i < 6; i++) assert.equal(await again(settle(GATE)), true, 'the cheap count is its own');
  assert.equal(await again(settle(GATE)), false);
});

test('retry policy: a swap is not chased past the budget, whatever tries are left; a page that cannot say it never stops one', async () => {
  const { ux } = await routeFixture(movingPool());
  let t = 0;
  const again = ux.swapRetry({ sleep: async () => {} }, () => t);
  assert.equal(await again(settle(GATE)), true);
  t = 479_999;
  assert.equal(await again(settle(GATE)), true, 'inside eight minutes of the first refusal');
  t = 480_001;
  assert.equal(await again(settle(GATE)), false, 'past eight minutes of the first refusal');
  const noisy = ux.swapRetry({ onAgain: () => { throw new Error('the page broke'); }, sleep: async () => {} });
  assert.equal(await noisy(settle(GATE)), true, 'a throwing page callback does not stop the retry');
  assert.equal(await ux.swapRetry({})(settle(GATE)).catch(() => 'threw'), true, 'no callback, no sleep given: the real pause is used');
});

test('retry policy: the budget runs from the first refusal, so a long wait in the relay\'s queue before it does not use it up', async () => {
  const { ux } = await routeFixture(movingPool());
  let t = 0;
  const again = ux.swapRetry({ sleep: async () => {} }, () => t);
  t = 900_000;                                                    // fifteen minutes in the queue, then the relay refuses
  assert.equal(await again(settle(GATE)), true, 'the first refusal is always chased');
  t = 900_000 + 300_000;                                          // another queue wait of five minutes, refused again
  assert.equal(await again(settle(GATE)), true);
  t = 900_000 + 480_001;
  assert.equal(await again(settle(GATE)), false);
});

// Liquidity the pool moved under is built again on the pool as it is now, as a swap is. The relay's check names an add (or a removal) in its own words, the pool's refusal after a proof names the revert.
const ADD_GATE = 'liquidity add not proved: the pool moved after this was built, so it was not proved and nothing was spent (0x29b3c833)';
const REMOVE_GATE = 'liquidity removal not proved: the pool moved after this was built, so it was not proved and nothing was spent (0x29b3c833)';
async function wrapLpFixture(mock) {
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const walletPriv = '0x' + '77'.repeat(32);
  const other = ux.assets.find((a) => a.ticker !== 'cETH' && a.ticker !== 'TAC').ticker;
  const waitOpts = { intervalMs: 0, sleep: async () => {} };
  const args = { walletPriv, aTicker: 'cETH', bTicker: other, aAmountWei: '1000000000000000', bAmountWei: '1000000000000000', aIndex: 3, bIndex: 1, maxDonationBps: 10000, waitOpts };
  return { ux, args };
}

test('wrapLp: an add the relay refused before any proof because the pool moved is built again on the reserves now', async () => {
  const mock = movingPool({ moves: 1, fail: ADD_GATE });
  const { ux, args } = await wrapLpFixture(mock);
  const said = [];
  const r = await ux.wrapLp({ ...args, waitOpts: { ...args.waitOpts, onAgain: (x) => said.push(x.cheap) } });
  assert.equal(mock.captured.length, 2, 'the refused add and the one on the new reserves');
  assert.equal(String(mock.captured[0].op.reserveBPre), '10000000');
  assert.equal(String(mock.captured[1].op.reserveBPre), '9500000', 'the second build binds the reserves the pool holds now');
  assert.deepEqual(said, [true], 'the page was told, once, that it was a cheap refusal');
  assert.ok(r.dShares > 0n);
});

test('wrapLp: a refusal that does not name the moved pool is the error it was, and nothing is sent again', async () => {
  const mock = movingPool({ moves: 1, fail: 'Execution reverted for an unknown reason.' });
  const { ux, args } = await wrapLpFixture(mock);
  await assert.rejects(ux.wrapLp(args), /settle failed: Execution reverted for an unknown reason\./);
  assert.equal(mock.captured.length, 1);
});

test('wrapLp: a pool that keeps moving ends it after the tries, in words about liquidity, and says nothing was spent', async () => {
  const mock = movingPool({ moves: 99, failFirst: 99, fail: ADD_GATE });
  const { ux, args } = await wrapLpFixture(mock);
  await assert.rejects(ux.wrapLp(args), (e) => /^The pool kept moving while your liquidity was proved, so it did not go through\. Nothing was spent/.test(e.message) && e.poolMoving === true && e.said === true);
  assert.equal(mock.captured.length, 7, 'the first and six more');
});

test('lpBond: a bond the pool refused after its proof is built again, four times at most', async () => {
  const BOARD_REFUSAL = 'lpbond: the pool refused this op as it stands (PoolReserveMismatch 0x29b3c833); it was not proved again and nothing was spent';
  const mock = movingPool({ moves: 99, failFirst: 99, fail: `settle failed: ${BOARD_REFUSAL}` });
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const walletPriv = '0x' + 'c4'.repeat(32), id = ux.identity(walletPriv), pool = ux.pool;
  const assetLow = '0x0a' + 'a'.repeat(62), assetHigh = '0x' + 'b0'.repeat(32);
  const tree = new pool.Tree();
  const mk = (asset, idx) => {
    const dn = pool.deriveNote(id.priv, asset, idx);
    const blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0');
    const owner = pool.nkToOwner(dn.secret);
    const c = pool.commitXY(1000n, blinding);
    const leafIndex = tree.insert(pool.leaf(asset, c.cx, c.cy, owner));
    return { asset, value: '1000', ...c, owner, secret: dn.secret, blinding, leafIndex };
  };
  const aNote = mk(assetLow, 0), bNote = mk(assetHigh, 1);
  for (const n of [aNote, bNote]) { n.path = tree.rootAndPath(n.leafIndex).path; n.root = tree.root(); }
  await assert.rejects(ux.lpBond({ walletPriv, controller: '0x' + 'fa'.repeat(20), aNote, bNote, feeBps: 30, maxDonationBps: 10000, waitOpts: { intervalMs: 0, sleep: async () => {} } }), /The pool kept moving while your liquidity was proved/);
  assert.equal(mock.captured.length, 5, 'the first and four more: a refusal after a proof costs a minute, so it is chased less than one before (six)');
});

function liquidityNotes(ux, walletPriv) {
  const id = ux.identity(walletPriv), pool = ux.pool;
  const assetLow = '0x0a' + 'a'.repeat(62), assetHigh = '0x' + 'b0'.repeat(32);
  const tree = new pool.Tree();
  const mk = (asset, idx, value = 1000n) => {
    const dn = pool.deriveNote(id.priv, asset, idx);
    const blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0');
    const owner = pool.nkToOwner(dn.secret);
    const c = pool.commitXY(value, blinding);
    const leafIndex = tree.insert(pool.leaf(asset, c.cx, c.cy, owner));
    return { asset, value: String(value), ...c, owner, secret: dn.secret, blinding, leafIndex };
  };
  return { assetLow, assetHigh, tree, mk, seal: (notes) => { for (const n of notes) { n.path = tree.rootAndPath(n.leafIndex).path; n.root = tree.root(); } return notes; } };
}

test('lpAdd: an add from notes the relay refused because the pool moved is built again on the reserves now', async () => {
  const mock = movingPool({ moves: 1, fail: ADD_GATE });
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const walletPriv = '0x' + 'c5'.repeat(32), n = liquidityNotes(ux, walletPriv);
  const [aNote, bNote] = n.seal([n.mk(n.assetLow, 0), n.mk(n.assetHigh, 1)]);
  const r = await ux.lpAdd({ walletPriv, aNote, bNote, feeBps: 30, maxDonationBps: 10000, waitOpts: { intervalMs: 0, sleep: async () => {} } });
  assert.equal(mock.captured.length, 2);
  assert.equal(String(mock.captured[0].op.reserveBPre), '10000000');
  assert.equal(String(mock.captured[1].op.reserveBPre), '9500000');
  assert.ok(r);
});

test('lpRemove: a removal the relay refused because the pool moved is built again on the shares and reserves now', async () => {
  const mock = movingPool({ moves: 1, fail: REMOVE_GATE });
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const { makeConfidentialLp } = await import('../dapp/confidential-lp.js');
  const walletPriv = '0x' + 'c6'.repeat(32), n = liquidityNotes(ux, walletPriv), feeBps = 30;
  const lp = makeConfidentialLp({ keccak256: keccak_256, pool: ux.pool });
  const lpAsset = lp.lpShareId(lp.poolId(n.assetLow, n.assetHigh, feeBps));
  const note = n.seal([n.mk(lpAsset, 0, 1000n)])[0];
  const r = await ux.lpRemove({ walletPriv, assetA: n.assetLow, assetB: n.assetHigh, feeBps, shareNote: note, fee: 0n, waitOpts: { intervalMs: 0, sleep: async () => {} } });
  assert.equal(mock.captured.length, 2, 'the refused removal and the one on the pool now');
  assert.equal(String(mock.captured[0].op.reserveBPre), '10000000');
  assert.equal(String(mock.captured[1].op.reserveBPre), '9500000', 'the second build takes its share of the pool as it stands');
  assert.ok(BigInt(mock.captured[1].op.dB) < BigInt(mock.captured[0].op.dB), 'and so takes less of the leg that fell');
  assert.ok(r.dB > 0n);
});

// A job the pool moved under while it still waits UNCLAIMED in the relay's queue is built again at once (waitOpts.whileQueued, read every queuedCheckMs while 'pending'), not after the relay has taken it, refused it
// and the holder has been told. Nothing was asked of the relay, so it is counted apart and allowed more often.
function queuedPool({ movesAfterPolls = 2, stayPending = true, settleAfter = 0, moveShares = false } = {}) {
  const w = (n) => BigInt(n).toString(16).padStart(64, '0');
  const captured = [], polls = {};
  let reserveB = 10_000_000n, shares = 10_000_000n;
  const fetchImpl = async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) { captured.push(body); obj = { jobId: 'j' + captured.length, status: 'pending' }; }
    else if (String(url).includes('/confidential/status')) {
      const id = new URL(String(url)).searchParams.get('id'), n = Number(id.slice(1));
      polls[id] = (polls[id] || 0) + 1;
      if (n === 1 && polls[id] >= movesAfterPolls) { if (moveShares) shares = 10_100_000n; else reserveB = 9_500_000n; }       // a trade (or another add) lands while the first one is still waiting its turn
      obj = n === 1 && (stayPending || polls[id] < settleAfter) ? { jobId: id, status: 'pending' } : { jobId: id, status: 'settled' };   // (settleAfter: waits that many polls, then settles, so a pool that moves meanwhile is seen from the queue)
    } else obj = { result: body && body.method === 'eth_call' ? '0x' + [1n, 0n, 0n, 10_000_000n, reserveB, 30n, shares].map(w).join('') : '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  };
  return { captured, polls, fetchImpl };
}

test('retry policy: a swap that went stale while queued is built again at once, counted apart and allowed twelve times, and uses none of the others', async () => {
  const { ux } = await routeFixture(movingPool());
  const said = [], slept = [], again = ux.swapRetry({ onAgain: (x) => said.push(x), sleep: async (ms) => { slept.push(ms); } });
  const stale = () => Object.assign(new Error('not proved: the pool moved while this waited for the relay to take it, so nothing was spent (0x29b3c833)'), { staleQueued: true });
  for (let i = 1; i <= 12; i++) assert.equal(await again(stale()), true, `rebuild ${i}`);
  assert.equal(await again(stale()), false, 'the thirteenth is the end');
  assert.deepEqual(slept, [], 'no pause: the relay was asked for nothing');
  assert.ok(said.every((x) => x.cheap === true), 'it is told as a cheap one');
  for (let i = 0; i < 6; i++) assert.equal(await again(settle(GATE)), true, 'the six before a proof are still all there');
  for (let i = 0; i < 4; i++) assert.equal(await again(settle(BOARD)), true, 'and the four after one');
});

test('relay.waitForSettle: asks whileQueued only while the job waits unclaimed, at its own pace, and a check that cannot be made never ends the wait', async () => {
  const seq = ['pending', 'pending', 'pending', 'proving', 'proving', 'settled'];
  let i = 0;
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: async (url) => {
    const obj = String(url).includes('/confidential/status') ? { jobId: 'j1', status: seq[Math.min(i++, seq.length - 1)], txHash: '0x' + 'ab'.repeat(32) } : { result: '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  const asked = [];
  await ux.relay.waitForSettle('j1', { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0, whileQueued: async (st) => { asked.push(st.status); if (asked.length === 2) throw new Error('node down'); return false; } });
  assert.deepEqual(asked, ['pending', 'pending', 'pending'], 'asked at every poll while pending, never once the relay had it (proving, proving)');
  i = 0;
  await assert.rejects(ux.relay.waitForSettle('j1', { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0, whileQueued: async () => i >= 2 }), (e) => e.staleQueued === true && e.jobId === 'j1' && /^not proved: the pool moved while this waited/.test(e.message) && /0x29b3c833\)$/.test(e.message));
  i = 0; const left = [];
  await assert.rejects(ux.relay.waitForSettle('j1', { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0, whileQueued: async () => true, onLeft: (id) => left.push(id) }), (e) => e.staleQueued === true);
  assert.deepEqual(left, ['j1'], 'the job walked away from is named, so the page stops holding its notes for it');
  i = 0; let gone = 0;
  await assert.rejects(ux.relay.waitForSettle('j1', { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0, whileQueued: async () => true, onLeft: () => { gone++; throw new Error('page gone'); } }), (e) => e.staleQueued === true);
  assert.equal(gone, 1, 'an onLeft that throws never changes how the wait ends');
  i = 0; let n = 0;
  await ux.relay.waitForSettle('j1', { intervalMs: 0, sleep: async () => {}, whileQueued: async () => { n++; return true; } });
  assert.equal(n, 0, 'with the default pace (six seconds) a quick wait is not asked at all');
});

test('route: a swap whose pool moved while it waited unclaimed is built again on the reserves now, before the relay ever takes it', async () => {
  const mock = queuedPool({ movesAfterPolls: 2 });
  const { ux, args } = await routeFixture(mock);
  const said = [];
  const r = await ux.route({ ...args, minOut: 0n, waitOpts: { ...args.waitOpts, queuedCheckMs: 0, onAgain: (x) => said.push([x.cheap, x.attempt]) } });
  assert.equal(mock.captured.length, 2, 'the first build and the one on the new reserves');
  assert.equal(String(mock.captured[0].op.hops[0].reserveBPre), '10000000');
  assert.equal(String(mock.captured[1].op.hops[0].reserveBPre), '9500000', 'the second build binds the reserves the pool holds now');
  assert.ok((mock.polls.j1 || 0) <= 3, `the first job was left after a poll or two (${mock.polls.j1}), not waited out`);
  assert.deepEqual(said, [[true, 1]]);
  assert.ok(r.amountOut > 0n);
});

test('route: a pool that stays put while the swap waits is not built again', async () => {
  const mock = queuedPool({ movesAfterPolls: 99, stayPending: false, settleAfter: 4 });      // pending for a few polls, so the check does run, and the pool holds still
  const { ux, args } = await routeFixture(mock);
  await ux.route({ ...args, minOut: 0n, waitOpts: { ...args.waitOpts, queuedCheckMs: 0 } });
  assert.equal(mock.captured.length, 1);
});

test('wrap-swap and wrapLp: the same, for a deposit swap and an add', async () => {
  const wrapMock = queuedPool({ movesAfterPolls: 2 });
  const f = await wrapFixture(wrapMock);
  await f.ux.submitWrapSwap({ walletPriv: f.walletPriv, built: await f.build(), rebuild: () => f.build(), waitOpts: { ...f.waitOpts, queuedCheckMs: 0 } });
  assert.equal(wrapMock.captured.length, 2, 'the wrap-swap was built again while it waited');
  assert.equal(String(wrapMock.captured[1].op.reserveBPre), '9500000');
  const noRebuild = queuedPool({ movesAfterPolls: 2, stayPending: false, settleAfter: 5 });
  const g = await wrapFixture(noRebuild);
  await g.ux.submitWrapSwap({ walletPriv: g.walletPriv, built: await g.build(), waitOpts: { ...g.waitOpts, queuedCheckMs: 0 } });
  assert.equal(noRebuild.captured.length, 1, 'with nothing to build it again with, the wait is not cut short');
  const lpMock = queuedPool({ movesAfterPolls: 2 });
  const { ux, args } = await wrapLpFixture(lpMock);
  await ux.wrapLp({ ...args, waitOpts: { ...args.waitOpts, queuedCheckMs: 0 } });
  assert.equal(lpMock.captured.length, 2, 'the add was built again while it waited');
  assert.equal(String(lpMock.captured[1].op.reserveBPre), '9500000');
});

test('lpAdd, lpBond and lpRemove: built again while they wait unclaimed when the pool moved, and left alone when it did not', async () => {
  const { makeConfidentialLp } = await import('../dapp/confidential-lp.js');
  for (const move of [true, false]) {
    const after = move ? 2 : 99;
    // an add from notes
    const addMock = queuedPool({ movesAfterPolls: after, stayPending: move, settleAfter: 4 });
    const uxA = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: addMock.fetchImpl });
    const nA = liquidityNotes(uxA, '0x' + 'c7'.repeat(32));
    const [aNote, bNote] = nA.seal([nA.mk(nA.assetLow, 0), nA.mk(nA.assetHigh, 1)]);
    await uxA.lpAdd({ walletPriv: '0x' + 'c7'.repeat(32), aNote, bNote, feeBps: 30, maxDonationBps: 10000, waitOpts: { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0 } });
    assert.equal(addMock.captured.length, move ? 2 : 1, `lpAdd, pool ${move ? 'moved' : 'still'}`);
    // a bond
    const bondMock = queuedPool({ movesAfterPolls: after, stayPending: move, settleAfter: 4 });
    const uxB = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: bondMock.fetchImpl });
    const nB = liquidityNotes(uxB, '0xc8'.padEnd(66, 'c8'));
    const [a2, b2] = nB.seal([nB.mk(nB.assetLow, 0), nB.mk(nB.assetHigh, 1)]);
    await uxB.lpBond({ walletPriv: '0xc8'.padEnd(66, 'c8'), controller: '0x' + 'fa'.repeat(20), aNote: a2, bNote: b2, feeBps: 30, maxDonationBps: 10000, waitOpts: { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0 } });
    assert.equal(bondMock.captured.length, move ? 2 : 1, `lpBond, pool ${move ? 'moved' : 'still'}`);
    // a removal
    const rmMock = queuedPool({ movesAfterPolls: after, stayPending: move, settleAfter: 4 });
    const uxR = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: rmMock.fetchImpl });
    const nR = liquidityNotes(uxR, '0x' + 'c9'.repeat(32));
    const lp = makeConfidentialLp({ keccak256: keccak_256, pool: uxR.pool });
    const note = nR.seal([nR.mk(lp.lpShareId(lp.poolId(nR.assetLow, nR.assetHigh, 30)), 0, 1000n)])[0];
    await uxR.lpRemove({ walletPriv: '0x' + 'c9'.repeat(32), assetA: nR.assetLow, assetB: nR.assetHigh, feeBps: 30, shareNote: note, fee: 0n, waitOpts: { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0 } });
    assert.equal(rmMock.captured.length, move ? 2 : 1, `lpRemove, pool ${move ? 'moved' : 'still'}`);
  }
});

test('lpAdd and wrapLp: an add also goes stale when only the pool\'s share total moved while it waited, so it is built again', async () => {
  const mock = queuedPool({ movesAfterPolls: 2, moveShares: true });
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: mock.fetchImpl });
  const n = liquidityNotes(ux, '0x' + 'ca'.repeat(32));
  const [aNote, bNote] = n.seal([n.mk(n.assetLow, 0), n.mk(n.assetHigh, 1)]);
  await ux.lpAdd({ walletPriv: '0x' + 'ca'.repeat(32), aNote, bNote, feeBps: 30, maxDonationBps: 10000, waitOpts: { intervalMs: 0, sleep: async () => {}, queuedCheckMs: 0 } });
  assert.equal(mock.captured.length, 2, 'the add was built again');
  assert.equal(String(mock.captured[0].op.sharesPre), '10000000');
  assert.equal(String(mock.captured[1].op.sharesPre), '10100000', 'on the share total the pool holds now');
  const w = queuedPool({ movesAfterPolls: 2, moveShares: true });
  const f = await wrapLpFixture(w);
  await f.ux.wrapLp({ ...f.args, waitOpts: { ...f.args.waitOpts, queuedCheckMs: 0 } });
  assert.equal(w.captured.length, 2);
  assert.equal(String(w.captured[1].op.sharesPre), '10100000');
});

test('route: refused before any proof again and again, it is built again each time and goes through on the sixth', async () => {
  const mock = movingPool({ moves: 5, failFirst: 5, fail: GATE });
  const { ux, args, waitOpts } = await routeFixture(mock);
  const said = [], slept = [];
  const r = await ux.route({ ...args, minOut: 0n, waitOpts: { ...waitOpts, onAgain: (x) => said.push(x.attempt), sleep: async (ms) => { slept.push(ms); } } });
  assert.equal(mock.captured.length, 6, 'the first build and five more');
  assert.deepEqual(said, [1, 2, 3, 4, 5], 'the page was told each time');
  assert.equal(slept.filter((ms) => ms === 1500).length, 5);
  assert.ok(r.amountOut > 0n);
});

test('route: refused before any proof more than six times, it stops there and says the pool is busy', async () => {
  const mock = movingPool({ moves: 99, failFirst: 99, fail: GATE });
  const { ux, args, waitOpts } = await routeFixture(mock);
  await assert.rejects(ux.route({ ...args, minOut: 0n, waitOpts: { ...waitOpts } }), (e) => e.poolMoving === true && e.moved === true && /pool kept moving/.test(e.message) && /Nothing was spent/.test(e.message));
  assert.equal(mock.captured.length, 7, 'the first build and six more');
});

test('wrap-swap: refused before any proof again and again, it is built again each time and goes through on the sixth', async () => {
  const mock = movingPool({ moves: 5, failFirst: 5, fail: GATE });
  const { ux, build, waitOpts, walletPriv } = await wrapFixture(mock);
  const said = [];
  const r = await ux.submitWrapSwap({ walletPriv, built: await build(), rebuild: () => build(), waitOpts: { ...waitOpts, onAgain: (x) => said.push(x.attempt) } });
  assert.equal(mock.captured.length, 6);
  assert.deepEqual(said, [1, 2, 3, 4, 5]);
  assert.ok(r.amountOut > 0n);
});

test('crossOut: a destination owner is required for every destination chain', async () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => { throw new Error('no network expected'); } });
  const walletPriv = '0x' + '79'.repeat(32);
  const w = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 0 });
  const note = { ...w.note, leafIndex: 0, path: ux.pool.zeros, root: '0x' + '00'.repeat(32), nullifier: '0x' + '11'.repeat(32) };
  await assert.rejects(ux.crossOut({ walletPriv, notes: [note], destChain: 8453 }), /destOwner/);
  await assert.rejects(ux.crossOut({ walletPriv, notes: [note], destChain: 1 }), /destOwner/);
});

// After a relayed settle, the memos the pool emitted for our leaves must equal the memos sealed locally: the relay
// picks the memo hashes it proves, so a substituted memo still settles, and only this comparison notices.
test('relayed settle: emitted memos are compared byte-for-byte with the sealed ones', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    const mv = w32(memos.length) + heads.join('') + bodies.join('');
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + mv;
  };
  const run = async (tamper) => {
    const state = {};
    const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      let obj;
      if (String(url).includes('/confidential/submit')) { state.sub = body; obj = { jobId: 'j', status: 'pending' }; }
      else if (String(url).includes('/confidential/status')) obj = { jobId: 'j', status: 'settled', txHash: '0x' + 'ab'.repeat(32) };
      else if (body && body.method === 'eth_getTransactionReceipt') {
        const { op, memos } = state.sub;
        const leaves = op.outputs.map((o) => state.pool.leaf(op.asset, o.cx, o.cy, o.owner));
        const shipped = tamper ? [memos[1], memos[0]] : memos;
        obj = { result: { logs: [{ address: state.poolAddr, topics: [state.topic, '0x' + w32(5)], data: encodeLeavesInserted(leaves, shipped) }] } };
      } else obj = { result: '0x0' };
      return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
    } });
    state.pool = ux.pool; state.poolAddr = ux.cfg.pool;
    state.topic = makeConfidentialEvmLogTopic();
    const walletPriv = '0x' + '5a'.repeat(32);
    const { note, recipientPubHex } = transferFixture(ux, walletPriv);
    return ux.transfer({ walletPriv, notes: [note], recipientPubHex, amount: 40000n, waitOpts: { intervalMs: 0, sleep: async () => {} } });
  };
  const good = await run(false);
  assert.equal(good.memoCheck.ok, true, 'identical memos pass');
  await assert.rejects(run(true), (e) => /emitted memos differ/.test(e.message) && e.memoCheck.mismatched.length === 2 && Array.isArray(e.sealedMemos));
});

// The same deposit finished twice (Finish pressed while the first submit's job is still live): each build seals the
// note's memo afresh, the relay keeps the first job and settles it with the first memo, and that memo opens to the same
// note under this wallet's key, so the second finish reads as done, not as a lost note.
test('relayed settle: a memo sealed afresh for the same note, as when one deposit is finished twice, is accepted', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + w32(memos.length) + heads.join('') + bodies.join('');
  };
  const subs = [];
  let first = null;
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) { subs.push(body); obj = { jobId: 'j', status: 'pending' }; }
    else if (String(url).includes('/confidential/status')) obj = { jobId: 'j', status: 'settled', txHash: '0x' + 'cd'.repeat(32) };
    else if (body && body.method === 'eth_getTransactionReceipt') {
      obj = { result: { logs: [{ address: ux.cfg.pool, topics: [makeConfidentialEvmLogTopic(), '0x' + w32(9)], data: encodeLeavesInserted([first.leaf], subs[0].memos) }] } };
    } else obj = { result: '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  const walletPriv = '0x' + '6b'.repeat(32), waitOpts = { intervalMs: 0, sleep: async () => {} };
  first = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 3 });
  const again = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 3 });
  assert.equal(first.leaf, again.leaf, 'the same deposit');
  assert.notEqual(first.memos[0], again.memos[0], 'sealed afresh');
  assert.equal((await ux.submitWrapSettle({ built: first, waitOpts })).memoCheck.ok, true);
  const r = await ux.submitWrapSettle({ built: again, waitOpts, depositTx: '0x' + 'ee'.repeat(32) });
  assert.equal(r.memoCheck.ok, true, 'the first memo opens to the same note under this wallet\'s key');
  // The deposit's transaction reaches the relay only when given, beside the op and never inside it (the relay keys
  // a job by its op).
  assert.ok(!('depositTx' in subs[0]) && subs[1].depositTx === '0x' + 'ee'.repeat(32) && !('depositTx' in subs[1].op), 'depositTx rides beside the op');
});

// Finishing a deposit from the page's own account: the relay only proves, and the settle carries the memos its proof
// commits to. The same deposit sent for a proof twice is proved once, with the first memos, so those are the ones sent,
// once they are seen to open to the note under this wallet's key; memos that do not are refused before anything is sent.
test('self-settled wrap: proved by the relay, sent by the caller with the memos the proof commits to', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + w32(memos.length) + heads.join('') + bodies.join('');
  };
  const subs = [], sent = [];
  let proofMemos = null, first = null;
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) { subs.push(body); obj = { jobId: 'p', status: 'pending' }; }
    else if (String(url).includes('/confidential/status')) obj = { jobId: 'p', mode: 'prove', status: 'proven', publicValues: '0x01', proof: '0x02', memos: proofMemos };
    else if (body && body.method === 'eth_getTransactionReceipt') {
      obj = { result: { logs: [{ address: ux.cfg.pool, topics: [makeConfidentialEvmLogTopic(), '0x' + w32(9)], data: encodeLeavesInserted([first.leaf], sent.at(-1).memos) }] } };
    } else obj = { result: '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  const walletPriv = '0x' + '6c'.repeat(32), waitOpts = { intervalMs: 0, sleep: async () => {} };
  const selfSettle = async (x) => { sent.push(x); return { txHash: '0x' + 'dd'.repeat(32) }; };
  honestLeaves(ux);
  first = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 4 });
  const again = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 4 });

  proofMemos = first.memos;
  const r = await ux.submitWrapSettle({ built: again, waitOpts, depositTx: '0x' + 'ee'.repeat(32), selfSettle });
  assert.equal(subs[0].mode, 'prove', 'the relay is asked for a proof only');
  assert.equal(subs[0].depositTx, '0x' + 'ee'.repeat(32), 'the deposit transaction goes with the proof request: submitWrapSettle sends it when it has one (the caller still sends the settle itself)');
  assert.deepEqual(sent[0], { jobId: 'p', publicValues: pvWithLeaves([again.leaf]), proof: '0x02', memos: first.memos }, 'the job it settles, and the memos the proof commits to, not a fresh seal');
  assert.equal(r.status, 'settled');
  assert.equal(r.txHash, '0x' + 'dd'.repeat(32));
  assert.equal(r.memoCheck.ok, true);

  // Memos for another note (another index) are not this deposit's: refused, and nothing is sent.
  proofMemos = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: 'cETH', index: 5 }).memos;
  await assert.rejects(ux.submitWrapSettle({ built: again, waitOpts, selfSettle }), /recovery-guard/);
  assert.equal(sent.length, 1, 'nothing sent');

  // A relay that returns no memos (an older one) leaves this call's own.
  proofMemos = null;
  await ux.submitWrapSettle({ built: again, waitOpts, selfSettle });
  assert.deepEqual(sent[1].memos, again.memos);
});

// An exit sent from the page's own account has no relay fee: the recipient receives the whole amount, the relay only
// proves it, and the change note's memo is checked like any other.
test('self-settled exit: no fee, the whole amount to the recipient, proved only and sent by the caller', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + w32(memos.length) + heads.join('') + bodies.join('');
  };
  const state = { subs: [], sent: [] };
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    let obj;
    if (String(url).includes('/confidential/submit')) { state.subs.push(body); obj = { jobId: 'x', status: 'pending' }; }
    else if (String(url).includes('/confidential/status')) obj = { jobId: 'x', mode: 'prove', status: 'proven', publicValues: '0x03', proof: '0x04', memos: state.subs.at(-1).memos };
    else if (body && body.method === 'eth_getTransactionReceipt') {
      const { op } = state.subs.at(-1);
      const leaf = ux.pool.leaf(op.asset, op.change[0].cx, op.change[0].cy, op.change[0].owner);
      obj = { result: { logs: [{ address: ux.cfg.pool, topics: [makeConfidentialEvmLogTopic(), '0x' + w32(1)], data: encodeLeavesInserted([leaf], state.sent.at(-1).memos) }] } };
    } else obj = { result: '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  const walletPriv = '0x' + '5f'.repeat(32), recipient = '0x' + '12'.repeat(20), waitOpts = { intervalMs: 0, sleep: async () => {} };
  const selfSettle = async (x) => { state.sent.push(x); return { txHash: '0x' + 'ab'.repeat(32) }; };
  honestLeaves(ux);
  const { note } = transferFixture(ux, walletPriv);
  const amount = BigInt(note.value) / 2n;
  const r = await ux.sendUnwrap({ note, walletPriv, recipient, amount, waitOpts, selfSettle });
  const sub = state.subs[0];
  assert.equal(sub.mode, 'prove');
  assert.equal(sub.type, 'sendunwrap');
  assert.equal(sub.op.fee, '0');
  assert.equal(BigInt(sub.op.payout), amount, 'the whole amount');
  assert.equal(state.sent[0].memos.length, 1);
  assert.equal(r.fee, 0n);
  assert.equal(r.status, 'settled');
  assert.equal(r.txHash, '0x' + 'ab'.repeat(32));
  assert.equal(r.memoCheck.ok, true);

  // The whole note: an unwrap, also with no fee and no memo.
  const whole = await ux.sendUnwrap({ note, walletPriv, recipient, amount: BigInt(note.value), waitOpts, selfSettle });
  const sub2 = state.subs[1];
  assert.equal(sub2.type, 'unwrap');
  assert.equal(sub2.mode, 'prove');
  assert.equal(sub2.op.fee, '0');
  assert.deepEqual(sub2.memos, []);
  assert.equal(whole.net, BigInt(note.value));
  assert.equal(whole.txHash, '0x' + 'ab'.repeat(32));
});

// A memo the relay replaced leaves the chain unable to open the note. The sealed memos are kept on the device under
// the settle's tx hash, and the balance scan applies them, so the note stays in the balance there.
test('relayed settle: a replaced memo is kept locally and the balance scan still recovers the note', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    const mv = w32(memos.length) + heads.join('') + bodies.join('');
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + mv;
  };
  const store = new Map();
  const prior = globalThis.localStorage;
  globalThis.localStorage = {
    get length() { return store.size; }, key: (i) => [...store.keys()][i] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); },
  };
  try {
    const state = {};
    const topic = makeConfidentialEvmLogTopic();
    const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      let obj;
      if (String(url).includes('/confidential/submit')) { state.sub = body; obj = { jobId: 'j', status: 'pending' }; }
      else if (String(url).includes('/confidential/status')) obj = { jobId: 'j', status: 'settled', txHash: '0x' + 'ab'.repeat(32) };
      else if (body && body.method === 'eth_getTransactionReceipt') {
        // Every memo shipped is the other output's memo.
        const { op, memos } = state.sub;
        const leaves = op.outputs.map((o) => ux.pool.leaf(op.asset, o.cx, o.cy, o.owner));
        state.log = { address: ux.cfg.pool, topics: [topic, '0x' + w32(0)], data: encodeLeavesInserted(leaves, [memos[1], memos[0]]), blockNumber: '0x1', transactionHash: '0x' + 'ab'.repeat(32), logIndex: '0x0' };
        obj = { result: { logs: [state.log] } };
      }
      else if (body && body.method === 'eth_blockNumber') obj = { result: '0x' + Number(DEPLOY_BLOCK).toString(16) };
      else if (body && body.method === 'eth_getLogs') obj = { result: state.log ? [state.log] : [] };
      else obj = { result: '0x0' };
      return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
    } });
    const walletPriv = '0x' + '5c'.repeat(32);
    const { note, recipientPubHex } = transferFixture(ux, walletPriv);
    const scanKey = ux.identity(walletPriv).priv;
    await assert.rejects(
      ux.transfer({ walletPriv, notes: [note], recipientPubHex, amount: 40000n, waitOpts: { intervalMs: 0, sleep: async () => {} } }),
      (e) => /emitted memos differ/.test(e.message));
    assert.ok([...store.keys()].some((k) => k.startsWith('tacit:unrecoverable-memos:')), 'the sealed memos are kept under the settle tx hash');
    const withSaved = await ux.balance(scanKey);
    assert.equal(withSaved.notes.length, 2, 'both outputs are recovered from the kept memos');
    store.clear();
    const without = await ux.balance(scanKey);
    assert.equal(without.notes.length, 0, 'the chain memos alone recover neither output');
  } finally {
    globalThis.localStorage = prior;
  }
});

// The change note of a send-and-unwrap is checked like every other relayed leaf: the memo the settle emitted must be
// the one sealed here.
test('sendUnwrap: the emitted change memo is compared with the sealed one', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + w32(memos.length) + heads.join('') + bodies.join('');
  };
  const run = async (tamper) => {
    const state = {};
    const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      let obj;
      if (String(url).includes('/confidential/submit')) { state.sub = body; obj = { jobId: 'j', status: 'pending' }; }
      else if (String(url).includes('/confidential/status')) obj = { jobId: 'j', status: 'settled', txHash: '0x' + 'ab'.repeat(32) };
      else if (body && body.method === 'eth_getTransactionReceipt') {
        const { op, memos } = state.sub;
        const leaf = state.pool.leaf(op.asset, op.change[0].cx, op.change[0].cy, op.change[0].owner);
        const shipped = tamper ? ['0x' + 'ee'.repeat(169)] : memos;
        obj = { result: { logs: [{ address: state.poolAddr, topics: [state.topic, '0x' + w32(1)], data: encodeLeavesInserted([leaf], shipped) }] } };
      } else obj = { result: '0x0' };
      return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
    } });
    state.pool = ux.pool; state.poolAddr = ux.cfg.pool; state.topic = makeConfidentialEvmLogTopic();
    const walletPriv = '0x' + '5d'.repeat(32);
    const { note } = transferFixture(ux, walletPriv);
    return ux.sendUnwrap({ note, walletPriv, recipient: '0x' + '12'.repeat(20), amount: BigInt(note.value) / 2n, feeOpts: { minFee: 1n }, waitOpts: { intervalMs: 0, sleep: async () => {} } });
  };
  const good = await run(false);
  assert.equal(good.memoCheck.ok, true, 'the sealed change memo was emitted unchanged');
  await assert.rejects(run(true), (e) => /emitted memos differ/.test(e.message) && Array.isArray(e.sealedMemos));
});

// Not waiting for the settle must not quietly skip that comparison: the result says the check has not run, and
// carries the check itself so a caller can run it once the settle lands.
test('sendUnwrap: a non-waiting exit reports the memo check as unrun, and verifyMemos() runs it later', async () => {
  const w32 = (n) => BigInt(n).toString(16).padStart(64, '0');
  const encodeLeavesInserted = (leaves, memos) => {
    const lv = [w32(leaves.length), ...leaves.map((l) => String(l).replace(/^0x/, '').padStart(64, '0'))].join('');
    const bodies = memos.map((m) => { const h = String(m).replace(/^0x/, ''); const len = h.length / 2; return w32(len) + h.padEnd(Math.ceil(len / 32) * 64, '0'); });
    let off = 32 * memos.length; const heads = [];
    for (const b of bodies) { heads.push(w32(off)); off += b.length / 2; }
    return '0x' + w32(64) + w32(64 + lv.length / 2) + lv + w32(memos.length) + heads.join('') + bodies.join('');
  };
  const run = async (tamper) => {
    const state = {};
    const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
      const body = opts && opts.body ? JSON.parse(opts.body) : null;
      let obj;
      if (String(url).includes('/confidential/submit')) { state.sub = body; obj = { jobId: 'j', status: 'pending' }; }
      else if (String(url).includes('/confidential/status')) obj = { jobId: 'j', status: 'settled', txHash: '0x' + 'ab'.repeat(32) };
      else if (body && body.method === 'eth_getTransactionReceipt') {
        const { op, memos } = state.sub;
        const leaf = state.pool.leaf(op.asset, op.change[0].cx, op.change[0].cy, op.change[0].owner);
        obj = { result: { logs: [{ address: state.poolAddr, topics: [state.topic, '0x' + w32(1)], data: encodeLeavesInserted([leaf], tamper ? ['0x' + 'ee'.repeat(169)] : memos) }] } };
      } else obj = { result: '0x0' };
      return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
    } });
    state.pool = ux.pool; state.poolAddr = ux.cfg.pool; state.topic = makeConfidentialEvmLogTopic();
    const walletPriv = '0x' + '5e'.repeat(32);
    const { note } = transferFixture(ux, walletPriv);
    return ux.sendUnwrap({ note, walletPriv, recipient: '0x' + '12'.repeat(20), amount: BigInt(note.value) / 2n, feeOpts: { minFee: 1n }, wait: false });
  };
  const r = await run(false);
  assert.equal(r.memoCheck.ok, null, 'nothing has been compared yet, and the result says so');
  assert.match(r.memoCheck.reason, /verifyMemos/);
  assert.equal(typeof r.verifyMemos, 'function');
  const checked = await r.verifyMemos();
  assert.equal(checked.memoCheck.ok, true, 'the same comparison, on demand');
  const bad = await run(true);
  await assert.rejects(bad.verifyMemos(), (e) => /emitted memos differ/.test(e.message) && Array.isArray(e.sealedMemos));
});

function makeConfidentialEvmLogTopic() {
  return '0x' + Buffer.from(keccak_256(new TextEncoder().encode('LeavesInserted(uint256,bytes32[],bytes[])'))).toString('hex');
}

// Fast-lane exit: Bitcoin-homed notes move into a native note through an authenticated OP_TRANSFER shaped for
// exec-fastlane. Each input must be a btc_note_leaf_bound member of the Bitcoin pool root, unspent in the
// reflected spent set, and signed by its Taproot key over btc_note_spend_msg — checked here as the guest does.
test('fastlane exit: authenticated transfer witness (bound leaf, non-membership, BIP-340 spend sig, transfer kernel)', async () => {
  const { verifySchnorr } = await import('../dapp/bulletproofs.js');
  const { makeConfidentialTransfer } = await import('../dapp/confidential-transfer.js');
  const ct = makeConfidentialTransfer({ keccak256: keccak_256 });
  const submitted = [];
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    const obj = String(url).includes('/confidential/submit') ? (submitted.push(body), { jobId: 'j', status: 'proven' })
      : String(url).includes('/confidential/status') ? { jobId: 'j', status: 'proven', publicValues: '0xaa', proof: '0xbb' }
      : { result: body && body.method === 'eth_gasPrice' ? '0x3b9aca00' : body && body.method === 'eth_sendRawTransaction' ? '0x' + 'cd'.repeat(32) : body && body.method === 'eth_getTransactionReceipt' ? { blockNumber: '0x1', status: '0x1' } : '0x0' };
    return { ok: true, status: 200, json: async () => obj, text: async () => JSON.stringify(obj) };
  } });
  honestLeaves(ux);
  const pool = ux.pool;
  const walletPriv = '0x' + '5b'.repeat(32);
  const asset = ux.assets[0].assetId;
  const hb = (h) => Uint8Array.from(Buffer.from(String(h).replace(/^0x/, '').padStart(64, '0'), 'hex'));
  const authPriv = '0x' + '3c'.repeat(32);
  const authKey = '0x' + Buffer.from(secp.getPublicKey(hb(authPriv), true).slice(1)).toString('hex');
  // Build the Bitcoin pool tree under this deployment's chain binding, as the reflection does.
  const chainBinding = (() => { const w = ux.buildWrap({ walletPriv, amountWei: '1000000000000000', ticker: ux.assets[0].ticker }); return w.wrapOp.chainBinding; })();
  const mk = (value, blinding) => ({ asset, value: String(value), blinding: '0x' + BigInt(blinding).toString(16).padStart(64, '0'), ...pool.commitXY(value, '0x' + BigInt(blinding).toString(16).padStart(64, '0')) });
  const notes = [mk(70000n, 11n), mk(30000n, 12n)];
  const tree = new pool.Tree();
  notes.forEach((n) => { n.leafIndex = tree.insert(pool.btcNoteLeafBound(asset, n.cx, n.cy, authKey, chainBinding)); });
  const spendRoot = tree.root();
  notes.forEach((n) => { n.path = tree.rootAndPath(n.leafIndex).path; });
  const spent = new pool.Tree();
  const MAX = '0x' + 'ff'.repeat(32), ZERO = '0x' + '00'.repeat(32);
  spent.insert(pool.imtLeaf(ZERO, MAX));
  const bitcoinSpentRoot = spent.root();
  notes.forEach((n) => { n.low = { value: ZERO, next: MAX, index: 0, path: spent.rootAndPath(0).path }; });

  const fee = 100n;
  const b = ux.buildFastlaneExitOp({ walletPriv, notes, authPriv, spendRoot, bitcoinSpentRoot, fee });
  const t = b.op.transfer;
  assert.equal(b.op.bitcoinSpentRoot, bitcoinSpentRoot);
  assert.equal(t.inputs.length, 2); assert.equal(t.outputs.length, 1);
  const outLeaves = t.outputs.map((o) => pool.leaf(asset, o.cx, o.cy, o.owner));
  assert.deepEqual(b.leaves, outLeaves);
  const OP_ID = '0x' + Buffer.from('tacit.op.transfer'.padEnd(32, '\0')).toString('hex');
  for (const inp of t.inputs) {
    assert.equal(inp.owner, authKey, 'input owner is the Taproot authority key');
    const lf = pool.btcNoteLeafBound(asset, inp.cx, inp.cy, inp.owner, b.op.chainBinding);
    const msg = pool.btcNoteSpendMsg(b.op.chainBinding, OP_ID, lf, pool.nullifier(lf), outLeaves, fee, 0n);
    assert.ok(verifySchnorr(hb(inp.sig), hb(msg), hb(authKey)), 'BIP-340 spend signature verifies under the note key');
    assert.ok(inp.low && inp.low.path.length === 32, 'non-membership witness carried per input');
  }
  const Point = ct.H.constructor; // the transfer module's own point class
  const kernel = { R: Point.fromHex(t.kernel.R.slice(2)), z: BigInt(t.kernel.z) };
  const pt = (o) => Point.fromAffine({ x: BigInt(o.cx), y: BigInt(o.cy) });
  assert.ok(ct.verifyKernel({ inC: t.inputs.map(pt), outC: t.outputs.map(pt), fee, kernel, outLeaves, domain: 'transfer' }), 'kernel verifies under the OP_TRANSFER domain with outputs bound');
  assert.ok(!ct.verifyKernel({ inC: t.inputs.map(pt), outC: t.outputs.map(pt), fee, kernel, outLeaves }), 'and not under the generic domain');
  const opened = ux.indexer._memo.openMemo(walletPriv, outLeaves[0], b.memos[0]);
  assert.ok(opened && opened.value === 99900n, 'the native output (value − fee) is recoverable from its memo');

  // Every precondition the guest enforces is checked before proving.
  assert.throws(() => ux.buildFastlaneExitOp({ walletPriv, notes, authPriv, spendRoot, bitcoinSpentRoot: ZERO, fee }), /bitcoinSpentRoot/);
  assert.throws(() => ux.buildFastlaneExitOp({ walletPriv, notes, authPriv: '0x' + '3d'.repeat(32), spendRoot, bitcoinSpentRoot, fee }), /not a member/);
  assert.throws(() => ux.buildFastlaneExitOp({ walletPriv, notes, authPriv, spendRoot: '0x' + '12'.repeat(32), bitcoinSpentRoot, fee }), /not a member/);
  const nuSpent = pool.nullifier(pool.btcNoteLeafBound(asset, notes[0].cx, notes[0].cy, authKey, chainBinding));
  const bad = notes.map((n) => ({ ...n, low: { ...n.low, next: nuSpent } }));
  assert.throws(() => ux.buildFastlaneExitOp({ walletPriv, notes: bad, authPriv, spendRoot, bitcoinSpentRoot, fee }), /non-membership/);

  // Dispatch: the relay type the prover maps to exec-fastlane.
  await ux.fastlaneExit({ walletPriv, notes, authPriv, spendRoot, bitcoinSpentRoot, fee: 0n, waitOpts: { intervalMs: 0, sleep: async () => {} } });
  assert.equal(submitted.at(-1).type, 'fastlane');
  assert.equal(submitted.at(-1).mode, 'prove', 'self-relay by default: the box proves, the user settles');
});

// ── self-settle submit: priority tip and the genesis-LP entrypoint ──
const settleStub = (tipHex) => async (url, opts) => {
  const m = JSON.parse(opts.body).method;
  const result = m === 'eth_getTransactionCount' ? '0x0' : m === 'eth_gasPrice' ? '0x3b9aca00' : m === 'eth_maxPriorityFeePerGas' ? tipHex : '0x';
  return { ok: true, json: async () => ({ result }) };
};
const settleArgs = { settlerPriv: '0x' + '11'.repeat(32), publicValues: '0x' + 'ab'.repeat(40), proof: '0x' + 'cd'.repeat(40), broadcast: false };

test('submitSettle: priority tip follows the node suggestion and is capped at 1.5 gwei', async () => {
  const low = await makeConfidentialPoolUx({ ...deps, fetchImpl: settleStub('0x2faf080') }).submitSettle(settleArgs); // 0.05 gwei
  assert.ok(low.signedRaw.includes('8402faf080'), 'signed tx carries the node-suggested 0.05 gwei tip');
  const high = await makeConfidentialPoolUx({ ...deps, fetchImpl: settleStub('0xb2d05e00') }).submitSettle(settleArgs); // 3 gwei
  assert.ok(high.signedRaw.includes('8459682f00'), 'a suggestion above the cap is clamped to 1.5 gwei');
});

// settleFromAccount: the holder's own Tacit account sends a proven op's settle and pays its gas, after the node has been
// asked whether it can.
function accountStub({ balanceWei, revert = false, receipt = 'ok' }) {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    const { method, params } = JSON.parse(opts.body);
    seen.push({ method, params });
    let result = '0x';
    if (method === 'eth_getTransactionCount') result = '0x5';
    else if (method === 'eth_gasPrice') result = '0x3b9aca00';
    else if (method === 'eth_maxPriorityFeePerGas') result = '0x2faf080';
    else if (method === 'eth_estimateGas') result = '0x7a120';            // 500,000
    else if (method === 'eth_getBalance') result = '0x' + balanceWei.toString(16);
    else if (method === 'eth_sendRawTransaction') result = '0x' + 'ab'.repeat(32);
    else if (method === 'eth_getTransactionReceipt') result = receipt === 'reverted' ? { blockNumber: '0x10', status: '0x0' } : { blockNumber: '0x10', status: '0x1' };
    if (method === 'eth_call' && revert) return { ok: true, json: async () => ({ error: { message: 'execution reverted' } }) };
    return { ok: true, json: async () => ({ result }) };
  };
  return { fetchImpl, seen };
}
const fromArgs = { settlerPriv: '0x' + '11'.repeat(32), publicValues: '0x' + 'ab'.repeat(40), proof: '0x' + 'cd'.repeat(40) };

test('settleFromAccount: an account with ETH sends the settle, with gas from the node\'s estimate plus 30%', async () => {
  const { fetchImpl, seen } = accountStub({ balanceWei: 10n ** 18n });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl });
  const r = await ux.settleFromAccount(fromArgs);
  assert.strictEqual(r.txHash, '0x' + 'ab'.repeat(32));
  assert.strictEqual(r.from.toLowerCase(), ux.account(fromArgs.settlerPriv).address.toLowerCase(), 'sent from the key\'s own Tacit account');
  const call = seen.find((x) => x.method === 'eth_call');
  assert.ok(call && call.params[0].data.startsWith('0x' + Buffer.from(keccak_256(Buffer.from('settle(bytes,bytes,bytes[])'))).toString('hex').slice(0, 8)), 'the call was run against the pool first, as settle()');
  assert.strictEqual(BigInt(call.params[0].gas), 650000n, '500,000 estimated + 30%');
  assert.ok(seen.findIndex((x) => x.method === 'eth_call') < seen.findIndex((x) => x.method === 'eth_sendRawTransaction'), 'and before anything was sent');
});

test('settleFromAccount: a settle that is mined and reverts is an error, not a success', async () => {
  const { fetchImpl } = accountStub({ balanceWei: 10n ** 18n, receipt: 'reverted' });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl });
  await assert.rejects(ux.settleFromAccount(fromArgs), (e) => e.reverted === true);
});

test('settleFromAccount: an account short of ETH is told what it holds and nothing is sent', async () => {
  const { fetchImpl, seen } = accountStub({ balanceWei: 1000n });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl });
  await assert.rejects(ux.settleFromAccount(fromArgs), (e) => /insufficient ETH for gas/.test(e.message) && e.message.toLowerCase().includes(ux.account(fromArgs.settlerPriv).address.toLowerCase()) && /holds 1000 wei/.test(e.message));
  assert.ok(!seen.some((x) => x.method === 'eth_sendRawTransaction'));
});

test('settleFromAccount: a settle the pool would reject is never sent', async () => {
  const { fetchImpl, seen } = accountStub({ balanceWei: 10n ** 18n, revert: true });
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl });
  await assert.rejects(ux.settleFromAccount(fromArgs), (e) => e.wouldRevert === true);
  assert.ok(!seen.some((x) => x.method === 'eth_sendRawTransaction'));
});

test('submitSettle: a founding LP add goes through createPairAndSettle, an ordinary settle stays settle()', async () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: settleStub('0x2faf080') });
  const sel = (sig) => Buffer.from(keccak_256(Buffer.from(sig))).toString('hex').slice(0, 8);
  const A = '0x' + '01'.repeat(32), B = '0x' + '02'.repeat(32);
  const plain = await ux.submitSettle(settleArgs);
  assert.ok(plain.signedRaw.includes(sel('settle(bytes,bytes,bytes[])')), 'ordinary settle keeps the settle selector');
  assert.ok(!plain.signedRaw.includes(sel('createPairAndSettle(bytes32,bytes32,uint32,bytes,bytes,bytes[])')));
  const found = await ux.submitSettle({ ...settleArgs, pair: { assetA: A, assetB: B, feeBps: 30 } });
  assert.ok(found.signedRaw.includes(sel('createPairAndSettle(bytes32,bytes32,uint32,bytes,bytes,bytes[])')), 'founding add uses createPairAndSettle');
  assert.ok(found.signedRaw.includes('01'.repeat(32) + '02'.repeat(32) + '0'.repeat(62) + '1e'), 'assetA, assetB and feeBps=30 ride the head words');
});

test('quoteUnwrapFee: TAC holders exit at a lower rate, never below the floor', () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const TAC = 10n ** 18n;
  const v = inSys(10n ** 18n) * 10n; // 10 ETH exit: well above the floor, so the rate decides the fee
  const feeAt = (bps) => ux.quoteUnwrapFee(v, 'cETH', { feeBps: bps }).fee;
  assert.equal(ux.holderFeeBps(), 30n);
  assert.equal(ux.quoteUnwrapFee(v, 'cETH').fee, feeAt(30n));
  for (const [held, bps] of [[99n, 30n], [100n, 25n], [999n, 25n], [1000n, 20n], [10000n, 15n], [10n ** 9n, 15n]]) {
    ux.setPublicTacHeld(held * TAC);
    assert.equal(ux.holderFeeBps(), bps, `${held} TAC`);
    assert.equal(ux.quoteUnwrapFee(v, 'cETH').fee, feeAt(bps), `${held} TAC fee`);
  }
  assert.ok(feeAt(15n) < feeAt(30n));
  // A small exit is floor-bound either way: the discount never takes it under the relay's floor.
  const small = CETH_FLOOR * 2n;
  assert.equal(ux.quoteUnwrapFee(small, 'cETH').fee, CETH_FLOOR);
  assert.equal(ux.quoteUnwrapFee(small, 'cETH', { minFee: CETH_FLOOR * 3n }).fee, small, 'gas-aware minFee still wins');
  // An explicit rate from the caller is honoured as before.
  assert.equal(ux.quoteUnwrapFee(v, 'cETH', { feeBps: 30n }).fee, feeAt(30n));
  ux.setPublicTacHeld(0);
  assert.equal(ux.holderFeeBps(), 30n);
});

test('balance: a full scan counts the wallet account\'s public TAC toward the holder rate', async () => {
  const TAC_ERC20 = getConfidentialDeployment('mainnet').assets.find((a) => a.ticker === 'cTAC').underlying.toLowerCase();
  let tacWei = 5000n * 10n ** 18n, failCall = false, calls = 0;
  const fetchImpl = async (_url, opts) => {
    const { method, params, id } = JSON.parse(opts.body);
    let result = [];
    if (method === 'eth_blockNumber') result = '0x1';
    if (method === 'eth_call' && params[0].to === TAC_ERC20 && params[0].data.startsWith('0x70a08231')) {
      calls++;
      if (failCall) return { ok: false, status: 500, json: async () => ({}) };
      result = '0x' + tacWei.toString(16).padStart(64, '0');
    }
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl });
  const key = '0x' + '33'.repeat(32);
  assert.equal(ux.holderFeeBps(), 30n);
  await ux.balance(key, { cbtc: false });
  assert.ok(calls > 0, 'read the TAC balance');
  assert.equal(ux.holderFeeBps(), 20n, '5,000 TAC on the account -> the 1,000 tier');
  tacWei = 50n * 10n ** 18n;
  await ux.balance(key, { cbtc: false, bridge: false, fromBlock: 1 });
  assert.equal(ux.holderFeeBps(), 20n, 'a windowed scan leaves the tier alone');
  failCall = true;
  await ux.balance(key, { cbtc: false });
  assert.equal(ux.holderFeeBps(), 20n, 'a failed read keeps the last reading');
  failCall = false;
  await ux.balance(key, { cbtc: false });
  assert.equal(ux.holderFeeBps(), 30n, 'below 100 TAC -> the standard rate');
});

test('balance: a connected wallet\'s public TAC also counts toward the holder rate', async () => {
  const TAC_ERC20 = getConfidentialDeployment('mainnet').assets.find((a) => a.ticker === 'cTAC').underlying.toLowerCase();
  const EXT = '0x' + 'e1'.repeat(20);
  const held = new Map([[EXT.slice(2), 1500n * 10n ** 18n]]); // only the connected wallet holds TAC
  const fetchImpl = async (_url, opts) => {
    const { method, params, id } = JSON.parse(opts.body);
    let result = [];
    if (method === 'eth_blockNumber') result = '0x1';
    if (method === 'eth_call' && params[0].to === TAC_ERC20) {
      const who = params[0].data.slice(-40);
      result = '0x' + (held.get(who) ?? 0n).toString(16).padStart(64, '0');
    }
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl });
  try {
    setExternalTacHolders(() => [EXT, 'not-an-address']);
    await ux.balance('0x' + '44'.repeat(32), { cbtc: false });
    assert.equal(ux.holderFeeBps(), 20n, '1,500 TAC in the connected wallet -> the 1,000 tier');
    setExternalTacHolders(() => { throw new Error('wallet gone'); });
    await ux.balance('0x' + '44'.repeat(32), { cbtc: false });
    assert.equal(ux.holderFeeBps(), 30n, 'no connected wallet -> only the account\'s own TAC counts');
  } finally { setExternalTacHolders(() => []); }
});

// A farm entry or LP add spends two notes against one root, the A note's. When a split has just made one of them, the
// two carry paths from different scans, and the guest cannot prove the second note against the first's root (the proof
// request comes back unexecutable). Both are then taken from one fresh scan.
test('two notes spent together: paths from different scans are replaced by one fresh scan', async () => {
  const ux = makeConfidentialPoolUx({ ...deps, fetchImpl: async () => {} });
  const priv = '0x' + '41'.repeat(32);
  const A = { leaf: '0xaa', cx: '0x1', cy: '0x2', root: '0x01', path: ['a-old'] };
  const B = { leaf: '0xbb', cx: '0x3', cy: '0x4', root: '0x02', path: ['b-new'] };
  let scans = 0;
  const scan = async () => { scans++; return { notes: [{ ...A, root: '0x02', path: ['a-new'] }, { ...B }, { leaf: '0xdd', root: '0x02' }] }; };
  const [a, b] = await ux.sameRoot(priv, A, B, { scan });
  assert.equal(scans, 1, 'one scan');
  assert.deepEqual([a.root, a.path, b.root, b.path], ['0x02', ['a-new'], '0x02', ['b-new']], 'both under the fresh root, each with its path there');
  const same = { ...B, root: '0x01' };
  const [c, d] = await ux.sameRoot(priv, A, same, { scan: async () => { throw new Error('no scan when the roots already agree'); } });
  assert.ok(c === A && d === same, 'notes already under one root pass through untouched');
  await assert.rejects(ux.sameRoot(priv, A, { leaf: '0xcc', root: '0x03' }, { scan }), /not in a fresh scan/, 'a note the scan does not list is refused plainly');
  const byCoords = await ux.sameRoot(priv, { cx: '0x1', cy: '0x2', root: '0x09' }, B, { scan });
  assert.equal(byCoords[0].root, '0x02', 'a note without its leaf is matched by its commitment');
});

// A pool whose shares belong to a standalone farm (the SPX pairs) bonds into THAT farm's controller, whichever controller the caller names:
// the launch manager takes none of those shares, and a settle sent to it reverts (WrongStakeAsset) after the proof has been made and paid for.
test('buildLpBondOp: an SPX pair bonds into its own farm, never the launch manager; a standalone farm named for another pool is refused', async () => {
  const { sha256: nsha } = await import('../node_modules/@noble/hashes/sha2.js');
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
  const farm = getConfidentialDeployment('mainnet').farm;
  const erc20Id = (token) => { const b = new Uint8Array(46); b.set(new TextEncoder().encode('tacit-evm-token-v1')); new DataView(b.buffer).setBigUint64(18, 1n); b.set(Uint8Array.from(Buffer.from(token.replace(/^0x/, ''), 'hex')), 26); return '0x' + Buffer.from(nsha(b)).toString('hex'); };
  const SPX = erc20Id('0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c');
  const other = { 'SPX/TAC': ux.assetByTicker.cTAC.assetId, 'SPX/cETH': ux.assetByTicker.cETH.assetId };
  const walletPriv = '0x' + 'c5'.repeat(32), id = ux.identity(walletPriv), pool = ux.pool;
  assert.equal(farm.standalone.length, 2);
  for (const f of farm.standalone) {
    // the dapp's own derivations land on the farm's configured pool and share asset
    const [lo, hi] = BigInt(SPX) < BigInt(other[f.pair]) ? [SPX, other[f.pair]] : [other[f.pair], SPX];
    const pid = pool.evmPoolId(lo, hi, f.feeBps);
    assert.equal(pid.toLowerCase(), f.poolId.toLowerCase(), `${f.pair}: the pool id the dapp derives is the configured one`);
    assert.equal(pool.evmLpShareId(pid).toLowerCase(), f.lpAsset.toLowerCase(), `${f.pair}: so is its share asset`);
    const tree = new pool.Tree();
    const mk = (asset, idx) => {
      const dn = pool.deriveNote(id.priv, asset, idx), blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0'), owner = pool.nkToOwner(dn.secret), c = pool.commitXY(1000n, blinding);
      return { asset, value: '1000', ...c, owner, secret: dn.secret, blinding, leafIndex: tree.insert(pool.leaf(asset, c.cx, c.cy, owner)) };
    };
    const a = mk(lo, 0), b = mk(hi, 1);
    for (const n of [a, b]) { n.path = tree.rootAndPath(n.leafIndex).path; n.root = tree.root(); }
    const args = { walletPriv, aNote: a, bNote: b, feeBps: f.feeBps, reserveAPre: 10000n, reserveBPre: 10000n, sharesPre: 10000n };
    for (const named of [farm.manager, f.controller]) {
      const built = ux.buildLpBondOp({ ...args, controller: named });
      assert.equal(String(built.op.controller).toLowerCase(), f.controller.toLowerCase(), `${f.pair}: bonded into its own farm even when ${named === farm.manager ? 'the manager' : 'its own controller'} is named`);
      assert.equal(built.controller.toLowerCase(), f.controller.toLowerCase());
      assert.equal(built.lpAsset.toLowerCase(), f.lpAsset.toLowerCase());
    }
    // the other SPX farm's controller, named for this pool's notes, is the same override (this pool's own farm wins)
    const otherFarm = farm.standalone.find((x) => x !== f);
    assert.equal(String(ux.buildLpBondOp({ ...args, controller: otherFarm.controller }).op.controller).toLowerCase(), f.controller.toLowerCase());
  }
  // a launch pool still goes to whatever controller is named (the manager), and a standalone farm named for a pool that is not its own is refused
  const tree = new pool.Tree(), assetLow = '0x0a' + 'a'.repeat(62), assetHigh = '0x' + 'b0'.repeat(32);
  const mk = (asset, idx) => {
    const dn = pool.deriveNote(id.priv, asset, idx), blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0'), owner = pool.nkToOwner(dn.secret), c = pool.commitXY(1000n, blinding);
    return { asset, value: '1000', ...c, owner, secret: dn.secret, blinding, leafIndex: tree.insert(pool.leaf(asset, c.cx, c.cy, owner)) };
  };
  const a = mk(assetLow, 0), b = mk(assetHigh, 1);
  for (const n of [a, b]) { n.path = tree.rootAndPath(n.leafIndex).path; n.root = tree.root(); }
  const launch = { walletPriv, aNote: a, bNote: b, feeBps: 30, reserveAPre: 10000n, reserveBPre: 10000n, sharesPre: 10000n };
  assert.equal(String(ux.buildLpBondOp({ ...launch, controller: farm.manager }).op.controller).toLowerCase(), farm.manager.toLowerCase(), 'a launch pool bonds into the manager');
  assert.throws(() => ux.buildLpBondOp({ ...launch, controller: farm.standalone[0].controller }), /takes a different pool/, 'an SPX farm named for another pool is refused before any proof');
});

// A position opened with lpBond into a stand-alone farm leaves no event and no LP note, so the page keeps a record of it (lpBond does, for every page).
test('lpBondRecord: the record kept for a stand-alone position reproduces its receipt leaf and its owner key', async () => {
  const { sha256: nsha } = await import('../node_modules/@noble/hashes/sha2.js');
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
  const farm = getConfidentialDeployment('mainnet').farm, f = farm.standalone[0], pool = ux.pool;
  const b32 = new Uint8Array(46); b32.set(new TextEncoder().encode('tacit-evm-token-v1')); new DataView(b32.buffer).setBigUint64(18, 1n); b32.set(Uint8Array.from(Buffer.from('e0f63a424a4439cbe457d80e4f4b51ad25b2c56c', 'hex')), 26);
  const SPX = '0x' + Buffer.from(nsha(b32)).toString('hex'), TAC = ux.assetByTicker.cTAC.assetId;
  const [lo, hi] = BigInt(SPX) < BigInt(TAC) ? [SPX, TAC] : [TAC, SPX];
  const walletPriv = '0x' + 'c6'.repeat(32), id = ux.identity(walletPriv), tree = new pool.Tree();
  const mk = (asset, idx) => {
    const dn = pool.deriveNote(id.priv, asset, idx), blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0'), owner = pool.nkToOwner(dn.secret), c = pool.commitXY(1000n, blinding);
    return { asset, value: '1000', ...c, owner, secret: dn.secret, blinding, leafIndex: tree.insert(pool.leaf(asset, c.cx, c.cy, owner)) };
  };
  const a = mk(lo, 0), b = mk(hi, 1);
  for (const n of [a, b]) { n.path = tree.rootAndPath(n.leafIndex).path; n.root = tree.root(); }
  const built = ux.buildLpBondOp({ walletPriv, controller: farm.manager, aNote: a, bNote: b, feeBps: f.feeBps, reserveAPre: 10000n, reserveBPre: 10000n, sharesPre: 10000n });
  assert.equal(built.controller.toLowerCase(), f.controller.toLowerCase());
  const rec = ux.lpBondRecord({ walletPriv, controller: built.controller, lpAsset: built.lpAsset, anchorLeaf: built.anchorLeaf, shares: built.dShares, receiptLeaf: built.receiptLeaf });
  assert.equal(rec.receiptLeaf, built.receiptLeaf);
  assert.equal(rec.shares, String(built.dShares));
  assert.equal(pool.farmReceiptLeaf('0x' + '00'.repeat(12) + f.controller.slice(2).toLowerCase(), rec.lpAsset, BigInt(rec.shares), rec.owner, rec.nonce).toLowerCase(), rec.receiptLeaf.toLowerCase(), 'owner, nonce and shares give the receipt leaf the pool holds');
  const xOnly = '0x' + Buffer.from(secp.getPublicKey(Uint8Array.from(Buffer.from(rec.ownerPriv.slice(2), 'hex')), true).subarray(1)).toString('hex');
  assert.equal(xOnly, rec.owner, 'ownerPriv is the key of the receipt owner');
});

test('keepFarmPosition: tried again while the position cannot be seen yet, stopped by a record that cannot be right, and never throws', async () => {
  const ux = makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }) });
  const rec = { receiptLeaf: '0x' + '11'.repeat(32) }, nap = async () => {}, flush = () => new Promise((r) => setTimeout(r, 25));
  let calls = 0, opts;
  const settling = async (_r, o) => { calls++; opts = o; if (calls < 3) throw new Error('farm-import: the receipt leaf is not in the pool tree'); };
  assert.equal(await ux.keepFarmPosition(rec, { walletPriv: 'w', importer: settling, sleep: nap }), true);
  assert.equal(calls, 3, 'tried again until the settle was visible');
  assert.equal(opts.own, true, 'a record the page made itself is marked as its own (it is not an imported one)');
  let wrong = 0;
  assert.equal(await ux.keepFarmPosition(rec, { walletPriv: 'w', importer: async () => { wrong++; throw new Error('farm-import: the record is for a different farm'); }, sleep: nap }), false);
  assert.equal(wrong, 1, 'a record that cannot be right is not tried again');
  let never = 0;
  assert.equal(await ux.keepFarmPosition(rec, { walletPriv: 'w', importer: async () => { never++; throw new Error('farm-import: the farm does not hold this position live (already unbonded?)'); }, sleep: nap, quick: 3, later: 2 }), false);
  await flush();
  assert.equal(never, 3 + 2, 'the quick tries, then the quiet ones');
  let only = 0;
  assert.equal(await ux.keepFarmPosition(rec, { walletPriv: 'w', importer: async () => { only++; throw new Error('network'); }, sleep: nap, quick: 0, later: 2 }), false);
  await flush();
  assert.equal(only, 2, 'quick: 0 waits for nothing and tries only in the background');
  await assert.doesNotReject(ux.keepFarmPosition(rec, { walletPriv: 'w', importer: async () => { throw 'a string'; }, sleep: nap, quick: 1, background: false }));
});


// ── positions opened into a stand-alone farm before a page kept a record of them are found from the settle that opened each ──
const SOLO_PV = readFileSync(new URL('./fixtures/solo-bond-public-values.hex', import.meta.url), 'utf8').trim();   // the public values of a real SPX/TAC join on mainnet
const soloStub = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' });
const soloUx = () => makeConfidentialPoolUx({ ...deps, network: 'mainnet', fetchImpl: soloStub });
// a settle(bytes,bytes,bytes[]) call carrying public values, as a transaction's input
const settleInput = (pvHex) => {
  const word = (n) => BigInt(n).toString(16).padStart(64, '0'), padTo = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64);
  const bytes = (h) => word(h.length / 2) + padTo(h), pv = pvHex.replace(/^0x/, ''), proof = '00';
  const offProof = 96 + 32 + padTo(pv).length / 2, offMemos = offProof + 32 + padTo(proof).length / 2;
  return '0x717fd7f2' + word(96) + word(offProof) + word(offMemos) + bytes(pv) + bytes(proof) + word(0);
};
// the real public values with the first cdpMints entry's shares, receipt leaf and owner replaced (the layout is the one decodeCdpFields reads)
const withMint = (pvHex, { shares, receipt, owner }) => {
  let s = pvHex.replace(/^0x/, '');
  const base = Number(BigInt('0x' + s.slice(0, 64))), at = (o) => (base + o) * 2, u = (o) => BigInt('0x' + s.slice(at(o), at(o) + 64));
  const arr = Number(u(22 * 32)), el = arr + 32 + Number(u(arr + 32)), legs = el + Number(u(el + 5 * 32));
  const put = (o, hex) => { const i = at(o); s = s.slice(0, i) + hex.replace(/^0x/, '').padStart(64, '0') + s.slice(i + 64); };
  put(legs + 64, BigInt(shares).toString(16)); put(el + 128, receipt); put(el + 192, owner);
  return '0x' + s;
};

test('decodeCdpMints: a real SPX/TAC join on mainnet reads as one receipt bond into its stand-alone farm, with its shares and receipt leaf', async () => {
  const ux = soloUx(), f = getConfidentialDeployment('mainnet').farm.standalone[0];
  const mints = ux.decodeCdpMints('0x' + SOLO_PV);
  assert.equal(mints.length, 1);
  const m = mints[0];
  assert.equal(m.controller.toLowerCase(), f.controller.toLowerCase());
  assert.equal(m.positionLeaf, '0x' + '00'.repeat(31) + '01', 'the receipt sentinel');
  assert.equal(m.debtValue, 0n, 'a bond, not a harvest');
  assert.equal(m.legs.length, 1);
  assert.equal(m.legs[0].asset.toLowerCase(), f.lpAsset.toLowerCase());
  assert.equal(m.legs[0].value, 59478039n);
  assert.equal(m.rateSnapshot.toLowerCase(), '0x34228afedbd6b6ad9f52957c999cc4ac551a61eadc694f89353cc80858535967', 'the receipt leaf');
  assert.match(m.owner, /^0xb467f2ea/i);
  const { makeConfidentialLockScan } = await import('../dapp/confidential-lock-scan.js');
  const fields = makeConfidentialLockScan({ pool: ux.pool }).decodePublicValuesLockFields('0x' + SOLO_PV);
  assert.ok(fields.leaves.some((l) => l.toLowerCase() === m.rateSnapshot.toLowerCase()), 'the receipt leaf is one of the leaves that settle inserted');
});

test('recoverSoloFarmPositions: a position opened before any record was kept is found from its settle, only for the wallet whose key re-derives it', async () => {
  const { sha256: nsha } = await import('../node_modules/@noble/hashes/sha2.js');
  const ux = soloUx(), pool = ux.pool, farm = getConfidentialDeployment('mainnet').farm, f = farm.standalone[0];
  const b = new Uint8Array(46); b.set(new TextEncoder().encode('tacit-evm-token-v1')); new DataView(b.buffer).setBigUint64(18, 1n); b.set(Uint8Array.from(Buffer.from('e0f63a424a4439cbe457d80e4f4b51ad25b2c56c', 'hex')), 26);
  const SPX = '0x' + Buffer.from(nsha(b)).toString('hex'), TAC = ux.assetByTicker.cTAC.assetId;
  const lc = (x) => String(x).toLowerCase();
  const wallet = (seed) => {
    const walletPriv = '0x' + seed.repeat(32), id = ux.identity(walletPriv), mk = (asset, idx) => {
      const dn = pool.deriveNote(id.priv, asset, idx), blinding = '0x' + BigInt(dn.blinding).toString(16).padStart(64, '0'), owner = pool.nkToOwner(dn.secret), c = pool.commitXY(1000n, blinding);
      const leaf = pool.leaf(asset, c.cx, c.cy, owner);
      return { asset, value: 1000n, ...c, owner, secret: dn.secret, blinding, leaf, nullifier: pool.nativeNu(owner, dn.secret, leaf) };
    };
    const [lo, hi] = BigInt(SPX) < BigInt(TAC) ? [SPX, TAC] : [TAC, SPX], a = mk(lo, 0), c = mk(hi, 1);
    return { walletPriv, id, a, b: c, st: { id, owned: [a, c], spent: new Set([lc(a.nullifier), lc(c.nullifier)]) } };
  };
  const mine = wallet('c7'), other = wallet('c8');
  const keys = ux.lpBondPosition({ walletPriv: mine.walletPriv, controller: f.controller, lpAsset: f.lpAsset, anchorLeaf: mine.a.leaf });
  const receipt = pool.farmReceiptLeaf('0x' + '00'.repeat(12) + f.controller.slice(2).toLowerCase(), f.lpAsset, 777n, keys.owner, keys.nonce);
  const input = settleInput(withMint('0x' + SOLO_PV, { shares: 777n, receipt, owner: keys.owner }));
  const H = '0x' + 'ab'.repeat(32), events = (w) => [{ type: 'NullifiersSpent', nullifiers: [w.a.nullifier, w.b.nullifier], txHash: H }];
  const run = async (w, over = {}) => {
    const fetched = [], imported = [], checked = over.checked || new Set();
    const kept = await ux.recoverSoloFarmPositions({ walletPriv: w.walletPriv, st: w.st, events: over.events || events(w), checked,
      getTxInput: async (h) => { fetched.push(h); return input; }, importer: over.importer || (async (rec, o) => { imported.push({ rec, o }); }) });
    return { kept, fetched, imported, checked };
  };

  const r1 = await run(mine);
  assert.deepEqual(r1.kept, [receipt.toLowerCase()]);
  assert.equal(r1.fetched.length, 1);
  const { rec, o } = r1.imported[0];
  assert.equal(rec.receiptLeaf.toLowerCase(), receipt.toLowerCase());
  assert.equal(rec.lpAsset.toLowerCase(), f.lpAsset.toLowerCase());
  assert.equal(rec.shares, '777');
  assert.equal(rec.owner, keys.owner); assert.equal(rec.nonce, keys.nonce); assert.equal(rec.ownerPriv, keys.ownerPriv);
  assert.equal(rec.controller.toLowerCase(), f.controller.toLowerCase());
  assert.equal(o.own, true, 'a record the page re-derived is its own, not an imported one');
  const again = await run(mine, { checked: r1.checked });
  assert.equal(again.fetched.length, 0, 'a settle already read is not fetched again');

  const r2 = await run(other);
  assert.equal(r2.fetched.length, 1);
  assert.deepEqual(r2.kept, [], 'another wallet\'s key does not re-derive this receipt, so nothing is kept for it');
  assert.equal(r2.imported.length, 0);

  const closed = await run(mine, { importer: async () => { throw new Error('farm-import: the farm does not hold this position live (already unbonded?)'); } });
  assert.deepEqual(closed.kept, []);
  assert.equal((await run(mine, { checked: closed.checked })).fetched.length, 0, 'a closed position is not looked for again');

  const early = await run(mine, { importer: async () => { throw new Error('farm-import: the receipt leaf is not in the pool tree'); } });
  assert.deepEqual(early.kept, []);
  assert.equal((await run(mine, { checked: early.checked })).fetched.length, 1, 'a settle whose leaf is not visible yet is looked at again');

  const none = await run(mine, { events: [] });
  assert.equal(none.fetched.length, 0, 'no spending transaction is known for the wallet\'s notes: nothing is fetched');
  const unrelated = wallet('c9'); unrelated.a.asset = '0x' + '0a'.repeat(32); unrelated.b.asset = '0x' + '0b'.repeat(32);
  assert.equal((await run(unrelated)).fetched.length, 0, 'two notes that are not the two sides of a stand-alone farm\'s pool: nothing is fetched');
});
