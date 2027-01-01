#!/usr/bin/env node
// The swap card, pressed in a browser, against an anvil fork of Ethereum mainnet. The page is the card's test harness (tests/swap-harness/);
// every node the card asks is the fork, everything else off this machine is refused (so no solver is asked: the routes are the onchain ones),
// and the wallet is a fresh account the fork signs for. Needs foundry's `anvil` and a mainnet RPC that serves state. Nothing leaves the fork.
// One section gives the card an aggregator of its own (0x's address, answered here), which names more than its route pays, and then cannot fill at all: ONLY=next runs that alone. ONLY=late runs the
// node that is a block behind after an approval, and the token that refuses the account; ONLY=dip the last one.
//
//   node tests/swap-card-fork.browser.mjs          # FORK_RPC=<url>  PORT=8617  SHOTS=<dir>  PLAYWRIGHT=<path to playwright-core>
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { keccak_256 } from '@noble/hashes/sha3';
import { SNWAP_EXECUTORS } from '../dapp/zrouter-guard.js';
import { ZQUOTER } from '../dapp/swap/route.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..', 'dapp'), SH = join(HERE, 'swap-harness');
const PORT = Number(process.env.PORT || 8617), NODE = `http://127.0.0.1:${PORT}`, SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const DAI = '0x6b175474e89094c44da98b954eedeac495271d0f', USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', ZROUTER = '0x000000000000fb114709235f1ccbffb925f600e4';

const anvil = spawn('anvil', ['--fork-url', process.env.FORK_RPC || 'https://ethereum-rpc.publicnode.com', '--port', String(PORT), '--silent'], { stdio: 'ignore' });
const rpc = async (method, params = []) => {
  const j = await (await fetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
};
for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch (e) { if (i > 400) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 300)); } }

const FORK_AT = await rpc('eth_blockNumber');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const HARNESS = { '/swap/': join(SH, 'index.html'), '/swap/app.js': join(SH, 'app.js') };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let p = HARNESS[u.pathname] || normalize(join(ROOT, decodeURIComponent(u.pathname)));
  if (!HARNESS[u.pathname] && !p.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  if (existsSync(p) && statSync(p).isDirectory()) p = join(p, 'index.html');
  if (!existsSync(p)) p = join(ROOT, 'index.html');
  res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(p));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const ONLY = process.env.ONLY || '';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok -', m); } else { fail++; console.log('FAIL -', m); } };
const lower = (x) => String(x || '').toLowerCase(), word = (h) => h.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const balanceOf = async (t, a) => BigInt(await rpc('eth_call', [{ to: t, data: '0x70a08231' + word(a) }, 'latest']));
const allowance = async (t, a, s) => BigInt(await rpc('eth_call', [{ to: t, data: '0xdd62ed3e' + word(a) + word(s) }, 'latest']));

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
let refused = '', nodeDown = false, zeroX = null;   // `zeroX`: { price, firm }, what the stand-in aggregator answers; null, it is refused like the rest
const behind = { left: 0, said: [] };   // `left`: how many runs of a swap, once its token has been approved, are answered by a node that is still at the block before
async function account() {
  const me = '0x' + randomBytes(20).toString('hex'), sent = [], signed = [];
  await rpc('anvil_setBalance', [me, '0x' + (50n * 10n ** 18n).toString(16)]);
  await rpc('anvil_impersonateAccount', [me]);
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1100 } });
  await ctx.route('**/*', async (r) => {
    const q = r.request(), u = new URL(q.url());
    if (u.origin === base) return r.continue();
    const body = q.method() === 'POST' ? q.postData() || '' : '';
    if (/"jsonrpc"/.test(body)) {
      if (nodeDown) return r.fulfill({ status: 429, contentType: 'text/plain', body: 'slow down' });
      // zQuoter reads far more slots than a fork can fetch one at a time in the card's 20 s, and every other call waits behind it:
      // a public node that runs it natively answers it, at the block the fork stands on (its latest, once it has let that one go). Everything else, and every execution, is the fork.
      const req = [JSON.parse(body)].flat();
      if (req.length === 1 && req[0].method === 'eth_call' && (BigInt(req[0].params[0].gas || 0) >= 5n * 10n ** 7n || lower(req[0].params[0].to) === lower(ZQUOTER))) {
        for (const at of [FORK_AT, 'latest']) for (const url of [process.env.SCAN_RPC || 'https://rpc.mevblocker.io', 'https://ethereum-rpc.publicnode.com']) {
          try {
            const x = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...req[0], params: [req[0].params[0], at] }), signal: AbortSignal.timeout(9000) })).text();
            if (!/"error"/.test(x) || /"code":3\b|execution reverted/i.test(x)) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: x });
          } catch { }
        }
        return r.fulfill({ status: 502, body: 'no scan node answered' });
      }
      const run = req.length === 1 && req[0].method === 'eth_call' ? req[0].params[0] : null;
      if (behind.left > 0 && run && lower(run.to) === ZROUTER && lower(run.from) === me && sent.some((t) => t.data.startsWith('0x095ea7b3'))) {
        behind.left--;
        const at = '0x' + (BigInt(await rpc('eth_blockNumber')) - 1n).toString(16);
        const x = await (await fetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...req[0], params: [run, at] }) })).text();
        behind.said.push(x);
        return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: x });
      }
      const t0 = Date.now();
      const a = await fetch(NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: await a.text().then((x) => { if (req[0]?.params?.[0]?.to?.toLowerCase() === ZROUTER && /"error"/.test(x)) refused = `${x.slice(0, 300)} for ${JSON.stringify(req[0].params).slice(0, 900)}`; if (process.env.DEBUG) { const j = JSON.parse(body), y = JSON.parse(x); console.log('rpc', Date.now() - t0, [j].flat().map((c) => c.method + ' ' + (c.params?.[0]?.to || '') + ' ' + String(c.params?.[0]?.data || '').slice(0, 10)).join(','), [y].flat().find((c) => c.error)?.error?.message?.slice(0, 90) || ''); } return x; }) });
    }
    if (zeroX && u.hostname === 'api.zfi.wei.is' && u.pathname.startsWith('/0x/')) return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(/\/price$/.test(u.pathname) ? { buyAmount: String(zeroX.price) } : zeroX.firm || {}) });
    return r.abort();
  });
  await ctx.exposeFunction('__wallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [me];
    if (method === 'eth_chainId') return '0x1';
    if (/^wallet_/.test(method)) return null;
    if (/sign/i.test(method)) { signed.push(method); throw new Error('this wallet does not support typed signatures'); }
    if (method === 'eth_sendTransaction') { sent.push(params[0]); return rpc(method, [{ ...params[0], gas: '0x2dc6c0' }]); }
    return rpc(method, params);
  });
  // these are the public swaps: the card's saved choice, as a press on its own switch leaves it
  await ctx.addInitScript(() => localStorage.setItem('tacit-swap-hop', 'public'));
  await ctx.addInitScript(() => { window.ethereum = { isMetaMask: true, request: ({ method, params }) => window.__wallet(method, params || []), on() {}, removeListener() {} }; });
  const page = await ctx.newPage();
  page.errs = [];
  page.on('pageerror', (e) => page.errs.push(String(e.message || e).slice(0, 200)));
  return { me, sent, signed, ctx, page };
}

// the stand-in's router: it makes the one call its calldata carries (a transfer of the coin bought, out of what it holds), so it pays exactly what is asked of it until it runs dry
const LANE = '0x' + '5a'.repeat(20), FWD = Object.keys(SNWAP_EXECUTORS).find((a) => SNWAP_EXECUTORS[a] === '0x');
const standInRouter = () => rpc('anvil_setCode', [LANE, '0x' + '36 6020 90 03 80 6020 6000 37 6000 6000 82 6000 6000 6000 35 5a f1 15 601e 57 00 5b 6000 6000 fd'.replace(/ /g, '')]);
// (DAI keeps its balances at 2; USDC at 9, where the top bit of the same word is its refusal of the holder)
const holds = (coin, who, v) => rpc('anvil_setStorageAt', [coin, '0x' + Buffer.from(keccak_256(Buffer.from(word(who) + BigInt(coin === DAI ? 2 : 9).toString(16).padStart(64, '0'), 'hex'))).toString('hex'), '0x' + v.toString(16).padStart(64, '0')]);
const pays = (coin, v, named) => ({ buyAmount: String(named), transaction: { to: LANE, data: '0x' + word(coin) + 'a9059cbb' + word(FWD) + v.toString(16).padStart(64, '0') } });
const listening = (page) => page.evaluate(() => { window.__said = []; window.__ear?.disconnect(); (window.__ear = new MutationObserver(() => { const t = (document.querySelector('#q')?.textContent || '').trim(); if (t && window.__said.at(-1) !== t) window.__said.push(t); })).observe(document.querySelector('#sw'), { childList: true, subtree: true, characterData: true }); });

const shot = async (page, name) => { if (SHOTS) await page.locator('#sw').screenshot({ path: join(SHOTS, `${name}.png`) }).catch(() => {}); };
const card = (page) => page.$eval('#sw', (e) => e.innerText.replace(/\s+/g, ' '));
const goText = (page) => page.$eval('#go', (e) => e.textContent.trim());
async function open(page, url) {
  await page.goto(base + url, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#sw #amt', { timeout: 60000 });
}
async function connectAndQuote(page) {
  for (let i = 0; i < 240; i++) {
    const t = await goText(page);
    if (/^Connect/.test(t)) { await page.click('#go'); await page.waitForTimeout(800); const pick = page.getByText('MetaMask').first(); if (await pick.isVisible().catch(() => false)) await pick.click(); }
    else if (t === 'Try again') await page.click('#go');      // (a cold fork reads slowly: the first quote can pass the card's own limit)
    else if (/^(Swap|Buy|Sell)\b/.test(t) && !(await page.$eval('#go', (e) => e.disabled))) return t;
    await page.waitForTimeout(1000);
  }
  throw new Error(`no quote: button "${await goText(page)}" · ${(await card(page)).slice(0, 300)}`);
}
// the least the card says it will accept, in the get coin's units
async function shownMin(page, dec) {
  const m = /At least ([\d,]+(?:\.\d+)?)/.exec(await card(page));
  if (!m) return null;
  const [i, f = ''] = m[1].replace(/,/g, '').split('.');
  return BigInt(i) * 10n ** BigInt(dec) + BigInt((f + '0'.repeat(dec)).slice(0, dec));
}
const cardSays = async (page) => `The card says: button "${await goText(page)}", out "${await page.$eval('#out', (x) => x.textContent.trim()).catch(() => '')}", routes "${await page.$eval('#rows', (x) => x.textContent.replace(/\s+/g, ' ').trim()).catch(() => '')}", "${await page.$eval('#q', (x) => x.textContent.replace(/\s+/g, ' ').trim()).catch(() => '')}"`;
const until = (page, what, f) => page.waitForFunction(f, null, { timeout: 90000 }).catch(async (e) => { throw new Error(`${what}: ${e.message} ${await cardSays(page)}`); });
async function press(page) {
  refused = '';
  await page.click('#go');
  await page.waitForFunction(() => /Done|did not|Nothing (was|else)|nothing was|failed|moved|could not|not enough/.test(document.querySelector('#q')?.textContent || ''), null, { timeout: 180000 })
    .catch(async (e) => { throw new Error(`the press: ${e.message} ${await cardSays(page)}`); });
  return page.$eval('#q', (e) => e.textContent.replace(/\s+/g, ' ').trim());
}

try {
  if (!ONLY || ONLY === 'next') {
  console.log('an aggregator that names more than it pays is ranked by what it pays; one that cannot fill at the press gives way to the next best route, in the same press');
  {
    const clean = await rpc('evm_snapshot');
    const c = await account(), units = (x) => { const [i, f = ''] = x.replace(/,/g, '').split('.'); return BigInt(i) * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18)); };
    const figure = () => c.page.$eval('#out', (e) => e.textContent.trim()), best = () => c.page.$eval('#rows [aria-checked="true"]', (e) => e.textContent.replace(/\s+/g, ' ').trim());
    const listen = () => c.page.evaluate(() => { window.__said = []; window.__tops = []; window.__ear?.disconnect(); (window.__ear = new MutationObserver(() => { window.__said.push(document.querySelector('#q')?.textContent || ''); const o = document.querySelector('#out'); if (!o.classList.contains('busy')) window.__tops.push(o.textContent.trim()); })).observe(document.querySelector('#sw'), { childList: true, subtree: true, characterData: true, attributes: true }); });
    await standInRouter();
    const stock = (coin, v) => holds(coin, LANE, v);
    for (const [from, to, amt, out, dec] of [['ETH', 'DAI', '1', DAI, 18n], ['DAI', 'USDC', '1500', USDC, 6n]]) {
      zeroX = null; await stock(out, 10n ** 30n);
      await open(c.page, `/swap/?from=${from}&to=${to}&amt=${amt}`);
      await connectAndQuote(c.page);
      const own = units(await figure()) / 10n ** (18n - dec), named = (own * 1004n) / 1000n, paid = (own * 1002n) / 1000n;
      zeroX = { price: named, firm: pays(out, paid, named) };
      await listen();
      await c.page.fill('#amt', `${amt}.0`);
      await until(c.page, '0x is the best, run', () => /0x.*tested.*best/.test(document.querySelector('#rows [aria-checked="true"]')?.textContent || ''));
      const shown = units(await figure()) / 10n ** (18n - dec), tops = await c.page.evaluate(() => window.__tops), claim = tops.find((t) => t && units(t) / 10n ** (18n - dec) > (paid * 10005n) / 10000n);
      ok(shown <= paid && shown * 10005n >= paid * 10000n && !claim, `${from} to ${to}: 0x names ${Number(named) / 10 ** Number(dec)} and pays ${Number(paid) / 10 ** Number(dec)}: the card shows ${await figure()}, and never the price named but dimmed, while it is checked (${await best()}; seen: ${[...new Set(tops)].join(', ')})`);
      await until(c.page, 'the button is ready', () => /^(Swap|Buy|Sell)\b/.test(document.querySelector('#go').textContent.trim()) && !document.querySelector('#go').disabled);
      const go = async (what, more) => {
        const min = await shownMin(c.page, Number(dec)), before = c.sent.length, had = await balanceOf(out, c.me);
        await listen();
        const said = await press(c.page), heard = await c.page.evaluate(() => window.__said.join(' | ')), got = (await balanceOf(out, c.me)) - had, sent = c.sent.slice(before);
        ok(/Done/.test(said) && min > 0n && got >= min, `${what}: ${amt} ${from} paid ${Number(got) / 10 ** Number(dec)} ${to}, at least the ${Number(min) / 10 ** Number(dec)} shown (${said.slice(0, 90)})`);
        await more({ got, heard, sent, swaps: sent.filter((t) => t.to.toLowerCase() === ZROUTER).length, approvals: sent.filter((t) => t.data.startsWith('0x095ea7b3')).length });
      };
      const over = (heard) => (/[^|]*so this goes through [^|]*/.exec(heard) || [''])[0].trim().slice(0, 170);
      if (from === 'ETH') {
        await go('the route that was run is the one sent', ({ got, swaps }) => { ok(got === paid && swaps === 1, `it paid to the last unit what it was seen to pay (${got})`); });
        zeroX.firm = null;   // (the card has cleared the amount; typed again, 0x is ranked by what it paid a moment ago, and its route is read at the press)
        await c.page.fill('#amt', amt);
        await until(c.page, '0x is the best again', () => /0x.*best/.test(document.querySelector('#rows [aria-checked="true"]')?.textContent || ''));
        await until(c.page, 'the button is ready again', () => /^(Swap|Buy|Sell)\b/.test(document.querySelector('#go').textContent.trim()) && !document.querySelector('#go').disabled);
        await go('no route from 0x any more', ({ heard, swaps }) => { ok(/0x has no route for this right now, so this goes through /.test(heard) && swaps === 1, `and it said why it went another way (${over(heard)})`); });
      } else {
        await stock(out, 0n);
        await go('0x dried up since it was run', ({ heard, swaps, approvals, sent }) => { ok(/0x would fail, so this goes through /.test(heard) && swaps === 1 && approvals === 1, `and it said why, with one approval for both routes (${over(heard)}; ${sent.length} transactions)`); });
      }
      await shot(c.page, `next-${from}`);
    }
    ok(!c.page.errs.length, `no page errors ${c.page.errs.join(' | ')}`);
    zeroX = null;
    await c.ctx.close();
    await rpc('evm_revert', [clean]);   // (what it sold is gone from pools the next presses are quoted on, one of them thin)
  }
  }
  if (!ONLY || ONLY === 'late') {
  console.log('a node that learns of an approval a moment late is asked again, and no route is blamed for it');
  {
    const clean = await rpc('evm_snapshot'), c = await account(), swaps = () => c.sent.filter((t) => lower(t.to) === ZROUTER).length;
    const heard = async () => (await c.page.evaluate(() => window.__said)).join(' | ');
    await standInRouter();
    for (const [way, lane] of [['a route through the pools', false], ['an aggregator’s', true]]) {
      const from = swaps(), had = await balanceOf(USDC, c.me);
      c.sent.forEach((t) => { t.data = t.data.replace(/^0x095ea7b3/, '0xdone0000'); });   // (only an approval of this press counts)
      await holds(DAI, c.me, 1500n * 10n ** 18n); zeroX = null;
      await open(c.page, '/swap/?from=DAI&to=USDC&amt=1500');
      await connectAndQuote(c.page);
      if (lane) {
        const own = (await shownMin(c.page, 6)) * 1007n / 1000n;   // (a little over our own route, so that it is the one pressed)
        await holds(USDC, LANE, 10n ** 15n); zeroX = { price: own, firm: pays(USDC, own, own) };
        await c.page.fill('#amt', '1500.0');
        await until(c.page, '0x is the best, run', () => /0x.*tested.*best/.test(document.querySelector('#rows [aria-checked="true"]')?.textContent || ''));
        await until(c.page, 'the button is ready', () => /^(Swap|Buy|Sell)\b/.test(document.querySelector('#go').textContent.trim()) && !document.querySelector('#go').disabled);
      }
      const min = await shownMin(c.page, 6);
      Object.assign(behind, { left: 2, said: [] });
      await listening(c.page);
      const said = await press(c.page), all = await heard(), got = (await balanceOf(USDC, c.me)) - had;
      ok(behind.said.length === 2 && behind.said.every((x) => /0x7939f424/.test(x)), `${way}: twice the node said, as of the block before, that the DAI could not be taken (${(behind.said[0] || '').slice(0, 120)})`);
      ok(/Done/.test(said) && min > 0n && got >= min && swaps() === from + 1, `1,500 DAI still paid ${Number(got) / 1e6} USDC in that press, at least the ${Number(min) / 1e6} shown (${said.slice(0, 90)})`);
      ok(/Waiting for the network to see your approval/.test(all) && !/would fail|goes through/.test(all), `and it said what it waited for (${all.slice(0, 260)})`);
    }

    console.log('a token that refuses the account is said as that');
    await holds(USDC, c.me, 1n << 255n); zeroX = null; behind.left = 0;
    ok(BigInt(await rpc('eth_call', [{ to: USDC, data: '0xfe575a87' + word(c.me) }, 'latest'])) === 1n, 'USDC refuses this account now');
    await open(c.page, '/swap/?from=ETH&to=USDC&amt=1');
    await connectAndQuote(c.page);
    const own = (await shownMin(c.page, 6)) * 1005n / 1000n, calm = c.sent.length;
    zeroX = { price: own, firm: pays(USDC, own, own) };
    await c.page.fill('#amt', '1.0');
    await until(c.page, 'two routes are listed', () => /0x/.test(document.querySelector('#rows')?.textContent || '') && /onchain/.test(document.querySelector('#rows')?.textContent || ''));
    await until(c.page, 'the button is ready', () => /^(Swap|Buy|Sell)\b/.test(document.querySelector('#go').textContent.trim()) && !document.querySelector('#go').disabled);
    await listening(c.page);
    const said = await press(c.page);
    ok(/USDC could not be paid to your address by any route, so nothing was sent\. The token itself refuses it/.test(said) && c.sent.length === calm, `said as that, and the wallet was not asked (${said})`);
    await shot(c.page, 'refused');
    ok(!c.page.errs.length, `no page errors ${c.page.errs.join(' | ')}`);
    zeroX = null;
    await c.ctx.close();
    await rpc('evm_revert', [clean]);
  }
  }
  if (ONLY === 'next' || ONLY === 'late') throw Object.assign(new Error('only this was asked for'), { only: true });

  const a = await account(), { page, me } = a, natural = await rpc('evm_snapshot');

  if (ONLY !== 'dip') {
  console.log('ETH to DAI');
  await open(page, '/swap/?from=ETH&to=DAI&amt=1');
  await connectAndQuote(page);
  const min1 = await shownMin(page, 18);
  const said1 = await press(page);
  const dai = await balanceOf(DAI, me);
  ok(/Done/.test(said1) && min1 > 0n && dai >= min1, `1 ETH paid ${Number(dai) / 1e18} DAI, at least the ${Number(min1) / 1e18} shown (${said1.slice(0, 80)})${dai >= min1 ? '' : ` ${await cardSays(page)} ${refused}`}`);
  await shot(page, 'eth-dai');

  console.log('DAI to TAC: an exact approval, never DAI’s unlimited permit');
  await open(page, '/swap/?from=DAI&to=TAC&amt=500');
  await connectAndQuote(page);
  const min2 = await shownMin(page, 18), sentBefore = a.sent.length;
  const said2 = await press(page);
  const tac = await balanceOf(TAC, me), left = await allowance(DAI, me, ZROUTER);
  const approvals = a.sent.slice(sentBefore).filter((t) => t.data.startsWith('0x095ea7b3'));
  ok(/Done/.test(said2) && tac >= min2, `500 DAI paid ${Number(tac) / 1e18} TAC (${said2.slice(0, 80)})`);
  ok(a.signed.length === 0, 'no signature was asked for');
  const E18 = 10n ** 18n, amount = approvals.length === 1 ? BigInt('0x' + approvals[0].data.slice(74)) : 0n;
  // (this route buys an exact amount of WETH with at most `amount` of DAI: the approval is that limit, and what the hop did not need stays allowed)
  ok(amount > 0n && amount <= 500n * E18, `the one approval is bounded by the 500 typed (${Number(amount) / 1e18} DAI)`);
  ok(left < amount / 50n, `what stays allowed is the unused margin only (${Number(left) / 1e18} DAI)`);

  console.log('a node that fails a background refresh');
  await open(page, '/swap/?from=ETH&to=DAI&amt=1');
  await connectAndQuote(page);
  const out0 = await page.$eval('#out', (e) => e.textContent).catch(() => '');
  nodeDown = true;
  await page.waitForTimeout(75000);
  const t = await card(page);
  ok(!/429|answered|Try again/.test(t) && /^(Swap|Buy|Sell)\b/.test(await goText(page)) && !(await page.$eval('#go', (e) => e.disabled)), `after 75 s of refusals the quote and its button stand (${await goText(page)})`);
  ok(out0 && (await page.$eval('#out', (e) => e.textContent)) === out0, 'and the figure is the one that was read');

  console.log('a press while no node answers');
  const plain = (x) => /could not be (?:read|checked) just now, so nothing was sent\. Try again in a moment\./.test(x) && !/429|answered|abort|fetch/i.test(x), calm = a.sent.length;
  const lost1 = await press(page);
  ok(plain(lost1) && a.sent.length === calm, `ETH to DAI: said in plain words, and the wallet was not asked (${lost1})`);
  nodeDown = false;
  await open(page, '/swap/?from=TAC&to=USDC&amt=100');
  await connectAndQuote(page);
  const usdc0 = await balanceOf(USDC, me);
  nodeDown = true;
  const lost2 = await press(page);
  ok(plain(lost2) && a.sent.length === calm, `TAC to USDC: the same (${lost2})`);
  nodeDown = false;
  await until(page, 'the button is back', () => /^(Swap|Buy|Sell)\b/.test(document.querySelector('#go').textContent.trim()) && !document.querySelector('#go').disabled);
  const back = await press(page), usdc = (await balanceOf(USDC, me)) - usdc0;
  ok(/Done/.test(back) && usdc > 0n, `and pressed again with the nodes back, 100 TAC paid ${Number(usdc) / 1e6} USDC (${back.slice(0, 80)})`);

  console.log('a long figure fits, a zero is not shown');
  await open(page, '/swap/?from=ETH&to=TAC&amt=12');
  await page.waitForFunction(() => /\d{4}/.test((document.querySelector('#out')?.textContent || '').replace(/,/g, '')), null, { timeout: 180000 });
  const fit = await page.$eval('#out', (e) => ({ text: e.textContent, over: e.scrollWidth - e.clientWidth }));
  ok(fit.over <= 1, `${fit.text} is shown whole (${fit.over}px over)`);
  await page.fill('#amt', '');
  await page.waitForTimeout(800);
  ok(!/\$0\b|Balance 0\b/.test(await card(page)), 'an empty card shows no zero figure');
  await page.fill('#amt', '1,000');
  await page.waitForTimeout(800);
  ok(/plain number/.test(await goText(page)), `"1,000" says how to write it (${await goText(page)})`);
  await shot(page, 'empty');

  }

  await rpc('evm_revert', [natural]);
  console.log('a price that dips a little between the quote and the press');
  {
    const c = await account();
    await standInRouter(); await holds(DAI, LANE, 10n ** 30n); zeroX = null;
    await open(c.page, '/swap/?from=ETH&to=DAI&amt=1');
    await connectAndQuote(c.page);
    const own = (await shownMin(c.page, 18)) * 1007n / 1000n, dip = (own * 997n) / 1000n;
    zeroX = { price: own, firm: pays(DAI, own, own) };
    await c.page.fill('#amt', '1.0');
    await until(c.page, '0x is the best, run', () => /0x.*tested.*best/.test(document.querySelector('#rows [aria-checked="true"]')?.textContent || ''));
    await until(c.page, 'the button is ready', () => /^(Swap|Buy|Sell)\b/.test(document.querySelector('#go').textContent.trim()) && !document.querySelector('#go').disabled);
    const least = await shownMin(c.page, 18), calm = c.sent.length;
    await holds(DAI, LANE, dip); zeroX.firm = pays(DAI, dip, dip);   // (what was quoted can no longer be paid: 0.3% less can, by the route as it is read again)
    const said = await press(c.page), got = await balanceOf(DAI, c.me);
    ok(/Done/.test(said) && got === dip && got >= least && c.sent.length === calm + 1, `quoted ${Number(own) / 1e18} DAI, the route could only pay 0.3% less: it was read again and sent in that press, for ${Number(got) / 1e18}, at least the ${Number(least) / 1e18} shown (${said.slice(0, 120)})`);
    ok(!c.page.errs.length, `no page errors ${c.page.errs.join(' | ')}`);
    zeroX = null;
    await c.ctx.close();
  }
  console.log('another account sells into a pool the quote reads, before the press');
  await open(page, '/swap/?from=ETH&to=TAC&amt=1');
  await connectAndQuote(page);
  await press(page);
  // the second account gets its TAC first, so that all it does after the quote is sell
  const route = (p) => p.$eval('#rows [aria-checked="true"]', (e) => e.textContent.replace(/\s+/g, ' ').trim().slice(0, 60)).catch(() => '?');
  const b = await account();
  await open(b.page, '/swap/?from=ETH&to=TAC&amt=1');
  await connectAndQuote(b.page);
  await press(b.page);
  await open(b.page, '/swap/?from=TAC&to=ETH&amt=110');
  await connectAndQuote(b.page);
  await open(page, '/swap/?from=TAC&to=USDC&amt=200');
  await connectAndQuote(page);
  const min3 = await shownMin(page, 6), had = await balanceOf(USDC, me);
  const tacBefore = await balanceOf(TAC, b.me), ways = `${await route(b.page)} / ${await route(page)}`;
  await press(b.page);
  ok(await balanceOf(TAC, b.me) < tacBefore, `the second account sold into the pool the quote reads (${ways})`);
  const said3 = await press(page);
  const got = (await balanceOf(USDC, me)) - had, shownOut = (min3 * 1000n) / 995n;
  // (TAC has more than one pool: the press can find one that did not dip, and then it pays what was quoted)
  console.log(`  (${got < shownOut ? 'the price did dip' : 'the press found a pool that had not dipped'}: ${Number(got) / 1e6} against ${Number(shownOut) / 1e6} quoted)`);
  ok(/Done/.test(said3) && got >= min3, `it swapped for ${Number(got) / 1e6} USDC, at least the ${Number(min3) / 1e6} shown before the dip (${said3.slice(0, 120)})`);
  await shot(page, 'dip');

  ok(!page.errs.length && !b.page.errs.length, `no page errors ${[...page.errs, ...b.page.errs].join(' | ')}`);
} catch (e) { if (!e.only) { fail++; console.log('FAIL -', e.message.slice(0, 600)); } }
finally { await browser.close(); server.close(); anvil.kill(); }
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
