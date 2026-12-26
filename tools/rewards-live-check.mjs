#!/usr/bin/env node
// A read-only check of the live airdrop and points pages in a real browser: nothing is signed or sent. The wallet is a stub that only answers
// account reads (it is set to the Precision pool's own address, which holds TAC and ETH, so the farm has something to fill in).
//
//   PLAYWRIGHT=/path/to/node_modules/playwright-core node tools/rewards-live-check.mjs [https://tacit.finance]
//
// It reads the page and its list of what pays TAC (season 2's pots, the TAC / ETH pool's rate, tasks), a lookup by address and by name with
// both seasons' rows, the folds, the links into the page (/airdrop, another page's wallet sheet), and the pool row opened with a wallet that
// holds TAC; it fails on a console error, a CSP violation or a page error. Exit 1 on any failure.
// (Playwright's own browser when it is installed, else the machine's Chrome.)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const BASE = (process.argv[2] || 'https://tacit.finance').replace(/\/$/, '');
const POOL = '0x0155358241411dB868BA714aE7c83A27087e3D6E', TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', SEEN = '0xd59c2f78d5e6ad8c69ef11e39af7b8cfdb9faf36', LISTED = '0x1c0aa8ccd568d90d61659f060d1bfb1e6f855a20';
let fails = 0;
const bad = [];
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
const stub = (acct) => `window.ethereum = { request: async ({ method }) => { if (method === 'eth_requestAccounts' || method === 'eth_accounts') return ['${acct}']; if (method === 'eth_chainId') return '0x1'; throw Object.assign(new Error('a read-only check sends nothing'), { code: 4001 }); }, on() {}, removeListener() {} };`;
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome', headless: true }));
const open = async (wallet) => {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  if (wallet) await ctx.addInitScript(stub(wallet));
  const p = await ctx.newPage();
  p.on('pageerror', (e) => bad.push(`page error: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') bad.push(`console: ${m.text().slice(0, 150)}`); });
  return p;
};
const wait = (p, fn, ms = 30000) => p.waitForFunction(fn, null, { timeout: ms });
const connectBrowserWallet = async (p) => {
  await p.click('#wallet-chip');
  await p.waitForSelector('.bsheet .way', { timeout: 15000 }).then(() => p.click('.bsheet .way:has-text("Browser wallet")')).catch(() => {});
};
try {
  // the page, the list of what pays TAC, a lookup by address and by name, the token row
  let p = await open();
  await p.goto(`${BASE}/rewards/`);
  await p.waitForSelector('#tok');
  ok((await p.$eval('#tok [data-copy]', (e) => e.dataset.copy)) === TAC && (await p.$eval('#tok a', (e) => e.href)).endsWith(`/token/${TAC}`), 'the TAC token row: address, copy, and its Etherscan token page');
  await wait(p, () => /^\d/.test(document.querySelector('#farm-apr')?.textContent || '')).catch(() => {});
  ok(/^\d/.test(await p.textContent('#farm-apr')), `the TAC / ETH pool's row carries what it pays a year (${(await p.textContent('#farm-apr')).trim()})`);
  await wait(p, () => /^\d/.test(document.querySelector('#sf-f')?.textContent || '') && /^\d/.test(document.querySelector('#pts-f')?.textContent || '') && !!document.querySelector('#tk-f')?.textContent, 30000).catch(() => {});
  ok(/Season 2 · Day \d+ of 90/.test(await p.textContent('#pts-s')) && /^\d[\d,]* TAC a day$/.test((await p.textContent('#pts-f')).trim()), `the list says the season's day and what all of it pays (${(await p.textContent('#pts-s')).trim()}, ${(await p.textContent('#pts-f')).trim()})`);
  const pots = await p.evaluate(() => ['#sf-f', '#mine-f', '#wei-f', '#tk-f'].map((id) => document.querySelector(id)?.textContent.trim()));
  ok(pots.slice(0, 3).every((x) => /^\d/.test(x)) && /^(\d|—)/.test(pots[3] || ''), `each row carries its own pot: Starfish ${pots[0]}, proving ${pots[1]}, .wei names ${pots[2]} TAC a day; tasks ${pots[3]} TAC left`);
  ok(!(await p.$('#farms a[data-priv], #farms .wait')), 'the farms that ended are not listed as paying (they are under Ended)');
  ok(!(await p.$('#lp-usd, #lp-eth, [data-lp]')), 'there are no rows for the TACD and TACE markets (the TAC vaults are paused)');
  // a lookup by address: both seasons answer, each with its own row
  await p.fill('#q', LISTED);
  await wait(p, () => document.querySelector('#c-pts2 .rw') && !document.querySelector('#c-pts2 .sk, #c-pts .sk') && !document.querySelector('#yours [data-checking]') && /points/.test(document.querySelector('#c-pts')?.textContent || ''));
  ok(/^Season 2/.test((await p.textContent('#c-pts2')).trim()) && /^Season 1\s*ended/.test((await p.textContent('#c-pts')).trim()), 'a lookup by address reads season 2 and season 1, in that order');
  ok(/TAC to claim|Nothing to claim yet/.test(await p.textContent('#tot')), `and the total says what is to claim (${(await p.textContent('#tot')).trim()})`);
  ok((await p.$$eval('#yours [data-claim]', (a) => a.map((b) => b.dataset.addr))).every((a) => a === LISTED), 'every claim on the page is for the address looked up');
  // the folds, on that address
  await p.waitForSelector('#c-pts [data-days]', { timeout: 30000 });
  await p.click('#c-pts [data-days] > summary'); await p.waitForSelector('#c-pts .rows li', { timeout: 20000 });
  ok(!/in progress/.test(await p.textContent('#c-pts .rows')), 'season 1\'s days stop at its last day: none is "in progress"');
  await p.click('#sf-row > summary'); await wait(p, () => /#\d+ of \d+|Points board|points/.test(document.querySelector('#sf-b')?.textContent || ''), 20000);
  await p.click('#lb > summary'); await p.waitForSelector('#lb-b .board li', { timeout: 20000 });
  ok(true, `the folds read: ${await p.$$eval('#c-pts .rows li', (a) => a.length)} days, Starfish's points, ${await p.$$eval('#lb-b .board li', (a) => a.length)} on season 1's final board`);
  await p.fill('#q', 'vitalik.eth');
  await wait(p, () => /vitalik/.test(document.querySelector('.who')?.textContent || '') && !document.querySelector('#c-air .sk') && /Airdrop/.test(document.querySelector('#c-air')?.textContent || ''));
  ok(/Airdrop/.test(await p.textContent('#c-air')), `a lookup by .eth name reads its airdrop (${(await p.textContent('#c-air')).trim().slice(0, 70)})`);
  // the ways in
  p = await open();
  await p.goto(`${BASE}/`);
  ok((await p.getAttribute('header.top .sn a[href="/rewards/"]', 'href')) === '/rewards/', 'the header menu links to the rewards page');
  await p.goto(`${BASE}/airdrop`);
  await p.waitForURL('**/rewards/**', { timeout: 15000 }).catch(() => {});
  ok(new URL(p.url()).pathname === '/rewards/', `/airdrop lands on the rewards page (${p.url()})`);
  p = await open(POOL);
  await p.goto(`${BASE}/teth/`);
  await p.waitForSelector('#wallet-chip');
  await connectBrowserWallet(p);
  await wait(p, () => /0x[0-9a-f]{4}/i.test(document.querySelector('#wallet-label')?.textContent || ''), 20000);
  await wait(p, () => !document.querySelector('.bsheet'), 15000);
  await p.click('#wallet-chip');
  await p.waitForSelector('.bsheet a[href^="/rewards/?q=0x"]', { timeout: 15000 });
  ok(true, "another page's wallet sheet links to the account's airdrop and points");
  // the header's dot: a wallet on an account with rewards left to claim (the stub never signs)
  p = await open(LISTED);
  await p.goto(`${BASE}/teth/`);
  await p.waitForSelector('#wallet-chip');
  await connectBrowserWallet(p);
  await wait(p, () => document.querySelector('header.top .sn')?.hasAttribute('data-owed'), 60000);
  ok((await p.getAttribute('header.top .sn a[href="/rewards/"]', 'aria-label')) === 'Rewards, something to claim', 'the Rewards link in the header has its dot for an account with something to claim');
  // the farm, for a wallet that holds TAC: its row says what is held, opens, and fills in
  p = await open(POOL);
  await p.goto(`${BASE}/rewards/?q=${POOL}`);
  await p.waitForSelector('#tok');
  await p.waitForTimeout(1500);
  await connectBrowserWallet(p);
  await wait(p, () => /TAC held/.test(document.querySelector('#farm-s')?.textContent || ''));
  await p.click('#farm > summary');
  await wait(p, () => /Goes in/.test(document.querySelector('#fm-rcpt')?.textContent || '') && Number(document.querySelector('#fm-tacamt')?.value) > 0, 60000);
  ok(/Add liquidity/.test(await p.textContent('#fm-go')) && !(await p.$eval('#fm-go', (b) => b.disabled)), `the pool opens filled in (${await p.inputValue('#fm-amt')} ETH + ${await p.inputValue('#fm-tacamt')} TAC)`);
  ok(/TAC a day/.test(await p.textContent('#fm-rcpt')), 'and its receipt says what the shares earn a day');
  ok(!(await p.evaluate(() => document.querySelector('#fm-prog')?.checkVisibility())), 'with no list of farms in the form: the ended ones are the page\'s own row');
} catch (e) {
  fails++; console.log('FAIL', e.message.split('\n')[0]);
} finally { await browser.close(); }
ok(bad.length === 0, `no page errors, console errors or CSP violations${bad.length ? `: ${bad.slice(0, 4).join(' | ')}` : ''}`);
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
