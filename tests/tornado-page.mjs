#!/usr/bin/env node
// /tornado/ in headless Chrome: the real page, the real move (starfish/wallet/tornado.js) and the real wasm wallet over a chain, a relay, a node and an Ethereum wallet played here. Nothing
// leaves the machine. What a move does on chain is starfish-tornado-fork.browser.mjs (PAGE=/tornado/); this is the four steps: what opens when, what each says, and what a visit that comes back sees.
//   SHOTS=/some/dir node tests/tornado-page.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { answerAsks } from './helpers/ask-sheet.mjs';
import { secp, keccak_256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS || null;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
  let file = join(DAPP, decodeURIComponent(new URL(req.url, 'http://local').pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(file));
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${server.address().port}`;
const USER = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266', E18 = 10n ** 18n, HEAD = 26_760_000, w = (x) => BigInt(x).toString(16).padStart(64, '0');
// anvil's first published key: the wallet checks that a signature is the account's own
const KEY = 'ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
async function sign(hex) {
  const m = hexToBytes(hex.slice(2)), head = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), all = new Uint8Array(head.length + m.length);
  all.set(head); all.set(m, head.length);
  const s = await secp.signAsync(keccak_256(all), KEY);
  return '0x' + bytesToHex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
}
const note = (amount, c) => `tornado-eth-${amount}-1-0x${(c + '0').repeat(62)}`;
// T is one check's world: { first: the first box the page asked about, inFirst: the wei it holds }
function chain(T, method, [a] = []) {
  if (method === 'eth_chainId') return '0x1';
  if (method === 'eth_blockNumber') return '0x' + HEAD.toString(16);
  if (method === 'eth_getCode') return '0x';
  if (method === 'eth_getBalance') { T.first ??= a.toLowerCase(); return '0x' + (a.toLowerCase() === T.first ? T.inFirst || 0n : 0n).toString(16); }
  if (method === 'eth_getLogs') return [];
  if (method === 'eth_maxPriorityFeePerGas') return '0x5f5e100';
  if (method === 'eth_gasPrice') return '0x3b9aca00';
  if (method === 'eth_getBlockByNumber') return { number: '0x' + HEAD.toString(16), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16), baseFeePerGas: '0x5f5e100', hash: '0x' + w(1), transactions: [] };
  if (method === 'eth_feeHistory') return { oldestBlock: '0x1', baseFeePerGas: ['0x5f5e100', '0x5f5e100'], gasUsedRatio: [0.5], reward: [['0x5f5e100']] };
  // (a pool's own two words: what it holds and its shares; the wallet refuses a pool with none)
  if (method === 'eth_call') return a.data.startsWith('0xb5217bb4') ? '0x' + w(1_010_000_000n) + w(1_000_000_000n) : '0x' + w(a.data.startsWith('0x6cc6a48c') ? (1n << 64n) - 1n : 0n);
  return null;
}
const browser = await chromium.launch();
async function visitor({ phone = false, signs = true, T = {} } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: phone, hasTouch: phone, deviceScaleFactor: SHOTS ? 2 : 1, serviceWorkers: 'block' });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1') return route.continue();
    let j = null;
    try { j = JSON.parse(route.request().postData()); } catch { /* not a chain read */ }
    if (!j || !(j.method || Array.isArray(j))) return route.abort();
    const one = (q) => ({ jsonrpc: '2.0', id: q.id, result: chain(T, q.method, q.params) });
    return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify(Array.isArray(j) ? j.map(one) : one(j)) });
  });
  await ctx.exposeFunction('__chain', (m, p) => chain(T, m, p));
  await ctx.exposeFunction('__sign', sign);
  await ctx.addInitScript(({ user, signs }) => {
    const json = (x) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
    const node = async (url) => { const p = new URL(url).pathname; return json(p.endsWith('/fee') ? { assets: [1, 2, 3, 4].map((asset) => ({ asset, tip: '87209' })) } : p.endsWith('/state') ? { height: 0, pools: [] } : {}); };
    const v2 = { tornadoRpc: (m, p) => window.__chain(m, p), moveFetch: async () => json({ ready: true, relay: '0x' + '66'.repeat(20), tip: '83000000000000' }) };
    Object.defineProperty(v2, 'routeFetch', { get: () => node, set: () => {} });
    window.__tacitV2 = v2;
    const on = {};
    window.__accounts = [user];
    window.__switch = (list) => { window.__accounts = list; for (const f of on.accountsChanged || []) f(list); };
    window.ethereum = { isMetaMask: true, on: (e, f) => (on[e] ||= []).push(f), removeListener() {}, async request({ method, params }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return window.__accounts;
      if (method === 'personal_sign') { if (!signs) throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); return window.__sign(params[0]); }
      if (method === 'wallet_switchEthereumChain') return null;
      return window.__chain(method, params || []);
    } };
  }, { user: USER, signs });
  return ctx;
}
const errors = [];
async function open(ctx, path = '/tornado/') {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (/Content Security Policy|integrity/i.test(m.text())) errors.push(m.text()); });
  await answerAsks(page, { accept: true });
  await page.goto(BASE + path, { waitUntil: 'load' });
  await page.waitForFunction(() => !document.querySelector('#connect').disabled || !document.querySelector('#opened').hidden);
  return page;
}
const step = (page, n) => page.waitForFunction((n) => document.querySelector(`#head${n}`).getAttribute('aria-expanded') === 'true' && !document.querySelector(`#panel${n}`).hidden && document.querySelectorAll('.panel:not([hidden])').length === 1, n, { timeout: 15_000 })
  .catch(async (e) => { throw new Error(`step ${n} did not open: ${await page.locator('#steps').innerText()}\n${e.message}`); });
const shot = async (page, name, full = false) => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: full }); } };
const fits = async (page, what) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${what}: wider than the screen`);
const text = (page, sel) => page.locator(sel).innerText();
let n = 0;
const checks = [], check = (name, f) => { checks.push([name, f]); };

try {
  for (const phone of [false, true]) check(`${phone ? 'phone' : 'desktop'}: connect, add notes, see the fees: each step opens the next, and the button says what it will move`, async () => {
    const at = phone ? 'phone' : 'desktop', ctx = await visitor({ phone }), page = await open(ctx);
    await step(page, 1); await fits(page, 'step 1'); await shot(page, `${at}-1`); await shot(page, `${at}-whole`, true);
    await page.click('#connect');
    await step(page, 2);
    assert.match(await text(page, '#head1'), /0xf39f…2266/);
    assert.ok(await page.locator('.step').nth(0).evaluate((e) => e.hasAttribute('data-done')));
    assert.ok(await page.locator('#review').isDisabled());
    await shot(page, `${at}-2-empty`);
    await page.fill('#place-notes input[name=note]', `${note('1', 'a')} ${note('0.1', 'b')}`);
    assert.equal(await page.locator('#place-notes .sft-note').count(), 2);
    assert.match(await text(page, '#head2'), /2 notes/);
    await fits(page, 'step 2'); await shot(page, `${at}-2`);
    await page.click('#review');
    await step(page, 3);
    await page.waitForSelector('#place-move .sft-sum', { timeout: 15_000 });
    assert.match(await text(page, '#place-move'), /You get, private[\s\S]*Withdrawal gas, at most[\s\S]*Space them out[\s\S]*Move 1\.1 ETH to Starfish/);
    assert.equal(await page.locator('#head3').evaluate((e) => e === document.activeElement), true);
    await fits(page, 'step 3'); await shot(page, `${at}-3`);
    await page.click('#head4'); await step(page, 4);
    await page.waitForFunction(() => /^0 ETH$/.test(document.querySelector('#held').textContent), null, { timeout: 15_000 });
    await fits(page, 'step 4'); await shot(page, `${at}-4`);
    // the account changes: the wallet is closed, and the notes, which are the visitor's, stay
    await page.evaluate(() => window.__switch(['0x' + '12'.repeat(20)]));
    await step(page, 1);
    assert.ok(await page.locator('#opened').isHidden());
    assert.match(await text(page, '#head2'), /2 notes/);
    await ctx.close();
  });
  check('notes can go in before the wallet is open, and connecting then goes straight to the fees', async () => {
    const ctx = await visitor(), page = await open(ctx);
    await page.click('#head2'); await step(page, 2);
    await page.fill('#place-notes input[name=note]', note('1', 'a'));
    await page.click('#head1'); await step(page, 1);
    await page.click('#connect'); await step(page, 3);
    assert.match(await text(page, '#place-move'), /Move 1 ETH to Starfish/);
    await ctx.close();
  });
  check('a signature that is refused says so, and the button is there to press again', async () => {
    const ctx = await visitor({ signs: false }), page = await open(ctx);
    await page.click('#connect');
    await page.waitForFunction(() => /\S/.test(document.querySelector('#panel1 .note').textContent) && !document.querySelector('#connect').disabled);
    assert.equal(await text(page, '#connect'), 'Sign to open Starfish');
    assert.equal(await page.locator('#panel1 .note[data-bad]').count(), 1);
    await shot(page, 'refused');
    await ctx.close();
  });
  check('a visit that comes back to ETH in its box is opened on it, with nothing signed again', async () => {
    const T = {}, ctx = await visitor({ T }), page = await open(ctx);
    await page.click('#connect'); await step(page, 2);
    await page.waitForFunction(() => !document.querySelector('#leave').hidden);
    await page.close();
    T.inFirst = E18;
    const back = await open(ctx);
    await step(back, 4);
    assert.match(await text(back, '#place-state'), /1 ETH in your box[\s\S]*Move into Starfish/);
    assert.match(await text(back, '#head4'), /In your box/);
    await shot(back, 'back');
    await ctx.close();
  });
  check('disconnect closes the wallet and forgets it on this device', async () => {
    const ctx = await visitor(), page = await open(ctx);
    await page.click('#connect'); await step(page, 2);
    await page.click('#head1'); await page.click('#leave');
    await page.waitForFunction(() => document.querySelector('#opened').hidden);
    await page.reload(); await page.waitForTimeout(1500);
    assert.ok(await page.locator('#opened').isHidden());
    await ctx.close();
  });
  check('the answers: a link to one opens it', async () => {
    const ctx = await visitor(), page = await open(ctx, '/tornado/#pending');
    assert.ok(await page.locator('#pending').evaluate((d) => d.open));
    await ctx.close();
  });
  // three at a time: each has a browser context and a world of its own
  await Promise.all([0, 1, 2].map(async () => { for (let c; (c = checks.shift());) { await c[1]().catch((e) => { e.message = `${c[0]}: ${e.message}`; throw e; }); n++; console.log(`ok - ${c[0]}`); } }));
  assert.deepEqual(errors, []);
  console.log(`${n} checks passed`);
} finally { await browser.close(); server.close(); }
