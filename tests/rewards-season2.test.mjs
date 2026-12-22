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
  cut('const claimedOn = ', 'const capNow', 'claimedOn'),
  cut('// ── Season 2 ──', '// ── end Season 2 ──', 'the season 2 block'),
  cut('const figure = ', 'const sendTo = ', 'figure, lone and claimUi'),
  cut('const word = (n)', 'const txLink', 'word()'),
  cut('async function pointsTx(', 'let claiming = false;', 'pointsTx'),
].join('\n');
const exportsOf = 'return { NO_SEND, API, DISTRIBUTOR, SEASON1, SEASON2, SOON2, START2, DAYS2, POT2_DAY, kept, keep, claimedOn, readSeason2, season2Row, owed2, claimed2, pointsTx, tac, get };';

let w, buttons;
beforeEach(() => { w = world(); buttons = true; });
afterEach(() => w.restore());
// the page's helpers, over the fake world: `call` is the chain, `wallet` records what it is asked to send
function mod() {
  const wallet = { available: () => (buttons ? [{}] : []), sendTx: async (tx) => w.eth.sendTx(tx) };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return new Function('fetch', 'AbortSignal', 'call', 'wallet', 'esc', `${SRC}\n${exportsOf}`)(globalThis.fetch, AbortSignal, w.call, wallet, esc);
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
    assert.match(norm(m.season2Row(null, USER)), /^<div class="rw none"><h3>Points, season 2<\/h3><p class="st mute">Season 2 starts December 22<\/p><\/div>$/);
  }
  for (const body of [{}, { distributor: null, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null }, [], 'x', 5]) {
    m.kept.clear(); w.s2.claim = { body };
    const s = await m.readSeason2(USER);
    assert.deepEqual(s, { state: 'off' }, JSON.stringify(body));
    assert.match(m.season2Row(s, USER), /Season 2 starts December 22/);
    assert.doesNotMatch(m.season2Row(s, USER), /button|warn|could not|error/i);
  }
  assert.deepEqual([...w.calls, ...w.reads], [], 'nothing was read from the chain for any of it');
});

test('season 2 before and after its first day: the neutral line says when it starts, and from the first day a quiet "points are still being counted", with a total of 0 once the service answers', async () => {
  const m = mod();
  const before = Date.parse('2026-12-21T23:59:59Z'), first = Date.parse('2026-12-22T00:00:00Z');
  w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };                                  // the service is up, names its distributor, has nothing published yet
  const zero = await m.readSeason2(USER);
  assert.deepEqual(zero, { state: 'live', earned: 0n, claimed: 0n, owed: 0n, unread: false, extra: null });      // (extra: what the wallet does today; the fake world has no service for it)
  for (const s of [null, { state: 'off' }, zero]) assert.equal(norm(m.season2Row(s, USER, before)), '<div class="rw none"><h3>Points, season 2</h3><p class="st mute">Season 2 starts December 22</p></div>', 'before the first day: when it starts');
  for (const s of [null, { state: 'off' }]) assert.equal(norm(m.season2Row(s, USER, first)), '<div class="rw none"><h3>Points, season 2</h3><p class="st mute">Season 2 has started. Points are still being counted.</p></div>', 'from the first day, with no answer');
  const html = norm(m.season2Row(zero, USER, first));
  assert.match(html, /^<div class="rw"><h3>Points, season 2<\/h3><p class="fig num"><span class="cu" data-to="0" data-text="0">0<\/span><small>TAC<\/small><\/p><p class="st mute">Day 1 of 90 · today’s points are claimable in 25 h \(00:30 UTC\)<\/p><\/div>$/);   // from the first day, with the service answering: when the day settles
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
  assert.deepEqual(s, { state: 'live', earned: 7n * E18, claimed: 2n * E18, owed: 5n * E18, unread: false, extra: null }, 'the chain\'s word is taken over the service\'s');
  const reads = w.log.filter((r) => r.url.includes('/claim/')).map((r) => r.url);
  assert.deepEqual(reads, [`${API}/s2/claim/${USER}`], 'one read, of season 2\'s own service');
  assert.ok(w.log.every((r) => r.init.credentials === 'omit' && r.init.headers === undefined && r.init.method === undefined), 'a plain GET: no cookies, no custom headers');
  const html = norm(m.season2Row(s, USER));
  assert.match(html, /<h3>Points, season 2<\/h3>/);
  assert.match(html, /Earned from finished days<\/dt><dd class="num">7 TAC/);
  assert.match(html, /Claimed<\/dt><dd class="num">2 TAC/);
  assert.match(html, /To claim<\/dt><dd class="num">5 TAC/);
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

test('an account with nothing earned in season 2 costs no chain read', async () => {
  const m = mod();
  w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };
  assert.deepEqual(await m.readSeason2(USER), { state: 'live', earned: 0n, claimed: 0n, owed: 0n, unread: false, extra: null });
  assert.equal(m.season2Row(await m.readSeason2(USER), USER).includes('data-claim'), false);
});

test('when the chain cannot be read, season 2 says "unavailable" and offers to check again, not a claim', async () => {
  const m = mod();
  w.s2.claim = live(); w.claimedFails = true;
  const s = await m.readSeason2(USER);
  assert.equal(s.unread, true); assert.equal(s.owed, 6n * E18, 'it falls back to the service\'s own claimed figure');
  const html = norm(m.season2Row(s, USER));
  assert.match(html, /To claim<\/dt><dd class="num">unavailable/);
  assert.match(html, /data-again="2">Check again<\/button>/); assert.doesNotMatch(html, /data-claim/);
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
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/s2/claim/${USER}`], 'only season 2\'s service was asked');
  assert.ok(!data.includes(ONE.slice(2)), 'none of season 1\'s proof in it');
});

test('the season 1 claim is what it was: the root of the API, its distributor, even beside a season 2 that is claimable', async () => {
  const m = mod();
  w.s1.claim = { body: claimBody(D1, 5n * E18, 0n, [ONE]) }; w.s2.claim = live();
  await m.pointsTx(USER);
  const data = claimData(5n * E18, [ONE]);
  assert.deepEqual(w.sent, [{ to: D1, data, from: USER }]);
  assert.deepEqual(w.events, [['eth_call', D1, data], ['send', D1, data]]);
  assert.deepEqual(w.log.map((r) => r.url), [`${API}/claim/${USER}`], 'season 1\'s service only');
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
  assert.match(html, /To claim<\/dt><dd class="num">6 TAC/); assert.doesNotMatch(html, /data-claim|<a /);
});

test('the earn list\'s Points row: season 1\'s program line until it is over, season 2\'s days from its first day, and "ended" only after its last', () => {
  const m = mod();
  const line = (c, now) => {
    const el = { '#pts-f': {}, '#pts-s': {} }, realNow = Date.now;
    Date.now = () => Date.parse(now);
    try {
      new Function('c', '$', 'tac', 'dot', 'START2', 'DAYS2', 'POT2_DAY', 'pot2', `${cut('function notePoints(c) {', '// Starfish V2 deposit points', 'notePoints')}\nnotePoints(c);`)(c, (s) => el[s], m.tac, (on) => (on ? '[on]' : '[off]'), m.START2, m.DAYS2, m.POT2_DAY, () => Promise.resolve(null));
    } finally { Date.now = realNow; }
    return `${el['#pts-f'].textContent}|${el['#pts-s'].innerHTML}`;
  };
  const s1Live = { program: { dayBudgetWei: String(1111n * E18) }, programDay: 88, programDays: 90 }, s1Over = { program: { dayBudgetWei: String(1111n * E18) }, programDay: 91, programDays: 90 };
  assert.equal(line(s1Live, '2026-12-20T12:00:00Z'), '1,111|[on]Day 88 of 90 · split by points', 'season 1 running: its own line, as before');
  assert.equal(line(s1Over, '2026-12-21T23:59:59Z'), '|[off]The program has ended', 'season 1 over, season 2 not yet started: as before');
  assert.equal(line(s1Over, '2026-12-22T00:00:00Z'), '1,232|[on]Season 2 · Day 1 of 90 · Starfish, proving, liquidity and .wei names', 'season 2\'s first day');
  assert.equal(line(s1Over, '2027-03-21T23:59:59Z'), '1,232|[on]Season 2 · Day 90 of 90 · Starfish, proving, liquidity and .wei names', 'season 2\'s last day');
  assert.equal(line(s1Over, '2027-03-22T00:00:00Z'), '|[off]The program has ended', 'after season 2\'s last day');
  assert.equal(line({ program: null }, '2026-12-23T00:00:00Z'), 'undefined|undefined', 'no program from the service: nothing is touched');
});

// ── the total, and what the dot is told ──
test('what is owed is the sum over the seasons: the total and the dot count season 2, and a season 2 that is not there is nothing', () => {
  const body = cut('let tot = {', 'let farmNow', 'the total');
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
});

// ── the owed dot ──
const dotSrc = readFileSync(new URL('../dapp/trade/rewards-dot.js', import.meta.url), 'utf8')
  .replace(/^import \{ rpc \} from .*$/m, 'const rpc = (...a) => globalThis.__dot.rpc(...a);')
  .replace("import('/tac-airdrop.js')", 'Promise.resolve({ makeTacAirdrop: () => ({ status: async () => globalThis.__dot.airdrop() }) })')
  .replace("import('/vendor/tacit-deps.min.js')", 'Promise.resolve({ keccak_256: () => {} })');
assert.ok(!/from '\//.test(dotSrc), 'the dot\'s own imports are all replaced');
let nonce = 0;
async function dot({ address = USER } = {}) {
  const mem = new Map(); globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  globalThis.__dot = { rpc: async (m, [c]) => w.call(c), airdrop: async () => ({ claimable: false }) };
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
  assert.ok(s2.every((r) => r.init.credentials === 'omit' && r.init.headers === undefined), 'a plain GET');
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

// ── season 1's row once season 1 is over ──
test('season 1\'s row: after its last day it says what happened to what was earned, and no longer shows a "today" that cannot pay', () => {
  const body = cut('const S1_NOTE =', 'let stakeOf = null;', 'season 1\'s note and row');
  const build = (now) => new Function('START2', 'lone', 'figure', 'tac', 'esc', 'clockLine', 'claimUi', 'Date', `${body}\nreturn pointsRow;`)(
    Date.UTC(2026, 11, 22), () => 'lone', () => '<fig>', (v) => String(v / E18), (s) => s, () => '', () => '<claim>', class { static now() { return now; } });
  const p = { points: 120, earned: 5n * E18, claimed: 1n * E18, owed: 4n * E18, today: { points: 0, pct: 0 }, clock: null };
  const after = build(Date.UTC(2026, 11, 22, 11))(p, '0xabc');
  assert.match(after, /Season 1 ended on 21 Dec, and its tETH programs with it\. Everything you earned is yours to claim, with no deadline\./);
  assert.doesNotMatch(after, /keep paying/);
  assert.doesNotMatch(after, /Today 0 points/);
  const nothing = build(Date.UTC(2026, 11, 22, 11))({ ...p, points: 0, earned: 0n, owed: 0n }, '0xabc');
  assert.doesNotMatch(nothing, /Season 1 ended/, 'an address with nothing from season 1 is not told about it');
  const during = build(Date.UTC(2026, 11, 20, 11))(p, '0xabc');
  assert.doesNotMatch(during, /Season 1 ended/);
  assert.match(during, /Today 0 points/);
});
