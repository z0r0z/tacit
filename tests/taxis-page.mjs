// The /taxis/ page (dapp/taxis/) in a real browser, under its content-security policy and with no network: the site's two route modules (the Ethereum wallet route and the
// esplora route) are replaced by stand-ins that answer from fixtures, so the tracker and the tripwire card can be seen in states the chain has not reached yet. Checks that the
// module graph loads clean (no console error, so the policy holds) and that nothing is requested outside the page's own origin; the tracker below the line, one wei short, reached
// and final; Ethereum unreadable and recovering; the tripwire card waiting, opened, taken back, with its ids not set yet, and with the Bitcoin route down; the lab (decoder
// with the vending example, step-through, tabs); the data file missing; and no horizontal scroll at phone widths.
//   PLAYWRIGHT=<path to playwright-core> node tests/taxis-page.mjs        (Node 22; PW_CHANNEL=chrome uses an installed Chrome; SHOTS=<dir> saves screenshots)
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import assert from 'node:assert/strict';
import { EXAMPLES } from '../dapp/taxis/decode.js';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core')); } catch { console.log('skip - needs playwright-core (PLAYWRIGHT=<path>)'); process.exit(0); }
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const REAL = JSON.parse(readFileSync(join(DAPP, 'taxis/demos.json'), 'utf8'));
// The data file now holds the finished tripwire (nothing to watch). The live check is seen on the same data with the tripwire put back as it stood before anything was sent,
// which is what every page below is served unless a check hands it other data; the finished file is checked as it is (the 75 ETH lock's result is in it).
const W = { lockAddress: 'bc1p8xefn0ep6rdaycchywzfmdpckjlz9h0z3acvmktlx26mpwvn2gyqvf5dkc', fundingTxid: 'ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef',
  coin: { txid: '5803b0e505a26f55772128925c6f5993798c5cb9b1971edd5408715c77eb25fa', vout: 2 }, triggerTxid: '892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4',
  fundingVout: 0, minConfs: 2, windowEndsBlock: 981790, refundAfterBlock: 981950 };
const DATA = (() => {
  const d = JSON.parse(JSON.stringify(REAL)), t = d.demos.find((x) => x.id === 'tripwire');
  d.tracker.result = null;   // the 75 ETH lock as it stood before it opened: the tracker counts toward the line
  t.status = 'running'; t.statusText = 'Running now'; t.headline = ''; t.watch = JSON.parse(JSON.stringify(W));
  t.steps = [
    { label: 'Lock written', note: '31 GB lock file; statement of 167 bytes', state: 'done', src: 'log' },
    { label: 'Bitcoin output funded', note: '1,000 sats to the lock', state: 'pending', src: 'chain', watch: 'funding' },
    { label: 'Trigger coin spent', note: 'our own coin, 738 sats; the spend must reach 2 confirmations', state: 'pending', src: 'chain', watch: 'trigger' },
    { label: 'Proof made', state: 'pending', src: 'log' },
    { label: 'Lock opened', state: 'pending', src: 'log' },
    { label: 'Spent on Bitcoin', state: 'pending', src: 'chain', watch: 'sweep' },
  ];
  d.life.runs[2] = { id: 'tripwire', label: 'Tripwire (spent coin opens it)', pending: true, stages: {}, total: 'Timings appear here when the run finishes.' };
  return d;
})();

const server = createServer((req, res) => {
  let p = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (p.endsWith('/')) p += 'index.html';
  const f = join(DAPP, p);
  if (!f.startsWith(DAPP) || !existsSync(f) || !statSync(f).isFile()) { res.writeHead(404); return res.end('no'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
let failed = 0;
const check = async (name, fn) => { try { await fn(); console.log('ok -', name); } catch (e) { failed++; console.log('not ok -', name, '\n ', e.message); } };

// ---- the stand-ins for /private-route.js (walletRpcFetch) and /esplora-route.js (esploraGet): they answer from window.__eth(method, params) and window.__btc[path]
const STUB_ROUTE = `export const walletRpcFetch = () => async (url, init) => {
  if (window.__ethDown) throw new TypeError('down');
  const one = (c) => ({ jsonrpc: '2.0', id: c.id, result: window.__eth(c.method, c.params) });
  const b = JSON.parse(init.body);
  return new Response(JSON.stringify(Array.isArray(b) ? b.map(one) : one(b)), { status: 200, headers: { 'content-type': 'application/json' } });
};`;
const STUB_ESPLORA = `export async function esploraGet(path) {
  if (window.__btcDown) throw Object.assign(new Error('down'), { status: 502 });
  const m = window.__btc || {};
  if (!(path in m)) throw Object.assign(new Error('Transaction not found'), { status: 404 });
  return { value: m[path] };
}`;
const E18 = 10n ** 18n;
const pool = (latest, finalized = latest) => ({ latest: String(latest), finalized: String(finalized) });
const tx = (txid, { confirmed = false, block = null, vin = [], vout = [] } = {}) => ({ txid, status: confirmed ? { confirmed: true, block_height: block, block_time: 1_797_710_038 } : { confirmed: false }, vin, vout });
const FUND = (o = {}) => tx(W.fundingTxid, { vout: [{ scriptpubkey_address: W.lockAddress, value: 1000 }, { scriptpubkey_address: 'bc1qchange', value: 1170 }], ...o });
const TRIG = tx(W.triggerTxid, { confirmed: true, block: 980_835, vin: [{ txid: W.coin.txid, vout: W.coin.vout, witness: ['aa'.repeat(64)] }], vout: [{ value: 500 }] });
const SWEEP_TX = 'fe'.repeat(32);
const spentCoin = { [`/tx/${W.coin.txid}/outspend/${W.coin.vout}`]: { spent: true, txid: W.triggerTxid, status: { confirmed: true, block_height: 980_835 } } };
const WAITING = { [`/tx/${W.fundingTxid}`]: FUND(), [`/tx/${W.coin.txid}/outspend/${W.coin.vout}`]: { spent: false }, [`/tx/${W.fundingTxid}/outspend/0`]: { spent: false } };
const swept = (witness) => ({
  [`/tx/${W.fundingTxid}`]: FUND({ confirmed: true, block: 980_834 }), [`/tx/${W.triggerTxid}`]: TRIG, ...spentCoin,
  [`/tx/${W.fundingTxid}/outspend/0`]: { spent: true, txid: SWEEP_TX, vin: 0, status: { confirmed: true, block_height: 980_962 } },
  [`/tx/${SWEEP_TX}`]: tx(SWEEP_TX, { confirmed: true, block: 980_962, vin: [{ txid: W.fundingTxid, vout: 0, witness }] }),
});

// a page with the stand-ins in place. Every request outside the page's own origin is recorded (there should be none: the stand-ins answer for the two route modules).
async function open({ eth = pool(61n * E18), btc = WAITING, ethDown = false, btcDown = false, scheme = 'light', width = 1100, data = DATA, wait = '#tk[data-state]:not([data-state="loading"])' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
  const page = await ctx.newPage();
  const problems = [], outside = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('request', (r) => { if (!r.url().startsWith(base) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await page.route(/\/private-route\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: STUB_ROUTE }));
  await page.route(/\/esplora-route\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: STUB_ESPLORA }));
  if (data) await page.route('**/taxis/demos.json', (r) => (data === 404 ? r.fulfill({ status: 404, body: 'no' }) : r.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })));
  await page.addInitScript(({ eth, btc, ethDown, btcDown }) => {
    const L = BigInt(eth.latest), F = BigInt(eth.finalized);
    window.__btc = btc; window.__ethDown = ethDown; window.__btcDown = btcDown;
    window.__eth = (m, p) => (m === 'eth_getBalance' ? '0x' + (p[1] === 'finalized' ? F : L).toString(16) : m === 'eth_getBlockByNumber' ? { number: '0x196e100', timestamp: '0x69458e5f' } : null);
  }, { eth, btc, ethDown, btcDown });
  await page.goto(`${base}/taxis/`);
  await page.waitForSelector(wait, { timeout: 15000 });
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();           // as shown (a chip is drawn in capitals by the stylesheet)
  const plain = async (sel) => ((await page.locator(sel).first().textContent()) || '').replace(/\s+/g, ' ').trim();   // as written in the page
  const live = async () => { await page.waitForSelector('#demo-tripwire .live-row', { timeout: 15000 }); return text('#demo-tripwire .live-box'); };
  return { page, ctx, problems, outside, text, plain, live };
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `taxis-${name}.png`), fullPage: true }); };
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const clean = (p) => { assert.deepEqual(p.problems, [], 'console errors'); assert.deepEqual(p.outside, [], 'requests outside the page'); };

await check('the finished tripwire: the data file as it is shows three finished cards, links the three Bitcoin transactions, and has no live check', async () => {
  const p = await open({ data: REAL });
  assert.equal(await p.page.locator('#demo-list > article[data-status="done"]').count(), 3);
  assert.equal(await p.page.locator('#demo-tripwire ol.steps > li.done').count(), 6);
  assert.equal(await p.page.locator('#demo-tripwire .live-box').count(), 0);
  for (const id of ['ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef', '892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4', '90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7']) assert.ok(await p.page.locator(`#demo-tripwire a[href$="${id}"]`).count() >= 1, `linked ${id.slice(0, 8)}`);
  assert.match(await p.text('#demo-tripwire'), /31 minutes from the trigger/);
  await shot(p.page, 'tripwire-finished'); clean(p); await p.ctx.close();
});

const LOCK75 = { funding: '4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682', sweep: 'e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513' };
await check('the 75 ETH lock opened: the result is above the panel with its six steps and links, the hero tile says Done, and the panel says where the pool stands now', async () => {
  const p = await open({ data: REAL, eth: pool(76n * E18 + 243_800_000_000_000_000n) });
  assert.equal(await p.page.locator('#tk-result').isVisible(), true);
  assert.equal(await p.text('#tk-result h3'), 'What happened');
  assert.equal(await p.page.locator('#tk-result ol.steps > li.done').count(), 6);
  for (const href of [`https://mempool.space/tx/${LOCK75.funding}`, `https://mempool.space/tx/${LOCK75.sweep}`, 'https://mempool.space/block/980811', 'https://mempool.space/block/980938', 'https://etherscan.io/block/26671834']) assert.ok(await p.page.locator(`#tk-result a[href="${href}"]`).count() >= 1, `links ${href.slice(0, 48)}`);
  assert.match(await p.text('#tk-result .headline'), /^57 minutes from the start of the proof to the block holding the spend\./);
  const above = await p.page.evaluate(() => document.getElementById('tk-result').getBoundingClientRect().bottom <= document.getElementById('tk').getBoundingClientRect().top + 1);
  assert.equal(above, true, 'the result sits above the live panel');
  assert.equal(await p.text('#tk-now'), 'The pool now'); assert.equal(await p.text('#tk-eth'), '76.2438');
  assert.equal(await p.plain('#tk-state'), '75 ETH or more'); assert.match(await p.text('#tk-msg'), /^Opened on 20 December; the coins are spent\./);
  assert.match(await p.text('#tk-cta'), /^See Starfish/); assert.equal(await p.page.locator('#tk-togo').isVisible(), false, '"to go" is not shown once the lock is spent');
  assert.equal(await p.plain('#st-live .chip'), 'Done'); assert.equal(await p.text('#st-live .m'), 'Spent on Bitcoin \u00b7 block 980,938'); assert.equal(await p.page.locator('#st-live .bar').isVisible(), false);
  await p.page.locator('#tk-result details > summary').click();
  assert.match(await p.text('#tk-result details'), /76\.24385364 ETH at Ethereum block 26,671,834/);
  assert.equal(await p.page.locator('#demo-list > article[data-status="done"]').count(), 3);
  await shot(p.page, 'opened'); clean(p); await p.ctx.close();
});

await check('below the line: the figures, the way in to Starfish, the three cards, the waiting tripwire; no console error and nothing requested outside the page', async () => {
  const p = await open({});
  assert.equal(await p.plain('#tk-state'), 'Below 75 ETH'); assert.equal(await p.text('#tk-eth'), '61.0000'); assert.equal(await p.text('#tk-togo'), '14.0000'); assert.equal(await p.text('#tk-pct'), '81.3%');
  assert.equal(await p.page.locator('#tk-cta').getAttribute('href'), '/starfish/'); assert.match(await p.text('#tk-cta'), /^Add ETH on Starfish to help it cross/);
  assert.equal(await p.page.locator('#tk-bar').getAttribute('aria-valuenow'), '81');
  assert.equal(await p.page.locator('#demo-list > article').count(), 3);
  assert.equal(await p.text('#st-eth'), '61.0000'); assert.equal(await p.page.locator('#strip > a').count(), 4); assert.equal(await p.page.locator('#strip a[data-demo]').count(), 3);
  const box = await p.live();
  assert.match(box, /Lock output funded, seen in the mempool/); assert.match(box, /Trigger coin still unspent/); assert.match(box, /Trigger spend not sent yet/); assert.match(box, /Lock output spent not yet/);
  assert.equal(await p.page.locator('#demo-tripwire ol.steps > li.done').count(), 1);
  assert.equal(await p.page.locator('#demo-tripwire ol.steps > li.active').count(), 1);   // the funding step: seen in the mempool
  await shot(p.page, 'below'); clean(p); await p.ctx.close();
});
await check('one wei short is below; 75 ETH is reached; a finalized 75 ETH is final; past the line the way in becomes "See Starfish"', async () => {
  const a = await open({ eth: pool(75n * E18 - 1n) });
  assert.equal(await a.plain('#tk-state'), 'Below 75 ETH'); assert.equal(await a.text('#tk-eth'), '74.9999'); assert.equal(await a.text('#tk-togo'), '0.0001'); assert.equal(await a.text('#tk-pct'), '99.9%');
  assert.match(await a.text('#tk-cta'), /^Add ETH on Starfish/); clean(a); await a.ctx.close();
  const b = await open({ eth: pool(75n * E18, 74n * E18) });
  assert.equal(await b.plain('#tk-state'), '75 ETH reached, not final yet'); assert.equal(await b.text('#tk-pct'), '100.0%'); assert.match(await b.text('#tk-cta'), /^See Starfish/);
  assert.equal(await b.page.locator('#tk').getAttribute('data-state'), 'reached'); await shot(b.page, 'reached'); clean(b); await b.ctx.close();
  const c = await open({ eth: pool(75n * E18 + E18 / 3n, 75n * E18) });
  assert.equal(await c.plain('#tk-state'), 'Final: a proof can be made'); assert.match(await c.text('#tk-cta'), /^See Starfish/);
  assert.equal(await c.page.locator('#tk').getAttribute('data-state'), 'final'); await shot(c.page, 'final'); clean(c); await c.ctx.close();
});
await check('Ethereum unreadable from the start says so and keeps a layout; Refresh recovers; a later failure keeps the last figure', async () => {
  const p = await open({ ethDown: true });
  assert.equal(await p.plain('#tk-state'), 'Cannot read Ethereum right now'); assert.equal(await p.text('#tk-eth'), '–'); assert.match(await p.text('#tk-msg'), /could not be read just now/);
  await shot(p.page, 'eth-down');
  await p.page.evaluate(() => { window.__ethDown = false; });
  await p.page.click('#tk-refresh'); await p.page.waitForFunction(() => document.getElementById('tk').dataset.state === 'below');
  assert.equal(await p.text('#tk-eth'), '61.0000'); assert.equal(await p.text('#tk-msg'), '14.0000 ETH more would reach 75 ETH.');
  await p.page.evaluate(() => { window.__ethDown = true; });
  await p.page.click('#tk-refresh'); await p.page.waitForFunction(() => /last read failed/.test(document.getElementById('tk-msg').textContent));
  assert.match(await p.plain('#tk-state'), /Below 75 ETH · last read/); assert.equal(await p.text('#tk-eth'), '61.0000');
  assert.deepEqual(p.outside, []); await p.ctx.close();
});
await check('the tripwire card follows the chain: opened (one 64-byte signature), taken back through the refund leaf, and not found', async () => {
  const o = await open({ btc: swept(['aa'.repeat(64)]) });
  const box = await o.live();
  assert.match(box, /Lock output funded, confirmed in block 980,834/); assert.match(box, /Trigger spend confirmed in block 980,835; 2 confirmations are needed/); assert.match(box, /Lock output spent opened and swept in block 980,962/);
  assert.equal(await o.page.locator('#demo-tripwire ol.steps > li.done').count(), 4);   // the statement, the funding, the trigger and the sweep; the proof and the open are for the data file
  assert.ok(await o.page.locator(`#demo-tripwire a[href$="${SWEEP_TX}"]`).count() >= 1, 'the sweep is linked to the explorer');
  await shot(o.page, 'opened'); clean(o); await o.ctx.close();
  const r = await open({ btc: swept(['aa'.repeat(64), 'bb'.repeat(30), 'cc'.repeat(33)]) });
  assert.match(await r.live(), /taken back through the refund leaf in block 980,962/); assert.doesNotMatch(await r.text('#demo-tripwire .live-box'), /opened and swept/); await shot(r.page, 'refunded'); await r.ctx.close();
  const u = await open({ btc: {} });
  assert.match(await u.live(), /Trigger coin not found: check the data file/); await u.ctx.close();
});
await check('the Bitcoin route down: the card says it cannot read, and the steps stay as the data file has them', async () => {
  const p = await open({ btcDown: true });
  const box = await p.live();
  assert.match(box, /Lock output could not be read right now/); assert.match(box, /Trigger spend could not be read right now/);
  assert.equal(await p.page.locator('#demo-tripwire ol.steps > li.done').count(), 1); assert.equal(await p.page.locator('#demo-tripwire ol.steps > li.active').count(), 0);
  clean(p); await p.ctx.close();
});
await check('a tripwire whose ids are not set yet: every live row says so, every step is "not yet", and nothing breaks', async () => {
  const data = JSON.parse(JSON.stringify(DATA)); const t = data.demos.find((d) => d.id === 'tripwire');
  t.watch = { ...t.watch, fundingTxid: '', triggerTxid: '', coin: { txid: '', vout: 0 } };
  const p = await open({ data });
  const box = await p.live();
  assert.match(box, /Lock output not set yet/); assert.match(box, /Trigger coin not set yet/); assert.match(box, /Trigger spend not set yet/); assert.match(box, /Lock output spent after the lock is funded/);
  assert.equal(await p.page.locator('#demo-tripwire ol.steps > li.pending').count(), 5); await shot(p.page, 'unset'); clean(p); await p.ctx.close();
});
await check('the data file missing: the list says so, the step-through says so, the tracker still works', async () => {
  const p = await open({ data: 404 });
  assert.match(await p.text('#demo-list'), /could not be loaded just now/); assert.match(await p.text('#life'), /could not be loaded just now/); assert.equal(await p.text('#tk-eth'), '61.0000');
  assert.equal(await p.page.locator('#demo-list > article').count(), 0); await shot(p.page, 'no-data'); await p.ctx.close();
});
await check('the lab: the vending statement is read and its digest matches; a changed input does not match; a typed statement and a bad one; the step-through; tabs and commands', async () => {
  const p = await open({});
  const vending = EXAMPLES.find((e) => e.id === 'vending'), balance = EXAMPLES.find((e) => e.id === 'canary');
  await p.page.click('[data-ex="vending"]'); await p.page.waitForSelector('#dec-res .res.good');
  assert.match(await p.text('#dec-out .kind'), /^Vending gate: /); assert.match(await p.text('#dec-res'), /Matches: this is the statement that proof commits to/); assert.ok((await p.text('#dec-res')).includes(vending.input), 'the digest is shown in decimal');
  assert.equal(await p.page.locator('#dec-out li[data-k]').count() > 3, true);
  await p.page.fill('#dec-in', '1'); await p.page.waitForSelector('#dec-res .res.bad'); assert.match(await p.text('#dec-res'), /Does not match/);
  await p.page.fill('#dec-in', 'not a number'); await p.page.waitForSelector('#dec-res .err-t');
  await p.page.fill('#dec-s', balance.S); await p.page.waitForFunction(() => /^Balance gate/.test(document.querySelector('#dec-out .kind')?.textContent || ''));
  await p.page.fill('#dec-s', 'zz'); await p.page.waitForSelector('#dec-out .err-t');
  await p.page.click('#t-life'); assert.ok(await p.page.locator('#life').isVisible()); assert.equal(await p.page.locator('#tab-decode').isHidden(), true);
  assert.match(await p.text('#life .life-body h4'), /^1\. Statement/);
  await p.page.click('#life .life-ctl button:nth-child(3)'); assert.match(await p.text('#life .life-body h4'), /^2\. Lock/);
  await p.page.click('#life .life-ctl button:nth-child(2)'); await p.page.waitForFunction(() => /^3\./.test(document.querySelector('#life .life-body h4').textContent), null, { timeout: 8000 });
  await p.page.click('#life .life-ctl button:nth-child(2)'); assert.equal(await p.text('#life .life-ctl button:nth-child(2)'), 'Play');   // paused
  await p.page.click('#life .track li[data-i="5"] button'); assert.match(await p.text('#life .life-body h4'), /^6\. Sweep/); assert.equal(await p.text('#life .life-ctl button:nth-child(2)'), 'Replay');
  await p.page.click('#t-compare'); assert.ok(await p.page.locator('#tab-compare table').isVisible()); assert.ok(await p.page.locator('#tab-compare tbody tr').count() >= 5);
  await p.page.click('#t-verify'); assert.equal(await p.page.locator('#cmds > li').count(), 9);
  await shot(p.page, 'lab'); clean(p); await p.ctx.close();
});
await check('the sources link stays hidden until a URL is set, and no link goes to a private gist', async () => {
  const p = await open({});
  const shown = await p.page.evaluate(() => [...document.querySelectorAll('[data-sources],[data-sources-link]')].filter((e) => !e.hidden && e.offsetParent !== null).length);
  assert.equal(shown, 0);
  const hrefs = await p.page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.href));
  assert.deepEqual(hrefs.filter((h) => /gist\.github/.test(h)), []);
  assert.ok(hrefs.some((h) => h.startsWith('https://eprint.iacr.org/2026/2971')), 'the Praxis paper is credited and linked');
  await p.ctx.close();
});
await check('dark scheme and phone widths: no horizontal scroll with every part open, and the page still draws clean', async () => {
  for (const [width, scheme] of [[1100, 'dark'], [390, 'light'], [320, 'dark']]) {
    const p = await open({ btc: swept(['aa'.repeat(64)]), width, scheme });
    await p.live();
    await p.page.evaluate(() => document.querySelectorAll('main details').forEach((d) => { d.open = true; }));
    assert.ok(await noScroll(p.page), `${width}px ${scheme}: horizontal scroll on the page`);
    for (const t of ['decode', 'life', 'compare', 'verify']) { await p.page.click(`#t-${t}`); assert.ok(await noScroll(p.page), `${width}px ${scheme}: horizontal scroll in the ${t} tab`); }
    await shot(p.page, `${width}-${scheme}`); clean(p); await p.ctx.close();
  }
});

await browser.close(); server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
