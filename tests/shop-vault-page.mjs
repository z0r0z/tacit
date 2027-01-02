// A collection's vault (#habit/vault) on the real shop page in Chrome, with a stand-in node and wallet: what a visitor is shown, what each button sends and what it says, and what the page
// will not send. The node answers with what the live contracts held when tests/fixtures/shop-vault-2026-12-29.json was recorded; tests/shop-vault-fork.mjs does the same for real, on a fork.
//   [AT=1] node tests/shop-vault-page.mjs [part of a check's name, or several with | between]      (AT: how many at a time)
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import * as V from '../dapp/shop/vault-core.js';
import { HABIT, WNS, CARDS_V2_FROM_BLOCK } from '../dapp/shop/cards.js';
import { MULTICALL3 } from '../dapp/trade/batch.js';
import { makeVaultState } from '../worker/src/shop-vault-state.js';
import { SETS } from '../worker/src/shop-vault-activity.js';
import { NFT_ROUTE } from './lib/nft-route.mjs';

const E = V.E18, live = JSON.parse(readFileSync(new URL('./fixtures/shop-vault-2026-12-29.json', import.meta.url), 'utf8'), (k, v) => (typeof v === 'string' && /^-?\d+$/.test(v) ? BigInt(v) : v));
const base = live.done.find((d) => d.what === 'take one with ETH').S, VAULT = base.vault.address, POOL = base.pool.address, ME = '0x1111111111111111111111111111111111111111', OTHER = '0x' + '7'.repeat(40), GONE = '0x' + '9'.repeat(40);
const w32 = (n) => BigInt(n).toString(16).padStart(64, '0'), hex = (n) => '0x' + BigInt(n).toString(16), lower = (s) => String(s).toLowerCase(), sel = (d) => d.slice(0, 10), words = (d) => (d.slice(10).match(/.{64}/g) || []).map((x) => BigInt('0x' + x));
// one bar of a pool's record of its trades, packed as the contract packs it: five numbers of 24 bits with a shift each, over the time and under the count
const float = (v) => { const s = Math.max(0, v.toString(2).length - 24); return (BigInt(s) << 24n) | (v >> BigInt(s)); }, bar = (period, { ago, tac, n = 1 }) => BigInt(Math.floor((Date.now() / 1000 - ago) / period)) | [tac, tac, tac, tac, 1].reduce((x, v, i) => x | (float(BigInt(Math.round(v * 1e6)) * 10n ** 12n) << BigInt(32 * (i + 1))), 0n) | (BigInt(n) << 192n);
const up4 = (v) => ((v + 10n ** 14n - 1n) / 10n ** 14n) * 10n ** 14n, deep = (x) => structuredClone(x), wait = (ms) => new Promise((r) => setTimeout(r, ms));

// The chain: the vault, its pools, the TAC/ETH pool, who holds each nun, and one wallet's balances and permissions. What it does not know reverts.
function makeChain({ held = [11, 22, 33, 44, 55], mine = [101, 102, 103, 104, 105, 106, 107, 108], pools = [deep(base.pool)], supply = base.vault.supply, count = base.vault.held } = {}) {
  const chain = { vault: { supply, held: count }, pools, te: deep(base.te), holder: new Map([...held.map((i) => [i, VAULT]), ...mine.map((i) => [i, ME])]), bal: { [lower(VAULT)]: 0n, [lower(V.TAC)]: 5000n * E }, eth: 5n * E, lp: {}, allow: {}, all: {}, down: false, refuse: null, asked: [], route: [0n, 0n], saved: 0n, trades: null, logs: null, block: 30000000 };
  chain.S = () => ({ nft: HABIT, vault: { address: VAULT, ...chain.vault }, pool: V.pickPool(chain.pools), te: chain.te });
  chain.me = () => { const p = chain.S().pool?.address, a = (t, s) => chain.allow[lower(t) + lower(s)] || 0n; return { address: ME, shares: chain.bal[lower(VAULT)], tac: chain.bal[lower(V.TAC)], eth: chain.eth, lp: (p && chain.lp[lower(p)]) || 0n, allow: { sharesSeeder: a(VAULT, V.SEEDER), sharesPool: p ? a(VAULT, p) : 0n, tacSeeder: a(V.TAC, V.SEEDER), lpSeeder: p ? a(p, V.SEEDER) : 0n }, nfts: { vault: !!chain.all[lower(VAULT)], seeder: !!chain.all[lower(V.SEEDER)] } }; };
  const is = (d, like) => sel(d) === sel(like), addr = (d, i) => '0x' + d.slice(10 + 64 * i + 24, 10 + 64 * (i + 1));
  function read(to, d) {
    const t = lower(to), p = [...chain.pools, { ...chain.te, address: V.TAC_ETH }].find((x) => lower(x.address) === t), Z = V.ETH;
    if (p) { const i = V.poolCalls(Z).findIndex((c) => is(d, c.data)); if (i >= 0) return w32([p.r0, p.r1, p.supply, p.fee, p.lo, p.hi, 0n, p.plain === false ? 1n : 0n][i]); if (is(d, V.balanceData(Z))) return w32(lower(addr(d, 0)) === ME ? chain.lp[t] || 0n : 0n);
      if (is(d, V.tapeData(300)) && chain.trades) { const T = Number(words(d)[0]), l = [0n, ...chain.trades.filter((x, i, l) => (T > 300 ? i < l.length - 1 : x.ago < 76800)).map((x) => bar(T, x))]; return w32(32) + w32(l.length) + l.map(w32).join(''); } }
    if (t === lower(VAULT)) { if (is(d, V.vaultCalls(Z)[0].data)) return w32(chain.vault.supply); if (is(d, V.vaultCalls(Z)[1].data)) return w32(chain.vault.held); if (is(d, V.balanceData(Z)) && lower(addr(d, 0)) === lower(V.LISTER)) return w32(chain.saved); }
    if (t === lower(V.POOLS) && is(d, V.pairData(Z, Z))) { const l = chain.pools.filter((x) => !x.unlisted); return w32(32) + w32(l.length) + l.map((x) => w32(x.address)).join(''); }
    if (t === lower(V.LISTER) && is(d, V.routeData(Z))) return chain.route.map(w32).join('');
    if (t === lower(MULTICALL3) && is(d, V.ethBalanceData(Z))) return w32(chain.eth);
    if (t === lower(MULTICALL3) && d === '0x42cbb15c') return w32(chain.block);
    if (is(d, V.ownerData(1n)) && t === lower(HABIT)) return w32(chain.holder.get(Number(words(d)[0])) || OTHER);
    if (is(d, V.allowedAllData(Z, Z))) return w32(t === lower(HABIT) && chain.all[lower(addr(d, 1))] ? 1 : 0);
    if (is(d, V.balanceData(Z))) return t === lower(HABIT) ? w32([...chain.holder.values()].filter((x) => lower(x) === lower(addr(d, 0))).length) : w32(lower(addr(d, 0)) === ME ? chain.bal[t] || 0n : 0n);
    if (is(d, V.allowanceData(Z, Z))) return w32(chain.allow[t + lower(addr(d, 1))] || 0n);
    return null;
  }
  function batch(data) {
    const h = data.slice(10), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * (i + 1)))), n = at(1); let head = '', tail = '', off = n * 32;
    for (let i = 0; i < n; i++) { const e = 2 + at(2 + i) / 32, r = read('0x' + h.slice(64 * e + 24, 64 * e + 64), '0x' + h.slice(64 * (e + 4), 64 * (e + 4) + at(e + 3) * 2)), one = r ? w32(1) + w32(64) + w32(r.length / 2) + r : w32(0) + w32(64) + w32(0); head += w32(off); tail += one; off += one.length / 2; }
    return '0x' + w32(32) + w32(n) + head + tail;
  }
  chain.answer = (method, [p] = []) => {
    if (chain.down) throw Object.assign(new Error('busy'), { code: -32000 });
    if (method === 'eth_blockNumber') return hex(CARDS_V2_FROM_BLOCK + 1000);
    if (method === 'eth_chainId') return '0x1';
    if (method === 'eth_getBalance') return hex(chain.eth);
    if (method === 'eth_getCode') return '0x';
    if (method === 'eth_getTransactionReceipt') return { status: '0x1', transactionHash: p, blockNumber: hex(CARDS_V2_FROM_BLOCK + 1000), logs: [] };
    if (method === 'eth_getLogs') return p.topics?.[0] === V.SWAPPED ? (chain.logs || []).filter((l) => BigInt(l.blockNumber) >= BigInt(p.fromBlock) && BigInt(l.blockNumber) <= BigInt(p.toBlock)) : [];
    if (method === 'eth_call' && p.from && [V.SEEDER, V.ZROUTER, VAULT, ...chain.pools.map((x) => x.address)].some((x) => lower(x) === lower(p.to)) && p.data.length > 200) { chain.asked.push(p); if (chain.refuse) throw Object.assign(new Error('execution reverted'), { code: 3, data: chain.refuse }); return '0x'; }     // what is about to be sent, tried first
    if (method === 'eth_call' && lower(p.to) === lower(MULTICALL3) && !is(p.data, V.ethBalanceData(V.ETH))) return batch(p.data);
    if (method === 'eth_call' && is(p.data || '0x', V.noncesData(V.ETH))) return '0x' + w32(0);
    if (method === 'eth_call' && p.data === V.NAME) return '0x' + w32(32) + w32(5) + Buffer.from('Token').toString('hex').padEnd(64, '0');
    const r = method === 'eth_call' && read(p.to, p.data || '0x'); if (!r) throw Object.assign(new Error('execution reverted'), { code: 3, data: '0x' }); return '0x' + r;
  };
  // the part of a sent call the page reads back: a permission given, a nun moved
  chain.take = (t) => {
    const d = t.data, to = lower(t.to), move = (ids, who) => { for (const i of ids) chain.holder.set(Number(i), who); }, at = (w, i) => { const k = Number(w[i] / 32n); return w.slice(k + 1, k + 1 + Number(w[k])); }, w = words(d);
    if (is(d, V.approveData(V.ETH, 1n))) chain.allow[to + lower(addr(d, 0))] = w[1]; else if (is(d, V.approveAllData(V.ETH))) chain.all[lower(addr(d, 0))] = true;
    else if (is(d, V.depositData([1n], V.ETH))) { const ids = at(w, 0), s = V.sharesFor(chain.vault, ids.length); move(ids, VAULT); chain.bal[lower(VAULT)] += s; chain.vault = { supply: chain.vault.supply + s, held: chain.vault.held + BigInt(ids.length) }; }
    else if (is(d, V.buyData({ nft: V.ETH, pool: V.ETH, minShares: 0n, to: V.ETH, deadline: 0n }))) move(at(w, 6), ME);
  };
  return chain;
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
const inMode = (p, what) => p.page.waitForSelector(`#vt-do-trade[aria-current="${what !== 'nft'}"]`, { timeout: 10000 });
async function open(chain, { plain = false, connected = true, batch = false, index = true, width = 1280, wallet = true, signs = null, at = '', lag = 0, early = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' }), page = (await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://localhost' }), await ctx.newPage()), errors = [], sent = [], batches = [], asked = [], byRoute = [], named = [], W = { refuse: null };
  page.on('pageerror', (e) => errors.push(String(e)));
  page.setDefaultTimeout(10000);
  const no = (m, code) => Object.assign(new Error(m), { code }), one = (t) => { if (W.refuse?.(t)) throw no('User rejected the request.', 4001); sent.push(t); chain.take(t); return '0x' + w32(0xabc000 + sent.length); };
  await ctx.exposeFunction('__wallet', async (method, params) => {
    try {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return { ok: [ME] };
      if (method === 'wallet_getCapabilities' && batch) return { ok: { '0x1': { atomic: { status: 'supported' } } } };
      if (method === 'wallet_sendCalls' && batch) { if (W.refuse?.(params[0])) throw no('User rejected the request.', 4001); batches.push(params[0]); for (const c of params[0].calls) chain.take(c); return { ok: { id: '0xba7c4' } }; }
      if (method === 'wallet_getCallsStatus' && batch) return { ok: { status: 200, receipts: [{ status: '0x1', transactionHash: '0x' + w32(0xbad), blockNumber: '0x1', logs: [] }] } };
      if (method === 'eth_sendTransaction') { if (W.hold) await W.hold; return { ok: one(params[0]) }; }
      if (method === 'eth_signTypedData_v4' && signs) { if (signs === 'no') throw no('User rejected the request.', 4001); asked.push(JSON.parse(params[1])); return { ok: '0x' + '11'.repeat(32) + '22'.repeat(32) + '1b' }; }
      if (/^(wallet_|personal_|eth_sign)/.test(method)) throw no('unsupported', 4200);
      return { ok: chain.answer(method, params) };
    } catch (e) { return { no: e.message, code: e.code || -32000 }; }
  });
  if (wallet) await ctx.addInitScript(() => { window.ethereum = { isStub: true, on() {}, removeListener() {}, request: async ({ method, params }) => { const r = await window.__wallet(method, params); if ('ok' in r) return r.ok; throw Object.assign(new Error(r.no), { code: r.code }); } }; });
  // our API's list of what an address holds: a vault's is asked for in the open, the visitor's own by the private route alone
  const listed = (who) => JSON.stringify({ ok: true, cards: [...chain.holder].filter(([, o]) => lower(o) === lower(who)).map(([i]) => ({ collection: HABIT, tokenId: String(i) })).concat(index === 'stale' ? [{ collection: HABIT, tokenId: '999' }] : []) });
  await ctx.exposeFunction('__nft', (u) => { const url = new URL(u); byRoute.push(url.pathname + url.search); return url.pathname === '/nft/holdings' && index ? listed(url.searchParams.get('owner')) : null; });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url()), headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
    if (url.host !== 'localhost') {
      let q = null; try { q = JSON.parse(req.postData() || 'null'); } catch { /* not a node's */ }
      if (q && [q].flat()[0]?.method) { if (lag) await new Promise((done) => setTimeout(done, lag)); const r = ({ id, method, params }) => { try { return { jsonrpc: '2.0', id, result: chain.answer(method, params) }; } catch (e) { return { jsonrpc: '2.0', id, error: { code: e.code || -32000, message: e.message, ...(e.data ? { data: e.data } : {}) } }; } }; return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify(Array.isArray(q) ? q.map(r) : r(q)) }); }
      if (url.pathname === '/shop/vault/activity' && chain.acts) return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify({ ok: true, to: 1, rows: chain.acts }) });
      if (url.pathname === '/shop/vaults' && chain.kept) return route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify({ ok: true, ...chain.kept }) });
      if (/^\/(nft|profile)\//.test(url.pathname) && (url.search + (req.postData() || '')).toLowerCase().includes(ME.slice(2))) named.push(url.pathname + url.search);
      if (url.pathname === '/nft/holdings' && index) return route.fulfill({ contentType: 'application/json', headers, body: listed(url.searchParams.get('owner')) });
      return route.fulfill({ status: req.method() === 'OPTIONS' ? 204 : 404, headers });
    }
    if (url.pathname === '/private-route.js' && !url.search.endsWith('real')) return route.fulfill({ contentType: 'text/javascript', body: NFT_ROUTE });
    const file = resolve('dapp', '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
    return file.startsWith(resolve('dapp') + '/') && existsSync(file) ? route.fulfill({ path: file }) : route.abort();
  });
  await page.goto(`http://localhost/shop/#habit/vault${at}`, { waitUntil: 'domcontentloaded' });
  const txt = async (s) => (await page.evaluate((x) => [...document.querySelectorAll(x)].map((e) => e.innerText).join(' | '), s)).replace(/\s+/g, ' ').trim(), is = (words, s = '.vt') => page.waitForFunction(([t, x]) => (document.querySelector(x)?.innerText || '').replace(/\s+/g, ' ').includes(t), [words, s], { timeout: 30000, polling: 60 }).catch(async () => { throw new Error(`never said "${words}" in ${s}: ${(await txt(s)).slice(0, 700)}`); });
  const go = () => page.click('#vt-go'), press = async (id) => { for (const x of await ways(page, id)) await page.click(`#vt-${x}`); }, pick = (id) => page.click(`[data-vt-id="${id}"]`), type = async (key, v) => { await page.fill(`#vt-${key}`, v); await page.waitForTimeout(40); }, off = () => page.isDisabled('#vt-go');
  const note = async () => { await page.waitForFunction(() => { const n = document.querySelector('#cnote')?.innerText || ''; return n && !/^(Confirm|Sent\. Waiting|Checking|Sign in your wallet)/.test(n); }, null, { timeout: 20000, polling: 60 }).catch(async () => { throw new Error(`no answer: ${await txt('.vt-end')}`); }); await page.waitForTimeout(80); return txt('#cnote'); };
  // (by the page's own button where that is what it says, otherwise by the one at the top: an NFT can be picked before there is a wallet)
  const linked = () => page.waitForFunction(() => !/^Connect/.test(document.querySelector('#wallet-label')?.textContent || 'Connect') && !/Connect a wallet/.test(document.querySelector('#vt-go')?.textContent || 'Connect a wallet'), null, { timeout: 12000 });
  const connect = async () => { if (/Connect a wallet/.test(await txt('#vt-go'))) await go(); else await page.click('#wallet-chip'); const b = page.locator('.bsheet button, .bm-modal button', { hasText: /browser wallet|injected|metamask|detected/i }).first(); await Promise.race([b.waitFor({ timeout: 12000 }).then(() => b.click()), linked()]).catch(() => {}); await linked(); };
  if (early) await early(page);
  await page.waitForFunction(() => [...document.querySelectorAll('.vt:not(.wait) .vt-steps button, .vt [data-vt-again]')].some((e) => e.offsetParent), null, { timeout: 30000, polling: 30 });
  // (the page opens on depositing; these checks start from getting one unless one asks for the page as it opens)
  if (!plain && !at && await page.locator('#vt-do-out').isVisible()) await page.click('#vt-do-out');
  if (!plain && !at && await page.locator('.vt.bare').count()) await page.click('#vt-do-in');      // (nothing to get from an empty vault, so no button there)
  if (connected) await connect();
  return { page, ctx, errors, sent, batches, asked, byRoute, W, txt, is, go, press, pick, type, off, note, connect, close: async () => { await ctx.close(); assert.deepEqual(errors, []); assert.deepEqual(named, [], 'asked for the visitor by name, in the open'); } };
}
// what was sent is the plan's own calls, but for the deadline, which is about half an hour from now
function sentIs(got, plan, last) {
  assert.equal(plan.error, undefined); assert.equal(got.length, plan.calls.length, 'as many requests as the plan has');
  plan.calls.forEach((c, i) => {
    assert.equal(lower(got[i].to), lower(c.to)); assert.equal(BigInt(got[i].value || 0), c.value || 0n);
    const x = words(got[i].data), y = words(c.data), n = i === plan.calls.length - 1 ? last : null; assert.equal(sel(got[i].data), sel(c.data)); assert.equal(x.length, y.length);
    x.forEach((v, k) => (k === n ? assert.ok(v > BigInt(Math.floor(Date.now() / 1000) + 1700) && v < BigInt(Math.floor(Date.now() / 1000) + 1900), 'the deadline') : assert.equal(v, y[k], `call ${i}, word ${k}`)));
  });
}
// The cards choose the task, and Buy or Sell is asked only for the token: a check says which of the four it wants, and this is the way there from wherever the page is.
async function ways(page, id) {
  const on = (await page.locator('.vt-steps [aria-current="true"]').getAttribute('id').catch(() => '')) || '', sells = on === 'vt-do-in' || await page.locator('#vt-mode-sell[aria-pressed="true"]').count() > 0, sell = await page.locator('#vt-do-earn').count() ? ['do-in', 'get-tac'] : ['do-in'];
  if (id === 'mode-pool') return [await page.locator('#vt-do-earn').count() ? 'do-earn' : 'do-trade'];
  if (id === 'what-nft') return sells ? sell : ['do-out'];
  if (id === 'what-token') return sells ? ['do-trade', 'mode-sell', 'get-tac'] : ['do-trade'];
  if (on === 'vt-do-trade') return [id];
  return id === 'mode-sell' ? sell : id === 'mode-buy' ? ['do-out'] : [id];
}
const near = (v, dp) => V.text(v + 5n * 10n ** BigInt(17 - dp), dp), pressed = async (p, ...ids) => { for (const id of ids) { const card = !await p.page.locator(`#vt-${id}`).count() && { 'mode-buy': 'out', 'mode-sell': 'in', 'mode-pool': await p.page.locator('#vt-do-earn').count() ? 'earn' : 'trade' }[id]; assert.equal(await p.page.getAttribute(card ? `#vt-do-${card}` : `#vt-${id}`, card ? 'aria-current' : 'aria-pressed'), 'true', id); } };
const checks = {
  async 'activity is the API’s own record, a line for each transaction, and nothing when it does not answer'() {
    const c = makeChain({}), tx = (n) => '0x' + String(n).padStart(64, '0'), ts = Math.floor(Date.now() / 1000) - 7200;
    c.acts = [{ tx: tx(1), ts, block: 2, out: ['7'], buy: [String(21n * E / 20n), String(98n * E)] }, ...Array.from({ length: 9 }, (_, i) => ({ tx: tx(i + 2), ts, block: 1, sell: [String(E / 2n), String(40n * E)] }))];
    const p = await open(c, { connected: false }); await p.is('#7 bought 2 h ago 98 TAC', '.vt-log'); assert.equal(await p.page.locator('.vt-log li').count(), 8); assert.equal(await p.page.locator('.vt-log li a.vt-pic').count(), 1); assert.match(await p.txt('.vt-log'), /2 h ago/);
    await p.page.click('[data-vt-acts]'); assert.equal(await p.page.locator('.vt-log li').count(), 10);
    // the shop's Activity tab has the same lines, each a way to that vault
    await p.page.click('[data-pane="activity"]'); await p.is('#7 bought', '.afeed'); await p.page.click('[data-feed="vault"]'); assert.equal(await p.page.locator('.afeed li a.fe.vault[href="#habit/vault"]').count(), 10);
    await p.close();
    const q = await open(makeChain({}), { connected: false }); await q.page.waitForTimeout(1500); assert.equal(await q.txt('.vt-log'), ''); await q.close();
  },
  async 'how it works is told in this vault’s own figures, each step opens its task, and the bar fills as the fees come in'() {
    const v = { supply: 9n * E, held: 10n }, due = V.toSell(v);
    for (const [saved, now, said] of [[0n, '0', /^Next TAC buyback Every nun taken out adds to it\.$/], [due / 4n + 1n, '25', /^Next TAC buyback 25% Every nun/], [due - 1n, '99', /^Next TAC buyback \d+(\.\d+)?% Every nun/], [due, '100', /^Next TAC buyback 100% A nun goes on sale next, and the ETH buys TAC\.$/]]) {
      const c = makeChain({ supply: v.supply, count: v.held }); c.saved = saved; const p = await open(c, { connected: false }), bar1 = p.page.locator('.vt-bar'); assert.equal(await bar1.getAttribute('aria-valuenow'), now); assert.match(await p.txt('.vt-goal'), said); assert.equal(await p.page.locator('.vt-goal svg.tk').count(), 1, 'the TAC mark at its end');
      const full = await bar1.evaluate((e) => (e.firstElementChild?.getBoundingClientRect().width || 0) / e.clientWidth); assert.ok(Math.abs(full - Number(saved) / Number(due)) < 0.02, `${full} of the bar`);
      if (!saved) { const t = await p.txt('.vt-steps'), { buy, sell } = V.oneFor(c.S()); assert.ok(buy && sell); for (const x of [`Deposit a nun Get vHABIT`, `Get a nun ${V.sayPrice(buy)} TAC`, `Trade vHABIT ${V.sayPrice(V.priceOf(c.S().pool))} TAC each`, 'Earn fees 1% of each trade']) assert.ok(t.includes(x), `${x} in ${t}`); assert.equal(await p.page.isVisible('.vt-foot ul'), false, 'the rest is folded away'); await p.page.click('.vt-foot summary'); assert.match(await p.txt('.vt-foot'), /4% goes to everyone who holds vHABIT.*1% is saved\. Once it adds up to a whole nun, that one is sold and the ETH buys TAC\./); assert.match(await p.txt('.vt-foot'), /1 vHABIT is 1\.111 nuns now/); await p.press('do-in'); await inMode(p, 'nft'); await pressed(p, 'mode-sell', 'get-token'); assert.ok((await p.txt('.vt-top')).includes(`${V.text(V.sharesFor(v, 1))} vHABIT for each`)); await p.press('do-trade'); await inMode(p, 'token'); await pressed(p, 'mode-buy'); await p.press('do-out'); await inMode(p, 'nft'); await pressed(p, 'mode-buy'); assert.equal(p.sent.length, 0); }
      await p.close();
    }
    const c = makeChain({ pools: [] }), p = await open(c, { connected: false }); await p.is('No pool yet', '.vt-steps'); assert.equal(await p.page.isVisible('.vt-px'), false, 'no pool, no price'); await p.press('do-trade'); await pressed(p, 'mode-pool'); await p.close();
  },
  async 'the price and its chart are the pool’s own trades: the change over a day, a day or a week, and the bar under the pointer'() {
    const c = makeChain(), H = 3600; c.trades = [{ ago: 120 * H, tac: 70 }, { ago: 50 * H, tac: 80, n: 3 }, { ago: 15 * H, tac: 90 }, { ago: 3 * H, tac: 95, n: 2 }]; const p = await open(c, { connected: false }), now = Number(V.priceOf(c.S().pool)) / 1e18, by = now / 80 - 1; await p.page.waitForSelector('.vt-chart svg polyline.line');
    await p.is('past day', '.vt-tick'); assert.ok((await p.txt('.vt-tick')).includes(`${by > 0 ? '▲' : '▼'} ${V.percent(Math.abs(by))} past day`), await p.txt('.vt-tick')); assert.equal(await p.txt('.vt-tick .seg'), '1D 1W'); await pressed(p, 'range-7'); assert.match(await p.page.getAttribute('.vt-chart svg', 'aria-label'), /^The price of 1 vHABIT in TAC/);
    // a smooth line through the trades, which never passes above or below the two prices it joins
    const curve = await p.page.evaluate(async () => { const { smooth } = await import('/trade/chart.js'); const y = smooth(['0,100', '10,100', '20,40', '80,30', '90,90']).map((s) => s.split(',').map(Number)); return { n: y.length, out: y.filter(([x, v]) => (x <= 10 ? v !== 100 : x <= 20 ? v < 40 || v > 100 : x <= 80 ? v < 30 || v > 40 : v < 30 || v > 90)).length, drawn: document.querySelector('.vt-chart svg polyline.line').getAttribute('points').split(' ').length }; });
    assert.equal(curve.out, 0, 'the curve overshoots'); assert.ok(curve.n === 65 && curve.drawn > 30, JSON.stringify(curve));
    assert.match(await p.txt('.vt-at .vt-stats'), /^7 trades this week, from [\d.]+ to [\d.]+ TAC$/);
    const line = () => p.page.evaluate(() => document.querySelector('.vt-chart svg polyline.line').getAttribute('points')), week = await line(); await p.press('range-1'); await pressed(p, 'range-1'); assert.notEqual(await line(), week);
    await p.page.locator('.vt-chart svg').scrollIntoViewIfNeeded(); const box = await p.page.locator('.vt-chart svg').boundingBox(), seen = new Set(); for (let i = 1; i < 250; i++) { await p.page.mouse.move(box.x + (box.width * i) / 250, box.y + box.height / 2); const t = (await p.txt('.vt-tick')).match(/^1 vHABIT ([\d.]+) TAC.*?(?:, (\d+) trades?)?(?: 1D.*)?$/); if (t) seen.add(t[1]).add(t[2] && `${t[1]} ${t[2]}`); }
    for (const x of ['80', '90', '90 1', '95', '95 2']) assert.ok(seen.has(x), `${x} under the pointer: ${[...seen]}`); await p.page.mouse.move(2, 2); await p.is('past day', '.vt-tick'); await p.close();
    // the record has the average a trade was made at; the chart has the price it left: after a big sale a small buy is a rise, and it shows by itself soon after it is made
    const g = makeChain(), k = g.pools[0], sh = () => (k.first ? 'r0' : 'r1'), q0 = () => (k.first ? 'r1' : 'r0'), px = () => Number(V.priceOf(k)) / 1e18, said = []; g.trades = []; g.logs = [];
    const deal = (buy, part, ago) => { const inn = k[buy ? q0() : sh()] / part, net = (inn * (1000000n - k.fee)) / 1000000n, a = buy ? q0() : sh(), b = buy ? sh() : q0(), out = (k[b] * net) / (k[a] + net), was = px(); k[a] += net; k[b] -= out; g.block++;
      g.trades.push({ ago, tac: buy ? Number(inn) / Number(out) : Number(out) / Number(inn) }); g.logs.push({ blockNumber: hex(g.block), logIndex: '0x1', blockTimestamp: hex(Math.floor(Date.now() / 1000 - ago)), topics: [V.SWAPPED, '0x' + w32(buy ? V.TAC : VAULT)], data: '0x' + w32(inn) + w32(out) }); said.push([was, px()]); };
    deal(false, 10n, 9 * H); deal(true, 200n, 5 * H); const u = await open(g, { connected: false }), ends = () => u.page.evaluate(() => { const l = document.querySelector('.vt-chart svg polyline.line').getAttribute('points').split(' ').map((x) => Number(x.split(',')[1])); return { low: Math.max(...l), last: l.at(-1), n: l.length }; });
    assert.ok(g.trades[1].tac < g.trades[0].tac && said[1][1] > said[0][1], 'the buy reads lower than the sale on record, and raised the price');
    await u.page.waitForFunction((v) => Math.abs(Number(/from ([\d.]+)/.exec(document.querySelector('.vt-stats')?.textContent || '')?.[1]) / v - 1) < 0.002, said[0][1], { timeout: 15000 }); const e = await ends(); assert.ok(e.last < e.low - 1, `the line ends above its lowest: ${JSON.stringify(e)}`);
    deal(true, 20n, 1); await u.page.waitForFunction(() => /3 trades/.test(document.querySelector('.vt-stats')?.textContent || ''), null, { timeout: 25000 }); const e2 = await ends(); assert.ok(e2.low - e2.last > e.low - e.last, `a new buy lifts the end of the line: ${JSON.stringify([e, e2])}`); await u.close();
    // a pool opened an hour ago has one range, and no day to compare with; one whose record cannot be read has a price, and no chart
    const d = makeChain(); d.trades = [{ ago: H, tac: 90 }]; const q = await open(d, { connected: false }); await q.page.waitForSelector('.vt-chart svg polyline.line'); assert.equal(await q.page.locator('.vt-tick .seg').count(), 0); assert.doesNotMatch(await q.txt('.vt-tick'), /past day/); await q.close();
    const f = makeChain(), r = await open(f, { connected: false }); await r.is('TAC', '.vt-tick'); await r.is('In the vault'); assert.equal(await r.page.locator('.vt-chart svg').count(), 0); await r.close();
  },
  async 'the pool and the token are named by address, to be copied whole; a pool too thin for one nun puts no price on the tabs'() {
    const c = makeChain({ pools: [{ ...deep(base.pool), r0: base.pool.r0 / 10n, r1: base.pool.r1 / 10n, supply: base.pool.supply / 10n }] }), p = await open(c, { connected: false }), S = c.S(), cut = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`, at = await p.txt('.vt-at'); assert.ok(at.includes(`Pool ${cut(POOL)}`) && at.includes(`vHABIT ${cut(VAULT)}`), at);
    assert.ok(at.includes(`${V.text(S.pool.r0, 2)} vHABIT and ${V.text(S.pool.r1, S.pool.r1 >= 100n * E ? 0 : 2)} TAC inside`), at); assert.doesNotMatch(await p.txt('.vt-end'), /Each/); await p.page.bringToFront();
    for (const [key, a] of [['pool', POOL], ['token', VAULT]]) { await p.press(`copy-${key}`); await p.page.waitForSelector(`#vt-copy-${key}[aria-label="Copied"]`); assert.equal(lower(await p.page.evaluate(() => navigator.clipboard.readText())), lower(a)); } await p.page.waitForSelector('#vt-copy-token[aria-label^="Copy"]'); await p.close();
  },
  async 'what is inside is on show beside every task, some at first and the rest a press away; a press on one goes to buying it'() {
    const held = Array.from({ length: 20 }, (_, i) => 200 + i), c = makeChain({ held, supply: 20n * E, count: 20n }), p = await open(c); assert.equal(await p.txt('.vt-in'), '', 'they are the shelf itself while one is bought'); assert.equal(await p.page.locator('.vt-shelf .card').count(), 15); await p.page.click('.vt-shelf .cmore button'); assert.equal(await p.page.locator('.vt-shelf .card').count(), 20);
    await p.press('mode-sell'); await p.is('In the vault 20', '.vt-in'); assert.equal(await p.page.locator('.vt-in .card').count(), 10); await p.page.click('.vt-in .cmore button'); assert.equal(await p.page.locator('.vt-in .card').count(), 20); assert.equal(await p.page.locator('.vt-shelf .card').count(), 8, 'the wallet’s own above');
    await p.page.click('.vt-in [data-vt-take="213"]'); await inMode(p, 'nft'); await pressed(p, 'mode-buy'); assert.equal(await p.page.getAttribute('[data-vt-id="213"]', 'aria-pressed'), 'true'); await p.press('fold'); assert.match(await p.txt('.vt-end'), /You get #213/); assert.equal(await p.txt('.vt-in'), ''); assert.equal(p.sent.length, 0); await p.close();
  },
  async 'a visitor sees what one costs and what one sells for, and is asked for nothing'() {
    const c = makeChain(), p = await open(c, { connected: false }); await p.is('In the vault'); assert.equal(await p.page.isVisible('.privsw'), false, 'nothing here is paid privately'); const S = c.S(), buy = V.planTake(S, { ...c.me(), shares: 0n }, { ids: [1n], pay: 'eth', slip: 0, deadline: 0n }), sell = V.planPut(S, c.me(), { ids: [1n], sell: true, slip: 0 }), sellEth = V.planPut(S, c.me(), { ids: [1n], sell: true, pay: 'eth', slip: 0 });
    await p.is(`Each, fees included ${near(buy.eth, 4)} ETH`, '.vt-end'); await p.press('do-in'); await p.press('get-tac'); await p.is(`Each, after fees ${V.sayPrice(sell.tac)} TAC`, '.vt-end'); await p.press('get-eth'); await p.is(`Each, after fees ${near(sellEth.eth, 4)} ETH`, '.vt-end'); await p.press('do-out'); assert.ok((await p.txt('.vt-tick')).startsWith(`1 vHABIT ${near(V.priceOf(S.pool), 2)} TAC`), await p.txt('.vt-tick')); await pressed(p, 'mode-buy');
    assert.equal(await p.txt('#vt-go'), 'Pick a nun', 'picked before a wallet is asked for'); await p.pick(33); await p.is('You pay'); await p.press('fold'); assert.match(await p.txt('.vt-end'), /You get #33/); assert.match(await p.txt('#vt-go'), /Connect a wallet/); await p.press('mode-sell'); await p.is('Deposit your nuns.'); assert.doesNotMatch(await p.txt('.vt-end'), /Pick a nun/); assert.equal(p.sent.length, 0); await p.close();
  },
  async 'nothing picked: the button picks one, and a press on its picture lets it go; a pool with less than a whole nun says so at once, and offers the token'() {
    const c = makeChain(), p = await open(c); assert.equal(await p.txt('#vt-go'), 'Pick a nun'); assert.equal(await p.page.locator('.vt-got').count(), 0); await p.go(); await p.is('Buy 1 nun'); assert.equal(await p.page.getAttribute('[data-vt-id="11"]', 'aria-pressed'), 'true');
    await p.page.click('[data-vt-step="1"]'); await p.is('Buy 2 nuns'); assert.equal(await p.page.locator('.vt-got button').count(), 2); await p.press('drop11'); await p.is('Buy 1 nun'); await p.press('fold'); assert.match(await p.txt('.vt-end'), /You get #22/); await p.press('drop22'); await p.is('Pick a nun'); assert.equal(p.sent.length, 0); await p.close();
    const thin = { ...deep(base.pool), address: V.VAULTS.habit.pool, r0: (9n * E) / 10n, r1: 100n * E, supply: base.pool.supply / 60n }, d = makeChain({ pools: [thin] }), q = await open(d, { connected: false, plain: true }); await q.page.waitForSelector('#vt-do-in[aria-current="true"]'); await q.page.click('#vt-do-out'); await q.is('The pool holds less than a whole nun right now.'); assert.equal(await q.txt('#vt-go'), 'Connect a wallet');
    await q.connect(); await q.is('Buy vHABIT instead'); await q.pick(33); await q.is('Buy vHABIT instead'); await q.go(); await inMode(q, 'token'); await pressed(q, 'mode-buy'); await q.is('Enter an amount', '#vt-go'); assert.equal(q.sent.length, 0);
    await q.press('mode-sell'); await q.press('what-nft'); await q.pick(101); await q.is('Deposit it for vHABIT, and sell when the pool is bigger.'); assert.equal(await q.txt('#vt-go'), 'Take vHABIT instead'); await q.go(); await inMode(q, 'nft'); await pressed(q, 'mode-sell', 'get-token'); await q.is('Deposit 1 nun'); assert.equal(q.sent.length, 0);
    d.bal[lower(VAULT)] = 2n * E; const r = await open(d); await r.is('Pick a nun', '#vt-go'); assert.equal(await r.txt('#vt-go'), 'Pick a nun', 'enough of one’s own needs no pool'); await r.close(); await q.close();
  },
  async 'a few wei of the token are not offered, and cost no approval when an NFT is taken out'() {
    for (const [held, offered] of [[3n, 0], [E / 2n, 1]]) {
      const c = makeChain(); c.bal[lower(VAULT)] = held; const p = await open(c); await p.pick(33); await p.is('Buy 1 nun', '#vt-go'); await (offered ? p.page.waitForSelector('#vt-own') : wait(500));      // (once the wallet has been read)
      assert.equal(await p.page.locator('#vt-own').count(), offered); assert.equal((await p.txt('.vt-form')).includes('first'), offered === 1);
      await p.go(); await p.is('is yours'); assert.equal(p.sent.flat().length, 1 + offered, `${held} held`); await p.close();
    }
  },
  async 'buying one with ETH is one transaction, priced as shown, and it is yours after'() {
    const c = makeChain(), p = await open(c); await p.pick(22); await p.is('Buy 1 nun'); const plan = V.planTake(c.S(), c.me(), { ids: [22n], pay: 'eth', slip: 10, deadline: 0n }), said = await p.txt('.vt-end'); assert.ok(said.includes(V.text(plan.eth, 5)), said); assert.match(said, /Fees and price move 5% vault, [\d.]+% trading/);
    await p.go(); assert.match(await p.note(), /^#22 is yours\./); sentIs(p.sent, plan, 9); assert.equal(c.asked.length, 1, 'tried first'); await p.close();
  },
  async 'the shelf offers the vault beside its listings, a price only from a pool deep enough, and a link that picks the holder’s NFT for it'() {
    const c = makeChain(), p = await open(c, { at: '/sell/102' }); await p.page.waitForSelector('#vt-drop102', { timeout: 25000 });
    await p.page.evaluate(() => { location.hash = '#habit'; }); await p.is('inside', '.vl-bar'); const bar = await p.txt('.vl-bar'); const one = V.oneFor(c.S()); assert.ok(bar.includes(`Get one for ${V.sayPrice(one.buy)} TAC`) && bar.includes("Deposit one"), bar);
    await p.page.evaluate(() => { location.hash = '#habit/103'; }); await p.page.waitForSelector('#cmodal .vl-now a', { timeout: 15000 }); assert.match(await p.txt('#cmodal .vl-now'), /Deposit it in the vault or sell it there for/);
    await p.page.click('#cmodal .vl-now a'); await p.page.waitForSelector('#vt-drop103', { timeout: 25000 }); assert.equal(await p.page.isVisible('#cmodal'), false); await p.close();
  },
  async 'the order book says what the vault pays where no offer pays more, and suggests no offer under it'() {
    const c = makeChain(), p = await open(c, { connected: false }), one = V.oneFor(c.S()); await p.page.evaluate(() => { location.hash = '#habit/book'; }); await p.is('The vault pays', '.bk-gap'); assert.match(await p.txt('.bk-gap'), /^The vault pays [\d.,]+ TAC right now\./);
    const at = await p.page.evaluate(() => [...document.querySelectorAll('.bk-r.idea')].map((x) => x.dataset.offerAt)); assert.ok(at.every((x) => BigInt(x) > one.sell && BigInt(x) < one.buy), `${at} between ${one.sell} and ${one.buy}`); assert.equal((await p.txt('.bk-gap')).includes('Pick a price to better it'), at.length > 0); await p.close();
  },
  async 'an NFT the vault holds says so in its own window, and one press opens the vault with it picked, wallet or not'() {
    const c = makeChain(), p = await open(c, { connected: false }); await p.page.evaluate(() => { location.hash = '#habit/33'; }); await p.page.waitForSelector('#cmodal .cm-act a', { timeout: 25000 });
    assert.match(await p.txt('#cmodal .cm-sale'), /^In the Bad Habits vault, for anyone to buy\.\s*Buy it for [\d.,]+ TAC/); assert.doesNotMatch(await p.txt('#cmodal .cm-sale'), /Not for sale/);
    await p.page.click('#cmodal .cm-act a'); await p.page.waitForSelector('#vt-drop33', { timeout: 25000 }); await pressed(p, 'mode-buy'); assert.equal(await p.page.isVisible('#cmodal'), false); assert.equal(p.sent.length, 0);
    await p.page.evaluate(() => { location.hash = '#habit/vault/take/101'; }); await p.page.waitForTimeout(1500); assert.equal(await p.page.locator('#vt-drop101').count(), 0, 'one that is not in the vault is not picked'); await p.close();
  },
  async 'a wallet that cannot batch signs for the pool to take vHABIT instead of approving it, and one refusal sends nothing'() {
    const c = makeChain(); c.bal[lower(VAULT)] = 2n * E; const p = await open(c, { signs: 'yes' }); await p.press('mode-sell'); await p.press('what-token'); await p.type('amount', '0.5'); await p.is('You get', '.vt-box.get'); await p.go(); await p.page.waitForTimeout(800);
    assert.equal(p.asked.length, 1); assert.equal(p.asked[0].primaryType, 'Permit'); assert.equal(lower(p.asked[0].message.spender), lower(V.ZROUTER)); assert.equal(lower(p.asked[0].domain.verifyingContract), lower(VAULT));
    assert.equal(p.sent.length, 1, 'one transaction'); assert.equal(lower(p.sent[0].to), lower(V.ZROUTER)); assert.ok(p.sent[0].data.startsWith('0xac9650d8')); await p.close();
    const d = makeChain(); d.bal[lower(VAULT)] = 2n * E; const q = await open(d, { signs: 'no' }); await q.press('mode-sell'); await q.press('what-token'); await q.type('amount', '0.5'); await q.is('You get', '.vt-box.get'); await q.go(); await q.is('Nothing was sent.'); assert.equal(q.sent.length, 0); await q.close();
  },
  async 'selling one for TAC asks four things in order; when the last is declined it says what is held, and that sells next'() {
    const c = makeChain(), p = await open(c, { width: 390 }); await p.press('mode-sell'); await p.page.click('[data-vt-step="1"]'); await p.is('Sell 1 nun'); const plan = V.planPut(c.S(), c.me(), { ids: [101n], sell: true, slip: 10 }); assert.equal(plan.calls.length, 4);
    p.W.refuse = (t) => sel(t.data) === sel(V.swapData(V.ETH, 0n, 0n, V.ETH)); await p.go(); assert.match(await p.note(), /^The nun went in, but the sale did not go through\. You hold 1 vHABIT for it/); sentIs(p.sent, { calls: plan.calls.slice(0, 3) }, null);
    assert.equal(await p.page.inputValue('#vt-amount'), '1'); p.W.refuse = null; const S = c.S(), next = V.planSellShares(S, c.me(), { amount: E, slip: 10 }); assert.equal(next.calls.length, 1, 'the permission is there already'); await p.go(); assert.match(await p.note(), /^Sold for about/); sentIs(p.sent.slice(3), next, null); await p.close();
  },
  async 'a wallet that batches is asked once, for all of it'() {
    const c = makeChain(), p = await open(c, { batch: true }); await p.press('mode-sell'); await p.page.click('[data-vt-step="1"]'); await p.page.click('[data-vt-step="1"]'); await p.is('Sell 2 nuns'); const plan = V.planPut(c.S(), c.me(), { ids: [101n, 102n], sell: true, slip: 10 });
    await p.go(); assert.match(await p.note(), /^Sold for about/); assert.equal(p.sent.length, 0); assert.equal(p.batches.length, 1); sentIs(p.batches[0].calls, plan, null); assert.equal(p.batches[0].atomicRequired, true, 'all of it or none'); await p.close();
  },
  async 'the pool: an amount that cannot be read is said, one side alone costs and is asked about, too much is not offered, both sides go in'() {
    const c = makeChain(), p = await open(c); await p.press('mode-pool'); await p.press('add-nft'); await p.page.click('[data-vt-step="1"]'); await p.is('Add to the pool'); await p.type('tac', '1,000'); assert.match(await p.txt('.vt-end'), /That amount cannot be read/); assert.ok(await p.off());
    await p.type('tac', ''); await p.page.fill('#vt-count', '8'); await p.page.press('#vt-count', 'Enter'); await p.is('Moves the price'); assert.match(await p.txt('.vt-end'), /Fees and price move [\d.]+%/); await p.page.click('.vt-top .hint [data-vt-fill="tac"]'); await p.page.waitForTimeout(80);
    const S = c.S(), ids = [101, 102, 103, 104, 105, 106, 107, 108].map(BigInt), tac = up4((V.sharesFor(S.vault, 8) * V.priceOf(S.pool)) / E), plan = V.planAdd(S, c.me(), { ids, tac, slip: 10, deadline: 0n }); assert.doesNotMatch(await p.txt('.vt-end'), /Moves the price/); await p.go(); assert.match(await p.note(), /^Added\. Your part of the fees starts now\./); sentIs(p.sent, plan, 9); await p.close();
    // a nun picked to sell does not go into the pool with the ETH: what goes in is listed, and is all that is sent
    { const f = makeChain(), r = await open(f); await r.press('mode-sell'); await r.pick(101); await r.is('Sell 1 nun'); await r.press('mode-pool'); await r.type('eth', '0.1'); await r.is('Goes in'); assert.match(await r.txt('.vt-end'), /^Goes in 0\.1 ETH( \S+)? Your part of the pool/); const alone = V.planAdd(f.S(), f.me(), { eth: E / 10n, slip: 10, deadline: 0n }); await r.go(); assert.match(await r.note(), /^Added\./); sentIs(r.sent, alone, 9); await r.close(); }
    // ETH alone, TAC alone, or the token alone: one field each, and what was typed or picked for another kind does not go in
    { const f = makeChain(); f.bal[lower(VAULT)] = 3n * E; const r = await open(f); await r.press('mode-pool'); await pressed(r, 'add-eth'); await r.page.waitForSelector('#vt-add-token'); assert.equal(await r.page.locator('.vt-form input').count(), 1); assert.equal(await r.txt('.vt-shelf'), ''); await r.is('Part of it buys vHABIT, and both go in.');
      await r.press('add-nft'); await r.pick(101); await r.type('eth', '0.3'); await r.press('add-tac'); assert.equal(await r.page.locator('.vt-form input').count(), 1); await r.type('tac', '200'); const only = V.planAdd(f.S(), f.me(), { tac: 200n * E, slip: 10, deadline: 0n }); assert.match(await r.txt('.vt-end'), /^Goes in 200 TAC/); await r.go(); assert.match(await r.note(), /^Added\./); sentIs(r.sent, only, 9);
      const k = r.sent.length; await r.press('add-token'); await r.type('shares', '2'); const tok2 = V.planAdd(f.S(), f.me(), { shares: 2n * E, slip: 10, deadline: 0n }); await r.is('Goes in 2 vHABIT'); await r.go(); assert.match(await r.note(), /^Added\./); sentIs(r.sent.slice(k), tok2, 9); await r.close(); }
    // from one field to the next without a press, as with Tab or a phone's own arrow: what is typed there is kept, and goes in
    { const f = makeChain(), r = await open(f); await r.press('mode-pool'); await r.press('add-nft'); await r.page.click('#vt-tac'); await r.page.keyboard.type('250'); await r.page.keyboard.press('Tab'); await r.page.waitForTimeout(120); if (await r.page.evaluate(() => document.activeElement?.id) !== 'vt-eth') await r.page.keyboard.press('Tab'); await r.page.keyboard.type('0.2'); await r.is('Your part of the pool'); await r.page.waitForTimeout(80);
      const plan2 = V.planAdd(f.S(), f.me(), { tac: 250n * E, eth: E / 5n, slip: 10, deadline: 0n }); await r.go(); assert.match(await r.note(), /^Added\./); sentIs(r.sent, plan2, 9); assert.equal(BigInt(r.sent.at(-1).value), E / 5n); await r.close(); }
    // a pool of four nuns: two more alone lose a fifth of their worth to it, eight are not taken
    const thin = { ...deep(base.pool), r0: base.pool.r0 / 10n, r1: base.pool.r1 / 10n, supply: base.pool.supply / 10n }, d = makeChain({ pools: [thin] }), q = await open(d); await q.press('mode-pool'); await q.press('add-nft'); await q.page.fill('#vt-count', '8'); await q.page.press('#vt-count', 'Enter'); let seen = null;
    for (const n of [8, 7, 6, 5, 4, 3, 2, 1]) { const x = V.planAdd(d.S(), d.me(), { ids: ids.slice(0, n), slip: 10, deadline: 0n }).lost; await q.page.fill('#vt-count', String(n)); await q.page.press('#vt-count', 'Enter'); await q.is(`${n} `, '.vt-shelf'); await q.page.waitForTimeout(60); const t = await q.txt('.vt-end'), o = await q.off(), box = await q.page.locator('#vt-ok').count(); if (x >= 0.25) assert.ok(o && !box && /Add both sides, or less/.test(t), t); else if (x >= 0.15) { assert.ok(o && box, t); await q.page.check('#vt-ok'); assert.ok(!(await q.off())); seen = n; } else assert.ok(!o && !box, t); }
    assert.ok(seen, 'one of them was asked about'); assert.equal(q.sent.length, 0); await q.close();
  },
  async 'before a wallet is connected nothing is asked for in words, and once it is the pool says what is missing'() {
    const c = makeChain(), p = await open(c, { connected: false }); await p.press('what-token'); assert.equal(await p.txt('.vt-end'), 'Connect a wallet'); await p.press('mode-pool'); assert.equal(await p.txt('.vt-end'), 'Connect a wallet'); await p.press('add-nft'); assert.equal(await p.txt('.vt-end'), 'Connect a wallet');
    await p.connect(); await p.is('Pick a nun to add', '#vt-go'); await p.go(); await p.is('#101', '.vt-end'); await p.press('add-tac'); await p.is('Name an amount.', '.vt-end'); assert.ok(await p.off()); assert.equal(p.sent.length, 0); await p.close();
  },
  async 'once it says a send went through, a press is taken at once, however slow the node is to be read again'() {
    const c = makeChain(), p = await open(c); await p.press('mode-sell'); await p.press('get-token'); await p.pick(101); await p.is('Deposit 1 nun', '#vt-go'); let slow = false;
    await p.ctx.route((u) => u.host !== 'localhost', async (r) => { if (slow) await wait(2500); await r.fallback(); }); await p.go(); await p.page.waitForFunction(() => /is in the vault/.test(document.querySelector('#cnote')?.innerText || ''), null, { polling: 5 }); slow = true;
    await p.press('mode-pool'); await p.page.waitForTimeout(300); await pressed(p, 'mode-pool'); await p.page.waitForTimeout(3500); await pressed(p, 'mode-pool'); await p.close();
  },
  async 'at any width nothing runs off the page, or out of its own box in the strip'() {
    const c = makeChain({ count: 5n, supply: (5n * 928256n * E) / 1000000n }), p = await open(c, { connected: false }); await p.is('Trade vHABIT', '.vt-steps'); for (const width of [320, 340, 360, 390, 640, 700, 760, 850, 880, 900, 940, 1100, 1280]) { await p.page.setViewportSize({ width, height: 900 }); await p.page.waitForTimeout(80); for (const m of ['do-trade', 'mode-sell', 'do-earn', 'do-in', 'do-out']) { await p.press(m);
      const over = await p.page.evaluate(() => [document.documentElement.scrollWidth - document.documentElement.clientWidth, ...[...document.querySelectorAll('.vt-steps button')].map((b) => { const r = document.createRange(); r.selectNodeContents(b.querySelector('.vt-w')); return Math.ceil(r.getBoundingClientRect().right - b.getBoundingClientRect().right + 4); })]); assert.ok(over.every((x) => x <= 0), `${width} ${m}: ${over}`); } } await p.close();
  },
  async 'a link opens the pool form filled in: nuns with their TAC once the wallet is read, or one amount alone; it sends nothing itself, and a press is not overruled'() {
    const val = (p, k) => p.page.inputValue(`#vt-${k}`), c = makeChain(), p = await open(c, { at: '/add/nuns/3', connected: false }); await pressed(p, 'mode-pool'); await pressed(p, 'add-nft'); assert.equal(await val(p, 'tac'), ''); await p.is('Connect your wallet, and 3 nuns and the TAC to match are filled in.'); await p.connect();
    await p.is('#101, #102, #103', '.vt-end'); const S = c.S(), ids = [101n, 102n, 103n], tac = up4((V.sharesFor(S.vault, 3) * V.priceOf(S.pool)) / E); assert.equal(V.text(tac, 18).replace(/,/g, ''), await val(p, 'tac')); assert.equal(await val(p, 'count'), '3'); assert.doesNotMatch(await p.txt('.vt'), /Match it/); assert.equal(p.sent.length, 0);
    const plan = V.planAdd(S, c.me(), { ids, tac, slip: 10, deadline: 0n }); await p.go(); assert.match(await p.note(), /^Added\./); sentIs(p.sent, plan, 9);
    // another link while the page is open, and one asking for more than there are
    const to = (h) => p.page.evaluate((x) => { location.hash = x; }, h), k = p.sent.length; await to('#habit/vault/add/eth/0.25'); await p.is('Goes in 0.25 ETH'); await pressed(p, 'add-eth'); assert.equal(await val(p, 'eth'), '0.25');
    await to('#habit/vault/add/tac/200'); await p.is('Goes in 200 TAC'); await pressed(p, 'add-tac'); await to('#habit/vault/add/nuns/900'); await p.is('#104, #105, #106, #107, #108', '.vt-end'); assert.equal(await val(p, 'count'), '5'); assert.equal(p.sent.length, k);
    await p.press('mode-sell'); await p.page.waitForTimeout(300); await pressed(p, 'mode-sell'); await p.close();
    { const f = makeChain(); f.bal[lower(VAULT)] = 3n * E; const r = await open(f, { at: '/add/vhabit/2' }); await r.is('Goes in 2 vHABIT'); await pressed(r, 'add-token'); assert.equal(r.sent.length, 0); await r.close(); }
    { const f = makeChain(), r = await open(f, { at: '/add/vhabit/2' }); await pressed(r, 'add-eth'); assert.equal(await val(r, 'eth'), ''); await r.close(); }
    { const f = makeChain(), r = await open(f, { at: '/add/nuns/3', connected: false }); await r.press('add-eth'); await r.connect(); await r.page.waitForTimeout(500); await pressed(r, 'add-eth'); assert.equal(await r.page.locator('.vt-got').count(), 0); await r.close(); }
    { const f = makeChain(), r = await open(f, { at: '/nonsense/10', connected: false }); await pressed(r, 'mode-sell'); await r.close(); }
  },
  async 'a price that has run since is looked at again, a call the chain would refuse is not sent, and a nun that has gone is said'() {
    const c = makeChain(), p = await open(c); await p.pick(44); await p.is('Buy 1 nun'); const was = c.pools[0]; c.pools = [V.buyShares(was, 9000n * E).next];
    await p.go(); assert.match(await p.note(), /^The price has moved\. Look at it again\./); assert.equal(p.sent.length, 0); c.pools = [was]; c.refuse = '0x7dd37f70'; await p.go(); assert.match(await p.note(), /^The price moved past what you allowed\. It was not sent\./); assert.equal(p.sent.length, 0);
    c.refuse = null; c.holder.set(44, GONE); await p.go(); assert.match(await p.note(), /^#44 is no longer in the vault\. Pick again\./); assert.equal(p.sent.length, 0); await p.page.waitForFunction(() => !document.querySelector('[data-vt-id="44"]')?.matches('[aria-pressed="true"]')); await p.close();
  },
  async 'it opens on depositing; getting one is a press away, and the token is a press further: an amount first, the usual sizes a press away'() {
    const c = makeChain(), p = await open(c, { plain: true }); await inMode(p, 'nft'); await pressed(p, 'mode-sell', 'get-token'); await p.press('do-out'); await pressed(p, 'mode-buy'); assert.equal(await p.txt('#vt-go'), 'Pick a nun'); await p.press('do-trade'); await inMode(p, 'token');
    assert.equal(await p.txt('#vt-go'), 'Enter an amount'); assert.equal(await p.off(), true); assert.equal(await p.txt('.vt-out'), '0'); assert.match(await p.txt('.vt-note'), /^1 nun = [\d.]+ vHABIT$/); assert.equal(await p.page.locator('.vt-end .hint').count(), 0); assert.doesNotMatch(await p.txt('#vt-mode-sell'), /a nun/);
    await p.press('size-50'); await pressed(p, 'size-50'); const half = Number(await p.page.inputValue('#vt-amount')); assert.ok(half > 2.4 && half <= 2.5, `half of the ETH, less gas: ${half}`); await p.press('size-max'); await pressed(p, 'size-max');
    await p.type('amount', '0.05'); assert.match(await p.txt('.vt-box.get'), /^You get about \d+% of a nun [\d.]+ vHABIT$/); assert.equal(await p.page.locator('#vt-slip').count(), 0); await p.press('fold'); await p.is('Slippage allowed'); assert.match(await p.txt('.vt-end'), /Fees and price move [\d.]+% At least [\d.]+ vHABIT/); assert.equal(await p.txt('#vt-go'), 'Buy vHABIT');
    await p.type('amount', '1'); await p.is('Enough for', '.vt-note'); await p.type('amount', '0.05'); await p.press('pay-tac'); await p.press('size-25'); assert.equal(await p.page.inputValue('#vt-amount'), '1250');
    { const q = await open(makeChain(), { plain: true, connected: false }); await q.press('do-trade'); await q.press('size-0_05'); await pressed(q, 'size-0_05'); await q.press('pay-tac'); await q.is('500', '.vt-sizes'); await q.close(); }
    await p.press('what-nft'); await inMode(p, 'nft'); assert.equal(await p.page.locator('#vt-mode-buy').count(), 0, 'one menu, not two'); await p.is('Each, fees included', '.vt-end'); await p.press('what-token');
    await p.page.click('#vt-do-earn'); await p.is('Add with'); await pressed(p, 'add-eth'); assert.equal(await p.sent.length, 0); await p.close();
  },
  async 'the token and a nun sell for ETH: one approval and one call, the ETH and its floor as the page said, and one signature in place of the approval'() {
    const c = makeChain(); c.bal[lower(VAULT)] = 2n * E; const p = await open(c, { plain: true }); await p.press('do-trade'); await p.page.click('#vt-mode-sell'); await pressed(p, 'mode-sell', 'get-tac'); await p.press('get-eth'); await pressed(p, 'mode-sell', 'get-eth'); await p.type('amount', '0.5'); const plan = V.planSellShares(c.S(), c.me(), { amount: E / 2n, pay: 'eth', slip: 10 });
    await p.is(V.text(plan.eth, plan.eth >= E ? 4 : 5), '.vt-out'); await p.press('fold'); await p.is('At least'); assert.match(await p.txt('.vt-end'), /And back to you about [\d.]+ TAC/); await p.go(); assert.match(await p.note(), /Sold for about [\d.]+ ETH/); sentIs(p.sent, plan, null); assert.equal(lower(p.sent[1].to), lower(V.ZROUTER)); await p.close();
    const d = makeChain(); d.bal[lower(VAULT)] = 2n * E; const q = await open(d, { plain: true, signs: 'yes' }); await q.press('do-trade'); await q.page.click('#vt-mode-sell'); await q.type('amount', '0.5'); await q.is('You get', '.vt-box.get'); await q.go(); await q.note(); assert.equal(q.sent.length, 1); assert.equal(sel(q.sent[0].data), '0xac9650d8'); assert.ok(q.sent[0].data.includes('7ac2ff7b')); await q.close();
    const e = makeChain(), r = await open(e); await r.press('do-in'); await r.press('get-eth'); await r.pick(101); await r.is('Sell 1 nun'); const put = V.planPut(e.S(), e.me(), { ids: [101n], sell: true, pay: 'eth', slip: 10 }); assert.ok((await r.txt('.vt-end')).includes(`${V.text(put.eth, put.eth >= E ? 4 : 5)} ETH`)); await r.go(); assert.match(await r.note(), /Sold for about [\d.]+ ETH/); assert.equal(r.sent.length, put.calls.length); await r.close();
  },
  async 'the token alone can be added, and the choice is there for a wallet that holds none'() {
    const c = makeChain(); c.bal[lower(VAULT)] = 0n; const p = await open(c); await p.press('mode-pool'); await pressed(p, 'add-eth'); await p.press('add-token'); await p.is('This wallet holds no vHABIT.'); await p.press('getsome'); await p.is('You pay'); await p.is('Enter an amount', '#vt-go'); assert.equal(p.sent.length, 0); await p.close();
    const d = makeChain(); d.bal[lower(VAULT)] = 2n * E; const q = await open(d); await q.press('mode-pool'); await pressed(q, 'add-eth'); await q.press('add-token'); await q.press('all-shares'); await q.is('Goes in 2 vHABIT'); await q.is('Part of it is traded for TAC'); await q.close();
  },
  async 'paying from Starfish is offered only when the relay takes such a buy, and asks for no wallet, only where it goes'() {
    const c = makeChain(), p = await open(c, { connected: false, early: async (page) => page.evaluate(() => { window.__tacitV2 = { moveFetch: async (url) => ({ ok: true, status: 200, json: async () => (/swap-quote-buy-[12]$/.test(url) ? { relay: '0x' + '5e'.repeat(20), bounty: String(10n ** 15n), ready: true } : {}) }), routeFetch: async () => ({ ok: true, status: 200, json: async () => ({ assets: [{ asset: 1, fee: '300000' }, { asset: 2, fee: '350000000' }] }) }) }; }) });
    await p.page.waitForSelector('#vt-star'); await p.page.check('#vt-star'); await p.pick(11); await p.is('From Starfish'); await p.is('Buy from Starfish', '#vt-go'); await p.is('Starfish fee'); await p.is('0.003 ETH'); await p.is('20 to 60 minutes', '.vt-end');
    assert.equal(await p.off(), true, 'no address yet'); await p.type('to', '0x' + 'b7'.repeat(20)); assert.equal(await p.off(), false);
    assert.match(await p.txt('.vt-end'), /You get #11/); assert.match(await p.txt('.vt-end'), /goes to the address above/);
    await p.press('pay-tac'); await p.is('TAC', '.vt-end'); await p.is('3.5 TAC', '.vt-end'); assert.equal(await p.page.locator('#vt-all-amount').count(), 0); assert.equal(p.sent.length, 0); await p.close();
    const q = await open(makeChain(), { early: async (page) => page.evaluate(() => { window.__tacitV2 = { moveFetch: async () => ({ ok: false, status: 503, json: async () => ({}) }), routeFetch: async () => ({ ok: false, status: 503 }) }; }) }); await q.page.waitForTimeout(400); assert.equal(await q.page.locator('#vt-star').count(), 0, 'no relay, no offer'); await q.close();
    // with a wallet connected its address is not filled in unasked: that would tie the buy to it
    const w = await open(makeChain(), { early: async (page) => page.evaluate(() => { window.__tacitV2 = { moveFetch: async () => ({ ok: true, status: 200, json: async () => ({ relay: '0x' + '5e'.repeat(20), bounty: String(10n ** 15n), ready: true }) }), routeFetch: async () => ({ ok: false, status: 503 }) }; }) });
    await w.page.waitForSelector('#vt-star'); await w.page.check('#vt-star'); await w.page.waitForSelector('#vt-to'); assert.equal(await w.page.inputValue('#vt-to'), ''); await w.press('all-to'); assert.match(await w.page.inputValue('#vt-to'), /^0x[0-9a-f]{40}$/i); await w.close();
  },
  async 'a connected wallet can buy the token through Starfish: all the fees are shown, and it goes to another address than its own'() {
    const early = async (page) => page.evaluate(() => { window.__tacitV2 = { moveFetch: async (url) => ({ ok: true, status: 200, json: async () => (/swap-quote-buy-[12]$/.test(url) ? { relay: '0x' + '5e'.repeat(20), bounty: String(10n ** 15n), ready: true } : {}) }), routeFetch: async () => ({ ok: true, status: 200, json: async () => ({ assets: [{ asset: 1, fee: '300000', depositFee: '100000' }, { asset: 2, fee: '350000000', depositFee: '50000000' }] }) }) }; });
    const c = makeChain(), p = await open(c, { early, plain: true }); await p.press('do-trade'); await p.page.waitForSelector('#vt-star'); await p.page.check('#vt-star'); await p.page.waitForSelector('#vt-src-wallet');
    assert.equal(await p.page.getAttribute('#vt-src-wallet', 'aria-pressed'), 'true', 'the wallet that is connected pays'); assert.equal(await p.page.locator('#vt-all-to').count(), 0, 'its own address is not offered');
    await p.type('amount', '0.004'); await p.is('less than the fees', '.vt-end'); assert.equal(await p.off(), true);
    await p.type('amount', '0.06'); await p.is('Buy privately', '#vt-go'); await p.is('0.005 ETH', '.vt-end'); assert.equal(await p.off(), true, 'no address yet');
    await p.type('to', ME); await p.is('hides nothing', '.vt-end'); assert.equal(await p.off(), true);
    await p.type('to', '0x' + 'b7'.repeat(20)); assert.equal(await p.off(), false); assert.equal(p.sent.length, 0);
    await p.press('src-balance'); await p.is('Buy from Starfish', '#vt-go'); await p.close();
    // one that is on its way is shown again when the page is opened
    const row = { id: 'h1', owner: lower(ME), stage: 'waiting', from: 1, amount: String(6n * E / 100n), to: '0x' + 'b7'.repeat(20), out: { token: V.VAULTS?.habit?.vault || '0x00000000693fe15869a74b28aeea6baed5a98696', symbol: 'vHABIT', decimals: 18 }, floor: '1', at: Date.now(), depositTx: '0x' + '11'.repeat(32) };
    const q = await open(makeChain(), { early: async (page) => { await early(page); await page.evaluate((r) => localStorage.setItem('tacit-vault-hops-habit', JSON.stringify([r])), row); } }); await q.is('Waiting for the next Starfish block', '.vt-hops'); await q.close();
  },
  async 'a Starfish buy from an earlier visit that has run since says so at once, never that it still waits'() {
    const row = { escrow: '0x' + 'e5'.repeat(20), kind: 'habit', ids: [], to: '0x' + 'b7'.repeat(20), at: 1, deadline: 2, state: 'waiting', why: '' };
    const q = await open(makeChain(), { connected: false, early: async (page) => page.evaluate((r) => {
      localStorage.setItem('tacit-vault-starfish', JSON.stringify([r]));
      window.__said = []; new MutationObserver(() => { const t = document.querySelector('.vt-sent')?.innerText; if (t && window.__said.at(-1) !== t) window.__said.push(t); }).observe(document, { childList: true, subtree: true, characterData: true });
      window.__tacitV2 = { moveFetch: async (url) => ({ ok: true, status: 200, json: async () => (/swap-quote-buy-[12]$/.test(url) ? { relay: '0x' + '5e'.repeat(20), bounty: String(10n ** 15n), ready: true } : { state: 'ran' }) }), routeFetch: async () => ({ ok: true, status: 200, json: async () => ({ assets: [{ asset: 1, fee: '300000' }] }) }) };
    }, row) });
    await q.is('done', '.vt-sent'); const said = await q.page.evaluate(() => window.__said); assert.ok(said.every((t) => /: done/.test(t)), said.join(' / ')); await q.close();
  },
  async 'short of ETH or TAC it says so before the wallet opens, and a declined request is no loss'() {
    const c = makeChain(), p = await open(c); await p.pick(11); await p.is('Buy 1 nun'); c.eth = E / 1000n; await p.go(); assert.match(await p.note(), /^You hold 0\.001 ETH\. This takes/); c.eth = 5n * E; p.W.refuse = () => true; await p.go(); assert.match(await p.note(), /declined|rejected|cancel/i); p.W.refuse = null;
    await p.press('pay-tac'); c.bal[lower(V.TAC)] = E; await p.go(); assert.match(await p.note(), /^You hold 1 TAC, and this takes .* Buy TAC$/); assert.equal(p.sent.length, 0); await p.close();
  },
  async 'taking one out of an empty vault shows no form or button of its own, and putting one in brings them back'() {
    for (const connected of [false, true]) {
      const c = makeChain({ held: [], count: 0n, supply: 0n, pools: [] });
      const p = await open(c, { connected }); await p.press('do-out'); await p.is('The vault is open, and empty.'); assert.equal(await p.page.isVisible('#vt-go'), false); assert.equal(await p.page.isVisible('.vt-act'), false);
      await p.page.getByRole('button', { name: /^Deposit the first/ }).click(); await p.page.waitForSelector('#vt-go', { state: 'visible' }); await p.close();
    }
  },
  async 'an empty vault opens on depositing; a small pool is not traded in, though what is in it can be taken out; the first pool is opened at the price named'() {
    const dust = { ...deep(base.pool), address: '0x' + 'd0'.repeat(20), r0: E / 100n, r1: E, supply: E / 10n }, c = makeChain({ held: [], count: 0n, supply: 0n, pools: [dust] }); c.lp[lower(dust.address)] = E / 20n; const p = await open(c); await p.is('1 vHABIT for each. Trade it'); await pressed(p, 'mode-sell');
    assert.equal(await p.page.locator('#vt-get-tac').count(), 0, 'nothing to sell into'); await p.press('mode-pool'); await p.is('There is no pool yet.'); await p.press('pool-left'); await p.is('a pool this page does not trade in'); await p.go(); assert.match(await p.note(), /^Taken out\./);
    const m = { ...c.me(), lp: E / 20n, allow: {} }; sentIs(p.sent, V.planRemove({ ...c.S(), pool: dust }, m, { lp: E / 20n, side: 0, slip: 10, deadline: 0n }), 8);
    await p.press('pool-add'); await p.page.fill('#vt-count', '3'); await p.page.press('#vt-count', 'Enter'); await p.type('price', '96.5'); assert.match(await p.txt('.vt-end'), /At that price a pool needs 5 nuns to be worth trading in\./); await p.page.fill('#vt-count', '8'); await p.page.press('#vt-count', 'Enter'); await p.is('Goes in'); assert.match(await p.txt('.vt-end'), /772 TAC/);
    await p.go(); assert.match(await p.note(), /^The pool is open\./); sentIs(p.sent.slice(2), V.planOpen({ ...c.S(), pool: null }, { ...c.me(), nfts: {}, allow: {} }, { ids: [101n, 102n, 103n, 104n, 105n, 106n, 107n, 108n], price: (965n * E) / 10n, deadline: 0n }), 7); await p.close();
  },
  async 'the pool the lister names is the one traded in, then the one we opened, though others came first; one it does not price in TAC is not taken for one that is'() {
    const big = { ...deep(base.pool), address: '0x' + 'c1'.repeat(20), r0: base.pool.r0 * 3n, r1: base.pool.r1 * 6n, supply: base.pool.supply * 4n }, c = makeChain({ pools: [big, { ...deep(base.pool), unlisted: true }] }); const read1 = async () => { const p = await open(c, { connected: false }); await p.is('1 vHABIT', '.vt-tick'); await p.page.click('.vt-foot summary'); const t = await p.txt('.vt-foot a:nth-of-type(2)'), h = await p.page.getAttribute('.vt-foot a:nth-of-type(2)', 'href'); assert.equal(t, 'Pool'); await p.close(); return h; };
    assert.match(await read1(), new RegExp(big.address, 'i')); c.route = [POOL, V.TAC_ETH]; assert.match(await read1(), new RegExp(POOL, 'i')); c.route = [POOL, 0n]; assert.match(await read1(), new RegExp(big.address, 'i'));
    const ours = V.VAULTS.habit.pool; c.pools.push({ ...deep(base.pool), address: ours, unlisted: true, r0: E, r1: 90n * E }); assert.match(await read1(), new RegExp(ours, 'i')); c.route = [POOL, V.TAC_ETH]; assert.match(await read1(), new RegExp(POOL, 'i'));
  },
  async 'the menu is there before anything is read and can be pressed, its prices a moment later; the placeholder then gives way to the page'() {
    let seen = null; const p = await open(makeChain({ count: 5n, supply: 5n * E }), { connected: false, plain: true, lag: 1500, early: async (page) => { await page.waitForSelector('.vt.wait .vt-steps button'); seen = await page.evaluate(() => ({ menu: [...document.querySelectorAll('.vt-steps b')].map((x) => x.textContent), prices: document.querySelectorAll('.vt-steps em:not(.vt-wait)').length, said: [...document.querySelectorAll('[role=status]')].some((x) => x.textContent === 'Reading the vault…') })); await page.click('#vt-do-in'); } });
    assert.deepEqual(seen, { menu: ['Deposit a nun', 'Get a nun', 'Trade vHABIT', 'Earn fees'], prices: 0, said: true }); await p.is('Deposit your nuns.'); await pressed(p, 'mode-sell', 'get-token'); assert.equal(await p.page.locator('.vt.wait, .vt-sk, .vt-wait').count(), 0); await p.close();
  },
  async 'the API’s last reading draws the whole page before a node has answered; the chain’s own then takes its place'() {
    const c = makeChain({ count: 5n, supply: 5n * E }), state = makeVaultState({ rpc: async (m, a) => chainOf.answer(m, a), sets: { habit: SETS.habit }, inside: async () => ({ ids: ['33', '11', '22', '44', '55'], ranks: [[3, 1000], [90, 1000], [400, 1000], [500, 1000], null] }) }), chainOf = c; c.kept = await state.view('habit');
    const then = V.oneFor(c.S()).buy; c.pools = [V.buyShares(c.pools[0], 300n * E).next]; const now = V.oneFor(c.S()).buy; assert.notEqual(V.sayPrice(then), V.sayPrice(now));      // (it has traded since)
    const p = await open(c, { connected: false, plain: true, lag: 3000, early: async (page) => { await page.click('#vt-do-out'); await page.waitForSelector('[data-vt-id="33"]', { timeout: 2900 }); } });
    assert.ok((await p.txt('.vt-steps')).includes(`Get a nun ${V.sayPrice(then)} TAC`), 'from the API'); assert.deepEqual(await p.page.evaluate(() => [...document.querySelectorAll('.vt-shelf [data-vt-id]')].map((x) => x.dataset.vtId)), ['33', '11', '22', '44', '55'], 'rarest first'); assert.match(await p.txt('.vt-shelf'), /In the vault 5, rarest first/); assert.equal(await p.txt('[data-vt-id="33"] .rank'), 'Top 1%'); assert.equal(await p.page.locator('.vt-cards .rank').count(), 2, 'the rarest tenth is marked');
    await p.is(`Get a nun ${V.sayPrice(now)} TAC`, '.vt-steps'); await p.close();
    // one that is old, or of which a part is missing, is left alone
    for (const spoil of [(k) => ({ ...k, age: 600e3 }), (k) => ({ ...k, reads: {} })]) { const d = makeChain({ count: 5n, supply: 5n * E }); d.kept = spoil(c.kept); const q = await open(d, { connected: false }); await q.is(`Get a nun ${V.sayPrice(V.oneFor(d.S()).buy)} TAC`, '.vt-steps'); await q.page.waitForSelector('[data-vt-id="55"]'); await q.close(); }
  },
  async 'on a phone the pictures are swiped sideways: the rest come as their end nears, and a pick far along leaves them where they are'() {
    const held = Array.from({ length: 70 }, (_, i) => 200 + i), p = await open(makeChain({ held, supply: 70n * E, count: 70n }), { connected: false, width: 390 }), at = () => p.page.evaluate(() => { const l = document.querySelector('.vt-shelf .vt-cards'); return { n: l.children.length, x: Math.round(l.scrollLeft), wide: l.scrollWidth > l.clientWidth, down: l.scrollHeight > l.clientHeight + 1 }; });
    const a = await at(); assert.ok(a.n === 15 && a.wide && !a.down, JSON.stringify(a)); assert.equal(await p.page.isVisible('.vt-shelf .cmore'), false);
    await p.page.evaluate(() => { window.__first = document.querySelector('.vt-shelf .vt-cards > li'); document.querySelector('.vt-shelf .vt-cards').scrollLeft = 420; }); await p.page.waitForFunction(() => document.querySelector('.vt-shelf .vt-cards').children.length === 45); assert.equal(await p.page.evaluate(() => window.__first.isConnected), true, 'the ones there are not drawn again');
    const b = await at(); assert.ok(Math.abs(b.x - 420) < 60, JSON.stringify(b)); await p.pick(212); await p.is('You pay'); const c = await at(); assert.ok(c.n === 45 && Math.abs(c.x - b.x) <= 1, JSON.stringify([b, c]));
    // (a window as short as a phone's browser leaves it: the price and the button come clear of the bar, and the pictures stay in sight)
    await p.page.setViewportSize({ width: 390, height: 664 }); await p.page.evaluate(() => scrollTo(0, 0)); await p.page.click('[data-vt-step="1"]'); await p.page.waitForFunction(() => document.querySelector('#vt-go').getBoundingClientRect().bottom <= document.querySelector('nav.bn').getBoundingClientRect().top && document.querySelector('.vt-shelf').getBoundingClientRect().top >= 0, null, { timeout: 5000 });
    await p.page.evaluate(() => { document.querySelector('.vt-shelf .vt-cards').scrollLeft = 1e5; }); await p.page.waitForFunction(() => document.querySelector('.vt-shelf .vt-cards').children.length === 70); assert.equal(await p.page.locator('.vt-shelf .cmore').count(), 0);
    await p.press('do-in'); await p.press('do-out'); assert.equal((await at()).x, 0, 'another task starts at the beginning'); await p.close();
  },
  async 'while a send is under way the button is marked working and the rest is still; both are free again after'() {
    const p = await open(makeChain()); await p.press('mode-sell'); await p.press('get-token'); await p.pick(101); await p.is('Deposit 1 nun', '#vt-go');
    let free; p.W.hold = new Promise((done) => { free = done; }); await p.go(); await p.page.waitForSelector('#vt-go.working[aria-busy="true"]');
    const still = () => p.page.evaluate(() => ['.vt-how', '.vt-top', '.vt-shelf', '.vt-in'].map((x) => document.querySelector(x).inert)); assert.deepEqual(await still(), [true, true, true, true]); assert.equal(await p.off(), true); assert.equal(p.sent.length, 0);
    free(); assert.match(await p.note(), /is in the vault/); await p.page.waitForFunction(() => !document.querySelector('.vt.busy, #vt-go.working')); assert.deepEqual(await still(), [false, false, false, false]); await p.close();
  },
  async 'a nun the index still lists after it has left is not shown'() {
    const p = await open(makeChain({ count: 5n, supply: 5n * E }), { connected: false, index: 'stale' }); await p.page.waitForSelector('.vt .seg'); await p.page.waitForSelector('[data-vt-id="55"]'); assert.equal(await p.page.locator('[data-vt-id="999"]').count(), 0); await p.close();
  },
  async 'the visitor’s own NFTs: one list by the private route, each checked with its collection; what no list can name is said, and a press tries again'() {
    const c = makeChain(), p = await open(c), lists = () => p.byRoute.filter((u) => u.startsWith('/nft/holdings')); await p.page.evaluate(() => { location.hash = '#yours'; }); await p.page.waitForFunction(() => document.querySelectorAll('#mine .card').length === 8, null, { timeout: 20000 });
    assert.deepEqual(lists(), [`/nft/holdings?owner=${ME}&all=1`]); assert.doesNotMatch(await p.txt('#mine'), /could not be listed/);
    // (one of them gone since the list was made, two names it has not got)
    await p.close(); c.holder.set(103, GONE); c.bal[lower(WNS)] = 2n; const q = await open(c, { index: 'stale' }); await q.page.evaluate(() => { location.hash = '#yours'; }); await q.is('2 more of your NFTs could not be listed just now. Try again', '#mine'); assert.equal(await q.page.locator('#mine .card').count(), 7);
    c.bal[lower(WNS)] = 0n; await q.page.click('#mscan'); await q.page.waitForFunction(() => document.querySelectorAll('#mine .card').length === 7 && !/could not be listed/.test(document.querySelector('#mine').innerText), null, { timeout: 20000 }); await q.close();
    // (and with the route down the chain is asked who holds each, and nobody else is told who is asking)
    const r = await open(c, { index: false }); await r.page.evaluate(() => { location.hash = '#yours'; }); await r.page.waitForFunction(() => document.querySelectorAll('#mine .card').length === 7, null, { timeout: 30000 }); assert.ok(r.byRoute.length > 0); await r.close();
  },
  async 'with the index down every nun is asked who holds it; with the node down it says so, and a press tries again'() {
    const c = makeChain({ count: 5n, supply: 5n * E }), p = await open(c, { index: false }); await p.is('In the vault'); await p.page.waitForSelector('[data-vt-id="55"]', { timeout: 20000 }); assert.equal(await p.page.locator('.vt-cards .card').count(), 5); await p.press('mode-sell'); await p.page.waitForSelector('[data-vt-id="108"]', { timeout: 20000 }); await p.close();
    const d = makeChain(); d.down = true; const q = await open(d, { connected: false }); await q.is('The vault could not be read.'); d.down = false; await q.page.click('[data-vt-again="vault"]'); await q.page.waitForSelector('.vt .seg'); await q.is('In the vault'); assert.equal(await q.page.locator('.vt .seg').count() > 0, true); await q.close();
  },
};
const only = (process.argv[2] || '').split('|'), names = Object.keys(checks).filter((n) => only.some((x) => n.includes(x))); let bad = 0;
// two at a time: each has a page of its own
const run = async () => { for (let n = names.shift(); n; n = names.shift()) { const t = Date.now(); try { await checks[n](); console.log(`ok - ${n} (${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (e) { bad++; console.log(`FAIL - ${n}\n    ${String(e.stack || e).split('\n').slice(0, 6).join('\n    ')}`); } } };
assert.ok(names.length); await Promise.all(Array.from({ length: Number(process.env.AT) || 2 }, run)); await browser.close();
console.log(bad ? `${bad} failed` : 'the vault page: all as it should be'); process.exit(bad ? 1 : 0);
