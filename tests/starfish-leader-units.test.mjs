// The v2 leader's parts: its ABI is the contract's, a landed block is read only from what the contract received, what `land` refuses for whose
// turn it is, a block's time and the queue it reaches, the archive and the exits it keeps, the tips it quotes, and the two provers and the hash
// leg's landing step it runs.
//   node tests/starfish-leader-units.test.mjs
import assert from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, concatBytes } from '../dapp/vendor/tacit-deps.min.js';
import { ABI, decodeLand, readLand, landCalldata, landRefusal, stuckAt, capsOf, landInputFromTrace, callTraceFromParity, listsMatch, listHash, memoHash, calldata, calldataOf, returned, encode, decode, eventArgs, topic, errorName, hexOf, bytesOf, wordOf } from '../starfish-leader/abi.mjs';
import { archiveEntry, loadArchive } from '../starfish-leader/archive.mjs';
import { exitsIn, movesIn, splitKey } from '../starfish-leader/exits.mjs';
import { feeTerms, quote, blockReady, landCover, payoutGas, worthWei, blockCostWei, blockPays, subsidyLedger, shortfallAccount, forcedYields } from '../starfish-leader/fees.mjs';
import { fill, proveBoth, zirenLand, zirenDigest, proverEnv } from '../starfish-leader/provers.mjs';
import { heldToJson, heldFromJson } from '../starfish-leader/held-store.mjs';
import { settle, twoStep, readCalls, zirenVerified, fitsMempool, settlementGas, MEMPOOL_TX_BYTES, TX_ENVELOPE_BYTES, TX_GAS_CAP } from '../starfish-leader/ziren.mjs';
import { execFileSync } from 'node:child_process';
import { paddedGas } from '../tacit-leader/rpc.mjs';
import { backlogged } from '../tacit-leader/queue.mjs';
import { metadataOf, announceCalldata, makeAnnounceBook, announceLeft, ETH_ASSET } from '../starfish-leader/announce.mjs';
import { registrationCalldata, addressFromCalldata } from '../starfish-leader/registry.mjs';

const OUT = fileURLToPath(new URL('../contracts/starfish/out', import.meta.url));
const b = (n, v) => new Uint8Array(n).fill(v);
const w = (v) => b(32, v);

// ──────────────────── the ABI is forge's ────────────────────

const files = { TacitBlocksV2: 'TacitBlocksV2.sol/TacitBlocksV2.json', IBlockVerifier: 'TacitBlocksV2.sol/IBlockVerifier.json', ITurns: 'TacitBlocksV2.sol/ITurns.json', ZirenBlockVerifier: 'ZirenBlockVerifier.sol/ZirenBlockVerifier.json', IZirenProofVerifier: 'ZirenBlockVerifier.sol/IZirenProofVerifier.json' };
if (existsSync(join(OUT, files.TacitBlocksV2))) {
  for (const [k, f] of Object.entries(files)) assert.deepEqual(ABI[k], JSON.parse(readFileSync(join(OUT, f), 'utf8')).abi, `abi.json's ${k} is forge's (contracts/starfish/out): regenerate it`);
} else console.log('contracts/starfish/out is not built: abi.json not compared');
assert.equal(hexOf(calldata('TacitBlocksV2', 'land', ['0x', [], ['0x', '0x', [], [], '0x', '0x', [], '0x', '0x']]).subarray(0, 4)), '0x37755a56', 'land(bytes,bytes[],(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))');
assert.equal(topic('TacitBlocksV2', 'Landed'), '0x6b81a6ace4698ebd504b19c51c29db008487debb3ffbbd02be075388d6289742', 'Landed(uint256,bytes32,bytes32,address,bytes32)');
assert.deepEqual(returned('TacitBlocksV2', 'pending', hexOf(concatBytes(w(0).fill(0, 0, 12).map((x, i) => (i < 12 ? 0 : 0xab)), encode(['uint256', 'uint256'], [77n, 3n])))), ['0x' + 'ab'.repeat(20), 77n, 3n]);
assert.equal(errorName('0x' + Buffer.from(sha256 ? [] : []).toString('hex')), null);
const noSuch = hexOf(calldataOf('NoSuchDeposit(uint256)', ['uint256'], [1n]));
assert.equal(errorName(noSuch), 'NoSuchDeposit', 'a revert names its error');
const dep = eventArgs('TacitBlocksV2', 'Deposited', { topics: [topic('TacitBlocksV2', 'Deposited'), hexOf(w(0).map((_, i) => (i === 31 ? 3 : 0))), hexOf(w(0).map((_, i) => (i > 11 ? 0xcd : 0)))], data: hexOf(encode(['uint256', 'uint256', 'bytes32', 'address'], [5n, 6n, hexOf(w(7)), '0x' + 'ee'.repeat(20)])) });
assert.deepEqual([dep.asset.slice(-2), dep.shares, dep.amount, dep.body, dep.refund, dep.from], ['03', 5n, 6n, hexOf(w(7)), '0x' + 'ee'.repeat(20), '0x' + 'cd'.repeat(20)]);
// bytes[] round trips, as land's proofs carry them
assert.deepEqual(decode(['bytes[]'], encode(['bytes[]'], [[b(3, 1), b(0, 0), b(40, 2)]]))[0].map(hexOf), [hexOf(b(3, 1)), '0x', hexOf(b(40, 2))]);

// ──────────────────── a landed block, from what the contract received ────────────────────

// public values whose words 4 to 8, 15 and 16 commit these lists, as the block program's do
function committed(state, root, l) {
  const pv = b(32 * 18, 9);
  pv.set(w(state), 32);
  pv.set(w(root), 96);
  const leaves = bytesOf(l.leaves), memos = bytesOf(l.memos), n = leaves.length / 32, items = new Uint8Array(64 * n);
  for (let i = 0; i < n; i++) { items.set(leaves.subarray(32 * i, 32 * i + 32), 64 * i); items.set(memoHash(memos.subarray(1152 * i, 1152 * (i + 1))), 64 * i + 32); }
  const put = (i, h) => pv.set(bytesOf(h), 32 * i);
  put(4, listHash(1, n, items));
  put(5, listHash(2, l.nullifiers.length, concatBytes(new Uint8Array(0), ...l.nullifiers.map(bytesOf))));
  put(6, listHash(3, l.anchors.length, concatBytes(new Uint8Array(0), ...l.anchors.map(bytesOf))));
  put(7, listHash(4, bytesOf(l.deposits).length / 128, bytesOf(l.deposits)));
  put(8, listHash(5, bytesOf(l.exits).length / 96, bytesOf(l.exits)));
  put(15, listHash(6, bytesOf(l.migrations).length / 52, bytesOf(l.migrations)));
  put(16, listHash(7, bytesOf(l.migrationTotals).length / 96, bytesOf(l.migrationTotals)));
  return pv;
}
const lists = { leaves: concatBytes(w(1), w(2)), memos: concatBytes(b(1152, 3), b(1152, 4)), nullifiers: [hexOf(w(5))], anchors: [hexOf(w(6))], deposits: b(128, 7), exits: b(96, 8), refunds: ['0x' + 'cd'.repeat(20)], migrations: concatBytes(b(52, 0xa), b(52, 0xb)), migrationTotals: b(96, 0xc) };
const pv = committed(0xaa, 0xbb, lists);
const expect = { state: hexOf(w(0xaa)), noteRoot: hexOf(w(0xbb)) };
const real = landCalldata(pv, ['0x', b(260, 1)], lists);
assert.ok(listsMatch(pv, lists), 'the lists the words commit');
for (const [k, v] of [['leaves', concatBytes(w(1), w(9))], ['memos', concatBytes(b(1152, 3), b(1152, 0))], ['nullifiers', [hexOf(w(6))]], ['anchors', []], ['deposits', b(128, 1)], ['exits', b(0, 0)], ['migrations', b(52, 0xa)], ['migrationTotals', b(0, 0)]]) {
  assert.ok(!listsMatch(pv, { ...lists, [k]: v }), `other ${k} are not the committed ones`);
}
const call = decodeLand(real, expect);
assert.equal(hexOf(call.publicValues), hexOf(pv));
assert.deepEqual([hexOf(call.lists.migrations), hexOf(call.lists.migrationTotals)], [hexOf(lists.migrations), hexOf(lists.migrationTotals)], 'the moves read back from the calldata');
assert.deepEqual(call.proofs.map(hexOf), ['0x', hexOf(b(260, 1))]);
assert.equal(hexOf(decodeLand(real, { ...expect, words: hexOf(sha256(pv)) }).publicValues), hexOf(pv), 'public values that hash to the event\'s words');
assert.equal(decodeLand(real, { ...expect, words: hexOf(sha256(b(480, 1))) }), null, 'not the words the contract landed');
assert.equal(decodeLand(real, { ...expect, noteRoot: hexOf(w(0xee)) }), null, 'not the Landed event\'s note root');
assert.equal(decodeLand(real, { ...expect, state: hexOf(w(0xee)) }), null, 'not its state');
const zeroed = landCalldata(pv, ['0x', '0x'], { ...lists, memos: b(2304, 0) });
assert.equal(decodeLand(zeroed, expect), null, 'memos other than the committed ones');
assert.equal(decodeLand(landCalldata(b(32 * 19, 1), ['0x'], lists)), null, 'nor nineteen words');
assert.deepEqual(call.lists.refunds, ['0x' + 'cd'.repeat(20)], 'the refund address named for each deposit');
assert.equal(decodeLand(landCalldata(pv, ['0x', '0x'], { ...lists, refunds: [] })), null, 'a refund address for every deposit, as `land` asks');
// another contract's calldata is never read as a land call, whatever it carries
const BLK = '0x' + '42'.repeat(20), RELAY = '0x' + '11'.repeat(20), OTHER = '0x' + '33'.repeat(20);
const wrapped = calldataOf('relay(address,bytes,bytes)', ['address', 'bytes', 'bytes'], [BLK, zeroed, real]);
assert.equal(decodeLand(wrapped), null, 'a relay\'s calldata is not a land call');
const frame = (type, to, input, more = {}) => ({ type, to, input: hexOf(input), ...more });
const trace = frame('CALL', RELAY, wrapped, { calls: [
  frame('CALL', BLK, zeroed, { error: 'execution reverted' }),
  frame('DELEGATECALL', BLK, zeroed),
  frame('STATICCALL', BLK, zeroed),
  frame('CALL', OTHER, wrapped, { error: 'execution reverted', calls: [frame('CALL', BLK, zeroed)] }),
  frame('CALL', BLK.toUpperCase().replace('0X', '0x'), real),
] });
assert.deepEqual(landInputFromTrace(trace, BLK), [hexOf(real)], 'only the call the contract received and that took effect');
let traced = 0;
const traceOf = async () => { traced++; return trace; };
const got = await readLand({ to: RELAY, input: hexOf(wrapped) }, expect, { blocks: BLK, traceOf });
assert.equal(hexOf(got.lists.memos), hexOf(lists.memos), 'landed through a relay: the lists the contract received, not the decoy beside them');
assert.equal(traced, 1);
assert.equal(hexOf((await readLand({ to: BLK, input: hexOf(real) }, expect, { blocks: BLK, traceOf })).publicValues), hexOf(pv), 'sent straight to the contract');
assert.equal(traced, 1, 'which needs no trace');
assert.equal(await readLand({ to: BLK, input: hexOf(zeroed) }, expect, { blocks: BLK, traceOf }), null, 'a direct call that does not fit is none (the leader stops there)');
await assert.rejects(readLand({ to: RELAY, input: hexOf(real) }, expect, { blocks: BLK, traceOf: async () => frame('CALL', RELAY, wrapped) }), /trace does not show/, 'a trace without the call: asked again, never read from the calldata');
await assert.rejects(readLand({ to: RELAY, input: hexOf(real) }, expect, { blocks: BLK, traceOf: async () => { throw new Error('no tracing here'); } }), /no tracing here/);
// trace_transaction's flat list, for an endpoint without debug_traceTransaction: the same frames by their trace addresses, failed ones kept failed
// (with the frames under them), so the same call is read
const flat = (type, callType, to, input, traceAddress, error) => ({ type, action: { callType, from: RELAY, to, input: hexOf(input) }, traceAddress, ...(error ? { error } : {}) });
const parity = [
  flat('call', 'call', RELAY, wrapped, []),
  flat('call', 'call', BLK, zeroed, [0], 'Reverted'),
  flat('call', 'delegatecall', BLK, zeroed, [1]),
  flat('call', 'staticcall', BLK, zeroed, [2]),
  flat('call', 'call', OTHER, wrapped, [3], 'Reverted'),
  flat('call', 'call', BLK, zeroed, [3, 0]),
  flat('call', 'call', BLK, real, [4]),
];
assert.deepEqual(landInputFromTrace(callTraceFromParity(parity), BLK), [hexOf(real)], 'trace_transaction\'s frames read as callTracer\'s');
assert.equal(hexOf((await readLand({ to: RELAY, input: hexOf(wrapped) }, expect, { blocks: BLK, traceOf: async () => callTraceFromParity(parity) })).lists.memos), hexOf(lists.memos));
assert.deepEqual(landInputFromTrace(callTraceFromParity([...parity.slice(0, 5), parity[5]]), BLK), [], 'a call under a failed frame did not take effect');
assert.equal(callTraceFromParity([flat('call', 'call', BLK, real, [0])]), null, 'no top frame');
assert.equal(callTraceFromParity(null), null);

// ──────────────────── what `land` refuses for whose turn it is, a block's time and the queue it reaches ────────────────────

const ME = '0x' + 'aa'.repeat(20), LEAD = '0x' + 'bb'.repeat(20), NONE = '0x' + '00'.repeat(20), T = 1_000_000;
// public values naming time t (word 12, after whom its tips go to) and leaving the queue at `done` (word 10)
const timed = (t, done) => { const x = b(32 * 18, 0); x.set(encode(['uint256'], [BigInt(done)]), 320); x.set(encode(['uint256'], [(BigInt(ME) << 64n) | BigInt(t)]), 384); return x; };
const onChain = { lastLanded: T - 2000, lastTime: T - 30, queueDone: 0, queued: 0, queuedAt: () => T - 100, lead: NONE, window: 600, forceDelay: 600, maxForced: 4, overdueSlack: 600, timeWindow: 3600, caps: '0x' + '00'.repeat(32) };
const refusal = (t, done, at, more = {}) => landRefusal(timed(t, done), { ...onChain, ...more }, at, ME);
assert.equal(refusal(T, 0, T + 30), null, 'out of the leader\'s window with nothing queued, only the time counts');
assert.equal(refusal(T, 0, T + 3600), null);
assert.match(refusal(T, 0, T + 3601), /its time/, 'a time more than TIME_WINDOW before the landing');
assert.match(refusal(T, 0, T - 1), /its time/, 'a time after the landing');
// word 17: the caps the block took deposits in under, which must be those the contract holds in force at its time
assert.match(refusal(T, 0, T + 30, { caps: '0x' + 'ff'.repeat(32) }), /the caps it names/, 'caps other than those in force');
assert.equal(refusal(T, 0, T + 30, { caps: '0x' + '00'.repeat(32) }), null);
const packed = '0x' + 'ffffffffffffffff' + (10n ** 13n).toString(16).padStart(16, '0') + (25n * 10n ** 11n).toString(16).padStart(16, '0') + '000000003b9aca00';
assert.deepEqual(capsOf(packed), ['18446744073709551615', '10000000000000', '2500000000000', '1000000000'], 'four caps, ETH\'s in the top bits');
assert.match(refusal(T - 31, 0, T), /its time/, 'a time before the last block\'s');
// one entry, posted at T - 100: overdue once FORCE_DELAY old by the block's time, or by the clock less OVERDUE_SLACK
const q1 = { queued: 1 };
assert.equal(refusal(T, 0, T + 1099, q1), null, 'not yet overdue by the clock less OVERDUE_SLACK');
assert.match(refusal(T, 0, T + 1100, q1), /overdue/, 'overdue by the clock less OVERDUE_SLACK, however early the block\'s time');
assert.equal(refusal(T, 1, T + 1100, q1), null, 'a block that reaches it');
assert.match(refusal(T + 500, 0, T + 510, q1), /overdue/, 'overdue by the block\'s own time');
assert.equal(refusal(T, 4, T + 1100, { queued: 20, queuedAt: () => T - 5000 }), null, 'a block that takes MAX_FORCED entries');
assert.match(refusal(T, 3, T + 1100, { queued: 20, queuedAt: () => T - 5000 }), /overdue/);
assert.match(refusal(T, 2, T, q1), /leaves the queue/, 'past the end of the queue');
// in the leader's window, its turn only, unless an entry has waited FORCE_DELAY + WINDOW: then anyone's, and only a block that reaches past it
const inWindow = { lastLanded: T - 10 };
assert.match(refusal(T, 0, T + 30, { ...inWindow, lead: LEAD }), /another leader's turn/);
assert.equal(refusal(T, 0, T + 30, { ...inWindow, lead: ME.toUpperCase().replace('0X', '0x') }), null, 'its own turn');
assert.equal(refusal(T, 0, T + 30, { ...inWindow, lead: NONE }), null, 'no one\'s, so anyone\'s');
const backlog = { lastLanded: T - 100, lastTime: T - 3000, window: 300, queued: 1, queuedAt: () => T - 900, lead: LEAD };
assert.match(refusal(T - 3000, 0, T, backlog), /overdue/, 'backlogged in the window, a block that does not reach the entry');
assert.equal(refusal(T - 3000, 1, T, backlog), null, 'and anyone\'s block that does');
assert.match(refusal(T - 3000, 1, T - 1, backlog), /another leader's turn/, 'a second before, the turn is the leader\'s');
assert.match(refusal(T, 0, T + 30, { frozen: true }), /frozen/, 'a frozen chain lands nothing');
assert.match(refusal(T - 3000, 1, T, { ...backlog, frozen: true }), /frozen/, 'not even a block that reaches every entry');

// a block that passes over the queue's first entries unread (word 12's first four bytes): only once the chain is stuck by the block's time
const DAY = 86_400;
const skipping = (t, done, skip) => { const x = timed(t, done); x.set(encode(['uint256'], [(BigInt(skip) << 224n) | (BigInt(ME) << 64n) | BigInt(t)]), 384); return x; };
const posts = [T - 9 * DAY, T - 9 * DAY, T - 100];
const stuck = { lastLanded: T - 8 * DAY, lastTime: T - 8 * DAY, queueDone: 0, queued: 3, queuedAt: (i) => posts[i], skipAfter: 7 * DAY };
const skipRefusal = (done, skip, more = {}, t = T) => landRefusal(skipping(t, done, skip), { ...onChain, ...stuck, ...more }, t + 30, ME);
assert.equal(skipRefusal(2, 2), null, 'stuck: both overdue entries passed over');
assert.equal(skipRefusal(2, 1), null, 'or the first passed over and the second read');
assert.match(skipRefusal(1, 1), /overdue/, 'an overdue entry after those passed over must still be reached');
assert.match(skipRefusal(3, 3), /passes over/, 'the last one passed over must be overdue by the block\'s time');
assert.match(skipRefusal(2, 3), /passes over/, 'no more passed over than reached');
assert.match(skipRefusal(2, 2, { lastLanded: T - 7 * DAY + 1 }), /passes over/, 'a block landed less than SKIP_AFTER before the block\'s time');
assert.equal(skipRefusal(2, 2, { lastLanded: T - 7 * DAY }), null, 'exactly SKIP_AFTER');
assert.match(skipRefusal(2, 2, { queuedAt: (i) => [T - 7 * DAY - 599, T - 9 * DAY, T - 100][i] }), /passes over/, 'the first entry overdue for less than SKIP_AFTER');
assert.equal(skipRefusal(2, 2, { queuedAt: (i) => [T - 7 * DAY - 600, T - 9 * DAY, T - 100][i] }), null, 'overdue for exactly SKIP_AFTER');
assert.match(skipRefusal(2, 2, { queueDone: 0, queued: 0 }), /leaves the queue/, 'nothing queued');
const flood = { queued: 20, queuedAt: () => T - 9 * DAY };
assert.equal(skipRefusal(6, 2, flood), null, 'MAX_FORCED counts the entries read, those passed over aside');
assert.match(skipRefusal(5, 2, flood), /overdue/);
// the leader's `late` is the contract's `backlogged()`: false to the last second of the day after a pass-over, its LAND_MARGIN included
{
  const late = (now, openUntil) => backlogged({ done: 0, queued: 1, queuedAt: () => T - 9 * DAY, now, forceDelay: 600, window: 600, openUntil });
  assert.equal(late(T, T + 3600), false, 'an old head, an hour before the day ends');
  assert.equal(late(T, T + 1), false, 'the day\'s last second');
  assert.equal(late(T, T), true, 'the day is over at its second');
  assert.equal(late(T), true, 'no day given');
  const src = readFileSync(fileURLToPath(new URL('../starfish-leader/leader.mjs', import.meta.url)), 'utf8');
  assert.match(src, /late = backlogged\(\{[^}]*openUntil: openAt \}\);/, 'the leader judges `late` by openUntil itself, not by its margin');
}
// stuckAt: the leader's reading of the same rule
// for a day after a pass-over (`openUntil`) no entry is owed and nothing is backlogged; from that second, both as before
assert.equal(refusal(T, 0, T + 1100, { ...q1, openUntil: T + 1101 }), null, 'overdue, inside the day after a pass-over');
assert.match(refusal(T, 0, T + 1100, { ...q1, openUntil: T + 1100 }), /overdue/, 'the day is over at its second');
assert.equal(skipRefusal(1, 1, { openUntil: T + 10 * DAY }), null, 'inside the day, an overdue entry after those passed over need not be reached');
assert.match(skipRefusal(3, 3, { openUntil: T + 10 * DAY }), /passes over/, 'the day lets no entry be passed over that could not be');
const at = (now, more = {}) => stuckAt({ done: 0, queued: 3, queuedAt: (i) => posts[i], lastLanded: T - 8 * DAY, forceDelay: 600, skipAfter: 7 * DAY, now, ...more });
assert.equal(at(T), true);
assert.equal(at(T - DAY), true, 'exactly SKIP_AFTER after the last landing');
assert.equal(at(T - DAY - 1), false, 'a second before');
assert.equal(at(T, { lastLanded: T - 6 * DAY }), false, 'a landing within SKIP_AFTER');
assert.equal(at(T, { queued: 0 }), false, 'an empty queue');
assert.equal(at(T, { queuedAt: () => T - 6 * DAY }), false, 'an entry overdue for less than SKIP_AFTER');

// ──────────────────── the archive and the exits ────────────────────

const pvOf = (from, to) => { const x = b(32 * 18, 0); x.set(w(from), 0); x.set(w(to), 32); return x; };
const arch = new Map([1, 2, 3].map((h) => [h, JSON.stringify(archiveEntry(pvOf(h, h + 1), lists, { ethBlock: 100 + h }))]));
const read = (h) => arch.get(h) ?? null;
const seq = loadArchive(3, read);
assert.ok(seq.ok && seq.blocks.length === 3 && seq.first === hexOf(w(1)) && seq.last === hexOf(w(4)), JSON.stringify(seq.why));
assert.ok(listsMatch(committed(0xaa, 0xbb, seq.blocks[0].lists), seq.blocks[0].lists), 'a block\'s lists read back as they were kept');
assert.match(loadArchive(4, read).why, /no file for block 4/);
const forked = new Map(arch); forked.set(2, JSON.stringify(archiveEntry(pvOf(9, 3), lists)));
assert.match(loadArchive(3, (h) => forked.get(h) ?? null).why, /block 2 does not start where block 1 ended/);
const old = new Map(arch); old.set(3, JSON.stringify({ publicValues: hexOf(b(32 * 19, 0)), lists: JSON.parse(arch.get(3)).lists }));
assert.match(loadArchive(3, (h) => old.get(h) ?? null).why, /block 3's file does not read/);
const exits = concatBytes(w(1), w(0), b(12, 0), b(20, 0xa1), w(4), w(0), b(12, 0), b(20, 0xa1), w(1), w(0), b(12, 0), b(20, 0xa1), w(1), w(0), b(12, 0), b(20, 0xb2));
const keys = exitsIn(exits);
assert.deepEqual(keys, [`${hexOf(w(1))}:0x${'a1'.repeat(20)}`, `${hexOf(w(4))}:0x${'a1'.repeat(20)}`, `${hexOf(w(1))}:0x${'b2'.repeat(20)}`], 'each asset and address once');
assert.deepEqual(splitKey(keys[1]), { asset: hexOf(w(4)), to: '0x' + 'a1'.repeat(20) });
// a successor's totals are credited as exits are: each (asset, successor) once, read from successor (left-padded) ‖ asset ‖ amount
const totals = concatBytes(b(12, 0), b(20, 0xc3), w(2), w(7), b(12, 0), b(20, 0xc3), w(1), w(7), b(12, 0), b(20, 0xc3), w(2), w(9));
assert.deepEqual(movesIn(totals), [`${hexOf(w(2))}:0x${'c3'.repeat(20)}`, `${hexOf(w(1))}:0x${'c3'.repeat(20)}`]);
assert.deepEqual(movesIn('0x'), []);

// ──────────────────── the tips it quotes ────────────────────

const t = feeTerms({ PRICE_DAI: '3000', PRICE_WSTETH: '0.83', MIN_TIP_ETH: '500' });
const q = quote(t, { baseFee: 1_000_000_000n, tipWei: 100_000_000n, feeTo: '0x' + 'fe'.repeat(20) });
// (60,000 + 14,500,000 / 16 gas) × 1.1 gwei = 1.062875e15 wei = 106,288 units (rounded up), with 20% more: 127,546
assert.deepEqual(q.tips, ['127546', null, '382638000', '105864']);
assert.deepEqual(q.floors, ['500', '0', '0', '0']);
assert.deepEqual(q.weights, ['10000000000', '0', '3333333', '12048192771']);
// a TAC discount is quoted, never counted: a block is judged on what its tips are worth at the market price, and the least tip follows the gas
{
  const feeTo = '0x' + 'fe'.repeat(20);
  const plain = feeTerms({ PRICE_TAC: '1350', PRICE_DAI: '1475' });
  assert.equal(plain.tacDiscountBps, 0n); assert.equal(plain.floorBps, 0n);
  const base = quote(plain, { baseFee: 1_000_000_000n, tipWei: 100_000_000n, feeTo });
  const d = feeTerms({ PRICE_TAC: '1350', PRICE_DAI: '1475', TAC_TIP_DISCOUNT_BPS: '5000' });
  const qd = quote(d, { baseFee: 1_000_000_000n, tipWei: 100_000_000n, feeTo });
  assert.equal(qd.tips[0], base.tips[0], 'ETH is not discounted');
  assert.equal(qd.tips[1], String((BigInt(base.tips[1]) + 1n) / 2n), 'a TAC tip is asked at half');
  assert.equal(qd.tips[2], base.tips[2], 'DAI is not discounted');
  assert.deepEqual(qd.weights, base.weights, 'the weights stay the market price: the discount is not counted as value');
  // a TAC tip at the discount is worth half the ETH tip to the block, not all of it
  const tacTip = BigInt(qd.tips[1]);
  const worth = worthWei(d, 2, tacTip), ethWorth = worthWei(d, 1, BigInt(qd.tips[0]));
  assert.ok(worth * 2n <= ethWorth + 2n * 7407407n && worth * 2n + 2n * 7407407n >= ethWorth, `half of it: ${worth} vs ${ethWorth}`);
  // the least tip follows the gas: half the suggested tip in every asset, MIN_TIP_<ASSET> a lower bound
  const f = feeTerms({ PRICE_TAC: '1350', PRICE_DAI: '1475', TAC_TIP_DISCOUNT_BPS: '5000', MIN_TIP_BPS: '5000', MIN_TIP_DAI: '1' });
  const lo = quote(f, { baseFee: 95_000_000n, tipWei: 10_000_000n, feeTo }), hi = quote(f, { baseFee: 1_100_000_000n, tipWei: 10_000_000n, feeTo });
  assert.equal(BigInt(lo.floors[0]), (BigInt(lo.tips[0]) + 1n) / 2n);
  assert.equal(BigInt(hi.floors[0]), (BigInt(hi.tips[0]) + 1n) / 2n);
  assert.ok(BigInt(hi.floors[0]) > 10n * BigInt(lo.floors[0]), 'the floor rises with the base fee');
  assert.equal(BigInt(lo.floors[1]), (BigInt(lo.tips[1]) + 1n) / 2n, 'TAC floor is half of its discounted tip');
  assert.equal(lo.floors[3], '0', 'a token with no price has no floor from the gas');
  assert.equal(quote(feeTerms({ MIN_TIP_ETH: '500', MIN_TIP_BPS: '1' }), { baseFee: 1n, tipWei: 0n, feeTo }).floors[0], '500', 'the static floor is the lower bound');
  assert.throws(() => feeTerms({ TAC_TIP_DISCOUNT_BPS: '10001' }), /basis points/);
  assert.throws(() => feeTerms({ MIN_TIP_BPS: '-1' }), /basis points/);
}
assert.ok(blockReady({ waiting: 0, forced: 1 }) && !blockReady({ waiting: 0 }));
assert.ok(!blockReady({ waiting: 1, firstSeen: 0, now: 1000, minSpends: 2, maxWaitMs: 5000, baseFee: 0 }) && blockReady({ waiting: 1, firstSeen: 0, now: 5000, minSpends: 2, maxWaitMs: 5000, baseFee: 0 }));
assert.equal(landCover({ have: 10n, base: 1n, tip: 1n, gas: 3n }), null);
assert.equal(landCover({ have: 6n, base: 1n, tip: 1n, gas: 3n }), null, 'the margin is the landing cost itself, not twice it');
assert.deepEqual(landCover({ have: 5n, base: 1n, tip: 1n, gas: 3n }), { have: 5n, need: 6n });
// a block pays for itself, or draws on the daily subsidy, or is not built: the cheap-spend gas drain
{
  const t = feeTerms({ ZIREN_LAND: 'builtin' });
  const cost = blockCostWei(t, { baseFee: 1_000_000_000n, tipWei: 100_000_000n });
  assert.equal(cost, 20_400_000n * 1_100_000_000n, 'a block costs FEE_BLOCK_GAS at the base fee and the tip');
  assert.deepEqual(blockPays({ worth: cost, cost }), { ok: true, shortfall: 0n }, 'a block that covers its cost is built with no budget');
  assert.deepEqual(blockPays({ worth: cost * 2n, cost, budget: 0n }), { ok: true, shortfall: 0n });
  assert.equal(blockPays({ worth: 1n, cost, budget: null }).ok, true, 'no budget set: no limit (the anvil default)');
  const lone = blockPays({ worth: 1000n, cost, spent: 0n, budget: cost / 2n });
  assert.equal(lone.ok, false, 'one cheap spend whose block costs more than the budget left is not built');
  assert.equal(lone.shortfall, cost - 1000n);
    // the cost counts the gas each spend adds, and the day's spending outlives a restart
  const withSpends = blockCostWei(t, { baseFee: 1_000_000_000n, tipWei: 100_000_000n, spends: 10 });
  assert.equal(withSpends - cost, 10n * t.spendGas * 1_100_000_000n, 'ten spends add ten times the spend gas');
  { const kept = []; const store = { load: () => kept.slice(), save: (rows) => { kept.length = 0; kept.push(...rows); } };
    const a = subsidyLedger(86_400_000, store); const now = Date.now();
    a.record(now - 1000, 7n); a.record(now - 500, 5n); a.record(now, 0n);
    const b = subsidyLedger(86_400_000, store);
    assert.equal(b.spent(now), 12n, 'a ledger built on the same store has the same day');
    assert.equal(subsidyLedger(86_400_000, { load: () => [[now - 90_000_000, '9'], ['x', 'y'], [now, '3']], save() {} }).spent(now), 3n, 'rows past the window or not rows are dropped');
    assert.equal(subsidyLedger(86_400_000, { load() { throw new Error('unreadable'); }, save() {} }).spent(now), 0n, 'an unreadable store starts empty'); }
assert.equal(blockPays({ worth: 0n, cost, spent: 0n, budget: cost }).ok, true, 'a block within the budget is built');
  assert.equal(blockPays({ worth: 0n, cost, spent: 1n, budget: cost }).ok, false, 'and the next is not once the day has spent it');
  assert.equal(blockPays({ worth: 0n, cost, budget: 0n, forced: true }).ok, true, 'a due forced entry is built whatever it costs');
  assert.equal(blockPays({ worth: cost, cost, paused: true }).why, 'paused by the operator', 'the kill switch stops every build');
  assert.equal(blockPays({ worth: cost, cost, forced: true, paused: true }).ok, false);
  assert.deepEqual(blockPays({ worth: 0n, cost, spent: 1n, budget: cost, soft: true }), { ok: true, shortfall: cost, warn: 'the daily subsidy is spent' }, 'soft: an overspent budget warns and still builds');
  // a soft limit still stops a block that does not pay for itself past one hard stop (FR-6 revisited): four times the daily subsidy
  assert.equal(blockPays({ worth: 0n, cost, spent: cost * 4n, budget: cost, soft: true }).ok, false, 'soft: four times the daily subsidy spent is a hard stop');
  assert.equal(blockPays({ worth: 0n, cost, spent: cost * 3n, budget: cost, soft: true }).ok, true, 'soft: below four times the budget it still warns and builds');
  // the 3x-landing-cost reserve for a subsidized block was removed (FR-6 revisited): landing is the cheapest thing the leader does, so a near-empty
  // wallet still gets a subsidized block built; landCover, not blockPays, is what actually stops a landing it cannot pay for
  assert.equal(blockPays({ worth: 0n, cost, have: 1n, soft: true }).ok, true, 'soft: no minimum-balance reserve blocks a subsidized block anymore');
  assert.equal(blockPays({ worth: 0n, cost, have: 0n, soft: true }).ok, true, 'even an empty wallet is not stopped here');
  assert.equal(blockPays({ worth: cost, cost, have: 1n, soft: true }).ok, true, 'soft: a block that pays for itself is built whatever the wallet holds');
  assert.equal(blockPays({ worth: 0n, cost, have: 1n, spent: cost * 9n, budget: cost, forced: true, soft: true }).ok, true, 'soft: a due forced entry is always served');
  assert.equal(blockPays({ worth: cost, cost, have: 1n, minBalance: 2n, soft: true }).warn, 'the leader wallet is below its minimum balance', 'soft: a low balance warns');
  assert.equal(blockPays({ worth: cost, cost, have: 1n, minBalance: 2n, soft: true }).ok, true);
  assert.equal(blockPays({ worth: cost, cost, paused: true, soft: true }).ok, false, 'soft never overrides the operator pause');
  // minBalance never hard-stops a build anymore, in or out of soft mode: it only warns, whether or not the block pays for itself
  assert.deepEqual(blockPays({ worth: cost, cost, have: 9n, minBalance: 10n }), { ok: true, shortfall: 0n, warn: 'the leader wallet is below its minimum balance' }, 'below the minimum balance a self-paying block still builds, just warns');
  assert.equal(blockPays({ worth: cost, cost, have: 10n, minBalance: 10n }).ok, true);
  assert.deepEqual(blockPays({ worth: 0n, cost, have: 1n, minBalance: 10n, budget: cost }), { ok: true, shortfall: cost, warn: 'the leader wallet is below its minimum balance' }, 'a low balance only warns even when the block does not pay for itself and soft is not set');
  // an attacker's one cheap spend every 90 seconds: the day's subsidy runs out after budget / cost blocks, not 960
  const day = 86_400_000, led = subsidyLedger(day), budget = cost * 10n;
  let built = 0;
  for (let at = 0; at < day; at += 90_000) {
    const v = blockPays({ worth: 1000n, cost, spent: led.spent(at), budget });
    if (v.ok) { built++; led.record(at, v.shortfall); }
  }
  assert.ok(built <= 10, `the drain stopped at the budget: ${built} blocks of 960 attempts`);
  assert.equal(led.spent(day - 1) > 0n, true);
  assert.equal(led.spent(day * 3), 0n, 'the window slides: a day later the budget is whole again');
}
// with a landing step a block costs the streaming settlement and `land` (20.4M gas), else `land` alone
assert.equal(feeTerms({ ZIREN_LAND: 'builtin' }).blockGas, 20_400_000n);
assert.equal(feeTerms({}).blockGas, 14_500_000n);
assert.equal(feeTerms({ ZIREN_LAND: 'builtin', FEE_BLOCK_GAS: '1000' }).blockGas, 1000n);
// what an amount owed is worth in wei at the leader's prices: ETH as it is, a token at how many of it one ETH buys, none for a token with no price
assert.equal(worthWei(t, 1, 5n * 10n ** 15n), 5n * 10n ** 15n);
assert.equal(worthWei(t, 3, 3000n * 10n ** 18n), 10n ** 18n, '3,000 DAI is one ETH at 3000');
assert.equal(worthWei(t, 2, 10n ** 18n), null, 'TAC has no price here');

// ──────────────────── gas limits within the per-transaction cap (EIP-7825) ────────────────────

assert.equal(TX_GAS_CAP, 16_777_216);
assert.equal(paddedGas('0x6af9'), BigInt(Math.ceil(27385 * 1.25)), 'a small call: the estimate padded, as before');
assert.equal(paddedGas(10_883_102), 13_603_878n, 'the streaming begin: padded, under the cap');
assert.equal(paddedGas(15_529_649), 16_777_216n, 'the two-step begin: padded to the cap, not past it');
assert.equal(paddedGas(14_334_295), 16_777_216n, 'a single-transaction land');
assert.equal(paddedGas(17_000_000), 17_000_000n, 'an estimate over the cap is left as it is (no lower limit carries it)');

// ──────────────────── the provers and the hash leg's landing step ────────────────────

const dir = mkdtempSync(join(tmpdir(), 'starfish-leader-units-'));
const PV = hexOf(pv);
assert.equal(fill('a {input} {out} {input}', { input: 'x', out: 'y' }), 'a x y x');
assert.deepEqual(await proveBoth({ ziren: 'stub', sp1: 'stub', input: b(10, 1), publicValues: PV, dir, height: 1 }), ['0x', '0x']);
const echo = (proof, pvOut) => `printf '%s\\n%s\\n' ${proof} ${pvOut} > {out}`;
assert.deepEqual(await proveBoth({ ziren: echo('0xabcd', '{publicValues}'), sp1: 'stub', input: b(10, 1), publicValues: PV, dir, height: 2 }), ['0xabcd', '0x']);
assert.equal(readFileSync(join(dir, '2.in')).length, 10, 'both legs prove the same input file');
await assert.rejects(proveBoth({ ziren: 'stub', sp1: echo('0x01', '0x' + '00'.repeat(480)), input: b(1, 1), publicValues: PV, dir, height: 3 }), /other public values/);
// a dropped verifier's service may be offline: its prover is never started, the healthy leg proves, in each single-leg configuration
assert.deepEqual(await proveBoth({ ziren: 'exit 9', sp1: echo('0xbeef', '{publicValues}'), input: b(1, 1), publicValues: PV, dir, height: 20, active: [false, true] }), ['0x', '0xbeef'], 'the hash leg dropped, its service offline');
assert.deepEqual(await proveBoth({ ziren: echo('0xabcd', '{publicValues}'), sp1: 'exit 9', input: b(1, 1), publicValues: PV, dir, height: 21, active: [true, false] }), ['0xabcd', '0x'], 'the SP1 leg dropped, its service offline');
await assert.rejects(proveBoth({ ziren: 'stub', sp1: 'stub', input: b(1, 1), publicValues: PV, dir, height: 22, active: [false, false] }), /no verifier is left/);
await assert.rejects(proveBoth({ ziren: 'exit 9', sp1: echo('0xbeef', '{publicValues}'), input: b(1, 1), publicValues: PV, dir, height: 23 }), /exited 9/, 'a leg still in the set that fails is still an error');
await assert.rejects(proveBoth({ ziren: 'exit 3', sp1: 'stub', input: b(1, 1), publicValues: PV, dir, height: 4 }), /exited 3/);
await assert.rejects(proveBoth({ ziren: 'sleep 5', sp1: 'stub', input: b(1, 1), publicValues: PV, dir, height: 5, timeoutMs: 300 }), /took over/);
await assert.rejects(proveBoth({ ziren: `echo nothing > {out}`, sp1: 'stub', input: b(1, 1), publicValues: PV, dir, height: 6 }), /wrote no proof/);
assert.equal(zirenDigest(PV), hexOf(sha256(pv)));
// a command step is handed the proof, the digest and the verifier, and the landing waits for `verify`
let held = false;
await zirenLand({ command: `cp {proof} ${join(dir, 'step')}; echo {digest} {verifier} >> ${join(dir, 'step')}`, proof: '0xbeef', publicValues: PV, verifier: '0xv', dir, height: 7, verified: async () => (held = true) });
assert.ok(held);
assert.equal(readFileSync(join(dir, 'step'), 'utf8'), `0xbeef\n${zirenDigest(PV)} 0xv\n`);
await assert.rejects(zirenLand({ command: 'true', proof: '0x', publicValues: PV, dir, height: 8, verified: async () => false }), /does not hold the proof/);
let ran = 0;
await zirenLand({ command: 'builtin', builtin: async () => { ran++; }, proof: '0x', publicValues: PV, dir, height: 9, verified: async () => true });
assert.equal(ran, 1);
// the built-in settlement: each call run for what it returns, then sent and mined in order; a context call is given what the one before returned
const VER = '0x' + '5e'.repeat(20), context = b(70, 0x5c), sent = [];
const BEGIN = hexOf(calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], ['0x', hexOf(w(0))]).subarray(0, 4));
const fakeRpc = { call: async (m, p) => {
  if (m !== 'eth_call') throw new Error(m);
  if (p[0].data.startsWith('0x' + 'aa'.repeat(4))) return '0x';
  if (p[0].data.startsWith(BEGIN)) { assert.equal(p[0].gas, '0x1000000', 'run at the per-transaction gas cap'); return hexOf(encode(['bytes'], [context])); }
  return hexOf(w(0).map((_, i) => (i === 31 ? 1 : 0)));
} };
const sendFake = async (to, data, o) => { sent.push({ to, data: hexOf(data), gas: o.gas }); return { transactionHash: '0x01', gasUsed: '0x10' }; };
await settle({ rpc: fakeRpc, send: sendFake, from: '0xme', verifier: VER, calls: twoStep(b(300, 9), zirenDigest(PV)) });
assert.deepEqual(sent.map((x) => x.data), [hexOf(calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], [b(300, 9), zirenDigest(PV)])), hexOf(calldataOf('finish(bytes)', ['bytes'], [context]))], 'begin, then finish with its context');
assert.ok(await zirenVerified(fakeRpc, VER, zirenDigest(PV)));
// a prover's own sequence: fixed calls and a context call, with the gas each names
sent.length = 0;
const calls = readCalls(`{"data":"0xaaaaaaaa01","gas":12000000}\n{"selector":"0xbbbbbbbb","context":true}\n`);
await settle({ rpc: fakeRpc, send: sendFake, from: '0xme', verifier: VER, calls });
assert.deepEqual(sent.map((x) => [x.data, x.gas]), [['0xaaaaaaaa01', 12000000], ['0xbbbbbbbb' + hexOf(encode(['bytes'], ['0x'])).slice(2), null]]);
assert.throws(() => readCalls('{"selector":"0x01"}'), /\{ data \}, \{ selector, context: true \} or \{ step, chunk \}/);
// nothing is sent when any call would not fit one transaction of the public mempool
sent.length = 0;
assert.ok(fitsMempool(MEMPOOL_TX_BYTES - TX_ENVELOPE_BYTES) && !fitsMempool(MEMPOOL_TX_BYTES - TX_ENVELOPE_BYTES + 1));
await assert.rejects(settle({ rpc: fakeRpc, send: sendFake, from: '0xme', verifier: VER, calls: twoStep(b(221_000, 9), zirenDigest(PV)) }), /more than one transaction of the public mempool holds/);
await assert.rejects(settle({ rpc: fakeRpc, send: sendFake, from: '0xme', verifier: VER, calls: [{ data: '0xaaaaaaaa' }, { data: hexOf(b(131_000, 1)) }] }), /public mempool/);
// the streaming build's sequence: begin, then step(k, state, chunk), each step given the state the call before it returned
sent.length = 0;
const STEP = hexOf(calldataOf('step(uint256,bytes,bytes)', ['uint256', 'bytes', 'bytes'], [0n, '0x', '0x']).subarray(0, 4));
const s0 = b(1208, 0x51), s1 = b(6112, 0x52), chunk0 = b(75_000, 7), chunk1 = b(90_000, 8);
const streamRpc = { call: async (m, p) => {
  if (p[0].data.startsWith(BEGIN)) return hexOf(encode(['bytes'], [s0]));
  if (p[0].data.startsWith(STEP)) return hexOf(encode(['bytes'], [bytesOf(p[0].data)[35] === 0 ? s1 : new Uint8Array(0)]));
  return hexOf(w(0).map((_, i) => (i === 31 ? 1 : 0)));
} };
const stepCall = (k, state, chunk) => hexOf(calldataOf('step(uint256,bytes,bytes)', ['uint256', 'bytes', 'bytes'], [BigInt(k), state, chunk]));
const beginCall = hexOf(calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], [b(61_000, 9), zirenDigest(PV)]));
await settle({ rpc: streamRpc, send: sendFake, from: '0xme', verifier: VER, calls: readCalls(`{"data":"${beginCall}"}\n{"step":0,"chunk":"${hexOf(chunk0)}"}\n{"step":1,"chunk":"${hexOf(chunk1)}"}\n`) });
assert.deepEqual(sent.map((x) => x.data), [beginCall, stepCall(0, s0, chunk0), stepCall(1, s1, chunk1)], 'each step is given the state the call before it returned');
// a step whose chunk and the state it may carry could not fit one transaction is refused before anything is sent
sent.length = 0;
await assert.rejects(settle({ rpc: streamRpc, send: sendFake, from: '0xme', verifier: VER, calls: readCalls(`{"data":"${beginCall}"}\n{"step":0,"chunk":"${hexOf(b(125_000, 7))}"}\n`) }), /public mempool/);
assert.equal(sent.length, 0);
await assert.rejects(settle({ rpc: streamRpc, send: sendFake, from: '0xme', verifier: VER, calls: [{ data: beginCall, gas: TX_GAS_CAP + 1 }] }), /more than one transaction may carry/, 'a named gas over the cap');
assert.equal(sent.length, 0);
// the zero-knowledge leg (prove-ziren-zk-leg.sh): its encoder's calls are the leader's kind, each at most one transaction, the settlement's gas
// for the wallet check is what each call names or else the cap, and its fees and wallet defaults are the zk settlement's
{
  const zkCalls = (packet, digest) => {
    const d = join(mkdtempSync(join(tmpdir(), 'zk-calls-')), 'x');
    writeFileSync(d + '.shrink', packet); writeFileSync(d + '.pv', pv);
    execFileSync('python3', ['-I', fileURLToPath(new URL('../contracts/starfish/e2e/ziren-zk-calls.py', import.meta.url)), '--shrink', d + '.shrink', '--public-values', d + '.pv', '--expect', PV, '--out', d + '.out'], { stdio: ['ignore', 'ignore', 'pipe'] });
    return { calls: readCalls(readFileSync(d + '.out/calls', 'utf8')), packet: readFileSync(d + '.out/packet.bin'), encoding: readFileSync(d + '.out/encoding', 'utf8').trim() };
  };
  const FIX = fileURLToPath(new URL('../contracts/starfish/test/fixtures/ziren-zk/zk_shrink.bin', import.meta.url));
  if (existsSync(FIX)) {
    // (the fixture's committed values are another block's: the encoder is run on the fixture's proof with this test's values, which only the
    // native verifier, not the encoder, ties to the proof)
    const { calls: zc, encoding } = zkCalls(readFileSync(FIX));
    assert.equal(encoding, 'zk-packet-encoder', 'the generator\'s encoder is the default');
    // (the same packet as the generator's own calls for the fixture: only begin's digest differs, this test's values being another block's)
    const own = readCalls(readFileSync(FIX.replace('zk_shrink.bin', 'zk-calls.jsonl'), 'utf8'));
    assert.deepEqual(zc.slice(1), own.slice(1));
    assert.equal(zc[0].data.length, own[0].data.length);
  } else console.log('the zk fixture proof is not here: the zk encoder is not run on it');
  // the generator's calls for the fixture (zk-calls.jsonl): begin and two steps, each one public-mempool transaction
  const zc = readCalls(readFileSync(fileURLToPath(new URL('../contracts/starfish/test/fixtures/ziren-zk/zk-calls.jsonl', import.meta.url)), 'utf8'));
  assert.ok(zc.length === 3 && zc[0].data.startsWith(BEGIN) && zc.slice(1).every((c, k) => c.step === k));
  sent.length = 0;
  await settle({ rpc: streamRpc, send: sendFake, from: '0xme', verifier: VER, calls: zc });
  assert.equal(sent.length, 3, 'the zk settlement is sent whole');
  // a proof the reference decoder refuses is never encoded
  assert.throws(() => zkCalls(b(4000, 1)), /Command failed/);
  assert.equal(settlementGas([{ data: '0x' }, { step: 0, chunk: '0x', gas: 9_000_000 }, { step: 1, chunk: '0x' }]), 9_000_000n + 2n * BigInt(TX_GAS_CAP));
  assert.equal(settlementGas([{ data: '0x' }, { step: 0, chunk: '0x', gas: 9_000_000 }, { step: 1, chunk: '0x' }], 2), BigInt(TX_GAS_CAP), 'only the calls not yet mined');
  assert.equal(feeTerms({ ZIREN_LAND: 'builtin', ZIREN_PROOF: 'zk' }).blockGas, 32_500_000n);
  assert.equal(feeTerms({ ZIREN_PROOF: 'zk' }).blockGas, 14_500_000n, 'without a landing step the proof kind does not matter');
  const zenv = proverEnv({ PATH: '/bin', ZK_SHRINK: '/z', ZK_PACKET_ENCODER: '/e.py', ZIREN_ZK_KEY_ID: '0xe7', ZIREN_COMPRESSED: '/c', LEADER_KEY: '0x11' });
  // the registrations' own key is no more a prover's than the landing key is, even when PROVER_ENV names it
  assert.deepEqual(Object.keys(proverEnv({ PATH: '/bin', LEADER_KEY: '0x11', REGISTRAR_KEY: '0x22', PROVER_ENV: 'REGISTRAR_KEY,LEADER_KEY' })), ['PATH'], 'a key of the leader reached the provers');
  assert.deepEqual(Object.keys(zenv).sort(), ['PATH', 'ZIREN_COMPRESSED', 'ZIREN_ZK_KEY_ID', 'ZK_PACKET_ENCODER', 'ZK_SHRINK'], 'the zk leg\'s settings reach it');
}

// ── the settlement against the streaming entry's records (begin records (0, state); step k uses up (k, state) and records (k + 1, next), the
// last one marks the digest verified), where anyone may send a copy of the leader's transaction and have it mined first ──
{
  const DIGEST = zirenDigest(PV);
  class Entry {
    pending = new Set(); verified = new Set();
    key = (k, state) => `${k}:${hexOf(state)}`;
    run(data, mutate) {
      const d = bytesOf(data), s = hexOf(d.subarray(0, 4));
      if (s === BEGIN) {
        const [, digest] = decode(['bytes', 'bytes32'], d.subarray(4));
        const state = concatBytes(bytesOf(digest), Uint8Array.of(0));
        if (mutate) this.pending.add(this.key(0, state));
        return hexOf(encode(['bytes'], [state]));
      }
      const [k, state, chunk] = decode(['uint256', 'bytes', 'bytes'], d.subarray(4));
      if (!this.pending.has(this.key(Number(k), state))) throw new Error('execution reverted: StateNotPending()');
      const last = Number(k) === 2, next = concatBytes(bytesOf(state), bytesOf(chunk).subarray(0, 1));
      if (mutate) { this.pending.delete(this.key(Number(k), state)); if (last) this.verified.add(hexOf(bytesOf(state).subarray(0, 32))); else this.pending.add(this.key(Number(k) + 1, next)); }
      return last ? '0x' : hexOf(encode(['bytes'], [next]));
    }
  }
  const streamCalls = [{ data: hexOf(calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], [b(300, 0xab), DIGEST])) }, { step: 0, chunk: hexOf(b(200, 0xc0)) }, { step: 1, chunk: hexOf(b(200, 0xc1)) }, { step: 2, chunk: hexOf(b(200, 0xc2)) }];
  const callOf = (data) => { const d = hexOf(bytesOf(data)); return d.startsWith(BEGIN) ? 'begin' : `step ${Number(decode(['uint256', 'bytes', 'bytes'], bytesOf(data).subarray(4))[0])}`; };
  // `copy`: the calls a third party copies and has mined first; `lose`: calls whose transaction fails on its own (`mined`: it was mined all the
  // same, its receipt not seen); `down`: calls the endpoint cannot run (it is down) the first time they are run
  const harness = (entry, { copy = [], lose = [], down = [] } = {}) => {
    const mine = [];
    const rpc = { call: async (m, [t]) => {
      const what = callOf(t.data);
      if (down.includes(what)) { down.splice(down.indexOf(what), 1); throw new Error('fetch failed'); }
      return entry.run(t.data, false);
    } };
    const send = async (to, data) => {
      const what = callOf(data);
      if (copy.includes(what)) { copy.splice(copy.indexOf(what), 1); entry.run(data, true); }
      const l = lose.find((x) => x.call === what);
      if (l) { lose.splice(lose.indexOf(l), 1); if (l.mined) entry.run(data, true); mine.push(`${what} lost`); throw new Error('not mined in time'); }
      try { entry.run(data, true); } catch (e) { mine.push(`${what} reverted`); throw new Error('tx reverted'); }
      mine.push(what);
      return { transactionHash: '0x01', gasUsed: '0x1' };
    };
    return { rpc, send, mine, verified: async () => entry.verified.has(DIGEST) };
  };
  const go = (h, progress) => settle({ rpc: h.rpc, send: h.send, from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, ...(progress ? { progress } : {}) });
  let e = new Entry(), h = harness(e);
  await go(h);
  assert.deepEqual(h.mine, ['begin', 'step 0', 'step 1', 'step 2'], 'no one in the way');
  assert.ok(e.verified.has(DIGEST));
  // a copy of a middle step mined first: the leader's reverts, and it goes on from the step after it (nothing sent again, nothing proven again)
  e = new Entry(); h = harness(e, { copy: ['step 1'] });
  await go(h);
  assert.deepEqual(h.mine, ['begin', 'step 0', 'step 1 reverted', 'step 2']);
  assert.ok(e.verified.has(DIGEST));
  // a copy of the last step mined first: the settlement is done, which `verify` reads
  e = new Entry(); h = harness(e, { copy: ['step 2'] });
  await go(h);
  assert.deepEqual(h.mine, ['begin', 'step 0', 'step 1', 'step 2 reverted']);
  assert.ok(e.verified.has(DIGEST));
  // a transaction that failed on its own: the same call is sent again; one mined though its receipt was not seen: the next one is sent
  e = new Entry(); h = harness(e, { lose: [{ call: 'step 0' }, { call: 'step 1', mined: true }] });
  await go(h);
  assert.deepEqual(h.mine, ['begin', 'step 0 lost', 'step 0', 'step 1 lost', 'step 2']);
  assert.ok(e.verified.has(DIGEST));
  // a copy of begin mined first (begin records the same first state, whoever sends it)
  e = new Entry(); h = harness(e, { copy: ['begin'] });
  await go(h);
  assert.ok(e.verified.has(DIGEST) && h.mine.filter((x) => x === 'begin').length === 1);
  // an endpoint that cannot run the next call: the attempt fails, and the next attempt, given the same progress, starts where this one stopped
  e = new Entry(); h = harness(e, { down: ['step 2'] });
  const progress = { outs: [], mined: 0 };
  await assert.rejects(go(h, progress), /no call of the hash leg's settlement runs from call 3 on/);
  assert.deepEqual(h.mine, ['begin', 'step 0', 'step 1']);
  h.mine.length = 0;
  await go(h, progress);
  assert.deepEqual(h.mine, ['step 2'], 'begin and the steps before are not sent again');
  assert.ok(e.verified.has(DIGEST));
  // a restart between two calls (A-7): the progress the leader keeps on disk (held-store.mjs) lets the next attempt go on from the call it stopped
  // at; a settlement started from nothing sends begin again and every step after it
  const keptOnDisk = (pr) => heldFromJson(JSON.stringify(heldToJson({ height: 10, pv: PV, built: { lists: {}, includes: [] }, proofs: ['0x', '0x'], passedOver: [], now: 1, calls: streamCalls, progress: pr }))).progress;
  e = new Entry(); h = harness(e, { down: ['step 2'] });
  const before = { outs: [], mined: 0 };
  await assert.rejects(go(h, before), /no call of the hash leg's settlement runs from call 3 on/);
  const after = keptOnDisk(before);
  assert.equal(after.mined, 3, 'the calls mined are kept');
  h.mine.length = 0;
  await go(h, after);
  assert.deepEqual(h.mine, ['step 2'], 'a restart sent a call again that was mined before it');
  assert.ok(e.verified.has(DIGEST));
  e = new Entry(); h = harness(e, { down: ['step 2'] });
  await assert.rejects(go(h, { outs: [], mined: 0 }), /no call of the hash leg's settlement runs from call 3 on/);
  h.mine.length = 0;
  await go(h);
  assert.ok(h.mine[0] === 'begin' && h.mine.length > 1, 'without the kept progress the settlement starts again from begin (what A-7 closes)');
  // `onProgress` is told as the settlement moves, ends on every call mined, and a hook that fails never fails the settlement
  const moved = [], tracked = { outs: [], mined: 0 };
  e = new Entry(); h = harness(e);
  await settle({ rpc: h.rpc, send: h.send, from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, progress: tracked, onProgress: () => moved.push(tracked.mined) });
  assert.equal(moved[moved.length - 1], 4, 'the last call mined was not reported');
  assert.ok(moved.every((m, i) => i === 0 || m >= moved[i - 1]), 'progress went backwards');
  e = new Entry(); h = harness(e);
  await settle({ rpc: h.rpc, send: h.send, from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, onProgress: () => { throw new Error('disk full'); } });
  assert.ok(e.verified.has(DIGEST), 'a hook that failed stopped the settlement');
  // a call that keeps failing is sent `tries` times, then the attempt fails
  e = new Entry(); h = harness(e, { lose: [1, 2, 3].map(() => ({ call: 'step 0' })) });
  await assert.rejects(go(h), /call 1 of the hash leg's settlement failed 3 times/);
  // the landing step: a failed settlement is no failure once `verify` reads true (a copy finished it); else it is
  let finished = false;
  await zirenLand({ command: 'builtin', builtin: async () => { finished = true; throw new Error('tx reverted'); }, proof: '0x', publicValues: PV, dir, height: 10, verified: async () => finished });
  await assert.rejects(zirenLand({ command: 'builtin', builtin: async () => { throw new Error('tx reverted'); }, proof: '0x', publicValues: PV, dir, height: 10, verified: async () => false }), /tx reverted/);
  // a block that lost its race: `stillOnTop` is asked before each call is sent, and a false answer ends the settlement before that call is paid for
  // (the verifier does not know the chain, so its calls would go on succeeding), with `stale` set; an answer that fails is no answer
  const ALL = ['begin', 'step 0', 'step 1', 'step 2'];
  e = new Entry(); h = harness(e);
  let asked = 0;
  const lost = await settle({ rpc: h.rpc, send: h.send, from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, stillOnTop: async () => ++asked < 2 }).then(() => null, (x) => x);
  assert.ok(lost?.stale === true && /another block landed in front/.test(lost.message), 'the settlement stops with a stale error');
  assert.deepEqual(h.mine, ['begin'], 'begin was sent; no step after another block landed');
  assert.equal(asked, 2, 'asked before begin and before step 0, and not again');
  e = new Entry(); h = harness(e);
  await settle({ rpc: h.rpc, send: h.send, from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, stillOnTop: async () => { throw new Error('fetch failed'); } });
  assert.deepEqual(h.mine, ALL, 'a node that cannot say never stops a settlement');
  e = new Entry(); h = harness(e);
  await settle({ rpc: h.rpc, send: h.send, from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, stillOnTop: async () => true });
  assert.deepEqual(h.mine, ALL, 'still on top: the whole settlement');
  // the leader asks the chain's state against the block's parent state before every call
  assert.match(readFileSync(fileURLToPath(new URL('../starfish-leader/leader.mjs', import.meta.url)), 'utf8'), /stillOnTop: (?:async )?\(\) => \(?(?:await )?settlementStillCurrent\(rpc, BLOCKS, height, wordOf\(pv, 0\)\)/, 'landHeld hands settle the chain-state check');
  // a node a block behind: after each mined call the node is waited for to read that call's block before the next call is run
  e = new Entry(); h = harness(e);
  const trace = []; let polls = 0;
  const behind = { call: async (m, p) => { if (m === 'eth_blockNumber') { trace.push('poll'); return ++polls < 3 ? '0x63' : '0x64'; } trace.push('run'); return h.rpc.call(m, p); } };
  const sentAt = (block) => async (to, data, o) => { trace.push('send'); return { ...(await h.send(to, data, o)), blockNumber: block }; };
  await settle({ rpc: behind, send: sentAt('0x64'), from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, lagPollMs: 1 });
  assert.deepEqual(trace.slice(0, 7), ['run', 'send', 'poll', 'poll', 'poll', 'run', 'send'], 'begin is run and sent, the node is polled until it reads begin\'s block, then step 0 is run');
  assert.deepEqual(h.mine, ALL);
  assert.equal(trace.filter((x) => x === 'poll').length, 3 + 3, 'three polls after begin, then one after each other call, the last included');
  // a node that never catches up is waited for only so long, and is no failure
  e = new Entry(); h = harness(e);
  const stuck = { call: async (m, p) => (m === 'eth_blockNumber' ? '0x01' : h.rpc.call(m, p)) };
  const t1 = Date.now();
  await settle({ rpc: stuck, send: sentAt('0x64'), from: '0xme', verifier: VER, calls: streamCalls, verified: h.verified, lagMs: 30, lagPollMs: 5 });
  assert.deepEqual(h.mine, ALL, 'the settlement is done all the same');
  assert.ok(Date.now() - t1 < 3000, 'and the wait was cut short');
}

// ── the provers: one leg failing stops the other, and the attempt ends only once both have ended; their environment holds no secret of the
// leader's ──
{
  const marker = join(dir, 'sp1-finished');
  const t0 = Date.now();
  await assert.rejects(proveBoth({ ziren: 'exit 7', sp1: `sleep 5; touch ${marker}`, input: b(1, 1), publicValues: PV, dir, height: 11, timeoutMs: 20_000 }), /exited 7/, 'the leg that failed is the error');
  assert.ok(Date.now() - t0 < 4000, 'the other leg was stopped, not waited out');
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(!existsSync(marker), 'and it did not run on');
  const penv = proverEnv({ PATH: '/usr/bin:/bin', HOME: '/h', LEADER_KEY: '0x11', TACIT_NODE_ADMIN: 'tok', RPC_URL: 'https://x/KEY', TRACE_URL: 'https://y/KEY', TACIT_NODE_RELATION: 'checked', TACIT_NODE_MEMPOOL: '/m', SSH_KEY: '/k', SSH_PORT: '22', REMOTE_ENV: '/r', ZIREN_VKEY: '0x1', SP1_GROTH16_VK: '/v', CUDA_VISIBLE_DEVICES: '0', LC_CTYPE: 'C', FEE_TO: '0x22', PROVER_ENV: 'GPU_SLOTS, LEADER_KEY', GPU_SLOTS: '2' });
  assert.deepEqual(Object.keys(penv).sort(), ['CUDA_VISIBLE_DEVICES', 'GPU_SLOTS', 'HOME', 'LC_CTYPE', 'PATH', 'REMOTE_ENV', 'SP1_GROTH16_VK', 'SSH_KEY', 'SSH_PORT', 'TACIT_NODE_RELATION', 'ZIREN_VKEY'], 'what a prover needs, and what PROVER_ENV names, never a secret of the leader\'s');
  // a prover's command sees only that environment
  const seen = join(dir, 'env-seen');
  await proveBoth({ ziren: `env > ${seen}; printf '0x\\n%s\\n' {publicValues} > {out}`, sp1: 'stub', input: b(1, 1), publicValues: PV, dir, height: 12, env: penv });
  const lines = readFileSync(seen, 'utf8');
  assert.ok(!/LEADER_KEY|TACIT_NODE_ADMIN|RPC_URL/.test(lines) && /TACIT_NODE_RELATION=checked/.test(lines));
}
writeFileSync(join(dir, 'done'), '');
// ── stealth exits' announcements: keyed as the payout ledger keys an exit, the metadata naming the token and the landed amount ──
{
  const DAI_W = '0x' + '00'.repeat(31) + '03', one = '0x' + '5a'.repeat(20), dai = '0x' + 'da'.repeat(20);
  assert.equal(metadataOf('0x7f', 5n, 'eth'), '0x7f' + 'eeeeeeee' + 'ee'.repeat(20) + '00'.repeat(31) + '05');
  assert.equal(metadataOf('0x7f', 5n, dai), '0x7f' + 'a9059cbb' + 'da'.repeat(20) + '00'.repeat(31) + '05');
  assert.throws(() => metadataOf('0x7f7f', 5n, 'eth'));
  const store = { text: null, read() { return this.text; }, write(t) { this.text = t; } };
  const book = makeAnnounceBook({ store });
  const ann = { ephemeralPublicKey: '0x02' + '11'.repeat(32), viewTag: '0x7f' };
  assert.equal(book.take([{ asset: DAI_W, exitTo: one.toUpperCase().replace('0X', '0x'), announce: ann }, { asset: DAI_W, exitTo: one, announce: { ...ann, viewTag: '0x7f7f' } }]), 1, 'one well-formed, keyed once');
  const key = `${DAI_W}:${one}`;
  assert.equal(exitsIn(hexOf(concatBytes(bytesOf(DAI_W), w(0).fill(9, 31), b(12, 0), bytesOf(one))))[0], key, 'the ledger\'s key for that exit');
  // a landed exit list: two exits to the same address add up; the amount is in the asset's smallest unit
  const exit = (units) => concatBytes(bytesOf(DAI_W), bytesOf('0x' + BigInt(units).toString(16).padStart(64, '0')), b(12, 0), bytesOf(one));
  assert.equal(book.landed(concatBytes(exit(3), exit(4))), 1);
  assert.equal(book.get(key).amount, String(7n * 10n ** 10n));
  assert.equal(makeAnnounceBook({ store }).get(key).amount, String(7n * 10n ** 10n), 'kept across a restart');
  // another leader's landing waits out the grace; this leader's own does not
  const sent = [], chain = new Set();
  let clock = Date.now();
  const pass = (b, more = {}) => announceLeft({ book: b, send: async (d) => { sent.push(hexOf(d)); return '0xa'; }, seen: async (from, to, a, amount, token) => chain.has(hexOf(announceCalldata(to, a, amount, token))), head: async () => 1000, tokenOf: async () => dai, now: () => clock, ...more });
  assert.equal(await pass(book), 0);
  clock += 200_000;
  assert.equal(await pass(book, { busy: () => true }), 0, 'none while a block waits to land');
  assert.equal(await pass(book, { send: async () => { throw new Error('refused'); } }), 0);
  assert.equal(await pass(book), 1, 'a send that failed is tried again');
  assert.deepEqual(sent, [hexOf(announceCalldata(one, ann, 7n * 10n ** 10n, dai))]);
  // a restart after the broadcast: not sent again while it waits to be mined, done once its log is seen
  const again = makeAnnounceBook({ store });
  assert.equal(again.get(key).sent, true);
  assert.equal(await pass(again), 0);
  assert.equal(again.size(), 1);
  chain.add(sent[0]);
  assert.equal(await pass(again), 0);
  assert.equal(again.size(), 0);
  assert.equal(sent.length, 1, 'announced once');
  // this leader's own landing, read back after a restart: announced at once
  const annB = { scheme: 3, ephemeralPublicKey: '0x03' + '22'.repeat(1120), viewTag: '0x01' };
  again.take([{ asset: ETH_ASSET, exitTo: one, announce: annB }]);
  assert.equal(await pass(again), 0, 'nothing before it lands');
  again.landed(concatBytes(bytesOf(ETH_ASSET), bytesOf('0x' + (2n).toString(16).padStart(64, '0')), b(12, 0), bytesOf(one)), { own: true });
  const own = makeAnnounceBook({ store });
  assert.equal(await pass(own, { tokenOf: async () => 'eth' }), 1);
  assert.equal(sent[1], hexOf(announceCalldata(one, annB, 2n * 10n ** 10n, 'eth')));
}

// ── registrations: the registry call, then the whole address; read back only if its last 1,254 bytes hash to the entry ──
{
  const address = '0x' + 'ab'.repeat(1254);
  const hash = hexOf(sha256(concatBytes(new TextEncoder().encode('tacit-v2-address-id'), bytesOf(address))));
  const data = registrationCalldata({ registrant: '0x' + '11'.repeat(20), signature: '0x' + '22'.repeat(65), hash, address });
  assert.equal(hexOf(data.subarray(0, 4)), '0x428d3d0b', 'registerKeysOnBehalf(address,uint256,bytes,bytes)');
  assert.equal(addressFromCalldata(data, hash), address);
  assert.equal(addressFromCalldata(data, '0x' + '00'.repeat(32)), null);
}

// ── a payout's gas limit: its estimate and a quarter more, but not below the floor, nor above the cap ──
// V2 block 1's first payout was sent with 40,129 (an estimate of 32,103 before the landing's tip was visible, plus a quarter) and ran out of gas;
// the same payout, estimated once the tip was there (44,891), took 39,502 after refunds on a limit of 56,114.
{
  const o = { floor: 120_000, cap: 250_000 };
  assert.equal(payoutGas(32_103, o), 120_000, 'an estimate taken before the credit is visible still gets the floor');
  assert.equal(payoutGas(44_891, o), 120_000, 'an estimate with the credit still gets the floor');
  assert.equal(payoutGas(100_000, o), 125_000, 'above the floor: the estimate and a quarter more');
  assert.equal(payoutGas(200_000, o), 250_000, 'never above the cap');
  assert.equal(payoutGas(1, { floor: 300_000, cap: 250_000 }), 250_000, 'a floor over the cap gives the cap');
  assert.ok(payoutGas(32_103, o) >= 56_114, 'the floor covers what the first payout needed');
}

// a block with no spend, built only for a due queue entry, is not charged to the daily subsidy spends are admitted against: entries posted to use the
// budget up cannot close it to users; a block that carries a spend is charged as before, due entry or not
assert.equal(shortfallAccount({ due: true, spends: 0 }), 'forced');
assert.equal(shortfallAccount({ due: true, spends: undefined }), 'forced');
assert.equal(shortfallAccount({ due: true, spends: 3 }), 'users', 'a block that takes spends is theirs, with the entry in it');
assert.equal(shortfallAccount({ due: false, spends: 2 }), 'users');
assert.equal(shortfallAccount({ due: false, spends: 0 }), 'users', 'nothing due, nothing waiting: not a block that is built at all, and never a forced one');
{
  const users = subsidyLedger(86_400_000), forced = subsidyLedger(86_400_000), now = Date.now(), cost = 20_000_000n * 300_000_000n;
  // sixteen junk entries a day, each served by a block of its own: the users' budget is untouched, the forced ledger shows the day's cost
  for (let i = 0; i < 16; i++) (shortfallAccount({ due: true, spends: 0 }) === 'forced' ? forced : users).record(now, cost);
  assert.equal(users.spent(now), 0n);
  assert.equal(forced.spent(now), cost * 16n);
  assert.equal(blockPays({ worth: 1000n, cost, spent: users.spent(now), budget: cost * 2n }).ok, true, 'the next small spend is still admitted');
}
console.log('starfish leader units: all passed');

// a leader set to leave due queue entries to the others holds off only while it has no spends, does not lead, and a block landed within WINDOW + yield
{
  const base = { yieldSecs: 3600, waiting: 0, isLead: false, now: 10_000, lastLanded: 9_000, window: 600 };
  assert.strictEqual(forcedYields(base), true, 'a recent block: leave the entry to the others');
  assert.strictEqual(forcedYields({ ...base, yieldSecs: 0 }), false, 'off by default');
  assert.strictEqual(forcedYields({ ...base, waiting: 3 }), false, 'its own spends are waiting');
  assert.strictEqual(forcedYields({ ...base, isLead: true }), false, 'it leads the slot');
  assert.strictEqual(forcedYields({ ...base, now: 9_000 + 600 + 3600 - 1 }), true, 'one second short of the limit');
  assert.strictEqual(forcedYields({ ...base, now: 9_000 + 600 + 3600 }), false, 'nothing landed for the whole time: it builds');
}


{
  const { medianBaseFee } = await import('../starfish-leader/fees.mjs');
  assert.equal(medianBaseFee({ baseFeePerGas: ['0x5', '0x1', '0x384', '0x3', '0x4'] }, 9n), 4n, 'a spike does not move the median');
  assert.equal(medianBaseFee({}, 9n), 9n);
  assert.equal(medianBaseFee(null, 9n), 9n);
}
