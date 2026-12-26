// The one-file Starfish wallet when Ethereum's logs cannot be read at sign-in and can be later: the account's balances must still come, with no press.
// At sign-in the wallet asks for the chain a few times and then stops; a chain that became readable after that was never given to it (the badge stayed on
// "Syncing wallet · 0 of N" and every balance on "Scanning…" until the page was reloaded). The page now hands the wallet the chain whenever its own reading
// is ahead of the wallet's.
// Real Chrome, the real default endpoints (read only), a throwaway key. The endpoints that serve logs answer 429 for the first 90 seconds.
//   node build/tacit-v2-dapp/build.mjs && node --test tests/tacit-v2-dapp-late-chain.test.mjs      (about three minutes; needs the network)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import * as secp from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';

secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const FILE = process.env.DAPP_FILE || fileURLToPath(new URL('../build/tacit-v2-dapp/dist/tacit-v2.html', import.meta.url));
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const LOG_HOSTS = ['tacit-node-gw.onrender.com', 'rpc.mevblocker.io', 'mainnet.rpc.buidlguidl.com'], REFUSE_MS = 90_000;
const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(readFileSync(FILE)); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const hex = (u) => Buffer.from(u).toString('hex');
const priv = sha256(new TextEncoder().encode('tacit-v2-dapp-test-key'));
const address = '0x' + hex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(-20));
const personal = async (msgHex) => {
  const m = Buffer.from(msgHex.replace(/^0x/, ''), 'hex');
  const s = await secp.signAsync(keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m])), priv, { lowS: true });
  return '0x' + hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
};
const browser = await chromium.launch({ executablePath: CHROME, headless: true });
after(() => { server.close(); return browser.close(); });

test('logs that cannot be read for the first 90 seconds: the balances and "Verified" still come, without a reload or a press', { timeout: 420_000 }, async () => {
  const ctx = await browser.newContext({ viewport: { width: 520, height: 1100 } });
  try {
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
    const t0 = Date.now(); let refused = 0, sent = 0;
    await ctx.route('**/*', (route) => {
      const req = route.request(), u = new URL(req.url());
      if (u.hostname === '127.0.0.1') return route.continue();
      // nothing but reads leaves this test: a POST to a leader, or a transaction to an endpoint, is refused and counted
      let methods = []; try { const b = JSON.parse(req.postData() || 'null'); methods = (Array.isArray(b) ? b : [b]).map((c) => c?.method); } catch { /* a GET */ }
      if (methods.some((m) => /sendRawTransaction|sendTransaction/.test(m || '')) || (req.method() === 'POST' && u.host === 'api.tacit.finance')) { sent++; return route.abort(); }
      if (LOG_HOSTS.includes(u.host) && req.method() !== 'OPTIONS' && Date.now() - t0 < REFUSE_MS) { refused++; return route.fulfill({ status: 429, headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: 'Too Many Requests' }); }
      return route.continue();
    });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/tacit-v2.html`);
    await page.click('#card [data-v2-go]');
    const row = page.locator('dialog.wpick[open] .wrow').filter({ hasNotText: 'WalletConnect' }).first();
    await row.waitFor({ timeout: 8000 }).then(() => row.click()).catch(() => { /* no picker: one wallet only */ });
    const done = () => /Verified( by your node)? ·/.test(document.querySelector('#vtext')?.textContent || '') && /Ether/.test(document.querySelector('#acct')?.textContent || '') && !/Scanning…|Ether—/.test(document.querySelector('#acct')?.textContent || '');
    await page.waitForFunction(done, null, { timeout: 360_000, polling: 1000 }).catch(() => {});
    const seen = await page.evaluate(() => ({ badge: document.querySelector('#vtext')?.textContent, account: (document.querySelector('#acct')?.textContent || '').slice(0, 160), note: document.querySelector('#note')?.textContent }));
    assert.ok(refused > 0, 'the log endpoints were refused at first');
    assert.ok(Date.now() - t0 > REFUSE_MS, 'the chain was not readable before the refusals ended');
    assert.match(seen.badge || '', /Verified( by your node)? ·/, `the wallet was given the chain once it could be read: ${JSON.stringify(seen)}`);
    assert.doesNotMatch(seen.account, /Scanning…/, 'every balance was read');
    assert.equal(sent, 0, 'nothing was sent');
  } finally { await ctx.close(); }
});
