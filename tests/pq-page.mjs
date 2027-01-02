// Drives /pq/ in headless Chromium against a local mainnet fork (anvil): a stand-in wallet signs with throwaway keys, and the page's
// Ethereum node requests are answered by the fork. Checks the stored entry against what the shown words derive, independently.
// Three runs: a plain key on a desktop window (register), a key with an EIP-7702 delegation on a phone window (registerFor), and a
// Tacit PQ ID's root from a stand-in passkey (the backup opens with the PQ ID's own phrase).
//   PLAYWRIGHT=/path/to/node_modules/playwright-core [RPC=<mainnet node>] [SHOTS=<dir>] node tests/pq-page.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync, existsSync, writeFileSync, mkdtempSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ml_dsa44, keccak_256, sha256 } from '../dapp/vendor/tacit-mldsa.min.js';
import { WORDS } from '../dapp/vendor/bip39-english.js';
import { makePqCore, REGISTRY } from '../dapp/pq/core.js';
import { rootToPhrase } from '../dapp/tacit-chain-phrase.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const C = makePqCore({ ml_dsa44, keccak_256, sha256, words: WORDS });
const SITE = new URL('../dapp/', import.meta.url).pathname;
const SHOTS = process.env.SHOTS || null;
const MAINNET = process.env.RPC || 'https://ethereum-rpc.publicnode.com';
const ANVIL = 'http://127.0.0.1:8549';
const NODE_HOSTS = ['tacit-node-gw.onrender.com', '1.rpc.thirdweb.com', 'ethereum-json-rpc.stakely.io', 'rpc.mevblocker.io', 'eth-mainnet.nodereal.io'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim();
const rpc = async (method, params = []) => {
  const r = await (await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), { rpc: r.error });
  return r.result;
};

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = join(SITE, p);
  if (!f.startsWith(SITE) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0);
const BASE = `http://127.0.0.1:${server.address().port}`;
// A fork already on the port (say, left by an interrupted run) would answer instead of a fresh one: stop rather than test against it.
if (await rpc('eth_chainId').then(() => true, () => false)) throw new Error(`something already answers on ${ANVIL}: stop it first`);
const anvil = spawn('anvil', ['--fork-url', MAINNET, '--port', '8549', '--silent'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill());

async function run(browser, { label, delegate, viewport, pqid = null, used = false, change = false, hold = false }) {
  const w = JSON.parse(cast('wallet', 'new', '--json'))[0];
  await rpc('anvil_setBalance', [w.address, '0xde0b6b3a7640000']);
  await rpc('anvil_impersonateAccount', [w.address]);
  if (delegate) await rpc('anvil_setCode', [w.address, '0xef0100' + '22'.repeat(20)]);
  // An account that has sent a transaction has its public key on chain already.
  if (used) await rpc('eth_sendTransaction', [{ from: w.address, to: w.address, value: '0x0' }]);
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  // Any failed load of the page's own files, error or CSP refusal fails the run.
  const missing = [];
  page.on('response', (r) => { if (r.status() === 404) missing.push(new URL(r.url()).pathname); });
  page.on('console', (m) => { if (m.type() === 'error' || /Refused to/.test(m.text())) problems.push(`console: ${m.text()}`); });
  const asked = [];
  await page.exposeFunction('__wallet', async (method, params) => {
    asked.push(method);
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [w.address];
    if (method === 'eth_chainId') return '0x1';
    if (method === 'wallet_switchEthereumChain') return null;
    if (method === 'eth_signTypedData_v4') {
      assert.equal(params[0].toLowerCase(), w.address.toLowerCase());
      const f = join(mkdtempSync(join(tmpdir(), 'pq-td-')), 'td.json'); writeFileSync(f, params[1]);
      return cast('wallet', 'sign', '--private-key', w.private_key, '--data', '--from-file', f);
    }
    if (method === 'eth_sendTransaction') return rpc('eth_sendTransaction', [{ from: params[0].from, to: params[0].to, data: params[0].data }]);
    throw new Error(`wallet: ${method}`);
  });
  await page.addInitScript(() => {
    // a Proxy that passes no unknown keys through, as MetaMask's window.ethereum is (a guard mark left on it once broke connecting)
    const target = { isMetaMask: true, on() {}, removeListener() {}, request: ({ method, params }) => window.__wallet(method, params || []) };
    window.ethereum = new Proxy(target, { get: (t, k) => (typeof k === 'symbol' ? undefined : t[k]) });
  });
  // A stand-in passkey: its PRF output for any salt is the PQ ID root given (authenticator data with the backed-up bit set).
  if (pqid) await page.addInitScript((rootHex) => {
    const root = Uint8Array.from(rootHex.match(/../g).map((x) => parseInt(x, 16)));
    const auth = new Uint8Array(37); auth[32] = 0x1d;
    window.__passkeyAsks = 0;
    navigator.credentials.get = async () => { window.__passkeyAsks++; return { rawId: Uint8Array.of(7, 7, 7).buffer, response: { authenticatorData: auth.buffer }, getClientExtensionResults: () => ({ prf: { results: { first: root.slice().buffer } } }) }; };
  }, C.hex(pqid).slice(2));
  await page.route((u) => NODE_HOSTS.includes(new URL(String(u)).host), async (route) => {
    const body = route.request().postData();
    const r = await fetch(ANVIL, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    await route.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await r.text() });
  });
  await page.route((u) => !String(u).startsWith(BASE) && !NODE_HOSTS.includes(new URL(String(u)).host), (route) => route.fulfill({ status: 204, body: '' }));

  await page.goto(`${BASE}/pq/`);
  await page.getByRole('button', { name: 'Connect wallet' }).click({ timeout: 20000 });
  await page.getByText('Not backed', { exact: false }).waitFor({ timeout: 20000 });
  // A plain key that has never sent a transaction is told registering publishes its public key; others are not.
  const neverSent = page.locator('#p-make .note', { hasText: 'never sent a transaction' });
  assert.equal(await neverSent.count(), !delegate && !used ? 1 : 0, 'the note on an account that has never sent a transaction');
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-1-start.png`), fullPage: true });
  // The site's help button (a round button fixed at the bottom right, as the real one is) steps aside on a phone while it sits over a button of
  // this page, and not otherwise: a stand-in is put over the main button, then over bare page, then the window is made wide.
  if (viewport.width <= 560) {
    await page.waitForTimeout(1500);   // (the real one, when the page has loaded it, is the one used)
    await page.evaluate(() => {
      if (document.getElementById('hw')) return;
      const hw = document.createElement('div'); hw.id = 'hw'; hw.className = 'hw';
      hw.style.cssText = 'position:fixed;z-index:800;width:52px;height:52px;right:16px;bottom:76px';
      hw.innerHTML = '<button class="hw-b" type="button" style="width:52px;height:52px"></button><section id="hw-p" hidden></section>';
      document.body.append(hw);
    });
    const dodging = () => page.evaluate(() => ({ cls: document.documentElement.classList.contains('pq-dodge'), op: getComputedStyle(document.querySelector('#hw .hw-b')).opacity }));
    const over = async (sel) => { const r = await page.locator(sel).first().boundingBox(); await page.evaluate(([y, x]) => { const h = document.getElementById('hw'); h.style.setProperty('bottom', 'auto', 'important'); h.style.right = 'auto'; h.style.top = `${y}px`; h.style.left = `${x}px`; }, [r.y + r.height / 2 - 26, r.x + r.width - 40]); await page.evaluate(() => dispatchEvent(new Event('resize'))); await page.waitForTimeout(500); };
    await page.evaluate(() => scrollTo(0, 0));
    await over('#p-make .btn');
    const covering = await dodging();
    assert.equal(covering.cls, true, 'the help button steps aside while it covers the main button');
    assert.equal(covering.op, '0');
    await over('.hero h1');
    const clear = await dodging();
    const under = await page.evaluate(() => { const r = document.getElementById('hw').getBoundingClientRect(); return [`hw ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)} scroll ${Math.round(scrollY)}`, ...[...document.querySelectorAll('main button, main input, main textarea')].filter((e) => { const q = e.getBoundingClientRect(); return q.width && q.bottom > r.top - 10 && q.top < r.bottom + 10 && q.right > r.left - 10 && q.left < r.right + 10; }).map((e) => { const q = e.getBoundingClientRect(); return `${e.tagName}.${e.className} ${Math.round(q.left)},${Math.round(q.top)} ${Math.round(q.width)}x${Math.round(q.height)}`; })]; });
    assert.equal(clear.cls, false, `and comes back where it covers nothing to tap (under it: ${under.join(', ') || 'nothing'})`);
    assert.equal(clear.op, '1');
    await page.evaluate(() => { const h = document.getElementById('hw'); for (const k of ['top', 'left', 'right', 'bottom']) h.style.removeProperty(k); });
    await page.evaluate(() => dispatchEvent(new Event('resize')));
  }
  let words, E;
  if (pqid) {
    // The PQ ID's phrase, as the Tacit chain's own code writes it, is what the person types back from.
    words = rootToPhrase(pqid).split(' ');
    E = pqid;
    await page.getByRole('button', { name: 'Use my PQ ID' }).click();
    await page.locator('.askw').first().waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => window.__passkeyAsks), 1);
    assert.equal(await page.locator('ol.words').count(), 0, 'the PQ ID phrase is not shown unless asked for');
    assert.match(await page.locator('#p-make .lbl').textContent(), /PQ ID phrase/);
  } else {
    await page.getByRole('button', { name: 'Create backup phrase' }).click();
    words = await page.locator('ol.words li').allTextContents();
    assert.equal(words.length, 24);
    E = C.phraseToEntropy(words.join(' '));
    assert.ok(E, 'shown words are a valid BIP-39 phrase');
    assert.equal(await page.locator('#p-make .note', { hasText: 'not a wallet' }).count(), 1);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-2-words.png`), fullPage: true });
    await page.getByRole('button', { name: 'I wrote them down' }).click();
  }
  const reg = page.locator('#reg');
  assert.equal(await reg.isDisabled(), true);
  const labels = await page.locator('.askw span').allTextContents();
  assert.equal(labels.length, 3);
  // A wrong word keeps the button off.
  await page.fill('#ask-0', 'zzz');
  assert.equal(await reg.isDisabled(), true);
  // (the PQ ID run types each word's first four letters, as people do with a BIP-39 phrase)
  for (let k = 0; k < 3; k++) { const word = words[Number(labels[k].replace('Word ', '')) - 1]; await page.fill(`#ask-${k}`, pqid ? word.slice(0, 4).toUpperCase() : word); }
  assert.equal(await reg.isDisabled(), false);
  assert.equal((await reg.textContent()).trim(), delegate ? 'Sign and register' : 'Register');
  await page.waitForTimeout(600);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-3-confirm.png`), fullPage: true });
  if (hold) {
    // The registration waits in the fork's pool: a reload shows it on its way (not a fresh start), and it lands as the backup.
    await rpc('evm_setAutomine', [false]);
    await reg.click();
    await page.locator('#p-make .room', { hasText: 'Registering' }).waitFor({ timeout: 30000 });
    await page.reload();
    await page.locator('#p-make .room', { hasText: 'Registering' }).waitFor({ timeout: 20000 });
    assert.equal(await page.getByRole('button', { name: 'Create backup phrase' }).count(), 0, 'no second registration offered while one is on its way');
    const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    assert.match(kept, /tacit-pq-sent-v1:/);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-3b-pending.png`), fullPage: true });
    await rpc('evm_mine'); await rpc('evm_setAutomine', [true]);
  } else {
    await reg.click();
  }
  await page.locator('#p-make .room', { hasText: 'Backed' }).waitFor({ timeout: 60000 });
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-4-done.png`), fullPage: true });
  assert.ok(!/tacit-pq-sent-v1:/.test(await page.evaluate(() => JSON.stringify({ ...localStorage }))), 'the record goes once the entry is on chain');

  // Independent check: what the shown words derive is what the registry holds.
  const e = C.decodeEntry(await rpc('eth_call', [{ to: REGISTRY, data: C.encEntryOf(w.address) }, 'latest']));
  const d = C.derive({ entropy: E, account: w.address });
  assert.equal(e.commitment, d.commitment);
  assert.equal(e.rotationHash, d.rotationHash);
  assert.equal(e.alg, 0xd1);
  assert.equal(e.keyAuthorized, true);
  assert.equal(await page.locator('ol.words').count(), 0, 'words are gone from the page');
  assert.ok(asked.includes(delegate ? 'eth_signTypedData_v4' : 'eth_sendTransaction'));
  if (!delegate) assert.ok(!asked.includes('eth_signTypedData_v4'));

  // Look up + phrase check.
  await page.locator('#look-out .kv', { hasText: 'Scheme' }).waitFor({ timeout: 20000 });
  await page.locator('#p-look summary').click();
  await page.fill('#check-in', words.join(' '));
  await page.getByRole('button', { name: 'Check against this backup' }).click();
  await page.locator('#check-out', { hasText: 'matches the backup' }).waitFor({ timeout: 10000 });
  assert.equal(await page.inputValue('#check-in'), '', 'the phrase box is cleared');
  const other = C.entropyToPhrase(C.freshEntropy()).join(' ');
  await page.fill('#check-in', other);
  await page.getByRole('button', { name: 'Check against this backup' }).click();
  await page.locator('#check-out', { hasText: 'does not match' }).waitFor({ timeout: 10000 });
  await page.fill('#check-in', words.slice(0, 23).join(' ') + ' qqq');
  await page.getByRole('button', { name: 'Check against this backup' }).click();
  await page.locator('#check-out', { hasText: 'Not in the word list' }).waitFor({ timeout: 10000 });
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-5-look.png`), fullPage: true });

  let next = null;
  if (change) {
    // Changing the key: the backup's words, a new phrase, the seal; a week later on the fork, both phrases again and the reveal.
    await page.getByRole('button', { name: 'Change the backup key' }).click();
    await page.fill('#rot-old', C.entropyToPhrase(C.freshEntropy()).join(' '));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('#p-make .status', { hasText: 'do not open this backup' }).waitFor({ timeout: 10000 });
    await page.fill('#rot-old', words.join(' '));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Make a new phrase' }).click();
    const nw = await page.locator('ol.words li').allTextContents();
    next = C.phraseToEntropy(nw.join(' '));
    assert.ok(next);
    await page.getByRole('button', { name: 'I wrote them down' }).click();
    const askL = await page.locator('.askw span').allTextContents();
    for (let k = 0; k < 3; k++) await page.fill(`#ask-${k}`, nw[Number(askL[k].replace('Word ', '')) - 1]);
    await page.locator('#rot-go').click();
    await page.getByRole('button', { name: 'Seal the change' }).click();
    await page.locator('#p-make .kv', { hasText: 'Finish from' }).waitFor({ timeout: 30000 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-6-sealed.png`), fullPage: true });
    const r = C.rotation({ entropy: E, next, account: w.address, nonce: 0 });
    assert.notEqual(Number(BigInt(await rpc('eth_call', [{ to: REGISTRY, data: C.encSealedAt(r.seal) }, 'latest']))), 0, 'the seal the page sent is the one the registry needs');
    await page.getByRole('button', { name: 'Done for now' }).click();
    // A week passes on the fork; the person comes back with both phrases.
    await rpc('evm_increaseTime', [7 * 24 * 3600 + 60]); await rpc('evm_mine');
    await page.getByRole('button', { name: 'Change the backup key' }).click();
    await page.fill('#rot-old', words.join(' '));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'I already have the new phrase' }).click();
    await page.fill('#rot-new', nw.join(' '));
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('button', { name: 'Finish the change' }).click();
    await page.locator('#p-make .callout', { hasText: 'Changed' }).waitFor({ timeout: 30000 });
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${label}-7-changed.png`), fullPage: true });
    const e2 = C.decodeEntry(await rpc('eth_call', [{ to: REGISTRY, data: C.encEntryOf(w.address) }, 'latest']));
    const d2 = C.derive({ entropy: next, account: w.address, nonce: 1 });
    assert.equal(e2.commitment, d2.commitment);
    assert.equal(e2.rotationHash, d2.rotationHash);
    assert.equal(e2.nonce, 1);
    assert.equal(e2.registeredAt, e.registeredAt, 'a change keeps the registration date');
    assert.equal(await page.locator('textarea').evaluateAll((ts) => ts.map((t) => t.value).join('')), '', 'no phrase left in a box');
  }

  // Storage holds nothing of either phrase.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
  for (const word of new Set([...words, ...(next ? C.entropyToPhrase(next) : [])])) if (word.length > 4) assert.ok(!stored.includes(word), 'no phrase word in storage');
  assert.deepEqual(problems, []);
  assert.deepEqual(missing, [], 'a file the page loads is missing');
  await ctx.close();
  console.log(`ok ${label}: registered, entry matches the words, phrase check, no console errors`);
}

try {
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  for (let i = 0; i < 60; i++) { try { await rpc('eth_chainId'); break; } catch { await sleep(1000); } }
  const browser = await chromium.launch();
  try {
    await run(browser, { label: 'eoa-desktop', delegate: false, viewport: { width: 1280, height: 900 }, change: true });
    await run(browser, { label: '7702-phone', delegate: true, viewport: { width: 390, height: 844 } });
    await run(browser, { label: 'pqid-desktop', delegate: false, viewport: { width: 1280, height: 900 }, pqid: C.freshEntropy(), used: true, hold: true });
  } finally { await browser.close(); }
} finally {
  anvil.kill(); server.close();
}
