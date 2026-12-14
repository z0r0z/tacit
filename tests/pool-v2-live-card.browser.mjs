// Pool v2's card on the LIVE front page, clicked through as a visitor: headless Chromium opens POOL_V2_LIVE_URL (default
// https://tacit.finance/?poolv2=1) with a test Ethereum wallet injected (announced by EIP-6963 and as window.ethereum; it signs in Node
// with a throwaway key, never printed), signs in through the page's own dialog, presses "Unlock pool v2" (the one v2 signature), and
// waits for the card to scan the Sepolia pool and show the balance. Prints every console error, page error, failed request and CSP
// violation. A passkey sign-in cannot be driven headless, so it is not covered. Then the shield probe: Shield is pressed while the wallet
// is on Ethereum mainnet and will not switch; the wallet sends nothing and records what it was asked, and the card must not have asked it
// to send to the pool's address there (an empty address on mainnet). No proof is made and no spend is sent from the page.
//
// With POOL_V2_CLICK_FUND=1, the Sepolia smoke test's account first shields POOL_V2_CLICK_UNITS (default 10000, 0.0001 ETH) into the
// throwaway wallet's numbered deposit 0, a public transaction, so the card has a balance to find. The throwaway's v2 root is computed
// here as the page computes it (HMAC-SHA256 of its signature of the v2 message; tests/pool-v2-signin.test.mjs checks the two agree).
//   POOL_V2_CLICK_STATE   default ~/.tacit-sepolia-poolv2-click.json: the throwaway key, made on the first run (mode 600)
//   POOL_V2_SMOKE_STATE   default ~/.tacit-sepolia-poolv2-smoke.json: the smoke test's account pays the shield
//   POOL_V2_SEPOLIA_RPC   default https://ethereum-sepolia-rpc.publicnode.com (for the shield only; the page reads its own nodes)
//   PLAYWRIGHT            default this checkout's node_modules/playwright-core
//   POOL_V2_CLICK_SHOTS   a folder for screenshots at each step (none by default)
//   POOL_V2_CLICK_LOCAL_CARD=1   serve this checkout's dapp/pool-v2/card.js in place of the deployed one (a fix checked on the live page)
//   [POOL_V2_CLICK_FUND=1] node tests/pool-v2-live-card.browser.mjs
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { secp, keccak_256, sha256, hmac, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { v2IdentityMessage } from '../dapp/identity-message.js';
import { createPoolV2Wallet } from '../dapp/pool-v2/wallet.js';
import { POOL_V2_DEPLOYMENTS } from '../dapp/pool-v2/deployments.js';
import { ASSET } from '../dapp/pool-v2/model.js';
import { formatUnits } from '../dapp/pool-v2/card.js';
import { makeEvmTx } from '../dapp/evm-tx.js';
import { makeEthRpc } from '../fulfiller/pool-v2-relay.mjs';

const CHAIN = 11155111, ETH = ASSET.ETH, UNIT = 10n ** 10n;
const URL_ = process.env.POOL_V2_LIVE_URL || 'https://tacit.finance/?poolv2=1';
const home = (f) => f.replace(/^~/, homedir());
const enc = (s) => new TextEncoder().encode(s);
if (secp.etc && !secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const D = POOL_V2_DEPLOYMENTS[CHAIN];

const stateFile = home(process.env.POOL_V2_CLICK_STATE || '~/.tacit-sepolia-poolv2-click.json');
if (!existsSync(stateFile)) writeFileSync(stateFile, JSON.stringify({ key: bytesToHex(secp.utils.randomPrivateKey()) }), { mode: 0o600 });
const KEY = hexToBytes(JSON.parse(readFileSync(stateFile, 'utf8')).key);
const ADDR = '0x' + bytesToHex(keccak_256(secp.getPublicKey(KEY, false).subarray(1)).subarray(12));
// personal_sign as a browser wallet does it: EIP-191 over the message bytes, r || s || v with v = 27 or 28, low s
const personalSign = (msgHex) => {
  const m = hexToBytes(String(msgHex).replace(/^0x/, ''));
  const s = secp.sign(keccak_256(new Uint8Array([...enc(`\x19Ethereum Signed Message:\n${m.length}`), ...m])), KEY);
  return '0x' + s.r.toString(16).padStart(64, '0') + s.s.toString(16).padStart(64, '0') + (27 + s.recovery).toString(16);
};
const root = hmac(sha256, hexToBytes(personalSign('0x' + bytesToHex(enc(v2IdentityMessage({ netName: 'mainnet' })))).slice(2)), enc('tacit-v2-identity-root'));
const rpc = makeEthRpc([process.env.POOL_V2_SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com'], { timeoutMs: 20e3 });
const memStore = () => { const m = new Map(); return { get: (k) => m.get(k), set: (k, v) => m.set(k, v) }; };
const mine = createPoolV2Wallet({ root, chainId: String(CHAIN), pool: D.contracts.pool, deployBlock: BigInt(D.deployBlock), rpc, relay: null, prove: null, store: memStore() });
console.log(`test wallet ${ADDR}; its pool v2 address ${mine.address.slice(0, 24)}…`);
await mine.sync();
let expectUnits = mine.balance(ETH);

if (process.env.POOL_V2_CLICK_FUND === '1' && expectUnits === 0n) {
  const units = BigInt(process.env.POOL_V2_CLICK_UNITS || 10000);
  const payer = String(JSON.parse(readFileSync(home(process.env.POOL_V2_SMOKE_STATE || '~/.tacit-sepolia-poolv2-smoke.json'), 'utf8')).userKey).replace(/^0x/, ''); // hex, as evm-tx takes it
  const from = '0x' + bytesToHex(keccak_256(secp.getPublicKey(hexToBytes(payer), false).subarray(1)).subarray(12));
  const c = mine.shieldCall(ETH, units, UNIT);
  const [nonce, block, tip, est] = await Promise.all([rpc('eth_getTransactionCount', [from, 'pending']), rpc('eth_getBlockByNumber', ['latest', false]),
    rpc('eth_maxPriorityFeePerGas', []), rpc('eth_estimateGas', [{ from, to: c.to, data: c.data, value: '0x' + c.value.toString(16) }])]);
  const prio = BigInt(tip) > 0n ? BigInt(tip) : 1n;
  const { raw, txHash } = makeEvmTx({ secp, keccak256: keccak_256 }).signEip1559({ chainId: BigInt(CHAIN), nonce: BigInt(nonce), maxPriorityFeePerGas: prio,
    maxFeePerGas: 2n * BigInt(block.baseFeePerGas) + prio, gasLimit: (BigInt(est) * 12n) / 10n, to: c.to, value: c.value, data: c.data }, payer);
  await rpc('eth_sendRawTransaction', [raw]);
  let r = null;
  for (let i = 0; i < 100 && !r; i++) { await new Promise((ok) => setTimeout(ok, 3000)); r = await rpc('eth_getTransactionReceipt', [txHash]).catch(() => null); }
  assert.equal(r?.status, '0x1', `the shield ${txHash} did not land`);
  console.log(`shielded ${units} units to the test wallet's deposit ${c.deposit}: tx ${txHash} block ${Number(r.blockNumber)} gas ${Number(BigInt(r.gasUsed))}`);
  for (let i = 0; i < 20 && mine.balance(ETH) !== units; i++) { await new Promise((ok) => setTimeout(ok, 4000)); await mine.sync(); }
  expectUnits = mine.balance(ETH);
}
const expectText = formatUnits(expectUnits);
console.log(`the card should show ${expectUnits} units (${expectText} ETH)`);

// ---- the browser ----
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || new URL('../node_modules/playwright-core', import.meta.url).pathname);
const browser = await chromium.launch({ headless: true });
const events = [];
const shots = process.env.POOL_V2_CLICK_SHOTS || null;
let shotN = 0;
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.exposeBinding('__clickSign', (_src, msgHex) => personalSign(msgHex));
  await ctx.addInitScript(({ addr }) => {
    window.__csp = [];
    window.__walletAsked = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    const listeners = {};
    const provider = {
      isMetaMask: false,
      async request({ method, params }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [addr];
        if (method === 'eth_chainId') return '0x1';
        if (method === 'net_version') return '1';
        if (method === 'personal_sign') return window.__clickSign(params[0]);
        if (method === 'wallet_requestPermissions' || method === 'wallet_getPermissions') return [{ parentCapability: 'eth_accounts' }];
        // the shield probe: this wallet stays on Ethereum mainnet and sends nothing; it records what the card asked of it
        if (method === 'wallet_switchEthereumChain' || method === 'eth_sendTransaction') {
          window.__walletAsked.push({ method, params, forms: document.querySelectorAll('[data-pv2="shield"]').length, stack: String(new Error().stack).split('\n').slice(2, 7).map((l) => l.trim()).join(' | ') });
          throw Object.assign(new Error('The test wallet refused.'), { code: 4001 });
        }
        throw Object.assign(new Error(`the test wallet does not do ${method}`), { code: 4200 });
      },
      on(ev, fn) { (listeners[ev] ||= []).push(fn); return provider; },
      removeListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); return provider; },
    };
    const detail = Object.freeze({ info: { uuid: '6f1c0f3e-0000-4000-8000-00000000c11c', name: 'Test wallet', icon: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E', rdns: 'finance.tacit.test' }, provider });
    window.ethereum = provider;
    const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', announce);
    announce();
  }, { addr: ADDR });
  // POOL_V2_CLICK_LOCAL_CARD=1: the live page with this checkout's card.js in place of the deployed one (a fix checked before it ships)
  if (process.env.POOL_V2_CLICK_LOCAL_CARD === '1') {
    const local = readFileSync(new URL('../dapp/pool-v2/card.js', import.meta.url), 'utf8');
    await ctx.route(/\/pool-v2\/card\.js(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: 'text/javascript', body: local }));
    console.log('- serving this checkout\'s dapp/pool-v2/card.js in place of the live one');
  }
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') events.push(`console.${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => events.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => events.push(`requestfailed: ${r.url().slice(0, 120)} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) events.push(`http ${r.status()}: ${r.request().method()} ${r.url().slice(0, 160)}`); });
  const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${String(++shotN).padStart(2, '0')}-${name}.png`), fullPage: false }); };
  const step = (s) => console.log(`- ${s}`);

  await page.goto(URL_, { waitUntil: 'domcontentloaded', timeout: 60e3 });
  await page.waitForSelector('#pool-v2', { timeout: 60e3 });
  step('the page mounted the pool v2 section (?poolv2=1)');
  await shot('loaded');
  const cardText = async () => (await page.locator('#pool-v2').innerText()).replace(/\s+/g, ' ').trim();
  step(`before sign-in the card says: "${(await cardText()).slice(0, 200)}"`);

  // sign in through the page's own dialog: Open wallet -> Connect a wallet -> the test wallet in the list (announced by EIP-6963) -> it signs
  await page.locator('[data-signin]').first().click({ timeout: 30e3 });
  await shot('signin-dialog');
  await page.locator('#ws-connect').click({ timeout: 30e3 });
  await shot('wallet-list');
  await page.locator('.ws-provider[data-in="eth"][data-provider="6f1c0f3e-0000-4000-8000-00000000c11c"]').click({ timeout: 30e3 });
  step('picked the test wallet in the page\'s wallet list');
  await page.waitForSelector('#pool-v2 [data-pv2="unlock"]', { timeout: 90e3 });
  step('signed in with the test wallet; the card offers "Unlock pool v2"');
  await shot('signed-in');

  await page.locator('#pool-v2 [data-pv2="unlock"]').click();
  await page.waitForSelector('#pool-v2 [data-pv2="balance"]', { timeout: 90e3 });
  step('unlocked: the card mounted with the v2 root');
  const addr = await page.locator('#pool-v2 [data-pv2="address"]').inputValue();
  assert.equal(addr, mine.address, 'the card shows another pool v2 address than this root gives');
  step('the card\'s pool v2 address is the one computed here from the same signature');
  let bal = '…';
  for (let i = 0; i < 60; i++) {
    bal = (await page.locator('#pool-v2 [data-pv2="balance"]').innerText()).trim();
    if (bal !== '…' && bal === expectText) break;
    await page.waitForTimeout(2000);
  }
  await shot('balance');
  step(`balance shown: "${bal}" ETH (expected ${expectText}); status: "${(await page.locator('#pool-v2 [data-pv2="status"]').innerText()).trim()}"`);
  const csp = await page.evaluate(() => window.__csp);
  console.log(`CSP violations: ${csp.length ? '\n  ' + csp.join('\n  ') : 'none'}`);
  console.log(`console errors/warnings, page errors, failed requests: ${events.length ? '\n  ' + events.join('\n  ') : 'none'}`);
  assert.equal(bal, expectText, 'the card shows another balance than the chain holds for this wallet');
  console.log('ok - the live card read the Sepolia pool and showed this wallet\'s balance');

  // the shield probe: Shield pressed while the wallet is on Ethereum mainnet (chain 0x1) and will not switch. The card must ask to switch
  // and then refuse; it must never ask the wallet to send to the pool's address on mainnet, where that address is empty.
  await page.fill('#pv2-sa', '0.0001');
  await page.locator('#pool-v2 [data-pv2="shield"] button').first().click();
  let say = '';
  for (let i = 0; i < 30 && !/Switch|refused|Shield|wallet/i.test(say = (await page.locator('#pool-v2 [data-pv2="status"]').innerText()).trim()); i++) await page.waitForTimeout(500);
  await page.waitForTimeout(1500);
  say = (await page.locator('#pool-v2 [data-pv2="status"]').innerText()).trim();
  await shot('shield-probe');
  const asked = await page.evaluate(() => window.__walletAsked);
  const sends = asked.filter((a) => a.method === 'eth_sendTransaction');
  console.log(`shield probe (wallet on chain 0x1, will not switch): the card asked ${asked.map((a) => a.method).join(', ') || 'nothing'}; it says "${say}"`);
  for (const a of sends) console.log(`  it asked the wallet to SEND ${JSON.stringify(a.params?.[0]).slice(0, 160)} while the wallet is on mainnet (shield forms on the page: ${a.forms}; asked from: ${a.stack})`);
  assert.equal(sends.length, 0, 'the card asked a wallet on another chain to send to the pool address');
  console.log('ok - the card refused to shield from a wallet on another chain');
} finally {
  await browser.close();
}
