// The Ethereum pay page's points card (dapp/pay/eth/index.html) with two seasons of points rewards: what it says is shared out, true of the day it is read on, and the TAC season 2
// owes the wallet, read apart from season 1's and added to "TAC to claim". The page is one inline script a test cannot load, so the source of what season 2 added is cut out of it and run
// against a fake world (tests/lib/points-world.mjs), the way tests/front-points-season2.test.mjs does for the main app.
//   node --test tests/pay-points-season2.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { world, claimBody, USER, D1, D2, E18, h32, wordHex, defer, sleep } from './lib/points-world.mjs';

const page = readFileSync(new URL('../dapp/pay/eth/index.html', import.meta.url), 'utf8');
const cut = (from, to, what) => { const a = page.indexOf(from), b = page.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a, `${what} is where this test expects it`); return page.slice(a, b); };
const SRC = cut("const API = 'https://api.tacit.finance'", '// ── end Points, season 2 ──', 'the season 2 block');
const A = h32('aa'), B = h32('bb'), OTHER = '0x' + 'cd'.repeat(20);
const D2_LC = D2.toLowerCase();
const day = (iso) => Date.parse(iso);

let w;
beforeEach(() => { w = world(); });
afterEach(() => { const open = w.open(); w.restore(); assert.deepEqual(open, [], 'nothing that names an account is asked for beside the private route'); });
const ownRead = (path, ms = 20e3) => w.own.ownJson(path, { ms });      // (the page's own line, checked below)

// The block over the fake world: the chain answers owed(address,uint256) on a distributor from `owedOn`, the page's PTS is a plain object, paintPoints counts.
function mod() {
  const seen = { paints: 0, chain: [] };
  const PTS = { who: USER, at: 0, v: { owed: 4n * E18 }, reading: null, err: null, expect: [], o2: null };
  const rpcApart = () => async (method, params) => {
    const [{ to, data }] = params;
    seen.chain.push({ method, to, data });
    if (method === 'eth_call' && data.startsWith('0x787eef2e')) return '0x' + wordHex(seen.owedOn?.[to.toLowerCase()] ?? 0n);
    throw new Error(`unexpected ${method}`);
  };
  const paintPoints = () => { seen.paints++; };
  const strip = (h) => String(h).replace(/^0x/, '');
  const m = new Function('rpcApart', 'CHAINS', 'strip', 'PTS', 'paintPoints', 'ownRead', `${SRC}\n// ── end Points, season 2 ──\nreturn { API, DISTRIBUTOR, SEASON2, ptsLede, readSeason2Owed, ptsSeason2 };`)(rpcApart, [{ chainId: 1 }], strip, PTS, paintPoints, ownRead);
  return Object.assign(m, { seen, PTS });
}
const s2 = (over = {}) => ({ body: claimBody(D2, 7n * E18, 1n * E18, [A, B]), ...over });
const reqs = () => w.log.filter((r) => /\/s2\//.test(r.url));

test('the page names season 2\'s distributor as the contract has it, and season 1\'s is the one it always had', () => {
  const m = mod();
  assert.equal(m.SEASON2.distributor, D2); assert.equal(m.DISTRIBUTOR, D1); assert.equal(m.API, 'https://api.tacit.finance');
  assert.equal(m.SEASON2.start, Date.UTC(2026, 11, 22)); assert.equal(m.SEASON2.days, 90); assert.equal(m.SEASON2.end, Date.UTC(2027, 2, 22));
  assert.match(page, /owed = BigInt\(await \(await rpcApart\(CHAINS\[0\]\)\)\('eth_call', \[\{ to: DISTRIBUTOR, data \}, 'latest'\]\)\);/, 'season 1\'s own read is as it was');
});

test('what the card says is shared out is true of the day it is read on, and promises nothing past March 21', () => {
  const m = mod();
  const through = m.ptsLede(day('2026-12-21T23:59:59.999Z')), starts = m.ptsLede(day('2026-12-22T00:00:00Z')), end = m.ptsLede(day('2027-03-21T23:59:59.999Z')), over = m.ptsLede(day('2027-03-22T00:00:00Z'));
  assert.equal(through, 'Deposit ETH into the pool and earn TAC: up to 1,111 TAC a day is shared by points, through December 21. Season 2 starts December 22.');
  assert.equal(m.ptsLede(day('2026-12-19T12:00:00Z')), through, 'the days before it too');
  assert.equal(starts, 'Season 2 (90 days from December 22) pays TAC for V2 deposits, proving and TAC/ETH liquidity. Depositing ETH into this pool no longer earns points.');
  assert.equal(end, starts, 'to the last second of its last day');
  assert.equal(over, 'Deposit ETH into the pool and earn points.', 'after it, no daily share is promised');
  assert.ok(!/TAC a day|shared/.test(over));
  for (const t of [through, starts, end, over]) assert.doesNotMatch(t, /forever|never|ends|expire|until|March|2027|ten|Starfish/i, 'no promise past the season, nothing said of a season\'s end, nothing of Starfish');
  assert.equal(m.ptsLede(), m.ptsLede(Date.now()), 'it reads the clock when no day is given');
  assert.ok(!/TAC a day/.test(m.ptsLede(day('2027-06-01T00:00:00Z'))));
  assert.match(m.ptsLede(day('2026-12-22T00:00:00Z')), /V2 deposits, proving and TAC\/ETH liquidity/); assert.ok(!/1,111 TAC/.test(starts), 'season 2\'s share is not written as season 1\'s');
});

test('season 2\'s TAC to claim: nothing from a service with nothing to say, nothing from another distributor\'s answer, and what its own distributor owes under the proof', async () => {
  const m = mod();
  for (const spec of [{ status: 502 }, { status: 404 }, { throws: true }, { empty: true }, { hang: true }, { body: null }]) {
    w.s2.claim = spec;
    assert.equal(await m.readSeason2Owed(USER), null, `${JSON.stringify(spec)}: no answer is null, so what was read before stands`);
  }
  for (const body of [{}, [], 'x', 5]) { w.s2.claim = { body }; assert.equal(await m.readSeason2Owed(USER), 0n, JSON.stringify(body)); }
  for (const named of [D1, D1.toLowerCase(), OTHER, null, undefined, '']) { w.s2.claim = { body: claimBody(named, 7n * E18, 0n, [A]) }; assert.equal(await m.readSeason2Owed(USER), 0n, `names ${named}`); }
  for (const proof of [null, [], 'x', [A.slice(0, -1)], ['0x' + 'g'.repeat(64)], Array(65).fill(A), [A, 5]]) { w.s2.claim = { body: claimBody(D2, 7n * E18, 0n, proof) }; assert.equal(await m.readSeason2Owed(USER), 0n, `proof ${JSON.stringify(proof)?.slice(0, 30)}`); }
  for (const bad of ['0', '-5', 'abc', '5.5', '1e18', '', ' 5', '0x10']) { w.s2.claim = { body: claimBody(D2, bad, 'x', [A]) }; assert.equal(await m.readSeason2Owed(USER), 0n, `a total of ${JSON.stringify(bad)}`); }
  assert.deepEqual(m.seen.chain, [], 'the chain was asked for none of them');
  m.seen.owedOn = { [D2_LC]: 5n * E18, [D1.toLowerCase()]: 99n * E18 };
  w.s2.claim = s2();
  assert.equal(await m.readSeason2Owed(USER), 5n * E18, 'what season 2\'s distributor says is owed under this total, not the service\'s own figure');
  assert.deepEqual(m.seen.chain.map((c) => [c.method, c.to.toLowerCase()]), [['eth_call', D2_LC]], 'asked of season 2\'s distributor, only');
  assert.equal(m.seen.chain[0].data, '0x787eef2e' + USER.slice(2).padStart(64, '0') + wordHex(7n * E18), 'owed(address,uint256) for this wallet and this list\'s total');
  w.s2.claim = s2({ body: claimBody(D2.toUpperCase().replace('0X', '0x'), 7n * E18, 0n, Array(64).fill(A)) });
  assert.equal(await m.readSeason2Owed(USER), 5n * E18, 'the distributor\'s name in any case, the longest proof the contract takes');
});

test('the chain failing to answer is no answer: the figure read before stands, and nothing throws', async () => {
  const m = mod();
  w.s2.claim = s2();
  m.seen.owedOn = null;
  const real = globalThis.fetch;
  const rpcDown = () => async () => { throw new Error('rpc down'); };
  const down = new Function('rpcApart', 'CHAINS', 'strip', 'PTS', 'paintPoints', 'ownRead', `${SRC}\n// ── end Points, season 2 ──\nreturn { readSeason2Owed };`)(rpcDown, [{}], (h) => String(h).replace(/^0x/, ''), {}, () => {}, ownRead);
  assert.equal(await down.readSeason2Owed(USER), null);
  assert.equal(globalThis.fetch, real);
});

test('every request to season 2\'s service goes by the private route, with no headers of its own, to its claim route only; with the route down there is no answer and nothing goes in the open', async () => {
  const m = mod();
  w.s2.claim = s2(); m.seen.owedOn = { [D2_LC]: 5n * E18 };
  await m.readSeason2Owed(USER);
  assert.equal(reqs().length, 1);
  const [r] = reqs();
  assert.equal(r.url, `https://api.tacit.finance/s2/claim/${USER}`);
  assert.equal(r.init.road, 'all'); assert.ok(!('headers' in r.init) && !('method' in r.init) && !('body' in r.init)); assert.ok(r.init.signal, 'and a time limit');
  w.log.length = 0; w.roadDown = true;
  assert.equal(await m.readSeason2Owed(USER), null); assert.deepEqual(w.log, []);
  assert.match(page, /^const ownRead = \(path, ms = 20e3\) => import\('\/own-reads\.js\?cb=[0-9a-f]{8}'\)\.then\(\(m\) => m\.ownJson\(path, \{ ms \}\)\)\.catch\(\(\) => null\);$/m);
  assert.match(cut('function readPoints(force = false) {', 'const ptsFmt =', 'readPoints'), /const get = \(path\) => ownRead\(`\/\$\{path\}\/\$\{who\}`\)/, 'and season 1\'s points and claim go the same way');
});

test('ptsSeason2 keeps what it read apart from season 1\'s figure, draws when it lands, and leaves what was read when season 2 does not answer', async () => {
  const m = mod();
  w.s2.claim = s2(); m.seen.owedOn = { [D2_LC]: 5n * E18 };
  m.ptsSeason2(USER);
  assert.equal(m.PTS.o2, null, 'nothing waits for it: it is not there on the line after');
  await sleep(20);
  assert.deepEqual(m.PTS.o2, { who: USER, owed: 5n * E18 }); assert.equal(m.seen.paints, 1);
  assert.equal(m.PTS.v.owed, 4n * E18, 'season 1\'s figure is not touched');
  w.s2.claim = { status: 502 };
  m.ptsSeason2(USER); await sleep(60);
  assert.deepEqual(m.PTS.o2, { who: USER, owed: 5n * E18 }, 'a failed read leaves the last one'); assert.equal(m.seen.paints, 1, 'and draws nothing');
  w.s2.claim = { body: {} };
  m.ptsSeason2(USER); await sleep(20);
  assert.deepEqual(m.PTS.o2, { who: USER, owed: 0n }, 'an answer with nothing in it is a figure of 0'); assert.equal(m.seen.paints, 2);
  w.s2.claim = s2(); m.PTS.who = OTHER;
  m.ptsSeason2(USER); await sleep(20);
  assert.equal(m.seen.paints, 2, 'a card that has moved on to another wallet is not drawn for this one');
});

test('the card: season 2\'s figure joins "TAC to claim", the daily figure is season 1\'s and goes with it, and the read is asked for once season 1\'s is in', () => {
  const rp = cut('function readPoints(force = false) {', 'const ptsFmt =', 'readPoints');
  const at = rp.indexOf('PTS.at = Date.now();\n    ptsSeason2(who);\n  })()');
  assert.ok(at > 0, 'season 2 is asked for after season 1\'s read is in and kept');
  assert.ok(!/await\s+ptsSeason2|return\s+ptsSeason2|Promise\.all\([^)]*ptsSeason2/.test(rp) && (rp.match(/ptsSeason2/g) || []).length === 1, 'and nothing waits for it');
  const pp = cut('function paintPoints() {', 'setInterval(() => {', 'paintPoints');
  assert.match(pp, /const owed = v \? v\.owed \+ \(PTS\.o2\?\.who === PTS\.who \? PTS\.o2\.owed : 0n\) : 0n, s2 = Date\.now\(\) >= SEASON2\.start;/, 'the sum is season 1\'s figure and season 2\'s for this wallet');
  assert.match(pp, /<p class="lede-s" id="pts-lede">\$\{ptsLede\(\)\}<\/p>/);
  assert.match(pp, /<div class="earn\$\{s2 \? ' two' : ''\}">/);
  assert.match(pp, /\$\{s2 \? '' : html`<div><b class="num">\$\{fmt\(v\.today, 18, 2\)\}<\/b><span>TAC today/, 'from season 2\'s first day there is no daily figure of season 1\'s');
  assert.match(pp, /<div><b class="num">\$\{fmt\(owed, 18, 2, true\)\}<\/b><span>TAC to claim<\/span><\/div>/);
  assert.match(pp, /\$\{s2 \? '' : html`Today’s TAC is shared out in <span id="pts-clock">\$\{dayLeft\(\)\}<\/span>\. `\}Read /);
  assert.match(pp, /\$\{owed > 0n \? 'Claim your TAC →' : 'Track and claim your TAC →'\}/, 'the link says claim when either season owes');
  assert.doesNotMatch(pp, /v\?\.owed|v\.owed >|\bv\.owed\b(?! \+)/, 'no figure of the card reads season 1\'s alone');
  assert.match(page, /const clock = \$\('#pts-clock'\), lede = \$\('#pts-lede'\);\n  if \(clock\) clock\.textContent = dayLeft\(\);\n  if \(lede && lede\.textContent !== ptsLede\(\)\) paintPoints\(\);/, 'a tab left open through midnight on December 22 says the new thing');
  assert.match(page, /\.earn\.two \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/);
});

test('season 2 is asked for only where season 1 is: after a person has asked to see their points, never on load', () => {
  assert.equal((page.match(/readSeason2Owed\(/g) || []).length, 2, 'defined once, called once');
  assert.equal((page.match(/ptsSeason2\(/g) || []).length, 2, 'defined once, called once');
  const calls = [...page.matchAll(/\breadPoints\(/g)].map((m) => page.slice(Math.max(0, m.index - 140), m.index));
  assert.ok(calls.length >= 4);
  for (const c of calls.filter((x) => !/function $/.test(x))) assert.match(c, /ptsOk\(|ptsAllow\(|ptsExpect|onclick = \(\) => \{ ptsAllow|\.reading\)|PTS\.err/, `readPoints is only called once the person has allowed it: ...${c.slice(-80)}`);
  const csp = page.match(/Content-Security-Policy" content="([^"]*)"/)[1];
  assert.match(csp.match(/connect-src[^;]*/)[0], /https:\/\/api\.tacit\.finance(?=[ ;]|$)/, 'the page may already read its service\'s host, and season 2 uses no other');
  assert.doesNotMatch(page, /fetch\(`\$\{API\}\/(s2\/)?(points|claim|\$\{path\})/, 'no read of a wallet\'s points or claims is a plain fetch');
});
