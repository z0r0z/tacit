// The wallet's Points tab (dapp/points-tab.js) with two seasons of rewards: season 1 as it always was, season 2 read on its own from its own service
// (the /s2/ prefix on the api host) and claimed from its own distributor. The real module runs over a page (jsdom) with a fake fetch standing in for both
// services and the chain, and a fake wallet that records what it is asked to send.
//   node --test tests/points-season2-tab.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { world, mount, claimBody, claimData, norm, sleep, defer, USER, D1, D2, S1_HOST, S2_BASE, E18, h32 } from './lib/points-world.mjs';

// The tab reads an address's own through dapp/own-reads.js, which asks the site's private-route.js for its road: here that is the world's own (what came by it is marked in w.log).
register(`data:text/javascript,export async function resolve(s, c, next) { return s.startsWith('/private-route.js') ? { url: 'data:text/javascript,export const ownFetch = () => (u, i) => globalThis.fetch(u, { ...i, road: "all" });', shortCircuit: true } : next(s, c); }`);
const tab = await import('../dapp/points-tab.js');
const A = h32('aa'), B = h32('bb'), ONE = h32('11');

// What season 1's tab draws for this fixture (points 42, 5 TAC earned, 3 claimed): the HTML the tab drew before season 2 existed, byte for byte once whitespace is squeezed.
const S1_HTML = "<div class=\"section\"> <div class=\"section-header\">Points <span class=\"mono-box inline\" style=\"font-size:10px;\">0x1c0a…5a20</span></div> <div class=\"section-body\"> <div style=\"font-size:28px;font-weight:bold;\">42</div> <div class=\"muted\" style=\"margin-top:4px;\">Today: <strong>7</strong> pts, out of 700 pts earned network-wide against today’s 1000 TAC pot.</div> <div class=\"muted\" style=\"margin-top:10px;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;\">Recent activity</div> <div style=\"margin-top:4px;\"><div class=\"muted\" style=\"padding:8px 0;\">No point-earning activity yet from this address.</div></div> </div> </div> <div class=\"section\" style=\"margin-top:14px;\"> <div class=\"section-header\">TAC reward</div> <div class=\"section-body\" style=\"font-size:13px;\"> <div>Running total: <strong>5 TAC</strong></div> <div class=\"muted\" style=\"margin-top:4px;\">Unclaimed: 2 TAC.</div> <button type=\"button\" data-points-claim=\"\" class=\"primary\" style=\"margin-top:10px;\">Claim 2 TAC</button> <div data-points-claim-status=\"\" class=\"muted\" style=\"margin-top:6px;\"></div> </div> </div>";

let w, page;
beforeEach(() => {
  w = world();
  w.s1.points = { body: { address: USER, points: 42, deposit_count: 0, deposits: [], today: { points: 7, totalPoints: 700, dayBudgetWei: String(1000n * E18) } } };
  w.s1.claim = { body: claimBody(D1, 5n * E18, 3n * E18, [ONE]) };
  page = mount();
});
afterEach(() => w.restore());

const s2Host = () => page.body.querySelector('[data-points-s2]');
const s1Only = () => { const c = page.body.cloneNode(true); c.querySelector('[data-points-s2]')?.remove(); return norm(c.innerHTML); };
const draw = () => tab.renderPointsTab({}, { eth: w.eth });
// season 2's row is drawn after season 1's, when its own answer is in: wait for the host to be filled
const drawn = async () => { await draw(); for (let i = 0; i < 200 && !norm(s2Host()?.innerHTML || ''); i++) await sleep(5); return norm(s2Host()?.innerHTML || ''); };
const live2 = (over = {}) => ({ body: claimBody(D2, 7n * E18, 1n * E18, [A, B], USER), ...over });
const neutral = /Season 2 starts December 22\./;
const counting = /Season 2 has started\. Points are still being counted\./;
const FIRST_DAY = '2026-12-22T00:00:00Z';                                           // season 2's first day (UTC day 20809)

test('season 1 is drawn exactly as before, whatever season 2 says', async () => {
  for (const spec of [{ body: null }, { status: 502 }, live2(), { body: claimBody(D1, 9n * E18, 0n, [ONE]) }]) {
    page = mount(); w.s2.claim = spec;
    await drawn();
    assert.equal(s1Only(), S1_HTML, `season 1's part of the tab is untouched (season 2 said ${JSON.stringify(spec).slice(0, 60)})`);
  }
});

test('season 2 has nothing yet: one neutral line, no button, no error', async () => {
  for (const spec of [{ body: null }, { body: {} }, { body: { address: USER, distributor: null, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null } }, { status: 404 }, { body: [] }, { body: 'x' }]) {
    page = mount(); w.s2.claim = spec;
    const html = await drawn();
    assert.match(html, neutral, `the neutral line (${JSON.stringify(spec)})`);
    assert.doesNotMatch(html, /button|failed|error|could not|unavailable/i);
    assert.equal(page.body.querySelector('[data-points-claim-s2]'), null);
    assert.ok(page.body.querySelector('[data-points-claim]'), 'and season 1 keeps its claim button');
  }
});

test('season 2 failing in every way leaves season 1 drawn and says only the neutral line', async () => {
  for (const spec of [{ status: 502 }, { status: 500 }, { throws: true }, { empty: true }, { hang: true }]) {
    page = mount(); w.s2.claim = spec;
    const html = await drawn();
    assert.match(html, neutral, `${JSON.stringify(spec)} is the neutral line`);
    assert.equal(s1Only(), S1_HTML, 'season 1 is as it was');
    assert.doesNotMatch(norm(page.body.textContent), /failed|error|could not load/i);
  }
});

test('a slow season 2 does not delay season 1: its row is there first, season 2 joins when it answers', async () => {
  const d = defer();
  w.s2.claim = { defer: d };
  await draw();                                                                       // returns once season 1 is drawn; season 2 has not answered
  assert.equal(s1Only(), S1_HTML, 'season 1 is drawn while season 2 is still being asked');
  assert.equal(norm(s2Host().innerHTML), '', 'and season 2 has drawn nothing yet');
  d.resolve(live2());
  for (let i = 0; i < 200 && !norm(s2Host().innerHTML); i++) await sleep(5);
  assert.match(norm(s2Host().innerHTML), /TAC reward · Season 2/);
  assert.equal(s1Only(), S1_HTML, 'season 1 still as it was');
});

test('season 1 failing does not take season 2 with it, and season 2 reads never touch season 1\'s service', async () => {
  w.s1.points = { status: 502 }; w.s2.claim = live2();
  const html = await drawn();
  assert.match(norm(page.body.textContent), /Could not load points right now/);
  assert.match(html, /Claim 6 TAC/);
  for (const r of w.log.filter((x) => x.url.startsWith(S2_BASE))) assert.match(r.url, /^https:\/\/api\.tacit\.finance\/s2\/claim\/0x[0-9a-f]{40}$/);
});

test('season 2 with a proof shows earned, claimed and unclaimed, and a Claim button', async () => {
  w.s2.claim = live2();
  const html = await drawn();
  assert.match(html, /TAC reward · Season 2/);
  assert.match(html, /Running total: <strong>7 TAC<\/strong>/);
  assert.match(html, /Claimed: 1 TAC\./);
  assert.match(html, /Unclaimed: 6 TAC\./);
  assert.match(html, /<button[^>]*data-points-claim-s2[^>]*>Claim 6 TAC<\/button>/);
  assert.match(html, /^<div class="section"/, 'in the same section style as season 1');
  assert.ok(page.body.innerHTML.indexOf('TAC reward</div>') < page.body.innerHTML.indexOf('Season 2'), 'season 1 comes first');
});

test('the season 2 claim: simulated first, then sent to the season 2 distributor with season 2\'s own proof and total, and nothing of season 1', async () => {
  w.s2.claim = live2();
  await drawn();
  const status = page.body.querySelector('[data-points-claim-status-s2]');
  await page.body.querySelector('[data-points-claim-s2]').onclick();
  const data = claimData(7n * E18, [A, B]);
  assert.deepEqual(w.sent, [{ from: USER, to: D2, data }], 'one transaction, to the hardcoded season 2 distributor');
  assert.deepEqual(w.events.filter((e) => e[0] !== 'eth_call' || e[1] === D2).slice(0, 2), [['eth_call', D2, data], ['send', D2, data]], 'the same call is simulated before it is sent');
  assert.ok(!data.includes(ONE.slice(2)), 'season 1\'s proof is nowhere in it');
  assert.ok(w.events.every((e) => e[1] === D2), 'nothing was read from or sent to season 1\'s distributor');
  assert.match(norm(status.innerHTML), /Claimed — <a href="https:\/\/etherscan\.io\/tx\/0xabab/);
});

test('the season 1 claim is unchanged: season 1\'s distributor, proof and total, even with a season 2 row beside it', async () => {
  w.s2.claim = live2();
  await drawn();
  await page.body.querySelector('[data-points-claim]').onclick();
  const data = claimData(5n * E18, [ONE]);
  assert.deepEqual(w.sent, [{ from: USER, to: D1, data }]);
  assert.deepEqual(w.events.slice(0, 2), [['eth_call', D1, data], ['send', D1, data]]);
  assert.ok(!data.includes(A.slice(2)) && !data.includes(B.slice(2)), 'season 2\'s proof is nowhere in it');
  assert.ok(!w.log.some((x) => x.url.startsWith(S2_BASE) && x.init.method === 'POST'), 'season 2 is a read only');
});

test('a season 2 that names another distributor is not claimable: its row says so, and there is no button', async () => {
  for (const wrong of [D1, '0x' + 'de'.repeat(20), 'not an address']) {
    page = mount(); w.s2.claim = { body: { ...claimBody(D2, 7n * E18, 0n, [A, B]), distributor: wrong } };
    const html = await drawn();
    assert.match(html, /Claiming is not available right now\./, `names ${wrong}`);
    assert.equal(page.body.querySelector('[data-points-claim-s2]'), null);
    assert.doesNotMatch(html, /7 TAC/, 'and shows none of that service\'s numbers');
  }
  assert.deepEqual(w.sent, []);
});

test('the distributor is compared without regard to case', async () => {
  for (const same of [D2.toLowerCase(), '0x' + D2.slice(2).toUpperCase()]) {
    page = mount(); w.s2.claim = { body: claimBody(same, 7n * E18, 0n, [A, B]) };
    assert.match(await drawn(), /Claim 7 TAC/, same);
  }
});

test('a service that changes its mind between the page and the press: nothing is simulated or sent', async () => {
  w.s2.claim = live2();
  await drawn();
  w.s2.claim = { body: claimBody(D1, 7n * E18, 0n, [A, B]) };                         // now it names season 1's distributor
  const status = page.body.querySelector('[data-points-claim-status-s2]');
  await page.body.querySelector('[data-points-claim-s2]').onclick();
  assert.match(norm(status.textContent), /Claiming is not available right now\./);
  assert.deepEqual(w.sent, []); assert.deepEqual(w.events, []);
  w.s2.claim = { body: null };                                                         // and one that stops answering
  await page.body.querySelector('[data-points-claim-s2]').onclick();
  assert.match(norm(status.textContent), /Claiming is not available right now\./);
  assert.deepEqual(w.sent, []);
});

test('a malformed proof or total is not sent', async () => {
  w.s2.claim = live2();
  await drawn();
  const press = async (body) => { w.s2.claim = { body }; await page.body.querySelector('[data-points-claim-s2]').onclick(); };
  const status = page.body.querySelector('[data-points-claim-status-s2]');
  await press({ ...claimBody(D2, 7n * E18, 0n, [A, 'zz']) });
  assert.match(norm(status.textContent), /Nothing to claim right now\./);
  await press({ ...claimBody(D2, 7n * E18, 0n, []) });
  assert.match(norm(status.textContent), /Nothing to claim right now\./);
  await press({ ...claimBody(D2, 0n, 0n, [A]) });
  assert.match(norm(status.textContent), /Nothing to claim right now\./);
  await press({ ...claimBody(D2, 7n * E18, 0n, [A]), cumulativeAmount: '-5' });
  assert.match(norm(status.textContent), /Nothing to claim right now\./);
  assert.deepEqual(w.sent, []); assert.deepEqual(w.events, [], 'and none of it was even simulated');
});

test('a claim the chain would refuse is stopped by the simulation: nothing is sent, and the reason is said', async () => {
  w.s2.claim = live2();
  w.revert = (call) => (call.to === D2 ? '797dba54' : null);
  await drawn();
  const status = page.body.querySelector('[data-points-claim-status-s2]'), btn = page.body.querySelector('[data-points-claim-s2]');
  await btn.onclick();
  assert.match(norm(status.textContent), /Nothing owed — this has likely already been claimed\./);
  assert.deepEqual(w.sent, []);
  assert.equal(btn.disabled, false, 'the button is back');
  const sims = w.events.filter((e) => e[0] === 'eth_call');
  assert.ok(sims.length >= 1 && sims.every((e) => e[1] === D2 && e[2] === claimData(7n * E18, [A, B])), 'it was simulated (the tab asks each node in turn), against season 2\'s distributor only');
  assert.ok(w.events.every((e) => e[0] === 'eth_call'), 'and no send followed');
});

test('both seasons are read by the private route alone: a GET, no custom headers, no query', async () => {
  w.s2.claim = live2();
  await drawn();
  const reads = w.log.filter((r) => r.url.includes('/claim/') || r.url.includes('/points/'));
  assert.ok(reads.length >= 3);
  for (const r of reads) {
    assert.equal(r.init.road, 'all', `${r.url} came by the route`);
    assert.ok(r.url.startsWith('https://api.tacit.finance/'), r.url);
    assert.equal(r.init.method, undefined, 'GET');
    assert.equal(r.init.headers, undefined, 'no custom headers');
    assert.equal(new URL(r.url).search, '');
    assert.ok(r.init.signal, 'with a timeout');
  }
});

test('a tab drawn again while season 2 is still being asked is not painted over by the older answer', async () => {
  const d = defer();
  w.s2.claim = { defer: d };
  await draw();
  const old = s2Host();
  w.s2.claim = { body: null };                                                         // the second draw gets the neutral answer straight away
  await drawn();
  d.resolve(live2());
  await sleep(30);
  assert.equal(norm(old.innerHTML), '', 'the older draw\'s host stays empty');
  assert.match(norm(s2Host().innerHTML), neutral);
});

test('before season 2\'s first day the line says when it starts, whatever its service says', async () => {
  w.at('2026-12-21T23:59:59Z');
  for (const spec of [{ status: 502 }, { body: null }, { body: claimBody(D2, 0n, 0n, null) }]) {
    page = mount(); w.s2.claim = spec;
    const html = await drawn();
    assert.match(html, neutral, JSON.stringify(spec));
    assert.doesNotMatch(html, /counted|button|Running total/);
  }
});

test('from season 2\'s first day, before its first list is out: a total of 0 and "points are still being counted", never an error, and season 1 beside it as it was', async () => {
  w.at(FIRST_DAY);
  w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };                                  // the service is up, names its distributor, has nothing published yet
  let html = await drawn();
  assert.match(html, /TAC reward · Season 2/); assert.match(html, /Running total: <strong>0 TAC<\/strong>/); assert.match(html, /Unclaimed: 0 TAC\./);
  assert.match(html, /Points are still being counted\./);
  assert.doesNotMatch(html, /button|failed|error|could not|unavailable|starts December/i);
  assert.equal(page.body.querySelector('[data-points-claim-s2]'), null, 'nothing to press');
  assert.equal(s1Only(), S1_HTML, 'season 1 is as it was');
  // the service says nothing usable: down, slow, empty, or not wired to a distributor yet
  for (const spec of [{ status: 502 }, { throws: true }, { empty: true }, { hang: true }, { body: null }, { body: { address: USER, distributor: null, cumulativeAmount: '0', claimedWei: '0', unclaimedWei: '0', proof: null } }]) {
    page = mount(); w.s2.claim = spec;
    html = await drawn();
    assert.match(html, counting, JSON.stringify(spec));
    assert.doesNotMatch(html, /button|failed|error|could not|unavailable|starts December/i);
    assert.equal(s1Only(), S1_HTML);
  }
});

test('with a first list out, an account that has nothing in it still says a total of 0, and one that has a reward shows it and its button', async () => {
  w.at('2026-12-24T09:00:00Z');
  w.s2.claim = { body: claimBody(D2, 0n, 0n, null) };
  assert.match(await drawn(), /Running total: <strong>0 TAC<\/strong>/);
  page = mount(); w.s2.claim = live2();
  const html = await drawn();
  assert.match(html, /Running total: <strong>7 TAC<\/strong>/); assert.match(html, /Claim 6 TAC/);
  assert.doesNotMatch(html, /counted/, 'a reward on show is not "still being counted"');
});

test('both seasons claimable together (the week they overlap): each row has its own button and amount, and neither claim reaches the other\'s distributor', async () => {
  w.at('2026-12-25T12:00:00Z');
  w.s1.claim = { body: claimBody(D1, 5n * E18, 3n * E18, [ONE]) }; w.s2.claim = live2();
  const html = await drawn();
  assert.match(norm(page.body.textContent), /Unclaimed: 2 TAC\./); assert.ok(page.body.querySelector('[data-points-claim]'), 'season 1\'s button');
  assert.match(html, /Claim 6 TAC/);
  page.body.querySelector('[data-points-claim-s2]').onclick();
  for (let i = 0; i < 200 && !w.sent.length; i++) await sleep(5);
  assert.deepEqual(w.sent.map((t) => t.to), [D2], 'season 2\'s press sends to season 2\'s distributor only');
});
