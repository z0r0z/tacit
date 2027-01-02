#!/usr/bin/env node
// The shop's Zombis tab (dapp/shop/cards.js, cards-app.js) in a real browser under the page's own CSP, against an anvil fork of mainnet where TacitShop is deployed
// beside the live TAC, confidential pool, TAC reserve, buyback, Project Zombi and zOrgz. A real Zombi, a real Zorgified Zombi and a real zOrg are moved to a fresh seller,
// who finds them under Your cards and lists them (the collections' approvals and the posts sent one by one by a wallet that cannot send calls together), changes a price
// (the old listing called back and the new one posted); a buyer then buys one for ETH to a fresh address and one for TAC with a permit, is told when it holds too little,
// meets a card whose seller withdrew the shop's approval, and the seller calls one back. Before the shop is deployed the tab says it opens after review. A phone too.
//
//   SHOP_ARTIFACT=<forge artifact of TacitShop> PLAYWRIGHT=/Users/z/zFi/node_modules/playwright-core node tests/shop-cards-page.mjs
//   (Node 20+; needs anvil and cast; FORK=<mainnet RPC that serves recent state>, SHOTS=<dir> saves screenshots)
import { createRequire } from 'node:module';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
// Which shop this run exercises. Both are open on the site: SHOP_V=2 (the default) deploys the royalty shop and serves it as the only board, SHOP_V=1 the first shop.
// The page's own code decides which board a new listing is signed for, so the same scenes run either way; what differs is the shape of the listing and its selectors.
const SHOP_V = process.env.SHOP_V === '1' ? '1' : '2';
// The selectors of the calls that carry a listing: a different function at each shop, because the royalty shop's listing carries two more words.
const SEL = SHOP_V === '2'
  ? { post: '0x072ee7b4', buy: '0x769ac888', buyWithTac: '0xba1fdc83', fill: '0x3144d460', cancel: '0x0f509722' }
  : { post: '0x1f215b02', buy: '0xe39f80ab', buyWithTac: '0x1ebd4866', fill: '0xfae4b389', cancel: '0x3cdc4632' };
const ARTIFACT = process.env.SHOP_ARTIFACT || new URL(SHOP_V === '2' ? '../contracts/out/TacitShopV2.sol/TacitShopV2.json' : '../contracts/out/TacitShop.sol/TacitShop.json', import.meta.url).pathname;
const FORK = process.env.FORK || 'https://ethereum-rpc.publicnode.com', SHOTS = process.env.SHOTS || null;   // fast per-slot state for the fork's many reads (the Zombi logs it needs are recent enough)
const PORT = 22000 + Math.floor(Math.random() * 1000), WEB = PORT + 1, ANVIL = `http://127.0.0.1:${PORT}`;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
if (!existsSync(ARTIFACT)) { console.error(`no shop artifact at ${ARTIFACT} (set SHOP_ARTIFACT)`); process.exit(2); }

const anvil = spawn('anvil', ['--port', String(PORT), '--fork-url', FORK, '--chain-id', '1', '--silent', '--no-rate-limit'], { stdio: 'ignore' });
let server;
process.on('exit', () => anvil.kill('SIGKILL'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; ; i++) {
  try { await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' })).json(); break; }
  catch { if (i > 120) throw new Error('anvil did not start'); await sleep(500); }
}

// the shop's address is set into cards.js as it is served (the deployed page carries it once the shop is live); `patch` off serves the file as it is
const patch = { on: true, shop: null, from: 0, zap: null };
// the private buy's Tacit key and pool module, stood in for: a key that is open, a tETH note, the relay's fee quote, and an unwrap that pays the box (window.__payBox,
// which sends the payout to it on the fork, as the relay's settle would)
const stubs = { on: false };
const KEY_STUB = `export function makeKeySession() { return { unlocked: true, key: { mode: 'eth', address: '0x00000000000000000000000000000000000000e1' }, priv: () => new Uint8Array(32).fill(7), ready: async () => {}, lock() {}, onChange() { return () => {}; } }; }
export async function signInSheet() {} export function pickWalletSheet() {} export const Cancelled = {};`;
const POOL_STUB = `const T = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
export async function getUx() { return {
  relay: { useSealer(fn) { window.__sealed = typeof fn === 'function'; } },
  balance: async () => ({ byAsset: { [T]: { value: '100005000', notes: [{ value: '100000000', asset: T }, { value: '5000', asset: T }] } } }),
  quoteOpFee: async () => 20000n,
  quoteUnwrapFee: (u, t, o) => { const f = BigInt(u) * 30n / 10000n; return { fee: f > o.minFee ? f : o.minFee }; },
  sendUnwrap: async (a) => { const out = (BigInt(a.amount) - BigInt(a.feeOpts.minFee)) * 10n ** 10n; await window.__payBox(a.recipient, out.toString()); window.__unwraps = [...(window.__unwraps || []), { to: a.recipient, amount: String(a.amount), fee: String(a.feeOpts.minFee), bps: a.feeOpts.feeBps, note: a.note.value }]; return { txHash: '0x' + '11'.repeat(32) }; },
}; }`;
// the private route, stood in for by plain fetches (the route's own sealing is tested with private-route.js); the test still sees every request. What a wallet's own NFTs and its picture are
// asked for by is marked, and stood in for from the start: the same asked without the mark is asked in the open.
const NFT_STUB = `export const nftFetch = () => (u, i) => fetch(u + (u.includes('?') ? '&' : '?') + 'by=route', i); export const ownFetch = () => () => Promise.reject(Object.assign(new Error('not here'), { routeDown: true }));`;
const ROUTE_STUB = `export const apiFetch = () => (u, i) => fetch(u, i); export const walletRpcFetch = () => (u, i) => fetch(u, i); ${NFT_STUB}`;
const posted = [];
const holdings = { on: false, cards: [] };
// the sales service, stood in for: zOrg #3 sold for 0.025 ETH two hours ago, a Zombi and another zOrg before that
const NOWS = Math.floor(Date.now() / 1000);
const salesFeed = [{ c: '0x00000000008835cef3e0d2333695f288ee6b63a6', id: '3', eth: true, price: '25000000000000000', fee: '250000000000000', at: NOWS - 7200 },
  { c: '0x000000000000765241e6295cd414deabd647a1a1', id: '266', eth: false, price: '12000000000000000000', fee: '120000000000000000', at: NOWS - 5 * 3600 },
  { c: '0x00000000008835cef3e0d2333695f288ee6b63a6', id: '12', eth: true, price: '30000000000000000', fee: '300000000000000', at: NOWS - 2 * 86400 }];
const salesStats = { count: 7, tac: { count: 4, volume: '80000000000000000000' }, eth: { count: 3, volume: '90000000000000000' }, byCollection: {} };
// what buying and listing earn, as the API says it (worker/src/shop-points.js): a Zombi usually goes for 40 TAC, a zOrg for 2, and nothing is known of the Zorgified yet
const EARN = { on: true, lastDay: 20898, fair: { zombi: { wei: String(40n * 10n ** 18n), known: true }, zorgz: { wei: String(2n * 10n ** 18n), known: true } }, recent: [] };
const pfpDb = {}, pfpPosts = [];     // the profile-picture service, stood in for: what was posted, and what it answers
// rarity ranks as tacit-api serves them (a few ids ranked; the rest unranked)
const RANKS = { zombi: { n: 9927, ranks: {} }, zorgified: { n: 73, ranks: { 1001410: 5 } }, zorgz: { n: 10000, ranks: { 1: 900, 3: 12, 4: 5000, 5: 7000 } } };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = p.endsWith('/') ? join(f, 'index.html') : join(DAPP, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  let body = readFileSync(f);
  if (stubs.on && p === '/trade/key.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(KEY_STUB); }
  if (stubs.on && p === '/private-route.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(ROUTE_STUB); }
  if (p === '/private-route.js' && !req.url.endsWith('?real')) { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(`export * from '/private-route.js?real'; ${NFT_STUB}`); }
  if (stubs.on && p === '/trade/poolux.js') { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' }); return res.end(POOL_STUB); }
  if (p === '/shop/cards.js') {
    // the board under test is the one the page is given; the other is served as none, so the page runs on one shop against this anvil
    const live = patch.on && patch.shop ? `'${patch.shop.toLowerCase()}'` : 'null';
    body = String(body)
      .replace(/export const CARDS_SHOP = [^;]*;/, `export const CARDS_SHOP = ${SHOP_V === '1' ? live : 'null'};`)
      .replace(/export const CARDS_SHOP_V2 = [^;]*;/, `export const CARDS_SHOP_V2 = ${SHOP_V === '2' ? live : 'null'};`)
      .replace(/export const PRIVATE_VERSIONS = [^;]*;/, "export const PRIVATE_VERSIONS = ['1', '2'];");   // (this file stands in for the relay, at either shop)
    if (patch.on && patch.shop) {
      // (each shop has its own zap, which holds that shop's address for good: the live ones would refuse a listing signed for the shop under test, so neither is served)
      const zap = patch.zap ? `'${patch.zap.toLowerCase()}'` : 'null';
      body = String(body).replace(/export const CARD_ZAP = [^;]*;/, `export const CARD_ZAP = ${SHOP_V === '1' ? zap : 'null'};`)
        .replace(/export const CARD_ZAP_V2 = [^;]*;/, `export const CARD_ZAP_V2 = ${SHOP_V === '2' ? zap : 'null'};`)
        .replace(/export const CARDS_FROM_BLOCK = \d+;/, `export const CARDS_FROM_BLOCK = ${patch.from};`)
        .replace(/export const CARDS_V2_FROM_BLOCK = \d+;/, `export const CARDS_V2_FROM_BLOCK = ${patch.from};`);
    }
  }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}).listen(WEB);

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const until = (page, fn, arg, timeout = 180000) => page.waitForFunction(fn, arg, { timeout });
const text = (page, sel) => page.evaluate((s) => (document.querySelector(s)?.textContent || '').replace(/\s+/g, ' ').trim(), sel);
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const rpcA = async (method, params = []) => {
  const j = await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message}`), { rpc: j.error });
  return j.result;
};

const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const CTAC = '0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b', TETH = '0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34';
const RESERVE = '0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2', BUYBACK = '0x6919cbEf0e70AFFA02Ae02c86c532A137154f250', CHAIN = '0x00000000000A9147fFd8d41D152d730cA5F84E6c';
const ZOMBI = '0x000000000000765241E6295cd414DEaBd647A1a1', ZORGZ = '0x00000000008835ceF3E0D2333695f288Ee6b63A6', HYBRID = 1001410n, E18 = 10n ** 18n;
const COLLECTION_REQUESTS = '0x549Bf3E2Ab56827FC0F3162cf414B796C09B3Ea8', BAYC = '0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D';   // a real, unrelated ERC-721 the shop never sells
const word = (v) => BigInt(v).toString(16).padStart(64, '0'), aw = (a) => a.slice(2).toLowerCase().padStart(64, '0');
const read = async (to, data) => BigInt(await rpcA('eth_call', [{ to, data }, 'latest']));
const tacBal = (a) => read(TAC, '0x70a08231' + aw(a));
const ethBal = async (a) => BigInt(await rpcA('eth_getBalance', [a, 'latest']));
const ownerOf = async (c, id) => { try { return '0x' + (await rpcA('eth_call', [{ to: c, data: '0x6352211e' + word(id) }, 'latest'])).slice(-40); } catch { return null; } };
const setTac = (who, amount) => rpcA('anvil_setStorageAt', [TAC, cast('keccak', '0x' + who.slice(2).toLowerCase() + '0000000000000000' + '87a211a2'), '0x' + word(amount)]);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

async function sendAs(from, to, data, value = 0n) {
  await rpcA('anvil_impersonateAccount', [from]);
  await rpcA('anvil_setBalance', [from, '0x' + (10n * E18 + (await ethBal(from))).toString(16)]);
  const h = await rpcA('eth_sendTransaction', [{ from, ...(to ? { to } : {}), data, gas: '0x989680', ...(value ? { value: '0x' + value.toString(16) } : {}) }]);
  for (let i = 0; i < 60; i++) {
    await rpcA('evm_mine', []).catch(() => {});
    const r = await rpcA('eth_getTransactionReceipt', [h]);
    if (r) { if (r.status !== '0x1') throw new Error(`${to} ${String(data).slice(0, 10)} reverted: ${h}`); return r; }
    await sleep(250);
  }
  throw new Error('not mined: ' + h);
}
async function fundedWallet(eth, tac = 0n) {
  const j = JSON.parse(cast('wallet', 'new', '--json'))[0], who = j.address;
  people.push(who.slice(2).toLowerCase());
  await rpcA('anvil_setBalance', [who, '0x' + eth.toString(16)]);
  if (tac) await setTac(who, tac);
  await rpcA('anvil_impersonateAccount', [who]);
  return { account: who, key: j.private_key };
}

// A wallet in the page: window.ethereum as an EIP-1193 provider that signs typed data with a real key and sends through the fork; it cannot send calls together.
async function stubWallet(ctx, w) {
  const log = { account: w.account, key: w.key, sends: [], typed: [], connects: 0 };
  await ctx.exposeFunction('__wallet', async (method, params) => {
    if (method === 'eth_requestAccounts') { log.connects++; return [log.account]; }
    if (method === 'eth_accounts') return [log.account];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'personal_sign') { log.signed = (log.signed || 0) + 1; return cast('wallet', 'sign', '--private-key', log.key, Buffer.from(params[0].slice(2), 'hex').toString('utf8')); }
    if (method === 'eth_signTypedData_v4') { log.typed.push(JSON.parse(params[1])); return cast('wallet', 'sign', '--private-key', log.key, '--data', params[1]); }
    if (method === 'eth_sendTransaction') {
      log.sends.push(params[0]);
      const h = await rpcA('eth_sendTransaction', [{ ...params[0], gas: '0xb71b00' }]);
      (async () => { for (let i = 0; i < 40; i++) { await sleep(1500); if (await rpcA('eth_getTransactionReceipt', [h]).catch(() => null)) return; await rpcA('evm_mine', []).catch(() => {}); } })();
      return h;
    }
    throw Object.assign(new Error(`the stub wallet does not do ${method}`), { code: 4200 });
  });
  // the coins that say what was earned (reward-pop.js), kept as they come
  await ctx.addInitScript(() => { window.__pops = []; new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((x) => { if (x.classList?.contains('rpop')) window.__pops.push(x.textContent.replace(/\s+/g, ' ').trim()); }))).observe(document, { childList: true, subtree: true }); });
  await ctx.addInitScript(() => { window.__h = {}; window.ethereum = { isStub: true, request: ({ method, params }) => window.__wallet(method, params), on(ev, fn) { window.__h[ev] = fn; }, removeListener() {} }; });
  return log;
}

const stray = [], people = [], named = [];     // what was asked of anyone else; every wallet of this run, by address; and what named one of them to our API in the open
async function openPage(viewport, wallet = null, hash = '#zombis') {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});   // CHROME: a Chrome on this machine, when playwright's own is not installed
  const ctx = await browser.newContext({ viewport, colorScheme: 'light' });
  const walletLog = wallet ? await stubWallet(ctx, wallet) : null;
  await ctx.route(/^https:\/\//, async (route) => {
    const req = route.request(), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = req.postData() || '', marked = /[?&]by=route$/.test(req.url());
    if (/^https:\/\/api\.tacit\.finance\/(nft\/(holdings|art)|profile\/pfps?)\b/.test(req.url()) && !marked && people.some((a) => (req.url() + body).toLowerCase().includes(a))) named.push(req.url());
    if (req.method() === 'GET' && req.url().startsWith('https://api.tacit.finance/nft/rarity')) {
      const g = new URL(req.url()).searchParams.get('group');
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, group: g, ...(RANKS[g] || { n: 0, ranks: {} }) }) });
    }
    if (req.method() === 'GET' && req.url().startsWith('https://api.tacit.finance/nft/holdings')) return holdings.on
      ? route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, cards: holdings.cards }) })
      : route.fulfill({ status: 503, contentType: 'application/json', headers: cors, body: '{"ok":false}' });
    if (req.method() === 'GET' && req.url().startsWith('https://api.tacit.finance/shop/sales')) {
      const q = new URL(req.url()).searchParams, one = q.get('c') && q.get('id') != null;
      const rows = one ? salesFeed.filter((x) => x.c === q.get('c').toLowerCase() && x.id === q.get('id')) : salesFeed;
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, sales: rows, stats: salesStats, block: 1 }) });
    }
    if (req.method() === 'GET' && req.url() === 'https://api.tacit.finance/shop/points') return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(EARN) });
    if (req.method() === 'GET' && req.url().startsWith('https://api.tacit.finance/profile/pfps')) {
      const owners = (new URL(req.url()).searchParams.get('owners') || '').split(',');
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, pfps: Object.fromEntries(owners.filter((o) => pfpDb[o.toLowerCase()]).map((o) => [o.toLowerCase(), pfpDb[o.toLowerCase()]])) }) });
    }
    if (req.method() === 'POST' && req.url() === 'https://api.tacit.finance/profile/pfp?by=route') { const b = JSON.parse(body); pfpPosts.push(b); pfpDb[b.owner] = b.collection ? { c: b.collection, id: b.tokenId } : undefined; return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, ...(b.sig ? { token: 'a'.repeat(64) } : {}) }) }); }
    if (req.method() === 'GET' && req.url().startsWith('https://api.tacit.finance/nft/art')) return route.fulfill({ status: 503, contentType: 'application/json', headers: cors, body: '{"ok":false}' });   // the card's own contract is asked, as when the server is down
    if (req.method() === 'POST' && req.url() === 'https://api.tacit.finance/shop/order') { posted.push(JSON.parse(body)); return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, id: '0x' + '22'.repeat(32) }) }); }
    // the site's own node list (trade/rpc.js asks tacit-api for community fee nodes on every page): its own host, nothing of the order in it
    if (req.method() === 'GET' && /^https:\/\/api\.tacit\.finance\/nodes\//.test(req.url())) return route.fulfill({ status: 404, headers: cors, body: '' });
    // the site's own API for what is the same for everyone (the shelf, its prices, a card's history): down here, so the page reads the chain. One that names a wallet is not let through
    if (req.method() === 'GET' && /^https:\/\/api\.tacit\.finance\/(shop\/(shelf|cards-scan|listings|market|vaults|vault\/activity)|nft\/history)(\?|$)/.test(req.url()) && !people.some((a) => req.url().toLowerCase().includes(a))) return route.fulfill({ status: 404, headers: cors, body: '' });
    if (req.method() !== 'POST' || !/"jsonrpc"/.test(body)) { stray.push(req.url()); return route.fulfill({ status: 404, headers: cors, body: '' }); }
    try {
      const r = await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
      await route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: await r.text() });
    } catch (e) { await route.fulfill({ status: 502, headers: cors, body: JSON.stringify({ error: e.message }) }).catch(() => {}); }
  });
  await ctx.exposeFunction('__payBox', async (to, wei) => { const funder = await fundedWallet(10n * E18); await sendAs(funder.account, to, '0x', BigInt(wei)); });
  const page = await ctx.newPage(), errors = [], blocked = [];
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error') { const t = m.text(); if (/favicon|Failed to load resource/i.test(t)) return; (/Content Security Policy|Refused to/i.test(t) ? blocked : errors).push(t); } });
  await page.goto(`http://127.0.0.1:${WEB}/shop/${hash}`);
  return { browser, page, errors, blocked, walletLog };
}
const tiles = (p, sel) => p.$$eval(`${sel} .card[data-id], ${sel} .card[data-k]`, (a) => a.map((c) => ({ id: c.dataset.id || c.dataset.k, name: c.querySelector('.cname b')?.textContent.trim(), small: c.querySelector('.cflags')?.textContent.replace(/\s+/g, ' ').trim() || c.querySelector('.cprice.q')?.textContent.trim() || '',
  buttons: [...c.querySelectorAll('.cbuy button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
  prices: [...c.querySelectorAll('.cprice')].map((b) => { const k = b.cloneNode(true); k.querySelector('.usd')?.remove(); return k.textContent.replace(/\s+/g, ' ').trim(); }),
  usd: [...c.querySelectorAll('.cprice .usd')].map((u) => u.textContent.trim()), img: !!c.querySelector('img.art[src^="data:image/"]') })));
// the tab's views: Items, Order book, Activity, Your NFTs. A card's page that is open is closed first (the shop behind one takes no presses).
const shut = async (p) => { if (await p.evaluate(() => document.querySelector('#cmodal')?.open)) { await p.keyboard.press('Escape'); await until(p, () => !document.querySelector('#cmodal')?.open, null, 10000); } };
const pane = async (p, name) => { await shut(p); await p.click(`.panes [data-pane="${name}"]`); };
const popped = (p, re) => until(p, (s) => window.__pops.some((x) => new RegExp(s).test(x)), re.source, 10000).then(() => true, () => false);
const noteHas = (p, re, timeout = 180000) => until(p, (s) => new RegExp(s, 'i').test(document.querySelector('#cnote')?.textContent || ''), re.source, timeout);
const shot = (p, name) => (SHOTS ? p.screenshot({ path: join(SHOTS, name + '.png'), fullPage: true }) : null);

let r0, r1, r2, r3;
try {
  // ---- the shop on the fork, from its artifact, as the deploy will make it
  const art = JSON.parse(readFileSync(ARTIFACT, 'utf8')), code = art.bytecode?.object || art.bytecode;
  const deployer = await fundedWallet(10n * E18);
  const args = cast('abi-encode', 'f(address,address,address,bytes32,bytes32,address,address,address,uint256,address[])', deployer.account, TAC, POOL, CTAC, TETH, RESERVE, BUYBACK, CHAIN, '100', `[${ZOMBI},${ZORGZ}]`);
  const rc = await sendAs(deployer.account, null, code + args.slice(2));
  patch.shop = rc.contractAddress; patch.from = Number(BigInt(rc.blockNumber));
  // CardZap beside it, on the real zRouter and TAC (served to the page only where the test turns it on)
  // CardZap holds the first shop's listing shape and its address for good, so there is no zap for the royalty shop: a card priced in TAC is then paid for with ETH in
  // two steps (swap into the buyer's own wallet, then buy), which this test exercises in both runs.
  let ZAP = null;
  if (SHOP_V === '1') {
    const zapArt = JSON.parse(readFileSync(new URL('../contracts/out/CardZap.sol/CardZap.json', import.meta.url).pathname, 'utf8'));
    const zrc = await sendAs(deployer.account, null, (zapArt.bytecode?.object || zapArt.bytecode) + cast('abi-encode', 'f(address,address,address)', '0x000000000000FB114709235f1ccBFfb925F600e4', TAC, patch.shop).slice(2));
    ZAP = zrc.contractAddress;
  }
  ok(/^0x[0-9a-f]{40}$/i.test(patch.shop), `the ${SHOP_V === '2' ? 'royalty ' : ''}shop is deployed on the fork at ${patch.shop}`);

  // ---- before the shop is live: the tab says when it opens
  patch.on = false;
  r0 = await openPage({ width: 1280, height: 900 }, null);
  await until(r0.page, () => /outside review/.test(document.querySelector('#cards')?.textContent || ''));
  ok(!(await r0.page.$('#cards').then((e) => e.isHidden())) && (await r0.page.$('#tab-addresses').then((e) => e.isHidden())), 'the shop opens on the NFTs tab, the addresses hidden');
  ok((await r0.page.$$eval('#tabs [data-tab]', (a) => a.map((b) => b.dataset.tab))).join() === 'cards,addresses', 'NFTs is the first tab');
  ok(/opens once its contract has had an outside review/.test(await text(r0.page, '#cards')), 'before the shop is deployed the tab says it opens after review');
  await r0.page.click('[data-tab="addresses"]');
  ok(!(await r0.page.$('#tab-addresses').then((e) => e.isHidden())) && (await r0.page.$('#cards').then((e) => e.isHidden())) && (await r0.page.evaluate(() => location.hash)) === '#addresses', 'the Addresses tab shows the vanity shelf, at #addresses');
  await r0.page.click('[data-tab="cards"]');
  ok(!(await r0.page.$('#cards').then((e) => e.isHidden())) && (await r0.page.evaluate(() => location.hash)) === '', 'and Zombis again, with the hash dropped');
  ok(r0.errors.length === 0 && r0.blocked.length === 0, `no page errors or CSP refusals (${[...r0.errors, ...r0.blocked].join(' | ').slice(0, 300)})`);
  await r0.browser.close(); r0 = null;
  patch.on = true;

  // ---- a seller with three real cards: a Zombi (low id, so the scan finds it early), the Zorgified #1410 and zOrg #1
  let zid = 1n, zholder = null;
  for (; zid < 200n; zid++) { zholder = await ownerOf(ZOMBI, zid); if (zholder) break; }
  const seller = await fundedWallet(1n * E18);
  for (const [c, id] of [[ZOMBI, zid], [ZOMBI, HYBRID], [ZORGZ, 1n], [ZORGZ, 3n], [ZORGZ, 4n], [ZORGZ, 5n]]) {
    const holder = await ownerOf(c, id);
    await sendAs(holder, c, '0x23b872dd' + aw(holder) + aw(seller.account) + word(id));
  }
  ok(same(await ownerOf(ZOMBI, zid), seller.account) && same(await ownerOf(ZOMBI, HYBRID), seller.account) && same(await ownerOf(ZORGZ, 1n), seller.account), `the seller holds Zombi #${zid}, Zorgified #1410 and zOrg #1`);

  r1 = await openPage({ width: 1280, height: 900 }, seller);
  const s = r1.page, SW = r1.walletLog;
  await until(s, () => /for sale right now|Nothing for sale right now/.test(document.querySelector('#cards')?.textContent || ''));
  ok(true, 'with the shop live and nothing posted, the shelf says nothing is for sale');
  // the holdings index answers (the way a wallet's cards are found); the slow scan of every id is the fallback when it does not, and is slow on a cold fork
  holdings.on = true; holdings.cards = [[ZOMBI, zid], [ZOMBI, HYBRID], [ZORGZ, 1n], [ZORGZ, 3n], [ZORGZ, 4n], [ZORGZ, 5n]].map(([collection, id]) => ({ collection, tokenId: String(id) }));
  await pane(s, 'yours');
  await s.click('#mconnect');
  await until(s, () => document.querySelectorAll('#mine .card').length === 6, null, 240000);
  holdings.on = false;
  // a card as the wallet's picture, from its page: one free signature, then the face by the wallet chip
  const pk = (await tiles(s, '#mine')).find((x) => x.name === 'zOrg #3').id;
  await s.click(`#mine .artlink[data-view-k="${pk}"]`);
  await until(s, () => !!document.querySelector('#cmodal [data-usepfp]'), null, 30000);
  await s.click('#cmodal [data-usepfp]');
  await until(s, () => /Your picture/.test(document.querySelector('#cmodal [data-usepfp]')?.textContent || ''), null, 60000);
  ok(pfpPosts.length === 1 && pfpPosts[0].owner === seller.account.toLowerCase() && same(pfpPosts[0].collection, ZORGZ) && pfpPosts[0].tokenId === '3' && /^0x[0-9a-f]{130}$/i.test(pfpPosts[0].sig) && SW.signed === 1, 'Use as my picture signs once (a free message) and posts the card and the signature');
  const msg = `Tacit profile picture\n\nAddress: ${seller.account.toLowerCase()}\nPicture: ${ZORGZ.toLowerCase()} #3\nTime: ${pfpPosts[0].at}\n\nSigning costs nothing and sends no transaction. It only sets this picture.`;
  ok(cast('wallet', 'verify', '--address', seller.account, msg, pfpPosts[0].sig).includes('Validation succeeded'), 'the signature is over exactly the message the server rebuilds');
  await until(s, () => !!document.querySelector('#wallet-pfp[src^="data:image/svg"]'), null, 30000);
  ok(await s.$eval('#wallet-pfp', (i) => i.width === 18), 'the chosen card shows by the wallet chip');
  await s.keyboard.press('Escape');
  await until(s, () => !document.querySelector('#cmodal')?.open, null, 10000);
  let mine = await tiles(s, '#mine');
  ok(mine.map((x) => x.name).sort().join() === [`Zombi #${zid}`, 'Zorgified #1410', 'zOrg #1', 'zOrg #3', 'zOrg #4', 'zOrg #5'].sort().join() && mine.every((x) => x.small === 'Not listed' && x.buttons[0] === 'Sell'), `Your cards finds the six (from the holdings index), each Not listed with Sell (${mine.map((x) => x.name).join(', ')})`);
  ok(await s.evaluate(() => [...document.querySelectorAll('#mine .art')].every((a) => a.tagName !== 'IMG' || /^data:image\//.test(a.getAttribute('src') || ''))), 'no card ever shows an image without a source (a skeleton until the art arrives)');
  await until(s, () => { const a = [...document.querySelectorAll('#mine .art')]; a.find((x) => x.tagName !== 'IMG')?.scrollIntoView({ block: 'center' }); return a.length > 0 && a.every((x) => x.tagName === 'IMG' && /^data:image\//.test(x.getAttribute('src') || '')); }, null, 180000);
  ok(true, 'each card shows its own on-chain art, swapped in for its skeleton');
  await shot(s, '1-your-cards');

  // list the Zombi for 50 TAC or 0.02 ETH: the collection's approval, then the post
  const sellFor = async (name, tac, eth, days = '7', submit = true) => {
    await pane(s, 'yours');
    await until(s, (nm) => [...document.querySelectorAll('#mine .card .cname b')].some((x) => x.textContent.trim() === nm), name);
    const k = (await tiles(s, '#mine')).find((x) => x.name === name).id;
    await s.click(`#mine [data-sell="${k}"]`);
    await s.waitForSelector('#cmodal #sellform');
    // one price by default (TAC, or the ETH choice); both prices through Advanced
    if (tac && eth) { await s.click('#sellmore'); await s.fill('#sellform [name=tac]', tac); await s.fill('#sellform [name=eth]', eth); }
    else if (eth) { await s.check('#sellform input[name=cur][value=eth]'); await s.fill('#sellform [name=eth]', eth); }
    else if (tac) await s.fill('#sellform [name=tac]', tac);
    await s.selectOption('#sellform [name=days]', days);
    if (submit) await s.click('#sellform button[type=submit]');
  };
  await sellFor(`Zombi #${zid}`, '', '', '7', false);
  ok(await s.$eval('#sellform button[type=submit]', (b) => b.disabled) && /Enter a price/.test(await text(s, '#sellsum')), 'with no price the form says to name one and List it cannot be pressed');
  await s.fill('#sellform [name=tac]', '1.123456789');
  ok(await s.$eval('#sellform button[type=submit]', (b) => b.disabled) && /at most eight decimals/.test(await text(s, '#sellsum')), 'a price finer than eight decimals is refused before anything is asked');
  ok(await s.$eval('#sellform input[name=cur][value=tac]', (i) => i.checked) && !(await s.$('#sellform [name=eth]')), 'the form starts with one price, in TAC, and a toggle for ETH');
  await s.fill('#sellform [name=tac]', '50');
  ok(/^You receive\s*49\.5 TAC/.test(await text(s, '#sellrecv')) && /the shop keeps 1%/.test(await text(s, '#sellsum')), 'one price: the form shows what the seller receives after the 1% fee, and where it is paid');
  await until(s, () => /≈/.test(document.querySelector('#conv-tac')?.textContent || ''), null, 60000).catch(() => {});      // (the market's price, which a slow fork brings late)
  await s.check('#sellform input[name=cur][value=eth]');
  ok(!!(await s.$('#sellform [name=eth]')) && !(await s.$('#sellform [name=tac]')) && /^\d/.test(await s.$eval('#sellform [name=eth]', (i) => i.value)), 'switching to ETH carries the price over as what it is worth');
  await s.check('#sellform input[name=cur][value=tac]');
  await s.fill('#sellform [name=tac]', '50');
  await s.click('#sellmore');
  await s.fill('#sellform [name=eth]', '0.02');
  ok(/^You receive\s*49\.5 TAC[\s\S]*0\.0198 ETH/.test(await text(s, '#sellrecv')) && /close in value/.test(await text(s, '#sellsum')), 'Advanced: both prices, each with what the seller receives');
  ok(/^≈ [\d.,]+ ETH · \$[\d.,]+/.test(await text(s, '#conv-tac')) && /^≈ [\d.,]+ TAC · \$[\d.,]+/.test(await text(s, '#conv-eth')), `each price shows its worth in the other currency and in dollars, live (${await text(s, '#conv-tac')} | ${await text(s, '#conv-eth')})`);
  await s.fill('#sellform [name=eth]', '');
  await s.click('#conv-tac [data-fill="eth"]');
  const filled = await s.$eval('#sellform [name=eth]', (i) => i.value);
  ok(/^\d+(\.\d+)?$/.test(filled) && Number(filled) > 0 && /ETH/.test(await text(s, '#sellrecv')), `"use it for ETH" fills the ETH price with the TAC price's worth (${filled})`);
  await s.fill('#sellform [name=eth]', '0.02');
  ok(/List it for TAC at 60 TAC or less and it earns up to 0\.4 TAC for each full day/.test(await text(s, '#sellform')), 'the form says the dearest TAC price that earns, and what');
  let before = SW.sends.length;
  await s.click('#sellform button[type=submit]');
  await noteHas(s, /^Listed\./, 300000);
  ok(/It earns \+0\.4 TAC for each full day it stays there/.test(await text(s, '#cnote')) && await popped(s, /^\+0\.4\s*TAC a day$/), 'a listing at a fair TAC price says what it earns a day, with the coins');
  const posted1 = SW.sends.slice(before);
  ok(SW.typed.length === 1 && SW.typed[0].primaryType === 'Listing' && SW.typed[0].domain.name === 'TacitShop' && SW.typed[0].domain.version === SHOP_V && same(SW.typed[0].domain.verifyingContract, patch.shop), `the wallet is asked to sign one Listing, in the shop's own domain (version ${SHOP_V})`);
  ok(SW.typed[0].types.Listing.length === (SHOP_V === '2' ? 12 : 10) && (SHOP_V === '1' || SW.typed[0].message.royaltyBps !== undefined), `the listing signed carries ${SHOP_V === '2' ? 'its fee and royalty rates' : 'the first shop\'s ten fields'}`);
  ok(posted1.length === 2 && same(posted1[0].to, ZOMBI) && posted1[0].data.startsWith('0xa22cb465') && same(posted1[1].to, patch.shop) && posted1[1].data.startsWith(SEL.post), 'a wallet that cannot batch sends the collection\'s approval, then the post');
  await shot(s, '1b-listed');
  await pane(s, 'items');
  await until(s, () => document.querySelectorAll('#cards .card[data-id]').length === 1, null, 120000);
  let shelf = await tiles(s, '#cards');
  ok(shelf[0].name === `Zombi #${zid}` && /yours/.test(shelf[0].small) && shelf[0].buttons.join() === 'Take it off sale', 'the seller sees the card on the shelf as theirs, with Take it off sale instead of Buy');

  // the zOrg for ETH only (zOrgz needs its own approval), the Zorgified for TAC only (Zombi already approved: just the post)
  before = SW.sends.length;
  await sellFor('zOrg #1', '', '0.01', '30');
  await noteHas(s, /^Listed\./, 300000);
  ok(SW.sends.length - before === 2 && same(SW.sends[before].to, ZORGZ), 'zOrgz asks for its own approval');
  ok(!/earns/.test(await text(s, '#cnote')), 'a listing with no TAC price is not said to earn');
  before = SW.sends.length;
  await sellFor('Zorgified #1410', '25', '', '1');
  await noteHas(s, /^Listed\./, 300000);
  ok(SW.sends.length - before === 1 && same(SW.sends[before].to, patch.shop), 'a second Zombi needs no new approval: one transaction, the post');

  // a new price for the zOrg: the old listing called back and the new one posted
  before = SW.sends.length;
  await pane(s, 'yours');
  const zk = (await tiles(s, '#mine')).find((x) => x.name === 'zOrg #1');
  ok(zk.buttons[0] === 'Change' && zk.prices.join() === '0.01 ETH' && /30 days left/.test(zk.small), `a listed card says its price and time left, with Change (${JSON.stringify(zk)})`);
  await s.click(`#mine [data-sell="${zk.id}"]`);
  await s.waitForSelector('#cmodal #sellform');
  ok((await s.$eval('#sellform [name=eth]', (i) => i.value)) === '0.01', 'the form starts from the price it has');
  await s.fill('#sellform [name=eth]', '0.015');
  await s.click('#sellform button[type=submit]');
  await noteHas(s, /^Listed\./, 300000);
  ok(SW.sends.length - before === 2 && SW.sends[before].data.startsWith(SEL.cancel) && SW.sends[before + 1].data.startsWith(SEL.post), 'changing a price calls the old listing back, then posts the new one');
  await pane(s, 'items');
  await until(s, () => document.querySelectorAll('#cards .card[data-id]').length === 3, null, 120000);
  before = SW.sends.length;
  await sellFor('zOrg #3', '', '0.03', '7');
  await noteHas(s, /^Listed\./, 300000);
  await sellFor('zOrg #4', '2', '', '7');
  await noteHas(s, /^Listed\./, 300000);
  await sellFor('zOrg #5', '3', '0.05', '7');      // both prices, the ETH one far above what 3 TAC costs through the pool
  await noteHas(s, /^Listed\./, 300000);
  await pane(s, 'items');
  await until(s, () => document.querySelectorAll('#cards .card[data-id]').length === 6, null, 120000);
  await pane(s, 'yours');
  await shot(s, '1c-your-cards-listed');
  await s.click('#mine [data-sell]');
  await s.waitForSelector('#cmodal #sellform');
  await s.fill('#sellform .pricein input', '1,000');
  ok(await s.$eval('#sellform button[type=submit]', (b) => b.disabled) && /write 1000, or 1,000\.00, for a thousand/.test(await text(s, '#sellsum')), '"1,000" is refused, not read as one TAC, and the form says how to write a thousand');
  await s.fill('#sellform .pricein input', '1,000.5');
  ok(/990\.495 TAC/.test(await text(s, '#sellrecv')), 'a price is read in full, and what the seller receives shown');
  await shot(s, '1d-sell-form');
  await s.click('#sellcancel');
  ok(!(await s.$('#sellform')) && await s.evaluate(() => document.querySelector('#cmodal').open), 'Not now puts the form away and leaves the card\'s page open');
  await shut(s);
  ok(r1.errors.length === 0 && r1.blocked.length === 0, `the seller's page: no errors or CSP refusals (${[...r1.errors, ...r1.blocked].join(' | ').slice(0, 300)})`);

  // ---- a buyer
  const buyer = await fundedWallet(2n * E18, 500n * E18), fresh = JSON.parse(cast('wallet', 'new', '--json'))[0].address;
  r2 = await openPage({ width: 1280, height: 900 }, buyer);
  const b = r2.page, BW = r2.walletLog;
  await until(b, () => document.querySelectorAll('#cards .card[data-id]').length === 6);
  shelf = await tiles(b, '#cards');
  const byName = (nm) => shelf.find((x) => x.name === nm);
  ok(byName(`Zombi #${zid}`).prices.join(' | ') === '50 TAC | 0.02 ETH' && byName('zOrg #1').prices.join() === '0.015 ETH' && byName('Zorgified #1410').prices.join() === '25 TAC', `each card shows its prices, the zOrg at its new price (${shelf.map((x) => `${x.name}: ${x.prices.join('/')}`).join('; ')})`);
  ok(shelf.every((x) => x.buttons.join() === 'Buy' && x.usd.length === x.prices.length && x.usd.every((u) => /^\$\d/.test(u))), 'each card has one Buy button, and each price its dollar value');
  ok(/^NFT listings$/.test(await text(b, '#cards h2')), 'the shelf heading no longer lists the collections by name');
  ok((await b.$$eval('#cards .kc[data-kind]', (a) => a.map((c) => c.textContent.replace(/\s+/g, ' ').trim()))).filter((t) => !/ 0$/.test(t)).join() === 'All 6,zOrgz 4,Zombis 1,Zorgified 1', 'the collections, the fullest first, each with its count');
  const chipThumbs = await b.$$eval('#cards .kc[data-kind]', (a) => a.map((c) => ({ kind: c.dataset.kind, hasThumb: !!c.querySelector('.kcthumb') })));
  ok(chipThumbs.find((x) => x.kind === 'all') && !chipThumbs.find((x) => x.kind === 'all').hasThumb, 'the All filter shows no thumbnail (no one card stands for all of them)');
  ok(['zombi', 'zorgified', 'zorgz'].every((k) => chipThumbs.find((x) => x.kind === k)?.hasThumb), 'every other filter shows a small preview of one of its cards, so a kind can be told apart by eye');
  await until(b, () => document.querySelector('#cards .kc[data-kind="zorgz"] .kcthumb img.art'), null, 20000);
  ok(await b.$eval('#cards .kc[data-kind="zorgz"] .kcthumb img.art', (img) => /^data:image\/svg\+xml/.test(img.getAttribute('src') || '')), 'the zOrgz filter draws its preview locally, with no network wait');
  await until(b, () => /Top 0\.2%/.test(document.querySelector('#cards')?.textContent || ''), null, 60000);
  const rankOfTile = async (nm) => b.$$eval('#cards .card', (a, n) => { const e = a.find((c) => c.querySelector('.cname b')?.textContent.trim() === n)?.querySelector('.rank'); return e ? `${e.textContent.trim()} | ${e.title.match(/rank ([\d,]+ of [\d,]*\d)/)?.[1]}` : ''; }, nm);
  ok((await rankOfTile('zOrg #3')) === 'Top 0.2% | 12 of 10,000' && (await rankOfTile('Zorgified #1410')) === 'Top 7% | 5 of 73' && (await rankOfTile('zOrg #4')) === 'Rank 5,000 | 5,000 of 10,000' && (await rankOfTile(`Zombi #${zid}`)) === '', `each card shows its rarity in its group, the rarest tenth as a share, and an unranked one shows none (${await rankOfTile('zOrg #3')}; ${await rankOfTile('Zorgified #1410')})`);
  await b.selectOption('#csort', 'rare');
  const rareOrder = await b.$$eval('#cards .card .cname b', (a) => a.map((x) => x.textContent.trim()));
  ok(rareOrder.slice(0, 3).join() === 'zOrg #3,Zorgified #1410,zOrg #1' && rareOrder[rareOrder.length - 1] === `Zombi #${zid}`, `Rarest first sorts by rank within each group, unranked last (${rareOrder.join(', ')})`);
  await b.selectOption('#csort', 'cheap');
  // found by number, by name and by trait; narrowed by what it can be paid with
  await b.fill('#cq', '1410');
  await until(b, () => document.querySelectorAll('#cards .card[data-id]').length === 1, null, 10000);
  ok((await tiles(b, '#cards'))[0].name === 'Zorgified #1410', 'a number typed in the search finds the card');
  await b.fill('#cq', '');
  await until(b, () => document.querySelectorAll('#cards .card[data-id]').length === 6, null, 10000);
  await b.click('#cfbtn');
  await b.click('#cfilt [data-pay="eth"]');
  ok((await tiles(b, '#cards')).map((x) => x.name).sort().join() === [`Zombi #${zid}`, 'zOrg #1', 'zOrg #3', 'zOrg #5'].sort().join(), 'the ETH filter leaves the cards with an ETH price');
  await b.click('#cfilt [data-clear]');
  await b.click('#cfbtn');
  await b.click('#cards .kc[data-kind="zorgified"]');
  ok((await tiles(b, '#cards')).map((x) => x.name).join() === 'Zorgified #1410', 'Zorgified shows the transmuted one alone');
  await b.click('#cards .kc[data-kind="all"]');
  await until(b, () => { const a = [...document.querySelectorAll('#cards .card .art')]; a.find((x) => x.tagName !== 'IMG')?.scrollIntoView({ block: 'center' }); return a.length > 0 && a.every((x) => x.tagName === 'IMG' && /^data:image\//.test(x.getAttribute('src') || '')); }, null, 180000);
  await shot(b, '2-shelf');

  // the activity view: the sales, the newest first, each with its price in its own currency, among the listings; nothing about who bought
  await pane(b, 'activity');
  await b.click('#cards [data-feed="sale"]');
  await until(b, () => document.querySelectorAll('#cards .feed .fk.sale').length >= 3, null, 60000);
  const sl = await b.$$eval('#cards .feed .fe', (a) => a.map((li) => li.innerText.replace(/\s+/g, ' ').trim()));
  ok(sl.length === 3 && /zOrg #3 .*0\.025 ETH.*2 h ago/.test(sl[0]) && /Zombi #266 .*12 TAC.*5 h ago/.test(sl[1]) && /zOrg #12 .*0\.03 ETH.*2 days ago/.test(sl[2]), `the feed lists each sale with its name, its price and how long ago (${sl.join(' | ')})`);
  ok(!/0x[0-9a-fA-F]{6}/.test(await text(b, '#cards .feed')), 'and no address anywhere in it');
  await b.click('#cards [data-feed="all"]');
  await shot(b, '2a-activity');
  await pane(b, 'items');

  // a card's page: the art opens it, with its rank, story, traits and links; Esc closes it and the keyboard is back on the card
  const z3 = (await tiles(b, '#cards')).find((x) => x.name === 'zOrg #3').id;
  await b.click(`#cards .artlink[data-view="${z3}"]`);
  await until(b, () => document.querySelector('#cmodal')?.open && document.querySelectorAll('#cmodal .cm-traits .tr b').length > 0, null, 60000);
  const md = await b.evaluate(() => { const m = document.querySelector('#cmodal'); return { title: m.querySelector('#cm-title')?.textContent.trim(), rank: m.querySelector('.cm-rank')?.textContent.replace(/\s+/g, ' ').trim(), traits: m.querySelectorAll('.cm-traits .tr').length, desc: !!m.querySelector('.cm-desc'),
    links: [...m.querySelectorAll('.cm-links a')].map((a) => a.href), buy: m.querySelector('.cm-sale [data-pick]')?.textContent.trim(), img: !!m.querySelector('.cm-art img.art[src^="data:image/"]'), inert: document.querySelector('main').parentElement.inert,
    focus: document.activeElement?.id }; });
  ok(md.title === 'zOrg #3' && /^Rank 12 of 10,000/.test(md.rank) && md.traits >= 3 && md.desc && md.img && md.buy === 'Buy' && md.inert && md.focus === 'cmclose', `a card's page shows its art, rank, story and traits with a Buy button, the shop behind it inert (${JSON.stringify(md)})`);
  ok(md.links[0] === `https://etherscan.io/nft/${ZORGZ.toLowerCase()}/3` && md.links[1] === `https://opensea.io/assets/ethereum/${ZORGZ.toLowerCase()}/3` && md.links[2].startsWith(`https://etherscan.io/address/${ZORGZ.toLowerCase()}`), 'and links to the card on Etherscan, on OpenSea, and to its contract');
  ok(/Last sold for\s*0\.025 ETH\s*·\s*2 h ago/.test(await b.$eval('#cmodal .cm-last', (e) => e.textContent.replace(/\s+/g, ' ')).catch(() => '')), 'the card\'s page says what it last sold for, in the currency it was paid in, and when');
  await shot(b, '2b-card');
  await b.keyboard.press('Escape');
  await until(b, () => !document.querySelector('#cmodal')?.open, null, 10000);
  ok(await b.evaluate((id) => !!document.activeElement?.matches?.(`.artlink[data-view="${id}"]`) && !document.querySelector('main').parentElement.inert, z3), 'Esc closes it, and the keyboard is back on the card');

  // one panel for every way to pay: the private way first when there is an ETH price
  const pick = async (name, way) => {
    const id = (await tiles(b, '#cards')).find((x) => x.name === name).id;
    // the card's page, open on its buy panel: another card's page is closed first (the shop behind an open one takes no presses)
    if (!(await b.evaluate((nm) => document.querySelector('#cmodal')?.open && document.querySelector('#buyform h3')?.textContent.trim() === `Pay for ${nm}`, name))) {
      await shut(b);
      await b.click(`#cards [data-pick="${id}"]`);
    }
    await b.waitForSelector('#cmodal #buyform');
    // the ways are on two sides: from the wallet, and privately
    const side = way === 'private' || way === 'starfish' || way === 'chain' ? 'private' : 'wallet';
    if (!(await b.$(`#buyform [data-side="${side}"][aria-pressed="true"]`))) await b.click(`#buyform [data-side="${side}"]`);
    if (way) await b.check(`#buyform input[name=way][value=${way}]`);
    return id;
  };
  const waysOn = () => b.$$eval('#buyform input[name=way]', (a) => a.map((i) => `${i.value}${i.checked ? '*' : ''}`).join());
  const bothSides = async () => { const w = await waysOn(); await b.click('#buyform [data-side="private"]'); const p = await waysOn(); await b.click('#buyform [data-side="wallet"]'); return `${w} / ${p}`; };
  await pick(`Zombi #${zid}`);
  await until(b, () => document.activeElement?.matches?.('#buyform h3'), null, 10000).catch(() => {});
  ok(await b.evaluate(() => document.activeElement?.matches?.('#buyform h3')), 'the panel opened is where the keyboard goes');
  let sides = await bothSides();
  ok(sides === 'eth*,tac / private*,starfish,chain', `a card with both prices offers ETH (chosen) and TAC from the wallet; private tETH (chosen), Starfish and the Tacit chain privately (${sides})`);
  await b.click('#buycancel');

  // zOrg #1 for ETH, sent to a fresh address
  const zorgId = await pick('zOrg #1', 'eth');
  const sellerEth0 = await ethBal(seller.account), bbEth0 = await ethBal(BUYBACK);
  ok(/Pay 0\.015 ETH$/.test(await text(b, '#paygo')), 'the Pay button says the price');
  await b.click('#paygo');         // pressing Pay connects the wallet first
  await until(b, () => /^0x/.test(document.querySelector('#cto')?.placeholder || '') && document.querySelector('#cto').placeholder !== '0x…', null, 60000);
  await b.fill('#cto', fresh);
  await b.click('#paygo');
  void zorgId;
  await until(b, () => /Yours: zOrg #1/.test(document.querySelector('#cards .bought')?.textContent || ''), null, 300000);
  ok(same(await ownerOf(ZORGZ, 1n), fresh), 'zOrg #1 went to the fresh address named, not the buyer\'s wallet');
  ok(/\+0\.5 TAC back to that address once it has held the NFT 3 days/.test(await text(b, '#cards .bought')) && await popped(b, /^\+0\.5\s*TAC$/), 'a card bought with ETH earns half a TAC, and the coins say so');
  ok((await ethBal(seller.account)) - sellerEth0 === 14850000000000000n && (await ethBal(BUYBACK)) - bbEth0 === 150000000000000n, 'the seller got 0.01485 ETH in public (no note named) and the buyback the 1% fee');
  ok(BW.sends.length === 1 && same(BW.sends[0].to, patch.shop) && BW.sends[0].data.startsWith(SEL.buy) && BigInt(BW.sends[0].value) === 15000000000000000n && BW.typed.length === 0, 'one transaction, the buy, carrying exactly the price, nothing signed');

  // too little TAC for the Zorgified one
  await setTac(buyer.account, 10n * E18);
  const hyId = await pick('Zorgified #1410');
  sides = await bothSides();
  ok(sides === 'tac*,ethswap / starfish*,chain', `a TAC-only card offers TAC (chosen) or ETH swapped to TAC from the wallet; Starfish (chosen) and the Tacit chain privately (${sides})`);
  await b.fill('#cto', '');
  await b.click('#paygo');
  void hyId;
  await noteHas(b, /You hold 10 TAC\. This one costs 25 TAC\./);
  ok(BW.sends.length === 1 && (await b.$eval('#cnote a', (a) => a.getAttribute('href'))) === '/?from=ETH&to=TAC', 'with too little TAC the page says so with a Buy TAC link, and asks for nothing');
  await setTac(buyer.account, 500n * E18);

  // the Zombi for TAC: a permit signed, then the buy, to the buyer's own wallet
  await b.click('#buycancel');
  await pick(`Zombi #${zid}`, 'tac');
  const sellerTac0 = await tacBal(seller.account), reserve0 = await tacBal(RESERVE), buyerTac0 = await tacBal(buyer.account);
  ok(/Earn up to 10 TAC back/.test(await text(b, '#cearn')), 'the panel says what paying 50 TAC brings back');
  await b.check('#buyform input[name=way][value=eth]');
  ok(/Earn up to 0\.5 TAC back/.test(await text(b, '#cearn')), 'and what paying ETH does, as the choice changes');
  await b.check('#buyform input[name=way][value=tac]');
  await b.fill('#cto', '');
  await b.click('#paygo');
  await until(b, () => new RegExp(`Yours: Zombi #`).test(document.querySelector('#cards .bought')?.textContent || ''), null, 300000);
  ok(same(await ownerOf(ZOMBI, zid), buyer.account), `Zombi #${zid} is the buyer's`);
  ok(/\+10 TAC back to that address once it has held the NFT 3 days/.test(await text(b, '#cards .bought')) && await popped(b, /^\+10\s*TAC$/), 'a card bought with TAC says what comes back, with the coins');
  ok(buyerTac0 - (await tacBal(buyer.account)) === 50n * E18 && (await tacBal(seller.account)) - sellerTac0 === 495n * E18 / 10n && (await tacBal(RESERVE)) - reserve0 === E18 / 2n, 'the buyer paid 50 TAC: 49.5 to the seller, 0.5 to the reserve');
  ok(BW.typed.length === 1 && BW.typed[0].primaryType === 'Permit' && BW.sends.length === 2 && BW.sends[1].data.startsWith(SEL.buyWithTac), 'a TAC permit was signed and the buy sent as one transaction (no approval)');

  // ---- zOrg #4 is priced in TAC alone: the buyer, who holds no TAC, pays with ETH swapped through zRouter (two transactions: this wallet sends no batches)
  await setTac(buyer.account, 0n);
  await pick('zOrg #4');
  await b.check('#buyform input[name=way][value=ethswap]');
  ok(/Pay with ETH for 2 TAC/.test(await text(b, '#paygo')), 'the button says what the swap buys');
  const s0 = BW.sends.length, sellerTac2 = await tacBal(seller.account);
  await b.click('#paygo');
  await until(b, () => /Yours: zOrg #4/.test(document.querySelector('#cards .bought')?.textContent || ''), null, 300000);
  const swapSend = BW.sends[s0], buySend = BW.sends[s0 + 1];
  ok(same(await ownerOf(ZORGZ, 4n), buyer.account), 'zOrg #4 is the buyer\'s, paid with ETH');
  ok(same(swapSend.to, '0x000000000000fb114709235f1ccbffb925f600e4') && BigInt(swapSend.value) > 0n && buySend.data.startsWith(SEL.buyWithTac) && BW.sends.length - s0 === 2, 'the swap went to zRouter with the ETH, then the TAC buy (a permit signed, no approval)');
  ok((await tacBal(seller.account)) - sellerTac2 === 198n * E18 / 100n, 'the seller got 1.98 TAC');
  // ---- zOrg #5 (3 TAC) with CardZap live: the swap and the buy in one transaction, whatever the wallet
  // priced in both, with no zap live: the ETH price, private tETH and TAC, nothing about a swap
  await pick('zOrg #5');
  sides = await bothSides();
  ok(sides === 'eth*,tac / private*,starfish,chain', `a card priced in both, with no zap live, offers the same (${sides})`);
  await b.click('#buyform [data-side="private"]');
  ok(await b.evaluate(() => !![...document.querySelectorAll('#buyform .way')].find((w) => w.querySelector('input').value === 'chain')?.querySelector('.wico-badge')), 'the Tacit chain way has its own icon, not the plain ETH or TAC mark');
  await b.click('#buyform [data-side="wallet"]');
  const align = await b.$$eval('#buyform .way', (ways) => ways.map((w) => { const icon = w.querySelector('.wico').getBoundingClientRect(), row = w.getBoundingClientRect(); return Math.round((icon.top + icon.height / 2) - (row.top + row.height / 2)); }));
  ok(align.length === 2 && align.every((d) => Math.abs(d) <= 3), `each way's icon sits in the middle of its row (${align.join(', ')} px off)`);
  // the zap's own scenes: the first shop only (the royalty shop has none, and its TAC cards are paid for with ETH in the two steps the next scene covers)
  if (ZAP) {
    patch.zap = ZAP;
    await b.reload();
    await until(b, () => document.querySelectorAll('#cards .card[data-id]').length >= 2);
    for (let i = 0; i < 20 && !(await b.evaluate(() => !/connect/i.test(document.querySelector('#wallet-label')?.textContent || 'connect'))); i++) await sleep(500);
    await pick('zOrg #5');
    // with the zap live the page asks the pool: 3 TAC costs far less ETH than 0.05, so the swap path is first and chosen, said plainly, with what it costs
    await until(b, () => document.querySelector('#buyform input[name=way]')?.value === 'ethswap' && document.querySelector('#buyform input[name=way]').checked, null, 60000);
    const better = await b.evaluate(() => ({ way: document.querySelector('#buyform .way .best')?.textContent.trim(), go: document.querySelector('#paygo')?.textContent.trim(), ways: [...document.querySelectorAll('#buyform input[name=way]')].map((i) => i.value).join() }));
    ok(/^Best price · saves about \d+(\.\d+)?%$/.test(better.way) && /^Pay about [\d.]+ ETH$/.test(better.go) && better.ways === 'ethswap,eth,tac', `a card priced in both is offered the cheaper swap path first (${JSON.stringify(better)})`);
    ok(/one transaction/.test(await text(b, '#buyform')), 'with the zap live, the ETH way says one transaction');
    const s1 = BW.sends.length, typed1 = BW.typed.length;
    await b.click('#paygo');
    if (!(await b.evaluate(() => !/connect/i.test(document.querySelector('#wallet-label')?.textContent || 'connect')))) { await until(b, () => !/connect/i.test(document.querySelector('#wallet-label')?.textContent || 'connect'), null, 60000); await b.click('#paygo'); }
    await until(b, () => /Yours: zOrg #5/.test(document.querySelector('#cards .bought')?.textContent || ''), null, 300000);
    ok(same(await ownerOf(ZORGZ, 5n), buyer.account) && BW.sends.length - s1 === 1 && same(BW.sends[s1].to, ZAP) && BW.sends[s1].data.startsWith('0x3e2a9095') && BW.typed.length === typed1, 'zOrg #5 bought in one transaction to the zap, nothing signed');
    ok((await tacBal(ZAP)) === 0n && BigInt(await rpcA('eth_getBalance', [ZAP, 'latest'])) === 0n, 'the zap keeps nothing');
    patch.zap = null;
  }
  await setTac(buyer.account, 500n * E18);

  // the seller withdraws the shop's approval for Zombi: the Zorgified one is not offered as for sale any more
  await pick('Zorgified #1410');                                   // the buyer has the card's panel open...
  const sendsGone = BW.sends.length, typedGone = BW.typed.length;
  await sendAs(seller.account, ZOMBI, '0xa22cb465' + aw(patch.shop) + word(0));   // ...when the seller withdraws the shop's approval
  if (await b.$('#paygo')) await b.click('#paygo').catch(() => {});
  // the press finds it gone, or the shelf's own refresh does first and closes the panel: either way the buyer is told, and nothing is asked
  await until(b, () => /That one is gone|just sold or was taken off sale/.test(document.querySelector('#cnote')?.textContent || ''), null, 180000);
  ok(BW.sends.length === sendsGone && BW.typed.length === typedGone, 'a card the shop can no longer move is caught before anything is signed or sent');
  await sendAs(seller.account, ZOMBI, '0xa22cb465' + aw(patch.shop) + word(1));

  // ---- zOrg #3 privately, from shielded tETH: the key and the pool are stood in for, the relay is this test
  stubs.on = true;
  await b.reload();
  await until(b, () => document.querySelectorAll('#cards .card[data-id]').length >= 2);
  // the wallet back after the reload: on its own, or by pressing Pay the way a buyer would (Pay connects first)
  const connectedNow = () => b.evaluate(() => !/connect/i.test(document.querySelector('#wallet-label')?.textContent || 'connect'));
  for (let i = 0; i < 20 && !(await connectedNow()); i++) await sleep(500);
  if (!(await connectedNow())) { await pick('zOrg #3', 'eth'); await b.click('#paygo'); await until(b, () => !/connect/i.test(document.querySelector('#wallet-label')?.textContent || 'connect'), null, 60000); await b.click('#buycancel'); }
  await pick('zOrg #3', 'private');
  ok((await b.$eval('#buyform input[value=private]', (i) => i.checked)) && /privately$/.test(await text(b, '#paygo')) && (await b.$eval('#cto', (i) => i.placeholder)) === '0x…', 'the private way, chosen, says so on its button and suggests no address');
  await b.fill('#cto', '');
  await b.click('#paygo');
  await noteHas(b, /Name the address the NFT goes to/);
  await b.fill('#cto', buyer.account);
  await b.click('#paygo');
  await noteHas(b, /wallet connected here/);
  ok(posted.length === 0, 'a private buy will not send the card to the connected wallet, nor to no address, and posts nothing');
  const freshP = JSON.parse(cast('wallet', 'new', '--json'))[0].address, sellerEth1 = await ethBal(seller.account);
  await b.fill('#cto', freshP);
  await b.click('#paygo');
  await until(b, () => (window.__unwraps || []).length === 1, null, 180000);
  ok(await b.evaluate(() => window.__sealed === true), 'the relay was given the sealer before anything was proved');
  ok(Number(posted[0].order.deadline) % 600 === 0, 'the order\'s deadline is rounded to ten minutes');
  ok(posted.length === 1 && same(posted[0].order.recipient, freshP) && posted[0].order.eth === true && posted[0].order.pay === '30000000000000000' && same(posted[0].listing.collection, ZORGZ), 'the order is posted to the relay first: the card to the fresh address, paying the ETH price');
  const un = await b.evaluate(() => window.__unwraps[0]);
  const boxR = await rpcA('eth_call', [{ to: patch.shop, data: '0x91c4e808' + posted[0].order.listing.slice(2) + aw(posted[0].order.recipient) + word(1) + word(posted[0].order.pay) + posted[0].order.refundCommit.slice(2) + aw(posted[0].order.refundTo) + word(posted[0].order.deadline) }, 'latest']);
  const box = '0x' + boxR.slice(-40);
  ok(same(un.to, box) && un.bps === 0 && BigInt(un.amount) - BigInt(un.fee) === 3000000n && un.note === '100000000', `the unwrap pays the order's box exactly the price (the fee ${un.fee} pinned on top), from the note that covers it`);
  ok((await ethBal(box)) === 30000000000000000n, 'the box holds exactly 0.03 ETH');
  const { fillData } = await import('../dapp/shop/cards.js'), { checkShopEntry } = await import('../worker/src/shop-board.js');
  const taken = (x) => checkShopEntry(x, SHOP_V === '2' ? { shop: '0x' + '9'.repeat(40), shopV2: patch.shop } : { shop: patch.shop });   // the API's own look at what the page posted
  const e = posted[0];
  ok(taken(e) === null, `the API's board takes the order as the page posted it (${taken(e) || 'ok'})`);
  const relayer = await fundedWallet(1n * E18);
  await sendAs(relayer.account, patch.shop, fillData(e.listing, e.sig, e.order));
  await until(b, () => /Yours: zOrg #3, paid from your private tETH/.test(document.querySelector('#cards .bought')?.textContent || ''), null, 180000);
  ok(same(await ownerOf(ZORGZ, 3n), freshP), 'zOrg #3 is at the fresh address, and the page says it was paid from private tETH');
  ok((await ethBal(seller.account)) - sellerEth1 === 29700000000000000n, 'the seller got 0.0297 ETH');
  stubs.on = false;

  // the seller calls the Zorgified one back
  // what they have left, from the index (the id scan is slow on a cold fork, and an answer that misses a card is not trusted): zOrg #5 too, when the zap's scene did not sell it
  holdings.on = true; holdings.cards = [{ collection: ZOMBI, tokenId: String(HYBRID) }, ...(ZAP ? [] : [{ collection: ZORGZ, tokenId: '5' }])];
  await s.reload();                                     // (the page opens again on the view it was left on, their own cards: back to the shelf)
  await s.waitForSelector('.panes [data-pane="items"]', { timeout: 180000 }); await pane(s, 'items');
  // (zOrg #5 is for sale too when the zap's own scene, the one that buys it, did not run)
  await until(s, () => [...document.querySelectorAll('#cards .card[data-id]')].some((c) => /#1410/.test(c.textContent)), null, 180000);
  const onSale = await tiles(s, '#cards'), back = onSale.find((x) => x.name === 'Zorgified #1410');
  ok(onSale.length === (ZAP ? 1 : 2) && back.buttons.join() === 'Take it off sale', `after the sales the seller's shelf has what is left, the Zorgified one theirs (${onSale.map((x) => x.name).join(', ')})`);
  before = SW.sends.length;
  await s.click(`[data-call="${back.id}"]`);
  await until(s, () => ![...document.querySelectorAll('#cards .card[data-id]')].some((c) => /#1410/.test(c.textContent)), null, 300000);
  ok(SW.sends.length - before === 1 && SW.sends[before].data.startsWith(SEL.cancel), 'Take it off sale is one transaction, and the card is off the shelf after it');
  // ---- the Tacit chain way: the Zorgified one on the shelf again at 30 TAC, bought privately from shielded chain TAC. The page makes the order and the link to the Tacit wallet;
  // the exit's landing is stood in for by TAC in the order's box (the shop takes in what the chain owes the box: contracts/test/TacitShop.t.sol), then the relay's fill.
  await sellFor('Zorgified #1410', '30', '', '1');
  await noteHas(s, /^Listed\./, 300000);
  stubs.on = true;
  await b.reload();
  await until(b, () => [...document.querySelectorAll('#cards .card[data-id]')].some((c) => /#1410/.test(c.textContent)), null, 180000);
  const fc = await fundedWallet(1n * E18), freshC = fc.account;
  const postedBefore = posted.length, sellerTacC0 = await tacBal(seller.account);
  await pick('Zorgified #1410', 'chain');
  ok(/Pay 30 TAC privately$/.test(await text(b, '#paygo')) && (await b.$eval('#cto', (i) => i.placeholder)) === '0x…', 'the Tacit chain way says its price and suggests no address');
  await b.fill('#cto', freshC);
  await b.click('#paygo');
  await b.waitForSelector('#chainpay', { timeout: 120000 });
  const cp = posted[postedBefore];
  ok(posted.length === postedBefore + 1 && cp.order.eth === false && cp.order.pay === '30000000000000000000' && same(cp.order.recipient, freshC) && same(cp.order.refundTo, freshC) && same(cp.listing.collection, ZOMBI), 'the order is posted first: the card to the fresh address, paying the TAC price, a refund to the same address');
  const boxC = '0x' + (await rpcA('eth_call', [{ to: patch.shop, data: '0x91c4e808' + cp.order.listing.slice(2) + aw(cp.order.recipient) + word(0) + word(cp.order.pay) + cp.order.refundCommit.slice(2) + aw(cp.order.refundTo) + word(cp.order.deadline) }, 'latest'])).slice(-40);
  const lk = await b.$eval('#chainpay a.btn', (a) => ({ href: a.href, target: a.target, rel: a.rel }));
  ok(new URL(lk.href).hash === `#card=send:ctac&to=${boxC.toLowerCase()}&amt=30` && lk.target === '_blank' && /noopener/.test(lk.rel) && (await text(b, '#chainpay .boxaddr')).toLowerCase() === boxC.toLowerCase(), 'the link opens the Tacit wallet\'s Send with the order\'s box and the exact price, and the box is shown to check');
  ok(/Waiting for your payment/.test(await text(b, '#chainpay .chainstate')) && !(await b.$('#buyform')), 'the page says it is waiting for the payment');
  await setTac(boxC, 30n * E18);                      // the exit lands: what the chain owed the box reaches it
  await until(b, () => /landed on Ethereum/.test(document.querySelector('#chainpay .chainstate')?.textContent || ''), null, 120000);
  ok(true, 'once the TAC reaches the box the page says it landed and the card is being handed over');
  ok(taken(cp) === null, `the API's board takes this one too (${taken(cp) || 'ok'})`);
  const relayerC = await fundedWallet(1n * E18);
  await sendAs(relayerC.account, patch.shop, fillData(cp.listing, cp.sig, cp.order));
  await until(b, () => /Yours: Zorgified #1410, paid from your private Tacit chain TAC/.test(document.querySelector('#cards .bought')?.textContent || ''), null, 180000);
  ok(same(await ownerOf(ZOMBI, HYBRID), freshC) && (await tacBal(seller.account)) - sellerTacC0 === 297n * E18 / 10n, 'the card is at the fresh address, the seller got 29.7 TAC, and the page says it was paid from Tacit chain TAC');
  // the card goes back to the seller, whom the phone section below still has holding it
  await sendAs(freshC, ZOMBI, '0x23b872dd' + aw(freshC) + aw(seller.account) + word(HYBRID));

  // ---- asking for a collection (contracts/src/CollectionRequests.sol, already on the fork: it is real and deployed on mainnet, same as TAC and the pool)
  await b.click('[data-tab="cards"]');
  ok(/Don.t see a collection\? Ask for it to be added/.test(await text(b, '#cards')), 'closed, the shelf offers to ask for a collection');
  await b.click('#reqtoggle');
  await b.waitForSelector('#reqform');
  await b.fill('#reqaddr', '0xnotanaddress');
  await until(b, () => /not a valid Ethereum address/.test(document.querySelector('#reqform')?.textContent || ''));
  ok(true, 'an address that is not one is refused without asking the network');
  await b.fill('#reqaddr', TAC);
  await until(b, () => /does not say it is an ERC-721/.test(document.querySelector('#reqform')?.textContent || ''), null, 30000);
  ok(true, 'TAC itself is not an ERC-721, and the form says so');
  await b.fill('#reqaddr', ZORGZ);
  await until(b, () => /already sells that collection/.test(document.querySelector('#reqform')?.textContent || ''), null, 30000);
  ok(true, 'a collection the shop already sells is refused before anything is signed');
  await setTac(BW.account, 2000n * E18);                // the TAC spent on cards above may have left less than the fee
  await b.fill('#reqaddr', BAYC);
  await until(b, () => /Ask for it .* 1,000 TAC/.test(document.querySelector('#reqgo')?.textContent || ''), null, 30000);
  ok(true, 'a real, unsold ERC-721 is accepted, and the form shows the fee');
  await b.fill('#reqmemo', 'https://example.test/our-collection');
  const reservedBefore = await tacBal(RESERVE);
  await b.click('#reqgo');
  await until(b, () => /Asked\. The shop's owner has 90 days/.test(document.querySelector('#reqform')?.textContent || ''), null, 60000);
  ok(BW.typed.some((t) => t.message?.spender && same(t.message.spender, COLLECTION_REQUESTS) && t.message.value === '1000000000000000000000'), 'a TAC permit for exactly the fee was signed, spender the requests contract');
  ok(await tacBal(RESERVE) === reservedBefore, 'the fee sits in the requests contract, not yet the reserve: nobody has decided it');
  const reqRaw = (await rpcA('eth_call', [{ to: COLLECTION_REQUESTS, data: '0x74adad1d' + aw(BAYC) }, 'latest'])).replace(/^0x/, '');
  ok(BigInt('0x' + reqRaw.slice(128, 192)) === 1n && BigInt('0x' + reqRaw.slice(192, 256)) === 1000n * E18, 'the request is recorded as pending, the fee taken (state word, paid word)');
  await b.fill('#reqaddr', '');
  await b.fill('#reqaddr', BAYC);
  await until(b, () => /Pending review, asked/.test(document.querySelector('#reqform')?.textContent || ''), null, 30000);
  ok(true, 'checking the same address again shows the open request instead of a fresh one');
  await b.click('#reqtoggle');
  stubs.on = false;
  ok(r2.errors.length === 0 && r2.blocked.length === 0 && r1.errors.length === 0, `the buyer's page: no errors or CSP refusals (${[...r2.errors, ...r2.blocked, ...r1.errors].join(' | ').slice(0, 300)})`);
  await r1.browser.close(); r1 = null;
  await r2.browser.close(); r2 = null;

  // ---- a phone: the seller's cards and the form fit the width
  const sold = await fundedWallet(1n * E18);
  // the holdings index answers (one read, checked against the collections): an entry the wallet no longer holds is dropped, and one it has missed is found, as that collection holds more for the wallet
  holdings.on = true; holdings.cards = [{ collection: ZOMBI, tokenId: String(HYBRID) }, { collection: ZORGZ, tokenId: '1' }];
  r1 = await openPage({ width: 390, height: 844 }, { account: seller.account, key: seller.key });
  const ph = r1.page;
  await pane(ph, 'yours');
  await ph.click('#mconnect');
  await until(ph, () => document.querySelectorAll('#mine .card').length === 2, null, 120000);
  ok((await tiles(ph, '#mine')).map((x) => x.name).join() === 'Zorgified #1410,zOrg #5', 'Your cards from the holdings index: the one still held, zOrg #1 (sold since) dropped by the check against the collection, and zOrg #5, which the index has not got, found in it');
  // (what scrolls sideways on its own, the row of collections and the row of figures, runs past the edge on purpose)
  const wideEls = await ph.evaluate(() => [...document.querySelectorAll('#cards *, #mine *')].filter((e) => !e.closest('.kcs.kinds, .mk-stats, .panes') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => `${e.tagName.toLowerCase()}.${e.className && e.className.baseVal === undefined ? e.className : ''}@${Math.round(e.getBoundingClientRect().right)}`).slice(0, 8));
  const wide = wideEls.length;
  if (wide) console.log('  runs off:', wideEls.join(' '));
  ok(wide === 0 && (await ph.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), `at 390 px nothing runs off the page (${wide} elements)`);
  await shot(ph, '3-phone');
  // the card's page on a phone: a sheet from the bottom, the full width and no wider, with the sell form on it
  await ph.click('#mine .artlink');
  await until(ph, () => document.querySelector('#cmodal')?.open && !!document.querySelector('#cmodal [data-sell]'), null, 30000);
  const sheet = await ph.evaluate(() => { const r = document.querySelector('#cmodal .cm').getBoundingClientRect(); return { l: Math.round(r.left), w: Math.round(r.width), wide: [...document.querySelectorAll('#cmodal *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length }; });
  ok(sheet.l === 0 && sheet.w === 390 && sheet.wide === 0, `on a phone the card's page is a full-width sheet, nothing running off (${JSON.stringify(sheet)})`);
  await shot(ph, '3b-phone-card');
  await ph.click('#cmodal [data-sell]');
  await ph.waitForSelector('#sellform');
  await until(ph, () => document.activeElement?.matches?.('#sellform input'), null, 5000).catch(() => {});
  ok(await ph.evaluate(() => document.querySelector('#cmodal').open && document.activeElement?.matches?.('#cmodal #sellform input')), 'Sell on the card\'s page opens the form there, the keyboard on the price');
  await shot(ph, '3c-phone-sell');

  // ---- zOrg #2907 is a real one already transmuted (its hybrid, Zorgified #2907, already exists): a community report asked why the shop still shows an already-used
  // zOrg as sellable with nothing said about it. Not a bug (transmuting burns the Zombi, never the zOrg, by design), but the shelf should still say so.
  const txOwner = await ownerOf(ZORGZ, 2907n);
  await sendAs(txOwner, ZORGZ, '0x23b872dd' + aw(txOwner) + aw(sold.account) + word(2907n));
  holdings.on = true; holdings.cards = [{ collection: ZORGZ, tokenId: '2907' }];
  r3 = await openPage({ width: 1280, height: 900 }, { account: sold.account, key: sold.key });
  const tp = r3.page;
  await pane(tp, 'yours');
  await tp.click('#mconnect');
  await until(tp, () => document.querySelectorAll('#mine .card').length === 1, null, 120000);
  // the badge needs its own on-chain read (readHybrids), after the card itself is already drawn: wait for it rather than the card count alone
  await until(tp, () => /Transmuted/.test(document.querySelector('#mine .card .transmuted')?.textContent || ''), null, 60000);
  ok(/Transmuted/.test(await text(tp, '#mine .card .transmuted')), 'an already-transmuted zOrg is flagged "Transmuted" in Your cards');
  await tp.click('#mine .artlink');
  await until(tp, () => document.querySelector('#cmodal')?.open && /already transmuted/i.test(document.querySelector('#cmodal')?.textContent || ''), null, 30000);
  ok(/Already transmuted into a Zorgified Zombi/.test(await text(tp, '#cmodal .cm-transmuted')), 'its own page says it can never be used for one again');
  await r3.browser.close(); r3 = null;

  ok(stray.length === 0, `the page asked no host but its own and the node (${[...new Set(stray)].slice(0, 12).join(', ')})`);
  ok(named.length === 0, `what a wallet holds and the picture it chose were asked for by the private route alone (${[...new Set(named)].slice(0, 6).join(', ')})`);
} catch (e) {
  fails++; console.log('FAIL   ' + (e?.stack || e));
  if (r1) console.log('  #mine:', JSON.stringify(await r1.page.evaluate(() => document.querySelector('#mine')?.textContent.replace(/\s+/g, ' ').slice(0, 300))).slice(0, 400));
  for (const r of [r1, r2]) if (r) console.log('  #cnote:', JSON.stringify(await r.page.evaluate(() => document.querySelector('#cnote')?.textContent || '').catch(() => '')).slice(0, 300), '· last sent:', JSON.stringify((r.walletLog?.sends || []).slice(-2).map((x) => [x.to, String(x.data).slice(0, 10)])));
  for (const r of [r1, r2]) if (r) console.log('  page errors:', JSON.stringify([...r.errors, ...r.blocked]).slice(0, 1500));
} finally {
  for (const r of [r0, r1, r2, r3]) await r?.browser.close().catch(() => {});
  server?.close(); anvil.kill('SIGKILL');
  console.log(`\n${n} ok, ${fails} failed`);
  process.exit(fails ? 1 : 0);
}
