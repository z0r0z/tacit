#!/usr/bin/env node
// dapp/farm/: the TAC/ETH pool page, in a real browser under the page's own CSP. The page is one pool: ETH and TAC go into the Precision pool, the pool's
// shares land in the wallet, and season 2's points program pays the wallet for holding them (nothing is staked; what it pays is claimed on /rewards/). Ethereum, the
// points service and the wallet are stubbed with fixed answers, so every figure on the page is checked against arithmetic done here.
//   checks: the head and the stats (APR, points a day, pool size, the program's end) against the stub's terms, the per-dollar cap, a campaign that is
//   off or a service that is down; that the page is the one pool (no menu, no way back, an old farm's link opens it); the form in the page before its script
//   (drawn whole, and what was typed in it kept); the form signed out (a press fills the
//   amount, the other coin follows at the pool's ratio, the receipt) and signed in (Max, balances, what each wrong state says on the button); a deposit
//   (an approval for the exact TAC, then the one call with the shares it is owed and the least it accepts), a pool that moved, a call that fails; a
//   wallet's own liquidity, its days credited, a withdrawal, and what is left in the ended staking farm (claim, exit); and the layout, down to a phone.
//
//   PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/farm-page.mjs        (SHOTS=dir saves screenshots; ONLY=head,page,form,deposit,zap,mine,phone)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { ownRoad } from './direct-route.mjs';

const { day: dayFmt } = await import('../dapp/trade/fmt.js');
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS || null, WEB = 24000 + Math.floor(Math.random() * 1000);
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null, runs = (k) => !ONLY || ONLY.has(k);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(WEB);

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (page, sel) => page.evaluate((s) => (document.querySelector(s)?.textContent || '').replace(/\s+/g, ' ').trim(), sel);
const until = (page, fn, arg, ms = 15000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true, () => false);

const W = (v) => BigInt(v).toString(16).padStart(64, '0'), E18 = 10n ** 18n, lc = (s) => String(s).toLowerCase();
const POOL = '0x0155358241411db868ba714ae7c83a27087e3d6e', FARM = '0x0000003bf4ba0b21f5e0d35119b337f4d4cf82e0', LENS = '0x000000956bf20a41c54bae4a4b6f5c8a166dab4e';
const TAC = '0xa1313eb9f3a445606d9583bcac3ebeb56a858279', MC3 = '0xca11bde05977b3631167028862be2a173976ca11';
const CHAINLINK_ETH = '0x5f4ec3df9cbd43714fe2740f5e3616155c5b8419', CHAINLINK_BTC = '0xf4030086522a5beea4988f8ca5b36dbc97bee88c';
const ACCT = '0x00000000000000000000000000000000000fa2e5';
const S2 = 'https://tacit-points-s2.onrender.com';

// Prices: ETH $2,400; the pool's sqrt price is 100, so one TAC is 0.0001 ETH = $0.24. The pool holds 3 ETH and 30,000 TAC (6 ETH, $14,400) over 1,000 shares.
const ETH_USD = 2400, SQRT = 100n, TAC_ETH = 1 / (100 * 100), TAC_USD = ETH_USD * TAC_ETH;
const zapShares = (wei, r0) => (wei / 2n) * 1000n * E18 / r0;     // the shares an ETH-only add mints: about half the ETH goes in as ETH, the rest is bought into TAC
const R0 = 3n * E18, R1 = 30000n * E18, SUPPLY = 1000n * E18, POOL_USD = (3 + 30000 * TAC_ETH) * ETH_USD;
// The program: 250 TAC a day shared over the pool's dollars (no more than 5 TAC a dollar a day), over 80 days.
const END = Math.floor(Date.now() / 1000) + 80 * 86400;
const terms = (dailyTac, capTac = 5) => ({ enabled: true, endSec: END, terms: { dailyWei: String(BigInt(dailyTac) * E18), capWeiPerUsdDay: String(BigInt(Math.round(capTac * 1000)) * E18 / 1000n) }, pools: [] });
const aprOf = (dailyTac, capTac = 5) => Math.min(dailyTac / POOL_USD, capTac) * TAC_USD * 365 * 100;
const aprTxt = (a) => (a >= 100000 ? 'over 100,000%' : a >= 100 ? `${Math.round(a).toLocaleString('en-US')}%` : `${a.toFixed(1)}%`);   // the head
const apr0 = aprOf(250);                                                                // 152.08%

const RPC_HOSTS = ['ethereum-rpc.publicnode.com', 'mainnet.rpc.buidlguidl.com', 'tacit-node-gw.onrender.com', 'eth.drpc.org', '1rpc.io', 'mainnet.gateway.tenderly.co', 'rpc.mevblocker.io', 'eth-mainnet.nodereal.io', '1.rpc.thirdweb.com', 'cloudflare-eth.com', 'eth.llamarpc.com', 'rpc.ankr.com', 'eth-mainnet.public.blastapi.io', 'ethereum.publicnode.com'];
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });

// What the chain answers. `st` is a scenario's own state: the wallet's ETH, TAC, shares and allowance, what is left in the old farm, the calls sent.
function chain(st) {
  const t = BigInt(Math.floor(Date.now() / 1000)), round = (price) => '0x' + W(1) + W(BigInt(price) * 10n ** 8n) + W(t) + W(t) + W(1);
  const reserves = () => ({ r0: st.r0 ?? R0, r1: st.r1 ?? R1 });
  function call(c) {
    const to = lc(c.to), data = lc(c.data || '0x'), sel = data.slice(0, 10), arg = (i) => BigInt('0x' + (data.slice(10 + i * 64, 74 + i * 64) || '0'));
    const down = () => Object.assign(new Error('execution reverted'), { code: 3 });
    if (to === MC3 && sel === '0x82ad56cb') {                                          // aggregate3: each call answered as it would be alone
      const h = data.slice(10), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * (i + 1)))), k = at(1), items = [];
      for (let i = 0; i < k; i++) {
        const e = 2 + at(2 + i) / 32, target = '0x' + h.slice(64 * e + 24, 64 * (e + 1)), b = e + at(e + 2) / 32, len = at(b), d = '0x' + h.slice(64 * (b + 1), 64 * (b + 1) + len * 2);
        let out = null; try { out = call({ to: target, data: d }); } catch { out = null; }
        items.push(out);
      }
      let head = '', tail = '', off = k * 32;
      for (const out of items) { const d = out ? out.slice(2) : '', body = W(out ? 1 : 0) + W(64) + W(d.length / 2) + d.padEnd(Math.ceil(d.length / 64) * 64, '0'); head += W(off); tail += body; off += body.length / 2; }
      return '0x' + W(32) + W(k) + head + tail;
    }
    if (to === MC3 && sel === '0x0f28c97d') return '0x' + W(t);
    if (to === CHAINLINK_ETH && sel === '0xfeaf968c') return round(ETH_USD);
    if (to === CHAINLINK_BTC && sel === '0xfeaf968c') return round(60000);
    if (st.poolDown && to === POOL) throw down();
    if (to === POOL) {
      const { r0, r1 } = reserves();
      if (sel === '0x443cb4bc') return '0x' + W(r0);
      if (sel === '0x5a76f25e') return '0x' + W(r1);
      if (sel === '0x18160ddd') return '0x' + W(SUPPLY);
      if (sel === '0x2af1f249') return '0x' + W(SQRT * E18);
      if (sel === '0x70a08231') return '0x' + W(st.lp ?? 0n);                           // balanceOf: the wallet's shares
      if (sel === '0xcc0025e4' || sel === '0xe39b0eb5') return '0x';                    // addLiquidityExact / removeLiquidity, run as a call before they are sent
      throw down();
    }
    if (to === TAC) {
      if (sel === '0x70a08231') return '0x' + W(st.tac ?? 5000n * E18);                 // balanceOf
      if (sel === '0xdd62ed3e') return '0x' + W(st.allowance ?? 0n);                    // allowance(wallet, pool)
      throw down();
    }
    if (to === FARM) {                                                                  // the ended staking farm: read only
      if (sel === '0x98807d84') return '0x' + W(st.staked ?? 0n);
      if (sel === '0x8703a0d8') return '0x';                                            // zapETH, run as a call before it is sent
      if (sel === '0x2e1a7d4d') { if (st.failUnstake) throw down(); return '0x'; }      // withdraw (the shares to the wallet), as a call
      if (sel === '0x008cc262') return '0x' + W(st.earned ?? 0n);
      if (sel === '0x4e71d92d') return '0x';                                            // claim, run as a call before it is sent
      if (sel === '0x817b1cd2') return '0x' + W(500n * E18);
      if (sel === '0x7b0a47ee') return '0x' + W(0);
      if (sel === '0xebe2b12b') return '0x' + W(t - 86400n);                            // finished a day ago
      if (sel === '0xbccbe38a') return '0x' + W((st.staked ?? 0n) * R0 / SUPPLY) + W((st.staked ?? 0n) * R1 / SUPPLY);     // exitAndRemove, as a call: what it would pay
      throw down();
    }
    if (to === LENS && sel === '0xe7cddab0') {                                          // previewZap(pool, ETH, wei): ok, the swap leg, the shares
      st.zapPreviews = (st.zapPreviews || 0) + 1;
      const wei = arg(2), { r0 } = reserves();
      if (st.refuse) return '0x' + W(0) + W(0) + W(0);
      return '0x' + W(1) + W(wei / 2n) + W(zapShares(wei, r0) * BigInt(Math.round((st.zapScale ?? 1) * 1000)) / 1000n);
    }
    if (to === LENS && sel === '0xe03ec807') {                                          // previewAdd(pool, wei, tac): ok, shares, the ETH and the TAC it would take
      st.previews = (st.previews || 0) + 1;
      const wei = arg(1), tac = arg(2), { r0, r1 } = reserves();
      if (st.refuse) return '0x' + W(0) + W(0) + W(0) + W(0);
      const useEth = tac * r0 / r1 < wei ? tac * r0 / r1 : wei, useTac = useEth * r1 / r0, scale = BigInt(Math.round((st.lpScale ?? 1) * 1000));
      return '0x' + W(1) + W(useEth * SUPPLY / r0 * scale / 1000n) + W(useEth) + W(useTac);
    }
    throw down();
  }
  return (method, params) => {
    if (method === 'eth_call') return call(params?.[0] || {});
    if (method === 'eth_gasPrice') return '0x3b9aca00';
    if (method === 'eth_getBalance') return '0x' + (st.bal ?? 5n * E18).toString(16);
    if (method === 'eth_blockNumber') return '0x1700000';
    if (method === 'eth_chainId') return '0x1';
    if (method === 'eth_getBlockByNumber') return { number: '0x1700000', timestamp: '0x' + t.toString(16) };
    if (method === 'eth_getTransactionReceipt') return st.sent.some((x) => x.hash === params?.[0]) ? { status: st.revert ? '0x0' : '0x1', transactionHash: params[0], blockNumber: '0x1700001', logs: [] } : null;
    throw Object.assign(new Error(`the stub has no ${method}`), { code: -32601 });
  };
}

async function openPage({ hash = '', viewport = { width: 1280, height: 900 }, wallet = false, scheme = 'light', st = {}, hold = null } = {}) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport, colorScheme: scheme });
  Object.assign(st, { sent: [], asked: [], lp2: st.lp2 === undefined ? terms(250) : st.lp2, ...st });
  const answer = chain(st);
  for (const h of RPC_HOSTS) await ctx.route(`https://${h}/**`, (route) => {
    const { id, method, params } = JSON.parse(route.request().postData() || '{}');
    try { return json(route, { jsonrpc: '2.0', id, result: answer(method, params) }); }
    catch (e) { return json(route, { jsonrpc: '2.0', id, error: { code: e.code ?? -32000, message: e.message } }); }
  });
  // season 2's points service: the terms. What a wallet has been credited names it, so the page has it from the API, by the private route (ownRoad); a wallet named to the service itself is counted
  await ctx.route(`${S2}/**`, (route) => {
    const u = new URL(route.request().url());
    st.asked.push(u.pathname + u.search);
    if (u.searchParams.get('address')) st.named = (st.named || 0) + 1;
    return st.s2Down ? json(route, { error: 'down' }, 503) : json(route, st.lp2);
  });
  // season 1's points service and the API's farm list: the pool page does not use their answers, so a request is counted
  await ctx.route('https://tacit-points.onrender.com/**', (route) => { st.s1Asked = (st.s1Asked || 0) + 1; return json(route, { error: 'down' }, 503); });
  await ctx.route('https://api.tacit.finance/**', async (route) => {
    const u = new URL(route.request().url());
    if (/farm\/program/.test(u.pathname)) st.programAsked = (st.programAsked || 0) + 1;
    if (u.pathname !== '/s2/lp') return json(route, null, 404);
    st.asked.push(u.pathname + u.search);
    if (st.holdMine) await st.holdMine;
    return st.s2Down ? json(route, { error: 'down' }, 503) : json(route, { mine: st.mine || null });
  });
  await ownRoad(ctx);
  await ctx.route('https://ipfs.filebase.io/**', (route) => route.fulfill({ status: 404, body: '' }));
  await ctx.exposeFunction('__walletAsk', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [ACCT];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_sendTransaction') {
      const tx = params[0], hash = '0x' + W(st.sent.length + 1).slice(0, 62) + 'f1';
      st.sent.push({ ...tx, hash });
      if (lc(tx.to) === FARM && tx.data.startsWith('0x8703a0d8')) st.staked = (st.staked ?? 0n) + zapShares(BigInt(tx.value), R0);     // the zap leaves the shares in the old farm's ledger
      if (lc(tx.to) === FARM && tx.data.startsWith('0x2e1a7d4d')) { const n = BigInt('0x' + tx.data.slice(10, 74)); st.staked -= n; st.lp = (st.lp ?? 0n) + n; }
      return hash;
    }
    return { __error: { code: -32601, message: `the stub wallet has no ${method}` } };
  });
  await ctx.addInitScript((on) => {
    if (!on) return;
    const provider = { isStub: true, on() {}, removeListener() {},
      async request({ method, params }) {
        const r = await window.__walletAsk(method, params);
        if (r && r.__error) throw Object.assign(new Error(r.__error.message), { code: r.__error.code });
        return r;
      } };
    const announce = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: 'stub-wallet-0001', name: 'Stub wallet', rdns: 'test.stub', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>' }, provider }) }));
    addEventListener('eip6963:requestProvider', announce); announce();
  }, wallet);
  if (hold) await ctx.route('**/farm/app.js*', async (route) => { await hold; await route.continue().catch(() => {}); });
  const page = await ctx.newPage(), errors = [], blocked = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const x = m.text(); if (/Failed to load resource/.test(x)) return; (/Content Security Policy|Refused to/i.test(x) ? blocked : errors).push(x); } });
  await page.goto(`http://127.0.0.1:${WEB}/farm/${hash}`, { waitUntil: hold ? 'commit' : 'load' });
  if (wallet) {
    await page.click('#wallet-chip');      // the one wallet here: it connects with nothing to choose
    await until(page, () => document.querySelector('#wallet-dot')?.classList.contains('on') && !document.querySelector('.bsheet'));
  }
  return { browser, page, errors, blocked, st };
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true, animations: 'disabled' }); };
const wide = (page) => page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth);
const clean = (r, what) => ok(!r.errors.length && !r.blocked.length, `${what}: no page errors and nothing blocked by the page's CSP${r.errors.length || r.blocked.length ? ` (${[...r.errors, ...r.blocked].slice(0, 3).join(' | ')})` : ''}`);
const ready = (page) => until(page, () => !document.querySelector('#fm-stats [data-wait], #k-apr[data-wait]'));
const head = (page) => page.evaluate(() => ({ name: document.querySelector('#k-name').textContent, kind: document.querySelector('#k-kind').textContent, apr: document.querySelector('#k-apr').textContent,
  cells: [...document.querySelectorAll('#fm-stats > div')].map((d) => ({ k: d.querySelector('.k').textContent, v: d.querySelector('b').textContent.replace(/\s+/g, ' ').trim(), s: d.querySelector('.s')?.textContent || '', shown: getComputedStyle(d).display !== 'none' })) }));
const sel = (data, i) => BigInt('0x' + data.slice(10 + i * 64, 74 + i * 64));
const addr = (a) => lc(a).replace(/^0x/, '').padStart(64, '0');

try {
  // 1. What the head and the stats say, against the program's terms.
  if (runs('head')) {
    const r = await openPage(), { page, st } = r;
    ok(await ready(page), 'the page reads the pool and the program');
    const h = await head(page), cell = (k) => h.cells.find((c) => c.k === k);
    ok(h.name === 'TAC / ETH' && h.kind === 'Hold the shares, earn points', `the head names the pool and what it pays for (${h.name}, ${h.kind})`);
    ok(h.apr === aprTxt(apr0) && /^\d+%$/.test(h.apr), `the APR is the day's pot over the pool's dollars at TAC's price: ${apr0.toFixed(2)}% reads ${h.apr}`);
    ok(cell('APR now').v === `${Math.round(apr0)}%` && !cell('APR now').shown, 'the form says the same APR, and it is said once (its own cell is hidden)');
    ok(cell('Points a day').v === '250 TAC' && /^≈ \$60(\.00)? for all providers$/.test(cell('Points a day').s), `points a day: ${cell('Points a day').v}, ${cell('Points a day').s}`);
    ok(new RegExp(`^\\$${Math.round(POOL_USD).toLocaleString('en-US')}$`).test(cell('Pool size').v) && /^3(\.0+)? ETH \+ 30,000 TAC$/.test(cell('Pool size').s), `pool size: ${cell('Pool size').v}, ${cell('Pool size').s}`);
    ok(cell('Program ends').v === dayFmt(END) && cell('Program ends').s === '', `the program ends ${cell('Program ends').v}`);
    ok(await page.evaluate(() => document.querySelector('.k-apr small').textContent === 'APR now'), 'the head labels the figure APR now');
    ok(st.asked.some((u) => u === '/lp') && !st.programAsked, `it asks season 2's terms, and no longer the farm list (${st.asked.join(' ')}; farm list asked ${st.programAsked || 0} times)`);
    clean(r, 'the stats');
    await shot(page, 'head');
    await r.browser.close();

    {
      // a pot shared over few dollars hits the cap a dollar
      const b = await openPage({ st: { lp2: terms(100000, 0.5) } }), q = b.page;
      await ready(q);
      const x = await head(q);
      ok(x.apr === aprTxt(aprOf(100000, 0.5)) && x.apr === '4,380%', `a pot bigger than the cap lets is paid at the cap: ${aprOf(100000, 0.5).toFixed(0)}% reads ${x.apr}`);
      await b.browser.close();
    }
    {
      // the pot's next step: what it pays from then is said beside the day the program ends
      const from = Math.floor(Date.now() / 86400e3) + 20, b = await openPage({ st: { lp2: { ...terms(250), next: { dailyWei: String(125n * E18), fromDay: from } } } }), q = b.page;
      await ready(q);
      const c = (await head(q)).cells.find((x) => x.k === 'Program ends');
      ok(c.s === `125 TAC a day from ${dayFmt(from * 86400).replace(/ \d{4}$/, '')}`, `a pot that falls says when, and to what (${c.v}; ${c.s})`);
      await b.browser.close();
    }
    {
      // a campaign that is off: no APR is promised
      const b = await openPage({ st: { lp2: { ...terms(250), enabled: false } } }), q = b.page;
      await ready(q);
      const x = await head(q);
      ok(x.apr === '—' && x.kind === 'Between reward periods' && x.cells.find((c) => c.k === 'Points a day').v === 'between periods', `a campaign that is off says so, with no APR (${x.apr}, ${x.kind})`);
      ok(await until(q, () => !document.querySelector('#fm-amt').disabled), 'and the form still takes liquidity');
      await b.browser.close();
    }
    {
      // a program that has ended
      const b = await openPage({ st: { lp2: { ...terms(250), endSec: Math.floor(Date.now() / 1000) - 3600 } } }), q = b.page;
      await ready(q);
      ok((await head(q)).apr === '—', 'a program past its end promises no APR');
      await b.browser.close();
    }
    {
      // the service not answering: the pool is still read, and nothing breaks
      const b = await openPage({ st: { s2Down: true } }), q = b.page;
      await ready(q);
      const x = await head(q);
      ok(x.apr === '—' && /^\$14,400$/.test(x.cells.find((c) => c.k === 'Pool size').v), `with the points service down the pool is read and no APR is claimed (${x.apr})`);
      ok(x.kind === 'Reward terms unavailable' && x.cells.find((c) => c.k === 'Points a day').v === '—', `and it says the terms are unavailable, not that the campaign is between periods (${x.kind})`);
      clean(b, 'the service down');
      await b.browser.close();
    }
    {
      // the pool not answering: the form says so instead of sitting blank
      const b = await openPage({ st: { poolDown: true } }), q = b.page;
      ok(await until(q, () => /Could not read the pool/.test(document.querySelector('#fm-stats').textContent)), 'a pool that cannot be read is said, not left blank');
      await b.browser.close();
    }
  }

  // 2. The page is the one pool.
  if (runs('page')) {
    for (const hash of ['', '#tac-eth', '#teth-tac', '#nonsense']) {
      const r = await openPage({ hash }), { page } = r;
      await ready(page);
      const s = await page.evaluate(() => ({ h1: [...document.querySelectorAll('h1')].map((h) => h.textContent).join('|'), title: document.title, station: getComputedStyle(document.querySelector('#station')).display !== 'none' && !document.querySelector('#station').hidden,
        gone: !document.querySelector('#menu, #dishes, #bk, #sw, .st-nav, #k-priv, #k-mine, #pz-amt'), name: document.querySelector('#k-name').textContent, hash: location.hash }));
      ok(s.h1 === 'Farm' && s.station && s.name === 'TAC / ETH' && s.title === 'tacit farm · TAC / ETH', `${hash || 'no hash'}: the page opens on the pool, under one heading (${s.title}; ${s.h1})`);
      ok(s.gone, `${hash || 'no hash'}: there is no menu, no way back, no other pool to switch to and no private farm form`);
      ok(s.hash === (hash === '#tac-eth' ? '#tac-eth' : ''), `${hash || 'no hash'}: the address keeps #tac-eth and clears any other (${s.hash || 'none'})`);
      await r.browser.close();
    }
    const r = await openPage(), { page } = r;
    await ready(page);
    await page.keyboard.press('Escape');
    await sleep(300);
    ok(await page.evaluate(() => !document.querySelector('#station').hidden && document.querySelector('#k-name').textContent === 'TAC / ETH'), 'Escape leaves the pool where it is');
    ok(/The pool’s shares come to your wallet: nothing is staked/.test(await text(page, '#fm-how')), 'the page says where the shares live, and that nothing is staked');
    ok(await text(page, '#k-more') === 'The TAC you earn is added every night. Claim it on Rewards.' && await page.evaluate(() => document.querySelector('#k-more a').getAttribute('href') === '/rewards/'), 'and where what they earn is claimed');
    ok(await page.evaluate(() => !document.querySelector('#k-priv') || document.querySelector('#k-priv').hidden), 'no private pool form is shown');
    ok(await page.evaluate(() => !document.querySelector('#explorer, #pool-rows, #pool-search')), 'the pools table is not on the page');
    ok(!r.st.s1Asked && !r.st.programAsked, `and its data is not read: season 1's service and the farm list are not asked (${r.st.s1Asked || 0}, ${r.st.programAsked || 0})`);
    clean(r, 'the one pool');
    await r.browser.close();
  }

  // 3. The form: before its script, signed out, then signed in.
  if (runs('form')) {
    {
      // the script is held back: the form is in the page, whole, and an amount typed in it is taken up when the script comes
      let go; const hold = new Promise((r) => { go = r; }), b = await openPage({ hold }), q = b.page;
      ok(await until(q, () => ['#fm-amt', '#fm-tacamt', '#fm-go', '.quick [data-q="0.1"]', '#fm-how'].every((x) => document.querySelector(x)?.getBoundingClientRect().height > 0)), 'the form is in the page before its script');
      ok(await q.evaluate(() => [...document.querySelectorAll('#fm-stats [data-wait]')].length === 4 && document.querySelector('#k-apr').textContent === '–'), 'and the figures’ places say they are not read yet');
      const box = (x) => q.evaluate((y) => { const r = document.querySelector(y).getBoundingClientRect(); return `${Math.round(r.top)},${Math.round(r.height)}`; }, x);
      const at = [await box('#fm-amt'), await box('#fm-go')];
      await q.fill('#fm-amt', '0.1');
      go();
      ok(await until(q, () => document.querySelector('#fm-tacamt').value === '1000' && document.querySelector('#fm-amt').value === '0.1'), 'an amount typed before the script came stays, and the TAC follows it once the pool is read');
      await q.fill('#fm-amt', '');
      await until(q, () => document.querySelector('#fm-rcpt').hidden && !document.querySelector('#fm-stats [data-wait]'));
      ok(`${at}` === `${[await box('#fm-amt'), await box('#fm-go')]}`, `nothing in the form moves when its figures come (${at.join(' ')})`);
      clean(b, 'the form before its script');
      await b.browser.close();
    }
    const r = await openPage(), { page } = r;
    ok(await ready(page), 'the form is ready');
    ok(await text(page, '#fm-go') === 'Connect wallet' && await page.evaluate(() => !document.querySelector('#fm-go').disabled), 'signed out, the button asks for a wallet');
    ok(await page.evaluate(() => ['0.05', '0.1', '0.5'].every((v) => document.querySelector(`#farm-host .quick [data-q="${v}"]`))), 'amounts of ETH are a press away');
    await page.click('#farm-host .quick [data-q="0.1"]');
    ok(await until(page, () => document.querySelector('#fm-amt').value === '0.1' && document.querySelector('#fm-tacamt').value === '1000'), `a press fills the ETH, and the TAC follows at the pool's ratio (${await page.inputValue('#fm-tacamt')} TAC for 0.1 ETH)`);
    ok(await until(page, () => /Goes in/.test(document.querySelector('#fm-rcpt')?.textContent || '')), 'and the form prices it');
    const rc = await text(page, '#fm-rcpt');
    ok(/Goes in0\.1 ETH \+ 1,?000 TAC/.test(rc) && /as shares in your wallet/.test(rc), `the receipt says what goes in and that the shares come to the wallet (${rc.slice(0, 110)}…)`);
    ok(/Earns about.*TAC a day/.test(rc) && new RegExp(`APR${Math.round(apr0)}%`).test(rc), 'it says what it earns a day and the APR');
    // the share: 0.1 ETH of 3 ETH is 1/30 of the pool's shares, 33.33 of 1,033.33 after it
    ok(/3\.23% of the pool/.test(rc), `and the share it makes: 33.33 of 1,033.33 shares is 3.23% (${(rc.match(/[\d.]+% of the pool/) || [''])[0]})`);
    await page.fill('#fm-tacamt', '2000');
    ok(await until(page, () => document.querySelector('#fm-amt').value === '0.2'), 'typing TAC fills the ETH at the same ratio (2,000 TAC, 0.2 ETH)');
    await page.fill('#fm-amt', 'abc');
    ok(await until(page, () => /Could not read that amount/.test(document.querySelector('#fm-rcpt')?.textContent || '') && document.querySelector('#fm-amt').hasAttribute('aria-invalid')), 'an amount that is not a number is said, and the field is marked invalid');
    await page.fill('#fm-amt', '');
    await page.fill('#fm-tacamt', '');
    ok(await until(page, () => document.querySelector('#fm-rcpt').hidden && !document.querySelector('#fm-amt').hasAttribute('aria-invalid')), 'a cleared form clears the receipt and the mark');
    await shot(page, 'form-out');
    clean(r, 'the form signed out');
    await r.browser.close();

    {
      const b = await openPage({ wallet: true }), q = b.page;
      ok(await until(q, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || '')), 'signed in, the button waits for an amount');
      ok(await until(q, () => /^Balance 5 · Max$/.test(document.querySelector('#fm-emax')?.textContent || '') && /^Balance 5,000 · Max$/.test(document.querySelector('#fm-tmax')?.textContent || '')), `the balances show: ${await text(q, '#fm-emax')} / ${await text(q, '#fm-tmax')}`);
      await q.click('#fm-emax');
      ok(await until(q, () => document.querySelector('#fm-amt').value === '0.5' && document.querySelector('#fm-tacamt').value === '5000'), `Max puts in the most the TAC held can pair: ${await q.inputValue('#fm-amt')} ETH + ${await q.inputValue('#fm-tacamt')} TAC`);
      await q.click('#fm-tmax');
      ok(await until(q, () => document.querySelector('#fm-amt').value === '0.5' && document.querySelector('#fm-tacamt').value === '5000'), 'and so does the TAC side’s Max');
      await q.fill('#fm-amt', '6');
      ok(await until(q, () => document.querySelector('#fm-go').textContent === 'Not enough ETH' && document.querySelector('#fm-go').disabled), 'more ETH than the wallet holds says Not enough ETH, and cannot be sent');
      await q.fill('#fm-amt', '');
      await q.fill('#fm-tacamt', '6000');
      ok(await until(q, () => /Not enough TAC/.test(document.querySelector('#fm-go').textContent) && document.querySelector('#fm-go').disabled), 'more TAC than it holds says Not enough TAC');
      await q.fill('#fm-tacamt', '');
      await q.fill('#fm-amt', '4.9999');
      ok(await until(q, () => document.querySelector('#fm-go').textContent === 'Leave ETH for the network fee' || /Not enough/.test(document.querySelector('#fm-go').textContent)), `an amount that leaves nothing for the fee is held (${await text(q, '#fm-go')})`);
      clean(b, 'the form signed in');
      await shot(q, 'form-in');
      await b.browser.close();
    }
    {
      const b = await openPage({ wallet: true, st: { tac: 0n } }), q = b.page;
      await until(q, () => document.querySelector('#fm-mode [data-fm="eth"]')?.getAttribute('aria-pressed') === 'true');
      await q.click('#fm-mode [data-fm="pair"]');
      ok(await until(q, () => !document.querySelector('#fm-buy').hidden), 'a wallet with no TAC that asks for both coins is told to buy TAC');
      ok(await q.evaluate(() => /Buy TAC/.test(document.querySelector('#fm-buy a')?.textContent || '') && /swap/.test(document.querySelector('#fm-buy a').getAttribute('href'))), `and is pointed at buying some (${await q.evaluate(() => document.querySelector('#fm-buy a')?.getAttribute('href'))})`);
      await b.browser.close();
    }
    {
      const b = await openPage({ wallet: true, st: { bal: 10n ** 14n } }), q = b.page;
      ok(await until(q, () => document.querySelector('#fm-go').textContent === 'Add ETH for the network fee' && document.querySelector('#fm-go').disabled), 'a wallet with too little ETH for any network fee is told to add some');
      await b.browser.close();
    }
    {
      const b = await openPage({ wallet: true, st: { refuse: true } }), q = b.page;
      await until(q, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await q.fill('#fm-amt', '0.1');
      ok(await until(q, () => /The pool would refuse this amount/.test(document.querySelector('#fm-rcpt')?.textContent || '') && document.querySelector('#fm-go').disabled), 'an amount the pool would refuse is said, and cannot be sent');
      await b.browser.close();
    }
  }

  // 4. A deposit.
  if (runs('deposit')) {
    const lpFor = (wei) => wei * SUPPLY / R0;
    {
      // TAC not yet approved: the exact amount is approved first, then the one call
      const r = await openPage({ wallet: true, st: { allowance: 0n } }), { page, st } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await page.click('#farm-host .quick [data-q="0.1"]');
      ok(await until(page, () => /Goes in/.test(document.querySelector('#fm-rcpt')?.textContent || '') && document.querySelector('#fm-go').textContent === 'Add liquidity' && !document.querySelector('#fm-go').disabled), 'the form is ready to add 0.1 ETH and 1,000 TAC');
      ok(/Network fee/.test(await text(page, '#fm-rcpt')), 'it shows the network fee (the approval and the add)');
      await shot(page, 'deposit-quote');
      await page.click('#fm-go');
      ok(await until(page, () => /Added\./.test(document.querySelector('#fm-status')?.textContent || ''), null, 25000), `the deposit goes through (${await text(page, '#fm-status')})`);
      const [ap, add] = st.sent;
      ok(st.sent.length === 2 && lc(ap.to) === TAC && ap.data.startsWith('0x095ea7b3') && sel(ap.data, 0) === BigInt('0x' + addr(POOL)) && sel(ap.data, 1) === 1000n * E18, `first an approval of exactly the TAC going in, for the pool (${ap?.data?.slice(0, 10)}, ${sel(ap.data, 1) / E18} TAC)`);
      ok(lc(add.to) === POOL && add.data.startsWith('0xcc0025e4') && BigInt(add.value) === E18 / 10n, `then one call to the pool with the 0.1 ETH (${add?.data?.slice(0, 10)})`);
      const minLp = lpFor(E18 / 10n) * 995n / 1000n;
      ok(sel(add.data, 0) === 0n && sel(add.data, 1) === E18 / 10n && sel(add.data, 2) === 1000n * E18 && sel(add.data, 3) === minLp && sel(add.data, 4) === BigInt('0x' + addr(ACCT)),
        `it names the ETH and TAC, the least it accepts (0.5% under the ${Number(lpFor(E18 / 10n)) / 1e18 | 0} shares quoted) and the wallet that gets the shares`);
      ok(await until(page, () => document.querySelector('#fm-amt').value === '' && document.querySelector('#fm-tacamt').value === '' && document.querySelector('#fm-rcpt').hidden), 'the form is cleared after it goes in');
      ok(await until(page, () => document.querySelector('#chef').dataset.mood === 'up' || !!document.querySelector('#fx') || /In the farm/.test(document.body.textContent)), 'and the chef cheers');
      clean(r, 'a deposit with an approval');
      await shot(page, 'deposit-done');
      await r.browser.close();
    }
    {
      // already approved: one call and no approval
      const r = await openPage({ wallet: true, st: { allowance: 10n ** 30n } }), { page, st } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await page.fill('#fm-amt', '0.3');
      ok(await until(page, () => document.querySelector('#fm-tacamt').value === '3000' && document.querySelector('#fm-go').textContent === 'Add liquidity' && !document.querySelector('#fm-go').disabled), 'with the TAC already approved the form is ready');
      await page.press('#fm-amt', 'Enter');
      ok(await until(page, () => /Added\./.test(document.querySelector('#fm-status')?.textContent || ''), null, 25000), 'Enter in the field presses it');
      ok(st.sent.length === 1 && lc(st.sent[0].to) === POOL && st.sent[0].data.startsWith('0xcc0025e4') && BigInt(st.sent[0].value) === 3n * E18 / 10n, `one transaction, with no approval (${st.sent.length} sent)`);
      await r.browser.close();
    }
    {
      // the pool moves between the quote and the press: nothing is sent
      const r = await openPage({ wallet: true, st: { allowance: 10n ** 30n } }), { page, st } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await page.click('#farm-host .quick [data-q="0.1"]');
      await until(page, () => document.querySelector('#fm-go').textContent === 'Add liquidity' && !document.querySelector('#fm-go').disabled);
      st.lpScale = 0.9;                                                               // the pool now gives 10% fewer shares
      await page.click('#fm-go');
      ok(await until(page, () => /The price moved\. Nothing was sent/.test(document.querySelector('#fm-status')?.textContent || '')), 'a pool that moved against the quote is not sent into');
      ok(st.sent.length === 0, 'and nothing was sent');
      ok(await until(page, () => !document.querySelector('#fm-go').disabled && !document.querySelector('#fm-amt').disabled), 'the form is usable again');
      await r.browser.close();
    }
    {
      // the call fails on chain
      const r = await openPage({ wallet: true, st: { allowance: 10n ** 30n, revert: true } }), { page, st } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await page.click('#farm-host .quick [data-q="0.05"]');
      await until(page, () => document.querySelector('#fm-go').textContent === 'Add liquidity' && !document.querySelector('#fm-go').disabled);
      await page.click('#fm-go');
      ok(await until(page, () => /The transaction failed/.test(document.querySelector('#fm-status')?.textContent || ''), null, 25000), `a call that fails on chain says so (${(await text(page, '#fm-status')).slice(0, 80)})`);
      ok(st.sent.length === 1 && await until(page, () => !document.querySelector('#fm-go').disabled && !document.querySelector('#fm-amt').disabled), 'and the form comes back, ready to try again');
      await r.browser.close();
    }
  }

  // 5. A wallet's own liquidity, and what is left in the ended staking farm.
  if (runs('zap')) {
    {
      // ETH only: a wallet with no TAC starts here; one zap, then the shares to the wallet
      const r = await openPage({ wallet: true, st: { tac: 0n } }), { page, st } = r;
      ok(await until(page, () => document.querySelector('#fm-mode [data-fm="eth"]')?.getAttribute('aria-pressed') === 'true'), 'a wallet with no TAC starts on ETH only');
      ok(await page.evaluate(() => document.querySelector('#fm-tac').hidden && document.querySelector('#fm-buy').hidden), 'the TAC field and the buy-TAC warning are gone');
      await page.click('#farm-host .quick [data-q="0.1"]');
      ok(await until(page, () => /Goes in/.test(document.querySelector('#fm-rcpt')?.textContent || '') && !document.querySelector('#fm-go').disabled && document.querySelector('#fm-go').textContent === 'Add liquidity'), `the form quotes 0.1 ETH alone (${await text(page, '#fm-rcpt')})`);
      ok(/Two confirmations/.test(await text(page, '#fm-rcpt')) && /Network fee/.test(await text(page, '#fm-rcpt')), 'it says there are two confirmations and shows the fee');
      await shot(page, 'zap-quote');
      await page.click('#fm-go');
      ok(await until(page, () => /Added\./.test(document.querySelector('#fm-status')?.textContent || '') && /in your wallet/.test(document.querySelector('#fm-status')?.textContent || ''), null, 25000), `the zap goes through (${await text(page, '#fm-status')})`);
      const [zp, mv] = st.sent, shares = zapShares(E18 / 10n, R0);
      ok(st.sent.length === 2 && lc(zp.to) === FARM && zp.data.startsWith('0x8703a0d8') && BigInt(zp.value) === E18 / 10n, `first the zap with exactly the 0.1 ETH, no approval (${zp?.data?.slice(0, 10)})`);
      ok(sel(zp.data, 0) === 0n && sel(zp.data, 1) === shares * 995n / 1000n && sel(zp.data, 2) > BigInt(Math.floor(Date.now() / 1000)), `it names the least it accepts (0.5% under the ${shares} shares quoted) and a deadline`);
      ok(lc(mv.to) === FARM && mv.data.startsWith('0x2e1a7d4d') && sel(mv.data, 0) === shares && BigInt(mv.value || 0) === 0n, `then exactly the shares it minted move to the wallet (${mv?.data?.slice(0, 10)})`);
      ok(await until(page, () => document.querySelector('#fm-amt').value === '' && document.querySelector('#fm-rcpt').hidden), 'the form is cleared');
      clean(r, 'an ETH-only add');
      await r.browser.close();
    }
    {
      // the toggle: both ways, and the TAC does not fill in on the ETH-only side
      const r = await openPage({ wallet: true }), { page } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      ok(await page.evaluate(() => document.querySelector('#fm-mode [data-fm="eth"]').getAttribute('aria-pressed') === 'false' && !document.querySelector('#fm-tac').hidden), 'a wallet with TAC starts on ETH + TAC');
      await page.click('#fm-mode [data-fm="eth"]');
      await page.fill('#fm-amt', '0.2');
      ok(await until(page, () => /Goes in/.test(document.querySelector('#fm-rcpt')?.textContent || '') && document.querySelector('#fm-tac').hidden && document.querySelector('#fm-tacamt').value === ''), 'ETH only hides the TAC field and leaves it empty');
      await page.click('#fm-mode [data-fm="pair"]');
      ok(await until(page, () => !document.querySelector('#fm-tac').hidden && document.querySelector('#fm-tacamt').value === '2000' && document.querySelector('#fm-go').textContent === 'Add liquidity'), 'back to both coins, the TAC fills in at the pool\'s ratio again');
      await r.browser.close();
    }
    {
      // the price moves between the quote and the press: nothing is sent
      const r = await openPage({ wallet: true, st: { tac: 0n } }), { page, st } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await page.click('#farm-host .quick [data-q="0.1"]');
      await until(page, () => document.querySelector('#fm-go').textContent === 'Add liquidity' && !document.querySelector('#fm-go').disabled);
      st.zapScale = 0.9;
      await page.click('#fm-go');
      ok(await until(page, () => /price moved/.test(document.querySelector('#fm-status')?.textContent || '')), 'a price that moved against the quote says so');
      ok(st.sent.length === 0, `and sends nothing (${st.sent.length} sent)`);
      await r.browser.close();
    }
    {
      // the move to the wallet fails: the shares are said to be waiting in the old farm, and one press moves them
      const r = await openPage({ wallet: true, st: { tac: 0n, failUnstake: true } }), { page, st } = r;
      await until(page, () => /Enter an amount/.test(document.querySelector('#fm-go')?.textContent || ''));
      await page.click('#farm-host .quick [data-q="0.1"]');
      await until(page, () => document.querySelector('#fm-go').textContent === 'Add liquidity' && !document.querySelector('#fm-go').disabled);
      await page.click('#fm-go');
      ok(await until(page, () => /not in your wallet yet/.test(document.querySelector('#fm-status')?.textContent || ''), null, 25000), `a failed second step is told plainly (${await text(page, '#fm-status')})`);
      ok(st.sent.length === 1 && st.sent[0].data.startsWith('0x8703a0d8'), 'only the zap was sent');
      st.failUnstake = false;
      ok(await until(page, () => !!document.querySelector('#fm-unstake'), null, 20000), 'the old farm block offers Move shares to my wallet');
      await page.click('#fm-unstake');
      ok(await until(page, () => /Done\./.test(document.querySelector('#fm-pos-status')?.textContent || ''), null, 25000), 'one press moves them');
      ok(st.sent.length === 2 && st.sent[1].data.startsWith('0x2e1a7d4d') && sel(st.sent[1].data, 0) === zapShares(E18 / 10n, R0), 'with exactly the shares staked');
      await r.browser.close();
    }
  }
  if (runs('mine')) {
    const lp = 100n * E18;                                                            // 10% of the pool: 0.3 ETH + 3,000 TAC
    let come; const holdMine = new Promise((done) => { come = done; });
    const r = await openPage({ wallet: true, st: { lp, holdMine, mine: { daysCredited: 3, streak: 2, creditedWei: String(12n * E18) } } }), { page, st } = r;
    ok(await until(page, () => !document.querySelector('#fm-pos').hidden && /Your liquidity/.test(document.querySelector('#fm-pos')?.textContent || '')), 'a wallet holding shares sees its liquidity');
    const early = await page.evaluate(() => [...document.querySelectorAll('#fm-pos .kv')].find((d) => /Points earned/.test(d.textContent))?.textContent.replace(/\s+/g, ' ').trim());
    ok(early === 'Points earned—' && /TAC/.test(await text(page, '#fm-stats')), `and the pool's figures, while what it has been credited is still on its way (${early})`);
    come();
    ok(await until(page, () => /12(\.00)? TAC/.test([...document.querySelectorAll('#fm-pos .kv')].find((d) => /Points earned/.test(d.textContent))?.textContent || '')), 'which is there when it comes');
    const kv = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#fm-pos .kv')].map((d) => [d.querySelector('span').textContent, d.querySelector('b').textContent.replace(/\s+/g, ' ').trim()])));
    ok(/^0\.3(000)? ETH \+ 3,?000 TAC$/.test(kv['In the pool']), `in the pool: ${kv['In the pool']} (10% of 3 ETH and 30,000 TAC)`);
    ok(/about \$1,440/.test(kv.Worth) && /10\.00% of the pool/.test(kv.Worth), `worth: ${kv.Worth}`);
    ok(/about 25(\.00)? TAC a day/.test(kv.Earning), `earning: ${kv.Earning} (250 a day over $14,400, on $1,440)`);
    ok(kv['Time as a provider'] === '3 days credited · 2 in a row' && /^12(\.00)? TAC$/.test(kv['Points earned']), `days credited and points earned (${kv['Time as a provider']}; ${kv['Points earned']})`);
    ok(await page.evaluate(() => !document.querySelector('#fm-pos').textContent.includes('Old farm')), 'with nothing in the old farm it is not mentioned');
    await page.click('#fm-wd summary');
    ok(await until(page, () => /Withdraw all/.test(document.querySelector('#fm-exit')?.textContent || '') && !document.querySelector('#fm-exit').disabled), 'Withdraw opens on all of it');
    await page.click('#fm-pct [data-pct="25"]');
    ok(await until(page, () => document.querySelector('#fm-exit').textContent === 'Withdraw 25%' && /0\.075 ETH \+ 750 TAC/.test(document.querySelector('#fm-out-rcpt')?.textContent || '')), `25% shows what comes back: ${await text(page, '#fm-out-rcpt')}`);
    const road = await page.evaluate(() => window.__ownReads || []);
    ok(!st.named && road.some((u) => u.endsWith(`/s2/lp?address=${ACCT}`)), `what the wallet has been credited is asked for by the private route, and the service is never told the wallet (${st.named || 0} times)`);
    await shot(page, 'mine');
    await page.click('#fm-exit');
    ok(await until(page, () => /Withdrawn\./.test(document.querySelector('#fm-pos-status')?.textContent || ''), null, 25000), 'Withdraw sends');
    const wd = st.sent[0], shares = lp * 25n / 100n, eth = shares * R0 / SUPPLY, tac = shares * R1 / SUPPLY;
    ok(lc(wd.to) === POOL && wd.data.startsWith('0xe39b0eb5') && sel(wd.data, 0) === shares && sel(wd.data, 1) === eth * 995n / 1000n && sel(wd.data, 2) === tac * 995n / 1000n && sel(wd.data, 3) === BigInt('0x' + addr(ACCT)),
      `one call to the pool: 25% of the shares, the least of each coin (0.5% under), to the wallet (${wd?.data?.slice(0, 10)})`);
    clean(r, 'a wallet’s liquidity');
    await r.browser.close();

    {
      // what is still staked in the ended farm: shown, claimed, taken out
      const b = await openPage({ wallet: true, st: { staked: 50n * E18, earned: 3n * E18 } }), q = b.page, o = b.st;
      ok(await until(q, () => /Old farm/.test(document.querySelector('#fm-pos')?.textContent || '')), 'a wallet with a stake in the ended farm sees it, with no liquidity of its own');
      await q.waitForTimeout(500);
      ok(!(await q.evaluate(() => (window.__ownReads || []).some((u) => u.includes('/s2/lp')))), 'nothing is asked about what it was credited, which is shown only beside shares');
      ok(await q.evaluate(() => /staking farm has ended/.test(document.querySelector('#fm-pos').textContent) && !!document.querySelector('#fm-claim') && !!document.querySelector('#fm-oldexit')), 'it says the farm has ended, and offers Claim and Withdraw it all');
      await q.click('#fm-claim');
      ok(await until(q, () => /Claimed/.test(document.querySelector('#fm-pos-status')?.textContent || ''), null, 25000), 'Claim sends');
      ok(o.sent.length === 1 && lc(o.sent[0].to) === FARM && o.sent[0].data === '0x4e71d92d', `to the old farm's claim (${o.sent[0]?.data})`);
      await q.click('#fm-oldexit');
      ok(await until(q, () => /Withdrawn\./.test(document.querySelector('#fm-pos-status')?.textContent || ''), null, 25000), 'and Withdraw it all sends');
      const x = o.sent[1], paysEth = 50n * E18 * R0 / SUPPLY, paysTac = 50n * E18 * R1 / SUPPLY;
      ok(lc(x.to) === FARM && x.data.startsWith('0xbccbe38a') && sel(x.data, 0) === paysEth * 995n / 1000n && sel(x.data, 1) === paysTac * 995n / 1000n, `exit and remove, with the least of each coin 0.5% under what it pays (${x?.data?.slice(0, 10)})`);
      await b.browser.close();
    }
  }

  // 6. The layout, to a phone, and in the dark.
  if (runs('phone')) {
    for (const [name, viewport, scheme] of [['desktop', { width: 1280, height: 900 }, 'light'], ['tablet', { width: 820, height: 1100 }, 'light'], ['phone', { width: 390, height: 844 }, 'light'], ['phone-dark', { width: 390, height: 844 }, 'dark'], ['narrow', { width: 320, height: 640 }, 'light']]) {
      const r = await openPage({ viewport, scheme, wallet: name === 'phone' || name === 'narrow', st: { lp: name === 'phone' || name === 'narrow' ? 100n * E18 : 0n, allowance: 0n } }), { page } = r;
      await ready(page);
      if (name === 'phone' || name === 'narrow') {
        await until(page, () => !document.querySelector('#fm-pos').hidden);
        await page.click('#farm-host .quick [data-q="0.1"]');
        await until(page, () => /Goes in/.test(document.querySelector('#fm-rcpt')?.textContent || ''));
      }
      else if (name !== 'tablet') ok(await page.evaluate(() => { const bar = document.querySelector('.bn').getBoundingClientRect(); return document.querySelector('#fm-go').getBoundingClientRect().bottom <= (bar.height ? bar.top : innerHeight); }), `${name}: the whole form, down to its button, is on the first screen`);
      ok(await wide(page) <= 0, `${name} (${viewport.width}px): nothing is wider than the screen${name === 'phone' || name === 'narrow' ? ', with a position and a receipt open' : ''}`);
      ok(await page.evaluate(() => { const c = document.querySelector('.kitchen, #station'), b = c.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth + 0.5; }), `${name}: the card sits inside the screen`);
      ok(await page.evaluate(() => [...document.querySelectorAll('#fm-amt, #fm-tacamt, #fm-go')].every((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height >= 30; })), `${name}: the fields and the button are tall enough to press`);
      await shot(page, `page-${name}`);
      clean(r, name);
      await r.browser.close();
    }
  }
} catch (e) { fails++; console.log('FAIL   the run stopped: ' + (e?.stack || e)); }

server.close();
console.log(`\n${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
