// STARFISH tracker, pure parts (dapp/starfish/tracker-core.js): event decoding, block rows, totals, status. No browser, no network.
//   node --test tests/starfish-tracker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import * as C from '../dapp/starfish/tracker-core.js';

const w = (n) => BigInt(n).toString(16).padStart(64, '0');
const sha = async (h) => createHash('sha256').update(Buffer.from(h, 'hex')).digest('hex');
const bytesEnc = (hex) => w(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
const arrEnc = (a) => w(a.length) + a.join('');
// ABI-encode (bytes pv, Lists lists) as an event's data does
function publishedData(pv, L) {
  const parts = [bytesEnc(L.leaves), bytesEnc(L.memos), arrEnc(L.nullifiers), arrEnc(L.anchors), bytesEnc(L.deposits), bytesEnc(L.exits), arrEnc(L.refunds), bytesEnc(L.migrations), bytesEnc(L.migrationTotals)];
  let off = 9 * 32, head = '', body = '';
  for (const p of parts) { head += w(off); body += p; off += p.length / 2; }
  const lists = head + body, pvEnc = bytesEnc(pv);
  return '0x' + w(64) + w(64 + pvEnc.length / 2) + pvEnc + lists;
}
const pubWords = (over = {}) => { const a = Array.from({ length: 18 }, () => 0n); Object.assign(a, over); return a.map((x) => w(x)).join(''); };
const lists = (n, d, e) => ({ leaves: 'ab'.repeat(32 * (n + 1)), memos: 'cd'.repeat(10), nullifiers: Array.from({ length: n }, (_, i) => w(i + 1)), anchors: [w(9)], deposits: 'de'.repeat(128 * d), exits: 'ef'.repeat(96 * e), refunds: Array.from({ length: d }, () => w(1)), migrations: '', migrationTotals: '' });
const pubLog = (h, pv, L, blk = 100 + h) => ({ topics: [C.TOPIC.Published, '0x' + w(h)], data: publishedData(pv, L), transactionHash: '0x' + w(h + 1000), blockNumber: blk });
const landLog = (h, pv, blk = 100 + h) => ({ topics: [C.TOPIC.Landed, '0x' + w(h), '0x' + w(0xabc)], data: '0x' + w(1) + w(2) + createHash('sha256').update(Buffer.from(pv, 'hex')).digest('hex'), transactionHash: '0x' + w(h + 1000), blockNumber: blk });

test('topics and selectors match the Solidity source', async () => {
  let keccak; try { ({ keccak_256: keccak } = await import(existsSync(new URL('../build/node_modules/@noble/hashes/sha3.js', import.meta.url)) ? new URL('../build/node_modules/@noble/hashes/sha3.js', import.meta.url).href : '/Users/z/tacit/build/node_modules/@noble/hashes/sha3.js')); } catch { return; }
  const k = (s) => Buffer.from(keccak(new TextEncoder().encode(s))).toString('hex');
  // the Solidity source lives on the V2 PR branch; on a tree without it the signatures below are still checked against the tracker's constants
  let src = null; try { src = readFileSync(new URL('../contracts/starfish/src/TacitBlocksV2.sol', import.meta.url), 'utf8'); } catch {}
  if (src) assert.ok(/event Landed\(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by, bytes32 words\)/.test(src));
  if (src) assert.ok(/event Published\(uint256 indexed height, bytes publicValues, Lists lists\)/.test(src));
  if (src) assert.ok(/uint256 internal constant DEPOSIT_LEN = 128/.test(src) && /uint256 internal constant EXIT_LEN = 96/.test(src) && /PUBLIC_WORDS = 18/.test(src));
  assert.equal('0x' + k('Landed(uint256,bytes32,bytes32,address,bytes32)'), C.TOPIC.Landed);
  assert.equal('0x' + k('Published(uint256,bytes,(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))'), C.TOPIC.Published);
  assert.equal('0x' + k('ExodusBegun(uint256,bytes32,bytes32)'), C.TOPIC.ExodusBegun);
  for (const [name, sig] of Object.entries({ height: 'height()', lastLanded: 'lastLanded()', queued: 'queued()', queueDone: 'queueDone()', disabled: 'disabled()', frozen: 'frozen()', successor: 'successor()', caps: 'caps()', pools: 'pools(bytes32)', inChain: 'inChain(bytes32)', WINDOW: 'WINDOW()', VERIFIER_COUNT: 'VERIFIER_COUNT()', verifierAt: 'verifierAt(uint256)', balanceOf: 'balanceOf(address)', tacToken: 'tacToken()' }))
    assert.equal('0x' + k(sig).slice(0, 8), C.SIG[name], name);
});

test('Published and Landed decode into a row with counts and forced deltas', async () => {
  const pv1 = pubWords({ 10: 0n, 12: 1000n }), pv2 = pubWords({ 10: 3n, 12: 2000n | (2n << 224n) });
  const L1 = lists(3, 2, 1), L2 = lists(5, 0, 2);
  const p1 = C.decodePublished(pubLog(1, pv1, L1)), p2 = C.decodePublished(pubLog(2, pv2, L2));
  assert.deepEqual(p1.counts, { spends: 3, notes: 4, deposits: 2, exits: 1 });
  assert.equal(C.decodeLanded(landLog(2, pv2)).height, 2);
  const rows = await C.foldBlocks([C.decodeLanded(landLog(2, pv2)), C.decodeLanded(landLog(1, pv1))], new Map([[1, C.compact(p1)], [2, C.compact(p2)]]), new Map([[101, 5000], [102, 5600]]), sha);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].height, 1); assert.equal(rows[0].forced, 0);
  assert.equal(rows[1].spends, 5); assert.equal(rows[1].exits, 2); assert.equal(rows[1].forced, 3); assert.equal(rows[1].skipped, 2); assert.equal(rows[1].time, 5600);
  assert.deepEqual(C.totals(rows), { blocks: 2, spends: 8, notes: 10, deposits: 2, exits: 3, forced: 3, unread: 0 });
});

test('a Published log that does not hash to the landing is flagged, a missing one is unread', async () => {
  const pv = pubWords({ 12: 10n }), other = pubWords({ 12: 11n });
  const bad = C.decodePublished(pubLog(1, other, lists(1, 0, 0)));
  const rows = await C.foldBlocks([C.decodeLanded(landLog(1, pv)), C.decodeLanded(landLog(2, pv))], new Map([[1, C.compact(bad)]]), new Map(), sha);
  assert.ok(rows[0].mismatch); assert.ok(rows[1].missing);
  assert.equal(C.totals(rows).unread, 2);
});

test('malformed data throws instead of drawing nonsense', () => {
  assert.throws(() => C.publicWords('00'));
  assert.throws(() => C.decodePublished({ topics: [C.TOPIC.Published, '0x' + w(1)], data: '0x' + w(64) + w(1 << 20) }));
});

test('pools, caps, money and share price', () => {
  const words = Array.from({ length: 18 }, () => 0n);
  words[13] = (5n << 192n) | (4n << 128n) | (7n << 64n) | 6n;   // ETH pool 5 shares 4, TAC pool 7 shares 6
  const p = C.poolsFromWords(words);
  assert.deepEqual([p[0].pool, p[0].shares, p[1].pool, p[1].shares], [5n, 4n, 7n, 6n]);
  const cw = '0x' + w((10n * 10n ** 8n << 192n) | (100000n * 10n ** 8n << 128n) | (25000n * 10n ** 8n << 64n) | (10n ** 9n));
  const c = C.capsFrom(cw);
  assert.equal(C.fmtCap(c[0]), '10'); assert.equal(C.fmtCap(c[1]), '100,000'); assert.equal(C.fmtCap(c[2]), '25,000'); assert.equal(C.fmtCap(c[3]), '10');
  assert.equal(C.fmtCap((1n << 64n) - 1n), 'no cap');
  assert.equal(C.fmtUnits(150000000n), '1.5');
  assert.equal(C.sharePrice(10n ** 8n, 10n ** 8n, 1), 1);
  assert.ok(C.sharePrice(102n * 10n ** 6n, 10n ** 8n, 1) > 1);
});

test('liveness: ok, slow, stalled, idle; legs and chain state', () => {
  const b = { window: 3600, height: 5, lastLanded: 1000 };
  assert.equal(C.liveness({ ...b, now: 1000 + 600 }).state, 'ok');
  assert.equal(C.liveness({ ...b, now: 1000 + 4000 }).state, 'slow');
  assert.equal(C.liveness({ ...b, now: 1000 + 8000 }).state, 'stalled');
  assert.equal(C.liveness({ ...b, height: 0, now: 99999 }).state, 'idle');
  assert.equal(C.ageText(45), '45s'); assert.equal(C.ageText(600), '10m'); assert.equal(C.ageText(7200), '2h'); assert.equal(C.ageText(3 * 86400), '3d');
  const legs = C.legsStatus(0b10, ['0xaa', '0xbb'], { '0xaa': 'Ziren' });
  assert.deepEqual(legs.map((l) => [l.name, l.enabled]), [['Ziren', true], ['leg 1', false]]);
  assert.equal(C.chainState({ frozen: true }), 'frozen: exodus open');
  assert.equal(C.chainState({ successor: '0x' + '0'.repeat(40) }), 'open');
});

test('demo data is labelled and self-consistent', () => {
  const d = C.demoData(1_800_000_000);
  assert.ok(d.demo && d.rows.every((r) => r.demo));
  assert.equal(C.totals(d.rows).blocks, d.height);
  assert.equal(d.assets.length, 4);
});

test('cap meter, stage and leg pips', () => {
  assert.equal(C.capPct(5n * 10n ** 8n, 10n * 10n ** 8n), 50);
  assert.equal(C.capPct(1n, (1n << 64n) - 1n), 0);
  assert.equal(C.capPct(20n, 10n), 100);
  assert.equal(C.capPct(5n, 0n), 0);
  assert.equal(C.stageOf({ waiting: 0, live: { state: 'ok', age: 10 } }), 3);
  assert.equal(C.stageOf({ waiting: 2, live: { state: 'ok', age: 900 } }), 0);
  assert.equal(C.stageOf({ waiting: 0, live: { state: 'slow', age: 5000 } }), -1);
  assert.deepEqual(C.pipsOf([{ name: 'Ziren', enabled: true }, { name: 'SP1', enabled: false }]), [{ name: 'Ziren', lit: true }, { name: 'SP1', lit: false }]);
});

test('a log\'s blockNumber, a hex string from a node, is a number in the decoded landing and block', () => {
  const pv = pubWords({ 12: 10n }), L = lists(1, 0, 0);
  for (const bn of ['0x195a2b3', '0x65']) {
    const want = Number(BigInt(bn));
    assert.equal(C.decodeLanded({ ...landLog(1, pv), blockNumber: bn }).block, want);
    assert.equal(C.decodePublished({ ...pubLog(1, pv, L), blockNumber: bn }).block, want);
  }
  // the page asks the node for the block's time with '0x' + hex(number): from a string that was '0x0x195a2b3'
  const tag = (n) => '0x' + n.toString(16);
  assert.equal(tag(C.decodeLanded({ ...landLog(1, pv), blockNumber: '0x195a2b3' }).block), '0x195a2b3');
  // a plain number (the other tests) still works
  assert.equal(C.decodeLanded(landLog(1, pv)).block, 101);
});
