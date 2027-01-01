// STARFISH tracker, pure parts (dapp/starfish/tracker-core.js): event decoding, block rows, totals, status. No browser, no network.
//   node --test tests/starfish-tracker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { keccak_256 as keccak } from '../dapp/vendor/tacit-deps.min.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as C from '../dapp/starfish/tracker-core.js';
import * as K from '../dapp/starfish/tracker-store.js';

const w = (n) => BigInt(n).toString(16).padStart(64, '0');
const { TRACKER: { chain: TRACKER_CHAIN } } = await import('../dapp/starfish/tracker-config.js');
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

test('topics and selectors match the Solidity source', () => {
  const k = (s) => Buffer.from(keccak(new TextEncoder().encode(s))).toString('hex');
  const src = readFileSync(new URL('../contracts/starfish/src/TacitBlocksV2.sol', import.meta.url), 'utf8');
  assert.ok(/event Landed\(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by, bytes32 words\)/.test(src));
  assert.ok(/event Published\(uint256 indexed height, bytes publicValues, Lists lists\)/.test(src));
  assert.ok(/uint256 internal constant DEPOSIT_LEN = 128/.test(src) && /uint256 internal constant EXIT_LEN = 96/.test(src) && /PUBLIC_WORDS = 18/.test(src));
  assert.equal('0x' + k('Landed(uint256,bytes32,bytes32,address,bytes32)'), C.TOPIC.Landed);
  assert.equal('0x' + k('Published(uint256,bytes,(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))'), C.TOPIC.Published);
  assert.equal('0x' + k('ExodusBegun(uint256,bytes32,bytes32)'), C.TOPIC.ExodusBegun);
  for (const [name, sig] of Object.entries({ height: 'height()', lastLanded: 'lastLanded()', queued: 'queued()', queueDone: 'queueDone()', disabled: 'disabled()', frozen: 'frozen()', successor: 'successor()', caps: 'caps()', pools: 'pools(bytes32)', inChain: 'inChain(bytes32)', WINDOW: 'WINDOW()', VERIFIER_COUNT: 'VERIFIER_COUNT()', verifierAt: 'verifierAt(uint256)', pendingIn: 'pendingIn(bytes32)', balanceOf: 'balanceOf(address)', tacToken: 'tacToken()' }))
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
  assert.deepEqual(C.totals(rows), { blocks: 2, spends: 6, notes: 10, deposits: 2, exits: 3, fees: 0, forced: 3, unread: 0 });
});

test('a log\'s blockNumber, a hex string from a node, is a number in the decoded landing and block', () => {
  const pv = pubWords({ 12: 10n });
  assert.equal(C.decodeLanded({ ...landLog(1, pv), blockNumber: '0x195a2b3' }).block, 0x195a2b3);
  assert.equal(C.decodePublished({ ...pubLog(1, pv, lists(1, 0, 0)), blockNumber: '0x195a2b3' }).block, 0x195a2b3);
  assert.equal(C.decodeLanded(landLog(1, pv, 105)).block, 105);
  assert.equal(typeof C.decodeLanded({ ...landLog(1, pv), blockNumber: '0x65' }).block, 'number');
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
  assert.equal(C.fmtCap(5n * 10n ** 7n), '0.5'); assert.equal(C.fmtCap(25n * 10n ** 7n), '2.5'); assert.equal(C.fmtCap(1234567890n), '12.3456');      // a fraction is shown, never cut to a whole number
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

// ---- block statistics
const dep = (asset, amount) => w(asset) + w(7) + w(8) + w(amount);        // a deposit record: asset, shares, body, amount
const exitRec = (asset, amount) => w(asset) + w(amount) + w(0xabc);       // an exit record: asset, amount, address
const row = (height, time, over = {}) => ({ height, time, spends: 2, notes: 4, deposits: 1, exits: 0, forced: 0, gas: 1_000_000, vol: { in: [0n, 0n, 0n, 0n], out: [0n, 0n, 0n, 0n] }, ...over });
const clean = (tiles) => tiles.every((t) => ![t.value, t.sub, t.label].some((x) => /NaN|Infinity|undefined|null/.test(String(x))));

test('volumeOf reads deposit and exit amounts per asset and leaves out a record of an unknown asset', () => {
  const v = C.volumeOf({ deposits: dep(1, 500) + dep(2, 70) + dep(1, 5) + dep(9, 999) + dep(0, 999), exits: exitRec(4, 12) + exitRec(2, 3) + exitRec(5, 1) });
  assert.deepEqual(v.in, [505n, 70n, 0n, 0n]);
  assert.deepEqual(v.out, [0n, 3n, 0n, 12n]);
  assert.deepEqual(C.volumeOf({ deposits: '', exits: '' }), { in: [0n, 0n, 0n, 0n], out: [0n, 0n, 0n, 0n] });
  assert.deepEqual(C.volumeOf({}).in, [0n, 0n, 0n, 0n]);
});

test('a landing scan reads the newest blocks again, and goes back for a height it missed', () => {
  const at = (...hs) => new Map(hs.map((h) => [h, { height: h, block: 1000 + h * 100 }]));
  assert.equal(C.scanFrom(new Map(), 999, 1000), 1000);                 // nothing read yet: from the start
  assert.equal(C.scanFrom(at(1, 2, 3), 2000, 1000), 1937);              // the last 64 blocks once more
  assert.equal(C.scanFrom(at(1, 2, 4, 5), 9000, 1000), 1200);           // 3 is missing: from the landing before it
  assert.equal(C.scanFrom(at(7, 8), 9000, 1000), 8937);                 // a record that does not begin at 1 is not a gap
  assert.equal(C.scanFrom(at(1), 1010, 1000), 1000);                    // never before the start
});
test('the deposit count under the card is the tracker\'s: announced only when every landed block is read and checked, and the same number as its deposits tile', async () => {
  // three real folded blocks (2, 0 and 3 deposits), then what the tracker would put on its element and the card read back
  const pvs = [pubWords({ 10: 0n, 12: 1000n }), pubWords({ 10: 0n, 12: 2000n }), pubWords({ 10: 0n, 12: 3000n })], L = [lists(2, 2, 0), lists(1, 0, 0), lists(3, 3, 0)];
  const landed = pvs.map((pv, i) => C.decodeLanded(landLog(i + 1, pv))), pub = new Map(pvs.map((pv, i) => [i + 1, C.compact(C.decodePublished(pubLog(i + 1, pv, L[i])))]));
  const rows = await C.foldBlocks(landed, pub, new Map(), sha), whole = { height: 3, totals: C.totals(rows), rows };
  assert.equal(C.depositsAnnounced(whole), '5');
  assert.equal(C.statTiles(C.statsOf(rows), {}).find((t) => t.key === 'deposits').value, '5');
  assert.deepEqual(C.depositsRead({ height: '3', deposits: C.depositsAnnounced(whole) }), { height: 3, count: 5 });
  // a block still unread (the chain says 4 landed, three are read), or flagged: nothing is announced, and the card keeps what it shows
  const missing = await C.foldBlocks([...landed, C.decodeLanded(landLog(4, pubWords({ 10: 0n, 12: 4000n })))], pub, new Map(), sha);
  assert.equal(missing.at(-1).missing, true);
  assert.equal(C.depositsAnnounced({ height: 4, totals: C.totals(missing.filter((r) => !r.missing)) }), '');
  const flagged = await C.foldBlocks(landed, new Map([...pub, [2, { ...pub.get(2), publicValues: pubWords({ 10: 0n, 12: 9n }) }]]), new Map(), sha);
  assert.equal(C.totals(flagged).unread, 1);
  assert.equal(C.depositsAnnounced({ height: 3, totals: C.totals(flagged) }), '');
  // not announced either: waiting for the chain, demo data, the kept picture of an earlier visit, history still coming in, a count that is not a whole number
  const full = { height: 138, totals: { blocks: 138, unread: 0, deposits: 275 } };
  assert.equal(C.depositsAnnounced(full), '275');
  assert.equal(C.depositsAnnounced({ ...full, totals: { ...full.totals, deposits: 0 } }), '0');
  for (const bad of [null, {}, { ...full, notLive: 'x' }, { ...full, demo: true }, { ...full, syncing: true }, { ...full, indexing: '15 of 138 blocks read' }, { ...full, height: 0 }, { ...full, height: 139 },
    { ...full, totals: undefined }, { ...full, totals: { ...full.totals, unread: 1 } }, { ...full, totals: { ...full.totals, deposits: -1 } }, { ...full, totals: { ...full.totals, deposits: 1.5 } }]) assert.equal(C.depositsAnnounced(bad), '', JSON.stringify(bad));
  // the card takes only whole numbers from the element's dataset
  assert.deepEqual(C.depositsRead({ height: '138', deposits: '275' }), { height: 138, count: 275 });
  assert.deepEqual(C.depositsRead({ height: '1', deposits: '0' }), { height: 1, count: 0 });
  for (const bad of [null, undefined, {}, { height: '138' }, { height: '138', deposits: '' }, { height: '', deposits: '5' }, { height: '0', deposits: '5' }, { height: '138', deposits: '-1' },
    { height: '138', deposits: '1.5' }, { height: '138', deposits: '1e3' }, { height: '138', deposits: '0x10' }, { height: '138', deposits: ' 7' }, { height: '138', deposits: '9'.repeat(16) }]) assert.equal(C.depositsRead(bad), null, JSON.stringify(bad));
  // the page wiring: the tracker writes it beside the headline figures, and the card reads it from there and no longer downloads the node's block lists to count deposits
  const trackerJs = readFileSync(new URL('../dapp/starfish/tracker.js', import.meta.url), 'utf8'), cardJs = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  assert.ok(/notes: wait \|\| !d\.totals \|\| d\.indexing \? '' : d\.totals\.notes, deposits: depositsAnnounced\(d\)/.test(trackerJs));
  assert.ok(/depositsRead\(tracker\?\.dataset\)/.test(cardJs) && /tracker\?\.addEventListener\('sf-view', depth\)/.test(cardJs));
  assert.ok(!/readV2Blocks/.test(cardJs), 'the card must not read the node\'s block lists to count deposits');
});

test('a read that found nothing new leaves the drawn tracker as it is: the same elements stay, so focus, a selection and the newest block\'s entrance animation are not reset', async () => {
  const { JSDOM } = await import('./_jsdom.mjs');
  const dom = new JSDOM('<!doctype html><section id="root"></section>'), doc = dom.window.document, root = doc.getElementById('root');
  const build = (blocks, health = 'open in every block') => {
    const next = doc.createElement('div');
    next.innerHTML = `<div class="sft-hero"><b>#${blocks[0]}</b></div><div class="sft-sec"><div class="sft-strip">${blocks.map((h, i) => `<div class="sft-block${i === 0 ? ' latest' : ''}" tabindex="0"><b>#${h}</b></div>`).join('')}</div></div>` +
      `<div class="sft-cols"><a class="tx" href="https://etherscan.io/tx/0x01">0x01</a><dl><dd>${health}</dd></dl></div><p class="sft-foot">contract <a class="tx" href="/a">0xabc</a></p>`;
    return next;
  };
  assert.equal(C.patchChildren(root, build([5, 4, 3])), 4);                     // the first picture: every section is new
  const first = Array.from(root.children), link = root.querySelector('.sft-cols a'), latest = root.querySelector('.latest');
  link.focus(); assert.equal(doc.activeElement, link);
  // the same picture again: nothing is replaced, the very same elements are still there, and the focused link keeps focus
  assert.equal(C.patchChildren(root, build([5, 4, 3])), 0);
  assert.deepEqual(Array.from(root.children), first);
  assert.equal(root.querySelector('.latest'), latest);
  assert.equal(doc.activeElement, link);
  // one section changes (the health text): only it is replaced; the strip, the focused link's own section parent and the rest stay
  assert.equal(C.patchChildren(root, build([5, 4, 3], 'exodus open')), 1);
  assert.equal(root.children[0], first[0]); assert.equal(root.children[1], first[1]); assert.notEqual(root.children[2], first[2]); assert.equal(root.children[3], first[3]);
  assert.equal(root.querySelector('dd').textContent, 'exodus open');
  // a block lands: the hero and the strip are new, the others are not touched
  assert.equal(C.patchChildren(root, build([6, 5, 4, 3], 'exodus open')), 2);
  assert.equal(root.querySelectorAll('.sft-block').length, 4);
  // fewer sections than before: the extra ones are dropped; the skeleton the page starts with is replaced by the first picture
  const short = doc.createElement('div'); short.innerHTML = '<div class="sft-hero"><b>#6</b></div>';
  assert.equal(C.patchChildren(root, short), 3); assert.equal(root.children.length, 1);
  const skeleton = doc.createElement('section'); skeleton.innerHTML = '<div class="sft-head">LOADING</div><div class="sft-sec"><div class="sft-strip sft-loading-strip"></div></div><div class="sft-sec"></div><div class="sft-sec"></div><div class="sft-sec"></div>';
  C.patchChildren(skeleton, build([2, 1])); assert.deepEqual(Array.from(skeleton.children).map((c) => c.className), ['sft-hero', 'sft-sec', 'sft-cols', 'sft-foot']);
  // the page wiring: view() builds the picture apart and patches it in, the strip's age ticks like the others, and the region is named for what it is once drawn
  const src = readFileSync(new URL('../dapp/starfish/tracker.js', import.meta.url), 'utf8'), view = src.slice(src.indexOf('function view(d)'), src.indexOf('function contractsList()'));
  assert.ok(!/root\.append/.test(view) && /if \(!drawn\) \{ root\.replaceChildren\(\)/.test(view) && /patchChildren\(root, next\)/.test(view) && /aria-label', 'Starfish tracker'/.test(view));
  assert.ok(/ageSpan\(r\.time, d\.now\); a\.className = 'dim'/.test(src));
});

test('a decoded block carries its volume into the row, and a landing shares no gas when its transaction lands another block', async () => {
  const pv1 = pubWords({ 10: 0n, 12: 1000n }), pv2 = pubWords({ 10: 0n, 12: 2000n });
  const L1 = { ...lists(2, 2, 1), deposits: dep(1, 10) + dep(3, 4), exits: exitRec(1, 6) }, L2 = lists(1, 0, 0);
  const p1 = C.decodePublished(pubLog(1, pv1, L1)), p2 = C.decodePublished(pubLog(2, pv2, L2));
  assert.deepEqual(p1.volume, { in: [10n, 0n, 4n, 0n], out: [6n, 0n, 0n, 0n] });
  const landed = [C.decodeLanded(landLog(1, pv1)), C.decodeLanded(landLog(2, pv2))], pub = new Map([[1, C.compact(p1)], [2, C.compact(p2)]]);
  assert.deepEqual(C.compact(p1).volume, p1.volume);
  const gas = new Map([[landed[0].tx, 1_234_567], [landed[1].tx, 999]]);
  let rows = await C.foldBlocks(landed, pub, new Map(), sha, gas);
  assert.equal(rows[0].gas, 1_234_567); assert.deepEqual(rows[0].vol.in, [10n, 0n, 4n, 0n]);
  assert.equal(rows[1].gas, 999);
  assert.equal((await C.foldBlocks(landed, pub, new Map(), sha)).every((r) => r.gas === null), true);   // no receipts read: no gas
  const shared = [{ ...landed[0], tx: '0xaa' }, { ...landed[1], tx: '0xaa' }];     // two blocks, one transaction
  rows = await C.foldBlocks(shared, pub, new Map(), sha, new Map([['0xaa', 5_000_000]]));
  assert.deepEqual(rows.map((r) => r.gas), [null, null]);
});

test('note inputs exclude deposit keys on both fresh and cached blocks', () => {
  const pv = pubWords({ 12: 1000n }), landed = C.decodeLanded(landLog(1, pv));
  for (const [keys, deposits, expected] of [[1, 1, 0], [3, 1, 2], [2, 0, 2]]) {
    const p = C.decodePublished(pubLog(1, pv, lists(keys, deposits, 0)));
    for (const block of [p, C.compact(p)]) {
      const r = C.blockRow(landed, block, 0, 1000);
      assert.equal(r.spends, expected);
      const tile = C.statTiles(C.statsOf([r]), {}).find((t) => t.key === 'spends');
      assert.equal(tile.label, 'note inputs');
      assert.equal(tile.value, String(expected));
    }
  }
  const bad = C.decodePublished(pubLog(1, pv, lists(1, 2, 0)));
  assert.throws(() => C.blockRow(landed, bad, 0, 1000), /invalid note input count/);
});

test('static tracker labels agree with the live strip and rendered metrics', () => {
  const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  assert.equal(html.split('<i>notes created</i>').length - 1, 2);
  assert.ok(html.includes('<span>to lander</span>'));
  assert.ok(html.includes('<i>note inputs</i>'));
  assert.doesNotMatch(html, /notes in the pool|leader tips|<i>spends<\/i>/);
});

test('demo lander records and amounts are included in exits', () => {
  for (const r of C.demoData(1_800_000_000, 41).rows) {
    assert.ok(r.fees <= r.exits);
    r.vol.fee.forEach((amount, i) => assert.ok(amount <= r.vol.out[i]));
  }
});

test('two exits to the lander stay in total payouts and the recipient subset', () => {
  const pv = pubWords({ 12: 1000n }), landed = C.decodeLanded(landLog(1, pv));
  const p = C.decodePublished(pubLog(1, pv, { ...lists(2, 0, 2), exits: exitRec(1, 7) + exitRec(1, 11) }));
  const r = C.blockRow(landed, C.compact(p), 0, 1000);
  assert.equal(r.exits, 2);
  assert.equal(r.vol.out[0], 18n);
  assert.equal(r.vol.fee[0], 18n);
  const cached = C.compact(p);
  const mixed = { ...landed, by: landed.by.replace('abc', 'AbC') };
  assert.notEqual(mixed.by, landed.by);
  assert.equal(C.blockRow(mixed, cached, 0, 1000).vol.fee[0], 18n);
  const partial = C.blockRow(landed, { ...cached, outs: cached.outs.slice(1) }, 0, 1000);
  assert.equal(partial.vol.out[0], 18n);
  assert.equal(C.flowRows(C.statsOf([partial]).volume, null)[0].fee, '--');
});

test('lander payments are a subset of all exit records even when another address is paid', async () => {
  const by = '0x' + w(0xabc).slice(24), other = (asset, amount) => w(asset) + w(amount) + w(0xf24a);
  const pv = pubWords({ 12: 1000n }), L = { ...lists(1, 0, 2), exits: exitRec(1, 19700) + other(1, 134000) };
  const p = C.decodePublished(pubLog(1, pv, L));
  assert.deepEqual(p.outs.map((o) => [o.asset, o.amount, o.to]), [[0, 19700n, by], [0, 134000n, '0x' + w(0xf24a).slice(24)]]);
  const [r] = await C.foldBlocks([C.decodeLanded(landLog(1, pv))], new Map([[1, C.compact(p)]]), new Map(), sha);
  assert.equal(r.exits, 2); assert.equal(r.fees, 1);
  assert.deepEqual(r.vol.out, [153700n, 0n, 0n, 0n]); assert.deepEqual(r.vol.fee, [19700n, 0n, 0n, 0n]);
  const s = C.statsOf([r]);
  assert.equal(s.exits, 2); assert.equal(s.fees, 1); assert.deepEqual(s.volume.fee, [19700n, 0n, 0n, 0n]);
  assert.deepEqual(C.flowRows(s.volume, null).map((x) => [x.out, x.fee]), [['0.0015', '0.0001'], ['0', '0'], ['0', '0'], ['0', '0']]);
  // a block kept from before this split (no recipients) still reads as it did
  const old = { ...C.compact(p) }; delete old.outs; old.outs = null;
  const [r0] = await C.foldBlocks([C.decodeLanded(landLog(1, pv))], new Map([[1, old]]), new Map(), sha);
  assert.equal(r0.exits, 2); assert.equal(r0.fees, 0);
  assert.equal(C.flowRows(C.statsOf([r, r0]).volume, null)[0].fee, '--');
});

test('median: odd, even, one, none, and numbers only', () => {
  assert.equal(C.median([5, 1, 3]), 3);
  assert.equal(C.median([4, 1, 3, 10]), 3.5);
  assert.equal(C.median([7]), 7);
  assert.equal(C.median([]), null);
  assert.equal(C.median([NaN, 2, undefined, 4]), 3);
});

test('statsOf with no blocks gives zero counts and null for everything that needs one', () => {
  for (const rows of [[], null, undefined]) {
    const s = C.statsOf(rows);
    assert.equal(s.blocks, 0); assert.equal(s.spends, 0); assert.equal(s.unread, 0);
    for (const k of ['spendsAvg', 'spendsMax', 'depositsAvg', 'exitsAvg', 'gapMedian', 'gapAvg', 'gasAvg', 'gasMax', 'gasPerSpend', 'lastTime']) assert.equal(s[k], null, k);
    assert.equal(s.gaps, 0); assert.equal(s.gasBlocks, 0);
    assert.deepEqual(s.volume, { in: [0n, 0n, 0n, 0n], out: [0n, 0n, 0n, 0n], fee: [0n, 0n, 0n, 0n] });
  }
});

test('statsOf with one block has per-block figures and no times between blocks', () => {
  const s = C.statsOf([row(1, 5000, { spends: 3, deposits: 2, exits: 1, forced: 1, gas: 1_500_000 })]);
  assert.equal(s.blocks, 1); assert.equal(s.spends, 3); assert.equal(s.spendsAvg, 3); assert.equal(s.spendsMax, 3); assert.equal(s.depositsAvg, 2); assert.equal(s.exitsAvg, 1); assert.equal(s.forced, 1);
  assert.equal(s.gaps, 0); assert.equal(s.gapMedian, null); assert.equal(s.gapAvg, null);
  assert.equal(s.gasBlocks, 1); assert.equal(s.gasAvg, 1_500_000); assert.equal(s.gasMax, 1_500_000); assert.equal(s.gasPerSpend, 500_000);
  assert.equal(s.lastTime, 5000);
});

test('statsOf with several blocks: totals, mean and max, gaps (median odd and even), gas, volume', () => {
  const rows = [
    row(1, 1000, { spends: 1, gas: 1_000_000, vol: { in: [5n, 0n, 0n, 0n], out: [0n, 0n, 0n, 0n] } }),
    row(2, 1600, { spends: 4, deposits: 3, exits: 1, gas: 1_300_000, vol: { in: [0n, 20n, 0n, 0n], out: [2n, 0n, 0n, 0n] } }),
    row(3, 3400, { spends: 7, deposits: 0, exits: 2, gas: 2_000_000, vol: { in: [1n, 0n, 0n, 0n], out: [0n, 9n, 0n, 0n] } }),
  ];
  const s = C.statsOf(rows);
  assert.equal(s.blocks, 3); assert.equal(s.spends, 12); assert.equal(s.deposits, 4); assert.equal(s.exits, 3);
  assert.equal(s.spendsAvg, 4); assert.equal(s.spendsMax, 7);
  assert.equal(s.gaps, 2); assert.equal(s.gapMedian, 1200); assert.equal(s.gapAvg, 1200);            // gaps 600 and 1800
  assert.equal(C.statsOf([...rows, row(4, 3500)]).gapMedian, 600);                                     // gaps 600, 1800, 100: odd, the middle one
  assert.equal(C.statsOf([...rows, row(4, 3500), row(5, 3900)]).gapMedian, 500);                       // gaps 600, 1800, 100, 400: even, the mean of the middle two (400 and 600)
  assert.equal(s.gasBlocks, 3); assert.equal(s.gasAvg, 4_300_000 / 3); assert.equal(s.gasMax, 2_000_000); assert.equal(s.gasPerSpend, 4_300_000 / 12);
  assert.deepEqual(s.volume.in, [6n, 20n, 0n, 0n]); assert.deepEqual(s.volume.out, [2n, 9n, 0n, 0n]);
  assert.equal(s.lastTime, 3400);
  assert.equal(C.statsOf(rows.slice().reverse()).gapMedian, 1200);                                     // row order does not matter
});

test('statsOf: unread and flagged blocks, missing fields, gaps that skip a height, bigint figures', () => {
  const s = C.statsOf([
    row(1, 1000), { height: 2, missing: true, time: null }, row(3, 1500, { spends: 4 }), { height: 4, mismatch: true, time: 1600 }, row(5, 1900),
  ]);
  assert.equal(s.blocks, 3); assert.equal(s.unread, 2); assert.equal(s.spends, 8);
  assert.equal(s.gaps, 2); assert.equal(s.gapMedian, 200);                    // 3 to 4 (100) and 4 to 5 (300) are consecutive and timed; 1 to 3 skips a height
  const lean = C.statsOf([{ height: 1 }, { height: 2, time: 90 }, { height: 3, time: 60 }, { height: 4, time: 'x', spends: 'x', gas: 0 }]);
  assert.equal(lean.blocks, 4); assert.equal(lean.spends, 0); assert.equal(lean.gaps, 0);             // a negative gap and a time that is not a number are left out
  assert.equal(lean.gasBlocks, 0); assert.equal(lean.gasPerSpend, null); assert.equal(lean.volume, null);   // no row carries a volume
  const b = C.statsOf([{ height: 1, time: 10, spends: 2n, deposits: 1n, gas: 300000n }, { height: 2, time: 40, spends: 4n, gas: '600000', vol: { in: [1n, 2n, 3n, 4n], out: [0n, 0n, 0n, 0n] } }]);
  assert.equal(b.spends, 6); assert.equal(b.gapMedian, 30); assert.equal(b.gasAvg, 450000); assert.equal(b.gasPerSpend, 150000); assert.deepEqual(b.volume.in, [1n, 2n, 3n, 4n]);
  assert.equal(C.statsOf([row(1, 10, { spends: 0, gas: 800 })]).gasPerSpend, null);                    // gas but no spend: no per-spend figure
});

test('text: durations, counts, means', () => {
  assert.equal(C.durText(0), '0s'); assert.equal(C.durText(59), '59s'); assert.equal(C.durText(60), '1m'); assert.equal(C.durText(942), '15m 42s');
  assert.equal(C.durText(3600), '1h'); assert.equal(C.durText(5400), '1h 30m'); assert.equal(C.durText(3 * 86400 + 7200), '3d 2h');
  assert.equal(C.durText(-5), '0s'); assert.equal(C.durText(null), '-'); assert.equal(C.durText(NaN), '-'); assert.equal(C.durText(119.6), '2m');
  assert.equal(C.fmtCount(1234567), '1,234,567'); assert.equal(C.fmtCount(2.6), '3'); assert.equal(C.fmtCount(undefined), '-'); assert.equal(C.fmtCount(7n), '7');
  assert.equal(C.fmtMean(4), '4'); assert.equal(C.fmtMean(4.25), '4.3'); assert.equal(C.fmtMean(1234.56), '1,234.6'); assert.equal(C.fmtMean(null), '-'); assert.equal(C.fmtMean(NaN), '-');
});

test('statTiles: 0 blocks shows dashes, 1 block shows the proof legs where a gap needs two, several blocks real figures; no NaN anywhere', () => {
  const by = (t) => Object.fromEntries(t.map((x) => [x.key, x]));
  const ctx0 = { height: 0, queued: 2, queueDone: 0 };
  const t0 = C.statTiles(C.statsOf([]), ctx0), z = by(t0);
  assert.equal(t0.length, 8); assert.ok(clean(t0));
  assert.equal(z.blocks.value, '0'); assert.equal(z.blocks.since, null); assert.equal(z.spends.value, '0'); assert.equal(z.spends.sub, '');
  for (const k of ['gas', 'gasSpend', 'proofs']) { assert.equal(z[k].value, '--', k); assert.ok(z[k].dim); }
  assert.equal(z.legs.value, '2 of 2'); assert.equal(z.legs.sub, 'hash-based and SP1');
  assert.ok(clean(C.statTiles(C.statsOf([]))));

  const one = C.statsOf([row(1, 5000, { spends: 3, gas: 1_500_000 })]), t1 = C.statTiles(one, { height: 1, queued: 0, queueDone: 0, lastLanded: 5000 }), o = by(t1);
  assert.ok(clean(t1));
  assert.equal(o.blocks.value, '1'); assert.equal(o.blocks.since, 5000); assert.equal(o.blocks.sub, 'last block ');
  assert.equal(o.spends.value, '3'); assert.equal(o.spends.sub, '');
  assert.equal(o.legs.value, '2 of 2'); assert.equal(o.proofs.value, '2'); assert.equal(o.proofs.sub, ''); assert.ok(!o.legs.dim);
  assert.equal(o.gas.value, '1,500,000'); assert.equal(o.gas.sub, ''); assert.equal(o.gasSpend.value, '500,000'); assert.equal(o.gasSpend.sub, '');
  const noGas = by(C.statTiles(C.statsOf([row(1, 5000, { gas: null })]), {}));
  assert.equal(noGas.gas.value, 'n/a'); assert.equal(noGas.gasSpend.value, 'n/a'); assert.ok(clean(Object.values(noGas)));

  const many = C.statsOf([row(1, 1000, { spends: 1 }), row(2, 1900, { spends: 5, deposits: 2 }), row(3, 3100, { spends: 3, exits: 1 })]);
  const t3 = C.statTiles(many, { height: 3, queued: 9, queueDone: 4, lastLanded: 3100 }), m = by(t3);
  assert.ok(clean(t3));
  assert.equal(m.blocks.value, '3'); assert.equal(m.spends.value, '9'); assert.equal(m.spends.sub, '');
  assert.equal(m.deposits.value, '4'); assert.equal(m.deposits.sub, ''); assert.equal(m.exits.sub, '');
  assert.equal(m.gap.value, '17m 30s'); assert.equal(m.gap.sub, ''); assert.equal(m.gap.label, 'median time between blocks');                 // gaps 900 and 1200
  assert.equal(m.proofs.value, '6'); assert.equal(m.proofs.sub, '');       // two verifiers per landed block
  assert.equal(by(C.statTiles(many, { height: 40 })).blocks.value, '40');                              // the chain's own count when more blocks landed than were read
});

test('fmtAmt: short figures, never a positive amount shown as 0', () => {
  assert.equal(C.fmtAmt(0n), '0'); assert.equal(C.fmtAmt(-5n), '0'); assert.equal(C.fmtAmt(undefined), '0'); assert.equal(C.fmtAmt('x'), '0');
  assert.equal(C.fmtAmt(1n), '<0.0001'); assert.equal(C.fmtAmt(9999n), '<0.0001'); assert.equal(C.fmtAmt(10000n), '0.0001');
  assert.equal(C.fmtAmt(386240000n), '3.8624'); assert.equal(C.fmtAmt(1233333333n), '12.33'); assert.equal(C.fmtAmt(3729639830000n), '37,296');
  assert.equal(C.fmtAmt(99999999999n), '999.99'); assert.equal(C.fmtAmt(100000000000n), '1,000');
});

test('flowRows and pendingText: deposited, exited and waiting per asset', () => {
  const v = { in: [5n * 10n ** 8n, 0n, 0n, 0n], out: [0n, 2500n * 10n ** 8n, 0n, 0n] };
  const r = C.flowRows(v, [10n ** 7n, 0n, 0n, 3n * 10n ** 8n]);
  assert.deepEqual(r.map((x) => x.name), ['ETH', 'TAC', 'DAI', 'wstETH']);
  assert.deepEqual([r[0].dep, r[0].out, r[0].wait, r[0].live], ['5', '0', '0.1', true]);
  assert.deepEqual([r[1].dep, r[1].out, r[1].wait], ['0', '2,500', '0']);
  assert.equal(r[2].live, false); assert.equal(r[3].wait, '3');
  assert.deepEqual(C.flowRows(null, null).map((x) => [x.dep, x.out, x.wait]), Array(4).fill(['--', '--', '--']));
  assert.equal(C.pendingText(null), null); assert.equal(C.pendingText([null, null, null, null]), null); assert.equal(C.pendingText([0n, 0n, 0n, 0n]), 'none');
  assert.equal(C.pendingText([4n * 10n ** 7n, 1500n * 10n ** 8n, 0n, null]), '0.4 ETH, 1,500 TAC'); assert.equal(C.pendingText([1n, 0n, 0n, 0n]), '<0.0001 ETH');
});

test('demo data takes a block count (0, 1, several) and its stats and tiles come out clean', () => {
  for (const n of [0, 1, 2, 7, 41]) {
    const d = C.demoData(1_800_000_000, n);
    assert.equal(d.height, n); assert.equal(d.rows.length, n); assert.ok(d.rows.every((r) => r.demo && r.vol && r.gas > 0));
    const s = C.statsOf(d.rows), t = C.statTiles(s, { height: d.height, queued: d.queued, queueDone: d.queueDone, lastLanded: d.lastLanded });
    assert.equal(s.blocks, n); assert.ok(clean(t), 'blocks=' + n); assert.equal(d.assets.length, 4);
    assert.equal(s.gaps, Math.max(0, n - 1)); assert.ok(d.queued >= d.queueDone);
    if (n) assert.ok(d.assets.every((a) => a.inChain >= 0n));
    else assert.ok(d.assets.every((a) => a.inChain === 0n) && C.pendingText(d.assets.map((a) => a.pending)) !== 'none');
  }
  const d = C.demoData(1_800_000_000, 41), v = C.statsOf(d.rows).volume;
  assert.ok(v.in.every((x) => x > 0n) && v.out.some((x) => x > 0n));    // a mix of assets
  assert.equal(C.demoData(1_800_000_000).height, 41);
  assert.equal(C.totals(d.rows).spends, C.statsOf(d.rows).spends);
});

test('the page never calls a landing chain slow or stalled: a long gap is just LIVE', () => {
  assert.equal(C.shownState('slow'), 'ok');
  assert.equal(C.shownState('ok'), 'ok');
  assert.equal(C.shownState('stalled'), 'ok');
  assert.equal(C.pillState({ state: 'slow', age: 4000 }), 'ok');
  assert.equal(C.pillState({ state: 'stalled', age: 9000 }), 'ok');
  assert.equal(C.pillState({ state: 'idle', age: null }), 'soon');
  assert.equal(C.pillState(null), 'soon');
  for (const t of [...Object.values(C.BADGE_TEXT), ...Object.values(C.PILL_TEXT)]) assert.ok(!/slow|stall|fail|down/i.test(t), t);
  // the user-visible source says none of it either: no SLOW/Slow/STALLED word in the page, its script or its labels
  for (const f of ['index.html', 'tracker.js']) {
    const src = readFileSync(new URL('../dapp/starfish/' + f, import.meta.url), 'utf8');
    assert.ok(!/'(SLOW|Slow|STALLED|Stalled)'/.test(src), f);
    assert.ok(!/>(SLOW|Slow|STALLED|Stalled)</.test(src), f);
  }
});

test('deposit yield: how far a share has risen from 1, from the pool and share counts, never a projection', () => {
  // the live pilot after block 1: ETH pool 257,465 units behind 257,336 shares (1 unit = 1e-8)
  const t = C.yieldTiles([{ pool: 257465n, shares: 257336n }, { pool: 0n, shares: 0n }, {}, null]);
  assert.equal(t.length, 4);
  assert.deepEqual(t.map((x) => x.key), ['yield-ETH', 'yield-TAC', 'yield-DAI', 'yield-wstETH']);
  assert.equal(t[0].value, '+0.036%');
  assert.equal(t[0].sub, '1 share = 1.000361 ETH');
  assert.equal(t[0].dim, false);
  assert.ok(t[0].gain > 0.0360 && t[0].gain < 0.0362);
  for (const x of t.slice(1)) { assert.equal(x.value, '--'); assert.equal(x.dim, true); assert.equal(x.sub, 'starts with the first deposit'); }
  // a pool that has not earned yet reads 0%, and a share is never worth less than 1
  const z = C.yieldTiles([{ pool: 10n ** 8n, shares: 10n ** 8n }])[0];
  assert.equal(z.value, '0%'); assert.equal(z.dim, true);
  // a bigger rise shows more digits to the left, never a rounded-up promise
  assert.equal(C.yieldTiles([{ pool: 102n * 10n ** 6n, shares: 10n ** 8n }])[0].value, '+2.00%');
  assert.equal(C.yieldTiles([{ pool: 10n ** 8n + 5n, shares: 10n ** 8n }, , , ])[0].value, '<0.0001%');
  // no assets read (the chain is not live): four quiet tiles, nothing invented
  assert.ok(C.yieldTiles(undefined).every((x) => x.value === '--'));
  assert.ok(clean(C.yieldTiles([{ pool: 257465n, shares: 257336n }])));
  // the demo data draws a yield on every asset
  const d = C.demoData(1_700_000_000, 5);
  assert.ok(C.yieldTiles(d.assets).every((x) => /^\+/.test(x.value)));
});

test('the proof notes keep each claim to its own proof: hash-based core, SP1 as the second, both required, notes that can move on', () => {
  const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  const pillars = html.match(/<section class="how"[\s\S]*?<\/section>/)[0];      // the cards: one claim each, beside its glyph clip
  assert.ok(/Every block is proved with hash-based STARKs: no elliptic curves and no known quantum attack/.test(pillars));
  assert.ok(/Memos pair ML-KEM-768 with secp256k1, so recording one today to decrypt later takes breaking both/.test(pillars));
  assert.ok(/SP1 proves every block a second time, on a different zkVM, and both proofs must verify on Ethereum before it lands/.test(pillars));
  assert.ok(/A quantum computer that breaks SP1's elliptic-curve proof still faces the hash-based one/.test(pillars));
  assert.ok(/<h2>Regenerative by design<\/h2>/.test(pillars));
  assert.ok(/A chain can retire to a successor with new cryptography, the way a starfish regrows an arm\. Notes move across in one private spend, exits stay open, and history stays on Ethereum/.test(pillars));
  assert.ok(/Post an exit straight to Ethereum with an ETH escrow for the leader, and once it is due blocks must take it in order, unless nothing has landed for a week\. If a chain ever stops, anyone can open the exodus and each note withdraws on its own/.test(pillars));
  assert.ok(!/exit in and walk out/.test(html));
  assert.ok(!/hash functions alone/.test(html));
  // the notes are static markup, drawn with the first paint, not by the tracker script
  assert.equal((pillars.match(/<article /g) || []).length, 7);
  assert.ok(!/sft-how|function how\(/.test(readFileSync(new URL('../dapp/starfish/tracker.js', import.meta.url), 'utf8')));
});

// The one-file app's pin (build/tacit-v2-dapp/dist/IPFS, written by pin.sh): the docs may link exactly that gateway address, and the download test holds the
// docs page to the same record.
const appPin = (() => { try { return /^url (https:\/\/\S+)$/m.exec(readFileSync(new URL('../build/tacit-v2-dapp/dist/IPFS', import.meta.url), 'utf8'))?.[1] || null; } catch { return null; } })();
// Pin the beta source tags, independent review links and both manifests in docs/REPRODUCE-BETA.md.
const betaSources = new Set([
  'https://github.com/z0r0z/Ziren/tree/starfish-beta',
  'https://github.com/z0r0z/OPSuccinct/tree/starfish-beta',
  'https://github.com/z0r0z/starfish-beta/',
  'https://github.com/z0r0z/starfish-beta/tree/main/review/jadeward',
  'https://github.com/z0r0z/starfish-beta/blob/main/review/jadeward/JadeWard-Tacit-Starfish-Review-Summary.pdf',
  'https://github.com/z0r0z/starfish-beta/blob/main/review/jadeward/JadeWard-Tacit-Starfish-Beta-Pre-Deploy-Review.pdf',
  'https://ipfs.filebase.io/ipfs/QmfXiT2RvidmuWrZ72y2889TpwuZF6AR6WMTKpHnv75rkr',
  'https://ipfs.filebase.io/ipfs/QmT8ssU2XujQyWkF6h4GbdqT1ZwyBxQgN1B22xDTGRQ682',
  ...(appPin ? [appPin] : []),
  'https://tacit.wei.limo/',      // the app file as the page `tacit.wei` names serves it: compared with SHA256SUMS on 2027-01-02, the same bytes
]);

function allowedDocsLink(href) {
  return betaSources.has(href) ||
    /^(\/(?!\/)|https:\/\/(github\.com\/z0r0z\/tacit|tacit\.finance)\/|https:\/\/etherscan\.io\/address\/0x[0-9a-fA-F]{40}#code$|https:\/\/repo\.sourcify\.dev\/1\/0x[0-9a-fA-F]{40}$)/.test(href);
}

test('the docs allow only the exact beta sources, review links and IPFS manifests', () => {
  for (const url of betaSources) {
    assert.ok(allowedDocsLink(url));
    for (const suffix of ['-other', '/extra', '?other']) assert.ok(!allowedDocsLink(url + suffix), url + suffix);
  }
  for (const href of [
    'https://github.com/z0r0z/starfish-beta/tree/main/review/other',
    'https://github.com/z0r0z/starfish-beta/blob/main/review/jadeward/other.pdf',
    'https://github.com/other/starfish-beta/',
    'https://ipfs.filebase.io/ipfs/QmT8ssU2XujQyWkF6h4GbdqT1ZwyBxQgN1B22xDTGRQ683',
    'https://github.com/other/Ziren/tree/starfish-beta',
    'https://github.com/z0r0z/OPSuccinct/tree/main',
    'https://ipfs.filebase.io/ipfs/QmfXiT2RvidmuWrZ72y2889TpwuZF6AR6WMTKpHnv75rkx',
    'https://example.org/', '//example.org/',
  ]) {
    assert.ok(!allowedDocsLink(href), href);
  }
});

test('the docs page names the deployed chain and keeps to what the contracts do', async () => {
  const { TRACKER } = await import('../dapp/starfish/tracker-config.js');
  const docs = readFileSync(new URL('../dapp/starfish/docs/index.html', import.meta.url), 'utf8');
  assert.ok(docs.includes(TRACKER.chain) && docs.includes(String(TRACKER.startBlock)));
  for (const t of ['hash-based STARK proof', 'harvest-now-decrypt-later', 'ML-KEM-768 with secp256k1', 'retire once to a successor', 'exits charge 10 bps', '1,152 bytes']) assert.ok(docs.includes(t), t);
  // every page of the product speaks as the live chain it is: no waiting words, no pre-launch tag
  const page = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  for (const [name, text] of [['tracker page', page], ['docs page', docs]]) assert.ok(!/stalled|\bslow\b|pre-launch|not finished|Do not treat/i.test(text), name);
  for (const m of docs.matchAll(/href="([^"#][^"]*)"/g)) assert.ok(allowedDocsLink(m[1]), m[1]);
  // every deployed contract in the docs is the one the tracker names, with both links
  for (const c of TRACKER.contracts) { assert.ok(docs.includes(`https://etherscan.io/address/${c.addr}#code`), c.name); assert.ok(docs.includes(`https://repo.sourcify.dev/1/${c.addr}`), c.name); }
});

test('the hero copy is short and says only what the contracts do', () => {
  const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  const h1 = html.match(/<h1[^>]*aria-label="([^"]*)"/)[1], root = html.match(/<p class="root">(.*?)<\/p>/)[1];
  assert.equal(h1, 'Tacit v2, Starfish');
  assert.equal(html.match(/<p class="tag">(.*?)<\/p>/)[1].replace(/<[^>]+>/g, ''), 'Your money, private. And never idle.');
  assert.equal(root, 'Deposit ETH, TAC, DAI or wstETH. Send privately, withdraw to any address, and earn from every spend on the chain.');
  const desc = html.match(/<meta name="description" content="([^"]*)"/)[1], og = html.match(/<meta property="og:description" content="([^"]*)"/)[1];
  assert.equal(desc, og);
  assert.ok(desc.startsWith('Tacit Starfish is private, yield-bearing DeFi on Ethereum'));
  assert.ok(!/separate chains/.test(html));
});

test('the light over the name blinks by opacity alone, its glow a layer of its own, so a tab left open does not redraw 60 times a second', () => {
  const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  for (const name of ['sf-blink', 'sf-glow']) {
    const m = html.match(new RegExp(`@keyframes ${name} \\{((?:[^{}]|\\{[^{}]*\\})*)\\}`));
    assert.ok(m, `${name} keyframes are there`);
    const props = [...new Set([...m[1].matchAll(/([a-z-]+)\s*:/g)].map((x) => x[1]))];
    assert.deepEqual(props, ['opacity'], `${name} changes ${props.join(', ')}`);    // a box-shadow that changes is painted on the page's thread every frame
  }
  assert.match(html, /\.signal\[data-state="ok"\] \.blink::after \{[^}]*box-shadow: 0 0 8px var\(--kem\)[^}]*animation: sf-glow /);
  assert.match(html, /\.signal \.blink, \.signal \.blink::after \{ animation: none !important; \}/);   // reduced motion: still, glow and all
});

// The page's own tracker.js, run in jsdom against a kept store, with the private route left where no node can find it: the first read fails, as it does for a visitor whose route and nodes are both down.
// `opts.rpc(method, params)` stands in for the route's reader (every call the page makes goes to it); `opts.io(observer, element)` is told of each element the page watches for
// nearness and may call `observer.cb` to say it is on the screen (none: a browser without IntersectionObserver, which reads at once); `opts.views`: how many pictures to wait for.
async function bootTracker(kept, opts = {}) {
  const { JSDOM } = await import('./_jsdom.mjs');
  const dir = new URL('../dapp/starfish/', import.meta.url);
  let src = readFileSync(new URL('tracker.js', dir), 'utf8');
  for (const f of ['tracker-config', 'tracker-core', 'tracker-store']) src = src.replace(new RegExp(`'/starfish/${f}\\.js\\?cb=[0-9a-f]+'`), `'${new URL(f + '.js', dir).href}'`);
  assert.ok(!/from '\/starfish\//.test(src), 'the three sibling imports point at the files');
  if (opts.rpc) {
    const n = src.length;
    src = src.replace(/import\('\/private-route\.js\?cb=[0-9a-f]+'\)/, 'Promise.resolve({ walletRpcFetch: () => null })').replace(/import\('\/json-rpc\.js\?cb=[0-9a-f]+'\)/, 'Promise.resolve({ jsonRpc: () => globalThis.__sftRpc })');
    assert.notEqual(src.length, n, 'the reader\'s two modules are stood in for');
    globalThis.__sftRpc = async (method, params) => opts.rpc(method, params);
  }
  const tmp = mkdtempSync(join(tmpdir(), 'sft-')), file = join(tmp, 'tracker.mjs');
  // the page keeps its own document and timers: what it still draws when the test has seen enough does not reach for a global that is gone, and it starts nothing more
  writeFileSync(file, 'const { document, setTimeout, setInterval, Event } = globalThis.__sftPage;\n' + src);
  const dom = new JSDOM('<!doctype html><html><head></head><body><section id="sf-live"></section><section id="sf-tracker" class="sft sft-loading" aria-busy="true"></section></body></html>', { url: 'https://tacit.finance/starfish/' });
  const mem = new Map(kept ? [['sft:v2:' + (await import('../dapp/starfish/tracker-config.js')).TRACKER.chain, kept]] : []);
  const was = {}, set = (k, v) => { was[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  if (opts.shown) Object.defineProperty(dom.window.document, 'hidden', { value: false, configurable: true });      // (jsdom's page is a hidden tab, where the rounds are a minute apart)
  set('document', dom.window.document); set('location', dom.window.location); set('Event', dom.window.Event);
  if (opts.io) set('IntersectionObserver', class { constructor(cb, o) { this.cb = cb; this.o = o || {}; } observe(e) { opts.io(this, e); } disconnect() {} });
  set('localStorage', { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => { mem.set(k, String(v)); opts.saved?.(String(v)); }, removeItem: (k) => mem.delete(k) });
  const realInterval = globalThis.setInterval, realTimeout = globalThis.setTimeout;
  let over = false;
  const loose = (start) => (...a) => { if (over) return null; const t = start(...a); t.unref?.(); return t; };      // the page's timers must not hold the test's process open
  globalThis.setInterval = loose(realInterval); globalThis.setTimeout = loose(realTimeout);
  globalThis.__sftPage = { document: dom.window.document, setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval, Event: dom.window.Event };
  const root = dom.window.document.getElementById('sf-tracker'), views = [];
  root.addEventListener('sf-view', () => views.push({ height: root.dataset.height, landed: root.dataset.landed, notes: root.dataset.notes }));      // the dataset is set before the event, the drawing after it
  try {
    await import(pathToFileURL(file).href);
    for (let i = 0; i < 80 && views.length < (opts.views || 2); i++) await new Promise((r) => realTimeout(r, 50));
    return { views, root };
  } finally {
    over = true;
    delete globalThis.__sftRpc; delete globalThis.__sftPage;
    globalThis.setInterval = realInterval; globalThis.setTimeout = realTimeout;
    for (const k of Object.keys(was)) { if (was[k]) Object.defineProperty(globalThis, k, was[k]); else delete globalThis[k]; }
    rmSync(tmp, { recursive: true, force: true });
  }
}

// What a browser that has seen the chain keeps: five landed blocks and the last picture (tracker-store.js's localStorage shape).
async function keptPicture({ caps } = {}) {
  const { TRACKER } = await import('../dapp/starfish/tracker-config.js');
  const S = { landed: new Map(), published: new Map(), times: new Map(), gas: new Map() };
  for (let h = 1; h <= 5; h++) {
    const words = Array.from({ length: 18 }, () => 0n); words[12] = BigInt(1_765_000_000 + h * 3000);
    const pv = words.map((x) => w(x)).join(''), tx = '0x' + w(h + 1000), block = TRACKER.startBlock + h * 300;
    S.landed.set(h, { height: h, state: '0x' + w(1), noteRoot: '0x' + w(2), by: '0x' + w(0xabc).slice(24), words: '0x' + (await sha(pv)), tx, block });
    S.published.set(h, { height: h, publicValues: pv, counts: { spends: 2, notes: 4, deposits: 1, exits: 0 }, volume: { in: [10n ** 8n, 0n, 0n, 0n], out: [0n, 0n, 0n, 0n] }, outs: [], tx, block });
    S.times.set(block, 1_765_000_000 + h * 3000); S.gas.set(tx, 20_500_000);
  }
  const state = { atBlock: TRACKER.startBlock + 2000, chainAddr: TRACKER.chain, height: 5, lastLanded: 1_765_015_000, window: 1200, queued: 0, queueDone: 0, disabled: 0, frozen: false, successor: '0x' + '0'.repeat(40), dropping: false,
    legs: [{ index: 0, address: '0xaa', name: 'Ziren', enabled: true }, { index: 1, address: '0xbb', name: 'SP1', enabled: true }],
    assets: C.ASSETS.map((name, i) => ({ name, inChain: 10n ** 8n, cap: caps ? caps[i] : 10n ** 9n, pool: 10n ** 8n, shares: 10n ** 8n, pending: 0n })), tacPot: null };
  return { json: K.toJson(K.toLocal(S, TRACKER.startBlock, TRACKER.startBlock + 1500, state)), state };
}

test('a first read that fails leaves the picture the page drew from its store, and what the header light follows, with a note that it is reconnecting', async () => {
  const { json, state } = await keptPicture();
  const { views, root } = await bootTracker(json);
  assert.ok(views.length >= 2, `the kept picture, then what the failed read draws (${views.length} views)`);
  assert.equal(views[0].height, '5', 'the kept picture is drawn at once');
  const after = views[1];
  assert.equal(after.height, '5', 'the failed read leaves the height the header light and the strip follow');
  assert.equal(after.landed, String(state.lastLanded));
  assert.equal(after.notes, views[0].notes);
  assert.match(root.textContent, /reconnecting to Ethereum/);      // what the page shows once that second view is drawn
  assert.match(root.textContent, /latest block/);
  assert.doesNotMatch(root.textContent, /PILOT OPENS SOON|RECONNECTING/);
});

test('the cached tracker labels inputs and the recipient subset without claiming exact tips', async () => {
  const { json } = await keptPicture();
  const { root } = await bootTracker(json);
  assert.match(root.textContent, /1 note input\b/);
  assert.doesNotMatch(root.textContent, /leader tips|2 spends/);
  assert.equal(root.querySelectorAll('[data-k="to lander"]').length, 4);
});

// Multicall3's answer to `aggregate3`: (bool success, bytes returnData)[], each answer one word.
const aggAnswer = (datas) => {      // (each answer one word or more)
  let off = datas.length * 32, heads = '';
  for (const d of datas) { heads += w(off); off += 96 + d.length / 2; }
  return '0x' + w(0x20) + w(datas.length) + heads + datas.map((d) => w(1) + w(0x40) + w(d.length / 2) + d).join('');
};

test('a first visit with the tracker far from the screen reads the two headline figures in one call, and no history', async () => {
  // nothing kept, and the tracker and the live strip are both off the screen: the page's "live" mark and its strip read the height and the last landing from the
  // tracker's element, so they are read at once, and the history (and the placeholder's shimmer) wait until the reader comes near
  const asked = [];
  const { views, root } = await bootTracker(null, { views: 1, io: () => {}, rpc: (method, params) => {
    asked.push(method);
    assert.equal(method, 'eth_call');
    assert.equal(params[0].to, C.MULTICALL3);
    assert.equal(params[1], 'latest');
    assert.equal(params[0].data, C.encodeAggregate3([C.SIG.height, C.SIG.lastLanded].map((sig) => ({ to: (TRACKER_CHAIN), data: C.callData(sig) }))));
    return aggAnswer([w(395), w(1_798_099_511)]);
  } });
  assert.deepEqual(asked, ['eth_call']);
  assert.deepEqual(views, [{ height: '395', landed: '1798099511', notes: undefined }]);
  assert.equal(root.classList.contains('sft-near'), false);
  assert.equal(root.getAttribute('aria-busy'), 'true', 'the tracker itself is still its placeholder');
  const css = readFileSync(new URL('../dapp/starfish/tracker.css', import.meta.url), 'utf8');
  assert.match(css, /\.sft-loading:not\(\.sft-near\) :is\(\.sft-skeleton, \.sft-loading-block, \.sft-loading-mark\) \{ animation-play-state: paused; \}/);
});

test('a returning visitor who stays above the tracker sees the chain as it is now, not as the last visit left it', async () => {
  // the browser kept the picture of the last visit (height 5): it is drawn at once, and the whole read waits until the tracker is near. The two headline figures are
  // read meanwhile, so the page's strip and "live" mark do not stand hours behind the chain; the note count, counted at the old height, is left out until the whole read
  const { json, state } = await keptPicture();
  const asked = [];
  const { views, root } = await bootTracker(json, { views: 2, io: () => {}, rpc: (method, params) => {
    asked.push(method);
    assert.equal(method, 'eth_call');
    assert.equal(params[1], 'latest');
    return aggAnswer([w(9), w(state.lastLanded + 11_520)]);
  } });
  assert.equal(views[0].height, '5', 'the kept picture is drawn at once');
  assert.ok(views[0].notes, 'with the notes it counted');
  assert.deepEqual(views[1], { height: '9', landed: String(state.lastLanded + 11_520), notes: '' });
  assert.deepEqual(asked, ['eth_call'], 'one small call, and no history');
  assert.equal(root.classList.contains('sft-near'), false);
  assert.match(root.textContent, /latest block/, 'the kept picture stays drawn in the tracker itself');
});

test('the headline figures never take the page back, and say nothing twice', () => {
  const shown = { height: '464', landed: '1798378043', notes: '1726' };
  assert.deepEqual(C.headlineOver(shown, { height: 470, landed: 1798389563 }), { height: '470', landed: '1798389563', notes: '' });
  assert.equal(C.headlineOver(shown, { height: 464, landed: 1798378043 }), null, 'the same figures');
  assert.equal(C.headlineOver(shown, { height: 463, landed: 1798370000 }), null, 'a node that is behind');
  assert.equal(C.headlineOver(shown, { height: 0, landed: 0 }), null, 'no block yet');
  assert.equal(C.headlineOver(shown, null), null);
  // nothing shown yet (a first visit): what the chain says
  assert.deepEqual(C.headlineOver({}, { height: 395, landed: 1798099511 }), { height: '395', landed: '1798099511' });
  assert.deepEqual(C.headlineOver({ height: '', landed: '' }, { height: 1, landed: 0 }), { height: '1', landed: '' });
  // the same height with a landing time the element lacked keeps the note count
  assert.deepEqual(C.headlineOver({ height: '464', landed: '', notes: '1726' }, { height: 464, landed: 1798378043 }), { height: '464', landed: '1798378043' });
});

test('the whole read waits for the tracker itself to be near, and then needs no headline first', async () => {
  // only the tracker is watched, from 600px off: the live strip coming on the screen starts nothing (the history read landed in the middle of the story's scroll)
  const asked = [], watched = [];
  const { views, root } = await bootTracker(null, { views: 1, rpc: (method) => { asked.push(method); throw new Error('no node'); },
    io: (observer, e) => { watched.push([e.id, observer.o.rootMargin || '']); if (e.id === 'sf-tracker') queueMicrotask(() => observer.cb([{ isIntersecting: true }])); } });
  assert.deepEqual(watched, [['sf-tracker', '600px 0px']]);
  assert.equal(root.classList.contains('sft-near'), true);      // from here the placeholder moves, and the strip shows the note count's place
  assert.equal(asked[0], 'eth_blockNumber', 'the round of whole reads began');
  assert.ok(!asked.includes('eth_call'), 'and the headline call was not sent beside it');
  assert.equal(views.length, 1);
});

test('a first visit draws the newest blocks from the newest range alone, then reads the whole history, and keeps nothing of a scan that is not whole', async () => {
  const { TRACKER } = await import('../dapp/starfish/tracker-config.js');
  const H = 60, head = TRACKER.startBlock + 60_000, chain = TRACKER.chain.toLowerCase(), pvOf = (h) => pubWords({ 12: BigInt(1_798_000_000 + h * 1000) });
  const at = (h) => TRACKER.startBlock + h * 990, hx = (n) => '0x' + n.toString(16), L = lists(2, 1, 0);
  const run = async (heights) => {
    const ranges = [], saved = [], events = [];
    const inRange = (f) => heights.filter((h) => at(h) >= Number(f.fromBlock) && at(h) <= Number(f.toBlock));
    const { root } = await bootTracker(null, { views: 2, shown: true, saved: (v) => { saved.push(JSON.parse(v).landed.length); events.push('save'); }, rpc: async (method, params) => {
      if (method === 'eth_blockNumber') { events.push('round'); return hx(head); }
      if (method === 'eth_getCode') return '0x60';
      if (method === 'eth_getLogs') { ranges.push(Number(params[0].fromBlock) - TRACKER.startBlock); return inRange(params[0]).map((h) => landLog(h, pvOf(h), hx(at(h)))); }
      if (method === 'eth_getTransactionReceipt') { const h = Number(BigInt(params[0])) - 1000; return { gasUsed: '0x10', logs: [{ ...pubLog(h, pvOf(h), L, hx(at(h))), address: chain, blockTimestamp: hx(1_798_000_000 + h * 1000) }] }; }
      if (method === 'eth_call') {
        const legs = Object.keys(TRACKER.legs).length;
        return aggAnswer([w(H), w(1_798_060_000), w(0), w(0), w(0), w(0), w(0), w(0), w(5), ...C.ASSETS.flatMap(() => [w(1), w(1) + w(1), w(0)]), w(3600), w(legs), ...Array.from({ length: legs }, (_, i) => w(i + 1))].slice(0, Number(BigInt('0x' + params[0].data.slice(74, 138)))));      // (as many as were asked for: what never changes is asked once)
      }
      throw new Error(method);
    } });
    return { ranges, saved, events, root };
  };
  const all = Array.from({ length: H }, (_, i) => i + 1), a = await run(all);
  assert.deepEqual(a.ranges.slice(0, 2), [41_001, 50_501], 'the newest 19,000 blocks alone, first');
  assert.deepEqual(a.ranges.slice(2, 9), [0, 9_500, 19_000, 28_500, 38_000, 47_500, 57_000], 'then every range, from the start');
  assert.deepEqual(a.events.slice(0, 3), ['round', 'round', 'save'], 'the first round keeps nothing');
  assert.equal(a.saved[0], H, 'and what is kept is the whole scan');
  assert.match(a.root.textContent, /of 60 blocks read/);
  // too few landings in the newest range to fill the strip: the rest is read in the same round, and the scan is whole
  const b = await run(all.filter((h) => h < 41 || h > 55));
  assert.deepEqual(b.ranges.slice(0, 7), [41_001, 50_501, 0, 9_500, 19_000, 28_500, 38_000]);
  assert.equal(b.events[1], 'save');
});

// A chain of `H` blocks, one every 990 Ethereum blocks, as a node answers for it. `over(method, params, next)` can stand in front of it.
async function chainOf(H, over = (m, p, next) => next(m, p)) {
  const { TRACKER } = await import('../dapp/starfish/tracker-config.js');
  const head = TRACKER.startBlock + (H + 1) * 990, hx = (n) => '0x' + n.toString(16), L = lists(2, 1, 0), pvOf = (h) => pubWords({ 12: BigInt(1_798_000_000 + h * 1000) }), at = (h) => TRACKER.startBlock + h * 990;
  const all = Array.from({ length: H }, (_, i) => i + 1), ranges = [], legs = Object.keys(TRACKER.legs).length;
  const node = async (method, params) => {
    if (method === 'eth_blockNumber') return hx(head);
    if (method === 'eth_getCode') return '0x60';
    if (method === 'eth_getLogs') { const a = Number(params[0].fromBlock), b = Number(params[0].toBlock); ranges.push([a - TRACKER.startBlock, b - a + 1]); return all.filter((h) => at(h) >= a && at(h) <= b).map((h) => landLog(h, pvOf(h), hx(at(h)))); }
    if (method === 'eth_getTransactionReceipt') { const h = Number(BigInt(params[0])) - 1000; return { gasUsed: '0x10', logs: [{ ...pubLog(h, pvOf(h), L, hx(at(h))), address: TRACKER.chain, blockTimestamp: hx(1_798_000_000 + h * 1000) }] }; }
    if (method === 'eth_call') return aggAnswer([w(H), w(1_798_060_000), w(0), w(0), w(0), w(0), w(0), w(0), w(5), ...C.ASSETS.flatMap(() => [w(1), w(1) + w(1), w(0)]), w(3600), w(legs), ...Array.from({ length: legs }, (_, i) => w(i + 1))].slice(0, Number(BigInt('0x' + params[0].data.slice(10 + 64, 10 + 128)))));
    throw new Error(method);
  };
  return { head, at, ranges, TRACKER, pvOf, L, hx, rpc: (m, p) => over(m, p, node) };
}
const lastOf = (json) => JSON.parse(json).landed.map((x) => (Array.isArray(x) ? x : x.height ?? x));

test('the tab shown again while the first round still reads starts no second one beside it: what is kept is the whole scan, never the newest blocks alone', async () => {
  let blocks = 0, slow = true; const saved = [], beside = [];
  const c = await chainOf(60, async (m, p, next) => {
    if (m === 'eth_blockNumber') { blocks++; beside.push(slow); }
    if (m === 'eth_getTransactionReceipt' && slow) {
      if (blocks === 1 && beside.length === 1) { beside.push('shown'); document.dispatchEvent(new Event('visibilitychange')); }
      await new Promise((r) => { const t = globalThis.setTimeout(r, 1300); t?.unref?.(); }); slow = false;
    }
    return next(m, p);
  });
  await bootTracker(null, { views: 2, shown: true, saved: (v) => saved.push(lastOf(v).length), rpc: c.rpc });
  assert.equal(beside[1], 'shown', 'the tab was shown again in the first round'); assert.ok(beside.slice(2).every((x) => x === false), 'the next round began after the first was done');
  assert.equal(saved[0], 60, 'the first thing kept is all of it');
});

test('a browser that kept only the newest blocks reads the history again from the start, and is whole after', async () => {
  const c = await chainOf(60), S0 = { landed: new Map(), published: new Map(), times: new Map(), gas: new Map() };
  for (let h = 41; h <= 60; h++) { const d = C.decodeLanded(landLog(h, c.pvOf(h), c.hx(c.at(h)))); S0.landed.set(h, d); S0.published.set(h, { height: h, publicValues: c.pvOf(h), counts: { spends: 2, notes: 4, deposits: 1, exits: 0 }, volume: { in: [1n, 0n, 0n, 0n], out: [0n, 0n, 0n, 0n] }, outs: [], tx: d.tx, block: d.block }); S0.times.set(d.block, 1_798_000_000 + h * 1000); }
  const json = K.toJson(K.toLocal(S0, c.TRACKER.startBlock, c.head - 64, null)), saved = [];
  await bootTracker(json, { views: 2, shown: true, saved: (v) => saved.push(lastOf(v).length), rpc: c.rpc });
  assert.equal(c.ranges[0][0], 0, 'from the first block'); assert.equal(saved.at(-1), 60);
});

test('a log range a node refuses is halved until it answers, and the history comes in whole', async () => {
  const saved = [], c = await chainOf(60, async (m, p, next) => { if (m === 'eth_getLogs' && Number(p[0].toBlock) - Number(p[0].fromBlock) + 1 > 5000) throw new Error('block range too large'); return next(m, p); });
  await bootTracker(null, { views: 2, shown: true, saved: (v) => saved.push(lastOf(v).length), rpc: c.rpc });
  assert.ok(c.ranges.length && c.ranges.every(([, n]) => n <= 5000)); assert.equal(saved.at(-1), 60);
});

test('a first read that fails says the chain was not read: no empty pools, no "opens soon", and the figures the page shows are left alone', async () => {
  for (const rpc of [async () => { throw new Error('no node'); }, (await chainOf(60, async (m, p, next) => (m === 'eth_getCode' ? '0x' : next(m, p)))).rpc]) {
    const { root } = await bootTracker(null, { views: 1, shown: true, io: (o, e) => { if (e.id === 'sf-tracker') { Object.assign(e.dataset, { height: '60', landed: '1798060000' }); queueMicrotask(() => o.cb([{ isIntersecting: true }])); } }, rpc });
    const text = root.textContent;
    assert.match(text, /reconnecting to Ethereum/i); assert.match(text, /not read yet/i);
    assert.doesNotMatch(text, /opens soon|Nothing has landed yet|once the first block lands/i);
    assert.deepEqual([...root.querySelectorAll('.sft-apool .amt')].map((e) => e.textContent), ['--', '--', '--', '--']);
    assert.deepEqual([root.dataset.height, root.dataset.landed], ['60', '1798060000']);
  }
});

test('the asset rows show only what each pool holds: no cap text and no cap bar, whatever the caps are', async () => {
  const half = 5n * 10n ** 7n, none = (1n << 64n) - 1n;
  const { json } = await keptPicture({ caps: [25n * 10n ** 7n, none, half, 10n ** 9n] });
  const { root } = await bootTracker(json);
  const rows = [...root.querySelectorAll('.sft-arow[data-asset]')];
  assert.equal(rows.length, 4);
  for (const r of rows) {
    assert.equal(r.querySelector('.cap'), null);
    assert.equal(r.querySelector('.bar'), null);
    assert.ok(r.querySelector('.sft-apool .amt').textContent.length > 0);
    assert.doesNotMatch(r.textContent, /of no cap|of 2\.5|percent of its cap/);
  }
});

test('the live figures stand on the page\'s own paper, with their link in its ink, and a narrow screen\'s header is one row that leaves the sections out', () => {
  const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  // --ink is the page's own ink, dark in the light scheme: on the always-dark strip there was before, the label was 1.1 : 1 until it took the strip's own light ink. There is no dark strip now
  assert.doesNotMatch(html, /\bsfd\b/);
  assert.match(html, /<section class="live" id="sf-live"[^>]*>[\s\S]*?<a class="to" href="#sf-tracker">/);
  assert.match(html, /\n\.to \{[^}]*color: var\(--ink\);/);
  // the bar the story and the tracker stand on is dark in either scheme, so its own links name their colours
  assert.match(html, /\.sf-which a \{[^}]*color: #a3aba6;/); assert.match(html, /\.sf-which a\[aria-current\] \{ color: #eef1ed;/);
  assert.match(html, /@media \(max-width: 899px\) \{[\s\S]*?\.top nav:not\(\.nets\) \{ display: none; \}/);
  assert.match(html, /\.top nav a \{[^}]*white-space: nowrap;/);
});

test('the card quotes a withdrawal at what the contract pays out, the exit fee already out of it, and clears its read-trouble note when its wallet goes', () => {
  const src = readFileSync(new URL('../dapp/starfish/card.js', import.meta.url), 'utf8');
  assert.match(src, /About \$\{v\(info\.exitProceeds\)\} lands on Ethereum, after the 0\.1% exit fee\./);      // the wallet's exitProceeds is terms.paidOut(shares): worth less EXIT_FEE_BPS (block/src/lib.rs paid_out)
  assert.ok(!/exitProceeds\) \/ 1000n/.test(src), 'the exit fee is not taken off a second time');
  assert.match(src, /const clearReadNote = \(\) => \{ readFails = 0; \$\('sfc-card-note-read'\)\?\.remove\(\); \};/);
  assert.match(src, /function letGo\(\) \{[\s\S]{0,400}?clearReadNote\(\);/);
  assert.equal((src.match(/letGo\(\);/g) || []).length, 2, 'disconnecting and switching account both clear it, through letGo');
});

test('the wallet reads the chain\'s block records through the private route, on a route of its own, and never straight from a public node', () => {
  for (const f of ['card.js', 'wallet/page.js']) {
    const src = readFileSync(new URL('../dapp/starfish/' + f, import.meta.url), 'utf8');
    const m = src.match(/getLogs: async[\s\S]*?return \(await Promise\.all\(asks\)\)\.flat\(\);/);
    assert.ok(m, `${f} has its getLogs`);
    assert.match(src, /const logsRoute = walletRpcFetch\(1\);/, `${f} makes a route for the log reads`);   // its own, so a heavy read that fails the route does not send the other reads out in the open for a minute
    assert.match(m[0], /jsonRpc\(\[[^\]]*\], logsRoute, /, `${f} reads its logs through that route`);
    assert.ok(!/jsonRpc\(\[[^\]]*\],\s*undefined/.test(src), `${f} builds no reader that goes to a public node by itself`);
  }
});

test('the median time between blocks follows the most recent landings, so one long wait ages out (and says so in its label)', () => {
  const at = (h, t) => ({ height: h, time: t, spends: 1, deposits: 0, exits: 0, forced: 0 });
  // gaps (minutes): 40, 40, 546, 35, 36, 34, 35 -> the last five are 546, 35, 36, 34, 35
  const gapsMin = [40, 40, 546, 35, 36, 34, 35]; let t = 0; const rows = [at(1, 0)];
  gapsMin.forEach((g, i) => { t += g * 60; rows.push(at(i + 2, t)); });
  const s = C.statsOf(rows);
  assert.equal(s.gaps, 7); assert.equal(s.gapWindow, C.GAP_WINDOW); assert.equal(s.gapMedian, 35 * 60);          // median of 546, 35, 36, 34, 35 (sorted 34, 35, 35, 36, 546)
  const g = C.statTiles(s, { height: 8 }).find((x) => x.key === 'gap');
  assert.equal(g.label, `median time between blocks, last ${C.GAP_WINDOW}`); assert.equal(g.sub, '');
  const few = C.statTiles(C.statsOf(rows.slice(0, 4)), { height: 4 }).find((x) => x.key === 'gap');       // 3 gaps: all of them are read, so no window is named
  assert.equal(few.label, 'median time between blocks');
});


test('a block read from its landing receipt gives the same row as its Published log, with the gas and the log time', async () => {
  const chain = '0x0000000000000C9e1d42cBD694a1dd3715e22D83', pv = pubWords({ 10: 2n, 12: 3000n }), L = lists(4, 1, 2);
  const land = landLog(7, pv, '0x1962436'), pub = { ...pubLog(7, pv, L, '0x1962436'), address: chain.toLowerCase(), blockTimestamp: '0x6774a1b0' };
  const other = { ...pubLog(8, pv, L), address: chain.toLowerCase() };          // a second block landed by the same transaction
  const stranger = { ...pubLog(7, pv, L), address: '0x' + '11'.repeat(20) };   // the same event from another contract is not this chain's
  const receipt = { gasUsed: '0x72085', logs: [stranger, { ...land, address: chain.toLowerCase() }, other, pub] };
  const got = C.fromReceipt(receipt, chain, 7);
  assert.equal(got.gas, 0x72085);
  assert.equal(got.time, 0x6774a1b0);
  assert.deepEqual(got.published, C.compact(C.decodePublished(pub)));
  const fromLog = await C.foldBlocks([C.decodeLanded(land)], new Map([[7, C.compact(C.decodePublished(pub))]]), new Map(), sha);
  const fromRc = await C.foldBlocks([C.decodeLanded(land)], new Map([[7, got.published]]), new Map(), sha);
  assert.deepEqual(fromRc, fromLog);
  assert.equal(fromRc[0].spends, 3); assert.ok(fromRc[0].checked);
  // the other block of the same transaction is found by its height; a height the receipt does not carry, or no receipt, is null
  assert.equal(C.fromReceipt(receipt, chain, 8).published.height, 8);
  assert.equal(C.fromReceipt(receipt, chain, 9), null);
  assert.equal(C.fromReceipt({ gasUsed: '0x1', logs: [stranger] }, chain, 7), null);
  assert.equal(C.fromReceipt(null, chain, 7), null);
  // a node that does not put the block time on its logs: no time, and the page asks the block for it
  const { blockTimestamp, ...bare } = pub;
  assert.equal(C.fromReceipt({ gasUsed: '0x1', logs: [bare] }, chain, 7).time, null);
  assert.equal(C.logTime({ blockTimestamp: '0x10' }), 16);
  assert.equal(C.logTime({}), null);
});

test('aggregate3 calls encode as Multicall3 reads them and answers decode back, failures marked', () => {
  const chain = '0x0000000000000c9e1d42cbd694a1dd3715e22d83';
  const calls = [{ to: chain, data: C.callData(C.SIG.height) }, { to: chain, data: C.callData(C.SIG.pools, 2) }, { to: chain.toUpperCase().replace('0X', '0x'), data: C.callData(C.SIG.verifierAt, 1) }];
  const enc = C.encodeAggregate3(calls);
  assert.ok(enc.startsWith('0x82ad56cb'));
  const s = enc.slice(10), at = (i) => BigInt('0x' + s.slice(i * 64, i * 64 + 64));
  assert.equal(at(0), 0x20n); assert.equal(at(1), 3n);
  // each tuple: target, allowFailure = true, bytes at 0x60, then the call data
  const t0 = 2 + Number(at(2)) / 32;
  assert.equal('0x' + s.slice(t0 * 64 + 24, t0 * 64 + 64), chain);
  assert.equal(at(t0 + 1), 1n); assert.equal(at(t0 + 2), 0x60n); assert.equal(at(t0 + 3), 4n);
  assert.equal(s.slice((t0 + 4) * 64, (t0 + 4) * 64 + 8), C.SIG.height.slice(2));
  const t2 = 2 + Number(at(4)) / 32;
  assert.equal('0x' + s.slice(t2 * 64 + 24, t2 * 64 + 64), chain);
  assert.equal(at(t2 + 3), 36n);
  // an answer as Multicall3 returns it: (bool, bytes)[]
  const answers = [[true, w(64)], [true, w(5) + w(6)], [false, '08c379a0' + w(0x20)]];
  const tuples = answers.map(([ok, d]) => w(ok ? 1 : 0) + w(0x40) + bytesEnc(d));
  let off = answers.length * 32; const heads = tuples.map((x) => { const o = w(off); off += x.length / 2; return o; });
  const out = '0x' + w(0x20) + w(answers.length) + heads.join('') + tuples.join('');
  const dec = C.decodeAggregate3(out, 3);
  assert.deepEqual(dec.map((x) => x.ok), [true, true, false]);
  assert.equal(dec[0].data, '0x' + w(64));
  assert.equal(dec[1].data, '0x' + w(5) + w(6));
  assert.throws(() => C.decodeAggregate3(out, 2), /count/);
  assert.throws(() => C.decodeAggregate3(out.slice(0, out.length - 64), 3));
});


// ---- what the page keeps between visits (tracker-store.js)
const keptBlocks = (n, { pubEvery = 1, deep = 1000 } = {}) => {
  const S = { landed: new Map(), published: new Map(), times: new Map(), gas: new Map() };
  for (let h = 1; h <= n; h++) {
    const block = deep + h, tx = '0x' + w(h + 1000);
    S.landed.set(h, { height: h, block, tx, by: '0x' + w(0xabc).slice(24), commitment: w(h) });
    if (h % pubEvery === 0) S.published.set(h, { height: h, publicValues: w(h), counts: { spends: 1, notes: 2, deposits: 0, exits: 0 }, volume: { in: [1n, 0n, 0n, 0n], out: [0n, 0n, 0n, 2n ** 70n] }, outs: [], tx, block });
    S.times.set(block, 1_765_000_000 + h * 12);
    S.gas.set(tx, 300_000 + h);
  }
  return S;
};

test('a round writes only the deep records that hold something new, and nothing once they are written', () => {
  const S = keptBlocks(5, { pubEvery: 2 }), saved = new Map();
  const first = K.changedRows(S, 1003, saved);
  assert.deepEqual(first.map((r) => r.h), [1, 2, 3]);                 // blocks 1004 and 1005 are not deep yet
  assert.deepEqual(first.map((r) => r.sig), ['011', '111', '011']);    // heights 1 and 3 have no lists read yet
  for (const r of first) saved.set(r.h, r.sig);
  assert.deepEqual(K.changedRows(S, 1003, saved), []);
  S.published.set(3, { height: 3, publicValues: w(3) });                // its lists come in a later round: written again, with them
  assert.deepEqual(K.changedRows(S, 1003, saved).map((r) => [r.h, r.sig]), [[3, '111']]);
  assert.deepEqual(K.changedRows(S, 1005, saved).map((r) => r.h), [3, 4, 5]);
});

test('records keep bigints and round-trip through the old localStorage shape', () => {
  const S = keptBlocks(4);
  const rec = K.changedRows(S, 2000, new Map())[3].rec;
  assert.deepEqual(K.fromJson(K.toJson(rec)), rec);
  assert.equal(K.fromJson(K.toJson(rec)).p.volume.out[3], 2n ** 70n);
  const local = K.toLocal(S, 900, 2000, { height: 4 });
  const back = K.fromLocal(K.fromJson(K.toJson(local)));
  assert.equal(back.start, 900); assert.equal(back.safe, 2000); assert.deepEqual(back.state, { height: 4 });
  assert.deepEqual(back.recs.map((r) => r.l.height), [1, 2, 3, 4]);
  assert.deepEqual(back.recs[1], { l: S.landed.get(2), p: S.published.get(2), t: S.times.get(1002), g: S.gas.get('0x' + w(1002)) });
  assert.equal(K.fromLocal(null), null);
});

test('without IndexedDB the page keeps the localStorage store, newest blocks only, as before', async () => {
  const mem = new Map(), ls = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const S = keptBlocks(K.LS_KEEP + 50);
  const a = K.openStore('0xchain', 900, { idb: null, ls });
  assert.equal(a.mode, 'ls');
  assert.equal(await a.load(), null);
  await a.save(S, 999_999, { height: 650 });
  const b = K.openStore('0xchain', 900, { idb: null, ls }), k = await b.load();
  assert.equal(k.recs.length, K.LS_KEEP + 50);                          // every landing is kept
  assert.equal(k.recs.filter((r) => r.p).length, K.LS_KEEP);            // lists for the newest LS_KEEP only
  assert.equal(k.recs.find((r) => r.p).l.height, 51);
  assert.equal(k.safe, 999_999); assert.deepEqual(k.state, { height: 650 });
  assert.ok(mem.has('sft:v2:0xchain'));
});

test('the tracker keeps its history through tracker-store.js and no longer caps it in localStorage', () => {
  const src = readFileSync(new URL('../dapp/starfish/tracker.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ openStore \} from '\/starfish\/tracker-store\.js\?cb=[0-9a-f]{8}'/);
  assert.ok(!/localStorage|KEEP = 600/.test(src));
  const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
  assert.match(html, /modulepreload" href="\/starfish\/tracker-store\.js\?cb=[0-9a-f]{8}"/);
});
