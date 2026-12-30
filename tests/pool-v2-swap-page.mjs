// The swap lane itself (dapp/swap/atomic.js with pool-v2/swap-wire.js) in a real browser against the local stack of
// pool-v2-swap-stack.mjs: a person types an amount and presses, the page proves, locks and claims, is reloaded, and loses its storage.
// The sign-in is a stand-in (a fixed v2 root and Bitcoin key in place of the page's). Environment: as pool-v2-swap-e2e.mjs, and
// PLAYWRIGHT (a playwright-core to load), SHOTS (a directory for screenshots).
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { startStack, missing, UNIT } from './pool-v2-swap-stack.mjs';
import { ASSET } from '../dapp/pool-v2/model.js';

if (missing().length) { console.log(`skip: set ${missing().join(', ')}`); process.exit(0); }
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = new URL('../dapp/', import.meta.url).pathname;
const BUILD = process.env.POOL_V2_E2E_BUILD;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
const N = 21;

const S = await startStack({ port: 18562 });
let passed = 0, browser = null, site = null, P = null;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };
try {
  let setup = null;
  const page0 = () => `<!doctype html><meta charset="utf-8"><title>swap lane</title>
<style>body{font:15px system-ui;max-width:460px;margin:16px auto;background:#111;color:#eee}button,input{font:inherit}.amt{width:12em}.tk{width:14px;height:14px}
#a-sent>div{border:1px solid #555;border-radius:8px;padding:8px;margin:8px 0;display:grid;gap:4px}.stp{display:flex;gap:10px;list-style:none;padding:0;font-size:12px}.stp .done{color:#7c7}.stp .active{color:#fc6}</style>
<div id="lane"></div>
<script type="module">
  const s = ${JSON.stringify(setup)};
  globalThis.__tacitRelayFetch = (u, i) => fetch(u, i);
  const num = (x) => ({ num: BigInt(x.num), den: BigInt(x.den) });
  globalThis.__tacitPoolV2Swap = { ...s, market: () => num(s.rate), fetchRpc: (u, i) => fetch(u, i) };
  const { makeAtomicLane, V2 } = await import('/swap/atomic.js');
  const { openSwapPair } = await import('/pool-v2/swap-wire.js');
  const root = new Uint8Array(32).fill(${N}), priv = new Uint8Array(32).fill(${N + 100});
  const door = { kept: true, unlocked: true, pubHex: '02' + '21'.repeat(32), address: null, load: async () => {}, signIn: async () => {}, fund() {}, warm() {}, lock() {},
    canSendIn: () => false, key: () => ({ priv, pubHex: '02' + '21'.repeat(32) }), tacitAddress: async () => null,
    open: async () => { const pair = await openSwapPair({ setup: V2, root, priv }); globalThis.__pair = pair; return { pair, address: pair.address().btc }; } };
  globalThis.__lane = makeAtomicLane({ host: document.getElementById('lane'), door, shield: {}, payout: {} });
  await globalThis.__lane.show();
</script>`;
  site = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(page0()); }
    const f = p.startsWith('/proving/') ? join(BUILD, p.slice(9)) : join(DAPP, p);
    if (!existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
    res.end(readFileSync(f));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${site.address().port}`;

  P = await S.provider({ origins: [base] });
  const me = S.person({ root: new Uint8Array(32).fill(N), btcKey: new Uint8Array(32).fill(N + 100), providerUrl: P.url });
  await S.btc.pay(me.btc.address, 2_000_000);
  await me.wallet.sync();
  { const c = me.wallet.shieldCall(ASSET.ETH, 30_000_000n, UNIT); await S.send(S.accounts[1], c.to, c.data, c.value); }
  const url = `http://127.0.0.1:${new URL(S.url).port}`;
  setup = {
    hrp: 'bcrt', btcBases: S.btc.bases, rpcs: [url], rate: { num: '30', den: '1' }, provider: { base: P.url },
    deployment: {
      chainId: String(S.chainId), pool: S.pool, escrow: S.escrow, deployBlock: String(S.deployBlock), rpc: url, api: S.relayApi, layout: 'bls', verifier: 'dev', relayers: null,
      wasm: `${base}/proving/transact_js/transact.wasm`, zkey: `${base}/proving/transact_dev.zkey`, singleThread: true,
    },
  };

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 500, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (process.env.SWAP_TRACE && m.type() !== 'info') console.log('   page:', m.text().slice(0, 300)); });
  const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`), fullPage: true }); };
  const text = (sel) => page.locator(sel).innerText().catch(() => '');
  const goSays = async (re, ms = 90_000) => {
    const until = Date.now() + ms;
    for (;;) {
      const t = await text('#a-go');
      if (re.test(t)) return t;
      if (Date.now() > until) throw new Error(`the button never said ${re}: "${t}" / "${await text('#a-q')}" ${errors.join(' | ')}`);
      await page.waitForTimeout(500);
    }
  };
  /** The provider takes its turns and both chains move until the page's records say `re`. */
  const drive = async (re, { btcBlocks = 1, rounds = 30 } = {}) => {
    for (let i = 0; i < rounds; i++) {
      await P.service.tick();
      await S.btc.mine(btcBlocks);
      await S.finalize();
      await page.waitForTimeout(5500);
      const t = await text('#a-sent');
      if (process.env.SWAP_TRACE) console.log('  ', t.replace(/\s+/g, ' ').slice(0, 220));
      if (re.test(t)) return t;
    }
    throw new Error(`the page never showed ${re}: ${await text('#a-sent')} ${errors.join(' | ')}`);
  };

  await page.goto(base);
  await goSays(/Enter an amount/);
  await page.fill('#a-amt', '0.02');
  await goSays(/Use the maximum/);
  ok('page: an amount worth over 0.25 ETH is not taken');
  await page.fill('#a-amt', '0.005');
  await goSays(/Swap BTC → ETH/);
  await shot('1-b2e-quote');
  await page.click('#a-go');
  await page.waitForSelector('#a-sent [data-rec]', { timeout: 60_000 });
  await shot('2-b2e-sent');
  ok('page: one press locks the BTC and lists the swap');
  await page.reload();
  await page.waitForSelector('#a-sent [data-rec]', { timeout: 60_000 });
  ok('page: after a reload the swap is still there');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.waitForSelector('#a-sent [data-rec]', { timeout: 90_000 });
  ok('page: with its storage gone the swap is found again from the keys');
  await drive(/Swap done/);
  await shot('3-b2e-done');
  await me.wallet.sync();
  assert.ok(me.wallet.balance(ASSET.ETH) > 40_000_000n, String(me.wallet.balance(ASSET.ETH)));
  ok('page: BTC -> ETH finishes and the ETH is in the private balance');

  const before = (await me.btc.satsCoins()).coins.reduce((a, c) => a + c.value, 0);
  await page.click('#a-flip');
  await page.fill('#a-amt', '0.15');
  await goSays(/Swap ETH → BTC/);
  await shot('4-e2b-quote');
  await page.click('#a-go');
  await page.waitForFunction(() => document.querySelectorAll('#a-sent [data-rec^="e:"]').length === 1, null, { timeout: 120_000 });
  ok('page: one press proves and relays the ETH lock in the browser');
  await drive(/Swap done[\s\S]*ETH[\s\S]*BTC|ETH → BTC[\s\S]*/, { rounds: 1 }).catch(() => {});
  await page.reload();
  await page.waitForSelector('#a-sent [data-rec^="e:"]', { timeout: 60_000 });
  for (let i = 0; i < 30; i++) {
    await drive(/./, { rounds: 1, btcBlocks: 1 });
    if (/Swap done/.test(await text('#a-sent [data-rec^="e:"]'))) break;
  }
  assert.match(await text('#a-sent [data-rec^="e:"]'), /Swap done/);
  await shot('5-e2b-done');
  assert.ok((await me.btc.satsCoins()).coins.reduce((a, c) => a + c.value, 0) > before + 480_000);
  ok('page: ETH -> BTC finishes, over a reload, and the sats are at the person’s address');
  assert.deepEqual(errors, []);
  ok('page: no script error');
  console.log(`\n${passed} passed`);
} finally {
  await browser?.close();
  P?.stop();
  site?.close();
  await S.stop();
}
process.exit(0);
