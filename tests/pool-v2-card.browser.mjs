// Pool v2 card, clicked through in a real browser against a real node: headless Chromium on a harness page that mounts dapp/pool-v2/card.js
// as the app does (root from the sign-in, the Ethereum wallet as an EIP-1193 provider), anvil --hardfork prague with the contracts from
// forge's artifacts, real DEV-key proofs made in the page by the vendored snarkjs. Alice shields from her Ethereum account and sends Bob a
// private note; Bob refreshes, sees it and withdraws part to an Ethereum address; a fresh browser with Alice's root alone finds her change.
// Also: the card stays off without the flag, and a sign-in with no v2 root gets no keys.
//
// What stands in for production: the page's chain reads go to the node directly (rpcFetch with no keeper named), and `__tacitRelayFetch` is a
// plain fetch to the same origin, which hands /pool-v2/relay/* to the relayer as it runs in production (tests/pool-v2-anvil.mjs startRelay:
// the API on the Node harness and the sender's loop); in the app it is the private route's sealed fetch to api.tacit.finance.
//   PLAYWRIGHT=<path to playwright-core> node tests/pool-v2-card.browser.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, normalize, extname } from 'node:path';
import { startPool, startRelay, missing, ROOT, UNIT } from './pool-v2-anvil.mjs';
import { formatUnits, parseUnits } from '../dapp/pool-v2/card.js';

if (missing().length) { console.log(`skip: ${missing().join(', ')} missing`); process.exit(0); }
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const P = await startPool({ port: Number(process.env.PORT || 18548) });
const R = await startRelay(P);
const DAPP = join(ROOT, 'dapp');
const HARNESS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>tacit pool v2</title></head><body><main id="m"></main>
<script type="module">
import { mountPoolV2Card, poolV2Enabled } from '/pool-v2/card.js';
if (poolV2Enabled()) window.__card = mountPoolV2Card(document.getElementById('m'), { getRoot: () => window.__root, getProvider: () => window.__eth });
</script></body></html>`;
const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.html': 'text/html' };
const body = (req) => new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c).toString())); });
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    if (path === '/__pool-v2-harness.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(HARNESS); }
    if (path === '/rpc' && req.method === 'POST') {
      const r = await fetch(P.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: await body(req) });
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(await r.text());
    }
    if (path.startsWith('/pool-v2/relay/')) {
      const r = await fetch(R.api + req.url, req.method === 'POST' ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: await body(req) } : {});
      res.writeHead(r.status, { 'content-type': 'application/json' }); return res.end(await r.text());
    }
    const file = normalize(join(DAPP, path));
    if (!file.startsWith(DAPP + '/')) { res.writeHead(403); return res.end(); }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(data);
  } catch { res.writeHead(404); res.end(); }
});
server.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const config = {
  chainId: String(P.chainId), pool: P.pool, deployBlock: String(P.deployBlock), rpc: `${ORIGIN}/rpc`, api: ORIGIN,
  wasm: '/circuits/pool-v2/build/transact_js/transact.wasm', zkey: '/circuits/pool-v2/build/transact_dev.zkey', singleThread: true,
  layout: 'bls', // the DEV verifier is the pool's verifier (tests/pool-v2-anvil.mjs)
};
const [, aliceEoa, bobEoa] = P.accounts;
const ROOT_A = 'a1'.repeat(32), ROOT_B = 'b0'.repeat(32);

const browser = await chromium.launch({ headless: true });
const foreign = [];
async function open(rootHex, eoa, query = '?poolv2=1') {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  page error:', e.message));
  page.on('request', (r) => { if (!r.url().startsWith(ORIGIN) && !r.url().startsWith('data:')) foreign.push(r.url()); });
  await page.addInitScript(([rootHex, eoa, cfg]) => {
    window.__root = rootHex ? Uint8Array.from(rootHex.match(/../g).map((h) => parseInt(h, 16))) : null;
    window.__tacitPoolV2 = cfg;
    window.__tacitRelayFetch = (u, i) => fetch(u, i);
    let id = 0;
    window.__eth = { request: async ({ method, params = [] }) => {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [eoa];
      const j = await (await fetch(cfg.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) })).json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } };
  }, [rootHex, eoa, config]);
  await page.goto(`${ORIGIN}/__pool-v2-harness.html${query}`);
  return { ctx, page };
}
const balance = (page) => page.locator('[data-pv2="balance"]').textContent();
const waitBalance = (page, want, timeout = 60_000) => page.waitForFunction((w) => document.querySelector('[data-pv2="balance"]')?.textContent === w, want, { timeout });
const waitStatus = (page, prefix, timeout = 600_000) => page.waitForFunction((p) => {
  const s = document.querySelector('[data-pv2="status"]');
  if (s?.classList.contains('err')) throw new Error(s.textContent);
  return s?.textContent.startsWith(p);
}, prefix, { timeout, polling: 500 });
const ok = (name, extra = '') => console.log(`ok - ${name}${extra ? `  (${extra})` : ''}`);
// the relayer's fee, read off the status line ("… Relayer fee 0.0022 ETH. Transaction 0x…"), in units
const feeOf = async (page) => parseUnits((await page.locator('[data-pv2="status"]').textContent()).match(/Relayer fee ([0-9.]+) ETH/)[1]);

// the flag, and a sign-in without a v2 root
{
  const { ctx, page } = await open(ROOT_A, aliceEoa, '');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('.pv2').count(), 0);
  await ctx.close();
  const n = await open(null, aliceEoa);
  await n.page.waitForSelector('.pv2');
  assert.match(await n.page.locator('.pv2').textContent(), /This sign-in gives no v2 key/);
  await n.ctx.close();
  ok('the card is off without the flag, and gives no keys to a sign-in without a v2 root');
}

// Alice shields 0.05 ETH from her Ethereum account
const alice = await open(ROOT_A, aliceEoa);
await waitBalance(alice.page, '0');
await alice.page.fill('#pv2-sa', '0.05');
await alice.page.click('form[data-pv2="shield"] button');
await waitStatus(alice.page, 'Shielded 0.05 ETH', 60_000);
assert.equal(await balance(alice.page), '0.05');
ok('Alice clicks Shield: 0.05 ETH in pool v2');

// Bob's address, read off his card
const bob = await open(ROOT_B, bobEoa);
await waitBalance(bob.page, '0');
const bobAddress = await bob.page.inputValue('#pv2-addr');
assert.ok(bobAddress.startsWith('tacitp2:') && bobAddress.length === 8 + 2508);

// Alice sends Bob 0.02 ETH privately: the proof is made in her page, the relayer sends it
let t0 = Date.now();
await alice.page.fill('#pv2-to', bobAddress);
await alice.page.fill('form[data-pv2="send"] input[name="amount"]', '0.02');
await alice.page.click('form[data-pv2="send"] button');
// before proving, the card shows the relayer's fee and address, and waits for "Prove and send"
await alice.page.waitForSelector('[data-pv2="fee-ok"]', { timeout: 60_000 });
assert.match(await alice.page.locator('[data-pv2="status"]').textContent(), new RegExp(`^Relayer fee [0-9.]+ ETH \\([0-9.]+% of 0\\.02 ETH\\), paid to relayer ${R.relayer}`, 'i'));
await alice.page.click('[data-pv2="fee-ok"]');
await waitStatus(alice.page, 'Sent.');
const aliceLeft = formatUnits(5_000_000n - 2_000_000n - await feeOf(alice.page));
assert.equal(await balance(alice.page), aliceLeft);
ok('Alice clicks Send to Bob\'s address: proven in the page, sent by the relayer', `${Date.now() - t0} ms; ${await alice.page.locator('[data-pv2="status"]').textContent()}`);
await alice.ctx.close();

// Bob refreshes and withdraws 0.01 ETH to an Ethereum address
await bob.page.click('[data-pv2="refresh"]');
await waitBalance(bob.page, '0.02');
const payee = '0x00000000000000000000000000000000000b0b02';
t0 = Date.now();
await bob.page.fill('#pv2-wd', payee);
await bob.page.fill('form[data-pv2="withdraw"] input[name="amount"]', '0.01');
await bob.page.click('form[data-pv2="withdraw"] button');
// Bob cancels at the fee first: nothing is proven or sent, and the balance stays
await bob.page.waitForSelector('[data-pv2="fee-no"]', { timeout: 60_000 });
await bob.page.click('[data-pv2="fee-no"]');
await bob.page.waitForFunction(() => document.querySelector('[data-pv2="status"]')?.textContent.startsWith('Cancelled. Nothing was sent.'), null, { timeout: 60_000 });
assert.equal(await balance(bob.page), '0.02');
await bob.page.fill('#pv2-wd', payee);
await bob.page.fill('form[data-pv2="withdraw"] input[name="amount"]', '0.01');
await bob.page.click('form[data-pv2="withdraw"] button');
await bob.page.waitForSelector('[data-pv2="fee-ok"]', { timeout: 60_000 });
await bob.page.click('[data-pv2="fee-ok"]');
await waitStatus(bob.page, 'Withdrawn.');
assert.equal(await balance(bob.page), formatUnits(2_000_000n - 1_000_000n - await feeOf(bob.page)));
assert.equal(await P.balanceOf(payee), 1_000_000n * UNIT);
ok('Bob clicks Refresh, sees 0.02, clicks Withdraw, cancels at the fee (nothing sent), then accepts it: 0.01 ETH at the Ethereum address', `${Date.now() - t0} ms`);
await bob.ctx.close();

// a fresh browser with Alice's root alone finds her change; "Look further for deposits" finds nothing more and keeps it
const again = await open(ROOT_A, aliceEoa);
await waitBalance(again.page, aliceLeft);
await again.page.click('[data-pv2="further"]');
await waitStatus(again.page, 'Nothing more found');
assert.equal(await balance(again.page), aliceLeft);
await again.ctx.close();
ok(`a fresh browser with Alice's root alone shows ${aliceLeft}; looking further finds nothing more`);

assert.deepEqual(foreign, [], 'the page asked nothing of any other host');
await browser.close();
server.close();
R.stop(); P.stop();
console.log('pool-v2 card click-through: passed');
process.exit(0);
