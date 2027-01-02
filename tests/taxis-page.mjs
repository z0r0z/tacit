// The /taxis/ page (dapp/taxis/) in a real browser, under its content-security policy and with no network: the site's Ethereum route module is replaced by a stand-in that
// answers from fixtures, so the pool line can be seen in states the chain has not reached yet. Checks that the module graph loads clean (no console error, so the policy holds),
// that nothing is requested outside the page's own origin and that the page asks for no Bitcoin data of its own; lock 2 of txBTC replayed from its recorded mainnet data, with its
// coin claimed to the burner's own address and to another one; the demo rows (order, three nodes each, a link to the proof on
// every node that happened, the ledger behind "All steps"); the pool line (shown once Ethereum is read, the way in to Starfish, out of sight when Ethereum is down); a demo under way
// (the node that has not happened dimmed, linking nothing); the closed "tech and lab" part opening from its summary, from the page's hashes and from the compare link; the lab
// (decoder with the vending example, step-through, tabs, commands); the data file missing; and no horizontal scroll at phone widths.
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
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const REAL = JSON.parse(readFileSync(join(DAPP, 'taxis/demos.json'), 'utf8'));
// the 75 ETH lock as it would look while under way: the condition seen, the proof not made yet
const UNDER_WAY = (() => {
  const d = JSON.parse(JSON.stringify(REAL)), r = d.demos.find((x) => x.id === 'eth-75');
  r.status = 'running'; r.statusText = 'Running now'; r.headline = '';
  r.steps = r.steps.map((s, i) => (i <= 1 ? s : i === 2 ? { ...s, state: 'active' } : { ...s, state: 'pending' }));
  return d;
})();

const tx = (id) => `https://mempool.space/tx/${id}`, blk = (n) => `https://etherscan.io/block/${n}`;
// the proof behind each node of each finished demo, in the order of the nodes
const PROOF = {
  'eth-75': [[tx('4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682')], [blk(26671834)], [tx('e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513')]],
  vending: [[tx('915b3c597866513af42a954f9e91f8d2c939b5928c0e33a66d980521482c3664')], [tx('d421981ea953297c79c5fe11b4a960c492bea21e236567dadf21f1977abd6899')], [tx('97a8239f9f32a3faae970305ed8a793e814d14e16d3ea9829c5490bfc6a1d175')]],
  tripwire: [[tx('ec94eb663d7658deae341d67c03d2570a109a1d925f32fe6afb9ea6120ab97ef')], [tx('892cfaba1d5634c27e151218ded11389bee71dc3d532e733f0bdf09b83228da4')], [tx('90a3666cd5084c87d5bb7f023b2892cee02cc762d92909b633828e7a1ba7c6e7')]],
  // the node where each key is tried alone is read from our log: it has no transaction to link
  'claimant-bound': [[tx('6a540eca197dac790b8429453c209a54db8c20b5b4301d34ba447ba8819a913d')], [], [tx('e10f2b490d5adfad27b056af8aaf2a32e8f850306706f6602c50617180a9fc28')]],
};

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

// ---- the stand-in for /private-route.js (walletRpcFetch): it answers from window.__eth(method, params) and counts the calls
const STUB_ROUTE = `export const ROUTE = { api: { url: 'https://api.invalid' } };
export const esploraFetch = () => async (url) => {
  const a = window.__btc?.(new URL(url).pathname.replace('/chain/main', ''));
  if (!a) throw new TypeError('down');
  return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
};
export const walletRpcFetch = () => async (url, init) => {
  window.__ethCalls = (window.__ethCalls || 0) + 1;
  if (window.__ethDown) throw new TypeError('down');
  const one = (c) => ({ jsonrpc: '2.0', id: c.id, result: window.__eth(c.method, c.params) });
  const b = JSON.parse(init.body);
  return new Response(JSON.stringify(Array.isArray(b) ? b.map(one) : one(b)), { status: 200, headers: { 'content-type': 'application/json' } });
};`;
const E18 = 10n ** 18n;
const pool = (latest, finalized = latest) => ({ latest: String(latest), finalized: String(finalized) });

// a page with the stand-in in place. Every request outside the page's own origin is recorded (there should be none: the stand-in answers for the route module).
async function open({ eth = pool(76n * E18 + 243_800_000_000_000_000n), ethDown = false, scheme = 'light', width = 1100, data = null, hash = '', wait = '#demo-list > article', delay = 0, init = null, lock = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: scheme });
  const page = await ctx.newPage();
  const problems = [], outside = [], asked = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('request', (r) => { asked.push(r.url()); if (!r.url().startsWith(base) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await page.route(/\/private-route\.js/, (r) => r.fulfill({ contentType: 'text/javascript', body: STUB_ROUTE }));
  // `delay`: the data file arrives late, as it does on the live site, after the browser has followed a link in the address
  if (data || delay) await page.route('**/taxis/demos.json', async (r) => {
    if (delay) await new Promise((res) => setTimeout(res, delay));
    return data === 404 ? r.fulfill({ status: 404, body: 'no' }) : r.fulfill({ contentType: 'application/json', body: JSON.stringify(data || REAL) });
  });
  if (init) await page.addInitScript(init);
  await page.addInitScript(({ eth, ethDown }) => {
    const L = BigInt(eth.latest), F = BigInt(eth.finalized);
    window.__ethDown = ethDown;
    window.__eth = (m, p) => (m === 'eth_getBalance' ? '0x' + (p[1] === 'finalized' ? F : L).toString(16) : m === 'eth_getBlockByNumber' ? { number: '0x196e100', timestamp: '0x69458e5f' } : null);
  }, { eth, ethDown });
  if (lock) await page.addInitScript(replayLock, lock);
  await page.goto(`${base}/taxis/${hash}`);
  await page.waitForSelector(wait, { state: 'attached', timeout: 15000 });   // attached, not visible: the step-through sits inside the closed tech and lab part
  const text = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, ' ').trim();           // as shown (a chip is drawn in capitals by the stylesheet)
  const plain = async (sel) => ((await page.locator(sel).first().textContent()) || '').replace(/\s+/g, ' ').trim();   // as written in the page
  return { page, ctx, problems, outside, asked, text, plain };
}
// a txBTC lock's recorded answers; with `paidTo`, its coin claimed to another address than it was
const LOCK2 = JSON.parse(readFileSync(new URL('./fixtures/taxis-lock2-mainnet.json', import.meta.url), 'utf8'));
function replayLock({ rec, paidTo }) {
  const claim = 'c1'.repeat(32), low = (a) => a.toLowerCase();
  window.__eth = (m, p) => (m === 'eth_getLogs'
    ? rec.logs.filter((l) => p[0].address.map(low).includes(low(l.address)) && BigInt(l.blockNumber) >= BigInt(p[0].fromBlock) && BigInt(l.blockNumber) <= BigInt(p[0].toBlock))
    : rec.calls.find((c) => c.method === m && JSON.stringify(c.params) === JSON.stringify(m === 'eth_call' ? [p[0]] : p))?.result ?? null);
  window.__btc = (path) => (!paidTo || path.endsWith('/status') ? rec.calls.find((c) => c.btc === path)?.result : path.includes('/outspend/') ? { spent: true, txid: claim, status: { confirmed: true, block_height: 982700 } }
    : path === `/tx/${claim}` ? { vout: [{ scriptpubkey_address: paidTo, value: 99624 }, { value: 0 }] } : null);
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `taxis-${name}.png`), fullPage: true }); };
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const clean = (p) => {
  assert.deepEqual(p.problems, [], 'console errors');
  assert.deepEqual(p.outside, [], 'requests outside the page');
  assert.deepEqual(p.asked.filter((u) => /esplora|mempool\.space\/api|blockstream/.test(u)), [], 'the page asks for no Bitcoin data of its own');
};
const heroAt = (page, sel) => page.locator(sel).evaluateAll((l) => l.map((x) => { const r = x.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; }));
const inARow = (pts) => pts.every((q, i) => i === 0 || (Math.abs(q.y - pts[0].y) <= 3 && q.x > pts[i - 1].x));
const inAColumn = (pts) => pts.every((q, i) => i === 0 || (Math.abs(q.x - pts[0].x) <= 3 && q.y > pts[i - 1].y));

await check('the page as it stands: the title, a short top with three nodes, four demos in order with three nodes each and the first run as a line in the first; loads clean and asks for nothing outside the page', async () => {
  const p = await open({});
  assert.equal(await p.page.title(), 'tacit taxis');
  assert.equal(await p.text('.hero h1'), 'Bitcoin that opens on a proof.');
  assert.equal(await p.page.locator('.hero .nodes > li').count(), 3);
  assert.deepEqual((await p.page.locator('.hero .nodes use').evaluateAll((u) => u.map((x) => x.getAttribute('href')))), ['#tk-eth', '#tk-btc', '#i-proof', '#tk-btc', '#i-unlock']);
  assert.equal(inARow(await heroAt(p.page, '.hero .nodes > li')), true, 'the three steps of the top sit in a row on a wide screen');
  assert.deepEqual(await p.page.locator('#demo-list > article').evaluateAll((a) => a.map((x) => [x.id, x.dataset.status])), [['demo-eth-75', 'done'], ['demo-vending', 'done'], ['demo-tripwire', 'done'], ['demo-claimant-bound', 'done']]);
  assert.deepEqual(await p.page.locator('#demo-list > article h3').allInnerTexts(), ['The 75 ETH lock', 'Vending lock', 'Tripwire lock', 'Claimant-bound output']);
  assert.deepEqual(await p.page.locator('#demo-list > article .route').evaluateAll((r) => r.map((x) => x.textContent.replace(/\s+/g, ' ').trim())), ['Ethereum to Bitcoin', 'Bitcoin to Bitcoin', 'Bitcoin to Bitcoin', 'Bitcoin']);
  assert.deepEqual(await p.page.locator('#demo-list > article .route').evaluateAll((r) => r.map((x) => [...x.querySelectorAll('use')].map((u) => u.getAttribute('href')))), [['#tk-eth', '#tk-btc'], ['#tk-btc'], ['#tk-btc'], ['#tk-btc']]);
  assert.equal(await p.text('#build h2'), 'Build with Taxis');
  assert.equal(await p.page.locator('#build ol.four > li').count(), 4);
  assert.equal(inARow(await heroAt(p.page, '#build ol.four > li')), true, 'the four steps of the build section sit in a row on a wide screen');
  assert.deepEqual(await p.page.locator('#build ul.gates').first().locator('li .gn').allInnerTexts(), ['Balance', 'Payment', 'Spent coin']);
  assert.equal(await p.page.locator('#build ul.gates li:visible').count(), 6, 'three gates on mainnet and three next');
  assert.equal(await p.page.locator('#build [data-sources]:visible').count(), 4, 'the gates row and the lock tool row show, each with its link');
  assert.deepEqual(await p.page.locator('#build [data-sources-link]').evaluateAll((as) => as.map((a) => a.getAttribute('href'))), ['https://gist.github.com/z0r0z/4d9c615db3ae77c13b03dfc939e6df76', 'https://gist.github.com/z0r0z/4d9c615db3ae77c13b03dfc939e6df76#file-8-lock-tool-md']);
  assert.equal(await p.page.locator('#demos .lead a[data-sources-link]:visible').count(), 1, 'the demos intro shows the one link to everything');
  assert.equal(await p.page.locator('#demos .lead a[data-sources-link]').getAttribute('href'), 'https://gist.github.com/z0r0z/4d9c615db3ae77c13b03dfc939e6df76', 'it opens the gist itself');
  assert.equal(await p.page.locator('#build pre.gate-code').isVisible(), true);
  for (const href of ['#demo-eth-75', '#demo-eth-canary', '#demo-vending', '#demo-tripwire', '#demo-claimant-bound']) assert.equal(await p.page.locator(`#demo-list ${href}`).count(), 1, `${href} is on the page for the build section to point at`);
  for (const id of Object.keys(PROOF)) {
    assert.equal(await p.page.locator(`#demo-${id} .rail > li`).count(), 3, `${id}: three nodes`);
    assert.equal(inARow(await heroAt(p.page, `#demo-${id} .rail > li`)), true, `${id}: the nodes sit in a row on a wide screen`);
    assert.equal(await p.page.locator(`#demo-${id} .plain`).count(), 1, `${id}: one plain sentence`);
  }
  assert.match(await p.text('#demo-eth-75 p.first'), /^First run\. On a fresh Ethereum address that held 0 ETH/);
  assert.deepEqual(await p.page.locator('#demo-eth-75 p.first a').evaluateAll((as) => as.map((a) => a.href)), [tx('b1e7e497a20180d269fe8312b7c4a399aa6212415d0cdd2e2f41a5f0b50af44f'), blk(26664910), tx('b23b3f6ce0b87d5ab373c2ec05a320c75f9cd748cc72393b17126ac6b13a4cea')], 'the first run links its three proofs');
  await shot(p.page, 'top'); clean(p); await p.ctx.close();
});

await check('every node that happened links its proof: the Bitcoin transaction or the Ethereum block, on the explorers, opening in a new tab', async () => {
  const p = await open({});
  for (const [id, want] of Object.entries(PROOF)) {
    const got = await p.page.locator(`#demo-${id} .rail > li`).evaluateAll((lis) => lis.map((li) => [...li.querySelectorAll('.pf a')].map((a) => a.href)));
    assert.deepEqual(got, want, id);
  }
  const bad = await p.page.locator('#demo-list a[href^="http"]').evaluateAll((as) => as.filter((a) => a.target !== '_blank' || !/noopener/.test(a.rel)).map((a) => a.href));
  assert.deepEqual(bad, [], 'every outside link opens in a new tab without the opener');
  assert.deepEqual(await p.page.locator('#demo-list .rail .lbl').allInnerTexts(), ['Locked', 'Pool reached 75 ETH', 'Unlocked', 'Locked', 'Payment made', 'Unlocked', 'Locked', 'Coin spent', 'Unlocked', 'Locked', 'One key alone', 'Both keys']);
  assert.deepEqual(await p.page.locator('#demo-list .rail .fig').allInnerTexts(), ['7,000 sats', '76.24 ETH', '6,850 sats', '1,000 sats', '600 sats', '850 sats', '1,000 sats', '738 sats', '850 sats', '1,000 sats', 'refused', '700 sats']);
  clean(p); await p.ctx.close();
});

await check('the 75 ETH row says where the pool stands now, with the way in to Starfish; no other row has a pool line', async () => {
  const p = await open({ eth: pool(76n * E18 + 243_800_000_000_000_000n) });
  await p.page.waitForSelector('#demo-eth-75 .pool:not([hidden])');
  assert.equal(await p.text('#demo-eth-75 .pool'), 'Starfish pool now 76.2438 ETH See Starfish \u2192');
  assert.equal(await p.page.locator('#demo-eth-75 .pool a').getAttribute('href'), '/starfish/');
  assert.equal(await p.page.locator('#demo-list .pool').count(), 1);
  await shot(p.page, 'pool'); clean(p); await p.ctx.close();
});
await check('Ethereum unreadable: the pool line stays out of sight, the rows are whole, and nothing breaks', async () => {
  const p = await open({ ethDown: true });
  await p.page.waitForFunction(() => (window.__ethCalls || 0) >= 1); await p.page.waitForTimeout(400);
  assert.equal(await p.page.locator('#demo-eth-75 .pool').isHidden(), true);
  assert.equal(await p.page.locator('#demo-list > article').count(), 4);
  assert.equal(await p.page.locator('#demo-list .rail > li').count(), 12);
  clean(p); await p.ctx.close();
});

await check('"All steps" holds the ledger, the headline and the facts of the 75 ETH lock, and links the chain for each step', async () => {
  const p = await open({}), card = '#demo-eth-75';
  assert.equal(await p.page.locator(`${card} details`).evaluate((d) => d.open), false, 'closed until asked for');
  assert.equal(await p.page.locator(`${card} ol.steps`).isVisible(), false);
  await p.page.click(`${card} details > summary`);
  assert.equal(await p.page.locator(`${card} ol.steps`).isVisible(), true);
  assert.equal(await p.page.locator(`${card} ol.steps > li.done`).count(), 6);
  for (const href of [tx('4ccff1752f3689260ff479dc5dc0b31dfd8cd2952892a3b746f615dfdd329682'), tx('e20db2a3e5c119a6a4bc6b12ad8be7017eb9bde36fbecc64e5be99ccee55b513'), 'https://mempool.space/block/980811', 'https://mempool.space/block/980938', blk(26671834)]) assert.ok(await p.page.locator(`${card} ol.steps a[href="${href}"]`).count() >= 1, href);
  assert.equal(await p.text(`${card} .headline`), 'Balance read at Ethereum block 26,671,834; coins spent in Bitcoin block 980,938.');
  assert.match(await p.text(`${card} dl.facts`), /76\.24385364 ETH at Ethereum block 26,671,834/);
  await shot(p.page, 'steps'); clean(p); await p.ctx.close();
});

await check('a demo under way: the node that has not happened is dimmed and links nothing, and the chip says it is running', async () => {
  const p = await open({ data: UNDER_WAY }), lis = '#demo-eth-75 .rail > li';
  assert.deepEqual(await p.page.locator(lis).evaluateAll((l) => l.map((x) => x.className)), ['', 'active', 'pending']);
  assert.equal(await p.page.locator(`${lis}.pending .pf a`).count(), 0);
  assert.ok(Number(await p.page.locator(`${lis}.pending`).evaluate((e) => getComputedStyle(e).opacity)) < 1, 'the node that has not happened is dimmed');
  assert.equal(await p.plain(`${lis}.pending .lbl .sr`), 'Not yet:');
  assert.equal(await p.plain('#demo-eth-75 .chip'), 'Running now \u00b7 20 Dec'); assert.equal(await p.page.locator('#demo-eth-75 .chip.live').count(), 1);
  assert.equal(await p.page.locator('#demo-eth-75').getAttribute('data-status'), 'running');
  await shot(p.page, 'under-way'); clean(p); await p.ctx.close();
});

await check('"The tech and the lab" is closed until asked for: its summary, the page hashes and the compare link open it', async () => {
  const p = await open({});
  assert.equal(await p.page.locator('#deep').evaluate((d) => d.open), false);
  assert.equal(await p.page.locator('#lab').isVisible(), false); assert.equal(await p.page.locator('#tech').isVisible(), false);
  await p.page.click('#deep > summary');
  assert.equal(await p.page.locator('#lab').isVisible(), true); assert.equal(await p.page.locator('#tech').isVisible(), true);
  await shot(p.page, 'deep'); clean(p); await p.ctx.close();
  for (const tab of ['decode', 'life', 'compare', 'verify']) {
    const q = await open({ hash: `#${tab}` });
    assert.equal(await q.page.locator('#deep').evaluate((d) => d.open), true, `#${tab} opens it`);
    assert.equal(await q.page.locator(`#t-${tab}`).getAttribute('aria-selected'), 'true', `#${tab} picks its tab`);
    assert.equal(await q.page.locator(`#tab-${tab}`).isVisible(), true, `#${tab} shows its tab`);
    clean(q); await q.ctx.close();
  }
  const r = await open({});
  await r.page.click('#demos .more a[data-tab-link="compare"]');
  assert.equal(await r.page.locator('#deep').evaluate((d) => d.open), true, 'the compare link opens it');
  assert.equal(await r.page.locator('#t-compare').getAttribute('aria-selected'), 'true'); assert.equal(await r.page.locator('#tab-compare table').isVisible(), true);
  clean(r); await r.ctx.close();
});

await check('a link to a part of the page lands on it, though the demo list is drawn from data after the page has loaded and moves what is below it', async () => {
  const lands = { '#demos': '#demos', '#build': '#build', '#demo-eth-75': '#demo-eth-75', '#demo-vending': '#demo-vending', '#demo-tripwire': '#demo-tripwire', '#verify': '#lab', '#compare': '#lab' };
  for (const [hash, sel] of Object.entries(lands)) {
    const p = await open({ hash, delay: 700 });
    await p.page.waitForTimeout(900);   // the list is in, and the page has had time to land
    const top = await p.page.locator(sel).evaluate((e) => Math.round(e.getBoundingClientRect().top));
    assert.ok(top >= -2 && top <= 160, `${hash}: its top is ${top}px from the top of the window`);
    clean(p); await p.ctx.close();
  }
  // a row behind "All steps": the fold opens and the row is whole, in the window
  for (const [hash, card] of [['#demo-eth-75-verify', 'eth-75'], ['#demo-eth-75-open-the-lock', 'eth-75'], ['#demo-vending-verify', 'vending'], ['#demo-tripwire-open-the-lock', 'tripwire']]) {
    const p = await open({ hash, delay: 700 }); await p.page.waitForTimeout(900);
    assert.equal(await p.page.locator(`#demo-${card} details`).evaluate((d) => d.open), true, `${hash} opens "All steps"`);
    const r = await p.page.locator(hash).evaluate((e) => { const b = e.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight }; });
    assert.ok(r.top >= 0 && r.bottom <= r.vh, `${hash} is in the window: ${JSON.stringify(r)}`);
    clean(p); await p.ctx.close();
  }
  const v = await open({ hash: '#verify', delay: 700 }); await v.page.waitForTimeout(900);
  assert.equal(await v.page.locator('#tab-verify').isVisible(), true); assert.equal(await v.page.locator('#t-verify').getAttribute('aria-selected'), 'true');
  clean(v); await v.ctx.close();
});

await check('the tabs put their name in the address; a reader who has already scrolled is not pulled back when the list comes in', async () => {
  const p = await open({});
  await p.page.click('#deep > summary'); await p.page.click('#t-life');
  assert.equal(await p.page.evaluate(() => location.hash), '#life'); await p.page.click('#t-verify'); assert.equal(await p.page.evaluate(() => location.hash), '#verify');
  clean(p); await p.ctx.close();
  const spy = () => { window.__scrolls = []; const o = Element.prototype.scrollIntoView; Element.prototype.scrollIntoView = function (...a) { window.__scrolls.push(this.id); return o.apply(this, a); }; };
  const q = await open({ hash: '#build', delay: 1500, wait: '#build', init: spy });
  assert.deepEqual(await q.page.evaluate(() => window.__scrolls), ['build'], 'it followed the link at the start');
  await q.page.mouse.move(200, 300); await q.page.mouse.wheel(0, 200);
  await q.page.waitForSelector('#demo-list > article', { state: 'attached', timeout: 15000 }); await q.page.waitForTimeout(400);
  assert.deepEqual(await q.page.evaluate(() => window.__scrolls), ['build'], 'and did not do it again once the reader had moved');
  clean(q); await q.ctx.close();
  const r = await open({ hash: '#build', delay: 700, init: spy }); await r.page.waitForTimeout(900);
  assert.deepEqual(await r.page.evaluate(() => window.__scrolls), ['build', 'build'], 'a reader who has not moved lands on it again when the list is in');
  clean(r); await r.ctx.close();
});

await check('the data file missing: the list says so, the step-through says so, the top and the tech are still there', async () => {
  const p = await open({ data: 404, wait: '#life .mute' });
  assert.match(await p.plain('#demo-list'), /could not be loaded just now/); assert.match(await p.plain('#life'), /could not be loaded just now/);
  assert.equal(await p.page.locator('#demo-list > article').count(), 0);
  assert.equal(await p.page.locator('.hero .nodes > li').count(), 3);
  await shot(p.page, 'no-data'); await p.ctx.close();
});

await check('the lab: the vending statement is read and its digest matches; a changed input does not match; a typed statement and a bad one; the step-through; tabs and commands', async () => {
  const p = await open({});
  await p.page.click('#deep > summary');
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
  await p.page.click('#t-verify'); assert.equal(await p.page.locator('#cmds > li').count(), 12);
  await shot(p.page, 'lab'); clean(p); await p.ctx.close();
});

await check('the credits name the paper; the gist links show, open the public gist only and name its pages by anchor; nothing else goes to a gist', async () => {
  const p = await open({});
  const GIST = 'https://gist.github.com/z0r0z/4d9c615db3ae77c13b03dfc939e6df76';
  const shown = await p.page.evaluate(() => [...document.querySelectorAll('[data-sources-link]')].filter((e) => e.offsetParent !== null || e.closest('details') ).length);
  assert.ok(shown >= 6, `gist links on the page: ${shown}`);
  const hrefs = await p.page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.href));
  const gists = hrefs.filter((h) => /gist\.github/.test(h));
  assert.ok(gists.length >= 6); assert.ok(gists.every((h) => h === GIST || h.startsWith(`${GIST}#file-`)), 'every gist link is the public gist or one of its pages');
  assert.ok(hrefs.some((h) => h.startsWith('https://eprint.iacr.org/2026/2971')), 'the Praxis paper is credited and linked');
  assert.match(await p.plain('.credits'), /David Tse, Nikhil Vanjani and Psi Vesely/);
  await p.ctx.close();
});

await check('the build section: a gate links its demo card, the ceremony link opens the tech and scrolls to the Ceremony card, the decode link opens its lab tab', async () => {
  const p = await open({});
  await p.page.click('#build a[href="#demo-vending"]');
  assert.equal(await p.page.evaluate(() => location.hash), '#demo-vending');
  await p.page.waitForFunction(() => { const r = document.getElementById('demo-vending').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }, null, { timeout: 8000 });   // the page scrolls smoothly: it takes a moment to arrive
  assert.equal(await p.page.locator('#deep').evaluate((d) => d.open), false);
  await p.page.click('#build a[href="#demo-eth-canary"]');
  await p.page.waitForFunction(() => { const r = document.getElementById('demo-eth-canary').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }, null, { timeout: 8000 });
  await p.page.click('#build a[href="#ceremony"]');
  assert.equal(await p.page.locator('#deep').evaluate((d) => d.open), true, 'the tech opened');
  await p.page.waitForFunction(() => { const r = document.getElementById('ceremony').getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }, null, { timeout: 8000 });
  await p.page.click('#build a[data-tab-link="decode"]');
  assert.equal(await p.page.locator('#t-decode').getAttribute('aria-selected'), 'true');
  assert.equal(await p.page.locator('#tab-decode').isVisible(), true);
  await shot(p.page, 'build'); clean(p); await p.ctx.close();
});

await check('the claimant-bound card: its "All steps" hold four steps with the two transactions, each linked to its tacitscan page; its "Build it" row opens the quick start path, and the path links back to the card', async () => {
  const p = await open({}), card = '#demo-claimant-bound';
  await p.page.click(`${card} details > summary`);
  assert.equal(await p.page.locator(`${card} ol.steps > li.done`).count(), 4);
  assert.deepEqual(await p.page.locator(`${card} ol.steps a`).evaluateAll((as) => as.map((a) => a.href).filter((h) => h.startsWith('https://tacitscan.io/'))), ['https://tacitscan.io/tx/6a540eca197dac790b8429453c209a54db8c20b5b4301d34ba447ba8819a913d', 'https://tacitscan.io/tx/e10f2b490d5adfad27b056af8aaf2a32e8f850306706f6602c50617180a9fc28'], 'each of the two transactions links to its tacitscan page');
  assert.equal(await p.text(`${card} .headline`), 'Funded in Bitcoin block 981,052; spent in block 981,053.');
  assert.equal(await p.page.locator(`${card} .rail > li.pending`).count(), 0);
  const back = p.page.locator(`${card} dl.facts a[href="#qs-bound"]`);
  assert.equal(await back.count(), 1); assert.equal(await back.getAttribute('target'), null, 'it opens in the page');
  assert.equal(await p.page.locator('#quickstart').evaluate((d) => d.open), false);
  await back.click();
  assert.equal(await p.page.evaluate(() => location.hash), '#qs-bound');
  await p.page.waitForFunction(() => { const r = document.querySelector('#qs-bound').getBoundingClientRect(); return document.querySelector('#qs-bound').open && r.top > -4 && r.top < innerHeight * 0.6; }, null, { timeout: 8000 });
  assert.equal(await p.page.locator('#quickstart').evaluate((d) => d.open), true, 'the quick start opened around it');
  await p.page.click('#qs-bound .qs-intro a[href="#demo-claimant-bound"]');
  assert.equal(await p.page.evaluate(() => location.hash), '#demo-claimant-bound');
  await p.page.waitForFunction(() => { const r = document.getElementById('demo-claimant-bound').getBoundingClientRect(); return r.top > -4 && r.top < innerHeight * 0.6; }, null, { timeout: 8000 });
  await shot(p.page, 'bound'); clean(p); await p.ctx.close();
});

await check('the quick start: closed at first; opens from its summary and from the page\u2019s hashes; Copy puts the command on the clipboard; the agent prompt names llms.txt; llms.txt is served', async () => {
  const p = await open({});
  await p.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  assert.equal(await p.page.locator('#quickstart').evaluate((d) => d.open), false);
  await p.page.click('#quickstart > summary');
  assert.equal(await p.page.locator('#qs-lock').evaluate((d) => d.open), true, 'the first path is open');
  assert.match(await p.plain('#qs-files code[data-clone]'), /^git clone https:\/\/gist\.github\.com\/z0r0z\/4d9c615db3ae77c13b03dfc939e6df76\.git taxis && cd taxis$/);
  const want = await p.page.locator('#qs-terms code').first().evaluate((c) => c.textContent);
  await p.page.click('#qs-terms .cmd .copy');
  assert.equal(await p.page.evaluate(() => navigator.clipboard.readText()), want, 'what is copied is what is shown');
  assert.equal(await p.text('#qs-terms .cmd .copy'), 'Copied');
  await p.page.click('#qs-agents > summary'); await p.page.click('[data-agent-prompt]');
  const prompt = await p.page.evaluate(() => navigator.clipboard.readText());
  assert.ok(prompt.startsWith(`Read ${base}/taxis/llms.txt and follow it to help me lock sats`), prompt);
  const r = await p.page.request.get(`${base}/taxis/llms.txt`);
  assert.equal(r.status(), 200); assert.match(r.headers()['content-type'], /^text\/plain/); assert.match(await r.text(), /^# Taxis\n/);
  await shot(p.page, 'quickstart'); clean(p); await p.ctx.close();
  for (const [hash, opened] of [['#quickstart', ['quickstart']], ['#qs-open-run', ['quickstart', 'qs-open']], ['#qs-gate-build', ['quickstart', 'qs-gate']], ['#qs-agents', ['quickstart', 'qs-agents']], ['#qs-spend', ['quickstart', 'qs-lock']], ['#qs-bound-check', ['quickstart', 'qs-bound']]]) {
    const q = await open({ hash });
    await q.page.waitForFunction((h) => { const r = document.querySelector(h).getBoundingClientRect(); return r.top > -4 && r.top < innerHeight * 0.6; }, hash, { timeout: 8000 });
    for (const id of opened) assert.equal(await q.page.locator(`#${id}`).evaluate((d) => d.open), true, `${hash} opens #${id}`);
    clean(q); await q.ctx.close();
  }
});

await check('dark scheme and phone widths: the nodes stack on a phone, no horizontal scroll with every part open, and the page still draws clean', async () => {
  for (const [width, scheme] of [[1100, 'dark'], [390, 'light'], [320, 'dark']]) {
    const p = await open({ width, scheme });
    const heroPts = await heroAt(p.page, '.hero .nodes > li'), railPts = await heroAt(p.page, '#demo-eth-75 .rail > li'), buildPts = await heroAt(p.page, '#build ol.four > li');
    if (width >= 1000) { assert.equal(inARow(heroPts), true, `${width}px: the top in a row`); assert.equal(inARow(railPts), true, `${width}px: the rail in a row`); assert.equal(inARow(buildPts), true, `${width}px: the build steps in a row`); }
    else { assert.equal(inAColumn(heroPts), true, `${width}px: the top stacked`); assert.equal(inAColumn(railPts), true, `${width}px: the rail stacked`); assert.equal(inAColumn(buildPts), true, `${width}px: the build steps stacked`); }
    assert.equal(await p.page.locator('#build').evaluate((e) => [...e.querySelectorAll('li, dd, pre')].every((x) => x.scrollWidth <= x.clientWidth + 1 || getComputedStyle(x).overflowX === 'auto')), true, `${width}px: nothing in the build section spills out of its box`);
    assert.ok(await noScroll(p.page), `${width}px ${scheme}: horizontal scroll on the page`);
    await p.page.evaluate(() => document.querySelectorAll('main details').forEach((d) => { d.open = true; }));
    assert.ok(await noScroll(p.page), `${width}px ${scheme}: horizontal scroll with every part open`);
    for (const t of ['decode', 'life', 'compare', 'verify']) { await p.page.click(`#t-${t}`); assert.ok(await noScroll(p.page), `${width}px ${scheme}: horizontal scroll in the ${t} tab`); }
    await shot(p.page, `${width}-${scheme}`); clean(p); await p.ctx.close();
  }
});

await check('a redeemed txBTC lock, from its recorded mainnet data: the card says it was issued to one wallet and redeemed by another only when the sats are at the burner\u2019s own address, and the curve library comes from the site only then', async () => {
  const data = { ...REAL, txbtc: [LOCK2.cfg] }, own = 'bc1qnfzktavt635q6ggy4aackxa2rtke0mnvxukuzf', other = 'bc1phrkwvwvz78t8ggr77uxlvkarl34dep70gggrmtqpfevdj9594kls6efkq8';
  for (const [paidTo, width, scheme] of [[own, 1100, 'light'], [own, 390, 'dark'], [other, 1100, 'light']]) {
    const p = await open({ data, width, scheme, lock: { rec: LOCK2, paidTo: paidTo === own ? null : paidTo }, wait: '#txbtc-1 [data-step="claimed"][data-state="done"]', hash: '#txbtc' });
    assert.deepEqual(await p.page.locator('#txbtc-1 .steps > li').evaluateAll((l) => l.map((x) => x.dataset.step)), ['paid', 'minted', 'moved', 'burned', 'claimed']);
    assert.equal(await p.page.locator('#txbtc-1 .sum').count(), paidTo === own ? 1 : 0);
    if (paidTo === own) assert.match(await p.plain('#txbtc-1 .sum'), /^Minted to one wallet, redeemed by another\./);
    assert.equal(await p.page.locator(`#txbtc-1 [data-step="claimed"] a[href="https://mempool.space/address/${paidTo}"]`).count(), 1);
    assert.equal(p.asked.filter((u) => /\/vendor\/tacit-deps\.min\.js(\?cb=[0-9a-f]{8})?$/.test(u)).length, 1, 'loaded once, to check the claim');
    assert.ok(await noScroll(p.page), `${width}px: horizontal scroll`);
    await shot(p.page, `txbtc-${paidTo === own ? 'own' : 'other'}-${width}`); clean(p); await p.ctx.close();
  }
  const q = await open({}); assert.equal(q.asked.filter((u) => u.includes('tacit-deps')).length, 0, 'no redeemed lock, no library'); await q.ctx.close();
});

await browser.close(); server.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
