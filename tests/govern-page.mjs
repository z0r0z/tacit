#!/usr/bin/env node
// dapp/govern/ in a real browser, under its own CSP, against the real worker on the Node harness. The page and its modules are the real files; what
// stands in: the Ethereum nodes (each account's TAC, at any block), the Bitcoin tip, the IPFS pin, and the wallet, which signs for real with a key held
// here, so the worker recovers the account the page showed.
//   checks: an empty list; a 250-TAC holder opens a proposal (the exact message signed, the proposal recorded under that address, both snapshots taken);
//   a Bitcoin vote already in the tally shows on its own side; the holder votes and the results, the per-chain split and the vote list follow;
//   a 99-TAC holder cannot open one; a phone width in dark.
//
//   PLAYWRIGHT=/Users/z/tacit/node_modules/playwright-core node tests/govern-page.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes } from '@noble/hashes/utils';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';
import { TAC as TAC_TOKEN } from '../dapp/trade/farm-read.js';
import { voteMessage, delegateMessage } from '../dapp/govern/message.js';
import { direct } from './direct-route.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const dapp = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, p);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
await new Promise((r) => dapp.on('listening', r));
const BASE = `http://127.0.0.1:${dapp.address().port}`;

// ── the worker ──
globalThis.caches = createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;
const driver = createMemDriver();
const env = buildEnv(driver);
env.GOV_TAC_ERC20_MAINNET = TAC_TOKEN.toLowerCase();
Object.assign(env, { FILEBASE_KEY: 'k'.repeat(20), FILEBASE_SECRET: 's'.repeat(40), FILEBASE_BUCKET: 'bucket' });
const api = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
await new Promise((r) => api.listen(0, r));
const API = `http://127.0.0.1:${api.address().port}`;

const TAC = 10n ** 18n, HEAD = 0x123456, TIP = 925000;
const balances = new Map();
// the .wei name service (WNS) answers resolveId(node) for the names this test knows: node -> address
const WNS_ADDR = '0x0000000000696760e15f265e828db644a0c242eb';
const nodeOf = (name) => { let node = new Uint8Array(32); for (const l of name.split('.').reverse()) { node = keccak_256(concatBytes(node, keccak_256(new TextEncoder().encode(l)))); } return bytesToHex(node); };
const weiNames = new Map();
// and the reverse records (address -> the name it claims), read many at a time through Multicall3's aggregate3
const MULTICALL = '0xca11bde05977b3631167028862be2a173976ca11';
const weiReverse = new Map();
let nameBatches = 0;
const W = (x) => x.toString(16).padStart(64, '0');
const padWords = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64);
const wnsAnswer = (d) => {                                   // calldata without 0x -> returned bytes without 0x
  if (d.startsWith('4f896d4f')) { const a = weiNames.get(d.slice(8)); return (a ? a.slice(2) : '').padStart(64, '0'); }
  if (d.startsWith('9af8b7aa')) { const nm = weiReverse.get('0x' + d.slice(-40)) || ''; return W(32) + W(nm.length) + padWords(Buffer.from(nm).toString('hex')); }
  return W(0);
};
const aggregate3 = (data) => {
  const h = data.slice(10), word = (i) => parseInt(h.slice(i * 64, i * 64 + 64), 16), count = word(1);
  const tuples = Array.from({ length: count }, (_, i) => {
    const at = 128 + word(2 + i) * 2, len = parseInt(h.slice(at + 192, at + 256), 16), r = wnsAnswer(h.slice(at + 256, at + 256 + len * 2));
    return W(1) + W(64) + W(r.length / 2) + padWords(r);
  });
  let off = 32 * count;
  const heads = tuples.map((t) => { const x = W(off); off += t.length / 2; return x; });
  return '0x' + W(32) + W(count) + heads.join('') + tuples.join('');
};
const ethAnswer = (body) => {
  const one = (q) => {
    if (q.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: q.id, result: '0x' + HEAD.toString(16) };
    if (q.method === 'eth_chainId') return { jsonrpc: '2.0', id: q.id, result: '0x1' };
    if (q.method !== 'eth_call') return { jsonrpc: '2.0', id: q.id, error: { code: -32601, message: 'not here' } };
    const { to, data } = q.params[0];
    if (to.toLowerCase() === MULTICALL && data.startsWith('0x82ad56cb')) { nameBatches++; return { jsonrpc: '2.0', id: q.id, result: aggregate3(data.toLowerCase()) }; }
    if (to.toLowerCase() === WNS_ADDR && data.toLowerCase().startsWith('0x4f896d4f')) {
      const a = weiNames.get(data.slice(10).toLowerCase());
      return { jsonrpc: '2.0', id: q.id, result: '0x' + (a ? a.slice(2) : '').padStart(64, '0') };
    }
    const v = to.toLowerCase() === TAC_TOKEN.toLowerCase() && data.startsWith('0x70a08231') ? balances.get('0x' + data.slice(-40)) ?? 0n : 0n;
    return { jsonrpc: '2.0', id: q.id, result: '0x' + v.toString(16).padStart(64, '0') };
  };
  return JSON.stringify(Array.isArray(body) ? body.map(one) : one(body));
};
// a raw-codec CIDv1 of the bytes, as a pin provider answers
const b32 = (bytes) => { const A = 'abcdefghijklmnopqrstuvwxyz234567'; let bits = 0, val = 0, out = ''; for (const x of bytes) { val = (val << 8) | x; bits += 8; while (bits >= 5) { out += A[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += A[(val << (5 - bits)) & 31]; return out; };
const rawCid = (bytes) => 'b' + b32(concatBytes(new Uint8Array([0x01, 0x55, 0x12, 0x20]), sha256(bytes)));
const pins = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {             // the worker's own reads
  const u = String(url?.url || url);
  if (/\/blocks\/tip\/height$/.test(u)) return new Response(String(TIP));
  if (u.startsWith('https://s3.filebase.com/')) {             // Filebase: a CAR import of one raw block, or a plain object
    const body = new Uint8Array(init.body instanceof ArrayBuffer ? init.body : init.body.buffer.slice(init.body.byteOffset, init.body.byteOffset + init.body.byteLength));
    const car = init.headers?.['x-amz-meta-import'] === 'car';
    let bytes = body;
    if (car) {                                                // header varint + header, block varint + 36-byte CID + data
      const uv = (at) => { let v = 0, s = 0, i = at; for (;;) { const b = body[i++]; v |= (b & 0x7f) << s; if (!(b & 0x80)) return [v, i]; s += 7; } };
      const [hl, h0] = uv(0); const [, b0] = uv(h0 + hl); bytes = body.slice(b0 + 36);
    }
    pins.push(JSON.parse(new TextDecoder().decode(bytes)));
    return new Response(null, { headers: { 'x-amz-meta-cid': car ? rawCid(bytes) : 'Qm' + 'x'.repeat(44) } });
  }
  if (typeof init.body === 'string' && /"method":"eth_/.test(init.body)) return new Response(ethAnswer(JSON.parse(init.body)), { headers: { 'content-type': 'application/json' } });
  if (/^https?:\/\/(?!127\.0\.0\.1)/.test(u)) throw new Error(`no network in this test: ${u}`);
  return realFetch(url, init);
};

const holderOf = (seed) => {
  const priv = sha256(new TextEncoder().encode(seed));
  return { priv, addr: '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12)) };
};
const personalSign = async (priv, text) => {
  const m = new TextEncoder().encode(text);
  const sig = await secp.signAsync(keccak_256(concatBytes(new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), m)), priv);
  return '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16);
};
const rich = holderOf('gov-page-250tac'), poor = holderOf('gov-page-99tac');
balances.set(rich.addr, 250n * TAC); balances.set(poor.addr, 99n * TAC);
weiNames.set(nodeOf('rich.wei'), rich.addr);

// ── the browser ──
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const b = await chromium.launch({ channel: 'chromium-headless-shell' });
// a Tacit key this tab already opened elsewhere on the site, and tacit.js in a stand-in that hands its governance calls to this test: the real proof
// is the worker suite's (tests/governance-worker.test.mjs) and the classic app's; here the page's own wiring is under test
const tacitStandIn = `export const wallet = { priv: null, pub: null, mode: null };
export function invalidateHoldingsCache() {}
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
// a wallet whose TAC sits in several coins is set by the test (sessionStorage gov-test-coins: { coins, total, provable }); a proof combines at most 8
const held = () => { const c = JSON.parse(sessionStorage.getItem('gov-test-coins') || 'null'); return c ? { coins: c.coins, maxCoins: 8, total: BigInt(c.total), provable: BigInt(c.provable) } : { coins: 1, maxCoins: 8, total: 15000000000n, provable: 15000000000n }; };
export function governanceApi() { return {
  readTacBalance: async () => held().total,
  tacCoins: () => held(),
  votePrivate: async (id, c, tier) => {
    const h = held();
    if (BigInt(tier) > h.provable) throw Object.assign(new Error('could not cover tier'), { code: h.total >= BigInt(tier) ? 'gov-too-many-coins' : 'gov-short', ...h });
    return window.__btcVote(id, c, String(tier), hex(wallet.pub));
  },
  createProposal: async (c) => window.__btcPropose(JSON.stringify(c), hex(wallet.pub)),
}; }`;
const btcCalls = [];
let btcSlow = 0;      // ms a Bitcoin vote's proof takes in the stand-in
async function open(holder, hash = '', { viewport = { width: 1280, height: 900 }, scheme = 'light', tacitKey = null, noDelegation = false, switchOnSign = null, coins = null, touch = false, slowScript = 0, early = null, before = null } = {}) {
  const ctx = await b.newContext({ viewport, colorScheme: scheme, hasTouch: touch, isMobile: touch });
  const page = await ctx.newPage(); await direct(ctx);
  const errs = [], csp = [], signed = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) csp.push(t.slice(0, 200)); if (process.env.DEBUG) console.log('  console:', t.slice(0, 200)); });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const q = route.request(), body = q.postData() || '';
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (/^https:\/\/api\.tacit\.finance\//.test(q.url())) {
      if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const u = new URL(q.url());
      const r = await realFetch(`${API}${u.pathname}${u.search}`, { method: q.method(), headers: { 'content-type': 'application/json' }, body: body || undefined });
      return route.fulfill({ status: r.status, contentType: 'application/json', headers: cors, body: await r.text() });
    }
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (q.method() === 'POST' && /"method":"eth_/.test(body)) return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: ethAnswer(JSON.parse(body)) });
    return route.abort();
  });
  if (noDelegation) await page.route(/^https:\/\/api\.tacit\.finance\/governance\/delegation/, (route) => route.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"error":"not found"}' }));
  await page.exposeFunction('__sign', async (hexMsg, account) => {
    const text = Buffer.from(hexMsg.slice(2), 'hex').toString('utf8');
    signed.push({ text, account });
    const sig = await personalSign(holder.priv, text);
    if (switchOnSign) await page.evaluate((a) => { window.__acct = a; window.__cbs?.accountsChanged?.([a]); }, switchOnSign);   // the wallet moves to another account while the prompt is open
    return sig;
  });
  await page.addInitScript((acct) => {
    const provider = {
      async request({ method, params }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [window.__acct || acct];
        if (method === 'eth_chainId') return '0x1';
        if (method === 'personal_sign') return window.__sign(params[0], params[1]);
        throw Object.assign(new Error(`unsupported ${method}`), { code: 4200 });
      },
      on(ev, cb) { (window.__cbs ||= {})[ev] = cb; }, removeListener() {},
    };
    const info = { uuid: 'test-wallet', name: 'Test wallet', icon: '', rdns: 'test.wallet' };
    const announce = () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
    addEventListener('eip6963:requestProvider', announce);
  }, holder.addr);
  if (tacitKey) {
    await page.route(/\/tacit\.js(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: tacitStandIn }));
    await page.exposeFunction('__btcVote', async (pid, choice, tier, pubHex) => {
      btcCalls.push({ kind: 'vote', pid, choice, tier, pubHex });
      if (btcSlow) await new Promise((r) => setTimeout(r, btcSlow));      // a proof that takes a while, for the checks made while it runs
      const k = `gov:v:mainnet:${pid}:btc-${pubHex.slice(0, 32)}`, prior = await env.REGISTRY_KV.get(k, 'json');
      await env.REGISTRY_KV.put(k, JSON.stringify({ proposal_id: pid, network: 'mainnet', kind: 'private', choice, weight: tier, tier, voter: pubHex, outpoints: [], voted_at: Math.floor(Date.now() / 1000), revote: !!prior }));
      const p = await env.REGISTRY_KV.get(`gov:p:mainnet:${pid}`, 'json');        // the tally, as the worker's recount leaves it
      p.tally.totals[choice] = String(BigInt(p.tally.totals[choice]) + BigInt(tier)); p.tally.total_weight = String(BigInt(p.tally.total_weight) + BigInt(tier));
      p.tally.voters += 1; p.tally.private_voters += 1;
      await env.REGISTRY_KV.put(`gov:p:mainnet:${pid}`, JSON.stringify(p));
      return { ok: true, weight: tier, tier, revote: !!prior };
    });
    await page.exposeFunction('__btcPropose', async (json, pubHex) => { btcCalls.push({ kind: 'propose', c: JSON.parse(json), pubHex }); return { ok: true, id }; });
    await page.addInitScript((k) => sessionStorage.setItem('tacit-tab-key-v1', JSON.stringify({ ...k, at: Date.now() })), tacitKey);
    if (coins) await page.addInitScript((c) => sessionStorage.setItem('gov-test-coins', c), JSON.stringify(coins));
  }
  if (slowScript) await page.route(/\/govern\/app\.js(\?|$)/, async (route) => { await new Promise((r) => setTimeout(r, slowScript)); await route.continue().catch(() => {}); });
  if (before) await before(page);
  await page.goto(`${BASE}/govern/${hash}`, { waitUntil: slowScript ? 'commit' : 'domcontentloaded' });
  if (early) await early(page);
  await page.waitForSelector('#wallet-chip:not([hidden])');      // the page's script has come: its first two cards are on the page before it
  await page.waitForSelector('#side .eyebrow');
  return { page, errs, csp, signed };
}
async function connect(page) {
  await page.click('#side-connect');      // the one wallet here connects with nothing to choose
  await page.waitForSelector('#side-connect', { state: 'detached' });
}
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => null);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };

let id;
// 1. an empty list, then a holder opens a proposal
{
  const { page, errs, csp, signed } = await open(rich);
  ok((await page.title()) === 'tacit gov', 'the page is titled tacit gov');
  ok(await text(page, 'header.top .brand') === 'tacit' && await page.$$eval('h1', (h) => h.map((e) => e.textContent).join('|')) === '$TAC', 'and its one heading is the section’s');
  await page.waitForSelector('.blank');
  ok(/No open proposals/.test(await text(page, '.blank')), 'an empty list says so');
  await shot(page, 'gov-empty');
  await connect(page);
  await page.waitForFunction(() => /250 TAC/.test(document.querySelector('#side')?.textContent || ''));
  ok(true, 'the side card shows the 250 TAC the account holds');
  await page.click('a.btn.sm[href="#new"]');
  await page.waitForSelector('#newform');
  await page.fill('#f-title', 'Should TAC list on a second venue?');
  await page.fill('#f-body', 'Holders say where.\nTwo lines.');
  await page.click('[data-dur="259200"]');
  ok(await page.getAttribute('[data-dur="259200"]', 'aria-checked') === 'true', 'the voting period is picked from the row');
  ok(await page.inputValue('#f-title') === 'Should TAC list on a second venue?', 'and the draft survives the redraw');
  ok(await text(page, '#f-go') === 'Sign and open' && !(await page.isDisabled('#f-go')), 'Sign and open is ready');
  await shot(page, 'gov-new');
  await page.click('#f-go');
  await page.waitForFunction(() => /^#[0-9a-f]{64}$/.test(location.hash) && document.querySelector('.ptitle'), null, { timeout: 30e3 });
  id = (await page.evaluate(() => location.hash)).slice(1);
  ok(signed.length === 1 && /^Tacit governance proposal\nNetwork: mainnet\nTitle: Should TAC list on a second venue\?\n/.test(signed[0].text), 'the wallet signed the proposal message');
  const rec = await env.REGISTRY_KV.get(`gov:p:mainnet:${id}`, 'json');
  ok(rec && rec.proposer_pubkey === rich.addr, 'the worker recorded it under the signing account');
  ok(rec.snapshot_height === TIP && rec.eth_snapshot_block === HEAD - 12, 'with the Bitcoin tip and an Ethereum block as its snapshots');
  ok(rec.voting_ends_at - rec.created_at > 3 * 86400 - 120 && rec.voting_ends_at - rec.created_at <= 3 * 86400, 'open for the three days picked');
  ok(pins.length === 1 && pins[0].title === rec.title, 'and pinned it');
  ok(await text(page, '.ptitle') === 'Should TAC list on a second venue?', 'the page opens the new proposal');
  ok(/Bitcoin 925000/.test(await text(page, '.meta')) && /Ethereum 1193034/.test(await text(page, '.meta')), 'naming both snapshot blocks');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// 2. one holder votes from both chains in one go: the Ethereum wallet signs, the Tacit wallet proves a tier
const tacitPriv = bytesToHex(sha256(new TextEncoder().encode('gov-page-tacit-key')));
const tacitPub = bytesToHex(secp.getPublicKey(tacitPriv, true));
const tacitKey = { mode: 'passkey', priv: tacitPriv, pubHex: tacitPub, label: 'Tacit', credentialId: 'test' };
{
  await env.REGISTRY_KV.put(`gov:v:mainnet:${id}:btc-${'cd'.repeat(16)}`, JSON.stringify({
    proposal_id: id, network: 'mainnet', kind: 'private', choice: 1, weight: String(100n * 10n ** 8n), tier: String(100n * 10n ** 8n),
    voter: '02' + 'ab'.repeat(32), outpoints: [], voted_at: Math.floor(Date.now() / 1000) - 600, revote: false,
  }));
  { const p = await env.REGISTRY_KV.get(`gov:p:mainnet:${id}`, 'json'); p.tally = { totals: ['0', String(100n * 10n ** 8n), '0'], voters: 1, total_weight: String(100n * 10n ** 8n), public_voters: 0, private_voters: 1 }; await env.REGISTRY_KV.put(`gov:p:mainnet:${id}`, JSON.stringify(p)); }
  const { page, errs, csp, signed } = await open(rich, `#${id}`, { tacitKey });
  await page.waitForSelector('#ballot');
  await page.waitForFunction(() => /150 TAC/.test(document.querySelector('#side')?.textContent || ''));
  ok(true, 'a Tacit wallet this tab already opened is used, and its Bitcoin TAC shows in the side card');
  await connect(page);
  await page.waitForFunction(() => /250 TAC, held at block/.test(document.querySelector('#ballot')?.textContent || ''));
  ok(await page.isChecked('[data-src="eth"]') && await page.isChecked('[data-src="btc"]'), 'both chains are ready to vote');
  ok(await page.inputValue('#tier') === String(100n * 10n ** 8n), 'the Bitcoin tier starts at the highest it holds (≥ 100 of 150)');
  await page.click('.opt:has-text("Yes")');
  ok(await text(page, '#vote') === 'Vote from both', 'one button votes from both');
  await shot(page, 'gov-both-ready');
  await page.click('#vote');
  await page.waitForFunction(() => /Voted at/.test(document.querySelector('#step-btc')?.textContent || '') && /Voted with/.test(document.querySelector('#step-eth')?.textContent || ''), null, { timeout: 30e3 });
  ok(signed.length === 1 && signed[0].text === voteMessage(id, 0, 'Yes'), 'the Ethereum wallet signed the vote for Yes');
  const bv = btcCalls.find((c) => c.kind === 'vote');
  ok(bv && bv.pid === id && bv.choice === 0 && bv.tier === String(100n * 10n ** 8n) && bv.pubHex === tacitPub, 'tacit.js was asked for a Bitcoin vote for Yes at the 100 TAC tier, under the tab’s key');
  ok(/Voted with 250 TAC/.test(await text(page, '#step-eth')) && /Voted at 100 TAC/.test(await text(page, '#step-btc')), 'each source says what it counted');
  ok(/Bitcoin 200 TAC · 2/.test(await text(page, '#lane-b')) && /Ethereum 250 TAC · 1/.test(await text(page, '#lane-e')), 'each chain’s side shows its TAC and voters');
  const res = await page.$$eval('.res-h', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(/^Yes Ahead ?350 TAC · 77.7%/.test(res[0]) && /^No ?100 TAC · 22.2%/.test(res[1]), `results add both chains (${res.join(' | ')})`);
  ok(await text(page, '#vote') === 'Change vote from both' && (await page.$$eval('.src small b', (x) => x.map((e) => e.textContent))).length === 2, 'the ballot then shows both votes and offers to change them');
  const rows = await page.$$eval('.vrow', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(rows.length === 3 && rows.some((r) => /^Ethereum ?0x.*Yes ?250/.test(r)) && rows.filter((r) => /^Bitcoin ?key/.test(r)).length === 2, `the vote list names each chain (${rows.join(' | ')})`);
  ok(await page.$$eval('.vrow img.inv', (i) => i.length) === 3 && await page.$('.meta img.inv') && await page.$$eval('#side .acct img.inv', (i) => i.length) === 2, 'each voter, the proposer and both of the holder’s accounts wear their zOrgz face');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await shot(page, 'gov-voted');
  await page.click('.eyebrow a[href="#"]');
  await page.waitForSelector('.prop');
  ok(/Yes · 77.7%/.test(await text(page, '.prop')) && /2 Bitcoin · 1 Ethereum/.test(await text(page, '.prop')), 'the list shows the lead and both chains’ voters');
  await shot(page, 'gov-list');
  // a proposal opened from the Tacit wallet
  await page.click('a.btn.sm[href="#new"]');
  await page.waitForSelector('#newform');
  await page.click('[data-from="btc"]');
  await page.fill('#f-title', 'From Bitcoin');
  ok(await text(page, '#f-go') === 'Sign and open', 'a proposal can be opened from the Tacit wallet');
  await page.click('#f-go');
  await page.waitForFunction((pid) => location.hash === `#${pid}`, id, { timeout: 30e3 });
  const bp = btcCalls.find((c) => c.kind === 'propose');
  ok(bp && bp.c.title === 'From Bitcoin' && bp.c.network === 'mainnet' && bp.c.snapshot_height === 0 && bp.pubHex === tacitPub && signed.length === 1, 'tacit.js was asked to open it under the tab’s key, and the Ethereum wallet was not asked');
  await page.context().close();
}

// the real tacit.js, loaded the way the page loads it, offers the governance calls the page makes
{
  const tacitUrl = /const TACIT_URL = '([^']+)'/.exec(readFileSync(join(DAPP, 'govern/app.js'), 'utf8'))[1];
  const { page } = await open(poor);
  const got = await page.evaluate(async (u) => { globalThis.__TACIT_NO_INIT__ = true; const T = await import(u); const g = T.governanceApi(); return [typeof g.votePrivate, typeof g.createProposal, typeof g.readTacBalance, g.tiers.length, !!T.wallet]; }, tacitUrl);
  ok(JSON.stringify(got) === JSON.stringify(['function', 'function', 'function', 6, true]), `the real tacit.js exports governanceApi with the calls the page uses (${got})`);
  await page.context().close();
}

// 2b. delegation: a 99-TAC wallet hands its vote to the 250-TAC wallet, which then votes with both; the 99 votes for itself and takes it back; a take-back
let id2;
{
  const { page, errs, csp, signed } = await open(poor, '#delegate');
  await connect(page);
  await page.waitForSelector('#dgform');
  ok(await text(page, '.ptitle') === 'Delegate your vote' && /not delegated/.test(await text(page, '.sec .note')), 'the delegate page says nothing is delegated yet');
  ok(/Delegation/.test(await text(page, '#dg-side')), 'and the side card links to it');
  await shot(page, 'gov-delegate');
  await page.fill('#dg-to', 'not an address');
  await page.click('#dg-go');
  ok(/0x address or a name/.test(await text(page, '#note')) && signed.length === 0, 'something that is neither an address nor a name is refused before the wallet is asked');
  ok(await page.getAttribute('#dg-to', 'placeholder') === '0x… or name.wei', 'the field says a name works too');
  await page.fill('#dg-to', rich.addr);
  ok(await page.getAttribute('[data-rights="vote"]', 'aria-checked') === 'true' && /^Sign and delegate to 0x/.test(await text(page, '#dg-go')), 'the vote right is the default, and the button names the address it signs for');
  await page.click('#dg-go');
  await page.waitForFunction(() => /Delegated\. It counts/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 30e3 });
  const issued = +/Issued: (\d+)/.exec(signed[0]?.text || '')?.[1];
  ok(signed.length === 1 && signed[0].text === delegateMessage({ network: 'mainnet', delegate: rich.addr, rights: 'vote', issued }), 'the wallet signed the delegation message');
  const drec = await env.REGISTRY_KV.get(`gov:d:mainnet:${poor.addr}`, 'json');
  ok(drec && drec.history.length === 1 && drec.history[0].to === rich.addr && drec.history[0].rights === 'vote', 'the worker recorded it under the signing account');
  ok(new RegExp(rich.addr.slice(2, 8), 'i').test(await text(page, '.sec')) && await page.$('#dg-off'), 'the page shows the delegate and a way to take it back');
  ok(/To 0x/i.test(await text(page, '#dg-side')), 'and the side card names them');
  await page.click('#dg-side a[data-dg="form"]');
  ok(await page.evaluate(() => document.activeElement?.id) === 'dg-to', 'Change in the side card, on the delegate page, puts the cursor in the delegate field');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
{
  // the delegate sees who handed theirs over, opens a new proposal (after the delegation) and votes with both
  const { page, errs, csp } = await open(rich, '#delegate');
  await connect(page);
  await page.waitForFunction(() => /1 · 99 TAC/.test(document.querySelector('.eyebrow .who')?.textContent || ''));
  ok(/99 TAC to you/.test(await text(page, '#dg-side')) && (await page.$$('.feed .vrow')).length === 1, 'the delegate sees one holder and 99 TAC handed to them');
  await shot(page, 'gov-delegated-to-you');
  await page.goto(`${BASE}/govern/#new`); await page.waitForSelector('#newform');
  await page.fill('#f-title', 'A second question after the delegation');
  await page.waitForFunction(() => !document.querySelector('#f-go')?.disabled);
  await page.click('#f-go');
  await page.waitForFunction(() => /^#[0-9a-f]{64}$/.test(location.hash) && document.querySelector('.ptitle'), null, { timeout: 30e3 });
  id2 = (await page.evaluate(() => location.hash)).slice(1);
  await page.waitForSelector('#ballot');
  await page.waitForFunction(() => /delegated to this wallet/.test(document.querySelector('#ballot')?.textContent || ''));
  ok(/Also carries 99 TAC delegated to this wallet by 1 holder\./.test(await text(page, '#ballot')), 'the ballot says how much delegated TAC votes with this wallet');
  // the proposal opened before this delegation says it is not carried there, and claims nothing else
  await page.goto(`${BASE}/govern/#${id}`);
  await page.waitForFunction(() => /after this proposal opened/.test(document.querySelector('#src-eth')?.textContent || ''), null, { timeout: 15e3 });
  const early = await text(page, '#src-eth');
  ok(/1 holder delegated to this wallet after this proposal opened: that TAC is not counted here\. Vote it from the wallet that holds it\./.test(early) && !/Also carries/.test(early), `on a proposal already open when it was signed, the ballot says the delegated TAC is not carried (${early})`);
  await shot(page, 'gov-delegate-too-late');
  await page.goto(`${BASE}/govern/#${id2}`);
  await page.waitForFunction(() => /Also carries 99 TAC/.test(document.querySelector('#src-eth')?.textContent || ''), null, { timeout: 15e3 });
  await page.click('.opt:has-text("Yes")');
  await page.click('#vote');
  await page.waitForFunction(() => /Voted with/.test(document.querySelector('#step-eth')?.textContent || ''), null, { timeout: 30e3 });
  ok(/Voted with 349 TAC, 99 TAC of it delegated to you/.test(await text(page, '#step-eth')), `it voted with its own 250 and the 99 handed to it (${await text(page, '#step-eth')})`);
  const rows = await page.$$eval('.vrow', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(rows.length === 1 && /349/.test(rows[0]) && /includes 99 TAC delegated by 1/.test(rows[0]), `the vote list says what it carries (${rows.join(' | ')})`);
  ok(/Ethereum 349 TAC · 1/.test(await text(page, '#lane-e')), 'and the Ethereum side shows 349');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await shot(page, 'gov-delegate-voted');
  await page.context().close();
}
{
  // the delegator opens it, is told, and votes for themselves: their 99 leave the delegate's vote
  const { page, errs, csp } = await open(poor, `#${id2}`);
  await connect(page);
  await page.waitForFunction(() => /you delegated to/i.test(document.querySelector('#ballot')?.textContent || ''));
  ok(/vote with your TAC here unless you vote yourself/.test(await text(page, '#ballot')), 'the delegator is told their delegate votes for them unless they do');
  await page.click('.opt:has-text("No")');
  await page.click('#vote');
  await page.waitForFunction(() => /Voted with/.test(document.querySelector('#step-eth')?.textContent || ''), null, { timeout: 30e3 });
  ok(/Voted with 99 TAC/.test(await text(page, '#step-eth')), 'the delegator’s own vote counts their 99');
  await page.waitForFunction(() => /No\s*99 TAC/.test(document.querySelectorAll('.res-h')[1]?.textContent || ''), null, { timeout: 15e3 });
  const res = await page.$$eval('.res-h', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(/^Yes Ahead ?250 TAC/.test(res[0]) && /^No ?99 TAC/.test(res[1]), `the 99 moved from the delegate's vote to their own (${res.join(' | ')})`);
  const p2 = await env.REGISTRY_KV.get(`gov:p:mainnet:${id2}`, 'json');
  ok(p2.tally.total_weight === String(349n * 10n ** 8n) && p2.tally.delegated_weight === '0', 'the same 349 TAC, counted once');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
{
  // taking it back (the worker waits five minutes between a wallet's changes, so move the last one back in time)
  const key = `gov:d:mainnet:${poor.addr}`, rec = await env.REGISTRY_KV.get(key, 'json');
  rec.history.forEach((h) => { h.at -= 900; h.issued -= 900; });
  await env.REGISTRY_KV.put(key, JSON.stringify(rec));
  const { page, errs, csp, signed } = await open(poor, '#delegate');
  await connect(page);
  await page.waitForSelector('#dg-off');
  await page.click('#dg-off');
  await page.waitForFunction(() => /taken back/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 30e3 });
  ok(signed.length === 1 && /Delegate: none/.test(signed[0].text), 'the wallet signed a take-back');
  const after = await env.REGISTRY_KV.get(key, 'json');
  ok(after.history.length === 2 && after.history[1].to === null, 'the worker recorded it');
  ok(/not delegated/.test(await text(page, '.sec .note')) && !(await page.$('#dg-off')), 'and the page says nothing is delegated');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
{
  // delegating to a .wei name: it is looked up, shown as the address it points at, and that address is what gets signed
  const key = `gov:d:mainnet:${poor.addr}`, rec = await env.REGISTRY_KV.get(key, 'json');
  rec.history.forEach((h) => { h.at -= 900; h.issued -= 900; });
  await env.REGISTRY_KV.put(key, JSON.stringify(rec));
  const { page, errs, csp, signed } = await open(poor, '#delegate');
  await connect(page);
  await page.waitForSelector('#dgform');
  await page.fill('#dg-to', 'nobody.wei');
  await page.waitForFunction(() => /does not point at an address/.test(document.querySelector('#dg-res')?.textContent || ''), null, { timeout: 15e3 });
  ok(true, 'a name that points nowhere says so as it is typed');
  await page.click('#dg-go');
  await page.waitForFunction(() => /does not point at an address/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 15e3 });
  ok(signed.length === 0, 'and pressing the button does not ask the wallet');
  await page.fill('#dg-to', 'rich.com');
  await page.click('#dg-go');
  ok(signed.length === 0 && /0x address or a name/.test(await text(page, '#note')), 'a name from another service is not looked up');
  await page.fill('#dg-to', 'Rich.WEI');
  await page.waitForFunction((a) => (document.querySelector('#dg-res')?.textContent || '').includes(a), rich.addr, { timeout: 15e3 });
  ok(await text(page, '#dg-res') === `rich.wei is ${rich.addr}`, `the name shows the address it points at (${await text(page, '#dg-res')})`);
  await shot(page, 'gov-delegate-name');
  await page.click('#dg-go');
  await page.waitForFunction(() => /Delegated to rich\.wei/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 30e3 });
  const issued = +/Issued: (\d+)/.exec(signed[0]?.text || '')?.[1];
  ok(signed.length === 1 && signed[0].text === delegateMessage({ network: 'mainnet', delegate: rich.addr, rights: 'vote', issued }), 'the wallet signed the address the name points at');
  const after = await env.REGISTRY_KV.get(key, 'json');
  ok(after.history.at(-1).to === rich.addr, 'the worker recorded that address');
  ok(/rich\.wei · 0x/i.test(await text(page, '.sec .kv b')) && /To rich\.wei/.test(await text(page, '#dg-side')), 'and the page shows the name beside it, in the card as well');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// 2b2. the side card's delegation links work from every view, including the delegate page itself
{
  const { page, errs, csp } = await open(rich, '#delegate', { viewport: { width: 1280, height: 520 } });
  await connect(page);
  await page.waitForFunction(() => /TAC to you/.test(document.querySelector('#dg-side')?.textContent || ''));
  await page.click('#dg-side a[data-dg="yours"]');
  await page.waitForFunction(() => { const r = document.querySelector('#dg-yours')?.getBoundingClientRect(); return r && r.top >= 0 && r.top < innerHeight / 2; }, null, { timeout: 5e3 });
  ok(await page.evaluate(() => location.hash) === '#delegate', 'View, on the delegate page, scrolls to the holders delegated to you');
  await page.evaluate(() => { location.hash = ''; });
  await page.waitForSelector('.props');
  await page.click('#dg-side a[data-dg="yours"]');
  await page.waitForSelector('#dgform');
  ok(await page.evaluate(() => location.hash) === '#delegate', 'and from the proposal list it opens the delegate page');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
{
  const { page } = await open(poor, '#delegate');
  await page.click('#dg-side a[data-dg="form"]');
  await page.waitForSelector('#side-connect', { state: 'detached', timeout: 10e3 });
  ok(true, 'Delegate your vote, on the delegate page with no wallet connected, connects the wallet first');
  await page.context().close();
}

// 2c. an API without delegation: the page leaves it out, with or without a wallet
{
  const { page, errs, csp } = await open(poor, '', { noDelegation: true });
  await page.waitForSelector('.blank, .prop');
  await page.waitForFunction(() => !document.querySelector('#to-delegate') && !document.querySelector('#dg-side'));
  ok(true, 'no Delegate button or side row where the API has no delegation');
  await connect(page);
  await page.waitForFunction(() => /99 TAC/.test(document.querySelector('#side')?.textContent || ''));
  ok(!(await page.$('#to-delegate')) && !(await page.$('#dg-side')), 'and none once a wallet is connected');
  await page.evaluate(() => { location.hash = 'delegate'; });
  await page.waitForSelector('.ptitle');
  ok(/not available yet/.test(await text(page, '.lede')), 'a link straight to the delegate page says it is not available yet');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
// 2d. the wallet flow's guards: a name that moves between lookup and press is not signed, and an account switch mid-prompt records nothing
{
  const other = holderOf('gov-page-other-wallet');
  const key = `gov:d:mainnet:${poor.addr}`;
  const back = async () => { const r = await env.REGISTRY_KV.get(key, 'json'); r.history.forEach((h) => { h.at -= 900; h.issued -= 900; }); await env.REGISTRY_KV.put(key, JSON.stringify(r)); };
  await back();
  const before = (await env.REGISTRY_KV.get(key, 'json')).history.length;
  const { page, errs, csp, signed } = await open(poor, '#delegate');
  await connect(page);
  await page.waitForSelector('#dgform');
  await page.fill('#dg-to', 'moves.wei'); weiNames.set(nodeOf('moves.wei'), rich.addr);
  await page.waitForFunction((a) => (document.querySelector('#dg-res')?.textContent || '').includes(a), rich.addr, { timeout: 15e3 });
  ok(/to moves\.wei$/.test(await text(page, '#dg-go')), 'the button names who it will sign for');
  weiNames.set(nodeOf('moves.wei'), other.addr);                      // the name changes hands before the press
  await page.click('#dg-go');
  await page.waitForFunction((a) => (document.querySelector('#dg-res')?.textContent || '').includes(a), other.addr, { timeout: 15e3 });
  ok(signed.length === 0 && /now points at a different address/.test(await text(page, '#note')), 'a name that moved since it was shown is not signed: the new address is shown instead');
  ok((await env.REGISTRY_KV.get(key, 'json')).history.length === before, 'and nothing was recorded');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
{
  // the wallet switches account while the prompt is open: what the first account signed is not sent
  const other = holderOf('gov-page-other-wallet');
  balances.set(other.addr, 40n * TAC);
  const key = `gov:d:mainnet:${poor.addr}`, before = (await env.REGISTRY_KV.get(key, 'json')).history.length;
  const { page, errs, csp, signed } = await open(poor, '#delegate', { switchOnSign: other.addr });
  await connect(page);
  await page.waitForSelector('#dgform');
  await page.fill('#dg-to', rich.addr);
  await page.click('#dg-go');
  await page.waitForFunction(() => /account changed/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 30e3 });
  ok(signed.length === 1, 'the prompt was shown once');
  ok((await env.REGISTRY_KV.get(key, 'json')).history.length === before && !(await env.REGISTRY_KV.get(`gov:d:mainnet:${other.addr}`, 'json')), 'but nothing was recorded for either account');
  ok(/Nothing was sent/.test(await text(page, '#note')), 'and the page says so');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// 3. under the floor; a phone in dark
{
  const { page, errs, csp, signed } = await open(poor, '#new', { viewport: { width: 390, height: 844 }, scheme: 'dark' });
  await connect(page);
  await page.waitForFunction(() => /Needs 100 TAC/.test(document.querySelector('#f-go')?.textContent || ''));
  ok(await page.isDisabled('#f-go'), 'a 99-TAC account cannot open one, and is told why');
  ok(signed.length === 0, 'nothing was signed');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off a phone screen');
  await shot(page, 'gov-phone-new');
  await page.goto(`${BASE}/govern/#${id}`); await page.waitForSelector('.vrow');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nor on a proposal');
  ok(await page.$eval('#ballot', (e) => !!e.closest('#app')) && await page.$eval('#vote-slot', (e) => e.children.length) === 0 && await page.$eval('#feed-slot .sec.votes', (e) => !!e), 'where the ballot stays under the results, above the votes card');
  ok(await page.evaluate(() => { const a = document.querySelector('#ballot').getBoundingClientRect(), f = document.querySelector('#feed-slot').getBoundingClientRect(), s = document.querySelector('#side').getBoundingClientRect(); return a.bottom <= f.top && f.bottom <= s.top; }), 'in that order: ballot, votes, wallet card');
  ok(await page.$eval('.gov', (e) => [...e.children].map((c) => c.id || c.className).join(',')) === 'app,feed-slot,rail', 'which is the page’s own order in one column, so the keyboard goes where the eye does');
  ok(await page.$$eval('#feed-slot .vrow .vwho', (x) => x.length > 0 && x.every((e) => e.getBoundingClientRect().width >= 90)), 'and each vote still says who cast it');
  await page.evaluate(() => { location.hash = 'delegate'; }); await page.waitForSelector('#dgform');
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nor on the delegate page');
  await shot(page, 'gov-phone-delegate');
  await shot(page, 'gov-phone-detail');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// 3. a Tacit wallet whose TAC is in many coins: 1,500 TAC in 12 coins, of which the largest 8 hold 900. One proof combines at most 8 coins, so the page
// lists the marks those reach (up to ≥ 100, not ≥ 1,000), says why and how much they do reach, and a vote at a mark the coins cannot reach is explained,
// not blamed on the balance
{
  const E8 = 100000000n;
  const split = { coins: 12, total: String(1500n * E8), provable: String(900n * E8) };
  const priv = bytesToHex(sha256(new TextEncoder().encode('gov-page-split-key')));
  const key = { mode: 'passkey', priv, pubHex: bytesToHex(secp.getPublicKey(priv, true)), label: 'Tacit', credentialId: 'test' };
  const { page, errs, csp } = await open(poor, `#${id}`, { tacitKey: key, coins: split });
  await page.waitForSelector('#ballot');
  await page.waitForFunction(() => /1,500 TAC/.test(document.querySelector('#side')?.textContent || ''));
  ok(true, 'the side card still shows the whole balance (1,500 TAC)');
  const tiers = await page.$$eval('#tier option', (o) => o.map((x) => x.value));
  ok(JSON.stringify(tiers) === JSON.stringify([...[1n, 10n, 100n].map((t) => String(t * E8)), 'own']), `only the marks the 8 largest coins reach are listed, and the box (${tiers.map((t) => (t === 'own' ? t : Number(BigInt(t) / E8)))})`);
  ok(await page.inputValue('#tier') === String(100n * E8), 'and the highest of them is the one picked');
  const btcLine = (await page.$$eval('.src', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).find((t) => /Bitcoin/.test(t)) || '';
  ok(/1,500 TAC is in 12 coins/.test(btcLine) && /combines up to 8/.test(btcLine) && /up to ≥ 900/.test(btcLine) && /fewer coins/.test(btcLine), `the Bitcoin row says why (${btcLine})`);
  await shot(page, 'gov-split-wallet');
  // the coins change after the page read them, so the picked tier is out of reach: the message is about coins, not 'does not hold that much'
  await page.evaluate((c) => sessionStorage.setItem('gov-test-coins', c), JSON.stringify({ ...split, provable: String(50n * E8) }));
  await page.click('.opt:has-text("Yes")');
  await page.click('#vote');
  await page.waitForFunction(() => /one vote combines/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
  const msg = await text(page, '#step-btc');
  ok(/12 coins/.test(msg) && /up to 8/.test(msg) && !/does not hold that much/.test(msg), `a tier the coins cannot reach is explained by the coins (${msg})`);
  ok(!btcCalls.some((c) => c.kind === 'vote' && c.pubHex === key.pubHex), 'and nothing was sent');
  // back as it was: the vote goes through at the highest tier the coins reach
  await page.evaluate((c) => sessionStorage.setItem('gov-test-coins', c), JSON.stringify(split));
  await page.click('#vote');
  await page.waitForFunction(() => /Voted at/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
  const bv = btcCalls.find((c) => c.kind === 'vote' && c.pubHex === key.pubHex);
  ok(bv && bv.tier === String(100n * E8), 'the Bitcoin vote is made at the 100 TAC tier');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// 4. the yes / no / abstain rule: the form builds the choices from two sides and a fixed Abstain, the proposal shows the sides, and the result is theirs
{
  const E8 = 100000000n, T = (x) => String(BigInt(x) * E8);
  const { page, errs, csp, signed } = await open(rich, '#new');
  await connect(page);
  await page.waitForSelector('#newform');
  const rows = () => page.$$eval('.f-ch', (r) => r.map((e) => `${e.dataset.g}:${e.value}`));
  ok(JSON.stringify(await rows()) === JSON.stringify(['yes:', 'no:']), 'the form opens with one Yes row and one No row');
  ok(/Always there/.test(await text(page, '#f-abstain')) && await page.$$eval('.crow.sd .cn', (c) => c.map((e) => e.textContent).join(',')) === 'Yes,No,Abstain', 'and an Abstain row that is not a field');
  ok(await page.$$eval('[data-del]', (b) => b.length) === 0, 'a side with one row has nothing to remove');
  await page.fill('#f-title', 'Fee for the desk?');
  await page.click('[data-add="yes"]');
  ok(JSON.stringify(await rows()) === JSON.stringify(['yes:', 'yes:', 'no:']) && await page.$$eval('[data-del]', (b) => b.map((x) => x.dataset.del).join(',')) === 'yes:0,yes:1', 'Add a Yes option adds a Yes row, and each can now be removed');
  ok(await page.evaluate(() => document.activeElement?.dataset?.g === 'yes' && document.activeElement?.dataset?.i === '1') && await page.inputValue('#f-title') === 'Fee for the desk?', 'the new row has the cursor and the draft is kept');
  await page.click('#f-go');
  await page.waitForFunction(() => /each Yes option/.test(document.querySelector('#note')?.textContent || ''));
  ok(signed.length === 0, `two empty Yes rows are refused before anything is signed (${await text(page, '#note')})`);
  await page.fill('.f-ch[data-g="yes"][data-i="0"]', 'at 10%'); await page.fill('.f-ch[data-g="yes"][data-i="1"]', ' at  10% ');
  await page.click('#f-go');
  await page.waitForFunction(() => /say the same/.test(document.querySelector('#note')?.textContent || ''));
  ok(signed.length === 0, `and so are two that say the same (${await text(page, '#note')})`);
  await page.fill('.f-ch[data-g="yes"][data-i="1"]', 'AT 10%');
  await page.evaluate(() => { document.querySelector('#note').textContent = ''; });
  await page.click('#f-go');
  await page.waitForFunction(() => /say the same/.test(document.querySelector('#note')?.textContent || ''));
  ok(signed.length === 0, 'or that differ only in the case of their letters, which the server would refuse');
  await page.fill('.f-ch[data-g="yes"][data-i="1"]', 'at 20%');
  // eight choices at most, Abstain among them: seven rows, then no more can be added
  await page.click('[data-add="no"]');
  for (let i = 0; i < 3; i++) await page.click('[data-add="no"]');
  ok((await rows()).length === 7 && await page.$$eval('[data-add]', (b) => b.length) === 0, 'at seven rows and Abstain there is no room for another');
  for (const [i, w] of ['a', 'b', 'c', 'd', 'e'].entries()) await page.fill(`.f-ch[data-g="no"][data-i="${i}"]`, w);
  await page.click('[data-del="no:1"]'); await page.click('[data-del="no:2"]');
  ok(JSON.stringify((await rows()).filter((x) => x.startsWith('no:'))) === JSON.stringify(['no:a', 'no:c', 'no:e']), `a row removed from the middle takes its own words and no other's (${(await rows()).join(' ')})`);
  for (let i = 2; i >= 1; i--) await page.click(`[data-del="no:${i}"]`);
  await page.fill('.f-ch[data-g="no"][data-i="0"]', '');
  ok(JSON.stringify(await rows()) === JSON.stringify(['yes:at 10%', 'yes:at 20%', 'no:']) && await page.$$eval('[data-add]', (b) => b.length) === 2, 'removing rows brings the buttons back and leaves the words in the others');
  ok(await page.getAttribute('.f-ch[data-g="yes"]', 'maxlength') === '75' && await page.getAttribute('.f-ch[data-g="no"]', 'maxlength') === '76', 'a row is as long as fits in a choice with its side in front');
  await page.evaluate(() => { document.querySelector('#note').textContent = ''; });
  await shot(page, 'gov-new-sides');
  await page.fill('.f-ch[data-g="yes"][data-i="0"]', 'yes:  at 10%'); await page.fill('.f-ch[data-g="no"][data-i="0"]', 'No');
  await page.click('#f-go');
  await page.waitForFunction(() => /^#[0-9a-f]{64}$/.test(location.hash) && document.querySelector('.ptitle'), null, { timeout: 30e3 });
  const pid = (await page.evaluate(() => location.hash)).slice(1);
  let rec = await env.REGISTRY_KV.get(`gov:p:mainnet:${pid}`, 'json');
  ok(JSON.stringify(rec.choices) === JSON.stringify(['Yes: at 10%', 'Yes: at 20%', 'No', 'Abstain']), `the proposal opens with the choices the rows make, a row that names its own side read as its words (${rec.choices.join(' | ')})`);
  ok(rec.choice_rule === 'yes-no-abstain-1', 'under the rule');
  await page.waitForSelector('#ballot');
  const rowsOf = () => page.$$eval('.res-h', (x) => x.map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.lead-tag').forEach((t) => t.remove()); return [...c.children].map((k) => k.textContent.replace(/\s+/g, ' ').trim()).join(''); }));
  const aheadOf = () => page.$$eval('.lead-tag', (x) => x.map((e) => e.closest('[data-side]')?.dataset.side).join(','));
  const picks = await page.$$eval('#ballot input[name="c"]', (o) => o.map((e) => `${e.value}=${e.getAttribute('aria-label')}`));
  ok(JSON.stringify(picks) === JSON.stringify(rec.choices.map((c, i) => `${i}=${c}`)), `a holder picks one of them, each named in full to a screen reader (${picks.join(' | ')})`);
  ok(await text(page, '.ogrp[data-side="yes"] .ogrp-h .gside') === 'Yes' && await text(page, '.ogrp[data-side="yes"] .ogrp-h i') === 'Pick one' && JSON.stringify(await page.$$eval('.ogrp[data-side="yes"] .opt.sub span', (o) => o.map((e) => e.textContent))) === JSON.stringify(['at 10%', 'at 20%']), 'the two Yes options are one group, under Yes, each by its own words');
  ok(JSON.stringify(await page.$$eval('.opts > *', (o) => o.map((e) => (e.matches('.ogrp') ? `group:${e.dataset.side}` : e.textContent.trim())))) === JSON.stringify(['group:yes', 'No', 'Abstain']), 'and No and Abstain, one choice each, stand on their own');
  ok(/quorum is met and Yes holds more TAC than No/.test(await text(page, '#rule')) && JSON.stringify(await rowsOf()) === JSON.stringify(['Yes0 TAC · 0%', 'at 10%0 TAC · 0%', 'at 20%0 TAC · 0%', 'No0 TAC · 0%', 'Abstain0 TAC · 0%']), `the result rows are grouped the same way, the side above its options (${(await rowsOf()).join(' | ')})`);
  // on a wide window the ballot is in the right column, under the wallet card, and the proposal's card ends at its results
  ok(await page.$eval('#ballot', (e) => !!e.closest('#vote-slot')) && await page.$eval('.gov', (e) => e.classList.contains('voting')) && !(await page.$('#app #ballot')), 'the ballot sits in the right column');
  ok(await page.evaluate(() => { const v = document.querySelector('#vote-slot').getBoundingClientRect(), sd = document.querySelector('#side').getBoundingClientRect(), a = document.querySelector('#app').getBoundingClientRect(); return v.height > 0 && v.top >= sd.bottom && v.left > a.right; }), 'under the wallet card, to the right of the proposal');
  ok(await page.$eval('.gov', (e) => [...e.children].map((c) => c.id || c.className).join(',')) === 'app,rail,feed-slot', 'and before the votes card in the page’s order, so the keyboard reaches the ballot before the list of who voted');
  ok(await page.getAttribute('#vote-slot', 'aria-live') === 'polite', 'in a region that reads a vote’s progress out, as the proposal’s card does');
  ok(await page.$eval('.gov', (e) => e.classList.contains('on-proposal')) && await page.$eval('.rail', (e) => Math.round(e.getBoundingClientRect().width)) === 372, 'the right column is the wider one on a proposal');
  ok(!/A vote weighs|proves the TAC you hold clears/.test(await text(page, '#side')) && /Delegation/.test(await text(page, '#side')), 'which on a proposal ends at the delegation line');
  ok(await page.$('#feed-slot .sec.votes') === null && await page.$eval('#feed-slot', (e) => getComputedStyle(e).display) === 'none', 'with no votes yet there is no votes card');
  ok(await page.$$eval('#ballot .opt input', (x) => x.length === 4 && x.every((e) => getComputedStyle(e).appearance === 'none')) && await page.$$eval('#ballot .src input[type="checkbox"]', (x) => x.length > 0 && x.every((e) => getComputedStyle(e).appearance === 'none')), 'the pick marks are the page’s own, not the browser’s radio and checkbox');
  // nothing picked: the vote button's answer shows in the right column, and is gone once a vote is under way
  await page.waitForFunction(() => /250 TAC, held at block/.test(document.querySelector('#ballot')?.textContent || ''));
  await page.click('#vote');
  await page.waitForFunction(() => /Pick a choice first/.test(document.querySelector('#note')?.textContent || ''));
  ok(await page.$$eval('#note', (x) => x.length) === 1 && await page.$eval('#note', (e) => !!e.closest('#vote-slot') && e.getBoundingClientRect().height > 0), 'the ballot’s answer shows in the right column, under its button');
  // the window narrowed and widened with a choice picked: the ballot moves under the results and back, the pick kept
  await page.click('.ogrp .opt.sub:has-text("at 10%")');
  await page.waitForFunction(() => { const e = document.querySelector('#ballot input[value="0"]'); return getComputedStyle(e).backgroundColor !== getComputedStyle(document.querySelector('#ballot input[value="1"]')).backgroundColor && getComputedStyle(e, '::after').transform === 'matrix(1, 0, 0, 1, 0, 0)'; }, null, { timeout: 3e3 }).catch(() => {});
  const unpicked = await page.$eval('#ballot input[value="1"]', (e) => getComputedStyle(e).backgroundColor), mark = await page.$eval('#ballot input[value="0"]', (e) => ({ bg: getComputedStyle(e).backgroundColor, tick: getComputedStyle(e, '::after').backgroundColor }));
  ok(mark.bg !== unpicked && mark.bg !== mark.tick, `a picked mark is filled and its tick stands out on it (${JSON.stringify(mark)} against ${unpicked})`);
  await page.setViewportSize({ width: 860, height: 900 });
  await page.waitForFunction(() => !!document.querySelector('#app #ballot'));
  ok(await page.$eval('#vote-slot', (e) => e.children.length) === 0 && !(await page.$eval('.gov', (e) => e.classList.contains('voting'))) && await page.$eval('.gov', (e) => getComputedStyle(e).gridTemplateColumns.split(' ').length) === 1 && await page.isChecked('#ballot input[value="0"]') && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'at 860 px wide the ballot is under the results, in one column, the pick kept and nothing off the screen');
  await page.setViewportSize({ width: 861, height: 900 });
  await page.waitForFunction(() => !!document.querySelector('#vote-slot #ballot'));
  ok(await page.$$eval('#ballot', (x) => x.length) === 1 && await page.$eval('.gov', (e) => getComputedStyle(e).gridTemplateColumns.split(' ').length) === 2 && await page.isChecked('#ballot input[value="0"]') && await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'at 861 px it is back in the right column, still picked');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForFunction(() => !!document.querySelector('#vote-slot #ballot'));
  // the keyboard: arrows move the pick with a ring to show where it is, and a source's tick keeps the focus when the page is drawn again
  await page.focus('#ballot input[value="0"]'); await page.keyboard.press('ArrowDown');
  ok(await page.evaluate(() => document.activeElement?.matches('#ballot input[value="1"]:checked') && getComputedStyle(document.activeElement).outlineStyle === 'solid') && await page.$$eval('.opt.on > span', (o) => o.map((e) => e.textContent).join(',')) === 'at 20%', 'an arrow key moves the pick, with a ring to show where the keyboard is');
  await page.focus('[data-src="eth"]'); await page.keyboard.press('Space');
  await page.waitForFunction(() => !document.querySelector('[data-src="eth"]').checked);
  ok(await page.evaluate(() => document.activeElement?.dataset?.src === 'eth'), 'Space unticks a source, and the keyboard is still on it after the page is drawn again');
  await page.keyboard.press('Space'); await page.waitForFunction(() => document.querySelector('[data-src="eth"]').checked);
  await page.click('.opt:has-text("Abstain")');
  ok(await aheadOf() === '', 'with no votes neither side is ahead');
  // a vote for an option inside the group is a vote for that choice of the list
  await page.waitForFunction(() => /250 TAC, held at block/.test(document.querySelector('#ballot')?.textContent || ''));
  await page.click('.ogrp .opt.sub:has-text("at 20%")');
  ok(await page.$eval('.ogrp', (g) => g.classList.contains('on')) && await page.$$eval('.opt.on > span', (o) => o.map((e) => e.textContent).join(',')) === 'at 20%', 'picking an option marks it and its group, and nothing else');
  await page.click('.opt:has-text("Abstain")');
  ok(!(await page.$eval('.ogrp', (g) => g.classList.contains('on'))) && await page.$$eval('.opt.on > span', (o) => o.map((e) => e.textContent).join(',')) === 'Abstain', 'and picking another choice takes the mark off the group');
  await page.click('.ogrp .opt.sub:has-text("at 20%")');
  const before = signed.length;
  await page.click('#vote');
  await page.waitForFunction(() => /Voted with/.test(document.querySelector('#step-eth')?.textContent || ''), null, { timeout: 30e3 });
  ok(signed.length === before + 1 && signed.at(-1).text === voteMessage(pid, 1, 'Yes: at 20%'), 'the wallet signed for choice 1, "Yes: at 20%"');
  // (the wallet's 250 TAC and the 99 delegated to it earlier in this run)
  await page.waitForFunction(() => /349 TAC/.test(document.querySelector('.rgrp[data-side="yes"] .res.gsd')?.textContent || ''), null, { timeout: 15e3 });
  const said = { note: await text(page, '#note'), step: await page.$eval('#step-eth', (e) => ({ beside: !!e.closest('#vote-slot'), high: e.getBoundingClientRect().height > 0 })).catch(() => null) };
  ok(said.note === '' && said.step?.beside && said.step.high, `the vote’s own line is in the right column, and the earlier "Pick a choice first." is gone (${JSON.stringify(said)})`);
  ok(JSON.stringify(await rowsOf()) === JSON.stringify(['Yes349 TAC · 100%', 'at 10%0 TAC · 0%', 'at 20%349 TAC · 100%', 'No0 TAC · 0%', 'Abstain0 TAC · 0%']), `and it is counted on its row and on its side (${(await rowsOf()).join(' | ')})`);
  ok(await aheadOf() === 'yes', 'Yes is now marked ahead');
  ok(await page.$eval('#feed-slot .sec.votes', (e) => /Votes\s*1/.test(e.textContent)) && await page.$('#app .sec.votes') === null && await page.$eval('#feed-slot', (e) => e.classList.contains('panel')), 'and who voted is a card of its own, under the proposal’s');
  ok(await page.evaluate(() => { const a = document.querySelector('#app').getBoundingClientRect(), f = document.querySelector('#feed-slot').getBoundingClientRect(), r = document.querySelector('.rail').getBoundingClientRect(); return r.height > a.height + f.height + 18 && Math.round(f.top - a.bottom) === 18 && Math.abs(f.left - a.left) < 1 && Math.abs(f.width - a.width) < 1; }), 'right under it and as wide, though the right column is taller than the two together');
  for (const h of ['', 'new', 'delegate']) {
    await page.evaluate((x) => { location.hash = x; }, h);
    await page.waitForFunction(() => !document.querySelector('#ballot'));
    ok(await page.$eval('#vote-slot', (e) => e.children.length) === 0 && await page.$eval('#feed-slot', (e) => e.children.length) === 0 && !(await page.$eval('.gov', (e) => e.classList.contains('voting') || e.classList.contains('on-proposal'))), `#${h || 'list'} keeps no ballot, votes card or wide column from the proposal`);
    if (h === '') ok(/counts the TAC you held when the proposal opened/.test(await text(page, '#side')) && /at least an amount you pick/.test(await text(page, '#side')), 'and the list’s wallet card still explains how a vote weighs');
    await page.evaluate((x) => { location.hash = x; }, pid); await page.waitForSelector('#vote-slot #ballot');
  }
  await env.REGISTRY_KV.delete(`gov:v:mainnet:${pid}:eth-${rich.addr}`).catch(() => {});
  for (const k of (await env.REGISTRY_KV.list({ prefix: `gov:v:mainnet:${pid}:` })).keys) await env.REGISTRY_KV.delete(k.name);
  rec = await env.REGISTRY_KV.get(`gov:p:mainnet:${pid}`, 'json');
  // votes: Yes 30 + 25, No 40, Abstain 99. Abstain is the largest choice and Yes the larger side
  const votes = [30, 25, 40, 99];
  for (const [i, w] of votes.entries()) {
    const voter = '0x' + (0xb0 + i).toString(16).padStart(40, '0');
    await env.REGISTRY_KV.put(`gov:v:mainnet:${pid}:eth-${voter}`, JSON.stringify({ proposal_id: pid, network: 'mainnet', kind: 'public', choice: i, weight: T(w), voter, voted_at: Math.floor(Date.now() / 1000) - 60 }));
  }
  rec.tally = { ...rec.tally, totals: votes.map(T), total_weight: T(194), voters: 4, public_voters: 4 };
  await env.REGISTRY_KV.put(`gov:p:mainnet:${pid}`, JSON.stringify(rec));
  await page.reload(); await page.waitForSelector('.rgrp');
  ok(JSON.stringify(await rowsOf()) === JSON.stringify(['Yes55 TAC · 28.3%', 'at 10%30 TAC · 15.4%', 'at 20%25 TAC · 12.8%', 'No40 TAC · 20.6%', 'Abstain99 TAC · 51%']), `a side is the sum of its options, every share of all the TAC voted (${(await rowsOf()).join(' | ')})`);
  ok(await aheadOf() === 'yes', 'Yes, the larger side, is ahead, though Abstain is the largest choice');
  ok(await page.$eval('.rgrp[data-side="yes"] .res.gsd .track i.e', (e) => e.style.width) === '28.3%' && await page.$$eval('.rgrp .res.sub .track i.e', (x) => x.map((e) => e.style.width).join(',')) === '15.4%,12.8%', 'and the side’s bar is as long as its options’ together');
  await page.goto(`${BASE}/govern/#`); await page.waitForSelector('.prop');
  const card = (await page.$$eval('.prop', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).find((t) => /Fee for the desk/.test(t)) || '';
  ok(await page.$$eval('.prop', (r) => r.filter((e) => /Fee for the desk/.test(e.textContent)).map((e) => e.querySelector('.mini i').style.width).join(',')) === '28.3%', 'and its bar is that side’s, not the largest row’s (Abstain, 51%)');
  ok(/Yes · 28.3%/.test(card) && !/Abstain ·/.test(card), `the list names the leading side, not the largest row (${card.slice(0, 120)})`);
  // closed and counted: it passes as the larger Yes option, and Abstain has not won
  rec.voting_ends_at = Math.floor(Date.now() / 1000) - 5;
  await env.REGISTRY_KV.put(`gov:p:mainnet:${pid}`, JSON.stringify(rec));
  await page.goto(`${BASE}/govern/#${pid}`); await page.waitForSelector('#fin');
  ok(await page.$eval('#fin', (e) => !!e.closest('#vote-slot')), 'recording a result is in the right column too');
  await page.click('#fin');
  await page.waitForSelector('#outcome', { timeout: 30e3 });
  ok(/^Passed: Yes: at 10%\. Yes 55 TAC, No 40 TAC\./.test(await text(page, '#outcome')), `the result is the sides’ (${await text(page, '#outcome')})`);
  ok(await page.$eval('#outcome', (e) => !!e.closest('#app')) && await page.$eval('#vote-slot', (e) => e.children.length) === 0 && !(await page.$eval('.gov', (e) => e.classList.contains('voting'))) && await aheadOf() === '', 'a closed proposal keeps its outcome under the results, with nothing in the right column and no side marked ahead');
  ok(await page.$$eval('.res.gsd, .rgrp .res', (r) => r.length > 0 && r.every((e) => getComputedStyle(e).position !== 'sticky')) && await page.$$eval('.gside', (r) => r.length > 0 && r.every((e) => getComputedStyle(e).display !== 'flex' && getComputedStyle(e).flexGrow === '0')), 'a closed proposal’s rows scroll with the page, and a side’s name is not laid out as the header’s menu is');
  ok(await page.$$eval('.res.win .res-h span', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()).join('|')) === 'at 10% ✓', 'and the winning row is the Yes option with the most TAC, marked inside its group');
  await shot(page, 'gov-sides-passed');

  // one No leads, one opened before the rule: seeded closed, counted by the worker
  const seed = async (n, choices, vs, rule, quorum = '0', open = false) => {
    const sid = (0xc000 + n).toString(16).padStart(64, '0'), now = Math.floor(Date.now() / 1000);
    await env.REGISTRY_KV.put(`gov:p:mainnet:${sid}`, JSON.stringify({ schema: 'tacit-governance-proposal-v1', id: sid, network: 'mainnet', title: `Seeded ${n}`, body: '', choices, category: 'general',
      snapshot_height: TIP, eth_snapshot_block: HEAD - 12, voting_ends_at: open ? now + 86400 : now - 5, quorum, proposer_pubkey: rich.addr, exec_target: '', exec_note: '', ...(rule ? { choice_rule: 'yes-no-abstain-1' } : {}),
      created_at: now - 3600, cid: 'bafyseed', tally: { totals: vs.map(T), voters: vs.length, total_weight: T(vs.reduce((a, x) => a + x, 0)), public_voters: vs.length, private_voters: 0 }, finalized: false }));
    for (const [i, w] of vs.entries()) {
      const voter = '0x' + (0xd0 + n * 8 + i).toString(16).padStart(40, '0');
      await env.REGISTRY_KV.put(`gov:v:mainnet:${sid}:eth-${voter}`, JSON.stringify({ proposal_id: sid, network: 'mainnet', kind: 'public', choice: i, weight: T(w), voter, voted_at: now - 60 }));
    }
    await page.goto(`${BASE}/govern/#${sid}`);
    if (open) { await page.waitForSelector('#ballot'); return { sid }; }
    await page.waitForSelector('#fin');
    await page.click('#fin'); await page.waitForSelector('#outcome', { timeout: 30e3 });
    return { outcome: await text(page, '#outcome'), sides: await page.$('#rule'), groups: await page.$$eval('.rgrp', (g) => g.map((e) => e.dataset.side).join(',')) };
  };
  let r = await seed(1, ['Yes', 'No', 'Abstain'], [40, 60, 10], true);
  ok(/^Did not pass: No 60 TAC, Yes 40 TAC\./.test(r.outcome), `a proposal No leads has not passed, and says by how much (${r.outcome})`);
  ok(r.groups === '' && JSON.stringify(await rowsOf()) === JSON.stringify(['Yes40 TAC · 36.3%', 'No ✓60 TAC · 54.5%', 'Abstain10 TAC · 9%']), `with one choice a side there are no groups, three rows as before (${(await rowsOf()).join(' | ')})`);
  r = await seed(7, ['Abstain', 'No: never', 'Yes', 'No: not yet'], [5, 30, 40, 20], true);
  ok(r.groups === 'no' && JSON.stringify(await rowsOf()) === JSON.stringify(['Yes40 TAC · 42.1%', 'No50 TAC · 52.6%', 'never ✓30 TAC · 31.5%', 'not yet20 TAC · 21%', 'Abstain5 TAC · 5.2%']), `choices listed in another order are still drawn Yes, No, Abstain, and two No options are one group (${(await rowsOf()).join(' | ')})`);
  {
    const sid = (0xc0f0).toString(16).padStart(64, '0'), now = Math.floor(Date.now() / 1000), vs = [30, 30, 40, 0];
    await env.REGISTRY_KV.put(`gov:p:mainnet:${sid}`, JSON.stringify({ schema: 'tacit-governance-proposal-v1', id: sid, network: 'mainnet', title: 'Closed without its rule', body: '', choices: ['Yes: at 10%', 'Yes: at 15%', 'No', 'Abstain'], category: 'general',
      snapshot_height: TIP, eth_snapshot_block: HEAD - 12, voting_ends_at: now - 600, quorum: '0', proposer_pubkey: rich.addr, exec_target: '', exec_note: '', choice_rule: 'yes-no-abstain-1', created_at: now - 3600, cid: 'bafyseed',
      tally: { totals: vs.map(T), voters: 3, total_weight: T(100), public_voters: 3, private_voters: 0 }, finalized: true, result_cid: 'bafyold',
      result: { winner: 2, winner_choice: 'No', winner_weight: T(40), total_weight: T(100), quorum: '0', quorum_met: true, passed: true, finalized_at: now - 500 } }));
    for (const [i, w] of vs.entries()) if (w) await env.REGISTRY_KV.put(`gov:v:mainnet:${sid}:eth-0x${(0xe0 + i).toString(16).padStart(40, '0')}`, JSON.stringify({ proposal_id: sid, network: 'mainnet', kind: 'public', choice: i, weight: T(w), voter: '0x' + (0xe0 + i).toString(16).padStart(40, '0'), voted_at: now - 900 }));
    await page.goto(`${BASE}/govern/#${sid}`); await page.waitForSelector('#fin');
    ok(!(await page.$('#outcome')) && !(await page.$('.res.win')) && /Voting has closed/.test(await text(page, '.ballot.mv')), 'a result a server recorded without the proposal’s rule ("Passed: No") is not shown as its result: the page offers to record it');
    await page.click('#fin'); await page.waitForSelector('#outcome', { timeout: 30e3 });
    ok(/^Passed: Yes: at 10%\. Yes 60 TAC, No 40 TAC\./.test(await text(page, '#outcome')), `and recording it counts the sides (${await text(page, '#outcome')})`);
  }
  r = await seed(2, ['Yes', 'No', 'Abstain'], [20, 20, 10], true);
  ok(/^Did not pass: Yes and No were level at 20 TAC\./.test(r.outcome), `level sides do not pass (${r.outcome})`);
  r = await seed(3, ['Yes', 'No'], [40, 60], false);
  ok(/^Did not pass: No with 60 TAC\./.test(r.outcome) && !r.sides, `a proposal opened before the rule is counted as it was, and one that No won is not called passed (${r.outcome})`);
  r = await seed(4, ['Yes', 'No', 'Abstain'], [30, 10, 0], true, T(100));
  ok(/^Did not pass: the quorum was not met\./.test(r.outcome), `Yes ahead under the quorum has not passed, and says why (${r.outcome})`);
  r = await seed(5, ['Yes', 'No', 'Abstain'], [0, 0, 25], true);
  ok(/^Did not pass: no TAC voted Yes or No\./.test(r.outcome), `Abstain alone is not a level vote (${r.outcome})`);
  r = await seed(8, ['Yes: at 5%', 'No', 'Abstain'], [10, 5, 0], true, '0', true);
  const line = await page.$eval('#ballot .opt.gsd', (o) => { const a = o.querySelector('.gside').getBoundingClientRect(), b = o.querySelector('.gwords').getBoundingClientRect(); return { same: Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 8, after: b.left >= a.right, text: o.textContent.replace(/\s+/g, ' ').trim() }; });
  ok(line.same && line.after && line.text === 'Yesat 5%' && !(await page.$('.ogrp, .rgrp')), `a side with one choice that has words is one row, the words beside the side’s name (${JSON.stringify(line)})`);
  // an old proposal still open: three free choices, the largest leads, no sides anywhere
  r = await seed(6, ['Logo A', 'Logo B', 'Logo C'], [10, 30, 20], false, '0', true);
  ok(!(await page.$('#rule')) && !(await page.$('.ogrp, .rgrp')) && JSON.stringify(await page.$$eval('.opt span', (o) => o.map((e) => e.textContent))) === JSON.stringify(['Logo A', 'Logo B', 'Logo C']), 'an open proposal from before the rule has its own choices, with no groups and no rule line');
  ok(await page.$$eval('#ballot .opts > *', (o) => o.length === 3 && o.every((e) => e.className === 'opt' && !e.querySelector('.gside, .gwords'))) && await page.$$eval('.res', (x) => x.length === 3 && x.every((e) => e.className === 'res' && !e.dataset.side && !e.querySelector('.gside, .lead-tag'))), 'its ballot and results are the plain rows they were');
  const oldRows = await page.$$eval('.res-h', (x) => x.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(/^Logo B ?30 TAC · 50%/.test(oldRows[1]), `its rows are counted as they were (${oldRows.join(' | ')})`);
  // from an open proposal straight to a closed one: nothing of the first is left beside the second
  await page.evaluate((h) => { location.hash = h; }, (0xc001).toString(16).padStart(64, '0')); await page.waitForSelector('#outcome');
  ok(await page.$eval('#vote-slot', (e) => e.children.length) === 0 && !(await page.$('#ballot')) && await page.$$eval('#feed-slot .vrow', (x) => x.length) === 3, 'going from an open proposal to a closed one leaves no ballot in the right column, and the votes card is the closed one’s');
  await page.goto(`${BASE}/govern/#`); await page.waitForSelector('.prop');
  const oldCard = (await page.$$eval('.prop', (x) => x.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).find((t) => /Seeded 6/.test(t)) || '';
  ok(/Logo B · 50%/.test(oldCard), `and the list names its largest choice (${oldCard.slice(0, 100)})`);
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// 5. a vote for what the coins hold. Between two tiers a vote counted as the lower one (45,300 TAC as 10,000). A proposal opened now carries a step
// (tier_step, 1 TAC): the page lists round marks (1 to 1,000, then 2,500 / 5,000 / 10,000 / 25,000 / 50,000 / 75,000 / 100,000) up to what the coins
// reach, starts on the highest, and has a box for any other whole amount, which takes digits only and never more than the coins reach. A proposal
// opened before has no step: the six tiers, and no box.
{
  const E8 = 100000000n, T = (xs) => JSON.stringify(xs.map((t) => (t === 'own' ? t : String(BigInt(t) * E8))));
  const show = (xs) => xs.map((t) => (t === 'own' ? t : Number(BigInt(t) / E8))).join(',');
  const keyOf = (name) => { const priv = bytesToHex(sha256(new TextEncoder().encode(name))); return { mode: 'passkey', priv, pubHex: bytesToHex(secp.getPublicKey(priv, true)), label: 'Tacit', credentialId: 'test' }; };
  const key = keyOf('gov-page-amount-key');
  const pk = `gov:p:mainnet:${id}`, rec = await env.REGISTRY_KV.get(pk, 'json');
  ok(rec.tier_step === String(E8), `the proposal the worker opened carries the step (${rec.tier_step})`);
  const tiersOf = (page) => page.$$eval('#tier option', (o) => o.map((x) => x.value));
  const rowOf = async (page) => (await page.$$eval('.src', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()))).find((t) => /Bitcoin/.test(t)) || '';
  const type = async (page, t) => { await page.fill('#own', ''); await page.type('#own', t); return page.inputValue('#own'); };
  const whale = { coins: 3, total: String(45300n * E8), provable: String(45300n * E8) };
  {
    const { page, errs, csp } = await open(poor, `#${id}`, { tacitKey: key, coins: whale });
    await page.waitForSelector('#tier');
    const tiers = await tiersOf(page), row = await rowOf(page);
    ok(JSON.stringify(tiers) === T([1, 10, 100, 1000, 2500, 5000, 10000, 25000, 'own']), `45,300 TAC is listed the marks it reaches and the box (${show(tiers)})`);
    ok(await page.inputValue('#tier') === String(25000n * E8), 'it starts on the highest mark, ≥ 25,000, not on all it holds');
    ok(await page.$('#own') === null, 'the box is not shown until it is asked for');
    ok(/pick “Other amount”/.test(row) && /up to 45,300/.test(row) && !/coins and a vote combines/.test(row), `the row says more can count, and how much (${row})`);
    // the "i" beside the picker: what a Bitcoin vote shows, on hover, on a press and on focus
    const tipOn = () => page.$eval('#btc-tip', (e) => getComputedStyle(e).visibility === 'visible');
    ok(await page.$eval('#btc-info', (e) => e.closest('.tier-r') && e.getAttribute('aria-describedby') === 'btc-tip') && !(await tipOn()), 'an "i" sits beside the amount, its note shut');
    await page.hover('#btc-info'); await page.waitForTimeout(250);
    ok(await tipOn() && /at least the amount you pick/.test(await text(page, '#btc-tip')) && /amount you prove is public/.test(await text(page, '#btc-tip')), `hovering it shows what a Bitcoin vote proves and what is public (${await text(page, '#btc-tip')})`);
    await page.mouse.move(5, 5); await page.waitForTimeout(250);
    ok(!(await tipOn()), 'and moving away shuts it');
    const ticked = await page.isChecked('[data-src="btc"]');
    await page.click('#btc-info'); await page.waitForTimeout(250);
    await page.mouse.move(5, 5); await page.waitForTimeout(250);
    ok(await tipOn() && await page.$eval('.info', (e) => e.classList.contains('open')) && await page.isChecked('[data-src="btc"]') === ticked, 'a press pins it open, without unticking the Bitcoin row');
    ok(await page.getAttribute('[data-src="btc"]', 'aria-label') === 'Vote with your Tacit wallet' && await page.getAttribute('#btc-info', 'aria-expanded') === null, 'the row’s checkbox has a name of its own, so the note is not read as part of it');
    const tb = await page.$eval('#btc-tip', (e) => { const b = e.getBoundingClientRect(), f = (e.closest('#vote-slot') || document.documentElement).getBoundingClientRect(); return b.left >= Math.max(0, f.left) && b.right <= Math.min(innerWidth, f.right) && b.top >= Math.max(0, f.top) && b.bottom <= Math.min(innerHeight, f.bottom); });
    ok(tb, 'the note is inside the window, and inside the card that would cut it off');
    await page.keyboard.press('Escape'); await page.waitForTimeout(250);
    ok(!(await tipOn()) && !(await page.$eval('.info', (e) => e.classList.contains('open'))), 'Escape shuts it');
    // pinned open, it is shut by a press anywhere else (a browser that does not focus a pressed button has no blur to go by) ...
    await page.click('#btc-info'); await page.mouse.move(5, 5); await page.waitForTimeout(250);
    await page.click('.ptitle'); await page.waitForTimeout(250);
    ok(!(await tipOn()), 'a press anywhere else shuts it');
    // ... and it survives the page being drawn again: still open, and still shut by the next press
    await page.click('#btc-info'); await page.mouse.move(5, 5); await page.waitForTimeout(250);
    await page.selectOption('#tier', String(10000n * E8)); await page.waitForTimeout(300);
    ok(await tipOn() && await page.$eval('.info', (e) => e.classList.contains('open')), 'pinned open, it stays open when the row is drawn again');
    await page.click('#btc-info'); await page.mouse.move(5, 5); await page.waitForTimeout(250);
    ok(!(await tipOn()), 'and the next press shuts it');
    await page.selectOption('#tier', String(25000n * E8)); await page.waitForTimeout(200);
    // hovering alone, Escape shuts it too, with the pointer still on the button
    await page.evaluate(() => document.activeElement?.blur());
    await page.hover('#btc-info'); await page.waitForTimeout(250);
    const shown = await tipOn();
    await page.keyboard.press('Escape'); await page.waitForTimeout(250);
    ok(shown && !(await tipOn()), 'Escape shuts a note that hovering opened');
    await page.mouse.move(5, 5); await page.waitForTimeout(150);
    // the pointer can travel from the button into the note without it shutting
    await page.hover('#btc-info'); await page.waitForTimeout(250);
    const gap = await page.evaluate(() => { const b = document.querySelector('#btc-info').getBoundingClientRect(), t = document.querySelector('#btc-tip').getBoundingClientRect(); return { x: b.left + b.width / 2, y1: b.top + 2, y2: Math.min(t.bottom, b.top) - 6, mid: (Math.min(t.bottom, b.top) + b.top) / 2 }; });
    await page.mouse.move(gap.x, gap.mid, { steps: 4 }); await page.waitForTimeout(120);
    await page.mouse.move(gap.x, gap.y2, { steps: 4 }); await page.waitForTimeout(250);
    ok(await tipOn(), 'the pointer can cross from the button into the note');
    await page.mouse.move(5, 5); await page.waitForTimeout(200);
    await page.focus('#tier'); await page.keyboard.press('Tab'); await page.waitForTimeout(250);
    ok(await page.evaluate(() => document.activeElement?.id === 'btc-info') && await tipOn(), 'and reaching it again with the keyboard shows it');
    await page.keyboard.press('Escape'); await page.waitForTimeout(250);
    ok(!(await tipOn()) && await page.evaluate(() => document.activeElement?.id === 'btc-info'), 'Escape shuts that too, and the focus stays where it was');
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    ok(await page.evaluate(() => document.activeElement?.id === 'own'), 'picking Other amount shows the box, ready to type in');
    ok(/up to 45,300/.test(await page.getAttribute('#own', 'placeholder')), 'which says how much it takes');
    // the box holds what is typed, untouched; the button names the amount only when it is one that can be proved. [box, amount on the button]
    const onButton = async () => ((await text(page, '#vote')).match(/≥ ([\d,]+) TAC/) || [])[1] ?? null;
    const reads = async (t) => [await type(page, t), await onButton()];
    const pasted = async (t) => { await page.fill('#own', t); return [await page.inputValue('#own'), await onButton()]; };
    for (const [t, want] of [['2500', '2,500'], ['2,500', '2,500'], ['2,500.00', '2,500'], ['100.0', '100'], ['1 000', '1,000'], ['0007', '7'], ['45300', '45,300'], ['１２，３４５', '12,345']]) {
      const typed = await reads(t), put = await pasted(t);
      ok(typed[0] === t && typed[1] === want && put[1] === want, `${JSON.stringify(t)} stays as written and is ${want}, typed or pasted (${JSON.stringify(typed)} ${JSON.stringify(put)})`);
    }
    for (const t of ['2500.50', '12.5', '2.500', '100.000', '2500,00', '25,00', '0,500', '.75', '-500', '1e9', '0', '45301', '999999999999999']) {
      const typed = await reads(t), put = await pasted(t);
      ok(typed[0] === t && typed[1] === null && put[1] === null, `${JSON.stringify(t)} stays as written and is no amount, never turned into another (${JSON.stringify(typed)} ${JSON.stringify(put)})`);
    }
    // pressed with one of those in the box: nothing is sent, and the row says why
    await page.click('.opt:has-text("Yes")');
    for (const [t, why] of [['2500.50', /Write a whole number of TAC/], ['2500,00', /Write a whole number of TAC/], ['45301', /more than one vote can prove here: up to 45,300/]]) {
      await type(page, t);
      await page.click('#vote');
      await page.waitForFunction((r) => new RegExp(r).test(document.querySelector('#step-btc')?.textContent || ''), why.source, { timeout: 30e3 });
      ok(!btcCalls.some((c) => c.kind === 'vote' && c.pubHex === key.pubHex) && await page.inputValue('#own') === t, `${JSON.stringify(t)} sends nothing and says why (${await text(page, '#step-btc')})`);
    }
    // the box and the menu sit inside the row's label: a click on the gap between them does not untick Bitcoin
    await page.evaluate(() => document.querySelector('.tierw').click());
    ok(await page.isChecked('[data-src="btc"]'), 'a click between the menu and the box leaves Bitcoin ticked');
    // the page redraws itself (a tally refresh, a balance read): the box keeps the focus, the caret and what was typed
    await type(page, '1234');
    await page.evaluate(() => { const el = document.querySelector('#own'); el.setSelectionRange(2, 2); document.querySelector('[data-src="btc"]').dispatchEvent(new Event('change', { bubbles: true })); });
    ok(await page.evaluate(() => { const el = document.activeElement; return el?.id === 'own' && el.value === '1234' && el.selectionStart === 2; }), 'a redraw leaves the box focused, with its caret where it was');
    await page.keyboard.type('9');
    ok(await page.inputValue('#own') === '12934', `and typing carries on there (${await page.inputValue('#own')})`);
    // the menu too: a pick by keyboard does not throw the holder out of it
    await page.focus('#tier');
    await page.selectOption('#tier', String(5000n * E8));
    ok(await page.evaluate(() => document.activeElement?.id === 'tier'), 'the menu keeps the focus after a pick');
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    // nothing typed: nothing is sent
    await page.fill('#own', '');
    await page.click('.opt:has-text("Yes")');
    await page.click('#vote');
    await page.waitForFunction(() => /Type how much TAC/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
    ok(/up to 45,300/.test(await text(page, '#step-btc')) && !btcCalls.some((c) => c.kind === 'vote' && c.pubHex === key.pubHex), `an empty box sends nothing and says what to type (${await text(page, '#step-btc')})`);
    ok(await page.inputValue('#tier') === 'own' && await page.$('#own') !== null, 'and the box is still there');
    await type(page, '31750');
    ok(await page.$('#step-btc') === null, 'typing an amount takes the "type how much" line away');
    ok(/· ≥ 31,750 TAC/.test(await text(page, '#vote')), `and the button names the amount before it is pressed (${await text(page, '#vote')})`);
    // while the vote is being proved the amount cannot be changed: what is shown is what is sent
    btcSlow = 1500;
    await page.click('#vote');
    await page.waitForFunction(() => /Proving at least 31,750/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
    ok(await page.isDisabled('#own') && await page.isDisabled('#tier'), 'the box and the menu are shut while the vote is being proved');
    await page.waitForFunction(() => /Voted at/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
    btcSlow = 0;
    await page.waitForFunction(() => { const el = document.querySelector('#own'); return el && !el.disabled; }, null, { timeout: 30e3 });
    ok(await page.isEnabled('#tier') && await page.inputValue('#own') === '31750', 'and open again after, with the amount that was sent');
    ok(/Type a whole amount of TAC, up to 45,300/.test(await rowOf(page)), `with the box open the row says what it takes (${await rowOf(page)})`);
    await shot(page, 'gov-amount-box');
    const bv = btcCalls.find((c) => c.kind === 'vote' && c.pubHex === key.pubHex);
    ok(bv && bv.tier === String(31750n * E8), `the Bitcoin vote is made at the amount typed, 31,750 TAC (${bv && Number(BigInt(bv.tier) / E8)})`);
    ok(/31,750/.test(await text(page, '#step-btc')), `and the row says so (${await text(page, '#step-btc')})`);
    // back to a mark: the box goes, and the mark is what is sent
    await page.selectOption('#tier', String(10000n * E8));
    ok(await page.$('#own') === null, 'picking a mark again takes the box away');
    // an amount typed for one proposal is not waiting on the next one opened
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    await type(page, '40000');
    await page.evaluate(() => { location.hash = ''; });
    await page.waitForFunction(() => !document.querySelector('#ballot'));
    await page.evaluate((h) => { location.hash = h; }, id);
    await page.waitForSelector('#tier');
    ok(await page.inputValue('#tier') === String(10000n * E8) && await page.$('#own') === null, `leaving and opening a proposal is back on a mark (the one last picked), with no amount carried over (${await page.inputValue('#tier')})`);
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    ok(await page.inputValue('#own') === '', 'and the box is empty when asked for again');
    ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
    await page.context().close();
  }
  // 7,000 TAC: marks up to ≥ 5,000, then the box, which takes up to 7,000
  {
    const k7 = keyOf('gov-page-amount-7k');
    const { page } = await open(poor, `#${id}`, { tacitKey: k7, coins: { coins: 1, total: String(7000n * E8), provable: String(7000n * E8) } });
    await page.waitForSelector('#tier');
    const tiers = await tiersOf(page);
    ok(JSON.stringify(tiers) === T([1, 10, 100, 1000, 2500, 5000, 'own']) && await page.inputValue('#tier') === String(5000n * E8), `7,000 TAC: marks up to ≥ 5,000, starting there, and the box (${show(tiers)})`);
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    await page.click('.opt:has-text("No")');
    await type(page, '9000');
    await page.click('#vote');
    await page.waitForFunction(() => /up to 7,000/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
    ok(await page.inputValue('#own') === '9000' && !btcCalls.some((c) => c.kind === 'vote' && c.pubHex === k7.pubHex), 'the box takes up to 7,000: more is refused and left as typed, not turned into all of it');
    await type(page, '6999');
    await page.click('#vote');
    await page.waitForFunction(() => /Voted at/.test(document.querySelector('#step-btc')?.textContent || ''), null, { timeout: 30e3 });
    const bv = btcCalls.find((c) => c.kind === 'vote' && c.pubHex === k7.pubHex);
    ok(bv && bv.tier === String(6999n * E8) && bv.choice === 1, 'and votes at 6,999');
    await page.context().close();
  }
  // a holder of exactly a mark: nothing more to count, so the row does not point at the box
  {
    const { page } = await open(poor, `#${id}`, { tacitKey: keyOf('gov-page-amount-5k'), coins: { coins: 1, total: String(5000n * E8), provable: String(5000n * E8) } });
    await page.waitForSelector('#tier');
    ok(!/Other amount”/.test(await rowOf(page)) && (await tiersOf(page)).includes('own'), 'exactly 5,000 TAC: the highest mark is all of it, so the row does not send the holder to the box (it is still there, to show less)');
    await page.context().close();
  }
  // many coins: 12,400 TAC of which the largest 8 hold 8,900. The marks stop at ≥ 5,000, the box stops at 8,900, and the row says the coins are why
  {
    const { page } = await open(poor, `#${id}`, { tacitKey: keyOf('gov-page-amount-split'), coins: { coins: 12, total: String(12400n * E8), provable: String(8900n * E8) } });
    await page.waitForSelector('#tier');
    const tiers = await tiersOf(page), row = await rowOf(page);
    ok(JSON.stringify(tiers) === T([1, 10, 100, 1000, 2500, 5000, 'own']), `the largest 8 coins hold 8,900: marks up to ≥ 5,000 (${show(tiers)})`);
    ok(/12,400 TAC is in 12 coins/.test(row) && /up to ≥ 8,900/.test(row), `the Bitcoin row says why it is not 12,400 (${row})`);
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    const typed = await type(page, '12400');
    ok(typed === '12400' && !/≥/.test(await text(page, '#vote')), `and the balance, which the largest 8 do not hold, is not an amount (${await text(page, '#vote')})`);
    await type(page, '8900');
    ok(/≥ 8,900 TAC/.test(await text(page, '#vote')), 'what they hold is');
    await page.context().close();
  }
  // a phone: the box sits under the list and nothing runs off the screen
  {
    const { page } = await open(poor, `#${id}`, { tacitKey: keyOf('gov-page-amount-phone'), coins: whale, viewport: { width: 390, height: 844 } });
    await page.waitForSelector('#tier');
    await page.selectOption('#tier', 'own');
    await page.waitForSelector('#own');
    await type(page, '45300');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'nothing runs off a phone screen with the box open');
    // the Tacit chain row's menu is a bare select, not inside the wrapper: it keeps its own line and indent on a phone
    const css = await page.evaluate(() => {
      const row = document.createElement('label'); row.className = 'src'; row.innerHTML = '<select class="fld tier" id="ctier-probe"><option>All</option></select>';
      document.querySelector('#ballot').append(row);
      const bare = getComputedStyle(row.firstChild), inWrap = getComputedStyle(document.querySelector('.tierw #tier')), wrap = getComputedStyle(document.querySelector('.tierw'));
      const r = { bare: bare.marginLeft, inWrap: inWrap.marginLeft, wrap: wrap.marginLeft, bareW: row.firstChild.getBoundingClientRect().width, rowW: row.getBoundingClientRect().width };
      row.remove(); return r;
    });
    ok(css.bare === '32px' && css.wrap === '32px' && css.inWrap === '0px' && css.bareW > css.rowW * 0.6, `on a phone a bare tier menu and the wrapper are both indented and wide, the menu inside the wrapper is not indented twice (${JSON.stringify(css)})`);
    await shot(page, 'gov-amount-box-phone');
    await page.context().close();
  }
  // both together, through the page: a typed amount from Bitcoin for an option inside a side's group
  {
    const sid = 'e'.repeat(63) + '1', now = Math.floor(Date.now() / 1000);
    await env.REGISTRY_KV.put(`gov:p:mainnet:${sid}`, JSON.stringify({ schema: 'tacit-governance-proposal-v1', id: sid, network: 'mainnet', title: 'Both at once', body: '', choices: ['Yes', 'No: never', 'No: not yet', 'Abstain'], category: 'general',
      snapshot_height: TIP, eth_snapshot_block: HEAD - 12, voting_ends_at: now + 86400, quorum: '0', proposer_pubkey: rich.addr, exec_target: '', exec_note: '', choice_rule: 'yes-no-abstain-1', tier_step: String(E8),
      created_at: now - 60, cid: 'bafyseed', tally: { totals: ['0', '0', '0', '0'], voters: 0, total_weight: '0', public_voters: 0, private_voters: 0 }, finalized: false }));
    const k = keyOf('gov-page-ruled-amount');
    const { page, errs, csp } = await open(poor, `#${sid}`, { tacitKey: k, coins: whale });
    await page.waitForSelector('#tier');
    await page.click('.ogrp[data-side="no"] .opt.sub:has-text("not yet")');
    await page.selectOption('#tier', 'own'); await page.waitForSelector('#own');
    await type(page, '31750');
    ok(await page.isChecked('#ballot input[value="2"]') && await page.$eval('.ogrp[data-side="no"]', (g) => g.classList.contains('on')), 'an option picked in a group stays picked through the redraws the amount box makes');
    await page.click('#vote');
    await page.waitForFunction(() => /31,750/.test(document.querySelector('.rgrp[data-side="no"] .res.gsd')?.textContent || ''), null, { timeout: 30e3 });
    const bv = btcCalls.find((c) => c.kind === 'vote' && c.pubHex === k.pubHex);
    ok(bv && bv.pid === sid && bv.choice === 2 && bv.tier === String(31750n * E8), 'tacit.js was asked for a Bitcoin vote at a typed 31,750 for "No: not yet"');
    ok(await page.$$eval('.lead-tag', (x) => x.map((e) => e.closest('[data-side]')?.dataset.side).join(',')) === 'no' && /No: not yet/.test(await text(page, '#feed-slot .vrow')) && /31,750/.test(await text(page, '#feed-slot .vrow')) && /Voted No: not yet at 31,750 TAC/.test(await text(page, '#src-btc')), `it is counted on its option and its side, No is ahead, and the vote list and the Bitcoin row name the choice in full (${await text(page, '#src-btc')})`);
    ok(await page.$eval('#step-btc', (e) => { const r = e.getBoundingClientRect(), f = document.querySelector('#vote-slot').getBoundingClientRect(); return !!e.closest('#vote-slot') && r.height > 0 && r.top >= f.top && r.bottom <= f.bottom; }), 'and the line that says it voted is in the right column, in view');
    ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
    await page.context().close();
  }
  // the minute's refresh: the ballot stays beside the proposal, the pick is kept, and so is the keyboard's place
  {
    const sid = 'f'.repeat(63) + '1', now = Math.floor(Date.now() / 1000);
    await env.REGISTRY_KV.put(`gov:p:mainnet:${sid}`, JSON.stringify({ schema: 'tacit-governance-proposal-v1', id: sid, network: 'mainnet', title: 'Refresh', body: '', choices: ['Yes: at 10%', 'Yes: at 20%', 'No', 'Abstain'], category: 'general',
      snapshot_height: TIP, eth_snapshot_block: HEAD - 12, voting_ends_at: now + 86400, quorum: '0', proposer_pubkey: rich.addr, exec_target: '', exec_note: '', choice_rule: 'yes-no-abstain-1', tier_step: String(E8),
      created_at: now - 60, cid: 'bafyseed', tally: { totals: ['0', '0', '0', '0'], voters: 0, total_weight: '0', public_voters: 0, private_voters: 0 }, finalized: false }));
    const { page, errs, csp } = await open(rich, '');
    await page.clock.install(); await page.goto(`${BASE}/govern/?clock=1#${sid}`);
    await page.waitForSelector('#vote-slot #ballot');
    await page.click('.ogrp .opt.sub:has-text("at 10%")');
    await page.keyboard.press('ArrowDown');                                   // the keyboard is now on "at 20%", and it is the pick
    const rec2 = await env.REGISTRY_KV.get(`gov:p:mainnet:${sid}`, 'json');
    rec2.tally = { ...rec2.tally, totals: ['0', String(5n * E8), '0', '0'], total_weight: String(5n * E8), voters: 1, public_voters: 1 };
    await env.REGISTRY_KV.put(`gov:p:mainnet:${sid}`, JSON.stringify(rec2));
    await page.clock.runFor(61e3);
    await page.waitForFunction(() => /5 TAC · 100%/.test(document.querySelector('.rgrp[data-side="yes"] .res.gsd')?.textContent || ''), null, { timeout: 15e3 });
    ok(await page.$eval('#ballot', (e) => !!e.closest('#vote-slot')) && await page.isChecked('#ballot input[value="1"]') && await page.$eval('.ogrp', (g) => g.classList.contains('on')), 'the minute’s refresh draws the new tally and keeps the ballot in the right column with the pick made');
    ok(await page.evaluate(() => document.activeElement?.matches('#ballot input[value="1"]')), 'and the keyboard is still on that pick');
    ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
    await page.context().close();
  }
  // a touch screen: a tap opens the note, a second tap shuts it, and so does a tap anywhere else
  {
    const { page } = await open(poor, `#${id}`, { tacitKey: keyOf('gov-page-touch'), coins: whale, viewport: { width: 390, height: 844 }, touch: true });
    const vis = (v) => page.waitForFunction((x) => getComputedStyle(document.querySelector('#btc-tip')).visibility === x, v, { timeout: 3e3 }).then(() => true, () => false);
    await page.waitForSelector('#btc-info'); await page.tap('#btc-info');
    ok(await vis('visible') && await page.isChecked('[data-src="btc"]'), 'a tap opens the note and leaves Bitcoin ticked');
    ok(await page.$eval('#btc-tip', (e) => { const b = e.getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }), 'inside a phone’s screen');
    await page.tap('#btc-info');
    ok(await vis('hidden'), 'a second tap shuts it');
    await page.tap('#btc-info'); await vis('visible');
    await page.tap('.ptitle');
    ok(await vis('hidden'), 'and so does a tap anywhere else');
    await page.context().close();
  }
  // a short window: the note opens downward where the card that holds the ballot would cut it off above
  {
    const { page } = await open(poor, `#${id}`, { tacitKey: keyOf('gov-page-short'), coins: whale, viewport: { width: 1280, height: 520 } });
    await page.waitForSelector('#btc-info');
    // the ballot is taller than the window: its card scrolls, and the vote button stays at its foot, in view, clear of the page's help button
    await page.evaluate(() => scrollTo(0, document.querySelector('#vote-slot').getBoundingClientRect().top + scrollY - 16)); await page.waitForTimeout(200);      // past the wallet card
    const foot = await page.evaluate(() => { const s = document.querySelector('#vote-slot'), b = document.querySelector('#vote').getBoundingClientRect(), f = s.getBoundingClientRect(), hw = document.querySelector('#hw')?.getBoundingClientRect(); return { scrolls: s.scrollHeight > s.clientHeight + 4, inView: b.top >= f.top && b.bottom <= f.bottom + 1 && b.bottom <= innerHeight, clear: !hw || f.bottom <= hw.top || f.right <= hw.left }; });
    ok(foot.scrolls && foot.inView && foot.clear, `in a short window the ballot’s card scrolls and its vote button stays in view at the foot (${JSON.stringify(foot)})`);
    await page.click('#vote');
    await page.waitForFunction(() => /Pick a choice first/.test(document.querySelector('#note')?.textContent || ''));
    await page.waitForTimeout(150);
    ok(await page.$eval('#note', (e) => { const r = e.getBoundingClientRect(), f = document.querySelector('#vote-slot').getBoundingClientRect(); return r.height > 0 && r.top >= f.top && r.bottom <= f.bottom + 1 && r.bottom <= innerHeight; }), 'and the answer under the button is brought into view');
    // (the card is made short enough to scroll the "i" up to its top edge, as a ballot with many choices would in a short window)
    await page.evaluate(() => { const s = document.querySelector('#vote-slot'), b = document.querySelector('#btc-info'); s.style.maxHeight = '200px'; s.scrollTop += b.getBoundingClientRect().top - s.getBoundingClientRect().top - 24; });
    await page.click('#btc-info'); await page.waitForTimeout(300);
    const fit = await page.$eval('#btc-tip', (e) => { const b = e.getBoundingClientRect(), f = document.querySelector('#vote-slot').getBoundingClientRect(), i = document.querySelector('#btc-info').getBoundingClientRect(); return { below: e.parentElement.classList.contains('below'), under: b.top >= i.bottom, topIn: b.top >= f.top }; });
    ok(fit.below && fit.under && fit.topIn, `with no room above it the note opens under the "i" (${JSON.stringify(fit)})`);
    await page.context().close();
  }
  // a proposal opened before the step: the six tiers only, and no box
  {
    const now = await env.REGISTRY_KV.get(pk, 'json'); delete now.tier_step;
    await env.REGISTRY_KV.put(pk, JSON.stringify(now));
    const { page } = await open(poor, `#${id}`, { tacitKey: keyOf('gov-page-amount-old'), coins: whale });
    await page.waitForSelector('#tier');
    const tiers = await tiersOf(page), row = await rowOf(page);
    ok(JSON.stringify(tiers) === T([1, 10, 100, 1000, 10000]), `a proposal without the step lists 45,300 TAC the tiers only, and no box (${show(tiers)})`);
    ok(await page.inputValue('#tier') === String(10000n * E8) && await page.$('#own') === null, 'and ≥ 10,000 is the one picked');
    ok(/at least the tier you pick/.test(row) && !/Other amount/.test(row), `its row is as it was (${row})`);
    ok(/clears a tier \(1, 10, 100… TAC\)/.test(await page.$eval('#btc-tip', (e) => e.textContent)) && !/type any whole amount/.test(await page.$eval('#btc-tip', (e) => e.textContent)), 'and its "i" speaks of tiers, not of a typed amount');
    await page.context().close();
  }
}

// ── .wei names beside the proposer and the voters ──
{
  const nid = 'a'.repeat(63) + '7', now = Math.floor(Date.now() / 1000);
  const named = holderOf('gov-names-alice').addr, claimer = holderOf('gov-names-claimer').addr, plain = holderOf('gov-names-plain').addr, owner = holderOf('gov-names-owner').addr;
  weiNames.set(nodeOf('alice.wei'), named); weiReverse.set(named, 'alice.wei');
  weiNames.set(nodeOf('famous.wei'), owner); weiReverse.set(claimer, 'famous.wei');      // a reverse record its name does not point back at
  weiReverse.set(rich.addr, 'rich.wei');
  await env.REGISTRY_KV.put(`gov:p:mainnet:${nid}`, JSON.stringify({ schema: 'tacit-governance-proposal-v1', id: nid, network: 'mainnet', title: 'Names', body: '', choices: ['Yes', 'No', 'Abstain'], category: 'general',
    snapshot_height: TIP, eth_snapshot_block: HEAD - 12, voting_ends_at: now + 86400, quorum: '0', proposer_pubkey: rich.addr, exec_target: '', exec_note: '', choice_rule: 'yes-no-abstain-1', tier_step: '100000000',
    created_at: now - 60, cid: 'bafynames', tally: { totals: ['600000000', '0', '0'], voters: 3, total_weight: '600000000', public_voters: 3, private_voters: 0 }, finalized: false }));
  for (const [i, voter] of [named, claimer, plain].entries()) {
    await env.REGISTRY_KV.put(`gov:v:mainnet:${nid}:eth-${voter}`, JSON.stringify({ proposal_id: nid, network: 'mainnet', kind: 'public', choice: 0, weight: String(BigInt(3 - i) * 100000000n), voter, voted_at: now - 30 }));
  }
  const before = nameBatches;
  const { page, errs, csp } = await open(poor, `#${nid}`);
  await page.waitForSelector('.vrow .wei.has', { timeout: 20e3 });
  await page.waitForSelector('.meta .wei.has', { timeout: 20e3 });
  const who = await text(page, '.meta .kv b');
  ok(/rich\.wei/.test(who) && who.toLowerCase().includes(rich.addr.slice(0, 6)), `the proposer shows their .wei name and keeps the address beside it (${who})`);
  const rows = await page.$$eval('.vrow .vwho', (r) => r.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));      // (listed in the API's order, not this one)
  const rowWith = (t) => rows.find((r) => r.toLowerCase().includes(t)) || '';
  ok(rows.length === 3 && rowWith('alice.wei') && !/0x/.test(rowWith('alice.wei')), `a voter with a name is shown by it (${rowWith('alice.wei')})`);
  ok(rowWith(claimer) && !/\.wei/.test(rowWith(claimer)) && !/famous\.wei/.test(await page.content()), `a name that does not point back at the address is not shown (${rowWith(claimer)})`);
  ok(rowWith(plain) && !/\.wei/.test(rowWith(plain)), `a voter with none keeps the address (${rowWith(plain)})`);
  const asked = nameBatches - before;
  ok(asked >= 2 && asked <= 6, `all of them are read in two batched calls, each asked of two endpoints (${asked} requests)`);
  await page.focus('.vrow .wei.has');
  const open1 = await page.$eval('.vrow .wei.has', (e) => e.innerText.replace(/\s+/g, '').toLowerCase());
  ok(open1.includes(named) && !/alice\.wei/.test(open1), 'a press on a name shows its whole address');
  await shot(page, 'gov-wei-names');
  const kept = nameBatches;
  await page.reload(); await page.waitForSelector('.vrow .wei.has', { timeout: 20e3 }); await page.waitForTimeout(600);
  ok(/alice\.wei/.test(await text(page, '.vrow .wei.has')), 'a reload shows the names it kept');
  ok(nameBatches - kept <= 0, `and asks for none of them again (${nameBatches - kept} requests)`);
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'with names, nothing runs off a phone’s screen');
  await shot(page, 'gov-wei-names-phone');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// ── and on the delegate page: who this wallet delegates to, and who delegates to it ──
{
  const now = Math.floor(Date.now() / 1000), viewer = holderOf('gov-names-viewer'), bob = holderOf('gov-names-bob').addr, nameless = holderOf('gov-names-nameless').addr;
  const alice = holderOf('gov-names-alice').addr;
  weiNames.set(nodeOf('bob.wei'), bob); weiReverse.set(bob, 'bob.wei');
  for (const a of [viewer.addr, bob, nameless]) balances.set(a, 5n * TAC);
  for (const [from, to] of [[viewer.addr, alice], [bob, viewer.addr], [nameless, viewer.addr]]) {
    await env.REGISTRY_KV.put(`gov:d:mainnet:${from}`, JSON.stringify({ history: [{ to, rights: 'vote', at: now - 1000, issued: now - 1000 }] }));
    await env.REGISTRY_KV.put(`gov:dr:mainnet:${to}:${from}`, '1');
  }
  const { page, errs, csp } = await open(viewer, '#delegate');
  await connect(page);
  await page.waitForSelector('#dg-yours .wei.has', { timeout: 20e3 });
  await page.waitForSelector('#app .kv .wei.has', { timeout: 20e3 });
  const mine = await page.$eval('#app .kv b', (e) => e.innerText.replace(/\s+/g, ' ').trim());
  ok(/alice\.wei/.test(mine) && mine.toLowerCase().includes(alice.slice(0, 6)), `your delegate shows their name, with the address beside it (${mine})`);
  const rows = await page.$$eval('#dg-yours .vrow .vwho', (r) => r.map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  ok(rows.length === 2 && rows.some((r) => r === 'bob.wei') && rows.some((r) => r.toLowerCase() === nameless), `a holder delegating to you is shown by name where there is one (${rows.join(' | ')})`);
  ok(/To alice\.wei/.test(await page.$eval('#dg-side', (e) => e.innerText.replace(/\s+/g, ' '))), 'and the side card names the delegate');
  await shot(page, 'gov-wei-delegate');
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off a phone’s screen there either');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}

// ── the list, and a proposal opened from it: how each one came out, a long text cut short, who voted by size, and what is there before the slower reads answer ──
{
  const now = Math.floor(Date.now() / 1000), T = (k) => String(BigInt(Math.round(k * 100)) * 1000000n), voter = (k) => '0x' + (0xf00000 + k).toString(16).padStart(40, '0');
  for (const k of (await env.REGISTRY_KV.list({ prefix: 'gov:p:mainnet:' })).keys) await env.REGISTRY_KV.delete(k.name);
  const put = async (k, title, choices, vs, o = {}) => {
    const pid = (0xf000 + k).toString(16).padStart(64, '0'), sum = vs.reduce((a, x) => a + x, 0), top = vs.indexOf(Math.max(...vs));
    await env.REGISTRY_KV.put(`gov:p:mainnet:${pid}`, JSON.stringify({ schema: 'tacit-governance-proposal-v1', id: pid, network: 'mainnet', title, body: '', choices, category: 'general', snapshot_height: TIP, eth_snapshot_block: HEAD - 12,
      voting_ends_at: now - k * 86400, quorum: '0', proposer_pubkey: rich.addr, exec_target: '', exec_note: '', created_at: now - (k + 3) * 86400, cid: 'bafylist', finalized: true, result_cid: 'bafyresult',
      tally: { totals: vs.map(T), voters: vs.filter(Boolean).length, total_weight: T(sum), public_voters: vs.filter(Boolean).length, private_voters: 0 },
      result: { winner: top, winner_choice: choices[top], winner_weight: T(vs[top]), total_weight: T(sum), quorum: '0', quorum_met: true, passed: true, finalized_at: now - k * 86400 + 60 }, ...o }));
    return pid;
  };
  const ruled = (yes, no) => ({ choice_rule: 'yes-no-abstain-1', result: { winner: 0, winner_choice: 'Yes', winner_weight: T(yes), total_weight: T(yes + no), quorum: '0', quorum_met: true, passed: yes > no, choice_rule: 'yes-no-abstain-1', yes_weight: T(yes), no_weight: T(no), abstain_weight: '0', finalized_at: now } });
  // 14 voters, the one with the least of them this holder
  const amounts = [900, 800, 700, 600, 500, 400, 300, 200, 100, 90, 80, 70, 60, 5], long = await put(1, 'A long one', ['Yes', 'No', 'Abstain'], [4805, 0, 0], { ...ruled(4805, 0), body: Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of what is proposed.`).join('\n'), tally: { totals: [T(4805), '0', '0'], voters: 14, total_weight: T(4805), public_voters: 14, private_voters: 0 } });
  for (const [i, w] of amounts.entries()) {
    const who = i === 13 ? rich.addr : voter(i);
    await env.REGISTRY_KV.put(`gov:v:mainnet:${long}:eth-${who}`, JSON.stringify({ proposal_id: long, network: 'mainnet', kind: 'public', choice: 0, weight: T(w), voter: who, voted_at: now - 86400 - i * 60 }));
  }
  await put(2, 'No won this one before the rule', ['Yes', 'No'], [40, 60]);
  for (let k = 3; k <= 10; k++) await put(k, `Result ${k}`, ['Yes', 'No', 'Abstain'], [60, 30, 0], ruled(60, 30));

  let hold = null, held = 0, broken = false;
  const { page, errs, csp } = await open(rich, '', { before: (p) => p.route(/\/governance\/proposal\/[0-9a-f]{64}\?votes=1/, async (route) => {
    if (broken) { await route.abort(); return; }
    if (hold) { held++; await hold; }
    await route.fallback();
  }) });
  await page.waitForSelector('.prop.done');
  ok(/^No open proposals right now\. ?Start one with 100 TAC$/.test(await text(page, '.blank')), 'with nothing open the page says so, and the results are under it');
  ok(await page.$$eval('.prop.done', (r) => r.length) === 8 && await text(page, '#all') === 'Show all 10', 'the latest eight, and a button for all ten');
  const rowOf = (t) => page.$$eval('.prop.done', (r, x) => { const e = r.find((y) => y.textContent.includes(x)); return e && { text: e.textContent.replace(/\s+/g, ' ').trim(), mark: e.querySelector('.mk').className }; }, t);
  const no = await rowOf('No won this one'), yes = await rowOf('Result 3');
  ok(/Did not pass ·/.test(no.text) && /No · 60%/.test(no.text) && no.mark === 'mk no', `one that No won did not pass, though its record says "passed" (${no.text})`);
  ok(/Passed ·/.test(yes.text) && /Yes · 66\.6%/.test(yes.text) && yes.mark === 'mk yes', `and one that Yes won did (${yes.text})`);
  ok(/^32 votes cast, up to 4,805 TAC on one proposal$/.test(await text(page, '.tot')), `the results are summed up in a line (${await text(page, '.tot')})`);
  await page.click('#all');
  ok(await page.$$eval('.prop.done', (r) => r.length) === 10 && !(await page.$('#all')), 'the button shows the rest');
  await shot(page, 'gov-results');

  // opened from the list: the title, how it came out and the text are there before who voted has been read
  await page.setViewportSize({ width: 1280, height: 560 });
  await page.evaluate(() => scrollTo(0, 180)); await page.waitForTimeout(100);
  let go; hold = new Promise((r) => { go = r; });
  await page.evaluate((h) => { location.hash = h; }, long);
  await page.waitForFunction(() => /A long one/.test(document.querySelector('.ptitle')?.textContent || ''), null, { timeout: 5e3 });
  const first = await page.evaluate(() => ({ out: document.querySelector('#outcome')?.textContent || '', body: /Line 1 of/.test(document.querySelector('#body')?.textContent || ''), rows: document.querySelectorAll('.vrow').length, held: document.querySelectorAll('#feed-slot .skel').length, whole: [...document.querySelectorAll('.res .track i')].map((i) => i.className).join(','), y: scrollY }));
  ok(held === 1 && /^Passed: Yes\. Yes 4,805 TAC\. ?(Final|$)/.test(first.out) && await page.$('#lane-b') === null && first.body && first.rows === 0 && first.held > 0 && first.y === 0, `a proposal opens from what the list has, while who voted is still being read (${JSON.stringify(first)})`);
  ok(/^w(,w)*$/.test(first.whole), 'its bars are one length until each chain’s share is known');
  hold = null; go();
  await page.waitForSelector('.vrow');
  ok(await page.$$eval('.res .track', (t) => t[0].querySelector('i.e')?.style.width) === '100%' && /Ethereum 4,805 TAC · 14 votes/.test(await text(page, '#lane-e')), 'then the bars are split by chain');
  ok(await page.$eval('#body', (e) => e.classList.contains('clip') && e.clientHeight <= 380) && await page.isVisible('#more'), 'a long text is cut short, with a button');
  await page.click('#more');
  ok(await page.$eval('#body', (e) => !e.classList.contains('clip') && e.clientHeight > 1000) && !(await page.$('#more')), 'that opens it');
  let votes = await page.$$eval('.vrow', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(votes.length === 10 && /900/.test(votes[0]) && /800/.test(votes[1]), `the largest votes come first, ten of them (${votes.slice(0, 2).join(' | ')})`);
  await connect(page);
  await page.waitForSelector('.vrow.mine');
  votes = await page.$$eval('.vrow', (r) => r.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  ok(votes.length === 10 && /you/.test(votes[0]) && /Yes ?5/.test(votes[0]) && /900/.test(votes[1]), `with the wallet connected its own vote is at the top (${votes[0]})`);
  await page.click('#votes-all');
  ok(await page.$$eval('.vrow', (r) => r.length) === 14 && !(await page.$('#votes-all')), 'and a button shows all fourteen');
  await shot(page, 'gov-long');
  await page.goBack(); await page.waitForSelector('.prop.done');
  ok(Math.abs(await page.evaluate(() => scrollY) - 180) < 3 && await page.$$eval('.prop.done', (r) => r.length) === 10, 'going back finds the list where it was left, with all of it still shown');

  // who voted cannot be read: the proposal stays, and says so with a way to ask again
  broken = true;
  const other = (0xf004).toString(16).padStart(64, '0');
  await page.evaluate((h) => { location.hash = h; }, other);
  await page.waitForSelector('#votes-retry');
  ok(await text(page, '.ptitle') === 'Result 4' && /Could not load who voted\./.test(await text(page, '#feed-slot')), 'when who voted cannot be read the proposal is still there, and says it');
  broken = false;
  await env.REGISTRY_KV.put(`gov:v:mainnet:${other}:eth-${voter(1)}`, JSON.stringify({ proposal_id: other, network: 'mainnet', kind: 'public', choice: 0, weight: T(60), voter: voter(1), voted_at: now - 86400 }));
  await page.click('#votes-retry');
  await page.waitForSelector('.vrow');
  ok(true, 'and asking again brings it');
  await page.setViewportSize({ width: 320, height: 700 });
  for (const h of ['', long, 'new', 'delegate']) {
    await page.evaluate((x) => { location.hash = x; }, h); await page.waitForTimeout(250);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `nothing runs off a 320px screen (#${(h || 'list').slice(0, 8)})`);
  }
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await page.context().close();
}
// the connected account's own face, drawn beside its vote: its picture is not asked for in the open, however late the wallet button's own code comes (here the road its own reads go by is shut)
{
  const asked = [], { page, errs } = await open(rich, `#${id}`, { before: async (p) => {
    p.on('request', (r) => { if (/\/profile\/pfps/.test(r.url())) asked.push(r.url().toLowerCase()); });
    await p.route(/\/pfp-ui\.js(\?|$)/, async (route) => { await new Promise((r) => setTimeout(r, 700)); await route.continue().catch(() => {}); });
  } });
  await connect(page);
  const own = `img[data-pfp="${rich.addr.toLowerCase()}" i]`;
  ok(await page.waitForSelector(`#side ${own}, #app ${own}`, { state: 'attached', timeout: 10e3 }).then(() => true, () => false), 'the page draws the connected account beside its vote');
  await page.waitForTimeout(1200);
  ok(!asked.some((u) => u.includes(rich.addr.toLowerCase())), `and does not ask for its picture in the open (${asked.length} asked: ${asked.join(' ').slice(0, 160)})`);
  ok(errs.length === 0, `no script errors (${errs.join(' | ')})`);
  await page.context().close();
}
// a way in pressed before the page's script has come is answered when it does; until then the page has its shape
{
  let was = null;
  const { page, errs } = await open(rich, '', { slowScript: 1500, early: async (p) => {
    await p.waitForSelector('#side-connect');
    was = await p.evaluate(() => ({ list: document.querySelectorAll('#app .skel').length, way: document.querySelector('#side-tacit')?.textContent, ready: !document.querySelector('#wallet-chip')?.hidden }));
    await p.click('#side-connect');
  } });
  ok(was && !was.ready && was.list > 3 && was.way === 'Open', `the two cards are on the page before its script (${JSON.stringify(was)})`);
  await page.waitForSelector('#side-connect', { state: 'detached', timeout: 10e3 });
  ok(await page.evaluate(() => location.hash) === '' && !(await page.$('.bsheet')), 'a press on Connect made before then connects the one wallet here once it has come, and the address is clean again');
  await page.waitForSelector('.prop.done');
  ok(errs.length === 0, `no script errors (${errs.join(' | ')})`);
  await page.context().close();
}

await b.close(); dapp.close(); api.close();
console.log(`\n${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
