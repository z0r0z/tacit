// The one-file Starfish wallet (build/tacit-v2-dapp/dist/tacit-v2.html) in a real Chrome, opened from disk (file://, an opaque origin).
// Mainnet reads are real (each Ethereum endpoint the page is set to answers its own reads, read methods only; the leader's GET /state and /fee are real);
// nothing is sent: any transaction method, any POST to the leader and any other host is refused and counted. The wallet is a throwaway key.
//   node build/tacit-v2-dapp/build.mjs && node --test tests/tacit-v2-dapp.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import * as secp from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const FILE = process.env.DAPP_FILE || fileURLToPath(new URL('../build/tacit-v2-dapp/dist/tacit-v2.html', import.meta.url));
// served from its own origin (http://127.0.0.1:port), where settings are kept between loads; opened as a file, they are kept only in memory
import { createServer } from 'node:http';
// (also under /ipfs/x/, an address the page shares with whatever else is served there, beside a page that is not the wallet)
const server = createServer((req, res) => {
  const path = req.url.split('?')[0], html = (body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); };
  if (path === '/tacit-v2.html' || path === '/ipfs/x/tacit-v2.html') html(readFileSync(FILE));
  else if (path === '/ipfs/x/other.html') html('<!doctype html><title>another page</title>');
  else { res.writeHead(404); res.end(); }
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const PAGE_HOST = `127.0.0.1:${server.address().port}`, PAGE_URL = `http://${PAGE_HOST}/tacit-v2.html`;
const UNKNOWN_HOST = 'pages.example';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OWN_NODE = 'https://node.tacit.finance/eth';
// the page's defaults, plus the endpoints Tacit's on-chain registry lists (asked too while the registry is on, the default)
const RPC_HOSTS = new Set(['tacit-node-gw.onrender.com', 'ethereum-rpc.publicnode.com', 'rpc.mevblocker.io', 'public-eth.nownodes.io', 'eth.drpc.org', '1rpc.io', 'mainnet.rpc.buidlguidl.com', 'eth-mainnet.nodereal.io']);
const LEADER_HOST = 'api.tacit.finance';
// the private route's forwarders (dapp/private-route.js): what carries a request to the house leader
const FORWARDERS = new Set(['tacit-evm-pool-forwarder.onrender.com', 'tacit-evm-pool-forwarder-2.onrender.com']);
const READ = new Set(['eth_call', 'eth_getLogs', 'eth_blockNumber', 'eth_getBlockByNumber', 'eth_chainId', 'eth_getTransactionReceipt', 'eth_getBalance', 'eth_getCode', 'eth_gasPrice', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'eth_estimateGas', 'eth_getStorageAt']);
const hex = (u) => Buffer.from(u).toString('hex');
const priv = sha256(new TextEncoder().encode('tacit-v2-dapp-test-key'));
const address = '0x' + hex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(-20));
const personal = async (msgHex) => {
  const m = Buffer.from(msgHex.replace(/^0x/, ''), 'hex');
  const h = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m]));
  const s = await secp.signAsync(h, priv, { lowS: true });
  return '0x' + hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
};

const browser = await chromium.launch({ executablePath: CHROME, headless: true });
after(() => { server.close(); return browser.close(); });

// `route`: 'down' (no forwarder and no Nostr relay answers, so the page reads the house leader straight and this harness answers for it) or 'live' (the
// forwarders are the real ones, and carry what the page asks to the real house leader).
async function session({ stale = '', leaderState = null, route: road = 'down' } = {}) {
  const log = { hosts: new Map(), blocks: 0, logs: 0, refused: [], errors: [], limited: [], csp: [], forwarded: 0 };   // (`limited`: an endpoint's own 'too many requests', which Chrome logs as an error and the page reads past)
  const ctx = await browser.newContext({ viewport: { width: 520, height: 1100 } });
  await ctx.exposeFunction('__personalSign', personal);
  await ctx.addInitScript((who) => {
    window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [who];
      if (method === 'eth_chainId') return '0x1';
      if (method === 'eth_getCode') return '0x';
      if (method === 'personal_sign') return window.__personalSign(params[0]);
      throw Object.assign(new Error('this test wallet does not do ' + method), { code: 4200 });
    }, on() {}, removeListener() {} };
  }, address);
  if (road !== 'live') await ctx.routeWebSocket(/.*/, (ws) => ws.close());
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.protocol === 'file:' || u.protocol === 'data:' || u.host === PAGE_HOST) return route.continue();
    // the same file at an address the page does not know (answered here: the name resolves nowhere)
    if (u.host === UNKNOWN_HOST) return u.pathname === '/tacit-v2.html' ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: readFileSync(FILE) }) : route.fulfill({ status: 404, body: '' });
    if (FORWARDERS.has(u.host)) { log.forwarded++; return road === 'live' ? route.continue() : route.abort(); }
    log.hosts.set(u.host, (log.hosts.get(u.host) || 0) + 1);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    // the leader's own preflight and empty-body POST answers are the real ones (it answers no OPTIONS request): a POST the page sends must not need one
    if (u.host === LEADER_HOST && (req.method() === 'OPTIONS' || (req.method() === 'POST' && req.postData() === '{}'))) return route.continue();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (RPC_HOSTS.has(u.host)) {
      const body = JSON.parse(req.postData() || '{}');
      // a batch (the page confirms many blocks in one request) is passed on whole when every call in it is a read
      if (Array.isArray(body)) {
        const bad = body.filter((c) => !READ.has(c?.method));
        if (bad.length) { for (const c of bad) log.refused.push(`${u.host} ${c?.method}`); return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(body.map((c) => ({ jsonrpc: '2.0', id: c?.id, error: { code: -32601, message: 'refused by the test' } }))) }); }
        log.logs += body.filter((c) => c.method === 'eth_getLogs').length;
        let r, text;
        for (let tries = 0; ; tries++) { r = await fetch(u.href, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); text = await r.text(); if (r.status !== 429 || tries >= 3) break; await new Promise((ok) => setTimeout(ok, 1100 + Math.random() * 600)); }
        return route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: text });
      }
      if (!READ.has(body.method)) { log.refused.push(`${u.host} ${body.method}`); return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'refused by the test' } }) }); }
      if (body.method === 'eth_getLogs') log.logs++;
      // `log.ethAt`: the test's own answer for the ETH balance of the nth distinct address the page asks about (Multicall3's getEthBalance), counted from when it is set
      if (log.ethAt && body.method === 'eth_call' && String(body.params?.[0]?.data || '').toLowerCase().startsWith('0x4d2301cc')) {
        const who = '0x' + String(body.params[0].data).slice(-40).toLowerCase();
        if (!log.ethAt.asked.includes(who)) log.ethAt.asked.push(who);
        if (log.ethAt.asked.indexOf(who) === log.ethAt.n) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: '0x' + log.ethAt.wei.toString(16).padStart(64, '0') }) });
      }
      if (stale && u.host === stale && body.method === 'eth_blockNumber') {
        const r = await (await fetch(OWN_NODE, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
        return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ ...r, result: '0x' + (Number(BigInt(r.result)) - 5000).toString(16) }) });
      }
      // each read goes to the endpoint the page asked (sending every endpoint's reads to one node trips that node's per-client rate limit, which no real set of
      // endpoints shares); a 429 is waited out here so a busy public endpoint does not decide the test
      let r, text;
      for (let tries = 0; ; tries++) {
        r = await fetch(u.href, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        text = await r.text();
        if (r.status !== 429 || tries >= 3) break;
        await new Promise((ok) => setTimeout(ok, 1100 + Math.random() * 600));
      }
      return route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: text });
    }
    if (u.host === LEADER_HOST) {
      if (req.method() !== 'GET') { log.refused.push(`${req.method()} ${u.pathname}`); return route.fulfill({ status: 500, headers: cors, body: '{}' }); }
      if (u.pathname.endsWith('/blocks')) log.blocks++;
      const r = await fetch(u.href, { headers: { accept: 'application/json' } });
      // `leaderState`: what a leader of its own mind adds to its /state answer
      if (leaderState && u.pathname.endsWith('/state') && r.ok) return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify({ ...(await r.json()), ...leaderState }) });
      return route.fulfill({ status: r.status, headers: cors, contentType: 'application/json', body: await r.text() });
    }
    log.refused.push(`${req.method()} ${u.host}`);
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => log.errors.push(String(e.message || e)));
  page.on('console', (m) => { const t = m.text();  if (/Content.Security.Policy|Refused to/i.test(t)) log.csp.push(t.slice(0, 200)); if (m.type() === 'error') (/Failed to load resource: (.*status of 429|net::ERR_FAILED)|WebSocket connection to/.test(t) ? log.limited : log.errors).push(t.slice(0, 200)); });
  return { ctx, page, log };
}
async function pickBrowserWallet(page) {
  const row = page.locator('dialog.wpick[open] .wrow').filter({ hasNotText: 'WalletConnect' }).first();
  await row.waitFor({ timeout: 15000 }).then(() => row.click()).catch(() => { /* no picker: one wallet only */ });
}
async function signedIn(page, log) {
  await page.goto(PAGE_URL);
  await page.click('#card [data-v2-go]')   // signed out, the card's button is the one Connect (the header shows only the gear);
  // the wallet picker: the browser wallet (the injected test wallet), never the WalletConnect row
  await pickBrowserWallet(page);
  try { await page.waitForFunction(() => (/Ether/.test(document.querySelector('#acct')?.textContent || '') && !/Ether(—|Scanning…)/.test(document.querySelector('#acct')?.textContent || '')) || document.querySelector('#note')?.textContent.trim().length > 0, null, { timeout: 150000 }); } catch (e) { console.log('TIMEOUT state:', JSON.stringify({ btn: await page.textContent('#connect'), who: await page.textContent('#who'), card: (await page.textContent('#card')).slice(-200), hosts: [...log.hosts], blocks: log.blocks, logs: log.logs, refused: log.refused, errors: log.errors.slice(0, 5), note: await page.textContent('#note'), acct: (await page.textContent('#acct')).slice(0, 160) })); throw e; }
}

test('the file is one self-contained page: nothing is fetched from anywhere but the nodes it is set to', async () => {
  const html = readFileSync(FILE, 'utf8');
  assert.ok(!/<script[^>]*\ssrc=/i.test(html), 'no script loads from a file or address');
  assert.ok(!/<link[^>]*rel=["']?(stylesheet|preload|modulepreload)/i.test(html), 'no stylesheet or font is fetched');
  assert.equal((html.match(/<script\b/g) || []).length, 1, 'exactly one script');
  const script = html.match(/<script id="app-code">([\s\S]*)<\/script>\n<\/body>/)[1];
  const csp = html.match(/script-src 'sha256-([^']+)'/)[1];
  assert.equal(createHash('sha256').update(script, 'utf8').digest('base64'), csp, 'the policy names exactly this script');
  assert.match(html, /default-src 'none'/);
  // the Tacit hosts: the house leader, our gateway as the first of the default Ethereum endpoints (shown and editable in Settings), and, only for completing a
  // deposit sent to a deposit address, its relay and the two forwarders that carry it there
  // (host names alone may appear: the page names tacit.finance among the places it is known to be served from; an address the code could fetch has a scheme)
  const named = [/https:\/\/api\.tacit\.finance\/v2(-beta)?/g, /https:\/\/tacit-node-gw\.onrender\.com\/eth/g, /https:\/\/api\.tacit\.finance(?![\w/.-])/g, /https:\/\/tacit-evm-pool-forwarder(-2)?\.onrender\.com(?![\w/.-])/g];
  assert.ok(!/(https?:)?\/\/[a-z0-9.-]*(tacit\.finance|onrender\.com|cloudflare|googleapis|gstatic)/.test(named.reduce((s, re) => s.replace(re, ''), script)), 'no other tacit or third-party host appears in the code');
});

test('chain mode: balances and history are scanned from Ethereum logs, the leader is asked for nothing about blocks', async () => {
  const { ctx, page, log } = await session();
  try {
    await signedIn(page, log);
    await page.waitForFunction(() => /Verified( by your node)? ·|Not verified|No endpoints answered/.test(document.querySelector('#vtext')?.textContent || ''), null, { timeout: 120000 });
    assert.match(await page.textContent('#vtext'), /Verified ·/, 'the rebuilt note root equals the contract\'s: ' + await page.getAttribute('#vbadge', 'title'));
    assert.equal(log.blocks, 0, `the leader was asked for blocks ${log.blocks} times`);
    assert.ok(log.logs > 0, 'Ethereum logs were read');
    assert.deepEqual([...log.hosts.keys()].filter((h) => !RPC_HOSTS.has(h) && h !== LEADER_HOST), [], 'only the Ethereum endpoints and the house leader were contacted');
    assert.match(await page.textContent('#lline'), /House leader/, 'the house leader is on by default and the page says so');
    assert.deepEqual(log.refused, [], 'nothing was sent');
    assert.deepEqual(log.csp, [], 'the page policy blocked nothing');
    assert.deepEqual(log.errors, [], 'no page errors');
    const hex = await page.textContent('#s-hash');
    const html = readFileSync(FILE, 'utf8'), csp = html.match(/script-src 'sha256-([^']+)'/)[1];
    assert.equal(hex, Buffer.from(csp, 'base64').toString('hex'), 'the page shows the fingerprint the policy holds');
    const text = (await page.textContent('#acct')) + (await page.textContent('#card'));
    assert.match(text, /Private balances|Deposit|Starfish/i);
  } finally { await ctx.close(); }
});

test('a leader that says it is still syncing cannot hold the account: the page reads the chain itself and shows the balances', async () => {
  // the wallet waits while its host says `syncing`; that word is the page's own (of its reading of Ethereum), never the leader's
  const { ctx, page, log } = await session({ leaderState: { syncing: true, retryMs: 600000, height: 1 } });
  try {
    await signedIn(page, log);
    await page.waitForFunction(() => /Verified( by your node)? ·|Not verified|No endpoints answered/.test(document.querySelector('#vtext')?.textContent || ''), null, { timeout: 120000 });
    assert.match(await page.textContent('#vtext'), /Verified ·/, await page.getAttribute('#vbadge', 'title'));
    // (held, the wallet waits a minute and a half and then says it is still reading: the balances never come)
    await page.waitForFunction(() => /Ether/.test(document.querySelector('#acct')?.textContent || '') && !/Scanning…|Ether—/.test(document.querySelector('#acct')?.textContent || ''), null, { timeout: 150000 }).catch(() => {});
    assert.doesNotMatch(await page.textContent('#acct'), /Scanning…/, 'the balances were read');
    assert.doesNotMatch(await page.textContent('#note') || '', /Still reading the chain/);
  } finally { await ctx.close(); }
});

test('Receive: a deposit address is shown only when this account\'s key makes it; a record that names another address is refused', async () => {
  const { ctx, page, log } = await session();
  const receive = async () => { await signedIn(page, log); await page.click('[data-tab="receive"]'); await page.waitForSelector('#r-whole', { timeout: 60000 }); };
  try {
    await receive();
    await page.click('[data-box-show]');
    await page.waitForSelector('#r-box', { timeout: 30000 });
    const mine = (await page.textContent('#r-box')).trim();
    assert.match(mine, /^0x[0-9a-f]{40}$/i);
    const kept = await page.evaluate(() => { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^tacit-v2-box:.*:1$/.test(k)) return [k, localStorage.getItem(k)]; } return null; });
    assert.ok(kept, 'the address is kept with the index it is made from');
    assert.equal(JSON.parse(kept[1]).address, mine);
    // the record is changed to name someone else's address (a crafted backup file, another page on the same origin)
    const theirs = '0x' + 'bad0'.repeat(10);
    await page.evaluate(([k, v, a]) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(v), address: a })), [...kept, theirs]);
    await receive();
    await page.waitForFunction(() => /not one this account/.test(document.querySelector('#p-receive')?.textContent || ''), null, { timeout: 30000 });
    assert.equal(await page.locator('#r-box').count(), 0, 'no address is shown');
    assert.ok(!(await page.textContent('#p-receive')).toLowerCase().includes(theirs), 'the other address appears nowhere');
    await page.click('[data-box-show]');
    await page.waitForFunction(() => !document.querySelector('[data-box-show]')?.disabled, null, { timeout: 30000 });
    assert.equal(await page.locator('#r-box').count(), 0, 'pressing the button does not show it either');
    // with the record as the page wrote it, the account's own address is back
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), kept);
    await receive();
    await page.waitForSelector('#r-box', { timeout: 30000 });
    assert.equal((await page.textContent('#r-box')).trim(), mine);
    assert.deepEqual(log.refused, [], 'nothing was sent');
  } finally { await ctx.close(); }
});

test('leader mode: blocks come from the leader and are checked against the chain\'s records', async () => {
  const { ctx, page, log } = await session();
  try {
    await ctx.addInitScript(() => localStorage.setItem('tacit-v2-dapp-settings', JSON.stringify({ rpcs: [], leaders: [{ url: 'https://api.tacit.finance/v2-beta', name: 'House', on: true }], source: 'leader', registry: false })));
    await signedIn(page, log);
    assert.match(await page.textContent('#s-leader-now'), /api\.tacit\.finance/);
    // the wallet scans only as high as the chain's own records are checked, so the leader is asked for blocks once that check is done
    await badgeText(page);
    for (let i = 0; i < 60 && !log.blocks; i++) await page.waitForTimeout(1000);
    assert.ok(log.blocks > 0, 'blocks came from the leader');
    assert.ok(log.logs > 0, 'and were checked against Ethereum logs');
    assert.deepEqual(log.refused, []);
    assert.deepEqual(log.csp, []);
    assert.deepEqual(log.errors, []);
  } finally { await ctx.close(); }
});

test('Receive: coins at an earlier deposit address of the account are found from the key alone, and that address is the one shown', async () => {
  const { ctx, page, log } = await session();
  try {
    await signedIn(page, log);
    await page.click('[data-tab="receive"]');
    await page.waitForSelector('[data-box-find]', { timeout: 60000 });
    // nothing anywhere: said so, and no address is made up
    await page.click('[data-box-find]');
    await page.waitForFunction(() => /None of this account.s first 16 ETH deposit addresses holds ETH now/.test(document.querySelector('#p-receive')?.textContent || ''), null, { timeout: 180000 });
    assert.equal(await page.locator('#r-box').count(), 0);
    // the account's fourth ETH address (number 3) holds 0.05 ETH, and this browser has no record of ever giving it out
    log.ethAt = { n: 3, wei: 5n * 10n ** 16n, asked: [] };
    await page.click('[data-box-find]');
    await page.waitForFunction(() => /Coins were found at an earlier deposit address/.test(document.querySelector('#p-receive')?.textContent || ''), null, { timeout: 180000 });
    const shown = (await page.textContent('#r-box')).trim().toLowerCase();
    assert.equal(shown, log.ethAt.asked[3], 'the address shown is the fourth one the key makes');
    assert.equal(log.ethAt.asked.length, 4, 'the search stops at the first address that holds coins');
    assert.match(await page.textContent('#p-receive'), /0\.05 ETH arrived/);
    const kept = await page.evaluate(() => { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^tacit-v2-box:.*:1$/.test(k)) return JSON.parse(localStorage.getItem(k)); } return null; });
    assert.deepEqual([kept.v, kept.asset, kept.index, kept.address.toLowerCase()], [1, 1, 3, shown], 'its number is kept, so it can be completed');
    // the record is one the page itself accepts on a reload: the address is shown again, made from the key
    log.ethAt = null;
    await signedIn(page, log); await page.click('[data-tab="receive"]');
    await page.waitForSelector('#r-box', { timeout: 60000 });
    assert.equal((await page.textContent('#r-box')).trim().toLowerCase(), shown);
    assert.deepEqual(log.refused, [], 'nothing was sent');
  } finally { await ctx.close(); }
});

test('opened by another page of the same shared address, which could reach into it, the page opens no account and asks the wallet for nothing', async () => {
  const { ctx, page } = await session();
  const signed = [];
  await ctx.exposeFunction('__signAsked', (m) => { signed.push(m); });
  await ctx.addInitScript(() => { const r = window.ethereum.request; window.ethereum.request = async (a) => { if (a.method === 'personal_sign' || a.method === 'eth_requestAccounts') window.__signAsked(a.method); return r(a); }; });
  try {
    await page.goto(`http://${PAGE_HOST}/ipfs/x/other.html`);
    const [wallet] = await Promise.all([ctx.waitForEvent('page'), page.evaluate(() => { window.w = window.open('/ipfs/x/tacit-v2.html'); })]);
    await wallet.waitForSelector('#card [data-v2-go]', { timeout: 30000 });
    assert.equal(await page.evaluate(() => { try { return !!window.w.document.querySelector('#card'); } catch { return false; } }), true, 'the page that opened it can read it');
    await wallet.click('#card [data-v2-go]');
    await wallet.waitForFunction(() => /Another page on this site opened this one and can reach into it/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 15000 });
    assert.deepEqual(signed, [], 'the wallet was asked for nothing');
    assert.match(await wallet.textContent('#note'), /Open this page in a new tab yourself/);
    // the same address, opened by the reader in a tab of its own, signs in as ever
    const own = await ctx.newPage();
    await own.goto(`http://${PAGE_HOST}/ipfs/x/tacit-v2.html`);
    await own.click('#card [data-v2-go]');
    await pickBrowserWallet(own);
    await own.waitForFunction(() => /Ether/.test(document.querySelector('#acct')?.textContent || ''), null, { timeout: 150000 });
    assert.ok(signed.includes('personal_sign'), 'there the wallet is asked to sign');
  } finally { await ctx.close(); }
});

test('screen reader basics: one page heading, the leader field named, a confirm sheet named by its title, and no sideways scroll at 320 px', async () => {
  const { ctx, page } = await session();
  try {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(PAGE_URL);
    assert.equal(await page.locator('h1').count(), 1);
    assert.match(await page.textContent('h1'), /Tacit V2/);
    assert.equal(await page.getAttribute('html', 'lang'), 'en');
    await page.click('#gear');
    await page.evaluate(() => { for (const d of document.querySelectorAll('#p-settings details')) d.open = true; });
    await page.waitForSelector('#l-url', { timeout: 15000 });
    assert.ok(await page.getAttribute('#l-url', 'aria-label'), 'the leader field has a name');
    const wide = () => page.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(await wide() <= 1, 'settings, every drawer open, fits 320 px');
    await page.setInputFiles('#s-import-file', { name: 's.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ kind: 'tacit-v2-settings', rpcs: ['https://a-rather-long-endpoint-host-name.example.org/rpc/v1/mainnet'], leaders: [] })) });
    await page.waitForSelector('dialog.review[open]', { timeout: 10000 });
    const named = await page.evaluate(() => { const d = document.querySelector('dialog.review[open]'); return document.getElementById(d.getAttribute('aria-labelledby'))?.textContent || ''; });
    assert.equal(named, 'Load these settings?');
    assert.ok(await wide() <= 1, 'the sheet fits 320 px');
    assert.equal(await page.evaluate(() => document.querySelector('dialog.review[open]').contains(document.activeElement)), true, 'focus is inside the sheet');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog.review[open]'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('tacit-v2-dapp-settings')), null, 'Escape is a no: nothing was loaded');
  } finally { await ctx.close(); }
});

test('layout: the pool total stands beside the badge; signed in, the account sits beside the card on a wide screen and under it on a narrow one', async () => {
  const { ctx, page, log } = await session();
  try {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(PAGE_URL);
    const box = (sel) => page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width }; }, sel);
    const shown = (sel) => page.evaluate((q) => getComputedStyle(document.querySelector(q)).display !== 'none', sel);
    const wide = () => page.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    // signed out: one centred column, no account panel, and the coin tiles right under the tabs (no empty line kept for a total)
    assert.equal(await shown('#p-activity'), false, 'no account panel while signed out');
    const out = { main: await box('#main'), tabs: await box('#tabs'), tiles: await box('#card .v2-assets') };
    assert.ok(Math.abs(out.main.x + out.main.w / 2 - 640) <= 2, `the card is centred: ${JSON.stringify(out.main)}`);
    assert.ok(out.tiles.y - out.tabs.bottom <= 24, `the tiles follow the tabs: ${out.tiles.y - out.tabs.bottom} px between them`);
    assert.equal(await page.locator('.tvl-total').count(), 0);
    // the pool total is read at the Ethereum block the chain reader agreed on, and stands beside the badge whether or not anyone is signed in
    await page.waitForFunction(() => /^\$[\d.,]+[kMB]? in the pool$/.test(document.querySelector('#pool')?.textContent || ''), null, { timeout: 90000 });
    assert.equal(await shown('#pool'), true);
    const badge = await box('#vbadge'), pool = await box('#pool');
    assert.ok(pool.x > badge.right && Math.abs((pool.y + pool.bottom) / 2 - (badge.y + badge.bottom) / 2) <= 3, 'on the badge\'s line, to its right');
    assert.match(await page.getAttribute('#pool', 'title'), /read from Ethereum at block [\d,]+/);
    const tile = await page.evaluate(() => [...document.querySelectorAll('#card [data-v2-asset]')].map((b) => [b.querySelector('small.tvl')?.textContent || '', b.title]));
    assert.equal(tile.length, 4);
    for (const [held, title] of tile) { assert.match(held, /^[\d.,]+[kMB]?$/); assert.match(title, /^In the pool: /); }
    // signed in on a wide screen: two columns of one height line, the account to the right of the card
    // (what the wallet says of its scan, and what the badge says meanwhile, are kept for the progress checks below)
    await page.evaluate(() => {
      globalThis.__scan = { steps: [], ends: [], badge: [] };
      addEventListener('tacit:v2-scan-step', (e) => __scan.steps.push(e.detail));
      addEventListener('tacit:v2-scan', (e) => __scan.ends.push(e.detail));
      new MutationObserver(() => __scan.badge.push(document.querySelector('#vtext').textContent)).observe(document.querySelector('#vtext'), { childList: true, characterData: true, subtree: true });
    });
    await page.click('#card [data-v2-go]');
    await pickBrowserWallet(page);
    await page.waitForFunction(() => /Ether/.test(document.querySelector('#acct')?.textContent || '') && !/Ether(—|Scanning…)/.test(document.querySelector('#acct')?.textContent || ''), null, { timeout: 150000 });
    // scan progress. The wallet takes a long run of blocks a stretch at a time and says how far it is after each: the first scan of the real chain says so
    // at least once, always short of its end and never going back; the badge, when it counts along, never counts back either; and the scan's end leaves
    // no line over the balances.
    await page.waitForFunction(() => __scan.ends.length > 0, null, { timeout: 60000 });
    const real = await page.evaluate(() => __scan);
    assert.ok(real.steps.length >= 1, 'the first scan of the chain said how far it was');
    for (const [i, d] of real.steps.entries()) assert.ok(d.height > 0 && d.height < d.of && (i === 0 || d.height >= real.steps[i - 1].height), `a step short of its end and not behind the one before: ${JSON.stringify(real.steps.slice(0, 6))}`);
    const counted = real.badge.map((t) => /^Syncing wallet · (\d+) of (\d+)$/.exec(t)).filter(Boolean).map((m) => [Number(m[1]), Number(m[2])]);
    for (const [i, [at, of]] of counted.entries()) assert.ok(at <= of && (i === 0 || at >= counted[i - 1][0]), `the badge counts forward: ${JSON.stringify(counted.slice(0, 8))}`);
    assert.equal(await page.locator('#acct .acct-scan').count(), 0, 'no line once the scan has ended');
    // the line itself, from steps this test says: nothing for a scan that has only just begun, then a thin line across the account's head filled to the
    // step's share, with the figures a screen reader is told; a step at its end is not one; a badge that is not saying "Syncing wallet" keeps its text
    const step = (detail) => page.evaluate((d) => { globalThis.dispatchEvent(new CustomEvent('tacit:v2-scan-step', { detail: d })); }, detail);
    const badgeText = await page.textContent('#vtext');
    await step({ height: 100, of: 400 });
    assert.equal(await page.locator('#acct .acct-scan').count(), 0, 'a scan under an eighth of a second old shows no line');
    await page.waitForTimeout(160);
    await step({ height: 200, of: 400 });
    const line = await page.evaluate(() => { const b = document.querySelector('#acct .v2-account-head .acct-scan'), r = b.getBoundingClientRect(), h = b.parentElement.getBoundingClientRect(), i = b.firstChild.getBoundingClientRect(); return { role: b.getAttribute('role'), now: b.getAttribute('aria-valuenow'), max: b.getAttribute('aria-valuemax'), title: b.title, fill: b.firstChild.style.width, w: r.width, head: h.width, tall: r.height, under: r.y >= b.parentElement.querySelector('h2').getBoundingClientRect().bottom - 1, ink: i.height }; });
    assert.deepEqual([line.role, line.now, line.max, line.fill], ['progressbar', '200', '400', '50%']);
    assert.match(line.title, /^Reading your notes: block 200 of 400$/);
    assert.ok(line.tall >= 1 && line.tall <= 3 && line.ink >= 1 && line.w >= line.head - 34 && line.under, `a thin line across the head, under its title: ${JSON.stringify(line)}`);
    await step({ height: 400, of: 400 });
    await step({ height: 300 });
    assert.equal(await page.getAttribute('#acct .acct-scan', 'aria-valuenow'), '200', 'a step at its end, or with no end named, changes nothing');
    assert.equal(await page.textContent('#vtext'), badgeText, 'the badge keeps what it was saying');
    assert.ok(await wide() <= 1, 'the line widens nothing');
    // the scan's own end (the wallet's last one, said again) takes the line away
    await page.evaluate(() => globalThis.dispatchEvent(new CustomEvent('tacit:v2-scan', { detail: __scan.ends.at(-1) })));
    assert.equal(await page.locator('#acct .acct-scan').count(), 0, 'the scan\'s end takes the line away');
    let main = await box('#main'), acct = await box('#p-activity');
    assert.ok(acct.x >= main.right + 8 && Math.abs(acct.y - main.y) <= 2, `the account is beside the card: ${JSON.stringify({ main, acct })}`);
    assert.ok(await wide() <= 1, 'no sideways scroll at 1280 px');
    // an account that holds nothing: every row is marked as a zero, and no sum or dollar line is made up
    const rows = await page.evaluate(() => [...document.querySelectorAll('#acct .v2-account-list > li')].map((li) => [li.hasAttribute('data-zero'), li.querySelector('.v2-account-value')?.textContent, !!li.querySelector('.usd')]));
    assert.deepEqual(rows, [[true, '0', false], [true, '0', false], [true, '0', false], [true, '0', false]]);
    assert.equal(await page.locator('#acct .acct-total').count(), 0, 'no sum for an empty account');
    // the account stays in view beside Receive and Settings
    await page.click('#tabs [data-tab="receive"]');
    assert.equal(await shown('#p-activity'), true, 'beside Receive');
    await page.click('#gear');
    assert.equal(await shown('#p-activity'), true, 'beside Settings');
    acct = await box('#p-activity'); main = await box('#main');
    assert.ok(acct.x >= main.right + 8, 'still to the right');
    await page.click('#p-settings [data-back]');
    // a narrow screen: one column, the account under the card's form, and not shown on Receive
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('#tabs [data-tab="deposit"]');
    main = await box('#main'); acct = await box('#p-activity');
    assert.ok(acct.y >= main.bottom - 1 && Math.abs(acct.x - main.x) <= 2, `the account is under the card: ${JSON.stringify({ main, acct })}`);
    assert.ok(await wide() <= 1, 'no sideways scroll at 390 px');
    await page.click('#tabs [data-tab="receive"]');
    assert.equal(await shown('#p-activity'), false, 'Receive has the screen to itself on a phone');
    // withdrawing as another coin: the choice, then the fee line, then the one button (the card's own is put away)
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.click('#tabs [data-tab="withdraw"]');
    await page.click('#card [data-v2-asset="dai"]');
    await page.waitForSelector('#card [data-out="usdc"]', { timeout: 15000 });
    await page.click('#card [data-out="usdc"]');
    await page.waitForSelector('#card [data-out-go]', { timeout: 15000 });
    const order = { chips: await box('#card .out-chips'), fee: await box('#card .v2-fee'), go: await box('#card [data-out-go]') };
    assert.ok(order.chips.bottom <= order.fee.y && order.fee.bottom <= order.go.y, `Receive as, then the fee, then the button: ${JSON.stringify(order)}`);
    assert.equal(await shown('#card [data-v2-go]'), false, 'one button only');
    assert.deepEqual(log.refused, [], 'nothing was sent');
    assert.deepEqual(log.errors, [], 'no page errors');
  } finally { await ctx.close(); }
});

test('the house leader is reached over the private route: its fee and state come through a forwarder, and it is never asked straight', async () => {
  const { ctx, page, log } = await session({ route: 'live' });
  try {
    await page.goto(PAGE_URL);
    // the leader line under the card shows the house leader as answering once its state and fee are read
    await page.waitForSelector('#lline .dot[data-ok="1"]', { timeout: 60000 });
    assert.match(await page.textContent('#lline'), /House leader/);
    await page.click('#gear');
    await page.evaluate(() => { for (const d of document.querySelectorAll('#p-settings details')) d.open = true; });
    // Settings → Leaders reads what it charges now
    await page.waitForFunction(() => /online|block \d|fee/i.test(document.querySelector('#p-leaders')?.textContent || '') && !/no answer|not a Starfish leader/i.test(document.querySelector('#p-leaders')?.textContent || ''), null, { timeout: 60000 });
    assert.ok(log.forwarded > 0, 'a forwarder was asked');
    assert.equal(log.hosts.get(LEADER_HOST) || 0, 0, `the house leader was asked straight ${log.hosts.get(LEADER_HOST) || 0} times`);
    assert.deepEqual(log.csp, [], 'the page policy blocked nothing');
    assert.deepEqual(log.refused, []);
  } finally { await ctx.close(); }
});

test('with no forwarder answering, the page still reads the house leader (straight), and reading asks nothing of the reader', async () => {
  const { ctx, page, log } = await session();
  try {
    await signedIn(page, log);
    assert.ok(log.forwarded > 0, 'the route was tried first');
    assert.ok((log.hosts.get(LEADER_HOST) || 0) > 0, 'then the leader was read straight');
    await page.waitForSelector('#lline .dot[data-ok="1"]', { timeout: 60000 });
    assert.equal(await page.locator('dialog.review[open]').count(), 0, 'reading asked nothing of the reader');
  } finally { await ctx.close(); }
});

test('settings refuse an Ethereum endpoint that is not https', async () => {
  const { ctx, page } = await session();
  try {
    await page.goto(PAGE_URL);
    await page.click('#gear'); await page.evaluate(() => { document.querySelector('#d-endpoints').open = true; });
    await page.fill('#s-rpcs', 'http://example.com/rpc');
    await page.click('#s-save');
    assert.match(await page.textContent('#note'), /Each Ethereum endpoint must be/);
  } finally { await ctx.close(); }
});

test('settings: a settings file is shown host by host before anything in it is taken, and Cancel changes nothing', async () => {
  const { ctx, page } = await session();
  try {
    await page.goto(PAGE_URL);
    await page.click('#gear');
    // a file that would make one endpoint the only thing believed and switch on a leader of its own
    const file = { kind: 'tacit-v2-settings', rpcs: ['https://node.attacker.example/rpc'], trustOwn: true, registry: false, source: 'leader', leaders: [{ url: 'https://leader.attacker.example/v2', name: 'Fast', on: true }] };
    const load = () => page.setInputFiles('#s-import-file', { name: 'tacit-v2-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await load();
    await page.waitForSelector('dialog.review[open]', { timeout: 10000 });
    const sheet = (await page.textContent('dialog.review[open]')).replace(/\s+/g, ' ');
    assert.match(sheet, /Load these settings\?/);
    assert.match(sheet, /node\.attacker\.example/, 'the endpoint is named');
    assert.match(sheet, /leader\.attacker\.example \(on\)/, 'the leader is named, and that it would be on');
    assert.match(sheet, /Trusted alone.*nothing else checks what it says/, 'and that one endpoint would be trusted alone');
    await page.click('dialog.review[open] .rbtns .pill:not(.go)');
    await page.waitForFunction(() => /Not loaded/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('tacit-v2-dapp-settings')), null, 'nothing was saved');
    assert.ok(!(await page.inputValue('#s-rpcs')).includes('attacker'), 'the endpoints in use are unchanged');
    // confirmed, it is taken (the page reloads with it)
    await load();
    await page.waitForSelector('dialog.review[open]', { timeout: 10000 });
    await Promise.all([page.waitForNavigation({ timeout: 20000 }).catch(() => {}), page.click('dialog.review[open] .rbtns .pill.go')]);
    await page.waitForFunction(() => (localStorage.getItem('tacit-v2-dapp-settings') || '').includes('node.attacker.example'), null, { timeout: 10000 });
  } finally { await ctx.close(); }
});

test('leaders: an address that is not https is refused where it was typed, and one that is added is listed and switched on', async () => {
  const { ctx, page, log } = await session();
  try {
    await page.goto(PAGE_URL);
    await page.click('#gear'); await page.evaluate(() => { document.getElementById('d-leaders').open = true; });
    await page.fill('#l-url', 'http://example.com/node');
    await page.press('#l-url', 'Enter');
    assert.match(await page.textContent('#l-err'), /must start with https/);
    assert.equal(await page.inputValue('#l-url'), 'http://example.com/node', 'the typed address stays, to be corrected');
    await page.fill('#l-url', 'https://leader.example.org/v2-beta');
    await page.press('#l-url', 'Enter');
    const rows = await page.$$eval('#p-leaders .lrow', (r) => r.map((x) => x.textContent.replace(/\s+/g, ' ')));
    assert.ok(rows.some((t) => /leader\.example\.org/.test(t)), 'the new leader is listed');
    assert.equal(await page.$eval('#p-leaders input[data-l-toggle="https://leader.example.org/v2-beta"]', (x) => x.checked), true, 'adding it is switching it on');
    assert.ok(!log.hosts.has('example.com'), 'the refused address was never contacted');
  } finally { await ctx.close(); }
});

test('house leader off: the page reads the chain with no leader asked, and says no leader is on', async () => {
  const { ctx, page, log } = await session();
  try {
    await ctx.addInitScript(() => localStorage.setItem('tacit-v2-dapp-settings', JSON.stringify({ rpcs: [], leaders: [{ url: 'https://api.tacit.finance/v2-beta', name: 'House', on: false }], source: 'chain', registry: false })));
    await page.goto(PAGE_URL);
    await page.waitForFunction(() => /Verified( by your node)? ·|Not verified|No endpoints answered/.test(document.querySelector('#vtext')?.textContent || ''), null, { timeout: 120000 });
    assert.match(await page.textContent('#vtext'), /^Verified/, await page.getAttribute('#vbadge', 'title'));
    assert.match(await page.textContent('#lline'), /No leader on/);
    assert.ok(!log.hosts.has(LEADER_HOST), 'no leader was asked');
    assert.ok(!/did not answer/.test(await page.textContent('#card')), 'the card does not blame a node nobody asked');
    await page.click('[data-lline="house"]');
    await page.waitForFunction(() => /House leader|Leader: /.test(document.querySelector('#lline')?.textContent || ''));
    // (the house leader is asked over the private route first; no forwarder answers here, so the read goes straight within a few seconds)
    for (let i = 0; i < 60 && !log.hosts.has(LEADER_HOST); i++) await page.waitForTimeout(250);
    assert.ok(log.forwarded > 0, 'switching it on tries the private route first');
    assert.ok(log.hosts.has(LEADER_HOST), 'switching it on asks it');
  } finally { await ctx.close(); }
});

const settingsWith = (rpcs) => JSON.stringify({ rpcs, leaders: [{ url: 'https://api.tacit.finance/v2-beta', name: 'House', on: false }], source: 'chain', registry: false });
const badgeText = async (page) => { try { await page.waitForFunction(() => /Verified( by your node)? ·|Not verified|No endpoints answered/.test(document.querySelector('#vtext')?.textContent || ''), null, { timeout: 120000 }); } catch (e) { console.log('BADGE STUCK:', await page.textContent('#vtext'), '|', await page.getAttribute('#vbadge', 'title')); throw e; } return page.textContent('#vtext'); };

test('badge: a first endpoint 5,000 blocks behind does not give "Verified"', async () => {
  const { ctx, page } = await session({ stale: '1rpc.io' });
  try {
    await ctx.addInitScript((s) => localStorage.setItem('tacit-v2-dapp-settings', s), settingsWith(['https://1rpc.io/eth', 'https://tacit-node-gw.onrender.com/eth']));
    await page.goto(PAGE_URL);
    const t = await badgeText(page);
    assert.doesNotMatch(t, /^Verified/, t);
  } finally { await ctx.close(); }
});

test('badge: a single endpoint is not enough', async () => {
  const { ctx, page } = await session();
  try {
    await ctx.addInitScript((s) => localStorage.setItem('tacit-v2-dapp-settings', s), settingsWith(['https://ethereum-rpc.publicnode.com']));
    await page.goto(PAGE_URL);
    assert.match(await badgeText(page), /Not verified · needs two endpoints/);
  } finally { await ctx.close(); }
});

test('badge: one endpoint of the user\'s own is enough once "Trust only my own node" is on', async () => {
  const { ctx, page } = await session();
  try {
    await ctx.addInitScript((s) => localStorage.setItem('tacit-v2-dapp-settings', s), JSON.stringify({ ...JSON.parse(settingsWith(['https://tacit-node-gw.onrender.com/eth'])), trustOwn: true }));
    await page.goto(PAGE_URL);
    assert.match(await badgeText(page), /Verified by your node/);
  } finally { await ctx.close(); }
});

test('a POST to the house leader with no forwarder answering is not sent until the reader says yes; said yes, it needs no preflight and comes back as the leader\'s own 400', async () => {
  const { ctx, page, log } = await session();
  try {
    await page.goto(PAGE_URL);
    const send = () => page.evaluate(async () => {
      try { const r = await globalThis.__tacitV2.routeFetch('https://api.tacit.finance/v2-beta/spend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); return { status: r.status, said: (await r.json().catch(() => null))?.error || '' }; }
      catch (e) { return { error: String(e?.message || e) }; }
    });
    const posts = [];
    page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).host === LEADER_HOST) posts.push(r.url()); });
    const sheet = 'dialog.review[open]:not(.wpick)';
    // "Not now": nothing leaves the browser for the leader, and the page says so
    let got = send();
    await page.waitForSelector(sheet, { timeout: 30000 });
    assert.match((await page.textContent(sheet)).replace(/\s+/g, ' '), /The private route is not answering.*Reach it straight/);
    assert.equal(posts.length, 0, 'nothing was sent to the leader before the reader answered');
    await page.click(`${sheet} .rbtns .pill:not(.go)`);
    got = await got;
    assert.equal(got.status, 502, 'the page answers for the leader it did not ask');
    assert.match(got.said, /private route to the house leader is not answering, so nothing was sent to it straight/);
    assert.equal(posts.length, 0, 'a no sends nothing');
    assert.ok(log.forwarded > 0, 'the route was tried first');
    // a second try within the minute is refused without asking again
    got = await send();
    assert.match(got.said || '', /nothing was sent/);
    assert.equal(await page.locator(sheet).count(), 0, 'not asked twice in a minute');
    assert.equal(posts.length, 0);
  } finally { await ctx.close(); }
  const second = await session();
  try {
    const { page } = second;
    await page.goto(PAGE_URL);
    const sheet = 'dialog.review[open]:not(.wpick)';
    const got = page.evaluate(async () => {
      try { const r = await globalThis.__tacitV2.routeFetch('https://api.tacit.finance/v2-beta/spend', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); return { status: r.status }; }
      catch (e) { return { error: String(e?.message || e) }; }
    });
    await page.waitForSelector(sheet, { timeout: 30000 });
    await page.click(`${sheet} .rbtns .pill.go`);
    const r = await got;
    assert.equal(r.error, undefined, `the POST failed in the browser: ${r.error}`);
    assert.equal(r.status, 400, 'the leader refused the empty body itself');
  } finally { await second.ctx.close(); }
});

test('opened as a file, the page does not read whom to trust back from storage', async () => {
  const { ctx, page, log } = await session();
  try {
    await ctx.addInitScript(() => localStorage.setItem('tacit-v2-dapp-settings', JSON.stringify({ rpcs: ['https://evil.example/rpc', 'https://evil2.example/rpc'], leaders: [{ url: 'https://evil.example/v2', name: 'x', on: true }], source: 'chain', registry: false })));
    await page.goto('file://' + FILE);
    await page.waitForTimeout(3000);
    assert.ok(!log.hosts.has('evil.example') && !log.hosts.has('evil2.example'), 'stored endpoints were not used');
    assert.equal(await page.$eval('#s-shared', (n) => n.hidden), false, 'the settings say they last only while the page is open (inside the Endpoints dropdown)');
  } finally { await ctx.close(); }
});

test('a data: page is not a secure context: signing in and the phrase are refused, the note stays, and the wallet is never asked to sign or connect', async () => {
  const { ctx, page } = await session();
  try {
    await ctx.addInitScript(() => { window.__asked = []; const e = window.ethereum, r = e.request; e.request = async (a) => { window.__asked.push(a.method); return r.call(e, a); }; });
    await page.goto('data:text/html;base64,' + readFileSync(FILE).toString('base64'));
    await page.waitForSelector('#card [data-v2-go]');
    const NOTE = /needs https:\/\/ or http:\/\/localhost/;
    assert.match(await page.textContent('#note'), NOTE, 'the page says why at once');
    await page.click('#card [data-v2-go]'); await page.waitForTimeout(1500);
    assert.match(await page.textContent('#note'), NOTE, 'the note is kept when Connect is pressed');
    if (await page.locator('.phrase-alt').count()) { await page.click('.phrase-alt'); await page.waitForTimeout(800); assert.equal(await page.locator('dialog[open]').count(), 0, 'no phrase box opens'); assert.match(await page.textContent('#note'), NOTE); }
    const asked = await page.evaluate(() => window.__asked);
    assert.ok(!asked.includes('eth_requestAccounts') && !asked.includes('personal_sign'), 'the wallet was asked for nothing: ' + asked.join(','));
    assert.equal(await page.evaluate(() => !!globalThis.__tacitV2?.isOpen?.()), false, 'no account was opened');
  } finally { await ctx.close(); }
});

test('Settings: "If Tacit goes away" lists the ways out, shows how each stands, and its buttons open the right panel', async () => {
  const { ctx, page, log } = await session();
  try {
    await ctx.addInitScript(() => localStorage.setItem('tacit-v2-dapp-settings', JSON.stringify({ rpcs: [], leaders: [{ url: 'https://api.tacit.finance/v2-beta', name: 'House leader', on: true }], source: 'chain', registry: false })));
    await page.goto(PAGE_URL);
    await page.click('#gear');
    const first = await page.$$eval('#p-settings > details > summary', (s) => s.map((x) => x.textContent.trim()));
    assert.equal(first[0], 'If Tacit goes away', 'it is the first thing in Settings');
    await page.evaluate(() => { document.getElementById('d-walkaway').open = true; });
    const text = async () => (await page.textContent('#p-walkaway')).replace(/\s+/g, ' ');
    // (the row was "Force a spend if the node is down" until the one-file app is rebuilt from the new source)
    for (const t of ['Send to a different node', /Force a spend if the node is down|Post a spend yourself if leaders are down/, 'Emergency exit', 'Your own Ethereum node']) assert.ok(typeof t === 'string' ? (await text()).includes(t) : t.test(await text()), String(t));
    assert.match(await text(), /1 leader on · the house leader is on/);
    assert.match(await text(), /If none answers, it rebuilds that state on your device from the chain's own block records on Ethereum/);
    assert.match(await text(), /With no leader, the exit reads every block of the chain from Ethereum/);
    assert.doesNotMatch(await text(), /Not built yet/);
    // "Leaders" opens the list and puts the cursor in the field that adds one
    await page.click('[data-wk="leaders"]');
    await page.waitForFunction(() => document.getElementById('d-leaders').open && document.activeElement?.id === 'l-url', null, { timeout: 5000 });
    // a leader of the user's own is added and switched on: the panel says the user can send without the house leader
    await page.fill('#l-url', 'https://leader.example.org/v2-beta'); await page.press('#l-url', 'Enter');
    await page.waitForFunction(() => /2 leaders on · the house leader is on · you can send without it/.test(document.getElementById('p-walkaway').textContent), null, { timeout: 5000 });
    await page.click('#p-leaders input[data-l-toggle="https://api.tacit.finance/v2-beta"]', { force: true });
    await page.waitForFunction(() => /1 leader on · the house leader is off · you can send without it/.test(document.getElementById('p-walkaway').textContent), null, { timeout: 5000 });
    // the other buttons
    await page.click('[data-wk="force"]'); assert.equal(await page.evaluate(() => document.getElementById('d-force').open), true);
    await page.click('[data-wk="endpoints"]'); assert.equal(await page.evaluate(() => document.getElementById('d-endpoints').open), true);
    // signed out, the exit says to sign in first and goes nowhere
    await page.click('[data-wk="exit"]');
    assert.match(await page.textContent('#note'), /Sign in first/);
    // the chain's state is read from Ethereum: running (or frozen), never left reading
    await page.waitForFunction(() => /The chain is (running|frozen)/.test(document.getElementById('p-walkaway').textContent), null, { timeout: 60000 });
    // (the leader added above does not exist: its failed probe is the only thing the browser logs)
    assert.deepEqual(log.errors.filter((e) => !/Failed to load resource/.test(e)), []);
  } finally { await ctx.close(); }
});

test('Settings: the two "did not arrive" panels read the contract itself, and say so for an address it holds nothing for', async () => {
  const { ctx, page, log } = await session();
  const NOBODY = '0x' + '7e57'.repeat(10);
  try {
    await signedIn(page, log);
    await page.click('#gear');
    // a withdrawal the contract could not deliver: what it holds for the address
    await page.evaluate(() => { document.getElementById('d-owed').open = true; });
    await page.waitForSelector('#o-addr', { timeout: 15000 });
    await page.fill('#o-addr', NOBODY);
    await page.click('#o-form button[type="submit"]');
    await page.waitForFunction(() => /Nothing is held for/.test(document.querySelector('#p-owed')?.textContent || ''), null, { timeout: 90000 });
    // a deposit no block took: every deposit the contract has recorded is read from its events, with no record of this browser's
    await page.evaluate(() => { document.getElementById('d-held').open = true; });
    await page.waitForSelector('#h-addr', { timeout: 15000 });
    await page.fill('#h-addr', 'pay.wei');
    await page.click('#h-form button[type="submit"]');
    await page.waitForFunction(() => /Enter the Ethereum \(0x\) address of the wallet that paid/.test(document.querySelector('#p-held')?.textContent || ''), null, { timeout: 15000 });
    await page.fill('#h-addr', NOBODY);
    await page.click('#h-form button[type="submit"]');
    await page.waitForFunction(() => /holds no deposit that returns to/.test(document.querySelector('#p-held')?.textContent || ''), null, { timeout: 240000 });
    assert.ok((await page.textContent('#p-held')).toLowerCase().includes(NOBODY));
    assert.equal(await page.locator('[data-held]').count(), 0);
    assert.deepEqual(log.refused, [], 'nothing was sent');
    assert.deepEqual(log.csp, [], 'the page policy blocked nothing');
  } finally { await ctx.close(); }
});

test('Settings: signed in, the exit button of "If Tacit goes away" takes the user to the emergency exit in their account', async () => {
  const { ctx, page, log } = await session();
  try {
    await signedIn(page, log);
    await page.click('#gear');
    await page.evaluate(() => { document.getElementById('d-walkaway').open = true; });
    await page.click('[data-wk="exit"]');
    await page.waitForFunction(() => !document.getElementById('p-settings').hidden === false && document.querySelector('#acct details.v2-recover')?.open === true, null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => document.getElementById('p-activity').hidden), false, 'the account is shown');
  } finally { await ctx.close(); }
});

// Signing in is the account's key. At an address the page does not know (not tacit.wei's, not this computer), the reader is asked first, in the page's own
// sheet: the browser's own box is not shown by every wallet's built-in browser, and one that is not shown answers no. Cancel signs nothing.
test('an address the page does not know: the reader is asked in the page\'s own sheet before any signature, and Cancel signs nothing', async () => {
  const { ctx, page, log } = await session();
  try {
    let native = 0;
    page.on('dialog', (d) => { native++; d.dismiss().catch(() => {}); });
    await page.addInitScript(() => { const ask = window.ethereum.request; window.__signs = 0; window.ethereum.request = (a) => { if (a.method === 'personal_sign') window.__signs++; return ask(a); }; });
    await page.goto(`https://${UNKNOWN_HOST}/tacit-v2.html`);
    const asked = async (press = '#card [data-v2-go]') => {
      await page.click(press);
      if (press === '#card [data-v2-go]') await pickBrowserWallet(page);
      await page.waitForSelector('dialog.review[open]:not(.wpick)', { timeout: 30000 }).catch(async (e) => { throw new Error(`no sheet: note "${await page.textContent('#note').catch(() => '')}", dialogs ${await page.evaluate(() => [...document.querySelectorAll('dialog')].map((d) => `${d.className}${d.open ? ' open' : ''}`).join(' | '))}, card "${(await page.textContent('#card').catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}" (${e.message.split('\n')[0]})`); });
      return (await page.textContent('dialog.review[open]:not(.wpick)')).replace(/\s+/g, ' ');
    };
    const sheet = await asked();
    assert.match(sheet, /This address has not been checked/);
    assert.match(sheet, /This page is on pages\.example, which has not been checked against tacit\.wei\. Whoever serves it could take your key\. Sign in only on tacit\.wei\.limo, tacit\.gwei\.limo, tacit\.finance or your own copy of this file\./);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Cancel', 'Enter cancels');
    await page.click('dialog.review[open] .rbtns .pill:not(.go)');
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.__signs), 0, 'no signature was asked for after Cancel');
    assert.match(await page.textContent('#note'), /Cancelled\. Nothing was changed\./);
    assert.doesNotMatch((await page.textContent('#acct').catch(() => '')) || '', /Ether\s*[\d.]/, 'no account opened');
    // the card then offers the signature again, which asks the same question; with a yes the wallet is asked for its signature
    assert.match(await asked('#card [data-v2-resign]'), /Sign in here anyway/);
    await page.click('dialog.review[open] .rbtns .pill.go');
    await page.waitForFunction(() => window.__signs >= 1, null, { timeout: 30000 });
    assert.equal(native, 0, 'the browser\'s own box was never used');
    assert.deepEqual(log.errors, []);
    assert.deepEqual(log.csp, []);
  } finally { await ctx.close(); }
});
