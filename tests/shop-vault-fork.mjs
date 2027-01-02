// The Vault view for real: the shop page in Chrome, its node and its wallet a fork of mainnet that has the live vault, pool helper, Precision factory, TAC and nuns. The founder's treasury opens
// a pool through the page; then four wallets buy, sell, add and take out, and get in each other's way, and what each holds after is compared with what the page said it would.
//   node tests/shop-vault-fork.mjs [open|buy|sell|pool|guard]        (needs foundry's `anvil`; FORK_URL: a node that serves state, PORT: where the fork listens)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { keccak_256 } from '@noble/hashes/sha3';
import { chromium } from 'playwright-core';
import * as V from '../dapp/shop/vault-core.js';
import { MULTICALL3, encodeBatch, decodeBatch } from '../dapp/trade/batch.js';
import { NFT_ROUTE } from './lib/nft-route.mjs';

const UP = process.env.FORK_URL || 'https://gateway.tenderly.co/public/mainnet', PORT = Number(process.env.PORT || 8571), FORK = `http://127.0.0.1:${PORT}`, only = process.argv[2] || '', E = V.E18;
const NFT = '0xCBd7EEe922ae52f536Ac0589e0f8D768975E5649', VAULT = V.VAULTS.habit.vault, OPS = '0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2', FOUNDER = '0x231287ae7dF1601020a143b9C3D2287F3DF3b9e5', FIRST = BigInt(VAULT) < BigInt(V.TAC);
const w = (n) => BigInt(n).toString(16).padStart(64, '0'), nap = (ms) => new Promise((r) => setTimeout(r, ms)), who = (n) => '0x' + n.toString(16).padStart(2, '0').repeat(20), near = (a, b) => { const d = a > b ? a - b : b - a; return d * 10000n <= b + 10000n; };
let id = 0, bad = 0, browser = null;
const ok = (what, pass, more = '') => { console.log(`${pass ? 'ok' : 'FAIL'} - ${what}${more === '' ? '' : ` (${more})`}`); if (!pass) bad++; };
async function ask(url, method, params = []) { const r = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json(); if (r.error) throw Object.assign(new Error(`${method}: ${r.error.message}`), { data: r.error.data }); return r.result; }
const rpc = (method, params) => ask(FORK, method, params), many = async (calls, url = FORK, at = 'latest') => (calls.length ? decodeBatch(await ask(url, 'eth_call', [{ to: MULTICALL3, data: encodeBatch(calls) }, at]), calls.length) : []);
async function send(from, { to, data = '0x', value = 0n }) {
  const h = await rpc('eth_sendTransaction', [{ from, to, data, value: '0x' + BigInt(value).toString(16), gas: '0xe4e1c0' }]); let r = null; for (let i = 0; i < 400 && !r; i++) { r = await rpc('eth_getTransactionReceipt', [h]); if (!r) await nap(50); }
  if (r?.status !== '0x1') throw new Error(`refused: ${data.slice(0, 10)}`); return r;
}
const eth = (a, n) => rpc('anvil_setBalance', [a, '0x' + (BigInt(Math.round(n * 1e6)) * 10n ** 12n).toString(16)]), tac = (to, v) => send(OPS, { to: V.TAC, data: '0xa9059cbb' + w(to) + w(v) }), nun = (to, n) => send(FOUNDER, { to: NFT, data: '0x23b872dd' + w(FOUNDER) + w(to) + w(n) });
const holders = async (url, at) => { const out = []; for (let i = 1; i <= 1000; i += 250) out.push(...await many(Array.from({ length: 250 }, (_, k) => ({ to: NFT, data: V.ownerData(i + k) })), url, at)); return out.map((x) => V.addressAt(x)); }, idsOf = async (a) => (await holders()).flatMap((o, i) => (V.same(o, a) ? [BigInt(i + 1)] : []));
async function state() {
  const [sup, held, pair, ...te] = await many([...V.vaultCalls(VAULT), { to: V.POOLS, data: FIRST ? V.pairData(VAULT, V.TAC) : V.pairData(V.TAC, VAULT) }, ...V.poolCalls(V.TAC_ETH)]), at = V.addressesIn(pair), o = await many(at.flatMap((p) => V.poolCalls(p)));
  return { nft: NFT, vault: { address: VAULT, supply: V.num(sup), held: V.num(held) }, pool: V.pickPool(at.map((p, i) => V.poolFrom(p, FIRST, o.slice(8 * i, 8 * i + 8)))), te: V.poolFrom(V.TAC_ETH, false, te) };
}
async function wallet(a, S = null) {
  const p = (S || await state()).pool?.address || V.ETH, o = (await many([{ to: VAULT, data: V.balanceData(a) }, { to: V.TAC, data: V.balanceData(a) }, { to: MULTICALL3, data: V.ethBalanceData(a) }, { to: p, data: V.balanceData(a) }, { to: NFT, data: V.balanceData(a) }, { to: VAULT, data: V.allowanceData(a, V.SEEDER) }, { to: VAULT, data: V.allowanceData(a, p) },
    { to: V.TAC, data: V.allowanceData(a, V.SEEDER) }, { to: p, data: V.allowanceData(a, V.SEEDER) }, { to: NFT, data: V.allowedAllData(a, VAULT) }, { to: NFT, data: V.allowedAllData(a, V.SEEDER) }, { to: VAULT, data: V.allowanceData(a, V.ZROUTER) }])).map((x) => V.num(x) ?? 0n);
  return { address: a, shares: o[0], tac: o[1], eth: o[2], lp: o[3], nuns: o[4], allow: { sharesSeeder: o[5], sharesPool: o[6], tacSeeder: o[7], lpSeeder: o[8], sharesRouter: o[11] }, nfts: { vault: o[9] === 1n, seeder: o[10] === 1n } };
}

// the cards choose the task, and Buy or Sell is asked only for the token: the way to what a journey wants, from wherever the page is
async function ways(page, id) {
  const on = (await page.locator('.vt-steps [aria-current="true"]').getAttribute('id').catch(() => '')) || '', sells = on === 'vt-do-in' || await page.locator('#vt-mode-sell[aria-pressed="true"]').count() > 0, sell = await page.locator('#vt-do-earn').count() ? ['do-in', 'get-tac'] : ['do-in'];
  if (id === 'mode-pool') return [await page.locator('#vt-do-earn').count() ? 'do-earn' : 'do-trade'];
  if (id === 'what-nft') return sells ? sell : ['do-out'];
  if (id === 'what-token') return sells ? ['do-trade', 'mode-sell', 'get-tac'] : ['do-trade'];
  if (on === 'vt-do-trade') return [id];
  return id === 'mode-sell' ? sell : id === 'mode-buy' ? ['do-out'] : [id];
}
// The page, its every question answered by the fork (a shelf with nothing on it: old logs are not asked for), and a wallet that sends on it. `batch`: one that sends several calls together.
async function open(a, { batch = false, width = 1280 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' }), page = await ctx.newPage(), errors = [], sent = [], asking = new Map(), W = { refuse: null, before: null, batch: null };
  page.setDefaultTimeout(20000); page.on('pageerror', (e) => errors.push(String(e)));
  const no = (m, code) => Object.assign(new Error(m), { code }), one = async (t) => { if (W.before) { const f = W.before; W.before = null; await f(); } if (W.refuse?.(t)) throw no('User rejected the request.', 4001); sent.push(t); return rpc('eth_sendTransaction', [{ from: a, to: t.to, data: t.data, value: t.value || '0x0', gas: '0xe4e1c0' }]); };
  await ctx.exposeFunction('__wallet', async (method, params) => {
    try {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return { ok: [a] };
      if (method === 'eth_chainId') return { ok: '0x1' };
      if (method === 'eth_sendTransaction') return { ok: await one(params[0]) };
      if (batch && method === 'wallet_getCapabilities') return { ok: { '0x1': { atomic: { status: 'supported' } } } };
      if (batch && method === 'wallet_sendCalls') { W.batch = []; for (const c of params[0].calls) W.batch.push(await one(c)); return { ok: { id: '0xba7c4' } }; }
      if (batch && method === 'wallet_getCallsStatus') { const r = await Promise.all(W.batch.map((h) => rpc('eth_getTransactionReceipt', [h]))); return { ok: r.every(Boolean) ? { status: 200, receipts: r } : { status: 100 } }; }
      if (/^(wallet_|personal_|eth_sign)/.test(method)) throw no('unsupported', 4200);
      return { ok: await rpc(method, params) };
    } catch (e) { return { no: e.message, code: e.code || -32000 }; }
  });
  await ctx.addInitScript(() => { window.ethereum = { isStub: true, on() {}, removeListener() {}, request: async ({ method, params }) => { const r = await window.__wallet(method, params); if ('ok' in r) return r.ok; throw Object.assign(new Error(r.no), { code: r.code }); } }; });
  // our API's list of what an address holds: the vault's is asked for in the open, the visitor's own by the private route
  const listed = async (who) => JSON.stringify({ ok: true, cards: (await idsOf(who)).map((i) => ({ collection: NFT, tokenId: String(i) })) });
  await ctx.exposeFunction('__nft', (u) => { const url = new URL(u); return url.pathname === '/nft/holdings' ? listed(url.searchParams.get('owner')) : null; });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), url = new URL(req.url()), headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
    try {
      if (url.host !== 'localhost') {
        let q = null; try { q = JSON.parse(req.postData() || 'null'); } catch { /* not a node's */ }
        const r = async ({ id: i, method, params }) => { const k = {}; asking.set(k, { what: `${method} ${String(params?.[0]?.data || params?.[0] || '').slice(0, 10)}`, at: Date.now() }); try { return { jsonrpc: '2.0', id: i, result: method === 'eth_getLogs' ? [] : await rpc(method, params) }; } catch (e) { return { jsonrpc: '2.0', id: i, error: { code: e.data ? 3 : -32000, message: e.message, ...(e.data ? { data: e.data } : {}) } }; } finally { asking.delete(k); } };
        if (q && [q].flat()[0]?.method) return await route.fulfill({ contentType: 'application/json', headers, body: JSON.stringify(Array.isArray(q) ? await Promise.all(q.map(r)) : await r(q)) });
        if (url.pathname === '/nft/holdings') return await route.fulfill({ contentType: 'application/json', headers, body: await listed(url.searchParams.get('owner')) });
        return await route.fulfill({ status: req.method() === 'OPTIONS' ? 204 : 404, headers });
      }
      if (url.pathname === '/private-route.js' && !url.search.endsWith('real')) return await route.fulfill({ contentType: 'text/javascript', body: NFT_ROUTE });
      const file = resolve('dapp', '.' + (url.pathname.endsWith('/') ? url.pathname + 'index.html' : url.pathname));
      return file.startsWith(resolve('dapp') + '/') && existsSync(file) ? await route.fulfill({ path: file }) : await route.fulfill({ status: 404, body: '' });
    } catch { /* the page closed under it */ }
  });
  await page.goto('http://localhost/shop/#habit/vault', { waitUntil: 'domcontentloaded' });
  const txt = async (s) => (await page.evaluate((x) => document.querySelector(x)?.innerText || '', s)).replace(/\s+/g, ' ').trim(), settle = () => page.waitForTimeout(120);
  const click = async (s) => { await page.click(s); await settle(); }, press = async (...l) => { for (const x of l) for (const y of await ways(page, x)) await click(`#vt-${y}`); }, type = async (k, v) => { await page.fill(`#vt-${k}`, v); if (k === 'count') await page.press('#vt-count', 'Enter'); await settle(); };
  // a fork fetches what it has not seen from a public node, slot by slot, so a wait here is long; one that runs out says what the page was showing, and which question was still open
  const until = (f, what) => page.waitForFunction(f, null, { polling: 80, timeout: 60000 }).catch(async (e) => { throw new Error(`${what}: ${String(e.message).split('\n')[0]} The page says "${await txt('#cnote')}", its button "${await txt('#vt-go')}"; ${sent.length} sent; open: ${[...asking.values()].map((x) => `${x.what} ${((Date.now() - x.at) / 1000).toFixed(0)}s`).join(', ') || 'nothing'}`); });
  // the button pressed (and a loss it asks about, accepted), and what the page says when it is over
  const go = async () => { if (await page.locator('#vt-ok').count() && !await page.isChecked('#vt-ok')) await click('#vt-ok'); await page.click('#vt-go'); await until(() => { const n = document.querySelector('#cnote')?.innerText || ''; return n && !/^(Confirm|Sent\. Waiting|Checking)/.test(n); }, 'pressed'); await page.waitForTimeout(400); return txt('#cnote'); };
  await page.waitForFunction(() => [...document.querySelectorAll('.vt:not(.wait) .vt-steps button')].some((e) => e.offsetParent), null, { timeout: 60000, polling: 80 }); if (await page.locator('#vt-mode-buy').count()) await click('#vt-do-out');      // (the menu is drawn before anything is read)
  // by the page's own button where that is what it says, otherwise by the one at the top: an NFT can be picked before there is a wallet
  const linked = () => !/^Connect/.test(document.querySelector('#wallet-label')?.textContent || 'Connect') && !/Connect a wallet/.test(document.querySelector('#vt-go')?.textContent || 'Connect a wallet');
  await page.click(/Connect a wallet/.test(await txt('#vt-go')) ? '#vt-go' : '#wallet-chip'); const pick = page.locator('.bsheet button, .bm-modal button', { hasText: /browser wallet|injected|metamask|detected/i }).first(); await Promise.race([pick.waitFor().then(() => pick.click()), page.waitForFunction(linked)]).catch(() => {});
  await until(linked, 'connecting');
  return { page, sent, W, txt, click, press, type, go, pick: (n) => click(`[data-vt-id="${n}"]`), sum: () => txt('.vt-end'), close: async () => { ok('no page errors', !errors.length, errors.join(' ')); await ctx.close(); } };
}
// a pool of `nuns` at 96.5 TAC, opened with the page's own plan, and a wallet to act in it
async function scene(a, { nuns = 12, give = 5, tacs = 0n, eths = 1 } = {}) {
  for (const x of [FOUNDER, OPS]) await eth(x, 9); await tac(FOUNDER, 20000n * E); const all = await idsOf(FOUNDER), inside = all.slice(0, nuns), S = await state();
  for (const c of V.planOpen(S, await wallet(FOUNDER, S), { ids: inside, price: (965n * E) / 10n, deadline: 2n ** 60n }).calls) await send(FOUNDER, c);
  await eth(a, eths); if (tacs) await tac(a, tacs); const mine = all.slice(nuns, nuns + give); for (const n of mine) await nun(a, n); return { inside, mine };
}

const journeys = {
  // the founder: one nun in for the token, then the pool, at the price named
  async open() {
    for (const x of [FOUNDER, OPS]) await eth(x, 9); await tac(FOUNDER, 9000n * E); const b = await wallet(FOUNDER), p = await open(FOUNDER); ok('an empty vault opens on Sell', await p.page.getAttribute('#vt-do-in', 'aria-current') === 'true');
    await p.click('[data-vt-step="1"]'); let said = await p.go(), a = await wallet(FOUNDER); ok('one in for one vHABIT', a.shares === E && a.nuns === b.nuns - 1n, said);
    await p.press('mode-pool'); await p.type('count', '100'); await p.type('price', '96.5'); const words = await p.sum(); said = await p.go(); const S = await state(); a = await wallet(FOUNDER); ok('a hundred nuns and 9,650 TAC open it at 96.5', /9,650 TAC/.test(words) && near(V.priceOf(S.pool), (965n * E) / 10n) && near(b.tac - a.tac, 9650n * E) && S.vault.held === 101n && a.lp > 0n, said); await p.close();
  },
  async buy() {
    const A = who(0xa1), { inside } = await scene(A, { give: 0, eths: 2, tacs: 400n * E }), p = await open(A); await p.pick(inside[3]); let S = await state(), b = await wallet(A, S), plan = V.planTake(S, b, { ids: [inside[3]], pay: 'eth', deadline: 1n }), said = await p.go(), a = await wallet(A);
    ok('a nun for ETH in one transaction', p.sent.length === 1 && BigInt(p.sent[0].value) === plan.eth && (await idsOf(A)).join() === String(inside[3]), said); ok('what was over came back as vHABIT', a.shares === plan.over, V.text(a.shares));
    await p.press('what-token'); await p.type('amount', '0.1'); S = await state(); plan = V.planBuyShares(S, a, { amount: E / 10n, pay: 'eth', deadline: 1n }); said = await p.go(); b = await wallet(A); ok('vHABIT for ETH, to the last unit', b.shares - a.shares === plan.got, said);
    await p.press('what-nft'); await p.pick(inside[5]); said = await p.go(); a = await wallet(A); ok('another, for its own vHABIT alone', a.nuns === 2n && a.tac === b.tac && p.sent.length === 3, said);
    await p.press('pay-tac', 'own'); await p.pick(inside[1]); await p.click('[data-vt-step="1"]'); const box = await p.page.locator('#vt-ok').count(), off = await p.page.isDisabled('#vt-go'); said = await p.go(); b = await wallet(A); ok('two more for TAC, after it asked about the loss', box === 1 && off && b.nuns === 4n && b.tac < a.tac, said); await p.close();
  },
  async sell() {
    const B = who(0xb2), { mine } = await scene(B), p = await open(B, { width: 390 }); await p.press('mode-sell'); await p.pick(mine[0]); let S = await state(), b = await wallet(B, S); const plan = V.planPut(S, b, { ids: [mine[0]], sell: true }); let said = await p.go(), a = await wallet(B); ok('a nun sold for exactly what it said', a.tac === plan.tac && a.nuns === 4n && a.shares === 0n && p.sent.length === 4, said);
    await p.press('get-token'); await p.click('[data-vt-step="1"]'); said = await p.go(); b = await wallet(B); ok('one put in, for the token', b.shares > 0n && p.sent.length === 5, said);
    await p.press('what-token'); await p.type('amount', '0.5'); said = await p.go(); a = await wallet(B); ok('half of it sold', b.shares - a.shares === E / 2n && a.tac > b.tac, said); await p.click('#vt-all-amount'); ok('all of it is every unit', V.text(a.shares, 18).replace(/,/g, '') === await p.page.inputValue('#vt-amount'));
    await p.press('what-nft', 'get-tac'); await p.click('[data-vt-step="1"]'); p.W.refuse = (t) => t.data.startsWith('0xa6220b66'); said = await p.go(); b = await wallet(B); ok('a sale declined after the nun went in is said', /went in, but the sale did not/.test(said) && b.nuns === a.nuns - 1n && b.shares > a.shares, said); p.W.refuse = null; said = await p.go(); a = await wallet(B); ok('and sells next', a.tac > b.tac && a.shares < b.shares, said);
    await p.press('do-in', 'get-token'); await p.click('[data-vt-step="1"]'); await p.go(); await p.click('#vt-do-trade'); await p.click('#vt-mode-sell'); await p.click('#vt-get-eth'); await p.type('amount', '0.4'); S = await state(); b = await wallet(B, S); const was = p.sent.length, q = V.planSellShares(S, b, { amount: (4n * E) / 10n, pay: 'eth' }); said = await p.go(); a = await wallet(B);
    ok('vHABIT sold for ETH: one approval, one call', p.sent.length === was + 2 && b.shares - a.shares === (4n * E) / 10n && a.eth > b.eth && /Sold for about [\d.]+ ETH/.test(said), said); ok('the TAC over is exactly what it said, and the ETH too but for the gas', a.tac - b.tac === q.tac && b.eth + q.eth - a.eth < E / 100n && b.eth + q.eth > a.eth, `${V.text(q.eth, 5)} ETH, ${V.text(q.tac)} TAC`); await p.close();
  },
  async pool() {
    const C = who(0xc3); await scene(C, { give: 8, tacs: 3000n * E, eths: 2 }); const p = await open(C); await p.press('mode-pool', 'add-nft'); await p.type('count', '4'); await p.click('#vt-beside'); let S = await state(), b = await wallet(C, S), said = await p.go(), a = await wallet(C), S2 = await state(); ok('four nuns and their TAC, the price as it was', a.nuns === 4n && a.lp > 0n && near(V.priceOf(S2.pool), V.priceOf(S.pool)) && near(b.tac - a.tac, 386n * E), said);
    await p.press('add-eth'); await p.type('eth', '0.05'); b = a; said = await p.go(); a = await wallet(C); ok('ETH alone', a.lp > b.lp && b.eth - a.eth > E / 20n && a.nuns === b.nuns, said); await p.press('add-tac'); await p.type('tac', '100'); b = a; said = await p.go(); a = await wallet(C); ok('TAC alone', a.lp > b.lp && b.tac - a.tac > 99n * E && b.tac - a.tac <= 100n * E && a.nuns === b.nuns, said); await p.press('pool-out', 'pc-25'); b = a; said = await p.go(); a = await wallet(C); ok('a quarter out as both', a.lp === b.lp - b.lp / 4n && a.shares > b.shares && a.tac > b.tac, said);
    await p.press('side-tac', 'pc-50'); b = a; said = await p.go(); a = await wallet(C); ok('half of what is left as TAC', a.lp === b.lp - b.lp / 2n && a.shares === b.shares && a.tac > b.tac, said); await p.press('pc-100', 'side-both', 'nfts'); await p.type('count', '99'); b = a; said = await p.go(); a = await wallet(C); ok('the rest, with nuns', a.lp === 0n && a.nuns > b.nuns, said); await p.close();
  },
  async guard() {
    const D = who(0xd4), X = who(0xe5), { inside } = await scene(D, { give: 6, tacs: 1000n * E, eths: 4 }); await eth(X, 50); await tac(X, 5000n * E); const by = async (f) => { const S = await state(), q = f(S, await wallet(X, S)); if (q.error) throw new Error(q.error); for (const c of q.calls) await send(X, c); }, p = await open(D, { batch: true });
    await p.pick(inside[2]); await by((S, m) => V.planTake(S, m, { ids: [inside[2]], deadline: 2n ** 60n })); let said = await p.page.isDisabled('#vt-go') ? 'let go by itself' : await p.go(); ok('a nun someone else took meanwhile is not paid for', /no longer in the vault|by itself/.test(said) && !p.sent.length, said);
    await p.pick(inside[4]); let b = await wallet(D); p.W.before = () => by((S, m) => V.planBuyShares(S, m, { amount: 2n * E, deadline: 2n ** 60n })); said = await p.go(); let a = await wallet(D); ok('a price that ran away while the wallet was open is refused, and nothing is paid', /nothing was taken/.test(said) && a.nuns === b.nuns && b.eth - a.eth < E / 1000n, said);
    p.W.refuse = () => true; said = await p.go(); ok('declined in the wallet', /declined|rejected/i.test(said), said); p.W.refuse = null;
    await p.press('mode-sell', 'get-tac'); await p.click('[data-vt-step="1"]'); b = await wallet(D); said = await p.go(); a = await wallet(D); ok('one confirmation where the wallet sends calls together', a.nuns === b.nuns - 1n && a.tac > b.tac && p.W.batch.length === 4, said);
    await p.press('mode-pool', 'add-nft'); await p.click('[data-vt-step="1"]'); await p.type('tac', '50'); await p.type('eth', '0.03'); b = a; said = await p.go(); a = await wallet(D); ok('nuns, TAC and ETH into the pool at once', a.lp > b.lp && a.nuns === b.nuns - 1n && b.tac - a.tac > 49n * E && b.eth - a.eth > (3n * E) / 100n, said); await p.close();
  },
};

const bin = existsSync(`${homedir()}/.foundry/bin/anvil`) ? `${homedir()}/.foundry/bin/anvil` : 'anvil', head = Number(await ask(UP, 'eth_blockNumber')) - 3, block = Number(process.env.BLOCK || head);
const anvil = spawn(bin, ['--fork-url', UP, '--fork-block-number', String(block), '--port', String(PORT), '--chain-id', '1', '--auto-impersonate', '--silent', '--retries', '8', '--timeout', '45000'], { stdio: 'ignore' }); let left = false;
const leave = (code) => { if (!left) { left = true; anvil.kill('SIGINT'); } process.exit(code); }; for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => leave(1));
try {
  for (let i = 0; ; i++) { try { await rpc('eth_blockNumber'); break; } catch (e) { if (i > 80) throw e; await nap(250); } }
  // who holds each nun is read in four calls and put in the fork, where OpenZeppelin's ERC721 keeps it: it would fetch a thousand slots one by one
  const own = await holders(UP, '0x' + block.toString(16)), slot = (n) => '0x' + Buffer.from(keccak_256(Buffer.from(w(n) + w(2), 'hex'))).toString('hex'); if (BigInt(await rpc('eth_getStorageAt', [NFT, slot(1), 'latest'])) !== BigInt(own[0])) throw new Error('the collection keeps its owners elsewhere');
  for (let i = 0; i < 1000; i++) await rpc('anvil_setStorageAt', [NFT, slot(i + 1), '0x' + w(own[i])]);
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }); let clean = await rpc('evm_snapshot');
  if ((await state()).pool) throw new Error('the vault has a pool by now: this suite opens the first one, so fork from before it (BLOCK=26732091)');
  for (const [name, f] of Object.entries(journeys).filter(([n]) => n.includes(only))) { const t = Date.now(); console.log(`# ${name}`); try { await f(); } catch (e) { ok(name, false, String(e.message).split('\n').slice(0, 3).join(' ')); } console.log(`  ${((Date.now() - t) / 1000).toFixed(1)}s`); await rpc('evm_revert', [clean]); clean = await rpc('evm_snapshot'); }
} catch (e) { ok('the fork', false, e.message); }
await browser?.close(); console.log(bad ? `${bad} failed` : 'the vault view: what it says is what happens'); leave(bad ? 1 : 0);
