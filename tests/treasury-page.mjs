#!/usr/bin/env node
// dapp/treasury/ in a real browser, under its own CSP, with stand-ins for the Ethereum nodes and the API that answer with mainnet's figures of 2026-12-29.
//   checks: the reserve, its value, the tokens, the places, the signers, the chart, the flows and the votes are drawn; a second visit asks for fewer logs;
//   with every node and the API down the page says so and shows no zero; a phone in dark does not scroll sideways.
//
//   PLAYWRIGHT=/path/to/playwright-core SHOTS=/tmp/shots node tests/treasury-page.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import * as R from '../dapp/treasury/read.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const web = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => web.on('listening', r));
const BASE = `http://127.0.0.1:${web.address().port}`;

// ── the chain ──
const TIP = 26736713, NOW = Math.floor(Date.now() / 1000), w = (x) => BigInt(x).toString(16).padStart(64, '0'), hx = (n) => '0x' + BigInt(n).toString(16), e18 = (n) => BigInt(Math.round(n * 1e8)) * 10n ** 10n;
const lc = (a) => a.toLowerCase(), pad = (a) => '0x' + lc(a).slice(2).padStart(64, '0');
const SETTLE = '0x7a0f0511e1dcf399c2f7bbe8414b6a0d1abc4331', LEADER = '0x841d93ae315e3d9af5fd98c09299ca62148ff65d', SHOP = '0x0000000000013c24454e1172517f8aea9856711f', NONAME = '0x00ee26c81b1ba4b1a90cb45bd88f383efc01f6f2';
const dayAgo = (d) => TIP - Math.round(d * 7200);
const MOVES = [[true, R.POINTS_2, 10000, 1.2], [true, R.POINTS_2, 15000, 7.3], [true, R.POINTS_1, 10000, 10], [true, NONAME, 3333, 12.8], [true, LEADER, 11000, 18.9], [true, R.POINTS_1, 18000, 27.2], [false, SETTLE, 195.6, 5.2], [false, SETTLE, 115.31, 6], [false, SHOP, 0.86, 0.4], [false, '0x88289ac519efb1cba5f522970e63264a969bed06', 87, 18], [true, R.POINTS_1, 77777, 31.5]]
  .map(([out, other, tac, ago], i) => ({ out, other, tac, block: dayAgo(ago), tx: '0x' + String(i + 1).padStart(64, 'a') }));
const TACS = { [lc(R.OPS)]: 1026274.27, [lc(R.AIRDROP)]: 223024.3274, [lc(R.POINTS_1)]: 7205.6146, [lc(R.POINTS_2)]: 34918.9687 };
const HELD = {};
for (const [s, v] of [['tacUSD', 89.1], ['TACD', 13.48487], ['TACE', 0.00378156], ['tacBTC', 0.0014716]]) HELD[lc(R.TOKENS.find((t) => t.symbol === s).address)] = v;
const OWNERS = ['0x5e58ba0e06ed0f5558f83be732a4b899a674053e', '0x0578944c0cf5f70f360b8b6c5527669f7b804547', '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20', '0x999657a41753b8e69c66e7b1a8e37d513cb44e1c', '0xcb0592589602b841be035e1e64c2a5b1ef006aa2'];
const asked = { logs: 0 };
let broken = () => false;       // which reads fail
function answer({ method, params: p }) {
  if (method === 'eth_chainId') return '0x1';
  if (method === 'eth_blockNumber') return hx(TIP);
  if (method === 'eth_getBlockByNumber') { const n = p[0] === 'latest' ? TIP : Number(p[0]); return { number: hx(n), timestamp: hx(NOW - (TIP - n) * 12) }; }
  if (method === 'eth_getBalance') return hx(e18(0.01169194));
  if (method === 'eth_getLogs') {
    asked.logs++;
    const f = p[0], out = !!f.topics[1], a = Number(f.fromBlock), b = Number(f.toBlock);
    return MOVES.filter((m) => m.out === out && m.block >= a && m.block <= b).map((m) => ({ blockNumber: hx(m.block), transactionHash: m.tx, data: '0x' + w(e18(m.tac)), topics: [f.topics[0], ...(m.out ? [pad(R.OPS), pad(m.other)] : [pad(m.other), pad(R.OPS)])] }));
  }
  if (method !== 'eth_call') return null;
  const to = lc(p[0].to), d = p[0].data, sel = d.slice(0, 10);
  if (sel === '0x70a08231') {
    const who = '0x' + d.slice(-40);
    if (to !== lc(R.TAC)) return '0x' + w(e18(HELD[to] || 0));
    if (p[1] === 'latest') return '0x' + w(e18(TACS[who] || 0));
    return '0x' + w(e18(1343793 - R.bridgeAt(Number(p[1])) - 185000 * Math.max(0, 1 - (TIP - Number(p[1])) / 640000)));
  }
  if (sel === '0x2af1f249') return '0x' + w(BigInt(Math.round(Math.sqrt(1 / 0.000665) * 1e9)) * 10n ** 9n);
  if (sel === '0xfeaf968c') return '0x' + w(1) + w(to.startsWith('0x5f4e') ? 154887040000n : 4833892993909n) + w(NOW) + w(NOW) + w(1);
  if (sel === '0xa0e67e2b') return '0x' + w(32) + w(5) + OWNERS.map((o) => w(o)).join('');
  if (sel === '0x42cde4e8') return '0x' + w(2);
  if (sel === '0x6a42b8f8') return '0x' + w(3600);
  if (sel === '0x4f896d4f') return '0x' + w(R.OPS);
  return null;
}
const e8 = (n) => String(Math.round(n * 1e8)), vote = (title, ends, quorum, choices, totals) => ({ title, category: 'treasury', voting_ends_at: ends, quorum: e8(quorum), choices, tally: { totals: totals.map(e8) }, finalized: true, result: { quorum_met: true, passed: true } });
const PROPOSALS = [
  vote('Stuck TAC, second vote under the new count: 5% for notes already stuck, reserve refilled from the unclaimed airdrop', 1796845712, 75000, ['Yes', 'No', 'Abstain'], [52084.88546632, 33297.64137473, 0]),
  vote('Stuck TAC: 5% for notes already stuck, limits that reach them, and refill the reserve from the unclaimed airdrop', 1796752324, 75000, ['Yes', 'No'], [102662.44309605, 144919.7491]),
  vote('Accumulate SPX6900 acquired by relay fees into the treasury', 1796508706, 0, ['Yes', 'No'], [107347.51794686, 22962.33923058]),
  vote('Should the treasury run a small, capped fast-bridge provider for stuck TAC?', 1796379443, 100000, ['Yes, at a 10% fee', 'Yes, at a 15% fee', 'Yes, at a 20% fee', 'No'], [19708.18953097, 0, 359.36781651, 138763.95422205]),
  vote('Adopt the TAC reserve policy', 1791041220, 0, ['Yes, adopt the policy', 'No', 'Abstain'], [274703.78406071, 0, 1000]),
];

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
async function visit({ down = false, ctx = null, ...o } = {}) {
  ctx ||= await browser.newContext(o);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) errors.push(m.text()); });
  await page.route((u) => !u.href.startsWith(BASE), (route) => {
    const q = route.request(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (down) return route.abort();
    if (q.url().startsWith('https://api.tacit.finance/governance/proposals')) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ proposals: PROPOSALS }) });
    let b; try { b = JSON.parse(q.postData()); } catch { b = null; }
    if (!b) return route.abort();
    const one = (x) => (broken(x) ? { jsonrpc: '2.0', id: x.id, error: { code: -32000, message: 'down' } } : { jsonrpc: '2.0', id: x.id, result: answer(x) });
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(Array.isArray(b) ? b.map(one) : one(b)) });
  });
  await page.goto(`${BASE}/treasury/`);
  return { ctx, page, errors };
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };
const text = (page, sel) => page.locator(sel).innerText();
const settle = async (page) => { await page.locator('#flows').scrollIntoViewIfNeeded(); await page.waitForSelector('#flows .stats', { timeout: 20000 }); await page.waitForSelector('#chart svg'); await page.waitForSelector('#votes table'); await page.waitForSelector('#control ul'); await page.waitForFunction(() => /\$/.test(document.querySelector('#value').textContent)); };

const a = await visit({ viewport: { width: 1280, height: 900 } });
await settle(a.page);
assert.match(await text(a.page, '#reserve'), /^1,158,774\s+TAC$/); assert.equal(await text(a.page, '#value'), '$1.19M'); assert.match(await text(a.page, '#reserve-note'), /5\.5% .*ops\.tacit\.wei/);
assert.deepEqual(await a.page.locator('#tokens tbody th').allInnerTexts(), ['tacUSD', 'tacBTC', 'ETH', 'TACD', 'TACE']);
const places = await text(a.page, '#places'); for (const x of ['1,026,274', '132,500', '1,158,774', '223,024', '7,206', '34,919', '1,423,923', 'Bitcoin address not published', R.OPS]) assert.ok(places.includes(x), x);
assert.match(await text(a.page, '#control'), /2 of 5 signers must approve a transaction, which can run after 1 hour\. If all 5 sign/); assert.equal(await a.page.locator('#control li').count(), 5);
assert.match(await text(a.page, '#at'), /^Now 1,158,774 TAC$/);
await a.page.locator('#chart svg').hover({ position: { x: 60, y: 60 } }); assert.match(await text(a.page, '#at'), /^\d+ Oct 1,3\d\d,\d{3} TAC$/); await a.page.mouse.move(0, 0);
const flows = await text(a.page, '#flows'); assert.match(flows, /\+399/); assert.match(flows, /−67,333/); assert.match(flows, /−66,934/); assert.ok(!flows.includes('77,777'), 'older than the window'); assert.match(flows, /no label/);
assert.deepEqual(await a.page.locator('#votes td:last-child').allInnerTexts(), ['Passed', 'Rejected', 'Passed', 'Rejected', 'Passed']);
assert.deepEqual(a.errors, []); await shot(a.page, 'light');
const first = asked.logs; asked.logs = 0; await a.page.close();
const again = await visit({ ctx: a.ctx }); await settle(again.page); assert.ok(asked.logs <= 4 && first > 20, `a second visit reads what is new (${first}, then ${asked.logs})`); await a.ctx.close();

const d = await visit({ down: true, viewport: { width: 1280, height: 900 } });
await d.page.locator('#flows').scrollIntoViewIfNeeded();
await d.page.waitForFunction(() => /could not be read/.test(document.querySelector('#votes').textContent) && /could not be read/i.test(document.querySelector('#stamp').textContent) && /could not be read/.test(document.querySelector('#control').textContent), null, { timeout: 90000 });
assert.equal(await text(d.page, '#reserve'), 'Unavailable'); assert.equal(await text(d.page, '#value'), 'Unavailable'); assert.ok(!/\b0 TAC|\$0\b/.test(await text(d.page, 'main')), 'no zero stands in for a figure'); assert.deepEqual(d.errors, []); await shot(d.page, 'down'); await d.ctx.close();

// some reads fail and others do not
const sel = (x) => (x.method === 'eth_call' ? x.params[0].data.slice(0, 10) : '');
broken = (x) => sel(x) === '0x6a42b8f8' || (sel(x) === '0xfeaf968c' && lc(x.params[0].to).startsWith('0xf403')) || lc(x.params?.[0]?.to || '') === lc(R.TOKENS[1].address) || (x.method === 'eth_getLogs' && Number(x.params[0].fromBlock) === 1773 * R.CHUNK);
const p = await visit({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
await p.page.locator('#flows').scrollIntoViewIfNeeded();
await p.page.waitForSelector('#flows-again', { timeout: 90000 }); await p.page.waitForTimeout(1500);
assert.ok(await p.page.locator('#flows-again').isVisible(), 'the button stays'); await p.page.waitForFunction(() => /waiting time could not be read/.test(document.querySelector('#control').textContent), null, { timeout: 60000 });
assert.match(await text(p.page, '#tokens-note'), /^Tacit tokens .*Could not read tacUSD/, 'no share is given with a figure missing'); assert.match(await text(p.page, '#tokens'), /tacBTC.*No price/);
assert.ok(!/Now/.test(await text(p.page, '#at')), 'a chart without the balance now does not say Now'); assert.match(await text(p.page, '#stamp'), /some not updating/);
broken = () => false; await p.page.locator('#flows-again').click(); await p.page.waitForSelector('#flows .stats'); await shot(p.page, 'desktop-dark'); await p.ctx.close();
// a price that rests on a dollar feed not read for ten minutes is dropped, though the pool still answers
const q = await browser.newContext();
const o = await visit({ ctx: q }); await settle(o.page); await o.page.waitForFunction(() => /\$/.test(document.querySelector('#value').textContent));
broken = (x) => sel(x) === '0xfeaf968c';
await o.page.evaluate(() => { const n = Date.now; Date.now = () => n() + 700e3; }); await o.page.waitForFunction(() => document.querySelector('#value').textContent === 'Unavailable', null, { timeout: 90000 });
// then everything fails: each section keeps what it had and gives its time
broken = () => true; await o.page.route('https://api.tacit.finance/**', (r) => r.abort());
await o.page.waitForFunction(() => /not updating/.test(document.querySelector('#stamp').textContent) && !/Now/.test(document.querySelector('#at').textContent), null, { timeout: 90000 });
assert.match(await text(o.page, '#reserve'), /1,158,774/);
broken = () => false; await q.close();
// the airdrop alone cannot be read: its note does not say that it has not moved, and what was read has a time
broken = (x) => sel(x) === '0x70a08231' && x.params[0].data.endsWith(lc(R.AIRDROP).slice(2));
const s1 = await visit({ viewport: { width: 1280, height: 900 } }); await s1.page.waitForFunction(() => /some not updating/.test(document.querySelector('#stamp').textContent), null, { timeout: 60000 });
const row = await text(s1.page, '#places'); assert.match(row, /Unavailable/); assert.ok(!/not moved yet/.test(row)); assert.match(await text(s1.page, '#stamp'), /\d\d:\d\d UTC/); await s1.ctx.close(); broken = () => false;
// votes, transfers and signers that stop answering say when they were last read
const v = await browser.newContext(); await v.addInitScript(() => { const set = window.setInterval, st = window.setTimeout; window.setInterval = (f, ms) => set(f, ms >= 3e5 ? 6e3 : ms); window.setTimeout = (f, ms) => st(f, ms >= 6e5 ? 6e3 : ms); });
const v1 = await visit({ ctx: v }); await settle(v1.page); broken = () => true; await v1.page.route('https://api.tacit.finance/**', (r) => r.abort());
await v1.page.waitForFunction(() => ['#votes', '#flows', '#control'].every((q) => /Last read .* UTC\. It has not updated since/.test(document.querySelector(q).textContent)), null, { timeout: 120000 }); await v.close(); broken = () => false;

const m = await visit({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', isMobile: true, hasTouch: true });
await settle(m.page); assert.ok(await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll'); for (const s of ['#places', '#votes']) assert.ok(await m.page.evaluate((q) => { const e = document.querySelector(`${q} .scroll`); return e.scrollWidth <= e.clientWidth; }, s), `${s}: every figure is on the screen`); assert.deepEqual(m.errors, []); await shot(m.page, 'phone-dark');
await browser.close(); web.close();
console.log('treasury page: all checks passed');
