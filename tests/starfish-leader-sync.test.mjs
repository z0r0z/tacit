// The leader's log sync (`sync`, `resync`, `follow`, `logs` of starfish-leader/leader.mjs, cut out of the file as written and run against a stubbed chain
// and node): a log counts as handled only once what it carries is taken, so one failed read or hand-over does not lose it for good, and a resync reads
// every log again.
//   node tests/starfish-leader-sync.test.mjs                       (the repo's leader)
//   LEADER_SRC=/path/to/leader.mjs node tests/starfish-leader-sync.test.mjs   (any other copy, e.g. an older one, to see what it did)
import assert from 'node:assert';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const SRC = process.env.LEADER_SRC || here('../starfish-leader/leader.mjs');
const src = readFileSync(SRC, 'utf8');
const cut = (name) => { const a = src.indexOf(`async function ${name}(`); assert.ok(a >= 0, `leader.mjs has no ${name}()`); const b = src.indexOf('\n}\n', a); return src.slice(a, b + 3); };
const href = (p) => pathToFileURL(here(p)).href;
// the hand-over of queue entries in requests the node takes (an older copy of the leader has none: it posts them all at once)
const postQueued = src.includes('async function postQueued(') ? `const QUEUED_BODY = ${src.match(/const QUEUED_BODY = ([0-9_]+)/)[1]};\n${cut('postQueued')}` : '';

const modPath = join(mkdtempSync(join(tmpdir(), 'leader-sync-')), 'sync.mjs');
writeFileSync(modPath, `
import { bytesOf, hexOf, topic, eventArgs, encode } from '${href('../starfish-leader/abi.mjs')}';
import { num } from '${href('../tacit-leader/rpc.mjs')}';
import { readLogs, mayGiveUp } from '${href('../starfish-leader/reads.mjs')}';
import { concatBytes } from '${href('../dapp/vendor/tacit-deps.min.js')}';
export const world = { head: 100, logs: [], txMissing: 0, queuedFails: 0, rangeLimit: 0, getLogsCalls: 0, calls: { queued: [], tx: 0, landed: 0, reset: 0 }, events: [] };
const logSpan = { n: 4000, good: 0 };
const BLOCKS = '0x' + 'b1'.repeat(20), FROM_BLOCK = 1, LOG_LAG = 2, REREAD = 64;
const said = (e) => String(e?.message || e);
const log = (o) => world.events.push(o);
const rpc = { call: async (m, p) => {
  if (m === 'eth_blockNumber') return '0x' + world.head.toString(16);
  if (m === 'eth_getLogs') { const f = Number(p[0].fromBlock), t = Number(p[0].toBlock); world.getLogsCalls++; if (world.rangeLimit && t - f + 1 > world.rangeLimit) throw new Error('eth_getLogs: query exceeds max block range ' + world.rangeLimit); return world.logs.filter((l) => Number(l.blockNumber) >= f && Number(l.blockNumber) <= t && p[0].topics[0].includes(l.topics[0])); }
  if (m === 'eth_getTransactionByHash') { world.calls.tx++; if (world.txMissing > 0) { world.txMissing--; return null; } return { to: BLOCKS, hash: p[0] }; }
  if (m === 'eth_getTransactionReceipt') return { logs: [] };
  throw new Error('rpc ' + m);
} };
async function node(method, path, body) {
  if (path === '/queued') {
    world.calls.queuedTries = (world.calls.queuedTries || 0) + 1;
    if (JSON.stringify(body).length > 1 << 20) throw new Error('/queued: too large');   // the node's body limit (MAX_BODY, 1 MiB)
    if (world.queuedFailOn === world.calls.queuedTries) throw new Error('/queued: 503');
    if (world.queuedFails > 0) { world.queuedFails--; throw new Error('/queued: 503'); } world.calls.queued.push(body.entries.map((e) => e.index)); return {}; }
  if (path === '/reset') { world.calls.reset++; return {}; }
  throw new Error('node ' + path);
}
const T_LANDED = topic('TacitBlocksV2', 'Landed'), T_PUBLISHED = topic('TacitBlocksV2', 'Published'), T_FORCED = topic('TacitBlocksV2', 'Forced'), T_DEPOSITED = topic('TacitBlocksV2', 'Deposited');
let syncedTo = FROM_BLOCK - 1, nodeHeight = 0, diverged = 0, restored = false;
let unreadAt = 0;
const LOG_TRIES = 200, tries = new Map();
const handled = new Map(), forced = new Map(), deposits = new Map(), young = new Map();
const kept = () => 'k', word = () => new Uint8Array(32);
const keepFollowing = () => {}, confirmDeposits = async () => {}, replayArchive = async () => {}, archive = () => {}, traceOf = async () => null;
const publishedLand = () => null, readLand = async () => ({ publicValues: '0x', lists: [] });
const landedInNode = async (height) => { world.calls.landed++; nodeHeight = height; };
${cut('logs')}
${cut('follow')}
${postQueued}
${cut('sync')}
${cut('resync')}
export const api = { sync, resync, forced: () => [...forced.keys()], syncedTo: () => syncedTo, nodeHeight: () => nodeHeight, handled: () => handled.size };
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
export const forcedLog = (block, idx, index, hash = w(0xabc)) => ({ address: BLOCKS, blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), blockHash: hash, transactionHash: w(block * 1000 + idx), topics: [T_FORCED, w(index), w(0xabc)], data: hexOf(encode(['bytes'], ['0x' + 'ee'.repeat(40)])) });
export const forcedBig = (block, idx, index, size) => ({ ...forcedLog(block, idx, index), data: hexOf(encode(['bytes'], ['0x' + 'ee'.repeat(size)])) });
export const landedLog = (block, idx, height) => ({ address: BLOCKS, blockNumber: '0x' + block.toString(16), logIndex: '0x' + idx.toString(16), blockHash: w(0xabc), transactionHash: w(block * 1000 + idx), topics: [T_LANDED, w(height), w(0xabc)], data: hexOf(concatBytes(bytesOf(w(1)), bytesOf(w(2)), bytesOf(w(3)))) });
export const brokenLog = (block, idx, index) => ({ ...forcedLog(block, idx, index), data: '0x12' });
`);
const fresh = (tag) => import(pathToFileURL(modPath).href + '?' + tag);
const quiet = async (f) => { try { await f(); return null; } catch (e) { return e; } };

// A: a Forced entry whose hand-over to the node fails once is handed over on a later pass
{
  const { world, api, forcedLog } = await fresh('A');
  world.logs.push(forcedLog(90, 0, 7)); world.queuedFails = 1;
  await quiet(api.sync);
  for (let i = 0; i < 3; i++) { world.head += 1; await quiet(api.sync); }
  assert.ok(world.calls.queued.flat().includes(7), 'A: the entry never reached the node after one failed /queued');
  assert.ok(api.forced().includes(7), 'A: the leader forgot the entry');
}
// B: a Landed log whose transaction the endpoint does not return once is read again, and the node follows the block
{
  const { world, api, landedLog } = await fresh('B');
  world.logs.push(landedLog(90, 0, 1)); world.txMissing = 1;
  await quiet(api.sync);
  for (let i = 0; i < 3; i++) { world.head += 1; await quiet(api.sync); }
  assert.equal(api.nodeHeight(), 1, 'B: the landing was never followed after one missing transaction');
}
// C: after a resync every log is read again, and an entry read before is handed to the node again
{
  const { world, api, forcedLog } = await fresh('C');
  world.logs.push(forcedLog(90, 0, 7));
  await api.sync();
  const before = world.calls.queued.flat().filter((x) => x === 7).length;
  await api.resync('test');
  world.head += 1;
  await quiet(api.sync);
  const after = world.calls.queued.flat().filter((x) => x === 7).length;
  assert.equal(after - before, 1, 'C: the entry was not handed to the node again after the node was reset');
  assert.ok(api.forced().includes(7), 'C: the leader no longer knows the entry after a resync');
}
// D: a log that can never be read does not hold the others back, nor the cursor for good
{
  const { world, api, forcedLog, brokenLog } = await fresh('D');
  world.logs.push(brokenLog(90, 0, 5), forcedLog(90, 1, 6));
  for (let i = 0; i < 205; i++) { world.head += 1; await quiet(api.sync); }
  assert.ok(world.calls.queued.flat().includes(6), 'D: a good entry waited behind a broken log');
  assert.ok(world.events.some((e) => e.logGivenUp), 'D: the broken log was never given up on');
  assert.ok(api.syncedTo() >= 100, 'D: the cursor never moved past the broken log');
}
// E: a log at the same place in another block (a reorganised one) is not taken for the log read before
{
  const { world, api, forcedLog } = await fresh('E');
  world.logs.push(forcedLog(90, 0, 7, '0x' + '11'.repeat(32)));
  await api.sync();
  world.logs.length = 0;
  world.logs.push(forcedLog(90, 0, 8, '0x' + '22'.repeat(32)));
  world.head += 1;
  await api.sync();
  assert.ok(world.calls.queued.flat().includes(8), 'E: the entry of the new block was skipped for the old one at the same position');
}
// F: entries posted in one Ethereum block that together pass the node's 1 MiB body limit reach the node in several requests (five of the contract's
// largest entries, and eight of half that), and the leader does not stall on them
for (const [tag, count, size] of [['F5', 5, 126_976], ['F8', 8, 65_536], ['F12', 12, 126_976]]) {
  const { world, api, forcedBig } = await fresh(tag);
  for (let i = 0; i < count; i++) world.logs.push(forcedBig(90, i, i, size));
  for (let i = 0; i < 3; i++) { world.head += 1; await quiet(api.sync); }
  const got = new Set(world.calls.queued.flat());
  for (let i = 0; i < count; i++) assert.ok(got.has(i), `${tag}: entry ${i} never reached the node (the request was over its body limit)`);
  assert.ok(world.calls.queued.every((r) => r.length >= 1), `${tag}: an empty request`);
  assert.ok(api.syncedTo() >= 100, `${tag}: the cursor never moved past the entries`);
}
// G: when the second of several requests fails once, the entries of the first are not handed over again, the rest are on a later pass
{
  const { world, api, forcedBig } = await fresh('G');
  for (let i = 0; i < 6; i++) world.logs.push(forcedBig(90, i, i, 126_976));
  world.queuedFailOn = 2;
  await quiet(api.sync);
  const first = world.calls.queued.flat();
  assert.ok(first.length >= 1 && first.length < 6, 'G: the first pass took none or all of the entries');
  for (let i = 0; i < 3; i++) { world.head += 1; await quiet(api.sync); }
  const all = world.calls.queued.flat();
  for (let i = 0; i < 6; i++) assert.equal(all.filter((x) => x === i).length, 1, `G: entry ${i} reached the node ${all.filter((x) => x === i).length} times`);
}
// H: a Landed log the leader cannot take in (its transaction is not to be had) is never given up on, however many passes it takes: the cursor holds,
// and the landing is followed as soon as the endpoint has the transaction (a log that is given up on, as in D, would leave the node a block behind
// the contract for good, and say nothing)
{
  const { world, api, landedLog } = await fresh('H');
  world.logs.push(landedLog(90, 0, 1)); world.txMissing = 100000;
  for (let i = 0; i < 230; i++) { world.head += 1; await quiet(api.sync); }
  assert.ok(!world.events.some((e) => e.logGivenUp), 'H: a landing was given up on');
  assert.ok(api.syncedTo() < 90, 'H: the cursor moved past a landing that was not taken');
  world.txMissing = 0;
  world.head += 1; await quiet(api.sync);
  assert.equal(api.nodeHeight(), 1, 'H: the landing was not followed once its transaction could be read');
}
// I: an endpoint that refuses a log range over 100 blocks (a free plan's limit): the read asks for fewer blocks, the entry in it reaches the node, the
// cursor reaches the head, and the refusal is said (before, the same range was asked for each pass and the leader never read a log again)
{
  const { world, api, forcedLog } = await fresh('I');
  world.head = 2000; world.rangeLimit = 100;
  world.logs.push(forcedLog(1500, 0, 7));
  await api.sync();
  assert.ok(world.calls.queued.flat().includes(7), 'I: the entry never reached the node on an endpoint with a range limit');
  assert.ok(api.syncedTo() >= 1990, 'I: the cursor did not reach the head');
  assert.ok(world.events.some((e) => e.logsRefused), 'I: the refusal was not said');
}
console.log('ok: the leader log sync (A to I)');
