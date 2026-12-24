// The Starfish card with no deposit caps: a pool whose cap is the core's "no cap" value (the u64 maximum) draws no cap row, an all-no-cap card hides the
// list and its note, finite caps look as before, and the early depositor boost draws no round bar for a round with no room (or an absurd one).
// Real card.js and real card markup in jsdom, the node's state and the points service stubbed. The card is loaded again for each case (own query string).
//   node --test tests/starfish-card-nocap.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));

const html = readFileSync(new URL('../dapp/starfish/index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'https://tacit.finance/starfish/', pretendToBeVisual: true });
const { window } = dom;
for (const k of ['document', 'location', 'history', 'localStorage', 'Event', 'HTMLElement', 'URL']) {
  try { Object.defineProperty(globalThis, k, { value: window[k] ?? globalThis[k], configurable: true, writable: true }); } catch { /* already there */ }
}
globalThis.window = window;
globalThis.matchMedia = () => ({ matches: true, addEventListener() {} });
globalThis.requestAnimationFrame = (f) => setTimeout(f, 0);
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };

const U64 = '18446744073709551615';
const feeOf = (id) => ({ asset: id, pool: '250000000000', shares: '250000000000', depositFee: '10010011', least: '1000', tip: '10000000', fee: '10000000', cap: '1000000000000000', depositRoom: '1' });
let caps = [], round = null, noState = false;   // the case in force: each asset's cap, the points service's round, and a node that answers /state with no pools
const terms = () => ({ pointsPerEth: 1000, capEth: 5, unlockDays: 30, bonusScale: 3, bonusHalfEth: 100,
  boost: { now: 2, counted: 50, startedAt: 4, curve: { c0: 0, e0: 3, halfEth: 100, floor: 1.1 }, rounds: { day: 1, ladder: [3, 2, 1.5] }, ...(round ? { round } : {}) } });
const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const json = (v) => ({ ok: true, status: 200, headers: new Map(), json: async () => v, text: async () => JSON.stringify(v) });
  if (u.endsWith('/fee')) return json({ assets: [1, 2, 3, 4].map(feeOf), height: 1, feeTo: '0x' + '11'.repeat(20) });
  if (u.endsWith('/state')) return json(noState ? {} : { height: 1, pools: [1, 2, 3, 4].map((a, i) => ({ asset: a, cap: caps[i], pool: '10800000000', shares: '10800000000' })) });
  if (u.includes('tacit-points.onrender.com')) return json({ enabled: true, accounts: [], totals: { eth: 50 }, terms: terms() });
  if (init.body) {
    const b = JSON.parse(init.body), calls = Array.isArray(b) ? b : [b];
    const out = calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: c.method === 'eth_call' ? word(0) : '0x1' }));
    return json(Array.isArray(b) ? out : out[0]);
  }
  return json({});
};
(globalThis.__tacitV2 ||= {}).routeFetch = globalThis.fetch;

const $ = (id) => document.getElementById(id);
let n = 0, lib;
// Fresh page, fresh card, the case's state read in.
async function load(c, r = null) {
  caps = c; round = r;
  document.body.innerHTML = new JSDOM(html).window.document.body.innerHTML;
  const m = await import(`../dapp/starfish/card.js?case=${n++}`);
  lib = m;
  await new Promise((res) => setTimeout(res, 1200));
}
const eventually = async (check, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) { try { return check(); } catch (e) { if (Date.now() >= end) throw e; await new Promise((r) => setTimeout(r, 50)); } }
};
const FINITE = ['1500000000000', '75000000000000', '15000000000000', '3000000000000'];   // 15,000 / 750,000 / 150,000 / 30,000 tokens at 1e8 per token
const rows = () => [...$('sfc-caps').querySelectorAll('li')].map((li) => li.textContent);
const absurd = (s) => !/\d{7,}|e\+|Infinity|NaN|184467/.test(s);

test('the helper: a round needs real room', async () => {
  await load(FINITE);
  for (const bad of [0, -1, NaN, Infinity, 1.8e11, 1e9]) assert.equal(lib.roundHasRoom(bad), false, String(bad));
  for (const ok of [0.01, 12, 150, 1e6]) assert.equal(lib.roundHasRoom(ok), true, String(ok));
});

test('finite caps: one row per asset with its pool total, no cap and no bar', async () => {
  await eventually(() => assert.equal($('sfc-caps').hidden, false));
  const r = rows();
  assert.equal(r.length, 4);
  assert.match(r[0], /^108 ETH$/);
  assert.match(r[1], /^108 TAC$/);
  assert.ok(r.every((t) => !/\//.test(t)));
  assert.equal($('sfc-caps').querySelectorAll('i').length, 0);
  assert.equal($('sfc-capnote').hidden, true);
});

test('every asset with no cap: the same four totals, no absurd number anywhere on the card', async () => {
  await load([U64, U64, U64, U64]);
  await eventually(() => { assert.equal($('sfc-caps').hidden, false); assert.equal(rows().length, 4); });
  assert.ok(rows().every((t) => !/\//.test(t)));
  assert.equal($('sfc-capnote').hidden, true);
  assert.ok(absurd(document.querySelector('.sfc').textContent), document.querySelector('.sfc').textContent.slice(0, 400));
});

test('a mix of capped and uncapped assets: all four totals show', async () => {
  await load([FINITE[0], U64, FINITE[2], FINITE[3]]);
  await eventually(() => assert.equal(rows().length, 4));
  assert.ok(rows().every(absurd));
});

test('the list keeps its room from the first paint while the pools and the total are read, and gives it up when a read brings nothing', async () => {
  // in the page as it is served, before any script: the list is there with its room, so the tabs and the form under it do not move when the figures arrive
  assert.match(html, /<ul class="sfc-caps" id="sfc-caps" aria-label="Held in each pool" data-wait><\/ul>/);
  assert.match(html, /\.sfc \.sfc-caps\[data-wait\] \{[^}]*min-height: 109px/);
  assert.match(html, /\.sfc-caps\[data-wait\]::before \{[^}]*height: 30px; margin-bottom: 1px;/);      // the bar stands where the total's row will be
  // the pools are read and the stub's prices are zero: there will be no total, so no room is kept for one
  await load(FINITE);
  await eventually(() => { assert.equal(rows().length, 4); assert.equal($('sfc-caps').hasAttribute('data-wait'), false); });
  assert.equal($('sfc-caps').hidden, false);
  // a node that answers with no pools: the empty list is not left standing
  noState = true;
  try {
    document.body.innerHTML = new JSDOM(html).window.document.body.innerHTML;
    assert.equal($('sfc-caps').hidden, false);
    assert.equal($('sfc-caps').hasAttribute('data-wait'), true);
    await import(`../dapp/starfish/card.js?case=${n++}`);
    await eventually(() => assert.equal($('sfc-caps').hidden, true));
    assert.equal($('sfc-caps').hasAttribute('data-wait'), false);
  } finally { noState = false; }
});

test('the total in dollars: priced from ETH, wstETH, TAC and DAI together, and hidden until every price is read', async () => {
  await load(FINITE);
  const px = { tacEth: 0.0004, wstEth: 1.2, daiPerEth: 1500 };
  const pools = [{ key: 'eth', have: 100 }, { key: 'wsteth', have: 10 }, { key: 'tac', have: 500000 }, { key: 'dai', have: 150000 }].map((r) => ({ a: { key: r.key }, have: r.have }));
  // 100 + 10 x 1.2 + 500,000 x 0.0004 + 150,000 / 1,500 = 100 + 12 + 200 + 100 = 412 ETH, at 1,500 DAI each
  assert.equal(Math.round(lib.tvlUsd(pools, px)), 412 * 1500);
  assert.equal(lib.tvlUsd(pools, null), null);
  assert.equal(lib.tvlUsd([], px), null);
  assert.equal(lib.usdText(412 * 1500), '$618k');
  assert.equal(lib.usdText(2_340_000), '$2.34M');
  assert.equal(lib.usdText(5400), '$5,400');
});

const round1 = { number: 3, opened: 1, start: 3, end: 2, roomEth: 150, filledEth: 40 };
test('a round with room: the bar and the filled line, as before', async () => {
  await load(FINITE, round1);
  await eventually(() => {
    const t = $('sfc-boost').textContent;
    assert.match(t, /40\.0 of 150 ETH of room filled/);
    assert.match(t, /A cap raise opens a new round/);
    assert.equal($('sfc-boost').querySelectorAll('.bar').length, 1);
  });
});

for (const [name, roomEth] of [['no room (the caps are gone)', 0], ['a room of billions of ETH', 1.84e11], ['a room that is not a number', null]]) {
  test(`a round with ${name}: the multiplier and the plain sentence, no bar, no room line`, async () => {
    await load([U64, U64, U64, U64], { ...round1, roomEth, filledEth: 0 });
    await eventually(() => assert.match($('sfc-boost').textContent, /points now/));
    const t = $('sfc-boost').textContent;
    assert.match(t, /2\.00×/);
    assert.match(t, /Earlier deposits earned more, and every deposit keeps the rate it earned at\./);
    assert.doesNotMatch(t, /round \d/i);
    assert.doesNotMatch(t, /of room filled|cap raise|NaN|Infinity/);
    assert.equal($('sfc-boost').querySelectorAll('.bar').length, 0);
    assert.ok(absurd(t));
  });
}

after(() => setTimeout(() => process.exit(0), 100));
