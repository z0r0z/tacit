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
import { ABI, decodeLand, readLand, landCalldata, landRefusal, stuckAt, capsOf, landInputFromTrace, listsMatch, listHash, memoHash, calldata, calldataOf, returned, encode, decode, eventArgs, topic, errorName, hexOf, bytesOf, wordOf } from '../starfish-leader/abi.mjs';
import { archiveEntry, loadArchive } from '../starfish-leader/archive.mjs';
import { exitsIn, movesIn, splitKey } from '../starfish-leader/exits.mjs';
import { feeTerms, quote, blockReady, landCover } from '../starfish-leader/fees.mjs';
import { fill, proveBoth, zirenLand, zirenDigest } from '../starfish-leader/provers.mjs';
import { settle, twoStep, readCalls, zirenVerified, fitsMempool, MEMPOOL_TX_BYTES, TX_ENVELOPE_BYTES } from '../starfish-leader/ziren.mjs';
import { metadataOf, announceCalldata, makeAnnounceBook, withAnnounce, announceLeft, ETH_ASSET } from '../starfish-leader/announce.mjs';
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

// ──────────────────── what `land` refuses for whose turn it is, a block's time and the queue it reaches ────────────────────

const ME = '0x' + 'aa'.repeat(20), LEAD = '0x' + 'bb'.repeat(20), NONE = '0x' + '00'.repeat(20), T = 1_000_000;
// public values naming time t (word 12, after whom its tips go to) and leaving the queue at `done` (word 10)
const timed = (t, done) => { const x = b(32 * 18, 0); x.set(encode(['uint256'], [BigInt(done)]), 320); x.set(encode(['uint256'], [(BigInt(ME) << 64n) | BigInt(t)]), 384); return x; };
const onChain = { lastLanded: T - 2000, lastTime: T - 30, queueDone: 0, queued: 0, queuedAt: () => T - 100, lead: NONE, window: 600, forceDelay: 600, maxForced: 16, overdueSlack: 600, timeWindow: 3600, caps: '0x' + '00'.repeat(32) };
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
assert.equal(refusal(T, 16, T + 1100, { queued: 20, queuedAt: () => T - 5000 }), null, 'a block that takes MAX_FORCED entries');
assert.match(refusal(T, 15, T + 1100, { queued: 20, queuedAt: () => T - 5000 }), /overdue/);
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
assert.equal(skipRefusal(18, 2, flood), null, 'MAX_FORCED counts the entries read, those passed over aside');
assert.match(skipRefusal(17, 2, flood), /overdue/);
// stuckAt: the leader's reading of the same rule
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
assert.ok(blockReady({ waiting: 0, forced: 1 }) && !blockReady({ waiting: 0 }));
assert.ok(!blockReady({ waiting: 1, firstSeen: 0, now: 1000, minSpends: 2, maxWaitMs: 5000, baseFee: 0 }) && blockReady({ waiting: 1, firstSeen: 0, now: 5000, minSpends: 2, maxWaitMs: 5000, baseFee: 0 }));
assert.equal(landCover({ have: 10n, base: 1n, tip: 1n, gas: 3n }), null);
assert.deepEqual(landCover({ have: 8n, base: 1n, tip: 1n, gas: 3n }), { have: 8n, need: 9n });

// ──────────────────── the provers and the hash leg's landing step ────────────────────

const dir = mkdtempSync(join(tmpdir(), 'starfish-leader-units-'));
const PV = hexOf(pv);
assert.equal(fill('a {input} {out} {input}', { input: 'x', out: 'y' }), 'a x y x');
assert.deepEqual(await proveBoth({ ziren: 'stub', sp1: 'stub', input: b(10, 1), publicValues: PV, dir, height: 1 }), ['0x', '0x']);
const echo = (proof, pvOut) => `printf '%s\\n%s\\n' ${proof} ${pvOut} > {out}`;
assert.deepEqual(await proveBoth({ ziren: echo('0xabcd', '{publicValues}'), sp1: 'stub', input: b(10, 1), publicValues: PV, dir, height: 2 }), ['0xabcd', '0x']);
assert.equal(readFileSync(join(dir, '2.in')).length, 10, 'both legs prove the same input file');
await assert.rejects(proveBoth({ ziren: 'stub', sp1: echo('0x01', '0x' + '00'.repeat(480)), input: b(1, 1), publicValues: PV, dir, height: 3 }), /other public values/);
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
assert.equal(sent.length, 0);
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
  // the announcement goes before the payout, once, and then the entry is done
  const calls = [];
  const pay = withAnnounce({ book, owed: async () => 1n, announce: async (d) => { calls.push(['announce', hexOf(d)]); return '0xa'; }, pay: async (k) => { calls.push(['pay', k]); return '0xb'; }, tokenOf: async () => dai });
  await pay(key);
  assert.deepEqual(calls.map((c) => c[0]), ['announce', 'pay']);
  assert.equal(calls[0][1], hexOf(announceCalldata(one, ann, 7n * 10n ** 10n, dai)));
  assert.equal(book.get(key), null);
  await pay(key);
  assert.deepEqual(calls.map((c) => c[0]), ['announce', 'pay', 'pay'], 'no second announcement');
  // one paid out by someone else is announced on its own after the grace, with its landed amount
  book.take([{ asset: ETH_ASSET, exitTo: one, announce: { scheme: 3, ephemeralPublicKey: '0x03' + '22'.repeat(1120), viewTag: '0x01' } }]);
  book.landed(concatBytes(bytesOf(ETH_ASSET), bytesOf('0x' + (2n).toString(16).padStart(64, '0')), b(12, 0), bytesOf(one)));
  const late = [];
  assert.equal(await announceLeft({ book, announce: async (d) => { late.push(hexOf(d)); return '0xc'; }, tokenOf: async () => 'eth', now: () => Date.now() + 200_000 }), 1);
  assert.equal(late[0], hexOf(announceCalldata(one, { scheme: 3, ephemeralPublicKey: '0x03' + '22'.repeat(1120), viewTag: '0x01' }, 2n * 10n ** 10n, 'eth')));
  assert.equal(book.size(), 0);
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

console.log('starfish leader units: all passed');
