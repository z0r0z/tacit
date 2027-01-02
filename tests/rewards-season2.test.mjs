// The rewards page (dapp/rewards/app.js) and the owed dot (dapp/trade/rewards-dot.js) with two seasons of points rewards. The page is not a module a test can load
// (it draws into a page of its own and imports by absolute path), so the source of what season 2 added is cut out of it and run here, as the other page tests do
// (pending-tx-pages.test.mjs), with the page's own helpers cut out beside it and a fake world (tests/lib/points-world.mjs) in place of the services and the chain.
//   node --test tests/rewards-season2.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, claimBody, claimData, norm, sleep, defer, USER, D1, D2, E18, h32, API } from './lib/points-world.mjs';

const page = readFileSync(new URL('../dapp/rewards/app.js', import.meta.url), 'utf8');
const cut = (from, to, what, text = page) => { const a = text.indexOf(from), b = text.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `${what} is where this test expects it`); return text.slice(a, b); };
const A = h32('aa'), B = h32('bb'), ONE = h32('11');
const D1_LC = D1.toLowerCase(), D2_LC = D2.toLowerCase();

// The page's own source, in the order the page has it
const SRC = [
  cut('const NO_SEND =', 'const $ = (s)', 'the constants'),
  cut('const within = ', 'const connect = makeConnect(', 'the reads'),
  cut('function tac(wei', 'const day = (sec)', 'tac()'),
  cut('const kept = new Map();', 'function identify(raw)', 'keep()'),
  cut('const claimedOn = ', 'const readAirdrop = ', 'claimedOn and season 1\'s read'),
  cut('// ── Season 2 ──', '// ── end Season 2 ──', 'the season 2 block'),
  cut('const figure = ', 'const sendTo = ', 'figure, lone and claimUi'),
  cut('const word = (n)', 'const txLink', 'word()'),
  cut('async function pointsTx(', 'let claiming = false;', 'pointsTx'),
].join('\n');
const exportsOf = 'return { POTS, NO_SEND, API, DISTRIBUTOR, SEASON1, SEASON2, SOON2, START2, DAYS2, kept, keep, claimedOn, readPoints, readSeason2, season2Row, owed2, claimed2, pointsTx, tac, get, day2, settle2, clock2, todayKv2, claimUi, seen: (f) => { asSeen = true; try { return f(); } finally { asSeen = false; } } };';

let w, buttons;
beforeEach(() => { w = world(); buttons = true; });
afterEach(() => { const open = w.open(); w.restore(); assert.deepEqual(open, [], 'nothing that names an account is asked for beside the private route'); });
// the page's helpers, over the fake world: `call` is the chain, `wallet` records what it is asked to send
function mod() {
  const wallet = { available: () => (buttons ? [{}] : []), sendTx: async (tx) => w.eth.sendTx(tx) };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return new Function('fetch', 'AbortSignal', 'call', 'wallet', 'esc', 'ownFetch', 'ownJson', `${SRC}\n${exportsOf}`)(globalThis.fetch, AbortSignal, w.call, wallet, esc, w.own.ownFetch, w.own.ownJson);
}
const live = (over = {}) => ({ body: claimBody(D2, 7n * E18, 1n * E18, [A, B]), ...over });

test('the page names both distributors, season 2\'s as the contract has it, and neither can be sent TAC by "Claim to"', () => {
  const m = mod();
  assert.equal(m.SEASON1.distributor, D1); assert.equal(m.SEASON2.distributor, D2);
  assert.equal(m.SEASON1.path, ''); assert.equal(m.SEASON2.path, 's2/');
  assert.ok(m.NO_SEND.includes(D1_LC) && m.NO_SEND.includes(D2_LC), 'TAC sent to either distributor could not be recovered');
  assert.ok(m.NO_SEND.every((a) => a === a.toLowerCase()), 'compared in lower case');
});

test('season 2 has nothing yet: no answer is not remembered, an empty answer is the neutral row, neither is an error', async () => {
  const m = mod();
  for (const spec of [{ status: 502 }, { status: 404 }, { throws: true }, { empty: true }, { hang: true }, { body: null }]) {
    m.kept.clear(); w.s2.claim = spec;
    assert.equal(await m.readSeason2(USER), null, `${JSON.stringify(spec)}: no answer`);
    assert.equal(m.kept.size, 0, 'and it is not kept, so the next look asks again');
    assert.match(norm(m.season2Row(null, USER)), /^<div class="rw none"><h3>Season 2<\/h3><p class="st mute">Season 2 starts December 22<\/p><\/div>$/);
  }
  for (const body of [{}, { distributor: null, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null }, [], 'x', 5]) {
    m.kept.clear(); w.s2.claim = { body };
    const s = await m.readSeason2(USER);
    assert.deepEqual(s, { state: 'off' }, JSON.stringify(body));
    assert.match(m.season2Row(s, USER), /Season 2 starts December 22/);
    assert.doesNotMatch(m.season2Row(s, USER), /button|warn|could not|error/i);
  }
  // (the chain is asked at once, beside the service and not after it: what season 2's own distributor has paid this account, and nothing else)
  assert.deepEqual(w.calls, [], 'no other chain read for any of it');
  assert.ok(w.reads.length > 0 && w.reads.every((r) => r.to === D2 && r.data === `0xc884ef83${USER.slice(2).padStart(64, '0')}`), 'only claimed(account) on season 2\'s distributor');
});

test('season 2 before and after its first day: the neutral line says when it starts; from the first day, a service with no list yet is "points are still being counted" and one that did not answer is said to be unread, with a way to ask again; once it answers, "Nothing earned yet", or a total of 0 with what is earning', async () => {
  const m = mod();
  const before = Date.parse('2026-12-21T23:59:59Z'), first = Date.parse('2026-12-22T00:00:00Z');
  w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };                                  // the service is up, names its distributor, has nothing published yet
  const zero = await m.readSeason2(USER);
  assert.deepEqual(zero, { state: 'live', earned: 0n, claimed: 0n, owed: 0n, unread: false });
  for (const s of [null, { state: 'off' }, zero]) assert.equal(norm(m.season2Row(s, USER, before)), '<div class="rw none"><h3>Season 2</h3><p class="st mute">Season 2 starts December 22</p></div>', 'before the first day: when it starts');
  assert.equal(norm(m.season2Row({ state: 'off' }, USER, first)), '<div class="rw none"><h3>Season 2</h3><p class="st mute">Season 2 has started. Points are still being counted.</p></div>', 'from the first day, with nothing published');
  assert.equal(norm(m.season2Row(null, USER, first)), '<div class="rw next"><h3>Season 2</h3><p class="st warn">Could not read season 2. Try again in a moment.</p><button class="act" type="button" data-again="2">Check again</button></div>', 'and with no answer: there may be TAC to claim, so it is not said to be still counting');
  // from the first day, with the service answering and nothing earning: one quiet line under the season's day
  assert.equal(norm(m.season2Row(zero, USER, first)), '<div class="rw none s2"><h3>Season 2<span class="tag on">Day 1 of 90</span></h3><p class="st mute">Nothing earned yet</p></div>');
  // and with something earning: a total of 0, when the day settles, and what is earning
  const html = norm(m.season2Row(zero, USER, first, { sf: { points: 2, unlocking: 30, perDay: 0.5 }, pool: null, wei: 0n }));
  assert.match(html, /^<div class="rw s2"><h3>Season 2<span class="tag on">Day 1 of 90<\/span><\/h3><p class="fig num"><span class="cu" data-to="0" data-text="0">0<\/span><small>TAC<\/small><\/p><p class="st mute clock">Today’s TAC is claimable in 25 h \(00:30 UTC\)<\/p><div class="x"><p class="xh">Earning now<\/p><dl class="kv"><div><dt>Starfish points<\/dt><dd class="num"><span class="by">2\.0 unlocked · 30\.0 unlocking<\/span> <b>≈ 0\.50 TAC a day<\/b><\/dd><\/div><\/dl><\/div><\/div>$/);
  assert.doesNotMatch(html, /button|<a |warn|could not|error|unavailable|starts December/i);
  assert.equal(m.owed2(zero), 0n); assert.equal(m.claimed2(zero), 0n);
  const wrong = norm(m.season2Row({ state: 'wrong' }, USER, first));
  assert.match(wrong, /Claiming is not available right now\./); assert.doesNotMatch(wrong, /counted/);
  w.s2.claim = live(); m.kept.clear();
  const reward = norm(m.season2Row(await m.readSeason2(USER), USER, first));
  assert.match(reward, /Claim 7 TAC/); assert.doesNotMatch(reward, /counted/, 'a reward on show is not "still being counted"');
});

test('a service that is down does not stay "off": once it answers, the next look shows it', async () => {
  const m = mod();
  w.s2.claim = { status: 502 };
  assert.equal(await m.readSeason2(USER), null);
  w.s2.claim = live();
  assert.equal((await m.readSeason2(USER)).state, 'live');
});

test('season 2 with a proof: its earned total, what its own distributor says is paid, and what is left to claim', async () => {
  const m = mod();
  w.s2.claim = live(); w.claimed[D2_LC] = { [USER]: 2n * E18 };                       // the service says 1 TAC claimed; the chain, 2
  const s = await m.readSeason2(USER);
  assert.deepEqual(s, { state: 'live', earned: 7n * E18, claimed: 2n * E18, owed: 5n * E18, unread: false }, 'the chain\'s word is taken over the service\'s');
  const reads = w.log.filter((r) => r.url.includes('/claim/')).map((r) => r.url);
  assert.deepEqual(reads, [`${API}/s2/claim/${USER}?chain=0`], 'one read, of season 2\'s own service, for the proof without the service\'s read of the chain');
  assert.ok(w.log.every((r) => r.init.road === 'all' && r.init.headers === undefined && r.init.method === undefined), 'by the private route, with no headers of its own');
  const html = norm(m.season2Row(s, USER, Date.parse('2026-12-24T12:00:00Z')));
  assert.match(html, /^<div class="rw s2"><h3>Season 2<span class="tag on">Day 3 of 90<\/span><\/h3><p class="fig num"><span class="cu" data-to="5" data-text="5">5<\/span><small>TAC<\/small><\/p>/, 'the figure is what is left to claim');
  assert.match(html, /<p class="st mute clock">Today’s TAC is claimable in 13 h \(00:30 UTC\)<\/p>/);
  assert.match(html, /<p class="st mute">7 TAC earned · 2 TAC claimed<\/p>/, 'what it came to in all; what is left is the figure, and the button says it');
  assert.doesNotMatch(html, /Earning now/, 'nothing is said of today when nothing was read of it');
  assert.match(html, new RegExp(`<button class="act" type="button" data-claim="points2" data-addr="${USER}" data-amt="5" data-wei="${5n * E18}">Claim 5 TAC</button>`));
});

test('the claimed(address) read goes to the season\'s own distributor, never the other\'s', async () => {
  const m = mod();
  w.s2.claim = live(); w.claimed[D1_LC] = { [USER]: 7n * E18 }; w.claimed[D2_LC] = { [USER]: 0n };   // season 1's account is fully paid; season 2's is not
  const s = await m.readSeason2(USER);
  assert.equal(s.owed, 7n * E18, 'season 1\'s paid-out total does not touch season 2');
  assert.equal(await m.claimedOn(USER), 7n * E18, 'and the default read is season 1\'s, as it was');
  assert.equal(await m.claimedOn(USER, D2), 0n);
  w.s2.claim = live(); m.kept.clear(); w.claimed[D2_LC] = { [USER]: 7n * E18 };
  assert.equal((await m.readSeason2(USER)).owed, 0n, 'fully paid by its own distributor: nothing left, however much season 1 paid');
});

test('an account with nothing earned in season 2: the one chain read is not waited for, and a chain that fails is not "unavailable"', async () => {
  const m = mod();
  w.s2.claim = { body: claimBody(D2, 0n, 0n, null) }; w.claimedFails = true;
  assert.deepEqual(await m.readSeason2(USER), { state: 'live', earned: 0n, claimed: 0n, owed: 0n, unread: false });
  assert.equal(m.season2Row(await m.readSeason2(USER), USER).includes('data-claim'), false);
  assert.equal(w.reads.length, 1, 'kept: the second look asked nothing again');
});

test('the chain is asked beside season 2\'s service, not after it: the read is out before the service has answered', async () => {
  const m = mod();
  const d = defer(); w.s2.claim = { defer: d }; w.claimed[D2_LC] = { [USER]: 3n * E18 };
  const reading = m.readSeason2(USER);
  await sleep(0);
  assert.deepEqual(w.reads.map((r) => r.to), [D2], 'claimed(account) is already asked of season 2\'s distributor');
  d.resolve(live());
  assert.deepEqual(await reading, { state: 'live', earned: 7n * E18, claimed: 3n * E18, owed: 4n * E18, unread: false });
  assert.equal(w.reads.length, 1, 'and it is asked once');
});

test('when the chain cannot be read, season 2 says "unavailable" and offers to check again, not a claim', async () => {
  const m = mod();
  w.s2.claim = live(); w.claimedFails = true;
  const s = await m.readSeason2(USER);
  assert.equal(s.unread, true); assert.equal(s.owed, 6n * E18, 'it falls back to the service\'s own claimed figure');
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/s2/claim/${USER}?chain=0`, `${API}/s2/claim/${USER}`], 'which is asked for only now that the chain did not answer here');
  const html = norm(m.season2Row(s, USER));
  assert.match(html, /<p class="st mute">7 TAC earned · what is left to claim is unavailable right now<\/p>/);
  assert.match(html, /data-again="2">Check again<\/button>/); assert.doesNotMatch(html, /data-claim/);
});

test('the proof is asked for without the service\'s read of the chain: the same numbers from a service that knows the flag and one that does not', async () => {
  for (const flagIgnored of [false, true]) {
    w.restore(); w = world(); w.flagIgnored = flagIgnored;
    const m2 = mod();
    w.s2.claim = live(); w.claimed[D2_LC] = { [USER]: 3n * E18 };                     // the service would say 1 TAC claimed; the chain says 3
    assert.deepEqual(await m2.readSeason2(USER), { state: 'live', earned: 7n * E18, claimed: 3n * E18, owed: 4n * E18, unread: false }, `flag ignored ${flagIgnored}: the chain's word`);
    assert.deepEqual(w.log.map((r) => r.url), [`${API}/s2/claim/${USER}?chain=0`], 'one read of the service, none for its reading of the chain');
    // the chain down here: the service's reading is asked for, once, and only for an address with something earned
    m2.kept.clear(); w.log.length = 0; w.claimedFails = true;
    assert.deepEqual(await m2.readSeason2(USER), { state: 'live', earned: 7n * E18, claimed: 1n * E18, owed: 6n * E18, unread: true });
    assert.deepEqual(w.log.map((r) => r.url), [`${API}/s2/claim/${USER}?chain=0`, `${API}/s2/claim/${USER}`]);
    m2.kept.clear(); w.log.length = 0; w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };
    assert.deepEqual(await m2.readSeason2(USER), { state: 'live', earned: 0n, claimed: 0n, owed: 0n, unread: false });
    assert.equal(w.log.length, 1, 'nothing earned: nothing more to ask');
    // and the service's reading failing too leaves what is shown at nothing claimed, still not offered to claim
    m2.kept.clear(); w.log.length = 0; w.s2.claim = live();
    const real = globalThis.fetch;
    globalThis.fetch = (url, init) => (String(url).endsWith(`/s2/claim/${USER}`) ? Promise.reject(new Error('down')) : real(url, init));
    const m3 = mod();
    const s = await m3.readSeason2(USER);
    globalThis.fetch = real;
    assert.deepEqual(s, { state: 'live', earned: 7n * E18, claimed: 0n, owed: 7n * E18, unread: true });
    assert.match(norm(m3.season2Row(s, USER)), /data-again="2">Check again<\/button>/); assert.doesNotMatch(m3.season2Row(s, USER), /data-claim/);
    // the claim itself needs the proof and the amount alone
    w.claimedFails = false; w.log.length = 0;
    await m2.pointsTx(USER, m2.SEASON2);
    assert.deepEqual(w.sent, [{ to: D2, data: claimData(7n * E18, [A, B]), from: USER }], 'the calldata is the proof and the published amount, whatever the answer says of what was claimed');
  }
});

test('season 1 is read the same way: the proof without the service\'s read of the chain, and the service\'s reading only when the chain did not answer here', async () => {
  for (const flagIgnored of [false, true]) {
    w.restore(); w = world(); w.flagIgnored = flagIgnored;
    const m = mod();
    w.s1.points = { body: { points: 420 } }; w.s1.claim = { body: claimBody(D1, 9n * E18, 2n * E18, [ONE]) }; w.claimed[D1_LC] = { [USER]: 4n * E18 };   // the service would say 2 TAC claimed; the chain says 4
    assert.deepEqual(await m.readPoints(USER), { points: 420, earned: 9n * E18, claimed: 4n * E18, owed: 5n * E18, unread: false }, `flag ignored ${flagIgnored}: the chain's word`);
    assert.deepEqual(w.log.map((r) => r.url).sort(), [`${API}/claim/${USER}?chain=0`, `${API}/points/${USER}`], 'the service is asked for the points and the proof, not for its reading of the chain');
    assert.deepEqual(w.reads.map((r) => r.to.toLowerCase()), [D1_LC], 'and the chain for what season 1\'s distributor paid');
    m.kept.clear(); w.log.length = 0; w.claimedFails = true;
    assert.deepEqual(await m.readPoints(USER), { points: 420, earned: 9n * E18, claimed: 2n * E18, owed: 7n * E18, unread: true }, 'the chain down here: the service\'s reading is what is shown, and nothing is offered to claim');
    assert.deepEqual(w.log.map((r) => r.url).sort(), [`${API}/claim/${USER}`, `${API}/claim/${USER}?chain=0`, `${API}/points/${USER}`]);
    m.kept.clear(); w.log.length = 0; w.s1.claim = { body: claimBody(D1, 0n, 0n, null) };
    assert.deepEqual(await m.readPoints(USER), { points: 420, earned: 0n, claimed: 0n, owed: 0n, unread: false });
    assert.equal(w.log.length, 2, 'nothing earned: nothing more to ask');
    m.kept.clear(); w.s1.claim = { status: 502 };
    assert.equal((await m.readPoints(USER)).error, true, 'no answer is a read that failed, as before');
  }
});

test('with the private route down, neither season is read: season 1 says why, season 2 is no answer, a claim sends nothing, and nothing is asked for in the open', async () => {
  const m = mod();
  w.s1.points = { body: { points: 420 } }; w.s1.claim = { body: claimBody(D1, 9n * E18, 0n, [ONE]) }; w.s2.claim = live(); w.roadDown = true;
  assert.deepEqual(await m.readPoints(USER), { error: true, why: 'the private route did not answer' });
  assert.equal(await m.readSeason2(USER), null);
  for (const season of [m.SEASON1, m.SEASON2]) await assert.rejects(m.pointsTx(USER, season), /Could not read your claim just now\. Nothing was sent/);
  assert.deepEqual(w.log, []); assert.deepEqual(w.sent, []); assert.equal(m.kept.size, 0, 'nothing of it is kept');
  w.roadDown = false;
  assert.equal((await m.readPoints(USER)).points, 420); assert.equal((await m.readSeason2(USER)).state, 'live', 'and the next look reads both');
});

test('a distributor that is not season 2\'s is not shown or claimed, whatever else it says', async () => {
  const m = mod();
  for (const wrong of [D1, '0x' + 'de'.repeat(20), 'x']) {
    m.kept.clear(); w.s2.claim = { body: { ...claimBody(D2, 7n * E18, 0n, [A, B]), distributor: wrong } };
    const s = await m.readSeason2(USER);
    assert.deepEqual(s, { state: 'wrong' }, wrong);
    const html = norm(m.season2Row(s, USER));
    assert.match(html, /Claiming is not available right now\./);
    assert.doesNotMatch(html, /7 TAC|button/);
  }
  m.kept.clear(); w.s2.claim = { body: claimBody(D2_LC, 7n * E18, 0n, [A, B]) };
  assert.equal((await m.readSeason2(USER)).state, 'live', 'case does not matter');
});

test('a malformed proof leaves nothing to claim, however much is earned', async () => {
  const m = mod();
  for (const proof of [null, [], ['0x12'], [A, 'zz'], 'x']) {
    m.kept.clear(); w.s2.claim = { body: claimBody(D2, 7n * E18, 0n, proof) };
    assert.equal((await m.readSeason2(USER)).owed, 0n, JSON.stringify(proof));
  }
});

test('the season 2 claim: its own service, its own proof, simulated, then sent to season 2\'s distributor and no other', async () => {
  const m = mod();
  w.s1.claim = { body: claimBody(D1, 5n * E18, 0n, [ONE]) };                          // season 1 is claimable too, with another proof
  w.s2.claim = live();
  const hash = await m.pointsTx(USER, m.SEASON2);
  const data = claimData(7n * E18, [A, B]);
  assert.equal(hash, w.eth.sendTx && '0x' + 'ab'.repeat(32));
  assert.deepEqual(w.sent, [{ to: D2, data, from: USER }]);
  assert.deepEqual(w.events, [['eth_call', D2, data], ['send', D2, data]], 'simulated first, then sent');
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/s2/claim/${USER}?chain=0`], 'only season 2\'s service was asked, for the proof alone');
  assert.ok(!data.includes(ONE.slice(2)), 'none of season 1\'s proof in it');
});

test('the season 1 claim is what it was: the root of the API, its distributor, even beside a season 2 that is claimable', async () => {
  const m = mod();
  w.s1.claim = { body: claimBody(D1, 5n * E18, 0n, [ONE]) }; w.s2.claim = live();
  await m.pointsTx(USER);
  const data = claimData(5n * E18, [ONE]);
  assert.deepEqual(w.sent, [{ to: D1, data, from: USER }]);
  assert.deepEqual(w.events, [['eth_call', D1, data], ['send', D1, data]]);
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/claim/${USER}?chain=0`], 'season 1\'s service only');
  assert.ok(!data.includes(A.slice(2)) && !data.includes(B.slice(2)));
  // and, as before, it does not ask its service to name the distributor: the target is the page's own
  w.sent.length = 0; w.events.length = 0;
  const { distributor, ...unnamed } = claimBody(D1, 5n * E18, 0n, [ONE]);
  w.s1.claim = { body: unnamed };
  await m.pointsTx(USER, m.SEASON1);
  assert.equal(w.sent[0].to, D1);
});

test('a season 2 claim whose service names another distributor, or none, is refused before anything is simulated or sent', async () => {
  const m = mod();
  for (const body of [{ ...claimBody(D2, 7n * E18, 0n, [A, B]), distributor: D1 }, { ...claimBody(D2, 7n * E18, 0n, [A, B]), distributor: null }, { ...claimBody(D2, 7n * E18, 0n, [A, B]), distributor: undefined }]) {
    w.s2.claim = { body };
    await assert.rejects(m.pointsTx(USER, m.SEASON2), /Claiming is not available right now\. Nothing was sent\./);
  }
  w.s2.claim = { status: 502 };
  await assert.rejects(m.pointsTx(USER, m.SEASON2), /Could not read your claim just now\. Nothing was sent/);
  assert.deepEqual(w.sent, []); assert.deepEqual(w.events, []);
});

test('a refused simulation stops the claim and says why; a root that moved is read again once', async () => {
  const m = mod();
  w.s2.claim = live();
  w.revert = () => '797dba54';
  await assert.rejects(m.pointsTx(USER, m.SEASON2), /Nothing left to claim here\./);
  w.revert = () => '9e87fac8';
  await assert.rejects(m.pointsTx(USER, m.SEASON2), /The contract would refuse this claim\. Nothing was sent\./);
  assert.deepEqual(w.sent, [], 'nothing was ever sent');
  w.log.length = 0; w.revert = () => '7ca55c77';                                       // the list moved under it: read again once, then told to wait
  await assert.rejects(m.pointsTx(USER, m.SEASON2), /The reward list just updated\. Try again in a minute\./);
  assert.equal(w.log.filter((r) => r.url.includes('/s2/claim/')).length, 2, 'read twice, no more');
  let n = 0; w.revert = () => (n++ === 0 ? '7ca55c77' : null);                         // and one that is fine the second time goes through
  w.events.length = 0;
  await m.pointsTx(USER, m.SEASON2);
  assert.equal(w.sent.length, 1);
});

test('a malformed claim answer is not simulated', async () => {
  const m = mod();
  for (const body of [claimBody(D2, 7n * E18, 0n, [A, 'zz']), claimBody(D2, 7n * E18, 0n, []), { ...claimBody(D2, 7n * E18, 0n, [A]), cumulativeAmount: 'abc' }, { ...claimBody(D2, 0n, 0n, [A]) }]) {
    w.s2.claim = { body };
    await assert.rejects(m.pointsTx(USER, m.SEASON2), /Nothing left to claim here\./);
  }
  assert.deepEqual(w.events, []);
});

test('with no wallet to press with, season 2 shows its amounts and no claim', async () => {
  const m = mod();
  w.s2.claim = live(); w.claimed[D2_LC] = { [USER]: 1n * E18 };
  buttons = false;
  const html = m.season2Row(await m.readSeason2(USER), USER);
  assert.match(html, /data-text="6">6<\/span>/); assert.match(html, /7 TAC earned · 1 TAC claimed</); assert.doesNotMatch(html, /data-claim|<a |<button/);
});

test('what this address is earning now: a line for each thing season 2 pays it for, dust left out, and shares under the minimum say so', () => {
  const m = mod();
  assert.equal(m.todayKv2(null), ''); assert.equal(m.todayKv2({ sf: null, pool: null, wei: 0n }), '');
  assert.equal(norm(m.todayKv2({ sf: { points: 10.3, unlocking: 46.8, perDay: 0.04 }, pool: null, wei: 0n })), '<div><dt>Starfish points</dt><dd class="num"><span class="by">10.3 unlocked · 46.8 unlocking</span> <b>≈ 0.04 TAC a day</b></dd></div>');
  assert.equal(norm(m.todayKv2({ sf: { points: 1234.4, unlocking: 0, perDay: null }, pool: null, wei: 0n })), '<div><dt>Starfish points</dt><dd class="num">1,234 unlocked</dd></div>', 'nothing unlocking, and no rate read: neither is said');
  assert.equal(norm(m.todayKv2({ sf: null, pool: { usd: 250, min: 20, perDay: 1.25 }, wei: 0n })), '<div><dt>TAC/ETH pool</dt><dd class="num"><span class="by">$250 of shares</span> <b>≈ 1.3 TAC a day</b></dd></div>');
  assert.equal(norm(m.todayKv2({ sf: null, pool: { usd: 12.5, min: 20, perDay: null }, wei: 0n })), '<div><dt>TAC/ETH pool</dt><dd class="num"><span class="by">$12.5 of shares</span> <b>under the $20 that earns</b></dd></div>');
  assert.equal(m.todayKv2({ sf: null, pool: { usd: 0.4, min: 20, perDay: null }, wei: 0n }), '', 'shares worth under a dollar are dust: no line');
  assert.equal(norm(m.todayKv2({ sf: null, pool: null, wei: 3n * E18 / 2n })), '<div><dt>.wei names</dt><dd class="num"><b>≈ 1.5 TAC today so far</b></dd></div>');
  const all = m.todayKv2({ sf: { points: 1, unlocking: 2, perDay: 3 }, pool: { usd: 100, min: 20, perDay: 2 }, wei: E18 });
  assert.deepEqual([...all.matchAll(/<dt>([^<]+)<\/dt>/g)].map((x) => x[1]), ['Starfish points', 'TAC/ETH pool', '.wei names'], 'in that order');
  assert.doesNotMatch(all, /<script|<a |<button/);
});

test('season 2\'s day and its settle clock: day 1 is 22 Dec, a day settles 30 minutes after midnight UTC', () => {
  const m = mod();
  const at = (t) => Date.parse(t);
  assert.equal(m.day2(at('2026-12-21T23:59:59Z')), 0); assert.equal(m.day2(at('2026-12-22T00:00:00Z')), 1);
  assert.equal(m.day2(at('2026-12-24T20:00:00Z')), 3); assert.equal(m.day2(at('2027-03-21T23:59:59Z')), 90); assert.equal(m.day2(at('2027-03-22T00:00:00Z')), 91);
  assert.equal(m.settle2(at('2026-12-24T20:00:00Z')), at('2026-12-25T00:30:00Z'));
  assert.equal(m.settle2(at('2026-12-25T00:10:00Z')), at('2026-12-26T00:30:00Z'), 'ten minutes into a day it is that day\'s settle that is waited for, not the one twenty minutes off');
  assert.equal(m.clock2(at('2026-12-24T20:40:00Z')), 'Today’s TAC is claimable in 4 h (00:30 UTC)');   // (3 h 50 min: said to the nearest hour from an hour and a half out)
  assert.equal(m.clock2(at('2026-12-24T23:45:00Z')), 'Today’s TAC is claimable in 45 min (00:30 UTC)');
});

test('the Earn list\'s heading: the season and its day, each row\'s own pot as soon as it is read, what all of it pays a day once all four are, and "ended" only after the last day', () => {
  const m = mod();
  // `got`: what has been read, one reading after the other
  const line = (got, now) => {
    const el = { '#pts-f': {}, '#pts-s': {}, '#pts-bar': { style: {} }, '#sf-f': {}, '#mine-f': {}, '#wei-f': {} }, realNow = Date.now;
    Date.now = () => Date.parse(now);
    try {
      new Function('got', '$', 'tac', 'dot', 'day2', 'DAYS2', 'POTS', 'SOON2', `${cut('const pots = {};', 'const noteTasks = ', 'notePots')}\nnotePots(); for (const g of got) notePots(g);`)(got, (s) => el[s], m.tac, (on) => (on ? '[on]' : '[off]'), m.day2, m.DAYS2, m.POTS, m.SOON2);
    } finally { Date.now = realNow; }
    return `${el['#pts-s'].innerHTML}|${el['#pts-f'].textContent}|${el['#pts-bar'].style.width}|${el['#sf-f'].textContent},${el['#mine-f'].textContent},${el['#wei-f'].textContent}`;
  };
  assert.deepEqual(Object.keys(m.POTS), ['starfish', 'lp', 'mine', 'wei'], 'the day\'s four pots');
  assert.equal(line([], '2026-12-21T23:59:59Z'), 'Season 2 starts December 22||0.0%|undefined,undefined,undefined', 'before its first day');
  assert.equal(line([], '2026-12-22T00:00:00Z'), '[on]Season 2 · Day 1 of 90||1.1%|undefined,undefined,undefined', 'the first day, before the service answers: the day, and no row is touched');
  assert.equal(line([{ mine: 0n }, { starfish: 666n * E18 }], '2026-12-24T20:00:00Z'), '[on]Season 2 · Day 3 of 90||3.3%|666,—,undefined', 'two of them read: their rows say so at once, and no sum is given for the rest');
  const pots = [{ starfish: 666n * E18 }, { lp: 333n * E18 }, { mine: 0n }, { wei: 1n * E18 }];
  assert.equal(line(pots, '2026-12-24T20:00:00Z'), '[on]Season 2 · Day 3 of 90|up to 1,000 TAC a day|3.3%|666,—,1', 'the service\'s pots, and a pot that pays nothing is a dash');
  assert.equal(line(pots, '2027-03-21T23:59:59Z'), '[on]Season 2 · Day 90 of 90|up to 1,000 TAC a day|100.0%|666,—,1', 'the last day');
  assert.equal(line(pots, '2027-03-22T00:00:00Z'), '[off]Season 2 has ended||100.0%|666,—,1', 'after the last day');
});

test('the NFT shop\'s row is part of the list from the start: there while the rewards are on, gone once they are off, and left as it is by a read that fails', () => {
  const el = { '#nft-row': {} };
  const note = new Function('$', `${cut('const noteShop = ', '// Starfish deposits earn points, and season 2', 'noteShop')}\nreturn noteShop;`)((s) => el[s]);
  const see = (v) => { note(v); return el['#nft-row'].hidden; };
  assert.deepEqual([see(null), see({ on: true }), see(null), see({ on: false }), see(null), see({ on: true })], [undefined, false, false, true, true, false]);
  assert.match(readFileSync(new URL('../dapp/rewards/index.html', import.meta.url), 'utf8'), /<a class="ern hi" id="nft-row" href="\/shop\/">/, 'it is on the page before anything is read, and leads to the shop');
});

test('a row drawn from what the browser saw last time carries no claim: its button only says it is checking', async () => {
  const m = mod();
  w.s2.claim = live();
  const s = await m.readSeason2(USER);
  const fresh = m.season2Row(s, USER), old = m.seen(() => m.season2Row(s, USER));
  assert.match(fresh, /data-claim="points2"/);
  assert.doesNotMatch(old, /data-claim|data-wei|data-addr|<a /);
  assert.match(old, /<button class="act" type="button" disabled data-checking>Checking…<\/button>/);
  assert.match(old, /data-text="7">7<\/span>/, 'the figure is shown');
  buttons = false;
  assert.doesNotMatch(m.seen(() => m.claimUi('points', 'Claim 1 TAC', USER, '/#points', '1', E18)), /href|data-claim/, 'nor a link to claim elsewhere');
  assert.match(m.season2Row(s, USER), /data-text="7"/); assert.doesNotMatch(m.seen(() => m.season2Row(s, USER)), /Checking/, 'with no wallet there is no button at all');
});

// ── the total, and what the dot is told ──
test('what is owed is the sum over the seasons: the total and the dot count season 2, and a season 2 that is not there is nothing', () => {
  const body = cut('const totLine = ', 'let farmNow', 'the total');
  const run = (t, account = USER) => {
    const told = [], painted = [];
    const f = new Function('$', 'out', 'W', 'rememberOwed', 'paint', 'paintNext', 'esc', 'tac', 'paintBoth', `${body}\ntot = ${JSON.stringify(t, (k, v) => (typeof v === 'bigint' ? `${v}n` : v)).replace(/"(\d+)n"/g, '$1n')};\nreturn () => paintTotal();`);
    f(() => ({}), { dataset: { address: USER } }, { account }, (a, on) => told.push([a, on]), (sel, html) => painted.push(html), () => {}, (s) => s, (v) => String(v / E18), () => {})();
    return { told, painted };
  };
  const dust = 10n ** 16n, none = { address: USER, bad: false };
  assert.deepEqual(run({ ...none, air: 0n, pts: 3n * dust / 2n, pts2: 0n, farm: 0n }).told, [[USER, true]], 'season 1 alone, as before');
  assert.deepEqual(run({ ...none, air: 0n, pts: dust / 2n, pts2: 0n, farm: 0n }).told, [[USER, false]], 'less than the dust: nothing');
  assert.deepEqual(run({ ...none, air: 0n, pts: dust / 2n, pts2: dust / 2n, farm: 0n }).told, [[USER, true]], 'each under the dust, together over it: the dot');
  assert.deepEqual(run({ ...none, air: 0n, pts: 0n, pts2: 3n * dust, farm: 0n }).told, [[USER, true]], 'season 2 alone');
  assert.deepEqual(run({ ...none, air: 0n, pts: 0n, pts2: 0n, farm: 0n }).told, [[USER, false]], 'a season 2 that is empty or down (0) changes nothing');
  assert.match(run({ ...none, air: 0n, pts: 2n * E18, pts2: 3n * E18, farm: E18 }).painted[0], /<b class="num">6<\/b>TAC to claim/, 'and the total is the sum');
  assert.equal(run({ ...none, air: 0n, pts: 0n, pts2: 3n * E18, farm: 0n }).painted[0], '', 'one thing to claim: its own row says how much');
  assert.equal(run({ ...none, air: 0n, pts: 0n, pts2: 0n, farm: 0n }).painted[0], 'Nothing to claim yet');
});

// ── the owed dot ──
const dotSrc = readFileSync(new URL('../dapp/trade/rewards-dot.js', import.meta.url), 'utf8')
  .replace(/^import \{ rpc \} from .*$/m, 'const rpc = (...a) => globalThis.__dot.rpc(...a);')
  .replace(/^import \{ ownJson \} from .*$/m, 'const ownJson = (...a) => globalThis.__dot.ownJson(...a);')
  .replace("import('/tac-airdrop.js')", 'Promise.resolve({ makeTacAirdrop: () => ({ status: async () => globalThis.__dot.airdrop() }) })')
  .replace("import('/vendor/tacit-deps.min.js')", 'Promise.resolve({ keccak_256: () => {} })');
assert.ok(!/from '\//.test(dotSrc), 'the dot\'s own imports are all replaced');
let nonce = 0;
async function dot({ address = USER } = {}) {
  const mem = new Map(); globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  globalThis.__dot = { rpc: async (m, [c]) => w.call(c), airdrop: async () => ({ claimable: false }), ownJson: w.own.ownJson };
  const m = await import(`data:text/javascript;base64,${Buffer.from(`${dotSrc}\n// ${++nonce}`).toString('base64')}`);
  const set = []; const run = () => m.owedDot(address, (on) => set.push(on));
  return { m, set, run, mem };
}
const owedBody = (d, cum, proof = [ONE]) => ({ body: claimBody(d, cum, 0n, proof) });

test('the dot: season 1 owing is enough, at once, and season 2 is not even asked', async () => {
  const d = await dot();
  w.s1.claim = owedBody(D1, 5n * E18); w.s2.claim = { hang: true };
  await d.run();
  assert.deepEqual(d.set, [true]);
  assert.equal(w.log.filter((r) => r.url.includes('/s2/')).length, 0, 'season 2 was never asked, so a slow one cannot hold the dot back');
});

test('the dot: the airdrop being claimable is enough, season 2 is not asked', async () => {
  const d = await dot();
  w.s1.claim = { body: claimBody(D1, 0n, 0n, null) }; globalThis.__dot.airdrop = async () => ({ claimable: true });
  await d.run();
  assert.deepEqual(d.set, [true]); assert.equal(w.log.filter((r) => r.url.includes('/s2/')).length, 0);
});

test('the dot: season 2 owing lights it when season 1 owes nothing', async () => {
  const d = await dot();
  w.s1.claim = { body: claimBody(D1, 0n, 0n, null) }; w.s2.claim = owedBody(D2, 5n * E18);
  await d.run();
  assert.deepEqual(d.set, [true]);
  assert.equal(JSON.parse(d.mem.get('tacit-rewards-owed-v1')).on, true, 'and it is kept for the account');
  const s2 = w.log.filter((r) => r.url.includes('/s2/'));
  assert.deepEqual(s2.map((r) => r.url), [`${API}/s2/claim/${USER}`]);
  assert.ok(w.log.length === 2 && w.log.every((r) => r.init.road === 'near' && r.init.headers === undefined), 'both seasons by the private route, its forwarders alone: every page reads this mark');
});

test('the dot: the sum counts, each season under the dust and together over it', async () => {
  const d = await dot();
  w.s1.claim = owedBody(D1, 6n * 10n ** 15n); w.s2.claim = owedBody(D2, 6n * 10n ** 15n);   // 0.006 TAC each
  await d.run();
  assert.deepEqual(d.set, [true]);
  const e = await dot(); w.s2.claim = owedBody(D2, 3n * 10n ** 15n);                          // 0.006 + 0.003: under
  await e.run();
  assert.deepEqual(e.set, [false]);
});

test('the dot: season 2 down, slow, empty or naming another contract is nothing owed, and the dot is what it was', async () => {
  for (const s2 of [{ status: 502 }, { throws: true }, { empty: true }, { hang: true }, { body: null }, { body: {} }, owedBody(D1, 9n * E18), owedBody('0x' + 'de'.repeat(20), 9n * E18)]) {
    const d = await dot();
    w.log.length = 0; w.s1.claim = { body: claimBody(D1, 0n, 0n, null) }; w.s2.claim = s2;
    await d.run();
    assert.deepEqual(d.set, [false], JSON.stringify(s2).slice(0, 60));
    assert.equal(JSON.parse(d.mem.get('tacit-rewards-owed-v1')).on, false, 'remembered as nothing, as before');
  }
});

test('the dot: season 1 failing does not stop season 2 from lighting it, and season 1 is read as it always was', async () => {
  const d = await dot();
  w.s1.claim = { status: 502 }; w.s2.claim = owedBody(D2, 5n * E18);
  await d.run();
  assert.deepEqual(d.set, [true]);
  const e = await dot(); w.s1.claim = { status: 502 }; w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };
  await e.run();
  assert.deepEqual(e.set, [], 'with season 1 unread and nothing from season 2 it says nothing, as before');
  const f = await dot(); w.log.length = 0; w.s1.claim = owedBody(D1, 5n * E18);
  await f.run();
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/claim/${USER}`], 'season 1 reads the root of the API');
  assert.equal(w.calls.length, 0);
});

test('the dot: with the private route down it says nothing and remembers nothing, and asks nothing in the open', async () => {
  const d = await dot();
  w.s1.claim = owedBody(D1, 5n * E18); w.s2.claim = owedBody(D2, 5n * E18); w.roadDown = true;
  await d.run();
  assert.deepEqual(d.set, []); assert.equal(d.mem.size, 0); assert.deepEqual(w.log, []);
});

test('the dot: a season\'s paid-out total is read from that season\'s own distributor', async () => {
  const d = await dot();
  w.s1.claim = owedBody(D1, 5n * E18); w.s2.claim = owedBody(D2, 5n * E18);
  w.claimed[D1_LC] = { [USER]: 5n * E18 }; w.claimed[D2_LC] = { [USER]: 0n };              // season 1 is paid, season 2 is not
  await d.run();
  assert.deepEqual(d.set, [true], 'season 2 still owes 5 whatever season 1 was paid');
  const e = await dot();
  w.claimed[D2_LC] = { [USER]: 5n * E18 };                                                  // now both are paid
  await e.run();
  assert.deepEqual(e.set, [false]);
});

// ── claiming both seasons in one press ──
test('both seasons: season 2 is sent only after season 1 confirmed, a failed season 1 stops it, and the sum is shown', async () => {
  const body = cut('// both seasons in one press', 'const json = ', 'the both-seasons flow');
  const run = async (results) => {
    const calls = [], html = [], el = (k, wei) => ({ dataset: { addr: USER, wei: String(wei), claim: k }, isConnected: true });
    const b1 = el('points', 3n * E18), b2 = el('points2', 4n * E18), host = { innerHTML: '' }, done = { querySelector: () => null, insertAdjacentHTML: (_, h) => html.push(h) };
    const $ = (sel) => (sel === '#c-both' ? host : sel === '#done' ? done : sel.startsWith('#c-pts2') ? b2 : sel.startsWith('#c-pts') ? b1 : null);
    const claim = async (kind) => { calls.push(kind); return results.shift(); };
    const f = new Function('$', 'out', 'claim', 'esc', 'tac', `let claiming = false;\n${body}\nreturn { paintBoth, claimBoth };`)($, { dataset: { address: USER } }, claim, (s) => s, (v) => String(v / E18));
    f.paintBoth();
    const shown = host.innerHTML, btn = { textContent: 'x', disabled: false, isConnected: true };
    await f.claimBoth(USER, btn);
    return { calls, html, shown, btn };
  };
  const ok = await run([true, true]);
  assert.deepEqual(ok.calls, ['points', 'points2']);
  assert.match(ok.shown, /Claim both seasons · 7 TAC/);
  const stopped = await run([false, true]);
  assert.deepEqual(stopped.calls, ['points'], 'season 2 is not sent when season 1 did not confirm');
  const half = await run([true, false]);
  assert.deepEqual(half.calls, ['points', 'points2']);
  assert.match(half.html.join(''), /Season 1 went through\. Season 2 did not/);
  assert.equal(half.btn.textContent, 'x'); assert.equal(half.btn.disabled, false);
});

// ── season 1's row, now that season 1 is over ──
test('season 1\'s row: what is left to claim with a note that it does not expire, a quiet row when all of it is claimed, and no row for an address that was never in it', () => {
  const body = cut('const S1_NOTE =', 'let stakeOf = null;', 'season 1\'s note and row');
  const row = new Function('unread', 'lone', 'figure', 'tac', 'esc', 'claimUi', `${body}\nreturn pointsRow;`)((t, l, s) => `<unread ${s}|${t}|${l}>`,
    (t, l, c = 'mute') => `<lone ${t}|${l}|${c}>`, (n, text) => `<fig ${text}>`, (v) => String(v / E18), (s) => s, (kind, label) => `<claim ${kind}|${label}>`);
  const p = { points: 120.4, earned: 5n * E18, claimed: 1n * E18, owed: 4n * E18, unread: false };
  const owing = row(p, '0xabc');
  assert.match(owing, /^<div class="rw"><h3>Season 1<span class="tag">ended<\/span><\/h3><fig 4><p class="st mute"><span>120 points<\/span><span id="rank"><\/span><\/p>/);
  assert.match(owing, /<p class="st mute s1note">Ended 21 Dec\. What it earned stays yours to claim, with no deadline\. 1 TAC claimed so far\.<\/p><claim points\|Claim 4 TAC>/);
  assert.match(owing, /<details class="fold x" data-days="0xabc"><summary>Points by day<\/summary>/);
  assert.match(owing, /Earned from finished days<\/dt><dd class="num">5 TAC.*Claimed<\/dt><dd class="num">1 TAC.*To claim<\/dt><dd class="num">4 TAC/);
  assert.doesNotMatch(owing, /Today|keep paying|in progress|claimable in/, 'no "today" and no clock: nothing of it moves any more');
  assert.doesNotMatch(row({ ...p, claimed: 0n, owed: 5n * E18 }, '0xabc'), /claimed so far/);
  // the chain did not confirm what is left: the amount is not offered, the button reads again
  const unread = row({ ...p, unread: true }, '0xabc');
  assert.match(unread, /<button class="act" type="button" data-again>Check again<\/button>/); assert.doesNotMatch(unread, /<claim/); assert.match(unread, /To claim<\/dt><dd class="num">unavailable/);
  // all of it claimed: what the season came to, no figure and no button
  const done = row({ ...p, claimed: 5n * E18, owed: 0n }, '0xabc');
  assert.match(done, /^<div class="rw past"><h3>Season 1<span class="tag">ended<\/span><\/h3><p class="st mute"><span>120 points<\/span><span id="rank"><\/span><\/p><p class="st mute">5 TAC earned, all of it claimed<\/p><details/);
  assert.doesNotMatch(done, /<fig|<claim|button/);
  assert.match(row({ points: 3, earned: 0n, claimed: 0n, owed: 0n }, '0xabc'), /It ended on 21 Dec with nothing to claim here/);
  assert.equal(row({ points: 0, earned: 0n, claimed: 0n, owed: 0n }, '0xabc'), '', 'an address with nothing from season 1 gets no row');
  assert.equal(row({ error: true, why: 'HTTP 502' }, '0xabc'), '<unread 1|Season 1|Could not read season 1 (HTTP 502). Try again in a moment.>', 'a read that failed is said, not hidden as "nothing", with a way to ask again');
});

test('season 1\'s points by day: the days after its last one, which its service still counts, are not listed', async () => {
  const body = cut('async function paintDays(d) {', 'async function paintBoard() {', 'the by-day list');
  const draw = async (r) => {
    const el = { dataset: {}, isConnected: true, innerHTML: '' };
    const paintDays = new Function('keep', 'own', 'tac', 'dayName', `${body}\nreturn paintDays;`)((k, make) => make(), async () => r, (v) => String(Number(v) / 1e18), (n) => `d${n}`);
    await paintDays({ querySelector: () => el, dataset: { days: USER } });
    return el.innerHTML;
  };
  const days = [{ day: 20811, points: 1.13, tacWei: '0', settled: false }, { day: 20808, points: 1.38, tacWei: null, settled: true }, { day: 20804, points: 3.78, tacWei: String(2n * E18), settled: true }];
  const over = await draw({ startDay: 20719, programDays: 90, days });
  assert.doesNotMatch(over, /d20811|in progress/, 'day 20811 is after the 90th day (20808)');
  assert.match(over, /<span>d20808<\/span><b class="num">\+1\.38<\/b><span class="m">—<\/span>/); assert.match(over, /<span>d20804<\/span><b class="num">\+3\.78<\/b><span class="m">2 TAC<\/span>/);
  assert.match(await draw({ startDay: 20719, programDays: 90, days: [{ day: 20808, points: 2, tacWei: '0', settled: false }] }), /d20808.*in progress/, 'the last day itself is the season\'s');
  assert.match(await draw({ days }), /d20811.*in progress/, 'a service that does not say when the program ends: every day is listed, as before');
  const many = Array.from({ length: 20 }, (_, i) => ({ day: 20811 - i, points: 1, tacWei: null, settled: true }));
  assert.match(await draw({ startDay: 20719, programDays: 90, days: many }), /The latest 14 of 17 days\./, 'and the count is of the season\'s days');
  assert.match(await draw(null), /Could not load this/);
});

test('TAC/ETH pool shares put into the Tide Pool are part of what the pool line counts, as the campaign\'s own reading says', async () => {
  const esc = (s) => String(s), asked = [];
  let tide = null;
  const ownJson = async (path) => { asked.push(path); return path.startsWith('/s2/lp?address=') && tide ? { pools: [{ mineTideUsdWei: String(tide) }] } : null; };
  const open = async (url) => { throw new Error(`asked in the open: ${url}`); };
  // 10 of the pool's 1,000 shares in the wallet; the pool holds 500 ETH and 500 ETH worth of TAC, at 1,000 dollars an ETH: a share is 1,000 dollars
  let shares = 10n * E18;
  const m = new Function('fetch', 'AbortSignal', 'call', 'wallet', 'esc', 'sfWalletPerDay', 'lpPerUsd', 'readLpS2', 'readSfBucket', 'readSfPoints', 'POINTS_S2', 'farmFacts', 'spotNow', 'ownJson', `${SRC}\nreturn { readExtras2, kept };`)(
    open, AbortSignal, async (tx) => `0x${(tx.data.startsWith('0x70a08231') ? shares : 0n).toString(16).padStart(64, '0')}`, {}, esc, () => null, () => 0.001, async () => ({ minUsdWei: String(20n * E18) }), async () => null, async () => null, 'https://points.test',
    async () => ({ supply: 1000n * E18, r0: 500n * E18, r1: 500n * E18, tacEth: 1 }), async () => ({ ethUsd: 1000 }), ownJson);
  const read = async () => { m.kept.clear(); return (await m.readExtras2(USER, new AbortController().signal)).pool; };
  assert.equal((await read()).usd, 10_000);
  tide = 500n * E18;
  assert.equal((await read()).usd, 10_500);
  shares = 0n;
  assert.deepEqual(await read(), { usd: 500, min: 20, perDay: 0.5 }, 'all of it in the Tide Pool: still a line');
  assert.ok(asked.includes(`/s2/lp?address=${USER}`) && asked.includes(`/s2/points/${USER}`));
});

test('a figure that counts up never shows less than nothing, though its first frame can be timed from just before the start', () => {
  const body = cut('function countUp(el) {', 'function paint(sel, html) {', 'the count-up'), el = { dataset: { to: '0.22', text: '0.22' }, isConnected: true, textContent: '' }, frames = [];
  new Function('el', 'calm', 'performance', 'requestAnimationFrame', `${body}\ncountUp(el);`)(el, false, { now: () => 1000 }, (f) => frames.push(f));
  const seen = [996, 1000, 1200, 1700].map((at) => { frames.shift()(at); return el.textContent; });
  assert.deepEqual([seen[0], seen[1], seen[3]], ['0.00', '0.00', '0.22']); assert.ok(Number(seen[2]) > 0 && Number(seen[2]) < 0.22); assert.equal(el.dataset.settled, '1'); assert.equal(frames.length, 0);
  assert.match(readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8'), /function runCount\(el\) \{[\s\S]{0,900}?const k = Math\.min\(1, Math\.max\(0, t - t0\) \/ 900\);/, 'nor do the front page\'s');
});
