// The fast bridge page (dapp/fast/) in a real browser: the page and its module graph load under its content-security policy, a provider
// (the LP service of the machine tests, on a socket) is read and shown, the key sheet opens from the button and closes without a key.
//   PLAYWRIGHT=<path to playwright-core> node tests/fastbridge-page.mjs        (Node 22; SHOTS=<dir> saves screenshots)

import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { makeBoard } from '../dapp/fastbridge-board.js';
import { makeBoardHandler, boardKindOf } from '../fastbridge-lp/lib/board-http.mjs';
import { makeHttpServer } from '../fastbridge-lp/lib/http.mjs';
import { gatewayOf, makeAdPublisher } from '../dapp/fastbridge-mailbox.js';
import { closers, configFor, serve, httpWorld } from './lib/lp-harness.mjs';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core')); } catch { console.log('skip - needs playwright-core (PLAYWRIGHT=<path>)'); process.exit(0); }
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || null;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };


// The page's own entry script, replaced by one that gives the page logic a stand-in key, wallet and provider.
const STAND_IN = `
import { mountFast } from '/fast/ui.js';
import { mountProvide } from '/fast/provide.js';
import { mountBound } from '/fast/bound.js';
const TAC = 10n ** 8n, fns = new Set();
const keyS = { unlocked: false, key: null, onChange: (f) => { fns.add(f); }, };
const STEPS = ['Lock on Bitcoin', 'Lock in the pool', 'Claim', 'Done'];
const rec = (o) => ({ phase: 'broadcast', title: 'Waiting for Bitcoin', detail: 'The lock needs one confirmation, about ten minutes.', at: 0, steps: STEPS, ended: false, returned: false, amount: String(100n * TAC), receive: String(98n * TAC), created: 1, lockTxid: 'bb'.repeat(32), ...o });
let recs = [
  rec({ id: '01'.repeat(36), phase: 'offered', title: 'Waiting for the pool lock', detail: 'The provider is locking TAC in the pool for you.', at: 1, amount: String(2500n * TAC), receive: String(2492n * TAC) }),
  rec({ id: '02'.repeat(36), phase: 'done', title: 'Done', detail: 'The TAC is in your private balance.', at: 3, ended: true, created: Math.floor(Date.now() / 1000) - 3000 }),
  rec({ id: '03'.repeat(36), phase: 'refund-wait', title: 'Returning to Bitcoin', detail: 'The lock returns to your Bitcoin address when its timelock ends.', returned: true, amount: String(40n * TAC), receive: '0', opens: Math.floor(Date.now() / 1000) + 3 * 3600 }),
  rec({ id: '04'.repeat(36), phase: 'refunded', title: 'Returned', detail: 'The lock came back to your Bitcoin address.', at: 3, ended: true, returned: true, amount: String(40n * TAC), receive: '0', lockTxid: null }),
];
const terms = (feeBps, flat, max, avail = null) => ({ feeBps, flatFee: flat, minAmount: 10n * TAC, maxAmount: max, available: avail });
const providers = [
  { id: 'a', name: 'Tacit', ref: { kind: 'http', claimPub: 'a' }, terms: terms(30, TAC, 1000n * TAC) },
  { id: 'b', name: 'Provider 0a1b2c', ref: { kind: 'mailbox', claimPub: 'b' }, terms: terms(20, TAC, 5000n * TAC, 800n * TAC) },
];
const session = {
  balance: async () => 1234550000000n,
  quoteAll: async (ps, units) => {
    const quotes = ps.map((p) => { const fee = (units * BigInt(p.terms.feeBps)) / 10000n + p.terms.flatFee; return { provider: p, quote: { id: 'q' + p.id, btcValue: units, evmAmount: units - fee, fee, validUntil: Math.floor(Date.now() / 1000) + 600 } }; });
    return { quotes: quotes.sort((x, y) => (x.quote.evmAmount > y.quote.evmAmount ? -1 : 1)), failed: [] };
  },
  start: async ({ quotes }) => { const q = quotes[0].quote; recs = [rec({ id: 'aa'.repeat(36), amount: String(q.btcValue), receive: String(q.evmAmount) }), ...recs]; return { rec: {}, provider: quotes[0].provider }; },
  records: async () => recs,
  cost: async () => ({ fee: 3100, take: 8046, total: 11146, have: 50000, short: false }),
  run: ({ onChange }) => { onChange(recs); return () => {}; },
  recover: async () => [],
};
mountFast({
  root: document.getElementById('gate'), keyS,
  signIn: async () => { keyS.unlocked = true; keyS.key = { pubHex: '03' + 'cd'.repeat(32) }; fns.forEach((f) => f()); },
  discover: async () => providers,
  open: async () => session,
});
let boundNotes = [
  { txid: 'c1'.repeat(32), vout: 0, amount: 250n * TAC, state: 'ready', etaMins: 0 },
  { txid: 'c2'.repeat(32), vout: 0, amount: 40n * TAC, state: 'waiting', etaMins: 190 },
];
mountBound({
  root: document.getElementById('ready'), keyS, refreshMs: 100000,
  open: async () => ({
    balance: async () => 1234550000000n,
    bound: async () => boundNotes,
    bind: async ({ amount }) => { boundNotes = [...boundNotes, { txid: 'c3'.repeat(32), vout: 0, amount, state: 'waiting', etaMins: 280 }]; return { txid: 'c3'.repeat(32) }; },
    move: async (n) => { boundNotes = boundNotes.map((x) => (x.txid === n.txid ? { ...x, state: 'moved' } : x)); },
    unbind: async (n) => { boundNotes = boundNotes.filter((x) => x.txid !== n.txid); return { txid: 'c4'.repeat(32) }; },
  }),
});
const st = { running: false, accepting: false, open: 0, done: 0, earned: 0n, lastError: null };
mountProvide({
  root: document.getElementById('provide'), keyS, hasOpen: () => false, refreshMs: 100000,
  open: async () => ({
    inventory: async () => ({ pool: 4200n * TAC, coins: 2, address: 'bc1qexampleaddress000000000000000000000000', claimPub: '02' + 'ab'.repeat(32) }),
    start: async ({ accept }) => { st.running = true; st.accepting = accept !== false; st.open = 1; st.done = 3; st.earned = 4n * TAC + 20000000n; },
    stop: () => { st.running = false; st.accepting = false; }, status: async () => ({ ...st }),
  }),
});
`;

const web = createServer((req, res) => {
  // the page's own list names live services: here each check passes the ones it wants
  if (req.url.split('?')[0] === '/fast/lp.json') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"providers":[],"boards":[]}'); return; }
  let f = normalize(join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (!f.startsWith(DAPP)) { res.writeHead(403); return res.end(); }
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const WEB = `http://127.0.0.1:${web.address().port}`;

// a provider, the real LP service of the machine tests
const { w } = httpWorld();
// (it trades TAC for TAC: the page lists no provider of another pair)
const TAC_ID = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const lp = await serve(w, { config: configFor(w, { quote: { btcAsset: TAC_ID, evmAsset: '0x' + TAC_ID, feeBps: 30, flatFee: 200 } }), origins: ['*'] });
const claimPub = bytesToHex(w.lW.wallet.pub);


// a board with one provider's ad on it, served over a socket of its own
const board = makeBoard();
const boardServer = makeHttpServer({ handle: makeBoardHandler(board), origins: ['*'], maxBody: 131072, kindOf: boardKindOf, limits: { default: [1000, 1], write: [1000, 1] } });
await new Promise((r) => boardServer.listen(0, '127.0.0.1', r));
const BOARD = `http://127.0.0.1:${boardServer.address().port}`;
{
  const priv = new Uint8Array(32).fill(9), keys = gatewayOf(priv);
  const info = { btcAsset: TAC_ID, evmAsset: TAC_ID, minAmount: '1000000000', maxAmount: '50000000000', available: '20000000000', feeBps: 50, flatFee: '0', csvBlocks: 144, evmWindowSecs: 14400 };
  await makeAdPublisher({ board, handle: async ({ path }) => ({ status: 200, body: path === '/reverse/info' ? { ...info, direction: 'out', minAmount: '1500000000', maxAmount: '100000000000', available: '100000000000', feeBps: 25, flatFee: '200000000' } : info }), claimPriv: priv, claimPub: bytesToHex(secp.getPublicKey(priv, true)), keys, name: 'Board provider', everySecs: 60 }).publish();
}
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const browser = await chromium.launch();
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim());

async function visit(path, { entry = null, seed = null } = {}) {
  const page = await (await browser.newContext({ viewport: { width: 1000, height: 900 } })).newPage();
  if (seed) await page.addInitScript((kv) => { for (const [k, v] of kv) localStorage.setItem(k, v); }, seed);
  if (entry) await page.route(/\/fast\/app\.js/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: entry }));
  const bad = [];
  page.on('pageerror', (e) => bad.push(`page error: ${e.message}`));
  // every provider is asked for the other direction's terms (fast/discover.js), and one that sells only one way, as this one does, answers 404: not a fault
  const oneWay = (url) => url === `${lp.base}/reverse/info`;
  page.on('console', (m) => { if (m.type() === 'error' && !oneWay(m.location().url)) bad.push(`console: ${m.text()}`); });
  page.on('requestfailed', (r) => { if (!oneWay(r.url())) bad.push(`request failed: ${r.url()} ${r.failure()?.errorText}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !oneWay(r.url())) bad.push(`${r.status()} ${r.url()}`); });
  await page.goto(WEB + path, { waitUntil: 'networkidle' });
  return { page, bad, shot: async (name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); } };
}

try {
  // a provider the page is told of: its terms, and a button to open the wallet
  {
    const { page, bad, shot } = await visit(`/fast/?lp=${encodeURIComponent(lp.base)}&claimPub=${claimPub}`);
    await page.waitForFunction(() => /fee/.test(document.getElementById('fx-lp')?.textContent || ''), null, { timeout: 15000 });
    // headed by the section it is a view of, with its tab marked; no heading of its own under it
    const sec = await page.evaluate(() => `${document.querySelector('#sec-head h1')?.textContent}|${document.querySelector('#sec-head .sh-t a[aria-current="page"]')?.textContent}|${document.querySelectorAll('h1').length}`);
    ok((await page.title()) === 'tacit fast' && /^\$TAC\|Fast\s*bridge\|1$/.test(sec), `the page is "tacit fast", a tab of $TAC (${sec})`);
    ok(await page.$eval('#fx-alt a', (a) => a.getAttribute('href') === '/#/tac/bridge'), 'the regular bridge is linked from the card');
    // the amount first, before any wallet: what goes in and where, what arrives and where
    ok(/^From\s*Bitcoin/.test(await text(page, '#fx-pre .fx-f')) && /^To\s*Private/.test(await text(page, '#fx-pre .fx-f.priv')) && (await text(page, '#fx-pre-big')) === '—', 'the two sides say where the TAC goes from and to, and nothing arrives of no amount');
    ok(await page.$eval('#provide', (e) => !e.hidden) && (await text(page, '#pv-go')) === 'Sign in', 'anyone who comes by finds the provider panel, with a way to open the wallet');
    ok(/0\.30% \+ 0\.000002 TAC fee/.test(await text(page, '#fx-lp')), `the provider's fee is shown (${await text(page, '#fx-lp')})`);
    ok((await text(page, '#fx-go')) === 'Sign in' && !(await page.$eval('#fx-go', (e) => e.hidden)), 'the button reads Sign in');
    ok(await page.$eval('#fx-form', (e) => e.hidden), 'no form before a key');
    ok(!(await page.$('.fx-keep')), 'with nothing under way the page does not say to keep it open');
    // turned round, with a provider that does not sell that way: said, and the press is the regular bridge
    await page.fill('#fx-pre-amt', '120');
    await page.click('#fx-pre [data-flip]');
    await page.waitForFunction(() => /No provider is sending TAC to Bitcoin/.test(document.getElementById('rv-lp').textContent), null, { timeout: 15000 });
    ok(await page.evaluate(() => !document.getElementById('gate').offsetHeight && !!document.getElementById('send').offsetHeight && location.hash === '#send' && document.getElementById('rv-amt').value === '120'), 'the flip turns the card, with what was typed, and the address says so');
    ok(await page.$eval('#rv-slow', (a) => !a.hidden && a.getAttribute('href') === '/#/tac/bridge') && await page.$eval('#rv-go', (b) => b.hidden), 'with no one selling that way, the press is the regular bridge');
    await page.click('#send [data-flip]');
    ok(await page.evaluate(() => !!document.getElementById('gate').offsetHeight && !document.getElementById('send').offsetHeight && location.hash === ''), 'and it turns back');
    await page.fill('#fx-pre-amt', '');
    await shot('fast-signed-out');
    await page.click('#fx-go');
    await page.waitForSelector('.bsheet', { timeout: 5000 });
    ok(/Sign in to bridge or provide TAC/.test(await text(page, '.bsheet')), 'the sign-in sheet opens from the button, and says what for');
    await shot('fast-key-sheet');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.bsheet', { state: 'detached', timeout: 5000 }).catch(() => {});
    if (await page.$('.bsheet')) await page.click('.bsheet .x');
    await page.waitForFunction(() => !document.querySelector('.bsheet'), null, { timeout: 5000 });
    ok((await text(page, '#fx-st')) === '' && (await page.$eval('#fx-form', (e) => e.hidden)), 'closing the sheet without a key leaves the page as it was');
    ok(bad.length === 0, `no errors or failed requests (${bad.join(' | ')})`);
    await page.context().close();
  }
  // a pinned key that is not the provider's: the page treats it as offline
  {
    const { page, bad } = await visit(`/fast/?lp=${encodeURIComponent(lp.base)}&claimPub=02${'ab'.repeat(32)}`);
    await page.waitForFunction(() => /No provider is online/.test(document.getElementById('fx-lp')?.textContent || ''), null, { timeout: 15000 });
    ok(!/ fee/.test(await text(page, '#fx-lp')) && (await text(page, '#fx-go')) === 'Sign in', 'a provider with another key than the pinned one is not offered, and the wallet can still open to provide');
    ok(bad.length === 0, `no errors (${bad.join(' | ')})`);
    await page.context().close();
  }
  // a visitor who comes back with nothing signed in, to a bridge this browser kept that did not go through: told at once, with the way to move it on
  {
    const t0 = Math.floor(Date.now() / 1000) - 3 * 86400;
    const rec = (id, o) => [`tacit-fastbridge-v1:mainnet:02${'ab'.repeat(32)}:${id}`, JSON.stringify({ id, phase: 'refund-wait', confirmedAt: t0, csvBlocks: 144, created: t0, ...o })];
    const { page, bad, shot } = await visit('/fast/', { seed: [rec('r1'), rec('d1', { phase: 'done' })] });
    await page.waitForFunction(() => !document.getElementById('fx-back').hidden, null, { timeout: 15000 });
    const t = await text(page, '#fx-back');
    ok(/You have a bridge not finished in this browser/.test(t) && /a lock is due back now/.test(t), `a returning visitor is told of the bridge that did not finish, and that its lock is due (${t.slice(0, 110)})`);
    ok(!!(await page.$('#fx-back-open')), 'with a button to open the wallet, which moves it on');
    await shot('fast-returning');
    ok(bad.length === 0, `no errors (${bad.join(' | ')})`);
    await page.context().close();
    const none = await visit('/fast/', { seed: [rec('d2', { phase: 'done' })] });
    await none.page.waitForFunction(() => /No provider is online/.test(document.getElementById('fx-lp')?.textContent || ''), null, { timeout: 15000 });
    ok(await none.page.$eval('#fx-back', (e) => e.hidden), 'a browser with only finished bridges shows nothing');
    await none.page.context().close();
  }
  // no provider named: the list the page ships (none yet) says so, and that one can be waited for
  {
    const { page, bad, shot } = await visit('/fast/');
    await page.waitForFunction(() => /No provider is online/.test(document.getElementById('fx-lp')?.textContent || ''), null, { timeout: 15000 });
    ok(/wait for one/.test(await page.textContent('#fx-lp')), 'says one can be waited for');
    await shot('fast-no-provider');
    ok(bad.length === 0, `no errors (${bad.join(' | ')})`);
    await page.context().close();
  }
  // a provider that is only on a board: found from its ad, with the amount it can take now
  {
    const { page, bad } = await visit(`/fast/?board=${encodeURIComponent(BOARD)}`);
    await page.waitForFunction(() => /fee/.test(document.getElementById('fx-lp')?.textContent || ''), null, { timeout: 15000 });
    ok(/^Provider [0-9a-f]{12}/.test(await text(page, '#fx-lp')) && /0\.50%/.test(await text(page, '#fx-lp')) && /to 200 TAC now/.test(await text(page, '#fx-lp')), `the provider on the board is listed, by its key and not the name it gives itself (${await text(page, '#fx-lp')})`);
    ok(!(await page.$eval('#fx-go', (e) => e.hidden)), 'the page offers to open the wallet');
    ok(bad.length === 0, `no errors (${bad.join(' | ')})`);
    await page.context().close();
    // the same provider sells the other way: /fast/#send opens the card turned, with its price before any wallet
    const r = await visit(`/fast/?board=${encodeURIComponent(BOARD)}#send`);
    await r.page.waitForFunction(() => / fee/.test(document.getElementById('rv-lp')?.textContent || ''), null, { timeout: 15000 });
    ok(await r.page.$eval('.fx-page', (e) => e.dataset.dir === 'out') && /0\.25% \+ 2 TAC fee/.test(await text(r.page, '#rv-lp')) && /15 to 1,000 TAC/.test(await text(r.page, '#rv-lp')), `/fast/#send opens the card turned to Bitcoin (${await text(r.page, '#rv-lp')})`);
    await r.page.click('#rv-costs tr[data-size="100000000000"] button');
    ok((await r.page.inputValue('#rv-amt')) === '1000' && (await text(r.page, '#rv-big')) === '995.5' && /Fee\s*4\.5 TAC/.test(await text(r.page, '#rv-recv')) && (await text(r.page, '#rv-go')) === 'Sign in to send', `a size in the table is put in the field and estimated (${await text(r.page, '#rv-recv')})`);
    await r.shot('fast-send');
    ok(r.bad.length === 0, `no errors (${r.bad.join(' | ')})`);
    await r.page.context().close();
  }
  // the page's states with a key open, drawn by the real page logic over a stand-in wallet and provider: the form, the quote, the press, the bridges
  {
    const { page, bad, shot } = await visit('/fast/', { entry: STAND_IN });
    await page.waitForFunction(() => /fee/.test(document.getElementById('fx-lp')?.textContent || ''), null, { timeout: 15000 });
    await page.click('#fx-go');
    await page.waitForFunction(() => !document.getElementById('fx-form').hidden && /on Bitcoin/.test(document.getElementById('fx-bal').textContent), null, { timeout: 5000 });
    ok(/12,345\.5 TAC on Bitcoin/.test(await text(page, '#fx-bal')), `the TAC on Bitcoin is shown (${await text(page, '#fx-bal')})`);
    ok(/2 providers online/.test(await text(page, '#fx-lp')) && /cheapest 0\.20%/.test(await text(page, '#fx-lp')), `two providers are summed up (${await text(page, '#fx-lp')})`);
    ok((await text(page, '#fx-go')) === 'Bridge' && await page.$eval('#fx-go', (e) => e.disabled), 'the button reads Bridge and waits for an amount');
    ok(await page.$eval('#fx-list', (e) => !e.hidden) && (await page.$$('#fx-list .fx-rec')).length === 4, 'the bridges under way are listed');
    await page.fill('#fx-amt', '5');
    ok(/The least is 10 TAC/.test(await text(page, '#fx-st')), 'an amount under the least is said');
    await page.fill('#fx-amt', '250');
    await page.waitForFunction(() => !document.getElementById('fx-recv').hidden, null, { timeout: 5000 });
    ok(/Provider\s*Provider 0a1b2c/.test(await text(page, '#fx-recv')) && (await text(page, '#fx-big')) === '248.5' && /Bitcoin fee\s*≈ 11,146 sats/.test(await text(page, '#fx-recv')) && /Time\s*about 15 minutes/.test(await text(page, '#fx-recv')), `the better of the two quotes is shown (${await text(page, '#fx-recv')})`);
    ok(!(await page.$eval('#fx-go', (e) => e.disabled)), 'the button is ready');
    await shot('fast-quote');
    await page.click('#fx-go');
    await page.waitForFunction(() => document.getElementById('fx-go').textContent === 'Press again to bridge', null, { timeout: 5000 });
    ok(/returns to your address after about a day/.test(await text(page, '#fx-st')), `the first press says what happens if the provider stops (${await text(page, '#fx-st')})`);
    await shot('fast-confirm');
    await page.click('#fx-go');
    await page.waitForFunction(() => /Started/.test(document.getElementById('fx-st').textContent), null, { timeout: 5000 });
    ok((await page.$$('#fx-list .fx-rec')).length === 5 && (await page.inputValue('#fx-amt')) === '', 'the new bridge is at the top and the amount is cleared');
    // what a finished bridge is, and what to do with it: a private balance is not an Ethereum wallet, and the way to one is a link that carries the amount
    {
      const done = await page.$eval('#fx-list .fx-rec[data-phase="done"]', (e) => ({ text: e.textContent, hrefs: [...e.querySelectorAll('a')].map((a) => a.getAttribute('href')) }));
      ok(/not yet in an Ethereum wallet/.test(done.text) && done.hrefs.includes('/#card=shield:tac:wallet'), 'a finished bridge says its TAC is private, not in a wallet yet, and links to the Withdraw tab');
      ok(!/not yet in an Ethereum wallet/.test(await text(page, '#fx-list .fx-rec[data-phase="refunded"]')), 'a bridge that came back to Bitcoin does not say it');
      ok(/Private TAC on Ethereum, in your Tacit wallet/.test(await text(page, '.fx-tip')) && /withdraw it afterwards/.test(await text(page, '.fx-tip')), 'the receive line says what private means and how to hold it in a wallet');
      await page.click('#fx-how summary');
      ok(await page.$eval('#fx-how', (e) => e.open) && /not an Ethereum wallet/.test(await text(page, '#fx-how')) && /Keep this page open until it says Done/.test(await text(page, '#fx-how')), 'the explainer opens and says what a private balance is and to keep the page open');
      await shot('fast-explainer');
      await page.click('#fx-how summary');
      const back = await text(page, '#fx-back'), href = await page.$eval('#fx-back a[download]', (a) => a.getAttribute('href')).catch(() => '');
      ok(/A lock is coming back to your Bitcoin address/.test(back) && /due in about 3 hours/.test(back) && /his page sends it back/.test(back), `a signed-in visitor is told a returning lock is due in about 3 hours and that the page sends it (${back.slice(0, 120)})`);
      ok(/^data:text\/calendar/.test(href) && /DTSTART/.test(decodeURIComponent(href)) && /Open%20Tacit|Open Tacit/.test(decodeURIComponent(href)), 'with a calendar reminder for the time it is due');
    }
    await shot('fast-bridges');
    // the ready-for-Ethereum panel: bound notes listed, a ready one moved, a bind sent
    ok(await page.$eval('#ready', (e) => e.hidden), 'the ready-for-Ethereum panel is unlisted');
    await page.evaluate(() => { location.hash = '#ready'; });
    await page.waitForFunction(() => !document.getElementById('ready').hidden && document.getElementById('ready').open, null, { timeout: 5000 });
    ok(true, 'and /fast/#ready shows it, open');
    await page.waitForFunction(() => document.querySelector('#bd-list [data-move]'), null, { timeout: 5000 });
    ok(/250 TAC\s*Move to Ethereum/.test(await text(page, '#bd-list')) && /40 TAC\s*Ready in about 3 hours/.test(await text(page, '#bd-list')), `the bound notes are listed (${await text(page, '#bd-list')})`);
    await shot('fast-ready');
    await page.click('#bd-list [data-move]');
    await page.waitForFunction(() => /moved to your private balance/.test(document.getElementById('bd-st').textContent), null, { timeout: 5000 });
    ok(!/250 TAC/.test(await text(page, '#bd-list')), 'a moved note leaves the list');
    await page.fill('#bd-amt', '100');
    await page.click('#bd-go');
    await page.waitForFunction(() => /ready in about 4 hours/.test(document.getElementById('bd-st').textContent), null, { timeout: 5000 });
    ok(/100 TAC/.test(await text(page, '#bd-list')), 'a bind is listed as waiting');
    await shot('fast-ready-bound');
    // the provider panel: shown once a key is open, read when opened, started with a fee and a size, stopped
    ok(!(await page.$eval('#provide', (e) => e.hidden)), 'the provider panel shows once a key is open');
    if (!(await page.$eval('#provide', (e) => e.open))) await page.click('#provide > summary');      // (the Chains section's view of this page opens the panel itself)
    await page.waitForFunction(() => /Your private TAC/.test(document.getElementById('pv-inv').textContent), null, { timeout: 5000 });
    ok(/4,200 TAC/.test(await text(page, '#pv-inv')) && (await page.inputValue('#pv-fee')) === '0.30' && (await page.inputValue('#pv-most')) === '1000', `the panel reads the key (${await text(page, '#pv-inv')})`);
    await page.fill('#pv-fee', '0.25'); await page.fill('#pv-most', '500');
    await shot('fast-provide');
    await page.click('#pv-go');
    await page.waitForFunction(() => document.getElementById('pv-go').textContent === 'Stop providing', null, { timeout: 5000 });
    ok(/Earned\s*4\.2 TAC/.test(await text(page, '#pv-run')) && /Open bridges\s*1/.test(await text(page, '#pv-run')), `the work is shown (${await text(page, '#pv-run')})`);
    await shot('fast-providing');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot('fast-phone');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll on a phone');
    await page.fill('#fx-amt', '12345.5678');
    await page.setViewportSize({ width: 320, height: 700 });
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && ((i) => i.scrollWidth <= i.clientWidth + 1)(document.getElementById('fx-amt'))), 'nor on a narrow one, and a long amount is drawn whole');
    await shot('fast-narrow');
    ok(bad.length === 0, `no errors (${bad.join(' | ')})`);
    await page.context().close();
  }
  // nobody online: the amount is waited for, the want reaches the board under a key of its own and is kept in the browser, the holder
  // is told when a provider comes online, and the bridge it then starts takes the want down
  {
    const entry = `
import { mountFast } from '/fast/ui.js';
import { makeWants } from '/fast/want.js';
const TAC = 10n ** 8n, fns = new Set();
const keyS = { unlocked: false, key: null, onChange: (f) => { fns.add(f); } };
const terms = { feeBps: 30, flatFee: TAC, minAmount: 10n * TAC, maxAmount: 2000n * TAC, available: null };
window.__said = [];
mountFast({
  root: document.getElementById('gate'), keyS, refreshMs: 300,
  wants: makeWants({ boards: [${JSON.stringify(BOARD)}] }), notify: (t) => window.__said.push(t),
  signIn: async () => { keyS.unlocked = true; keyS.key = { pubHex: '03' + 'cd'.repeat(32) }; fns.forEach((f) => f()); },
  discover: async () => (window.__online ? [{ id: 'a', name: 'Tacit', ref: { kind: 'http', claimPub: 'a' }, terms }] : []),
  open: async () => ({
    balance: async () => 1500n * TAC,
    quoteAll: async (ps, units) => ({ quotes: ps.map((p) => ({ provider: p, quote: { id: 'q', btcValue: units, evmAmount: units - TAC, fee: TAC, validUntil: Math.floor(Date.now() / 1000) + 600 } })), failed: [] }),
    start: async () => { window.__started = true; return { rec: {}, provider: null }; },
    records: async () => [], run: () => () => {}, recover: async () => [],
  }),
});`;
    const { page, bad, shot } = await visit(`/fast/?board=${encodeURIComponent(BOARD)}`, { entry });
    await page.waitForFunction(() => /No provider is online/.test(document.getElementById('fx-lp').textContent), null, { timeout: 15000 });
    await page.click('#fx-go');
    await page.waitForFunction(() => !document.getElementById('fx-form').hidden, null, { timeout: 5000 });
    await page.fill('#fx-amt', '1000');
    await page.waitForFunction(() => document.getElementById('fx-go').textContent === 'Wait for a provider', null, { timeout: 5000 });
    ok(true, 'an amount nobody takes offers to wait for a provider');
    await shot('fast-wait-offer');
    const before = board.wants().length;
    await page.click('#fx-go');
    await page.waitForFunction(() => !document.getElementById('fx-wait').hidden, null, { timeout: 5000 });
    ok(/Waiting for a provider for 1,000 TAC/.test(await text(page, '#fx-wait')), `the page says it waits (${await text(page, '#fx-wait')})`);
    const posted = board.wants();
    ok(posted.length === before + 1 && posted[0].amount === String(1000n * 10n ** 8n) && posted[0].pub !== '03' + 'cd'.repeat(32), 'the want is on the board, under a key of its own');
    ok(await page.evaluate(() => !!localStorage.getItem('tacit-fastbridge-want-v1:03' + 'cd'.repeat(32))), 'and kept in the browser for the front page');
    await shot('fast-waiting');
    await page.evaluate(() => { window.__online = true; });
    await page.waitForFunction(() => window.__said.length === 1, null, { timeout: 5000 });
    ok(/A provider can take your 1,000 TAC now/.test(await page.evaluate(() => window.__said[0])), 'told when a provider can take it');
    await page.waitForFunction(() => document.getElementById('fx-go').textContent === 'Bridge' && !document.getElementById('fx-go').disabled, null, { timeout: 5000 });
    await shot('fast-wait-met');
    await page.click('#fx-go');
    await page.waitForFunction(() => document.getElementById('fx-go').textContent === 'Press again to bridge', null, { timeout: 5000 });
    await page.click('#fx-go');
    await page.waitForFunction(() => window.__started && !localStorage.getItem('tacit-fastbridge-want-v1:03' + 'cd'.repeat(32)), null, { timeout: 5000 });
    await page.waitForFunction(() => document.getElementById('fx-wait').hidden, null, { timeout: 5000 });
    ok(board.wants().length === before, 'the bridge takes the want down, here and on the board');
    ok(bad.length === 0, `no errors (${bad.join(' | ')})`);
    await page.context().close();
  }
} finally {
  await browser.close();
  web.close();
  boardServer.close();
  boardServer.closeAllConnections?.();
  while (closers.length) { try { await closers.pop()(); } catch { /* closed */ } }
}
console.log(`\n${n} ok, ${fails} failed`);
process.exit(fails ? 1 : 0);
