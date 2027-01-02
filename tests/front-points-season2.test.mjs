// The main app's Points sheet (dapp/front/main.js reads, dapp/front/sheets.js draws and claims) with two seasons of points rewards. The page is not a module a test can load
// (one big module that imports by absolute path), so the source of what season 2 added is cut out of it and run here against a fake world (tests/lib/points-world.mjs), the way
// tests/claim-refresh.test.mjs and tests/rewards-season2.test.mjs do, with the page's own readRow/readPoints and helpers cut out beside it: season 2 is read apart from season 1's rows
// and never waited for, it is claimed from its own distributor and no other, with the answer's distributor named, the proof checked and the contract's own refusal asked first.
//   node --test tests/front-points-season2.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, claimBody, claimData, norm, sleep, defer, USER, D1, D2, E18, h32, API, TX, wordHex } from './lib/points-world.mjs';

const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
const sheets = readFileSync(new URL('../dapp/front/sheets.js', import.meta.url), 'utf8');
const cut = (text, from, to, what) => { const a = text.indexOf(from), b = text.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${what} is where this test expects it`); return text.slice(a, b); };
const line = (re, what) => { const m = main.match(re); assert.ok(m, `${what} is where this test expects it`); return m[0]; };
const A = h32('aa'), B = h32('bb'), ONE = h32('11');
const D1_LC = D1.toLowerCase(), D2_LC = D2.toLowerCase(), OTHER = '0x' + 'cd'.repeat(20);
const before = Date.parse('2026-12-21T23:59:59Z'), first = Date.parse('2026-12-22T00:00:00Z'), last = Date.parse('2027-03-21T23:59:59Z'), after = Date.parse('2027-03-22T00:00:00Z');

// what the page has, in the order it has it
const HELPERS = [
  cut(main, 'const strip = ', 'const short = ', 'strip, word, addrWord and wordAt'),
  line(/^const big = .*$/m, 'big()'),
  cut(main, 'const escMap =', 'const mount =', 'html()'),
  cut(main, 'function fmt(v, dec = 18, max = 4) {', 'function parseUnits(', 'fmt()'),
  line(/^const tacShort = .*$/m, 'tacShort()'),
  cut(main, 'const REVERTS = {', 'const simWhy', 'REVERTS and revertText()'),
].join('\n');
const S1_READS = cut(main, 'const ptsGet = ', 'load.pts = ', 'season 1\'s reads (ptsGet, readRow, rankRows, readPoints)');
const S2_MAIN = cut(main, '// ── Points, season 2 ──', '// ── end Points, season 2 ──', 'the season 2 block of the page\'s module');
const S2_SHEET = cut(sheets, '// ── Points, season 2 ──', '// ── end Points, season 2 ──', 'the season 2 block of the sheets module');
const S1_CLAIM = cut(sheets, 'async function claimPoints(r) {', '// ── Points, season 2 ──', 'season 1\'s claimPoints');
const NAMES = ['API', 'within', 'ethCall', 'sendTx', 'S', 'ADDR', 'SEL', 'DISTRIBUTOR', 'PGM', 'PTS', 'PTS_BOARD', 'OUT', 'now', 'ptsDays', 'tacOf', 'pointsWho', 'takeProgram', 'noteSeen', 'paintPointsFoot', 'dashSoon', 'rerender', 'sendLog', 'readSfPoints', 'sfWalletPerDay', 'ownJson'];
const EXPORTS = 'return { REVERTS, revertText, SEASON2, PTS2, wei2, proofOk, season2Get, readSeason2, loadSeason2, paintSeason2, owed2Of, readToday2, loadToday2, today2Of, season2Block, claimSeason2, claimPoints, readRow, readPoints, html, fmt, tacShort, DISTRIBUTOR };';

let w;
beforeEach(() => { w = world(); });
afterEach(() => { const open = w.open(); w.restore(); assert.deepEqual(open, [], 'nothing that names an account is asked for beside the private route'); });

// The page's code over the fake world. `owed1` is what season 1's distributor answers to owed(); `who` the addresses the page reads; `acct` the Tacit key's address, if one is open.
function mod({ owed1 = 0n, who = [[USER, 'Wallet']], acct = null, sf = null } = {}) {
  const seen = { repaint: [], sent: [], program: 0 };
  const S = { acct: acct && { address: acct }, wallet: USER };
  const PTS = { at: 0, key: '', rows: null, board: null, day: null, pulse: null, view: 'all', jump: false };
  const ethCall = async (to, data, extra = {}) => {
    const call = { to, data: '0x' + String(data).replace(/^0x/, ''), ...extra };
    if (call.data.startsWith('0x787eef2e')) return '0x' + wordHex(owed1);        // owed(address,uint256) on season 1's distributor, as the page's readRow asks it
    return w.call(call);
  };
  const sendTx = async (tx) => { seen.sent.push(tx); return w.eth.sendTx(tx); };
  const stubs = {
    API, within: (ms) => AbortSignal.timeout(ms), ethCall, sendTx, S, ADDR: { tac: '0xa1313eb9f3a445606d9583bcac3ebeb56a858279' }, SEL: { balanceOf: '70a08231' },
    DISTRIBUTOR: D1, PGM: { startDay: 20000 }, PTS, PTS_BOARD: 500, OUT: { paint: () => seen.repaint.push('out') }, now: () => Math.floor(Date.now() / 1000), ptsDays: () => 90, tacOf: () => 0n,
    pointsWho: () => who, takeProgram: () => { seen.program++; }, noteSeen: () => {}, paintPointsFoot: () => seen.repaint.push('foot'), dashSoon: () => seen.repaint.push('dash'), rerender: (n) => seen.repaint.push(`rerender:${n}`), sendLog: seen.sent,
    readSfPoints: async () => sf, sfWalletPerDay: (v, unlocking) => (unlocking > 0 ? 2.5 : null), ownJson: w.own.ownJson,
  };
  const m = new Function(...NAMES, `${HELPERS}\n${S1_READS}\n${S2_MAIN}\n${S2_SHEET}\n${S1_CLAIM}\n${EXPORTS}`)(...NAMES.map((n) => stubs[n]));
  return Object.assign(m, { seen, PTS, S });
}
const live = (over = {}) => ({ body: claimBody(D2, 7n * E18, 1n * E18, [A, B]), ...over });
const s1Rows = (rows) => JSON.stringify(rows, (_, v) => (typeof v === 'bigint' ? `${v}n` : v instanceof Map ? [...v] : v));
const s2Calls = () => w.log.filter((r) => /\/s2\//.test(r.url));

test('the page names season 2\'s distributor as the contract has it, its service behind /s2/, its first day and its length; season 1\'s is unchanged', async () => {
  const m = mod();
  assert.equal(m.SEASON2.distributor, D2);
  await m.season2Get(`claim/${USER}`);
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/s2/claim/${USER}`]);
  assert.equal(m.SEASON2.start, Date.UTC(2026, 11, 22)); assert.equal(m.SEASON2.days, 90); assert.equal(m.SEASON2.pot, 100000n * E18);
  assert.equal(m.SEASON2.end, Date.UTC(2027, 2, 22), 'its last day is March 21: the 90th day ends where March 22 starts');
  assert.match(main, /^const DISTRIBUTOR = '0x000000C918e44A3a443937fA7594eA4f7C95D6b9', ZROUTER = /m, 'season 1\'s distributor is still the one season 1 reads and claims from');
  assert.ok(!/\bDISTRIBUTOR\b/.test(S2_MAIN + S2_SHEET), 'season 2\'s code does not name season 1\'s distributor');
});

test('season 2 has nothing to say: no answer is no answer and an empty answer is "off", neither reaches the chain and neither throws', async () => {
  const m = mod();
  for (const spec of [{ status: 502 }, { status: 404 }, { throws: true }, { empty: true }, { hang: true }, { body: null }]) {
    w.s2.claim = spec;
    assert.equal(await m.readSeason2(USER), null, `${JSON.stringify(spec)}: no answer`);
  }
  for (const body of [{}, { distributor: null, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null }, [], 'x', 5]) {
    w.s2.claim = { body };
    assert.deepEqual(await m.readSeason2(USER), { state: 'off' }, JSON.stringify(body));
  }
  assert.deepEqual([...w.calls, ...w.reads], [], 'nothing was read from the chain for any of it');
});

test('a service that names another distributor is "wrong" and the chain is not asked; one that names season 2\'s, in any case, is read', async () => {
  const m = mod();
  for (const named of [D1, D1_LC, OTHER, '0x']) {
    w.s2.claim = { body: claimBody(named, 7n * E18, 0n, [A]) };
    assert.deepEqual(await m.readSeason2(USER), { state: 'wrong' }, named);
  }
  assert.deepEqual([...w.calls, ...w.reads], [], 'no chain read for a distributor that is not season 2\'s');
  for (const named of [D2, D2_LC, D2.toUpperCase().replace('0X', '0x')]) {
    w.s2.claim = { body: claimBody(named, 7n * E18, 0n, [A]) };
    assert.equal((await m.readSeason2(USER)).state, 'live', named);
  }
});

test('with a list out: what it says is earned, what season 2\'s own distributor says is paid, and what is left under a proof of the right shape', async () => {
  const m = mod();
  w.claimed[D2_LC] = { [USER]: 2n * E18 };
  w.s2.claim = live();
  assert.deepEqual(await m.readSeason2(USER), { state: 'live', earned: 7n * E18, claimed: 2n * E18, owed: 5n * E18, unread: false }, 'the chain\'s claimed(address), not the service\'s claimedWei (1)');
  assert.deepEqual(w.reads.map((c) => c.to.toLowerCase()), [D2_LC], 'and it asked season 2\'s distributor, only');
  assert.equal(w.reads[0].data, `0xc884ef83${USER.slice(2).padStart(64, '0')}`, 'claimed(address) for this address');
  w.claimedFails = true;
  assert.deepEqual(await m.readSeason2(USER), { state: 'live', earned: 7n * E18, claimed: 1n * E18, owed: 6n * E18, unread: true }, 'with no word from the chain it is unread, and says so');
  w.claimedFails = false;
  for (const proof of [null, [], 'x', [A.slice(0, -2)], ['0x' + 'zz'.repeat(32)], Array(65).fill(A), [A, 5]]) {
    w.s2.claim = live({ body: claimBody(D2, 7n * E18, 0n, proof) });
    const s = await m.readSeason2(USER);
    assert.equal(s.owed, 0n, `a proof of the wrong shape owes nothing: ${JSON.stringify(proof)?.slice(0, 40)}`);
    assert.equal(s.earned, 7n * E18);
  }
  w.s2.claim = live({ body: claimBody(D2, 7n * E18, 0n, Array(64).fill(A)) });
  assert.equal((await m.readSeason2(USER)).owed, 5n * E18, 'the longest proof the contract takes is taken (7 earned, 2 paid)');
  w.reads.length = 0; w.s2.claim = live({ body: claimBody(D2, 0n, 0n, null) });
  assert.deepEqual(await m.readSeason2(USER), { state: 'live', earned: 0n, claimed: 0n, owed: 0n, unread: false });
  assert.deepEqual(w.reads, [], 'nothing earned, nothing to ask the chain');
  for (const bad of ['not a number', '-5', '1e18', '5.5', ' 5', '0x10', '', '1'.repeat(79)]) {
    w.s2.claim = live({ body: claimBody(D2, bad, 'x', [A]) });
    assert.equal((await m.readSeason2(USER)).earned, 0n, `an amount that is not digits is nothing, not a throw: ${JSON.stringify(bad).slice(0, 20)}`);
  }
});

test('every request to season 2\'s service goes by the private route, with no headers of its own, to its own claim route only', async () => {
  const m = mod();
  w.s2.claim = live();
  await m.readSeason2(USER); await m.loadSeason2([USER, OTHER], true);
  const reqs = s2Calls();
  assert.ok(reqs.length >= 3);
  for (const r of reqs) {
    assert.equal(r.init.road, 'all', r.url);
    assert.ok(!('headers' in r.init) && !('method' in r.init) && !('body' in r.init), `${r.url}: no headers, no method, no body`);
    assert.match(r.url, /^https:\/\/api\.tacit\.finance\/s2\/claim\/0x[0-9a-fA-F]{40}$/);
    assert.ok(r.init.signal, 'and a time limit');
  }
});

test('season 1\'s own rows go by the private route too, and with it down neither season is read, in the open or otherwise', async () => {
  w.s1.points = { body: { address: USER, points: 12, deposit_count: 1, deposits: [], today: null } }; w.s1.claim = { body: claimBody(D1, 5n * E18, 0n, [A]) }; w.s2.claim = live();
  const m = mod({ owed1: 5n * E18 });
  const row = await m.readRow(USER, 'Wallet');
  assert.equal(row.owed, 5n * E18);
  assert.deepEqual(w.log.map((r) => [r.url.replace(API, ''), r.init.road]).sort(), [[`/claim/${USER}`, 'all'], [`/points/${USER}`, 'all'], [`/points/${USER}/days`, 'all']]);
  w.log.length = 0; w.roadDown = true;
  assert.ok(!(await m.readRow(USER, 'Wallet')).read, 'a row that was not read says so'); assert.equal(await m.readSeason2(USER), null);
  assert.deepEqual(w.log, []);
});

test('season 2 failing, however it fails, resolves, repaints once and leaves nothing thrown; a read gives up on its own', async () => {
  const m = mod();
  for (const spec of [{ status: 502 }, { throws: true }, { empty: true }, { hang: true }, { body: null }, { status: 404 }]) {
    m.PTS2.clear(); m.seen.repaint.length = 0; w.s2.claim = spec;
    const t0 = Date.now();
    await m.loadSeason2([USER], true);
    assert.ok(Date.now() - t0 < 1000, `${JSON.stringify(spec)}: it gave up in time`);
    assert.equal(m.PTS2.get(USER).s, null); assert.ok(m.PTS2.get(USER).at > 0); assert.equal(m.PTS2.get(USER).p, null);
    assert.deepEqual(m.seen.repaint, ['foot', 'out', 'dash', 'rerender:pts'], 'drawn once, the way season 1\'s read draws, plus the sheet');
  }
});

test('a read that fails leaves what an earlier one said, and after a claim the old amount is not kept', async () => {
  const m = mod();
  w.s2.claim = live(); await m.loadSeason2([USER], true);
  const had = m.PTS2.get(USER).s; assert.equal(had.state, 'live');
  w.roadDown = true; await m.loadSeason2([USER], true);
  assert.equal(m.PTS2.get(USER).s, had); assert.equal(m.owed2Of([{ addr: USER }]), had.owed, 'so what is waiting does not drop out of the totals');
  assert.match(sheets, /PTS2\.delete\(row\.addr\); await loadSeason2\(\[row\.addr\], true\);/);
});

test('it is asked again only when forced or after half a minute, and the read in flight is not asked twice; a forced read\'s answer beats an older one that lands later', async () => {
  const m = mod();
  w.s2.claim = live();
  await m.loadSeason2([USER]);
  const n = () => s2Calls().length;
  const once = n();
  await m.loadSeason2([USER]);
  assert.equal(n(), once, 'a second look within half a minute asks nothing');
  assert.equal(m.seen.repaint.filter((x) => x === 'rerender:pts').length, 1, 'and draws nothing');
  m.PTS2.get(USER).at = Date.now() - 31e3;
  await m.loadSeason2([USER]);
  assert.equal(n(), once + 1, 'half a minute on it asks again');
  // two reads at once: the first is held, a second one is forced past it; the first lands last and is dropped
  const slow = defer(); w.s2.claim = { defer: slow };
  const p1 = m.loadSeason2([USER], true), p2 = m.loadSeason2([USER]);
  await sleep(0);
  assert.equal(n(), once + 2, 'a read already in flight is not asked twice');
  const fast = defer(); w.s2.claim = { defer: fast };
  const p3 = m.loadSeason2([USER], true);
  fast.resolve({ body: claimBody(D2, 9n * E18, 0n, [A]) }); await p3;
  assert.equal(m.PTS2.get(USER).s.earned, 9n * E18);
  slow.resolve({ body: claimBody(D2, 3n * E18, 0n, [A]) }); await Promise.all([p1, p2]);
  assert.equal(m.PTS2.get(USER).s.earned, 9n * E18, 'the older answer did not replace the newer');
});

test('what season 2 owes is added to what the page says is waiting, apart from season 1\'s figure: only a list read through, with the chain\'s word on what is paid', async () => {
  const m = mod();
  const rows = [{ addr: USER, owed: 4n * E18 }, { addr: OTHER, owed: 0n }];
  assert.equal(m.owed2Of(rows), 0n, 'nothing read yet');
  const set = (addr, s) => m.PTS2.set(addr, { at: 1, s, p: null, n: 1 });
  set(USER, { state: 'live', earned: 7n * E18, claimed: 2n * E18, owed: 5n * E18, unread: false });
  set(OTHER, { state: 'live', earned: 3n * E18, claimed: 0n, owed: 3n * E18, unread: false });
  assert.equal(m.owed2Of(rows), 8n * E18); assert.equal(m.owed2Of([rows[0]]), 5n * E18);
  assert.equal(rows[0].owed, 4n * E18, 'season 1\'s figure is not touched');
  set(OTHER, { state: 'live', earned: 3n * E18, claimed: 0n, owed: 3n * E18, unread: true });
  assert.equal(m.owed2Of(rows), 5n * E18, 'an unread one is not counted');
  for (const s of [{ state: 'wrong' }, { state: 'off' }, null]) { set(USER, s); assert.equal(m.owed2Of([rows[0]]), 0n, JSON.stringify(s)); }
  assert.equal(m.owed2Of([{ addr: '0x' + '9'.repeat(40), owed: 1n }]), 0n, 'an address never asked');
  for (const re of [/owed = rows\.reduce\(\(s, r\) => s \+ r\.owed, 0n\) \+ owed2Of\(rows\), rank = Math\.min/, /const owed = rows \? rows\.reduce\(\(a, r\) => a \+ r\.owed, 0n\) \+ owed2Of\(rows\) : 0n, share =/, /owed = prow\.reduce\(\(a, r\) => a \+ r\.owed, 0n\) \+ owed2Of\(prow\);/]) assert.match(main, re, 'each of the three places that say what is waiting adds it');
});

test('season 1\'s reading is what it was whatever season 2 does, and season 2 is asked for after it and never waited for', async () => {
  const body1 = { address: USER, points: 1234.5, deposit_count: 2, deposits: [], today: null };
  const run = async (s2) => {
    w.restore(); w = world();
    w.s1.points = { body: body1 }; w.s1.claim = { body: claimBody(D1, 5n * E18, 1n * E18, [A]) }; w.s2.claim = s2;
    const m = mod({ owed1: 4n * E18 });
    await m.readPoints(() => true);
    const rows = s1Rows(m.PTS.rows), afterS1 = m.PTS.rows !== null, s2Started = m.PTS2.get(USER)?.p != null;
    await m.PTS2.get(USER).p;                                                       // let season 2 finish, so the world is clean
    const idx = (re) => w.log.map((r, i) => (re.test(r.url) ? i : -1)).filter((i) => i >= 0);
    const lastS1 = Math.max(...idx(/api\.tacit\.finance\/(points|claim|leaderboard)/).filter((i) => !/\/s2\//.test(w.log[i].url))), firstS2 = Math.min(...idx(/\/s2\//));
    await m.readPoints(() => true); await m.PTS2.get(USER).p;                       // and season 1 is read again with season 2's answer in hand: still season 1's alone
    assert.equal(s1Rows(m.PTS.rows), rows, 'a second reading of season 1, with season 2 kept, is the first one');
    return { rows, afterS1, s2Started, firstS2, lastS1, m };
  };
  const base = await run({ body: null });
  assert.equal(JSON.parse(base.rows)[0].owed, '4000000000000000000n', 'season 1\'s owed is what its own distributor said');
  for (const [name, s2] of [['502', { status: 502 }], ['empty body', { empty: true }], ['hangs', { hang: true }], ['throws', { throws: true }], ['off', { body: {} }], ['names season 1\'s distributor', { body: claimBody(D1, 9n * E18, 0n, [A]) }], ['with a proof', live()], ['a bigger list', { body: claimBody(D2, 900n * E18, 0n, [A, B]) }]]) {
    const r = await run(s2);
    assert.equal(r.rows, base.rows, `${name}: season 1's rows are exactly what they were`);
    assert.ok(r.afterS1 && r.s2Started, `${name}: season 1's rows were in, and season 2's read had only been started, when readPoints resolved`);
    assert.ok(r.firstS2 > r.lastS1, `${name}: season 2 was asked for after every season 1 request`);
  }
  // season 1's rows stand while season 2 is held: readPoints resolves with the answer deferred
  w.restore(); w = world();
  w.s1.points = { body: body1 }; w.s1.claim = { body: claimBody(D1, 5n * E18, 1n * E18, [A]) };
  const held = defer(); w.s2.claim = { defer: held };
  const m = mod({ owed1: 4n * E18 });
  await m.readPoints(() => true);
  assert.equal(m.PTS.rows.length, 1); assert.deepEqual(m.seen.repaint, ['foot', 'out'], 'season 1 drew itself; season 2 has not drawn anything yet');
  held.resolve(live()); await m.PTS2.get(USER).p; await sleep(0);
  assert.equal(m.seen.repaint.at(-1), 'rerender:pts', 'and when season 2 lands the sheet is drawn again');
});

test('a read superseded by a newer one (the key changed) starts no season 2 read', async () => {
  w.s1.points = { body: { address: USER, points: 1, deposit_count: 0, deposits: [], today: null } }; w.s1.claim = { body: claimBody(D1, 0n, 0n, null) }; w.s2.claim = live();
  const m = mod();
  await m.readPoints(() => false);
  assert.equal(m.PTS.rows, null, 'season 1 was not committed');
  assert.deepEqual(s2Calls(), [], 'and season 2 was not asked');
});

test('season 1\'s claim is as it was: season 1\'s distributor, its own proof, and no season 2 in it', () => {
  assert.match(S1_CLAIM, /await ethCall\(DISTRIBUTOR, data, \{ from: r\.addr \}\);/);
  assert.match(S1_CLAIM, /return sendTx\(\{ to: DISTRIBUTOR, data, via: r\.addr === S\.acct\?\.address\.toLowerCase\(\) \? 'tacit' : 'wallet', label: `Claim \$\{tacShort\(r\.owed\)\} TAC from points` \}\);/);
  assert.match(S1_CLAIM, /r\.claim\.proof/); assert.match(S1_CLAIM, /r\.claim\.cumulativeAmount/);
  assert.ok(!/SEASON2|PTS2|season2|\/s2/i.test(S1_CLAIM), 'nothing of season 2 in it');
  assert.ok(!/SEASON2|PTS2|season2|loadSeason2/i.test(cut(main, 'const ptsGet = ', 'async function readPoints(current) {', 'season 1\'s row reads')), 'nor in season 1\'s row reads');
});

const card = (m, s, { watch = false, i = 0, ms = first, at = 1 } = {}) => { m.PTS2.clear(); if (s !== undefined) m.PTS2.set(USER, { at, s, p: null, n: 1 }); return norm(m.season2Block({ addr: USER }, i, watch, ms).s); };
const LIVE = (over = {}) => ({ state: 'live', earned: 7n * E18, claimed: 2n * E18, owed: 5n * E18, unread: false, ...over });

test('the sheet\'s season 2 lines: when it starts before its first day, and from then on "points are still being counted" with no list out, or that it could not be read, with a way to ask again', () => {
  const m = mod();
  for (const s of [undefined, null, { state: 'off' }, LIVE({ earned: 0n, claimed: 0n, owed: 0n })]) assert.equal(card(m, s, { ms: before }), '<p class="note">Season 2 starts December 22</p>', `before the first day, whatever came: ${JSON.stringify(s, (_, v) => (typeof v === 'bigint' ? `${v}n` : v))}`);
  assert.equal(card(m, null, { ms: first }), '<p class="note err">Season 2 could not be read. <button class="link" type="button" data-retry="points">Try again</button></p>', 'no answer: there may be TAC to claim');
  assert.equal(card(m, null, { ms: first, watch: true }), '<p class="note err">Season 2 could not be read. Look this address up again in a moment.</p>', 'nor for an address that was only looked up');
  assert.equal(card(m, { state: 'off' }, { ms: first }), '<p class="note">Season 2 has started. Points are still being counted.</p>', 'an empty answer');
  assert.equal(card(m, LIVE({ earned: 0n, claimed: 0n, owed: 0n }), { ms: first }), '<div class="kv"><span>Season 2</span><b>0 TAC</b></div><p class="note">Points are still being counted.</p>', 'an answer with nothing for this address');
  assert.equal(card(m, undefined, { ms: first }), '', 'not asked yet: nothing, not a line that may turn out untrue');
  assert.equal(card(m, null, { ms: first, at: 0 }), '', 'a read still coming: nothing');
  for (const s of [{ state: 'off' }, LIVE({ earned: 0n, claimed: 0n, owed: 0n })]) assert.equal(card(m, s, { ms: after }), '', 'after its last day there is no promise left to make');
  assert.match(card(m, null, { ms: after }), /could not be read/, 'what is left to claim has no last day, so an unread one is said then too');
  assert.equal(card(m, { state: 'off' }, { ms: last }), '<p class="note">Season 2 has started. Points are still being counted.</p>', 'its last day is still season 2');
  for (const t of [before, first, last, after]) for (const s of [undefined, { state: 'off' }, { state: 'wrong' }]) assert.doesNotMatch(card(m, s, { ms: t }), /err|could not|failed|unavailable/i, 'no error line for a service with nothing to say');
});

test('the sheet\'s season 2 with a list: earned, claimed, a button to claim what is left (not for an address only looked up), and what it says when it could not read the chain', () => {
  const m = mod();
  assert.equal(card(m, LIVE(), { i: 1 }), '<div class="kv"><span>Season 2 earned from finished days</span><b>7 TAC</b></div> <div class="kv"><span>Season 2 claimed so far</span><b>2 TAC</b></div> <button class="btn" type="button" data-claim2="1">Claim 5 TAC, season 2</button>');
  assert.equal(card(m, LIVE({ claimed: 0n, owed: 7n * E18 })), '<div class="kv"><span>Season 2 earned from finished days</span><b>7 TAC</b></div> <button class="btn" type="button" data-claim2="0">Claim 7 TAC, season 2</button>', 'nothing claimed yet: no "claimed" line');
  assert.equal(card(m, LIVE(), { watch: true, i: -1 }), '<div class="kv"><span>Season 2 earned from finished days</span><b>7 TAC</b></div> <div class="kv"><span>Season 2 claimed so far</span><b>2 TAC</b></div> <div class="kv"><span>Season 2 to claim</span><b>5 TAC</b></div><p class="note">Connect this address to claim it.</p>', 'a looked-up address has no button');
  assert.equal(card(m, LIVE({ claimed: 7n * E18, owed: 0n })), '<div class="kv"><span>Season 2 earned from finished days</span><b>7 TAC</b></div> <div class="kv"><span>Season 2 claimed so far</span><b>7 TAC</b></div>', 'all claimed: no button');
  assert.equal(card(m, LIVE({ owed: 0n })), '<div class="kv"><span>Season 2 earned from finished days</span><b>7 TAC</b></div> <div class="kv"><span>Season 2 claimed so far</span><b>2 TAC</b></div>', 'a proof of the wrong shape owes nothing: no button');
  const unread = card(m, LIVE({ unread: true }));
  assert.match(unread, /What this address can claim in season 2 could not be read\. <button class="link" type="button" data-retry="points">Try again<\/button>/); assert.doesNotMatch(unread, /data-claim2/, 'no button on a figure the chain did not confirm');
  assert.doesNotMatch(card(m, LIVE({ unread: true }), { watch: true }), /data-claim2|could not be read/);
  assert.equal(card(m, { state: 'wrong' }, { ms: first }), '<p class="note">Season 2: claiming is not available right now.</p>');
  assert.doesNotMatch(card(m, { state: 'wrong' }, { ms: before }), /data-claim2/);
  assert.match(card(m, LIVE(), { ms: before }), /data-claim2/, 'a list that is out is shown whatever the clock says');
  assert.match(card(m, LIVE(), { ms: after }), /data-claim2/, 'and claimable after the season\'s last day');
  assert.equal(card(m, LIVE({ owed: 3n * 10n ** 15n, earned: 3n * 10n ** 15n, claimed: 0n })).match(/Claim [^<]*/)[0], 'Claim 0.003 TAC, season 2', 'a small amount keeps its digits');
});

test('season 2\'s claim: one transaction to season 2\'s distributor, with the list\'s total and the account\'s proof, after the contract has been asked and not refused', async () => {
  const m = mod();
  w.s2.claim = live({ body: claimBody(D2, 7n * E18, 2n * E18, [A, B]) });
  const hash = await m.claimSeason2({ addr: USER }, 5n * E18);
  assert.equal(hash, TX);
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].to, D2, 'season 2\'s distributor, as this page has it written');
  assert.equal('0x' + w.sent[0].data, claimData(7n * E18, [A, B]), 'claim(uint256,bytes32[]) with the total and the proof');
  assert.equal(w.sent[0].via, 'wallet'); assert.equal(w.sent[0].label, 'Claim 5 TAC from points, season 2');
  const order = w.events.filter(([, to]) => String(to).toLowerCase() === D2_LC).map(([k]) => k);
  assert.deepEqual(order, ['eth_call', 'send'], 'asked of the contract first, then sent');
  assert.equal(w.calls.find((c) => String(c.to).toLowerCase() === D2_LC).from, USER, 'asked as the account that will send it');
  assert.ok(!w.events.some(([, to]) => String(to).toLowerCase() === D1_LC), 'season 1\'s distributor was not touched');
  assert.equal(s2Calls().length, 1, 'one read of the claim, at the press');
});

test('season 2\'s claim from the Tacit key goes by the key, and from a wallet by the wallet', async () => {
  w.s2.claim = live();
  await mod({ acct: USER }).claimSeason2({ addr: USER }, 6n * E18);
  assert.equal(w.sent[0].via, 'tacit');
  w.sent.length = 0;
  await mod({ acct: OTHER }).claimSeason2({ addr: USER }, 6n * E18);
  assert.equal(w.sent[0].via, 'wallet');
});

test('season 2\'s claim sends nothing when the answer is missing, names another distributor, or carries no usable proof; each says so in words', async () => {
  const m = mod();
  const refuse = async (spec, re, why) => {
    w.sent.length = 0; w.calls.length = 0; w.events.length = 0; w.s2.claim = spec;
    await assert.rejects(m.claimSeason2({ addr: USER }, 5n * E18), (e) => { assert.match(e.message, re, why); assert.equal(e.said, true, `${why}: its words are shown as they are`); return true; });
    assert.deepEqual(w.sent, [], `${why}: nothing sent`); assert.deepEqual(w.calls, [], `${why}: the contract was not asked either`);
  };
  for (const spec of [{ status: 502 }, { throws: true }, { empty: true }, { hang: true }, { body: null }]) await refuse(spec, /^Could not read your claim just now\. Nothing was sent/, JSON.stringify(spec));
  for (const named of [D1, D1_LC, OTHER, null, undefined]) await refuse({ body: claimBody(named, 7n * E18, 0n, [A]) }, /^Claiming is not available right now\. Nothing was sent\.$/, `names ${named}`);
  await refuse({ body: {} }, /^Claiming is not available right now/, 'no distributor');
  for (const proof of [null, [], 'x', [A.slice(0, -1)], ['0x' + 'g'.repeat(64)], Array(65).fill(A)]) await refuse({ body: claimBody(D2, 7n * E18, 0n, proof) }, /^There is nothing left to claim here\.$/, `proof ${JSON.stringify(proof)?.slice(0, 30)}`);
  await refuse({ body: claimBody(D2, 0n, 0n, [A]) }, /^There is nothing left to claim here\.$/, 'a total of 0');
  await refuse({ body: claimBody(D2, 'abc', 0n, [A]) }, /^There is nothing left to claim here\.$/, 'a total that is not digits');
});

test('the contract\'s refusal, or no word from it, stops season 2\'s claim: nothing is sent, and a refusal that is not about the list is not retried', async () => {
  const m = mod();
  w.s2.claim = live();
  w.revert = () => '12345678';
  await assert.rejects(m.claimSeason2({ addr: USER }, 5n * E18), (e) => e.code === 3);
  assert.deepEqual(w.sent, []); assert.equal(s2Calls().length, 1, 'not read again for a refusal that is not about the list');
  w.revert = null;
  const call = w.call;
  w.call = async (c) => { if (String(c.data).startsWith('0x2f52ebb7')) throw new Error('Ethereum is unreachable'); return call(c); };
  await assert.rejects(m.claimSeason2({ addr: USER }, 5n * E18), /unreachable/);
  assert.deepEqual(w.sent, [], 'with no answer from the chain to the check, nothing is sent');
});

test('a list replaced since the page read it: the claim is read once more at the press, and a stale proof is not sent', async () => {
  const m = mod();
  let reads = 0;
  w.s2.claim = { body: null };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (/\/s2\/claim\//.test(String(url))) { reads++; w.s2.claim = { body: claimBody(D2, 7n * E18, 0n, reads === 1 ? [A] : [B]) }; }
    return origFetch(url, init);
  };
  w.revert = (call) => (call.data.includes(A.slice(2)) ? '7ca55c77' : null);      // the contract refuses the first proof (BadProof) and takes the second
  const hash = await m.claimSeason2({ addr: USER }, 7n * E18);
  globalThis.fetch = origFetch;
  assert.equal(hash, TX); assert.equal(reads, 2, 'the claim was read again, once');
  assert.equal(w.sent.length, 1); assert.equal('0x' + w.sent[0].data, claimData(7n * E18, [B]), 'and the fresh proof is the one that was sent');
  const asked = w.calls.filter((c) => String(c.to).toLowerCase() === D2_LC);
  assert.equal(asked.length, 2, 'asked of the contract for each');
  assert.ok(asked.every((c) => c.from === USER), 'each as the account that will send it');
  // refused again: no third read, nothing sent
  w.sent.length = 0; reads = 0; w.revert = () => '7ca55c77';
  globalThis.fetch = async (url, init) => { if (/\/s2\/claim\//.test(String(url))) reads++; return origFetch(url, init); };
  w.s2.claim = live();
  await assert.rejects(m.claimSeason2({ addr: USER }, 7n * E18), (e) => m.revertText(e) === m.REVERTS['7ca55c77'] && /did not check out/.test(m.revertText(e)));
  globalThis.fetch = origFetch;
  assert.equal(reads, 2, 'one more read and no more'); assert.deepEqual(w.sent, [], 'a proof the contract refuses twice is never sent');
  // nothing owed any more (claimed elsewhere): the same, and it says so
  w.sent.length = 0; w.revert = () => '797dba54';
  await assert.rejects(m.claimSeason2({ addr: USER }, 7n * E18), (e) => m.revertText(e) === m.REVERTS['797dba54'] && /Nothing to claim yet/.test(m.revertText(e)));
  assert.deepEqual(w.sent, []);
});

test('the sheet draws season 2 after season 1\'s lines, takes its button from its own attribute, and reads a looked-up address\'s season 2 too', () => {
  const card1 = cut(sheets, 'const card = (r, i, watch = false) => html`', 'history(r)}\n      </div>`;', 'the card');
  assert.ok(card1.indexOf('Claimed so far') < card1.indexOf('season2Block(r, i, watch)') && card1.indexOf('season2Block(r, i, watch)') < card1.indexOf('nextTier(r)'), 'season 2\'s lines come after season 1\'s earned and claimed lines');
  assert.match(sheets, /\$\$\('\[data-claim2\]', el\)\.forEach\(\(b\) => b\.onclick = \(\) => busy\(b, async \(run\) => \{[\s\S]*?claimSeason2\(row, owed\)/, 'its button runs its own claim');
  assert.match(sheets, /\$\$\('\[data-claim\]', el\)\.forEach\(\(b\) => b\.onclick = \(\) => busy\(b, async \(run\) => \{\n    try \{\n      let row = rows\[Number\(b\.dataset\.claim\)\], hash;\n      try \{ hash = await claimPoints\(row\); \}/, 'season 1\'s button is wired as it was, to claimPoints');
  assert.ok(!/data-claim2/.test(cut(sheets, 'const card = (r, i, watch = false) => html`', 'season2Block(r, i, watch)', 'the card up to season 2').replace(/season2Block/g, '')), 'season 1\'s lines name no season 2 button');
  assert.match(sheets, /PTS\.look = row\.read \? \{ addr, row \} : \{ addr, err: 'Could not read that address\. Try again\.' \};\n    if \(row\.read\) loadSeason2\(\[addr\]\);/, 'a looked-up address\'s season 2 is read once its season 1 row is in');
  assert.match(sheets, /await loadSeason2\(\[row\.addr\], true\); rerender\('pts'\); say\(\$\('#pts-status'\), html`<span class="ok">Claimed\.<\/span>/, 'after a claim lands the row is read again');
});

test('in the page\'s module, season 2 is asked for after season 1\'s rows are in, and not waited for', () => {
  const rp = cut(main, 'async function readPoints(current) {', 'load.pts = ', 'readPoints');
  const at = rp.indexOf('Object.assign(PTS, { at: Date.now(), key, rows, board: lb, day, pulse });'), ask = rp.indexOf('loadSeason2(rows.map((r) => r.addr), true);');
  assert.ok(at > 0 && ask > at, 'after season 1\'s rows are committed and drawn');
  assert.ok(!/await\s+loadSeason2|return\s+loadSeason2|Promise\.all\([^)]*loadSeason2|\.then\([^)]*loadSeason2/.test(rp), 'and nothing waits for it');
  assert.equal((rp.match(/loadSeason2/g) || []).length, 1);
});

// ── what season 2 pays this wallet so far today (the Points row once season 1's own day is over) ──
test('today so far: the Starfish points\' day for this wallet, 0 for one that is not in the ledger, and nothing known when nothing could be read', async () => {
  const sf = { ledger: { accounts: [{ address: USER, unlocking: 100, points: 120 }] } };
  const m = mod({ sf });
  assert.equal(await m.readToday2(USER), 2500000000000000000n, 'a wallet in the ledger: its Starfish day, in wei');
  assert.equal(await m.readToday2(OTHER), 0n, 'a wallet not in it: 0, which is a read that went through');
  assert.equal(await mod({ sf: null }).readToday2(USER), null, 'nothing read at all is not 0');
  await m.loadToday2([USER, OTHER]);
  assert.equal(m.today2Of([{ addr: USER }, { addr: OTHER }]), 2500000000000000000n, 'the row\'s sum over the wallets it shows');
  assert.equal(m.today2Of([{ addr: OTHER }]), 0n);
});
