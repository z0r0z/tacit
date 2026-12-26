// One sign-in for every open tab of the site (tab-key.js `share`), in a real browser: a tab opened later, or already open and signed out, has the wallet another
// tab has open; Lock in one locks them all; use in one keeps the others open; with every tab closed nothing is left to open. And what used to sign people out: an
// Ethereum wallet that starts after the page, one still locked when the page loads, and a duplicate of the tab.
// Every request that leaves the machine is refused. The keys are made here and thrown away.
//   PLAYWRIGHT=<path to playwright-core> node tests/tab-share.mjs        (DAPP=<another build of dapp/> runs the same checks against it, ONLY=<part of a name> some of them)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

const require = createRequire(import.meta.url);
let chromium;
for (const p of [process.env.PLAYWRIGHT, 'playwright-core', '/Users/z/zFi/node_modules/playwright-core']) { try { if (p) ({ chromium } = require(p)); } catch { } if (chromium) break; }
if (!chromium) { console.log('skip - needs playwright-core (PLAYWRIGHT=<path>)'); process.exit(0); }
const DAPP = (process.env.DAPP || new URL('../dapp/', import.meta.url).pathname).replace(/\/?$/, '/');
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  let file = join(DAPP, normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!file.startsWith(DAPP) || !existsSync(file)) { res.writeHead(404); res.end('no'); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch();

const ACCT = '0x' + 'a1'.repeat(20), OTHER = '0x' + '5e'.repeat(20);
// An Ethereum wallet: `after` ms late to announce itself, answering as localStorage 'stub-acct' ('' is a locked wallet), and __unlock(addr) opens it.
const WALLET = ({ addr, after }) => {
  const on = [], acct = () => localStorage.getItem('stub-acct') ?? addr;
  const provider = { on: (e, f) => { if (e === 'accountsChanged') on.push(f); }, removeListener() { },
    async request({ method }) { if (/^eth_(requestA|a)ccounts$/.test(method)) return acct() ? [acct()] : []; if (method === 'eth_chainId') return '0x1'; throw Object.assign(new Error('no ' + method), { code: 4200 }); } };
  window.__unlock = (a) => { localStorage.setItem('stub-acct', a); on.forEach((f) => f([a])); };
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info: { uuid: '00000000-0000-4000-8000-000000000001', name: 'Test Wallet', icon: 'data:,', rdns: 'test.wallet' }, provider }) }));
  setTimeout(() => { window.addEventListener('eip6963:requestProvider', announce); announce(); }, after);
};
async function newContext({ wallet = null, clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  await ctx.route(/^https?:\/\/(?!localhost[:/])/, (r) => r.abort());
  if (clock) await ctx.clock.install();
  if (wallet) await ctx.addInitScript(WALLET, { addr: ACCT, after: 0, ...wallet });
  return ctx;
}
const newKey = () => { const priv = randomBytes(32).toString('hex').replace(/^../, '11'); return { priv, pubHex: bytesToHex(secp.getPublicKey(priv, true)) }; };
const tab = async (ctx, path) => { const p = await ctx.newPage(); await p.goto(base + path, { waitUntil: 'domcontentloaded' }); return p; };
// signs a tab in the way a page does (its own tab-key.js), and loads it again
async function signIn(page, rec) {
  await page.evaluate((r) => sessionStorage.setItem('tacit-tab-key-v1', JSON.stringify({ ...r, at: Date.now() })), rec);
  await page.reload({ waitUntil: 'domcontentloaded' });
}
const until = (page, f, arg, ms = 25000) => page.waitForFunction(f, arg, { timeout: ms, polling: 100 });
const OPEN = () => /tacit1/.test(document.querySelector('#wallet-label, #wallet')?.textContent || '');
const isOpen = (p, ms) => until(p, OPEN, null, ms), isShut = (p) => until(p, () => !!document.querySelector('#wallet-label, #wallet') && !/tacit1/.test(document.querySelector('#wallet-label, #wallet').textContent) && !sessionStorage.getItem('tacit-tab-key-v2'));
const holds = (p) => until(p, () => !!sessionStorage.getItem('tacit-tab-key-v2'));
const lock = async (p) => { await p.click('#wallet'); await p.click('#w-lock'); };
const rest = (ms) => new Promise((r) => setTimeout(r, ms));

const tests = {
  // (/rewards/ is not here: it opens the session with its private farms, which load when they are shown)
  async 'a tab opened later has the wallet, on every product; the device keeps no key'(context) {
    const ctx = await context(), k = newKey(), a = await tab(ctx, '/pay/#btc');
    await signIn(a, { mode: 'key', ...k }); await isOpen(a);
    for (const paths of [['/', '/pay/eth/'], ['/pay/#btc', '/teth/'], ['/cbtc/', '/vault/'], ['/govern/', '/trade/'], ['/fast/', '/sats/'], ['/tac/']]) {
      await Promise.all(paths.map(async (path) => {
        const p = await tab(ctx, path);
        try { await holds(p); if (['/', '/pay/#btc', '/pay/eth/', '/tac/'].includes(path)) await isOpen(p); if (path === '/fast/') await until(p, () => /Signed in/.test(document.body.textContent)); } catch (e) { throw new Error(`${path}: ${e.message.split('\n')[0]}`); }
        await p.close();
      }));
    }
    const kept = await a.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
    assert.ok(!kept.includes(k.priv), 'no key text in either store');
  },
  async 'a tab already open and signed out opens too, and Lock in one locks them all'(context) {
    const ctx = await context(), a = await tab(ctx, '/pay/#btc'), b = await tab(ctx, '/'), c = await tab(ctx, '/pay/eth/');
    await isShut(b);
    await signIn(a, { mode: 'key', ...newKey() });
    await a.evaluate(async () => { const m = await import(document.documentElement.innerHTML.match(/\/tab-key\.js\?cb=\w+/)[0]); const k = m.tabKeyRead(); m.tabKeyClear(); m.tabKeyWrite(k); });
    await Promise.all([a, b, c].map((p) => isOpen(p)));
    await a.bringToFront(); await lock(a);
    await Promise.all([a, b, c].map(isShut));
    const d = await tab(ctx, '/pay/#btc'); await rest(600); await isShut(d);
    await b.reload(); await rest(600); await isShut(b);
  },
  async 'with every tab closed there is nothing left to open'(context) {
    const ctx = await context(), a = await tab(ctx, '/pay/#btc'), keep = await ctx.newPage();
    await signIn(a, { mode: 'key', ...newKey() }); await isOpen(a); await a.close();
    await keep.goto(base + '/pay/#btc'); await rest(600); await isShut(keep);
  },
  async 'use in one tab keeps the others open; half an hour without any locks them all'(context) {
    const ctx = await context({ clock: true }), a = await tab(ctx, '/pay/#btc');
    await signIn(a, { mode: 'key', ...newKey() }); await isOpen(a);
    const b = await tab(ctx, '/pay/eth/'); await isOpen(b);
    for (let i = 0; i < 2; i++) { await ctx.clock.fastForward('20:00'); await a.bringToFront(); await a.mouse.click(3, 400); await rest(200); }
    await rest(500);
    assert.ok(await b.evaluate(OPEN), 'forty minutes with use in the other tab');
    await ctx.clock.fastForward('31:00');
    await Promise.all([isShut(a), isShut(b)]);
  },
  async 'an Ethereum wallet that starts after the page does not sign anyone out'(context) {
    const ctx = await context({ wallet: { after: 1800 } });
    for (const path of ['/pay/#btc', '/pay/eth/', '/']) {
      const p = await tab(ctx, path);
      await p.evaluate(() => localStorage.setItem('tacit-trade-wallet', 'test.wallet'));
      await signIn(p, { mode: 'eth', address: ACCT, ...newKey() });
      try { await isOpen(p); } catch { throw new Error(path + ' did not open'); }
      await p.evaluate(() => sessionStorage.clear()); await p.close();
    }
    const t = await tab(ctx, '/teth/');
    await signIn(t, { mode: 'eth', address: ACCT, ...newKey() });
    try { await until(t, () => /0xa1/i.test(document.querySelector('#wallet-label')?.textContent || '')); } catch { throw new Error('/teth/ did not connect the wallet'); }
    await t.click('#wallet-chip');
    try { await until(t, () => /Tacit wallet/.test(document.querySelector('.bsheet, dialog[open]')?.textContent || '')); } catch { throw new Error('/teth/ did not open the Tacit wallet: ' + (await t.evaluate(() => document.querySelector('.bsheet, dialog[open]')?.textContent || 'no sheet')).slice(0, 150)); }
  },
  async 'a wallet still locked keeps the key shut, and opens it when it unlocks; another account lets it go'(context) {
    const ctx = await context({ wallet: {} }), p = await tab(ctx, '/pay/#btc');
    await p.evaluate(() => { localStorage.setItem('tacit-trade-wallet', 'test.wallet'); localStorage.setItem('stub-acct', ''); });
    await signIn(p, { mode: 'eth', address: ACCT, ...newKey() });
    await rest(1500);
    assert.ok(!(await p.evaluate(OPEN)), 'shut while the wallet is locked');
    await p.evaluate((a) => window.__unlock(a), ACCT); await isOpen(p);
    const b = await tab(ctx, '/pay/eth/'); await isOpen(b);
    await p.evaluate((a) => localStorage.setItem('stub-acct', a), OTHER);
    const c = await tab(ctx, '/pay/#btc'); await rest(1500);
    assert.ok(!(await c.evaluate(OPEN)), 'not opened for another account');
    assert.equal(await c.evaluate(() => sessionStorage.getItem('tacit-tab-key-v2')), null);
  },
  async 'a duplicate of the tab does not sign out the first'(context) {
    const ctx = await context(), a = await tab(ctx, '/pay/#btc');
    await signIn(a, { mode: 'key', ...newKey() }); await isOpen(a); await holds(a);
    const [b] = await Promise.all([ctx.waitForEvent('page'), a.evaluate(() => { window.open('/pay/#btc', '_blank'); })]);
    await isOpen(b); await rest(500); await b.close();
    await a.reload(); await isOpen(a);
  },
};
let failed = 0;
const run = async ([name, fn]) => { let ctx = null; try { await fn(async (o) => (ctx = await newContext(o))); console.log('  ok - ' + name); } catch (e) { failed++; console.log(`  FAIL - ${name}: ${e.message.split('\n')[0]}`); } finally { await ctx?.close().catch(() => {}); } };
const list = Object.entries(tests).filter(([n]) => !process.env.ONLY || n.includes(process.env.ONLY));
for (const x of list) await run(x);
await browser.close(); server.close();
console.log(failed ? `\n${failed} failed` : '\nall shared-tab checks passed');
process.exit(failed ? 1 : 0);
