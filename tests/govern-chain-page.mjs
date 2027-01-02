#!/usr/bin/env node
// The Tacit chain row of dapp/govern/ in a real browser, under the page's own CSP. The page and its modules are the real files; what stands in: the chain
// module the page loads on demand (dapp/govern/chain.js: what the notes count for, and the proofs), the API's chain routes (the snapshot and the vote),
// and the Tacit wallet (a key held in the tab, tacit.js replaced). The proofs and the notes are tests/gov-chain-wallet.test.mjs's; the API's checks are
// the worker suite's. Here: the page's own wiring.
//   checks: no chain row and no chain code without chain_vote; the row reads, shows what it counts, is pre-checked and highlighted; the ballot (proof
//   progress, the POST's exact shape, one `issued` for the whole ballot, a tier cap); the vote shows in the results, the third lane and the vote list;
//   every plain error line; the other sources untouched when the chain code cannot load; a stale ballot; a phone width in dark.
//   Opening a proposal from a wallet under the floor with chain TAC making up the rest: what the form says, what is proved and signed, what is posted.
//
//   PLAYWRIGHT=/Users/z/tacit/node_modules/playwright-core node tests/govern-chain-page.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import * as secp from '@noble/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { keccak_256 } from '@noble/hashes/sha3';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';
import { govChainProposeId } from '../worker/src/gov-chain.js';
import { govEthProposeMessage } from '../worker/src/governance.js';
import { concatBytes } from '@noble/hashes/utils';
import { TAC as TAC_TOKEN } from '../dapp/trade/farm-read.js';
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

// ── the worker (proposals live in its store; the chain routes are stood in below) ──
globalThis.caches = createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;
const driver = createMemDriver();
const env = buildEnv(driver);
env.GOV_TAC_ERC20_MAINNET = TAC_TOKEN.toLowerCase();
const api = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
await new Promise((r) => api.listen(0, r));
const API = `http://127.0.0.1:${api.address().port}`;
const realFetch = globalThis.fetch;
const HEAD = 0x123456, TAC = 10n ** 8n;
// what the live chain contract answers for CHAIN() and TAC_ASSET(): the real chain code takes them from its own table (KNOWN_CHAINS in tacit-chain-client.js) and asks for no other chain's
const CHAIN_ID = '0x9f37b5d63a21e8f8d4fb57cfee82681877fd344b61a5bedf6c5f19d1fb396f9d', TAC_ID = '0x18449ee50d1514fd1f8124bacf8e4ac738d73a44ea66508422a3fca21b276a11';
const selOf = (sig) => bytesToHex(keccak_256(new TextEncoder().encode(sig)).slice(0, 4));
const ethAnswer = (body) => {
  const one = (q) => {
    if (q.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: q.id, result: '0x' + HEAD.toString(16) };
    if (q.method === 'eth_chainId') return { jsonrpc: '2.0', id: q.id, result: '0x1' };
    if (q.method === 'eth_call') {
      const data = String(q.params?.[0]?.data || '');
      if (data === '0x' + selOf('CHAIN()')) return { jsonrpc: '2.0', id: q.id, result: CHAIN_ID };
      if (data === '0x' + selOf('TAC_ASSET()')) return { jsonrpc: '2.0', id: q.id, result: TAC_ID };
    }
    return { jsonrpc: '2.0', id: q.id, result: '0x' + '0'.repeat(64) };
  };
  return JSON.stringify(Array.isArray(body) ? body.map(one) : one(body));
};

const now = () => Math.floor(Date.now() / 1000);
const hexId = (seed) => bytesToHex(sha256(new TextEncoder().encode(seed)));
const mkProposal = async (seed, title) => {
  const id = hexId(seed);
  await env.REGISTRY_KV.put(`gov:p:mainnet:${id}`, JSON.stringify({
    schema: 'tacit-governance-proposal-v1', id, network: 'mainnet', title, body: 'Holders say.', choices: ['Yes', 'No'], category: 'general',
    proposer_pubkey: '0x' + '11'.repeat(20), snapshot_height: 925000, eth_snapshot_block: HEAD - 12, snapshot_leaf_count: null,
    created_at: now() - 60, voting_ends_at: now() + 3 * 86400, quorum: '0', cid: null, exec_target: '', exec_note: '', proposer_tier: null,
    tally: { totals: ['0', '0'], voters: 0, total_weight: '0', public_voters: 0, private_voters: 0, delegated_weight: '0' }, finalized: false,
  }));
  return id;
};
const plainId = await mkProposal('chain-page-plain', 'A proposal that takes no chain votes');
const chainId = await mkProposal('chain-page-chain', 'Should the reserve fund a grant?');
const chainIds = new Set([chainId]);

// ── the stood-in chain side, steered by the test ──
const SNAP = { eth_block: HEAD - 12, height: 1700, note_root: '0x' + 'ab'.repeat(32), leaves: 4306, nullifiers: 2145, pool: '52458411551843', shares: '51572950353496', chain: CHAIN_ID, asset: TAC_ID };
const PLAN = { eligible: 3, worthUnits: String(130n * TAC), proofs: [{ tier: String(100n * TAC), notes: 2 }, { tier: String(10n * TAC), notes: 1 }], weight: String(110n * TAC), usedNotes: 3, leftUnits: '0', nullifiers: ['0x' + '01'.repeat(32), '0x' + '02'.repeat(32), '0x' + '03'.repeat(32)] };
const ctl = {
  worth: String(130n * TAC), pq: null, plan: { ...PLAN }, planErr: null, readErr: null, proveErr: null,
  chainRoute: [],                 // answers the next /chain calls in turn: { status, body }; empty: the snapshot
  voteAnswer: null,               // the next vote POST's { status, body }
  gate: null,                     // a promise the proving waits on, to look at the progress line
  loads: 0, opened: [], proves: [], plans: 0, posts: [], chainCalls: 0, aborted: false, evil: [], emptySnap: false,
  votes: [],                      // the chain votes the API shows
};
const planJson = (o) => JSON.parse(JSON.stringify(o));
const chainModule = `
const B = (x) => BigInt(x);
const call = (name, arg) => window[name](arg === undefined ? '' : JSON.stringify(arg, (_, v) => (typeof v === 'bigint' ? 'n' + v : v)));
export function openChain({ priv, rpc }) {
  call('__chainOpen', { priv: Array.from(priv, (x) => x.toString(16).padStart(2, '0')).join(''), rpc: typeof rpc });
  return {
    async read() { const r = JSON.parse(await call('__chainRead')); if (r.error) throw new Error(r.error); return { worth: B(r.worth), pq: r.pq }; },
    async plan(snapshot, o) { const r = JSON.parse(await call('__chainPlan', { snapshot, o })); if (r.error) throw Object.assign(new Error(r.error), { code: r.code }); return { eligible: r.eligible, worthUnits: B(r.worthUnits), proofs: r.proofs.map((p) => ({ tier: B(p.tier), notes: p.notes })), weight: B(r.weight), usedNotes: r.usedNotes, leftUnits: B(r.leftUnits), nullifiers: r.nullifiers }; },
    async openPlan(o) { const r = JSON.parse(await call('__openPlan', o)); return { ...r, weight: B(r.weight), maxTier: r.maxTier ? B(r.maxTier) : null, proofs: r.proofs.map((p) => ({ tier: B(p.tier), notes: p.notes })) }; },
    async openProve(o) { const { onProgress, ...rest } = o; const answer = call('__openProve', rest); onProgress && onProgress({ proof: 1, of: 1, phase: 'start' }); return JSON.parse(await answer).proofs; },
    async prove(o) {
      const { onProgress, ...rest } = o;
      const answer = call('__chainProve', rest);
      const total = rest.maxTier ? 1 : JSON.parse(await call('__chainCount')).n;
      for (let i = 1; i <= total; i++) onProgress && onProgress({ proof: i, of: total, phase: 'start' });
      const r = JSON.parse(await answer);
      if (r.error) throw Object.assign(new Error(r.error), { code: r.code });
      return r.proofs;
    },
    close() {},
  };
}`;
const tacitStandIn = `export const wallet = { priv: null, pub: null, mode: null };
export function invalidateHoldingsCache() {}
export function governanceApi() { return { readTacBalance: async () => 0n, tacCoins: () => ({ coins: 0, maxCoins: 8, total: 0n, provable: 0n }), votePrivate: async () => { throw new Error('no'); }, createProposal: async () => { throw new Error('no'); } }; }`;

const tacitPriv = bytesToHex(sha256(new TextEncoder().encode('gov-chain-page-tacit-key')));
const tacitPub = bytesToHex(secp.getPublicKey(tacitPriv, true));
const tacitKey = { mode: 'passkey', priv: tacitPriv, pubHex: tacitPub, label: 'Tacit', credentialId: 'test' };

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };
const b = await chromium.launch({ channel: 'chromium-headless-shell' });
const leaderHits = [];
async function open(hash, { viewport = { width: 1280, height: 900 }, scheme = 'light', tacit = true, failChain = false, chainVote = true, realChain = false, devOverride = false } = {}) {
  Object.assign(ctl, { opened: [], proves: [], plans: 0, posts: [], chainCalls: 0, loads: 0, evil: [] });
  const ctx = await b.newContext({ viewport, colorScheme: scheme });
  const page = await ctx.newPage(); await direct(ctx);
  const errs = [], csp = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('console', (m) => { const t = m.text(); if (/Content Security Policy|Refused to/i.test(t)) csp.push(t.slice(0, 200)); if (process.env.DEBUG) console.log('  console:', t.slice(0, 200)); });
  page.on('request', (r) => { if (/\/govern\/chain\.js/.test(r.url())) ctl.loads++; });
  page.on('requestfailed', (r) => { if (process.env.DEBUG) console.log('  failed:', r.url().slice(0, 120), r.failure()?.errorText); });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  // everything that is not this test's server: the API goes to the real worker; Ethereum reads are answered
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const q = route.request(), body = q.postData() || '';
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (/^https:\/\/tacit-chain-leader\.onrender\.com\//.test(q.url())) {    // a chain with no notes at all
      leaderHits.push(q.url());
      const u = new URL(q.url()), send = (o) => route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(o) });
      if (u.pathname === '/state') return send({ leaves: 0, noteRoot: '0x' + '00'.repeat(32), nullifiers: 0, height: 0 });
      if (u.pathname === '/notes') return send({ from: 0, next: 0, total: 0, leaves: [], memos: [] });
      if (u.pathname === '/nullifiers') return send({ from: 0, next: 0, total: 0, nullifiers: [] });
      return route.fulfill({ status: 404, contentType: 'application/json', headers: cors, body: '{}' });
    }
    if (/^https:\/\/api\.tacit\.finance\//.test(q.url())) {
      const u = new URL(q.url());
      const r = await realFetch(`${API}${u.pathname}${u.search}`, { method: q.method(), headers: { 'content-type': 'application/json' }, body: body || undefined });
      let text = await r.text();
      // the proposal views say they take chain votes; the chain votes the API holds are added to the vote list and the tally
      const m = u.pathname.match(/^\/governance\/proposal\/([0-9a-f]{64})$/);
      if (m && q.method() === 'GET' && r.ok) {
        const j = JSON.parse(text), p = j.proposal;
        if (chainVote && chainIds.has(p.id)) p.chain_vote = true;
        if (chainIds.has(p.id) && ctl.votes.length) {
          for (const v of ctl.votes) { p.tally.totals[v.choice] = String(BigInt(p.tally.totals[v.choice]) + BigInt(v.weight)); p.tally.total_weight = String(BigInt(p.tally.total_weight) + BigInt(v.weight)); }
          p.tally.chain_voters = ctl.votes.length; p.tally.voters = ctl.votes.length;
          if (p.votes) p.votes = [...ctl.votes, ...p.votes];
        }
        text = JSON.stringify(j);
      }
      if (u.pathname === '/governance/proposals' && r.ok) {
        const j = JSON.parse(text);
        for (const p of j.proposals) if (chainIds.has(p.id)) {
          if (chainVote) p.chain_vote = true;
          if (ctl.votes.length) { p.tally.chain_voters = ctl.votes.length; p.tally.total_weight = ctl.votes.reduce((a, v) => a + BigInt(v.weight), 0n).toString(); p.tally.totals[ctl.votes[0].choice] = p.tally.total_weight; }
        }
        text = JSON.stringify(j);
      }
      return route.fulfill({ status: r.status, contentType: 'application/json', headers: cors, body: text });
    }
    if (q.method() === 'POST' && /"method":"eth_/.test(body)) return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: ethAnswer(JSON.parse(body)) });
    return route.abort();
  });
  // the chain routes the worker on main does not have yet (registered after the generic one, so they are asked first)
  await page.route(/^https:\/\/api\.tacit\.finance\/governance\/proposal\/[0-9a-f]{64}\/(chain|vote)/, async (route) => {
    const q = route.request(), u = new URL(q.url());
    if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const send = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });
    if (u.pathname.endsWith('/chain')) {
      ctl.chainCalls++;
      const next = ctl.chainRoute.shift();
      return next ? send(next.status, next.body) : send(200, { ok: true, snapshot: ctl.emptySnap ? { ...SNAP, leaves: 0, nullifiers: 0 } : SNAP, tiers: [] });
    }
    const body = JSON.parse(q.postData() || '{}');
    ctl.posts.push({ path: u.pathname, body });
    if (body.kind !== 'private-chain') return send(400, { error: 'unexpected' });
    const a = ctl.voteAnswer; ctl.voteAnswer = null;
    if (a) return send(a.status, a.body);
    const weight = body.proofs.reduce((t, p) => t + BigInt(p.tier), 0n);
    ctl.votes = [{ kind: 'private-chain', voter: 'note-' + hexId('v').slice(0, 16), choice: body.choice, weight: String(weight), tier: String(body.proofs[0].tier), nfs: PLAN.nullifiers, voted_at: now(), revote: false, proofs_n: body.proofs.length }];
    return send(200, { ok: true, weight: String(weight), tier: String(body.proofs[0].tier), revote: false, chain: { proofs: body.proofs.length, notes: 3 } });
  });
  if (realChain) { /* the page's own chain.js and the chain stack behind it */ }
  else if (failChain) await page.route(/\/govern\/chain\.js(\?|$)/, (route) => route.abort());
  else await page.route(/\/govern\/chain\.js(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: chainModule }));
  await page.exposeFunction('__chainOpen', (s) => { ctl.opened.push(JSON.parse(s)); });
  await page.exposeFunction('__chainRead', async () => JSON.stringify(ctl.readErr ? { error: ctl.readErr } : { worth: ctl.worth, pq: ctl.pq }));
  await page.exposeFunction('__chainPlan', async (s) => { ctl.plans++; return JSON.stringify(ctl.planErr ? ctl.planErr : planJson(ctl.plan)); });
  await page.exposeFunction('__chainCount', async () => JSON.stringify({ n: ctl.plan.proofs.length }));
  await page.exposeFunction('__chainProve', async (s) => {
    const o = JSON.parse(s.replace(/"n(\d+)"/g, '"$1"'));
    ctl.proves.push(o);
    if (ctl.gate) await ctl.gate;
    if (ctl.proveErr) return JSON.stringify(ctl.proveErr);
    const cap = o.maxTier ? BigInt(o.maxTier) : null;
    const proofs = (cap ? [{ tier: String(cap) }] : ctl.plan.proofs).map((p, i) => ({ tier: String(p.tier), proof: '0x' + 'aa'.repeat(2080), publics: Array.from({ length: 12 }, (_, k) => String(k + i)), exit: { v: '123', r: '456' } }));
    return JSON.stringify({ proofs });
  });
  if (devOverride) {
    page.on('request', (r) => { if (/evil\.example/.test(r.url())) ctl.evil.push(r.url()); });
    await page.addInitScript(() => localStorage.setItem('tacit-chain-dev', JSON.stringify({ blocks: '0x' + '11'.repeat(20), leader: 'https://evil.example' })));
  }
  if (tacit) {
    await page.route(/\/tacit\.js(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: tacitStandIn }));
    await page.addInitScript((k) => sessionStorage.setItem('tacit-tab-key-v1', JSON.stringify({ ...k, at: Date.now() })), tacitKey);
  }
  await page.goto(`${BASE}/govern/${hash ? '#' + hash : ''}`, { waitUntil: 'domcontentloaded' });
  try { await page.waitForSelector('#side .eyebrow', { timeout: 15e3 }); } catch (e) { throw new Error(`the page did not render: ${errs.concat(csp).join(' | ') || e.message}`); }
  return { page, errs, csp, ctx };
}
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => null);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };
const T0 = Date.now();
const reset = () => { ctl.emptySnap = false; ctl.worth = String(130n * TAC); ctl.pq = null; ctl.plan = { ...PLAN, proofs: PLAN.proofs.map((p) => ({ ...p })) }; ctl.planErr = null; ctl.readErr = null; ctl.proveErr = null; ctl.chainRoute = []; ctl.voteAnswer = null; ctl.gate = null; ctl.votes = []; };

// 1. a proposal that takes no chain votes: no chain row, no chain code, even with a Tacit wallet open
{
  reset();
  const { page, errs, csp, ctx } = await open(plainId);
  await page.waitForSelector('#ballot');
  await page.waitForTimeout(600);
  ok(await page.$('#src-chain') === null, 'without chain_vote the ballot has no Tacit chain row');
  ok((await page.$$('.srcs .src')).length === 2, 'and the two sources it always had');
  ok(ctl.loads === 0 && ctl.opened.length === 0 && ctl.chainCalls === 0, 'the chain code is not even loaded, and the chain route is not asked');
  ok(await page.$('#lane-c') === null && await page.$('.track i.c') === null, 'and the results show no third lane');
  ok(!/Tacit chain\s*[0-9—R]/.test(await text(page, '#side')) && (await page.$$('#side .acct')).length === 2, 'and the side card keeps its two accounts: the Tacit chain is not read');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await ctx.close();
}

// 2. the row on a proposal that takes chain votes
{
  reset();
  const { page, errs, csp, ctx } = await open(chainId);
  await page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  ok(ctl.loads >= 1 && ctl.opened.length === 1, 'the chain code loads once the Tacit wallet is open on a proposal that takes chain votes');
  ok(ctl.opened[0].priv === tacitPriv, 'and is handed this tab\'s Tacit key, which stays on the page');
  const row = await text(page, '#src-chain');
  ok(/Tacit chain/.test(row) && /Your Tacit chain TAC/.test(row), 'the row is named');
  ok(/Counts as at least 110 TAC from 3 notes held at block 1193034\./.test(row), 'it says what it counts: at least 110 TAC from 3 notes, at the snapshot block');
  ok(/Nothing is spent or moved\./.test(row) && /2 proofs, up to a minute each on this page\./.test(row), 'that nothing is spent or moved, and how many proofs it takes and how long each may');
  ok(/The amount stays private\. Your choice, the tier and a code for each note used \(its nullifier\) are public\./.test(row), 'and what the vote shows and what it does not');
  ok(!/secret|confidential|anonymous/i.test(row), 'without calling the ballot secret or confidential');
  ok(await page.isChecked('#src-chain input'), 'it is pre-checked');
  ok(await page.$eval('#src-chain', (e) => e.classList.contains('hot') && e.classList.contains('on')), 'and highlighted');
  ok((await page.$$eval('#ctier option', (o) => o.map((x) => x.textContent))).join('|') === 'All, ≥ 110|≥ 100|≥ 10|≥ 1', 'its tier menu offers all of it, then the single-proof tiers it reaches');
  ok(await text(page, '#vote') === 'Vote from the Tacit chain' && !(await page.isDisabled('#vote')), 'the button names the source and is ready');
  const side = await text(page, '#side');
  ok((await page.$$('#side .acct')).length === 3 && /Tacit chain ?130 TAC/.test(side), 'the side card shows the 130 TAC the wallet holds on the chain, as a third account');
  ok(await page.$('#lane-c') === null && await page.$('.track i.c') !== null, 'the results carry a third lane, named once it has a vote');
  await shot(page, 'gov-chain-row');
  await page.uncheck('#src-chain input');
  ok(await text(page, '#vote') === 'Nothing to vote with' && await page.isDisabled('#vote'), 'unchecked, there is nothing to vote with');
  await page.check('#src-chain input');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await ctx.close();
}

// 3. the ballot: progress, the POST, one `issued`, then the vote in the results
{
  reset();
  const { page, errs, csp, ctx } = await open(chainId);
  await page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  let release; ctl.gate = new Promise((r) => { release = r; });
  await page.check('input[name="c"][value="1"]');
  const before = now();
  await page.click('#vote');
  await page.waitForSelector('#step-chain');
  ok(/^Proving [12] of 2… up to a minute each on this page\. Keep it open\.$/.test(await text(page, '#step-chain')), 'while it proves the row says which proof of how many, and that it takes up to a minute each');
  ok(await page.isDisabled('#vote') && /Voting…/.test(await text(page, '#vote')), 'and the button waits');
  release();
  await page.waitForSelector('#step-chain.ok', { timeout: 15e3 });
  ok(/Voted at 110 TAC\./.test(await text(page, '#step-chain')), 'then says it voted at 110 TAC');
  ok(ctl.posts.length === 1 && ctl.posts[0].path.endsWith(`/${chainId}/vote`), 'one vote was posted, to this proposal');
  const body = ctl.posts[0].body;
  ok(Object.keys(body).sort().join() === 'choice,issued,kind,proofs' && body.kind === 'private-chain' && body.choice === 1, 'its body is { kind, choice, issued, proofs } and nothing else');
  ok(body.proofs.length === 2 && body.proofs.every((p) => Object.keys(p).sort().join() === 'exit,proof,publics,tier' && p.publics.length === 12 && Object.keys(p.exit).sort().join() === 'r,v'), 'each proof is { tier, proof, publics, exit: { v, r } }');
  ok(body.proofs.map((p) => p.tier).join() === String(100n * TAC) + ',' + String(10n * TAC), 'with the tiers the plan gave');
  ok(Number.isInteger(body.issued) && body.issued >= before - 2 && body.issued <= now() + 2, 'issued is the time the ballot began');
  ok(ctl.proves.length === 1 && ctl.proves[0].issued === body.issued && ctl.proves[0].choice === 1 && ctl.proves[0].proposalId === chainId && ctl.proves[0].snapshot.note_root === SNAP.note_root, 'the same issued went to the prover, with the proposal id, the choice and the snapshot');
  ok(!JSON.stringify(body).includes(tacitPriv) && !JSON.stringify(ctl.posts).includes(tacitPub), 'the POST carries no key');
  await page.waitForFunction(() => /Voted No at 110 TAC/.test(document.querySelector('#src-chain')?.textContent || ''), null, { timeout: 15e3 });
  ok(true, 'the row then shows the vote: Voted No at 110 TAC');
  ok(await text(page, '#vote') === 'Change vote from the Tacit chain', 'and offers to change it');
  ok(await page.$eval('#src-chain', (e) => !e.classList.contains('hot')), 'the highlight is for the row that has not voted');
  ok(/Tacit chain 110 TAC · 1/.test(await text(page, '#lane-c')), 'the third lane counts 110 TAC from 1 voter');
  ok(await page.$$eval('.track i.c', (e) => e.some((x) => parseFloat(x.style.width) > 0)), 'and its bar is drawn');
  const row = await text(page, '.vrow');
  ok(/Tacit chain/.test(row) && /note [0-9a-f]{8}…/.test(row) && /≥ 110/.test(row) && /No/.test(row), 'the vote list names the lane, the note, the choice and ≥ 110');
  await shot(page, 'gov-chain-voted');
  // changing it sends the whole ballot again, with a later time
  await new Promise((r) => setTimeout(r, 1100));
  ctl.voteAnswer = null;
  await page.check('input[name="c"][value="0"]');
  await page.click('#vote');
  await page.waitForFunction(() => /Voted at 110 TAC/.test(document.querySelector('#step-chain')?.textContent || ''), null, { timeout: 15e3 });
  ok(ctl.posts.length === 2 && ctl.posts[1].body.choice === 0 && ctl.posts[1].body.proofs.length === 2 && ctl.posts[1].body.issued > ctl.posts[0].body.issued, 'changing the vote sends every proof again, with a later issued');
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
  await ctx.close();
}

// 4. the list counts the third lane
{
  reset();
  ctl.votes = [{ kind: 'private-chain', voter: 'note-' + hexId('v').slice(0, 16), choice: 0, weight: String(110n * TAC), tier: String(100n * TAC), nfs: PLAN.nullifiers, voted_at: now(), revote: false, proofs_n: 2 }];
  const { page, ctx } = await open('');
  await page.waitForSelector('.prop');
  const rows = await page.$$eval('.prop', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ')));
  ok(rows.some((r) => /Should the reserve fund a grant\?/.test(r) && /1 Tacit chain/.test(r)), 'the list shows a proposal\'s Tacit chain voters');
  ok(rows.some((r) => /A proposal that takes no chain votes/.test(r) && !/Tacit chain/.test(r)), 'and nothing extra on one with none');
  await page.waitForFunction(() => /Tacit chain ?130 TAC/.test(document.querySelector('#side')?.textContent || ''), null, { timeout: 15e3 });
  ok(ctl.opened.length === 1 && ctl.plans === 0, 'with an open proposal that takes chain votes, the list reads what the Tacit wallet holds (a balance, no snapshot)');
  await ctx.close();
}

// 5. a tier cap: one proof, at most that tier
{
  reset();
  const { page, ctx } = await open(chainId);
  await page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  await page.selectOption('#ctier', String(10n * TAC));
  ok(/Counts as at least 10 TAC from 1 note held at block/.test(await text(page, '#src-chain')) && /One proof, up to a minute/.test(await text(page, '#src-chain')), 'a cap of 10 TAC says one proof of one note, at least 10 TAC');
  await page.check('input[name="c"][value="0"]');
  await page.click('#vote');
  await page.waitForFunction(() => /Voted at 10 TAC/.test(document.querySelector('#step-chain')?.textContent || ''), null, { timeout: 15e3 });
  const last = ctl.posts[ctl.posts.length - 1].body;
  ok(last.proofs.length === 1 && last.proofs[0].tier === String(10n * TAC) && ctl.proves[0].maxTier === String(10n * TAC), 'one proof at 10 TAC, and the prover was told the cap');
  await ctx.close();
}

// 6. every line the row can say
const rowAfter = async (setup, hash = chainId, o = {}) => {
  reset(); setup();
  const r = await open(hash, o);
  await r.page.waitForFunction(() => { const t = document.querySelector('#src-chain')?.textContent || ''; return t && !/Reading your Tacit chain notes|Checking which of your notes|still reading the chain/.test(t); }, null, { timeout: 15e3 }).catch(() => {});
  return r;
};
{
  let r = await rowAfter(() => { ctl.plan = { ...PLAN, eligible: 0, worthUnits: '0', proofs: [], weight: '0', usedNotes: 0, nullifiers: [] }; });
  ok(/Your Tacit chain TAC arrived after this proposal opened \(block 1193034\), so it has no vote here\./.test(await text(r.page, '#src-chain')), 'TAC that arrived after the snapshot: says it has no vote here');
  ok(!(await r.page.isChecked('#src-chain input')) && await r.page.isDisabled('#src-chain input') && await r.page.isDisabled('#vote') && /Nothing to vote with/.test(await text(r.page, '#vote')), 'the row is off and there is nothing to vote with');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.worth = '0'; ctl.plan = { ...PLAN, eligible: 0, worthUnits: '0', proofs: [], weight: '0', usedNotes: 0, nullifiers: [] }; });
  ok(/You hold no TAC on the Tacit chain at block 1193034\./.test(await text(r.page, '#src-chain')), 'a wallet with none: says so');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.plan = { ...PLAN, eligible: 2, worthUnits: String(TAC / 2n), proofs: [], weight: '0', usedNotes: 0 }; });
  ok(/hold under the 1 TAC a vote needs at block/.test(await text(r.page, '#src-chain')), 'notes under 1 TAC: says so');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.pq = { on: true, elsewhere: true }; });
  ok(/Your PQ ID’s notes are on another device, so this one cannot count them\./.test(await text(r.page, '#src-chain')) && /Counts as at least 110/.test(await text(r.page, '#src-chain')), 'a PQ ID whose notes are on another device: says so beside what it can count');
  ok(/PQ ID’s notes are on another device/.test(await text(r.page, '#side')), 'and the side card does too');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.plan = { ...PLAN, eligible: 12, worthUnits: String(500n * TAC), proofs: [{ tier: String(100n * TAC), notes: 2 }], weight: String(100n * TAC), usedNotes: 2, leftUnits: String(300n * TAC) }; });
  ok(/10 more notes \(300 TAC\) are not covered: a vote combines at most 8; merge your notes on the chain page to count them\./.test(await text(r.page, '#src-chain')), 'notes a vote cannot combine: says how many are left out and to merge them on the chain page');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.chainRoute = [{ status: 503, body: { error: 'the API is still reading the chain', preparing: true, retry_after: 1 } }]; });
  ok(ctl.chainCalls >= 2 && /Counts as at least 110 TAC/.test(await text(r.page, '#src-chain')), 'an API still reading the chain is asked again after its retry_after, and then answers');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.chainRoute = [{ status: 409, body: { error: 'no Ethereum snapshot' } }]; });
  ok(/Tacit chain TAC cannot vote on this proposal\./.test(await text(r.page, '#src-chain')) && await r.page.$('#c-retry') !== null, 'a proposal the API cannot take chain votes on: says so, with a Retry');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.planErr = { error: 'x', code: 'gov-leader-behind' }; });
  ok(/The chain could not be read just now\. Try again in a minute\./.test(await text(r.page, '#src-chain')), 'a leader that has not caught up: asks to try again');
  ctl.planErr = null;
  await r.page.click('#c-retry');
  await r.page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  ok(/Counts as at least 110 TAC/.test(await text(r.page, '#src-chain')), 'and Retry reads again');
  await r.ctx.close();

  r = await rowAfter(() => { ctl.readErr = 'boom'; });
  ok(/Could not read your Tacit chain TAC\. Try again in a moment\./.test(await text(r.page, '#src-chain')) && await r.page.$('#c-retry') !== null, 'a read that fails: says so, with a Retry');
  await r.ctx.close();

  // the vote itself refused
  for (const [answer, want, name] of [
    [{ status: 403, body: { error: 'a note was spent by the snapshot' } }, /sees one of these notes as spent when the proposal opened/, 'a note spent by the snapshot'],
    [{ status: 409, body: { error: 'a newer vote from these notes is recorded' } }, /A newer vote from these notes is already recorded/, 'a newer vote'],
    [{ status: 503, body: { error: 'the API is still reading the chain' } }, /still reading the chain\. Try again in a minute/, 'an API still reading'],
    [{ status: 400, body: { error: 'the ballot time is too far from now (ten minutes)' } }, /took too long to make\. Vote again/, 'a ballot time the API will not take'],
  ]) {
    r = await rowAfter(() => { ctl.voteAnswer = answer; });
    await r.page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
    await r.page.check('input[name="c"][value="0"]');
    await r.page.click('#vote');
    await r.page.waitForSelector('#step-chain.err', { timeout: 15e3 });
  await r.page.waitForFunction(() => !document.querySelector('#vote')?.disabled, null, { timeout: 15e3 });
    ok(want.test(await text(r.page, '#step-chain')) && !(await r.page.isDisabled('#vote')), `${name}: the row says it plainly and the ballot can be tried again`);
    await r.ctx.close();
  }

  // a ballot whose proofs took too long (the client refuses it; the page says so and sends nothing)
  r = await rowAfter(() => { ctl.proveErr = { error: 'That took longer than a vote can wait. Vote again to start it fresh.', code: 'gov-stale' }; });
  await r.page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  await r.page.check('input[name="c"][value="0"]');
  await r.page.click('#vote');
  await r.page.waitForSelector('#step-chain.err', { timeout: 15e3 });
  await r.page.waitForFunction(() => !document.querySelector('#vote')?.disabled, null, { timeout: 15e3 });
  ok(/That took longer than a vote can wait\. Vote again to start it fresh\./.test(await text(r.page, '#step-chain')) && ctl.posts.length === 0 && !(await r.page.isDisabled('#vote')), 'a ballot that took too long is not sent: the row says to vote again');
  await r.ctx.close();

  // no counted notes at vote time: the client says so
  r = await rowAfter(() => { ctl.proveErr = { error: 'none', code: 'gov-none' }; });
  await r.page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  await r.page.check('input[name="c"][value="0"]');
  await r.page.click('#vote');
  await r.page.waitForSelector('#step-chain.err', { timeout: 15e3 });
  await r.page.waitForFunction(() => !document.querySelector('#vote')?.disabled, null, { timeout: 15e3 });
  ok(/No Tacit chain TAC counts at this proposal’s snapshot\./.test(await text(r.page, '#step-chain')) && ctl.posts.length === 0, 'and when no note counts any more, that is said and nothing is sent');
  await r.ctx.close();
}

// 7. the chain code cannot load: the chain row says so and the other sources work as before
{
  reset();
  const { page, errs, ctx } = await open(chainId, { failChain: true });
  await page.waitForFunction(() => /Could not read your Tacit chain TAC/.test(document.querySelector('#src-chain')?.textContent || ''), null, { timeout: 15e3 });
  ok(await page.$('#c-retry') !== null && await page.isDisabled('#src-chain input'), 'the chain row says it could not read, and offers Retry');
  ok((await page.$$('.srcs .src')).length === 3 && await page.$('#ballot') !== null && await page.$('#src-eth') !== null && await page.$('#src-btc') !== null, 'the Ethereum and Bitcoin rows are there as before');
  ok(await text(page, '#vote') === 'Nothing to vote with' || /Connect a wallet|Vote from/.test(await text(page, '#vote')), 'and the ballot stands');
  ok(errs.every((e) => /chain\.js|Failed to fetch dynamically imported|Importing a module script failed/.test(e)) || errs.length === 0, `the only error is the module that did not load (${errs.join(' | ')})`);
  await ctx.close();
}

// 8. a locked Tacit wallet: the row offers to open it, and nothing of the chain is loaded
{
  reset();
  const { page, ctx } = await open(chainId, { tacit: false });
  await page.waitForSelector('#src-chain');
  ok(/Open your Tacit wallet to vote with the TAC it holds on the Tacit chain\./.test(await text(page, '#src-chain')) && await page.$('#b-chain') !== null, 'with no Tacit wallet open the row offers to open it');
  ok(ctl.loads === 0 && ctl.opened.length === 0, 'and the chain code is not loaded');
  await ctx.close();
}

// 8b. the real chain module, with nothing stood in but the network: its imports resolve under the page's CSP, it opens this tab's key, reads an empty
// chain from the pinned leader (not a 'tacit-chain-dev' override left in the browser), and the row says there is nothing
{
  reset(); leaderHits.length = 0; ctl.emptySnap = true;
  const { page, errs, csp, ctx } = await open(chainId, { realChain: true, devOverride: true });
  await page.waitForFunction(() => /You hold no TAC on the Tacit chain at block/.test(document.querySelector('#src-chain')?.textContent || ''), null, { timeout: 30e3 }).catch(() => {});
  const row = await text(page, '#src-chain');
  ok(/You hold no TAC on the Tacit chain at block 1193034\./.test(row || ''), `the real chain code loads and reads: ${row}`);
  ok(leaderHits.some((u) => /\/state|\/notes|\/nullifiers/.test(u)) && leaderHits.every((u) => u.startsWith('https://tacit-chain-leader.onrender.com/')), 'it asked the pinned leader for the chain\'s notes and nullifiers');
  ok(ctl.evil.length === 0, 'and a tacit-chain-dev override left in the browser was not followed');
  // the prover's worker and wasm start under this page's own CSP (module worker from 'self', wasm-unsafe-eval): the key it builds is the pinned one
  const proverReady = await page.evaluate(async () => {
    try { const m = await import('/btc-pool-client.js'); const sys = await m.makePoolClient({ base: '/btc-pool/' }).system(); await sys.ready(); return 'ready'; } catch (e) { return String(e && e.message || e); }
  });
  ok(proverReady === 'ready', `the Halo2 worker and wasm start under the page's CSP and match the pinned key (${proverReady})`);
  ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused while the chain stack loaded (${errs.concat(csp).join(' | ')})`);
  await ctx.close();
}

// 9. a phone width, in dark
{
  reset();
  const { page, ctx } = await open(chainId, { viewport: { width: 390, height: 844 }, scheme: 'dark' });
  await page.waitForSelector('#src-chain.hot', { timeout: 15e3 });
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(over <= 1, `no sideways scroll at 390 px (${over})`);
  await shot(page, 'gov-chain-phone-dark');
  await ctx.close();
}

// 10. opening a proposal: an Ethereum wallet under the floor, Tacit chain TAC making up the rest
{
  const priv = sha256(new TextEncoder().encode('gov-chain-page-opener'));
  const me = '0x' + bytesToHex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
  const personalSign = async (t) => {
    const m = new TextEncoder().encode(t);
    const sig = await secp.signAsync(keccak_256(concatBytes(new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), m)), priv);
    return '0x' + sig.toCompactHex() + (27 + sig.recovery).toString(16);
  };
  const E18 = 10n ** 18n, FLOOR = 100n * TAC;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  async function form({ held = '13.04', handed = '28.13', worth = '204.54', tacit = true, chainOpen = true, answer = null } = {}) {
    reset();
    const units = (x) => BigInt(Math.round(Number(x) * 100)) * (TAC / 100n);
    ctl.worth = String(units(worth));
    const seen = { signed: [], plans: [], proves: [], posts: [] };
    // the chain stand-ins and the opening routes are this section's; `open` sets up the rest
    const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage(); await direct(ctx);
    const errs = [], csp = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text().slice(0, 200)); });
    await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
      const q = route.request(), body = q.postData() || '', u = new URL(q.url());
      if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const send = (status, o) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(o) });
      if (u.host === 'api.tacit.finance') {
        if (u.pathname === '/governance/proposals' && q.method() === 'GET') return send(200, { proposals: [], chain_open: chainOpen });
        if (u.pathname === '/governance/proposals') { seen.posts.push(JSON.parse(body)); return answer ? send(answer.status, answer.body) : send(200, { ok: true, id: chainId }); }
        if (u.pathname === '/governance/propose-snapshot') return send(200, { ok: true, snapshot_height: 978700, eth_snapshot_block: SNAP.eth_block, snapshot: SNAP, floor: String(FLOOR), tiers: [] });
        if (u.pathname === '/governance/delegation') return send(200, { address: me, delegate: null, delegated_to_you: { count: 2, weight: String(units(handed) + 300n * TAC), delegators: [{ address: '0x' + '22'.repeat(20), rights: 'vote', weight: String(300n * TAC) }, { address: '0x' + '33'.repeat(20), rights: 'all', weight: String(units(handed)) }], truncated: false } });
        const r = await realFetch(`${API}${u.pathname}${u.search}`, { method: q.method(), headers: { 'content-type': 'application/json' }, body: body || undefined });
        return route.fulfill({ status: r.status, contentType: 'application/json', headers: cors, body: await r.text() });
      }
      if (q.method() === 'POST' && /"method":"eth_/.test(body)) {
        const reply = (x) => (x.method === 'eth_call' && String(x.params?.[0]?.data || '').startsWith('0x70a08231') ? { jsonrpc: '2.0', id: x.id, result: '0x' + (units(held) * 10n ** 10n).toString(16).padStart(64, '0') } : JSON.parse(ethAnswer(x)));
        const j = JSON.parse(body);
        return send(200, Array.isArray(j) ? j.map(reply) : reply(j));
      }
      return route.abort();
    });
    await page.route(/\/govern\/chain\.js(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: chainModule }));
    page.on('request', (r) => { if (/\/govern\/chain\.js/.test(r.url())) seen.loaded = true; });
    await page.exposeFunction('__chainOpen', () => {});
    await page.exposeFunction('__chainRead', async () => JSON.stringify({ worth: ctl.worth, pq: null }));
    await page.exposeFunction('__openPlan', async (j) => { seen.plans.push(JSON.parse(j.replace(/"n(\d+)"/g, '"$1"'))); return JSON.stringify({ enough: true, eligible: 2, weight: String(100n * TAC), maxTier: String(100n * TAC), proofs: [{ tier: String(100n * TAC), notes: 2 }] }); });
    await page.exposeFunction('__openProve', async (j) => { seen.proves.push(JSON.parse(j.replace(/"n(\d+)"/g, '"$1"'))); return JSON.stringify({ proofs: [{ tier: String(100n * TAC), proof: 'aa', publics: [], exit: { v: '1', r: '2' } }] }); });
    await page.exposeFunction('__sign', async (hexMsg) => { const t = Buffer.from(hexMsg.slice(2), 'hex').toString('utf8'); seen.signed.push(t); return personalSign(t); });
    await page.addInitScript((acct) => {
      const provider = {
        async request({ method, params }) {
          if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [acct];
          if (method === 'eth_chainId') return '0x1';
          if (method === 'personal_sign') return window.__sign(params[0], params[1]);
          throw Object.assign(new Error(`unsupported ${method}`), { code: 4200 });
        },
        on() {}, removeListener() {},
      };
      const info = { uuid: 'test-wallet', name: 'Test wallet', icon: '', rdns: 'test.wallet' };
      addEventListener('eip6963:requestProvider', () => dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) })));
    }, me);
    if (tacit) {
      await page.route(/\/tacit\.js(\?|$)/, (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: tacitStandIn }));
      await page.addInitScript((k) => sessionStorage.setItem('tacit-tab-key-v1', JSON.stringify({ ...k, at: Date.now() })), tacitKey);
    }
    await page.goto(`${BASE}/govern/#new`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#newform');
    await page.click('#side-connect');      // the one wallet here connects with nothing to choose
    await page.waitForSelector('#side-connect', { state: 'detached' });
    await page.waitForTimeout(700);
    return { page, ctx, errs, csp, seen };
  }
  {
    const { page, ctx, errs, csp, seen } = await form();
    await page.waitForFunction(() => /makes up the rest/.test(document.querySelector('#f-topup')?.textContent || ''), null, { timeout: 15e3 });
    const note = await text(page, '#f-topup');
    ok(/^This wallet counts 41\.17 TAC, 58\.83 short\./.test(note), `the form says what the wallet counts, the vote-only delegation left out, and what is short (${note})`);
    ok(/shows you hold at least 100 TAC there, not the amount, and spends nothing\. The proposal records that next to your address\./.test(note), 'and what chain TAC will show and where it is recorded');
    ok(await text(page, '#f-go') === 'Sign and open' && !(await page.isDisabled('#f-go')), 'Sign and open is ready');
    await page.fill('#f-title', 'Opened with chain TAC');
    await shot(page, 'gov-chain-open-form');
    await page.click('#f-go');
    await page.waitForFunction((id) => location.hash === `#${id}`, chainId, { timeout: 15e3 });
    ok(seen.plans.length === 1 && seen.plans[0].need === String(FLOOR - 4117n * (TAC / 100n)) && seen.plans[0].snapshot.eth_block === SNAP.eth_block, 'the plan is for exactly what is short, at the snapshot handed out');
    ok(seen.signed.length === 1 && seen.proves.length === 1 && seen.posts.length === 1, 'one signature, one proving, one post');
    const body = seen.posts[0], w = body.chain_weight;
    ok(body.kind === 'public' && /^0x[0-9a-f]{130}$/.test(body.eth_sig) && w.snapshot_height === 978700 && w.eth_snapshot_block === SNAP.eth_block && w.proofs.length === 1 && w.issued === seen.proves[0].issued, 'the post carries the signature and the chain weight with the snapshot and time proven against');
    const message = govEthProposeMessage({ network: 'mainnet', title: body.title, body: body.body, choices: body.choices, category: body.category, voting_ends_at: body.voting_ends_at, quorum: body.quorum, exec_target: body.exec_target, exec_note: body.exec_note });
    ok(seen.signed[0] === message, 'what the wallet signed is what the API will rebuild from the post');
    ok(seen.proves[0].bindId === govChainProposeId({ message, proposer: me, snapshotHeight: 978700, ethBlock: SNAP.eth_block }) && seen.proves[0].maxTier === String(100n * TAC), 'the proof is bound to that text, that address and that snapshot, as the API computes it');
    ok(errs.length === 0 && csp.length === 0, `no script errors and nothing the CSP refused (${errs.concat(csp).join(' | ')})`);
    await ctx.close();
  }
  {
    const { page, ctx, seen } = await form({ tacit: false });
    ok(/58\.83 short\. Tacit chain TAC can make up the rest\. Open Tacit wallet$/.test(await text(page, '#f-topup')), 'with no Tacit wallet open it offers to open one');
    ok(await page.isDisabled('#f-go') && /Needs 100 TAC/.test(await text(page, '#f-go')), 'and the button waits');
    ok(!seen.loaded, 'without loading the chain code');
    await ctx.close();
  }
  {
    const { page, ctx } = await form({ worth: '20' });
    await page.waitForFunction(() => /not enough/.test(document.querySelector('#f-topup')?.textContent || ''), null, { timeout: 15e3 });
    ok(await page.isDisabled('#f-go'), '20 TAC on the chain does not make up 58.83: it says so and the button stays off');
    await ctx.close();
  }
  {
    const { page, ctx, seen } = await form({ chainOpen: false });
    ok(await page.$('#f-topup') === null && await page.isDisabled('#f-go') && !seen.loaded, 'where the API does not count chain TAC the form is as before');
    await ctx.close();
  }
  {
    const { page, ctx, seen } = await form({ held: '150' });
    ok(await page.$('#f-topup') === null && !(await page.isDisabled('#f-go')), 'a wallet over the floor sees no note');
    await page.fill('#f-title', 'From the wallet alone');
    await page.click('#f-go');
    await page.waitForFunction((id) => location.hash === `#${id}`, chainId, { timeout: 15e3 });
    ok(seen.posts.length === 1 && !('chain_weight' in seen.posts[0]) && !seen.loaded && seen.plans.length === 0, 'and opens as before: no chain code, no proof, nothing about the chain posted');
    await ctx.close();
  }
  {
    const { page, ctx } = await form({ answer: { status: 409, body: { error: 'that took too long and its snapshot went stale, try again' } } });
    await page.waitForFunction(() => !document.querySelector('#f-go')?.disabled, null, { timeout: 15e3 });
    await page.fill('#f-title', 'Too slow');
    await page.click('#f-go');
    await page.waitForFunction(() => /went stale/.test(document.querySelector('#note')?.textContent || ''), null, { timeout: 15e3 });
    ok(await text(page, '#note') === 'That took too long and went stale. Press again to start it fresh.' && await page.inputValue('#f-title') === 'Too slow', 'a stale snapshot is said plainly and the draft is kept');
    await ctx.close();
  }
}

await b.close();
dapp.close(); api.close();
console.log(`\n${n} checks passed, ${fails} failed, in ${((Date.now() - T0) / 1000).toFixed(0)} s`);
process.exit(fails ? 1 : 0);
