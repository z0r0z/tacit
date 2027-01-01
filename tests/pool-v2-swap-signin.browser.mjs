// The swap on the real /btc/ page with the page's own sign-in (no stand-in door): a passkey made on a virtual authenticator with PRF, a
// pasted key, and one BTC -> ETH and one ETH -> BTC press, against the local stack of pool-v2-swap-stack.mjs. What is not the page's
// own: the deployment and provider are the local stack's (globalThis.__tacitPoolV2Swap), the CSP meta is left out so the page may reach
// them, and every request off this machine is refused. Environment: as pool-v2-swap-e2e.mjs, and PLAYWRIGHT, SHOTS.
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
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

const S = await startStack({ port: 18563 });
let passed = 0, browser = null, site = null, P = null;
const ok = (name) => { passed++; console.log(`ok ${passed} - ${name}`); };
try {
  site = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const f = p.startsWith('/proving/') ? join(BUILD, p.slice(9)) : join(DAPP, p);
    if (!existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
    res.end(extname(f) === '.html' ? String(readFileSync(f)).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '') : readFileSync(f));
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const base = `http://localhost:${site.address().port}`; // (a passkey needs a host name, not an address)
  P = await S.provider({ origins: [base] });
  const url = `http://127.0.0.1:${new URL(S.url).port}`;
  const setup = {
    btcBases: S.btc.bases, rpcs: [url], rate: { num: '30', den: '1' }, provider: { base: P.url },
    deployment: {
      chainId: String(S.chainId), pool: S.pool, escrow: S.escrow, deployBlock: String(S.deployBlock), rpc: url, api: S.relayApi, layout: 'bls', verifier: 'dev', relayers: null,
      wasm: `${base}/proving/transact_js/transact.wasm`, zkey: `${base}/proving/transact_dev.zkey`, singleThread: true,
    },
  };

  browser = await chromium.launch();
  const open = async (synced = true) => {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, serviceWorkers: 'block' });
    await ctx.route((u) => !['localhost', '127.0.0.1'].includes(u.hostname), (r) => r.abort());
    await ctx.addInitScript({ content: `(() => { const s = ${JSON.stringify(setup)}; globalThis.__tacitRelayFetch = (u, i) => fetch(u, i);
      globalThis.__tacitPoolV2Swap = { ...s, market: () => ({ num: BigInt(s.rate.num), den: BigInt(s.rate.den) }), fetchRpc: (u, i) => fetch(u, i) }; })();` });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (process.env.SWAP_TRACE && m.type() !== 'info') console.log('   page:', m.text().slice(0, 300)); });
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true, defaultBackupEligibility: synced, defaultBackupState: synced } });
    await page.goto(`${base}/btc/`);
    return { ctx, page, errors };
  };
  const text = (page, sel) => page.locator(sel).first().innerText().catch(() => '');
  const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }); };
  const waitText = async (page, sel, re, ms, errors) => {
    const until = Date.now() + ms;
    for (;;) {
      const t = await text(page, sel);
      if (re.test(t)) return t;
      if (Date.now() > until) throw new Error(`${sel} never said ${re}: "${t}" / "${await text(page, '#a-q')}" ${errors.join(' | ')}`);
      await page.waitForTimeout(500);
    }
  };
  /** The page's own sign-in: its button, then a way in of the sheet. */
  const signIn = async (page, errors, way) => {
    await page.fill('#a-amt', '0.005');
    await waitText(page, '#a-go', /Sign in|Unlock|Connect|Open|Swap/i, 60_000, errors);
    await page.click('#a-go');
    await page.click(`[data-in="${way}"]`, { timeout: 30_000 });
  };

  // ── a passkey ──
  {
    const { ctx, page, errors } = await open();
    await signIn(page, errors, 'new');
    for (const sel of ['[data-in="create"]', 'button:has-text("Create")']) if (await page.locator(sel).count()) await page.click(sel).catch(() => {});
    await page.waitForFunction(() => !!(sessionStorage.length), null, { timeout: 30_000 });
    await waitText(page, '#a-go', /Swap BTC → ETH|Add|Fund|Not enough|enough/i, 90_000, errors).catch(async (e) => { await shot(page, 'passkey-stuck'); throw e; });
    ok('passkey: the page signs in and the lane quotes over pool v2');
    const who = await page.evaluate(async () => {
      const [{ tabKeyRead }, { keptRoot }] = await Promise.all([import('/tab-key.js?cb=46b13a90'), import('/tacit-chain-root.js')]);
      const k = tabKeyRead(); const priv = typeof k.priv === 'string' ? k.priv : [...k.priv].map((b) => b.toString(16).padStart(2, '0')).join('');
      const root = keptRoot(priv)?.root;
      return { mode: k.mode, priv, root: root ? [...root] : null };
    });
    assert.equal(who.mode, 'passkey');
    assert.ok(who.root, 'the device kept the passkey\'s second output');
    ok('passkey: the v2 root is the one the sign-in kept');
    const me = S.person({ root: Uint8Array.from(who.root), btcKey: Uint8Array.from(Buffer.from(who.priv.replace(/^0x/, ''), 'hex')), providerUrl: P.url });
    await S.btc.pay(me.btc.address, 2_000_000);
    await me.wallet.sync();
    { const c = me.wallet.shieldCall(ASSET.ETH, 30_000_000n, UNIT); await S.send(S.accounts[1], c.to, c.data, c.value); }
    await page.fill('#a-amt', ''); await page.fill('#a-amt', '0.005');
    await waitText(page, '#a-go', /Swap BTC → ETH/, 90_000, errors).catch(async (e) => { await shot(page, 'quote-stuck'); throw e; });
    await shot(page, 's1-quote');
    const drive = async (re, rounds = 30) => {
      for (let i = 0; i < rounds; i++) {
        await P.service.tick(); await S.btc.mine(1); await S.finalize(); await page.waitForTimeout(5500);
        const t = (await page.locator('[data-rec]').allInnerTexts()).join(' | ');
        if (process.env.SWAP_TRACE) console.log('  ', t.replace(/\s+/g, ' ').slice(0, 240));
        if (re.test(t)) return t;
      }
      await shot(page, 'drive-stuck');
      throw new Error(`the page never showed ${re}: ${(await page.locator('[data-rec]').allInnerTexts()).join(' | ')} ${errors.join(' | ')}`);
    };
    await page.click('#a-go');
    await page.waitForSelector('[data-rec]', { timeout: 60_000 }).catch(async (e) => { await shot(page, 'press-stuck'); throw new Error(`${e.message}\n${await text(page, '#a-q')} ${errors.join(' | ')}`); });
    await drive(/Swap done/);
    await shot(page, 's2-b2e-done');
    await me.wallet.sync();
    assert.ok(me.wallet.balance(ASSET.ETH) > 40_000_000n, String(me.wallet.balance(ASSET.ETH)));
    ok('passkey: BTC -> ETH finishes from the real page');
    const before = (await me.btc.satsCoins()).coins.reduce((a, c) => a + c.value, 0);
    await page.click('#a-flip');
    await page.fill('#a-amt', '0.15');
    await waitText(page, '#a-go', /Swap ETH → BTC/, 90_000, errors);
    await page.click('#a-go');
    await page.waitForFunction(() => !!document.querySelector('[data-rec^="e:"]'), null, { timeout: 180_000 });
    await drive(/Swap done[\s\S]*Swap done/, 40);
    await shot(page, 's3-e2b-done');
    assert.ok((await me.btc.satsCoins()).coins.reduce((a, c) => a + c.value, 0) > before + 480_000);
    ok('passkey: ETH -> BTC finishes from the real page, its lock proven in the browser and its spend kept in the journal');
    assert.ok(await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('tacit-pool-v2'); r.onsuccess = () => { const q = r.result.transaction('scan').objectStore('scan').getAllKeys(); q.onsuccess = () => res(q.result.some((k) => String(k).startsWith('pool-v2-tied:'))); }; r.onerror = () => res(false); })));
    ok('passkey: the payment journal is in IndexedDB');
    assert.deepEqual(errors, []);
    ok('passkey: no script error');
    await ctx.close();
  }
  // ── a passkey that is not synced (a security key): the sign-in keeps no v2 root ──
  {
    const { ctx, page, errors } = await open(false);
    await signIn(page, errors, 'new');
    await page.waitForFunction(() => !!(sessionStorage.length), null, { timeout: 30_000 });
    await waitText(page, 'body', /gives no v2 key/i, 60_000, errors).catch(async (e) => { await shot(page, 'device-bound'); throw new Error(e.message.slice(0, 200)); });
    await shot(page, 's4-device-bound');
    ok('a passkey that is not synced: the lane says it has no v2 key');
    await ctx.close();
  }
  console.log(`\n${passed} passed`);
} catch (e) {
  console.log(e.stack || e.message);
  process.exitCode = 1;
} finally {
  await browser?.close();
  P?.stop();
  site?.close();
  await S.stop();
}
process.exit(process.exitCode || 0);
