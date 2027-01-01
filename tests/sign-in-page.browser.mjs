// The one sign-in and the one connect sheet (dapp/sign-in.js, dapp/trade/sign-in.js) on real pages, in a real browser: the wallets here sign with real keys, the
// passkey is a virtual authenticator with PRF, and the phone is the stand-in of wc-fake.mjs. Every request off this machine is refused.
// Run: [PLAYWRIGHT=…] [PW_EXE=<chromium>] [SHOTS=<folder>] node tests/sign-in-page.browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as secp from '@noble/secp256k1';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { keccak_256 } from '@noble/hashes/sha3';
import { useWcFake } from './wc-fake.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = fileURLToPath(new URL('../dapp/', import.meta.url)), SHOTS = process.env.SHOTS || '';
secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
const utf8 = (s) => new TextEncoder().encode(s), hex = (b) => Buffer.from(b).toString('hex'), unhex = (s) => new Uint8Array(Buffer.from(String(s).replace(/^0x/, ''), 'hex'));
const keyOf = (name) => sha256(utf8(name));
const addressOf = (priv) => '0x' + hex(keccak_256(secp.getPublicKey(priv, false).slice(1)).slice(12));
function personalSign(priv, messageHex) {
  const m = unhex(messageHex), s = secp.sign(keccak_256(secp.etc.concatBytes(utf8(`\x19Ethereum Signed Message:\n${m.length}`), m)), priv);
  return '0x' + hex(s.toCompactRawBytes()) + (27 + s.recovery).toString(16);
}
function bitcoinSign(priv, text) {
  const m = utf8(text), head = m.length < 253 ? [m.length] : [253, m.length & 255, m.length >> 8];
  const s = secp.sign(sha256(sha256(secp.etc.concatBytes(utf8('\x18Bitcoin Signed Message:\n'), Uint8Array.from(head), m))), priv);
  return Buffer.from([39 + s.recovery, ...s.toCompactRawBytes()]).toString('base64');
}
const ETH = { a: keyOf('first account'), b: keyOf('second account') };
const pubOf = (priv) => hex(secp.getPublicKey(priv, true));
async function sealed(priv, pass) {
  const c = globalThis.crypto.subtle, salt = new Uint8Array(16).fill(7), iv = new Uint8Array(12).fill(9);
  const aes = await c.deriveKey({ name: 'PBKDF2', salt, iterations: 200000, hash: 'SHA-256' }, await c.importKey('raw', utf8(pass), 'PBKDF2', false, ['deriveKey']), { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  return JSON.stringify({ v: 1, kdf: 'pbkdf2', iter: 200000, salt: hex(salt), iv: hex(iv), ct: hex(new Uint8Array(await c.encrypt({ name: 'AES-GCM', iv }, aes, priv))), pub: pubOf(priv) });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const site = createServer((q, r) => {
  let f = join(DAPP, decodeURIComponent(new URL(q.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!f.startsWith(DAPP) || !existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); r.end(readFileSync(f));
});
await new Promise((go) => site.listen(0, '127.0.0.1', go));
const base = `http://localhost:${site.address().port}`;
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {});

// Runs before the page's own code: the wallets. `window.__w` is how the test answers for the person: 'yes' at once, 'no', or 'hold' until `__w.let()`.
const WALLETS = `(${function wallets({ eth, btc }) {
  const W = window.__w = { mode: 'yes', asked: [], held: [], let() { const h = W.held; W.held = []; h.forEach((f) => f()); } };
  const person = async (what) => {
    W.asked.push(what);
    if (W.mode === 'hold') await new Promise((go) => W.held.push(go));
    if (W.mode === 'no') throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
  };
  for (const [i, { name, rdns, account, known }] of eth.entries()) {
    const on = {}, kept = 'wallet open ' + i; let open = !!known || !!sessionStorage.getItem(kept);
    const provider = {
      on(e, f) { (on[e] ||= []).push(f); return provider; }, removeListener(e, f) { on[e] = (on[e] || []).filter((x) => x !== f); return provider; },
      async request({ method, params }) {
        if (method === 'eth_chainId') return '0x1';
        if (method === 'eth_accounts') return open ? [account] : [];
        if (method === 'eth_requestAccounts') { if (!open) { await person(name + ' connect'); open = true; sessionStorage.setItem(kept, 1); } return [account]; }
        if (method === 'personal_sign') { await person(name + ' sign'); return window.__ethSign(account, params[0]); }
        if (method === 'eth_getCode') return '0x';
        if (method === 'wallet_revokePermissions') { open = false; sessionStorage.removeItem(kept); return null; }
        throw Object.assign(new Error('the method does not exist'), { code: -32601 });
      },
    };
    const detail = Object.freeze({ info: { uuid: 'wallet-' + i, name, rdns, icon: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" rx="2" fill="#57c"/></svg>') }, provider });
    if (!i) window.ethereum = provider;
    const say = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
    window.addEventListener('eip6963:requestProvider', say); say();
  }
  if (btc) {
    let open = false;
    window.unisat = window.unisat_wallet = { on() {}, removeListener() {}, getNetwork: async () => 'livenet', getAccounts: async () => (open ? [btc.address] : []), getPublicKey: async () => btc.pubHex,
      async requestAccounts() { if (!open) await person('UniSat connect'); open = true; return [btc.address]; },
      async signMessage(text) { await person('UniSat sign'); return window.__btcSign(text); } };
  }
}})`;

// `held`: the page's own scripts are on their way until `release()`, those the page is drawn with apart
async function visit(path, { eth = [], btc = false, phone = false, storage = {}, passkey = false, wc = false, held = false } = {}) {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1180, height: 800 }, isMobile: phone, hasTouch: phone, serviceWorkers: 'block' });
  await ctx.route((u) => u.hostname !== 'localhost', (r) => r.abort());
  await ctx.addInitScript(() => { Object.defineProperty(window, 'WebSocket', { value: undefined }); });   // relays too: context.route does not see a socket
  if (wc) await useWcFake(ctx, { account: addressOf(ETH.b) });
  const byAddress = new Map(Object.values(ETH).map((k) => [addressOf(k), k]));
  await ctx.exposeFunction('__ethSign', (account, message) => personalSign(byAddress.get(account), message));
  const bk = keyOf('bitcoin account');
  await ctx.exposeFunction('__btcSign', (text) => bitcoinSign(bk, text));
  const BTC = { pubHex: hex(secp.getPublicKey(bk, true)), address: process.env.BTC_ADDRESS || btcAddress(bk) };
  await ctx.addInitScript(`${WALLETS}(${JSON.stringify({ eth: eth.map((w) => ({ account: addressOf(ETH.a), ...w })), btc: btc ? BTC : null })})`);
  await ctx.addInitScript((s) => { if (!sessionStorage.getItem('__seeded')) { sessionStorage.setItem('__seeded', '1'); for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); } }, storage);
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy|Refused to/i.test(m.text()) && !/connect-src/.test(m.text())) errors.push(m.text()); });
  if (passkey) {
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true, ...passkey } });
  }
  let release = null;
  if (held) { const go = new Promise((r) => { release = r; }); await ctx.route((u) => u.hostname === 'localhost' && /\.js$/.test(u.pathname) && !/(early|front-route)\.js$/.test(u.pathname), (r) => go.then(() => r.continue()).catch(() => {})); }
  await page.goto(base + path, { waitUntil: held ? 'commit' : 'load' });
  return { ctx, page, errors, release };
}
// A mainnet segwit address of a key, by the page's own encoder is not at hand here: bech32 over hash160.
function btcAddress(priv, pub = secp.getPublicKey(priv, true)) {
  const { ripemd160 } = btcAddress; const h = ripemd160(sha256(pub)), C = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const five = []; let acc = 0, bits = 0; for (const b of h) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; five.push((acc >> bits) & 31); } }
  const d = [0, ...five], poly = (v) => { let c = 1; for (const x of v) { const t = c >> 25; c = ((c & 0x1ffffff) << 5) ^ x; [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((t >> i) & 1) c ^= g; }); } return c; };
  const exp = [3, 3, 0, 2, 3], p = poly([...exp, ...d, 0, 0, 0, 0, 0, 0]) ^ 1;
  return 'bc1' + [...d, ...[0, 1, 2, 3, 4, 5].map((i) => (p >> (5 * (5 - i))) & 31)].map((i) => C[i]).join('');
}
btcAddress.ripemd160 = (await import('@noble/hashes/ripemd160')).ripemd160;

let n = 0, bad = 0;
const ok = (cond, name) => { n++; if (!cond) bad++; console.log(`${cond ? 'ok' : 'NOT OK'} ${n} - ${name}`); };
const D = 'dialog.bsheet[open]', F = '#sheet-wallet[open]', see = (p, s, o) => p.waitForSelector(s, { timeout: 20000, ...o });
const title = (p) => p.locator(`${D} h2`).innerText();
const body = async (p, at = `${D} .bsheet-body`) => (await p.locator(at).innerText()).replace(/\s+/g, ' ').trim();
const ways = (p, d = D) => p.$$eval(`${d} [data-in]`, (b) => b.map((x) => x.dataset.in + (x.dataset.provider ? ':' + x.dataset.provider : '')));
const closed = (p) => p.waitForFunction(() => !document.querySelector('dialog.bsheet'), null, { timeout: 20000 });
const label = (p) => p.locator('#wallet-label').innerText();
const shot = async (p, name) => { if (SHOTS) { await p.waitForTimeout(260); await p.screenshot({ path: join(SHOTS, `${name}.png`) }); } };
const asked = (p) => p.evaluate(() => window.__w.asked.splice(0));
const mode = (p, m) => p.evaluate((x) => { window.__w.mode = x; }, m);
const heldBy = (p, what) => p.waitForFunction((w) => window.__w.held.length && window.__w.asked.at(-1) === w, what, { timeout: 20000 });
const letGo = (p) => p.evaluate(() => window.__w.let());
const record = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('tacit-trade-id-v1') || 'null'));
const fits = (p, sheet = D) => p.evaluate((d) => { const s = document.querySelector(d), b = s.querySelector('.bsheet-body > *, #wallet-body > *'), i = s.querySelector('.bsheet-in, .sheet-in').getBoundingClientRect(), w = b.getBoundingClientRect(); return s.scrollWidth <= s.clientWidth && w.width >= i.width - 52 && document.documentElement.scrollWidth <= innerWidth; }, sheet);
const MM = { name: 'MetaMask', rdns: 'io.metamask' }, RABBY = { name: 'Rabby Wallet', rdns: 'io.rabby', account: addressOf(ETH.b) };
const signedIn = (p) => p.waitForFunction(() => document.querySelector('#wallet-label').textContent === 'Signed in', null, { timeout: 20000 });
const shortA = (a) => a.slice(0, 6).toLowerCase();
// the front page's own wallet sheet, which holds the same view
const gone = (p) => p.waitForFunction(() => !document.querySelector('#sheet-wallet').open, null, { timeout: 20000 });
const opened = (p) => p.waitForFunction(() => document.querySelector('#wallet').getAttribute('aria-haspopup') === 'menu', null, { timeout: 20000 });
const locked = (p) => p.waitForFunction(() => document.querySelector('#wallet').getAttribute('aria-haspopup') === 'dialog', null, { timeout: 20000 });
const openWallet = async (p) => { await p.click('#wallet'); await p.click('#acct-pop [data-acct="wallet"]'); await see(p, `${F} #w-lock`); };

const parts = {
  // ── connecting ──
  async 'connect: no wallet'() {
    for (const phone of [false, true]) {
      const { page, ctx, errors } = await visit('/trade/', { phone, wc: true }), at = phone ? 'phone' : 'desk';
      await page.click('#wallet-chip'); await see(page, `${D} [data-in="wc"]`); await shot(page, `connect-none-${at}`);
      ok(await title(page) === 'Connect a wallet' && (await ways(page)).join() === 'wc:MetaMask,wc:Rainbow,wc:Trust Wallet,wc', `${at}: a browser with no wallet lists the wallet apps, and any other by WalletConnect`);
      ok(await fits(page), `${at}: and the sheet is as wide as what is in it`);
      await page.click(`${D} [data-in="wc"][data-provider=""]`);
      await see(page, `${D} .wc-qr svg`, { state: 'attached' }); await shot(page, `connect-code-${at}`);
      ok((await page.$$('dialog[open]')).length === 1, `${at}: its code shows in the same sheet`);
      await page.click(`${D} .bsheet-side`); await see(page, `${D} [data-in="wc"]`);
      ok(await page.evaluate(() => window.__wcfake.cancelled) === 1, `${at}: Back returns to the list and gives the code up`);
      await page.click(`${D} [data-in="wc"][data-provider="Rainbow"]`); await see(page, `${D} [data-pair]`); await shot(page, `connect-app-${at}`);
      await page.waitForFunction(() => window.__wcfake.approve); await page.evaluate(() => window.__wcfake.approve());
      await closed(page);
      ok((await label(page)).toLowerCase().startsWith(shortA(addressOf(ETH.b))), `${at}: approved on the phone, the account is connected and the sheet is gone`);
      ok(!errors.length, `${at}: no errors (${errors.join(' | ')})`);
      await ctx.close();
    }
  },
  async 'connect: one wallet'() {
    const { page, ctx, errors } = await visit('/trade/', { eth: [MM] });
    await mode(page, 'hold'); await page.click('#wallet-chip'); await heldBy(page, 'MetaMask connect'); await shot(page, 'connect-wait');
    ok(/MetaMask/.test(await body(page)) && (await ways(page)).length === 0, `one wallet is asked at once, and the sheet says so ("${await body(page)}")`);
    await page.click(`${D} [data-cancel]`); await see(page, `${D} [data-in="eth"]`);
    await letGo(page); await page.waitForTimeout(150);
    ok(await label(page) === 'Connect', 'after Cancel, an approval that comes late connects nothing');
    await page.keyboard.press('Escape'); await closed(page);
    ok(await page.evaluate(() => document.activeElement?.id) === 'wallet-chip', 'Escape closes the sheet, and the focus is back on the chip');
    await asked(page); await mode(page, 'yes'); await page.click('#wallet-chip');
    await page.waitForFunction(() => /^0x/.test(document.querySelector('#wallet-label').textContent));
    ok((await asked(page)).length === 0, 'a wallet that knows this site connects with nothing asked');
    await page.click('#wallet-chip'); await see(page, `${D} [data-leave]`); await shot(page, 'account');
    ok((await body(page)).toLowerCase().includes(addressOf(ETH.a)), 'the account sheet has the whole address');
    await page.click(`${D} [data-leave]`); await page.waitForFunction(() => document.querySelector('#wallet-label').textContent === 'Connect');
    await mode(page, 'no'); await page.click('#wallet-chip'); await see(page, `${D} [data-again]`); await shot(page, 'connect-refused');
    ok(/Not connected/.test(await body(page)), 'a refusal is said as one');
    await mode(page, 'yes'); await page.click(`${D} [data-again]`); await closed(page);
    ok(/^0x/.test(await label(page)), 'and Try again asks the same wallet');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'connect: two wallets'() {
    const { page, ctx, errors } = await visit('/trade/', { eth: [MM, RABBY], wc: true });
    await page.click('#wallet-chip'); await see(page, `${D} [data-in="eth"]`); await shot(page, 'connect-two');
    const w = await ways(page);
    ok(w[0] === 'eth:wallet-0' && w[1] === 'eth:wallet-1' && !w.includes('wc:MetaMask'), `the wallets here come first, and one that is here is not offered again as an app (${w.join(', ')})`);
    await page.click(`${D} [data-provider="wallet-1"]`); await closed(page);
    ok((await label(page)).toLowerCase().startsWith(shortA(addressOf(ETH.b))) && (await asked(page)).join() === 'Rabby Wallet connect', 'the one chosen is the one asked');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },

  // ── signing in ──
  async 'sign in: an Ethereum wallet'() {
    const { page, ctx, errors } = await visit('/fast/', { eth: [MM] });
    await page.click('#wallet'); await see(page, `${D} [data-in="eth"]`); await shot(page, 'first-visit-desk');
    ok((await ways(page)).join() === 'eth:wallet-0,more,new,passkey,paste', `a first visit offers the wallet here, others, and a passkey (${(await ways(page)).join(', ')})`);
    ok(/Continue with MetaMask/.test(await body(page)) && await fits(page), 'by name');
    await page.click(`${D} .bsheet-side`); await see(page, '#ws-help-view'); await shot(page, 'help'); await page.click(`${D} .bsheet-side`); await see(page, `${D} [data-in="eth"]`);
    await mode(page, 'hold'); await page.click(`${D} [data-in="eth"]`);
    await heldBy(page, 'MetaMask connect'); await shot(page, 'wait-connect'); await letGo(page);
    await heldBy(page, 'MetaMask sign'); await shot(page, 'wait-sign-1'); const one = await body(page);
    await letGo(page); await page.waitForFunction(() => window.__w.asked.filter((x) => /sign/.test(x)).length === 2); await page.waitForTimeout(50); await shot(page, 'wait-sign-2');
    ok(await page.getAttribute(`${D} .si-steps`, 'aria-label') === 'Signature 2 of 2' && one !== await body(page), 'the first time it asks for two signatures, and says which one this is');
    await page.click(`${D} [data-cancel]`); await see(page, `${D} [data-in="more"]`); await letGo(page); await page.waitForTimeout(200);
    ok(await label(page) === 'Sign in' && !(await record(page)), 'cancelled on the second, a late signature opens nothing and keeps nothing');
    await mode(page, 'no'); await page.click(`${D} [data-in="eth"]`); await see(page, `${D} [data-again]`); await shot(page, 'refused');
    await mode(page, 'yes'); await page.click(`${D} [data-again]`); await closed(page); await signedIn(page);
    const k = await record(page);
    const want = await page.evaluate(async (account) => { const [d, p, m] = await Promise.all([import('/vendor/tacit-deps.min.js'), import('/prf-wallet.js'), import('/identity-message.js')]);
      const sig = await window.__ethSign(account, d.bytesToHex(new TextEncoder().encode(m.identityMessage({ netName: 'mainnet' })))), priv = p.prfBytesToScalar(d.sha256(d.hexToBytes(sig.slice(2))));
      return d.bytesToHex(d.secp.getPublicKey(priv, true)); }, addressOf(ETH.a));
    ok(k.mode === 'eth' && k.pubHex === want && k.address === addressOf(ETH.a) && !('priv' in k), 'the key is the one this signature has always opened, and only its public record is kept');
    // the next visit
    await asked(page); await page.click('#wallet'); await page.waitForFunction(() => document.querySelector('#wallet-label').textContent === 'Sign in');
    await page.reload({ waitUntil: 'load' }); await mode(page, 'hold');
    await page.click('#wallet'); await heldBy(page, 'MetaMask sign');
    ok((await asked(page)).join() === 'MetaMask sign', 'on the next visit the press asks the wallet for its one signature, with nothing to choose first');
    await shot(page, 'return-wait'); await page.click(`${D} [data-cancel]`); await see(page, '#ws-remembered'); await shot(page, 'return-home-desk');
    ok(/Open your wallet/.test(await title(page)) && (await ways(page)).join() === 'known', 'and Cancel shows which wallet it was');
    await mode(page, 'yes'); await letGo(page); await page.click(`${D} [data-in="known"]`); await closed(page); await signedIn(page);
    ok((await record(page)).pubHex === want, 'and it opens the same key');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sign in: a Bitcoin wallet'() {
    const { page, ctx, errors } = await visit('/fast/', { eth: [MM], btc: true });
    await page.click('#wallet'); await see(page, `${D} [data-in="btc"]`); await shot(page, 'first-visit-both');
    ok(/Continue with MetaMask Ethereum .*Continue with UniSat Bitcoin/.test(await body(page)), 'with both kinds of wallet here, each says its chain');
    await page.click(`${D} [data-in="more"]`); await see(page, '#ws-providers'); await shot(page, 'other-wallets-desk');
    await page.click(`${D} .bsheet-side`); await see(page, '#ws-entry');
    await page.click(`${D} [data-in="btc"]`); await closed(page); await signedIn(page);
    const k = await record(page);
    ok(k.mode === 'btc' && /^bc1q/.test(k.address) && k.btc.provider === 'unisat' && !/"priv"/.test(JSON.stringify(k)), 'UniSat opens a key, kept by its public record');
    ok(!(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /\/tacit\.js|satsconnect/.test(r.name)))), 'without tacit.js or a connector library');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sign in: a private key'() {
    const priv = hex(keyOf('a key typed in'));
    const { page, ctx, errors } = await visit('/fast/', { phone: true });
    await page.click('#wallet'); await see(page, `${D} [data-in="paste"]`); await shot(page, 'first-visit-phone');
    await page.click(`${D} [data-in="more"]`); await see(page, '#ws-providers'); await shot(page, 'other-wallets-phone'); await page.click(`${D} .bsheet-side`); await see(page, '#ws-entry');
    await page.click(`${D} [data-in="paste"]`); await page.fill('#ws-hex', 'zz'); await page.click(`${D} [data-in="key"]`);
    await page.waitForFunction(() => document.querySelector('#ws-key-error').textContent); await shot(page, 'paste-wrong');
    ok(/64 characters/.test(await body(page)) && await page.getAttribute('#ws-hex', 'aria-invalid') === 'true', 'what is not a key is refused, and says what one looks like');
    await page.fill('#ws-hex', priv); await page.press('#ws-hex', 'Enter'); await closed(page); await signedIn(page);
    ok(!(await page.evaluate((h) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(h), priv)) && !(await record(page)), 'a key opens with Enter, and is not written down anywhere in the clear');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sign in: a key saved in this browser'() {
    const priv = keyOf('a saved key'), pub = pubOf(priv);
    const { page, ctx, errors } = await visit('/fast/', { eth: [MM], storage: { 'tacit-wallet-v1:mainnet': await sealed(priv, 'open sesame') } });
    await page.click('#wallet'); await see(page, '#ws-pass'); await shot(page, 'passphrase');
    await page.fill('#ws-pass', 'wrong'); await page.press('#ws-pass', 'Enter'); await page.waitForFunction(() => document.querySelector('#ws-key-error')?.textContent); await shot(page, 'passphrase-wrong');
    ok(/did not open your key/.test(await body(page)), 'a wrong passphrase is said where it was typed, and can be typed again');
    await page.fill('#ws-pass', 'open sesame'); await page.click('#ws-pass-go'); await closed(page); await signedIn(page);
    ok((await record(page)).pubHex === pub, 'the right one opens the key saved here');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('tacit-wallet-v1:mainnet')).iter === 600000, null, { timeout: 15000 });
    ok(true, 'which is then kept under today’s number of rounds');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sign in: several keys saved in this browser'() {
    const [own, one, two] = ['a saved key', 'a key for one account', 'a key for another'].map(keyOf), at = ['one', 'two'].map((x) => btcAddress(keyOf('bitcoin account ' + x)));
    const { page, ctx, errors } = await visit('/fast/', { eth: [MM], storage: { 'tacit-wallet-v1:mainnet': await sealed(own, 'first'), [`tacit-wallet-v1:mainnet:by:${at[0]}`]: await sealed(one, 'second'), [`tacit-wallet-v1:mainnet:by:${at[1]}`]: await sealed(two, 'third') } });
    await page.click('#wallet'); await see(page, '#ws-pass'); await page.click(`${D} .bsheet-side`); await see(page, '#ws-remembered');
    await page.click('#ws-other'); await page.click(`${D} [data-in="saved"]`); await see(page, `${D} [data-in="kept"]`); await shot(page, 'saved-several');
    ok(await title(page) === 'Saved in this browser' && (await ways(page)).sort().join() === at.map((a) => `kept:${a}`).sort().join(), `every other key saved here is listed by the account it was made for (${(await ways(page)).join(', ')})`);
    await page.click(`${D} [data-in="kept"][data-provider="${at[1]}"]`); await see(page, '#ws-pass'); await page.fill('#ws-pass', 'third'); await page.press('#ws-pass', 'Enter'); await closed(page); await signedIn(page);
    const k = await record(page);
    ok(k.mode === 'ext' && k.pubHex === pubOf(two) && k.address === at[1], 'and the one chosen opens with its own passphrase');
    await page.click('#wallet'); await page.reload({ waitUntil: 'load' }); await page.click('#wallet'); await see(page, `${D} [data-in="other"]`);
    ok((await ways(page)).join() === 'known,other' && /Key funded by bc1q/.test(await page.innerText(`${D} [data-in="other"]`)), 'the next visit offers it beside the key the site has of its own');
    await page.click(`${D} [data-in="other"]`); await see(page, '#ws-pass'); await page.fill('#ws-pass', 'third'); await page.press('#ws-pass', 'Enter'); await closed(page); await signedIn(page);
    ok((await record(page)).pubHex === pubOf(two), 'and it opens the same one');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sign in: a passkey'() {
    const { page, ctx, errors } = await visit('/fast/', { phone: true, passkey: {} });
    await page.click('#wallet'); await page.click(`${D} [data-in="new"]`); await see(page, `${D} [data-later]`); await shot(page, 'keep-copy');
    ok(await title(page) === 'Keep a copy', 'a passkey that lives on this device alone offers a copy of its key once');
    await page.click(`${D} [data-show]`); const shown = await page.innerText(`${D} .si-key`); await shot(page, 'keep-copy-shown');
    await page.click(`${D} [data-later]`); await closed(page); await signedIn(page);
    const k = await record(page);
    ok(k.mode === 'passkey' && hex(secp.getPublicKey(unhex(shown.trim()), true)) === k.pubHex, 'which is the key it opened');
    await page.click('#wallet'); await page.reload({ waitUntil: 'load' }); await page.click('#wallet'); await closed(page).catch(() => {}); await signedIn(page);
    ok((await record(page)).pubHex === k.pubHex, 'the next visit opens the same key with one press');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sign in: locked in another tab with a key on screen'() {
    const { page, ctx, errors } = await visit('/fast/', { passkey: {} });
    await page.click('#wallet'); await page.click(`${D} [data-in="new"]`); await see(page, `${D} [data-later]`); await page.click(`${D} [data-show]`);
    const shown = (await page.innerText(`${D} .si-key`)).trim(), there = await ctx.newPage();
    await there.goto(`${base}/fast/`, { waitUntil: 'load' }); await signedIn(there); await there.click('#wallet');
    await see(page, `${D} [data-in="known"]`); await shot(page, 'keep-copy-locked');
    ok(shown.length === 64 && !(await page.content()).includes(shown), 'the key leaves the screen as the wallet is locked');
    ok(await label(page) !== 'Signed in', `and the page is signed out with it (${await label(page)})`);
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
};

Object.assign(parts, {
  // ── the front page ──
  async 'front page: a payment link'() {
    const card = (p) => p.evaluate(() => `${document.querySelector('#hx-rcpt')?.value}|${document.querySelector('#hx-amt')?.value}`);
    for (const typed of [false, true]) {
      const { page, ctx, errors } = await visit('/#card=send:ctac&to=linked.wei&amt=30', { eth: [MM] });
      await see(page, `${F} [data-in="eth"]`);
      if (typed) { await page.keyboard.press('Escape'); await gone(page); await page.fill('#hx-rcpt', 'typed.wei'); await page.fill('#hx-amt', '5'); await page.click('#wallet'); await see(page, `${F} [data-in="eth"]`); }
      await page.click(`${F} [data-in="eth"]`); await gone(page); await opened(page);
      await page.waitForFunction((x) => `${document.querySelector('#hx-rcpt')?.value}|${document.querySelector('#hx-amt')?.value}` === x, typed ? 'typed.wei|5' : 'linked.wei|30', { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(300); await shot(page, `front-link-${typed ? 'typed' : 'kept'}`);
      ok(await card(page) === (typed ? 'typed.wei|5' : 'linked.wei|30'), typed ? `what was typed over a payment link stands once the wallet is open (${await card(page)})` : `a payment link fills the card in once the wallet is open (${await card(page)})`);
      ok(!errors.length, `no errors (${errors.join(' | ')})`);
      await ctx.close();
    }
  },
  async 'front page: first visit'() {
    for (const phone of [false, true]) {
      const { page, ctx, errors } = await visit('/', { phone, eth: phone ? [] : [MM], btc: !phone, wc: true }), at = phone ? 'phone' : 'desk', priv = hex(keyOf('a key typed in here'));
      ok(await label(page) === 'Sign in', `${at}: the chip says Sign in`);
      await page.click('#wallet'); await see(page, `${F} [data-in="paste"]`); await shot(page, `front-first-${at}`);
      ok((await ways(page, F)).join() === (phone ? 'new,more,passkey,paste' : 'eth:wallet-0,btc:unisat,more,new,passkey,paste'), `${at}: its wallet sheet has the same ways in as every page (${(await ways(page, F)).join(', ')})`);
      ok(await fits(page, F), `${at}: as wide as the sheet`);
      ok((await asked(page)).length === 0, `${at}: and no wallet is asked before one is chosen`);
      await page.click(`${F} #ws-help`); await see(page, '#ws-help-view'); await shot(page, `front-help-${at}`); await page.click(`${F} #ws-back`); await see(page, `${F} [data-in="paste"]`);
      await page.click(`${F} [data-in="paste"]`); await page.fill('#ws-hex', priv); await page.press('#ws-hex', 'Enter'); await gone(page); await opened(page);
      ok(/tacit1|…/.test(await label(page)), `${at}: a key opens, the sheet closes, and the chip has the Tacit address (${await label(page)})`);
      ok(!(await page.evaluate((h) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(h), priv)), `${at}: and it is not written down in the clear`);
      await openWallet(page); await shot(page, `front-open-${at}`);
      ok(await page.innerText('#wallet-h') === 'Wallet' && await page.isHidden('#ws-back') && await page.isHidden('#ws-help'), `${at}: then the sheet is the open wallet's`);
      ok(!errors.length, `${at}: no errors (${errors.join(' | ')})`);
      await ctx.close();
    }
  },
  async 'front page: an Ethereum wallet'() {
    const { page, ctx, errors } = await visit('/', { eth: [MM] });
    await page.click('#wallet'); await see(page, `${F} [data-in="eth"]`);
    await mode(page, 'hold'); await page.click(`${F} [data-in="eth"]`);
    await heldBy(page, 'MetaMask connect'); await shot(page, 'front-wait'); await letGo(page); await heldBy(page, 'MetaMask sign');
    await page.click(`${F} [data-cancel]`); await see(page, `${F} [data-in="eth"]`); await letGo(page); await page.waitForTimeout(200);
    ok(await page.getAttribute('#wallet', 'aria-haspopup') === 'dialog', 'cancelled, a late signature opens nothing');
    await mode(page, 'yes'); await page.click(`${F} [data-in="eth"]`); await gone(page); await opened(page);
    const k = await page.evaluate(() => JSON.parse(localStorage.getItem('tacit-trade-id-v1') || 'null'));
    ok(!k || !('priv' in k), 'only a public record is kept');
    await openWallet(page); await asked(page); await page.click('#w-lock'); await see(page, `${F} [data-in="known"]`); await page.waitForTimeout(200); await shot(page, 'front-locked');
    ok((await asked(page)).length === 0, 'locked from the sheet, it offers to open again and asks the wallet nothing');
    await page.keyboard.press('Escape'); await gone(page); await locked(page);
    ok(await label(page) === 'Open wallet', 'and the chip says Open wallet');
    await mode(page, 'hold'); await page.click('#wallet'); await heldBy(page, 'MetaMask sign');
    ok((await asked(page)).join() === 'MetaMask sign', 'whose press asks that wallet for its one signature at once');
    await mode(page, 'yes'); await letGo(page); await gone(page); await opened(page);
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'front page: a sheet that needs the key'() {
    const { page, ctx, errors } = await visit('/#eth', { eth: [MM] });
    await see(page, '#sheet-eth[open] [data-gate]'); await shot(page, 'front-gate');
    await page.click('#sheet-eth[open] [data-gate]'); await see(page, `${F} [data-in="eth"]`);
    await page.keyboard.press('Escape'); await gone(page);
    ok(await page.evaluate(() => document.querySelector('#sheet-eth').open) && await page.isVisible('#sheet-eth [data-gate]'), 'closed without a key, the sheet under it is as it was');
    await page.click('#sheet-eth[open] [data-gate]'); await page.click(`${F} [data-in="eth"]`); await gone(page); await opened(page);
    await page.waitForFunction(() => document.querySelector('#sheet-eth').open && !document.querySelector('#sheet-eth [data-gate]'), null, { timeout: 20000 }); await shot(page, 'front-gate-open');
    ok(true, 'and with one it goes on where it was asked for');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'front page: a passkey'() {
    const { page, ctx, errors } = await visit('/', { phone: true, passkey: { defaultBackupState: true, defaultBackupEligibility: true } });
    await page.click('#wallet'); await page.click(`${F} [data-in="new"]`); await gone(page); await opened(page);
    ok(true, 'a synced passkey opens a wallet with nothing more to do');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
});

// ── the pay pages: a page that holds its own key, with the same sheet ──
const inside = (p) => p.waitForFunction(() => document.body.classList.contains('in'), null, { timeout: 20000 });
const outside = (p) => p.waitForFunction(() => !document.body.classList.contains('in') && document.querySelector('#form [data-gate]'), null, { timeout: 20000 });
const PAY = { '/pay/#btc': 'tacit-pay-hub-id-v1', '/pay/eth/': 'tacit-pay-id-v1' };
for (const [path, kept] of Object.entries(PAY)) Object.assign(parts, {
  async [`pay pages: ${path}`]() {
    const { page, ctx, errors } = await visit(path, { eth: [MM] }), name = path.replace(/\W+/g, '-'), rec = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), kept);
    await see(page, '#form [data-gate]'); await shot(page, `pay${name}gate`);
    ok(await page.innerText('#form [data-gate]') === 'Sign in' && await label(page) === 'Sign in' && !(await page.$('#form [data-in]')), `${path}: signed out, the page has one button`);
    await page.click('#form [data-gate]'); await see(page, `${D} [data-in="eth"]`); await shot(page, `pay${name}sheet`);
    ok((await ways(page)).join() === 'eth:wallet-0,more,new,passkey,paste' && await fits(page), `${path}: which opens the sheet every page has`);
    await mode(page, 'hold'); await page.click(`${D} [data-in="eth"]`); await heldBy(page, 'MetaMask connect'); await letGo(page); await heldBy(page, 'MetaMask sign');
    await page.click(`${D} [data-cancel]`); await see(page, `${D} [data-in="eth"]`); await letGo(page); await page.waitForTimeout(300);
    ok(!(await page.evaluate(() => document.body.classList.contains('in'))) && !(await rec()), `${path}: cancelled, a late signature opens nothing`);
    await mode(page, 'yes'); await page.click(`${D} [data-in="eth"]`); await closed(page); await inside(page);
    const k = await rec();
    ok(k.mode === 'eth' && k.address === addressOf(ETH.a) && !('priv' in k), `${path}: signed in, only the public record is kept`);
    ok(!(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /satsconnect|walletconnect\.min/.test(r.name)))) && (path !== '/pay/eth/' || !(await page.evaluate(() => performance.getEntriesByType('resource').some((r) => /\/tacit\.js/.test(r.name))))), `${path}: with no connector library${path === '/pay/eth/' ? ', and without tacit.js' : ''}`);
    await page.click('#wallet'); await see(page, `${F} #w-lock`); await page.waitForTimeout(250); await shot(page, `pay${name}open`);
    ok(/opened with Ethereum/.test(await body(page, '#wallet-body')) && /Disconnect/.test(await body(page, '#wallet-body')), `${path}: the open wallet says what opened it, and which account is connected`);
    await asked(page); await page.click('#w-lock'); await gone(page); await outside(page); await shot(page, `pay${name}locked`);
    ok((await asked(page)).length === 0 && await label(page) === 'Open wallet' && await page.innerText('#form [data-gate]') === 'Open your wallet', `${path}: locked, it offers the same wallet again and asks it nothing`);
    await mode(page, 'hold'); await page.click('#form [data-gate]'); await heldBy(page, 'MetaMask sign');
    ok((await asked(page)).join() === 'MetaMask sign', `${path}: one press asks that wallet for its one signature`);
    await page.click(`${D} [data-cancel]`); await see(page, '#ws-remembered'); await shot(page, `pay${name}home`);
    ok(/is connected/.test(await page.innerText(`${D} #ws-on`)), `${path}: and the sheet has the account that is connected, and the way off it`);
    await mode(page, 'yes'); await letGo(page); await page.click(`${D} #ws-on [data-wc-off]`); await page.waitForFunction((d) => document.querySelector(`${d} #ws-on`).hidden, D, { timeout: 20000 });
    ok(!/connected/.test(await body(page, '#ws-remembered')), `${path}: Disconnect takes it off the list too`);
    await page.click(`${D} [data-in="known"]`); await closed(page); await inside(page);
    ok((await rec()).pubHex === k.pubHex, `${path}: the same wallet opens the same key`);
    await ctx.close();
    ok(!errors.length, `${path}: no errors (${errors.join(' | ')})`);
  },
  async [`pay pages: ${path} on a phone`]() {
    const priv = hex(keyOf('a key typed in there')), { page, ctx, errors } = await visit(path, { phone: true, wc: true }), name = path.replace(/\W+/g, '-');
    await see(page, '#form [data-gate]'); await shot(page, `pay${name}gate-phone`); await page.click('#wallet'); await see(page, `${D} [data-in="paste"]`);
    await page.click(`${D} [data-in="more"]`); await see(page, `${D} [data-in="wc"]`); await shot(page, `pay${name}apps-phone`);
    ok((await ways(page)).includes('wc:MetaMask'), `${path}: on a phone the wallet apps are one press away`);
    await page.click(`${D} .bsheet-side`); await page.click(`${D} [data-in="paste"]`); await page.fill('#ws-hex', priv); await page.press('#ws-hex', 'Enter'); await closed(page); await inside(page);
    ok(!(await page.evaluate((h) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(h), priv)), `${path}: a key opens, and is not written down in the clear`);
    await page.click('#wallet'); await see(page, `${F} #w-lock`); await page.waitForTimeout(250); await shot(page, `pay${name}open-phone`);
    ok(/You typed this key in/.test(await body(page, '#wallet-body')) && !(await page.$('#w-backup')), `${path}: and the open wallet says to keep your own copy`);
    await ctx.close();
    ok(!errors.length, `${path}: no errors (${errors.join(' | ')})`);
  },
});
Object.assign(parts, {
  async 'pay pages: a wallet opened on another page'() {
    const { page, ctx, errors } = await visit('/fast/', { eth: [MM] });
    await page.click('#wallet'); await page.click(`${D} [data-in="eth"]`); await closed(page); await signedIn(page); const k = await record(page);
    await page.click('#wallet'); await page.waitForFunction(() => document.querySelector('#wallet-label').textContent === 'Sign in');
    for (const path of [...Object.keys(PAY), '/']) {
      await page.goto(base + path, { waitUntil: 'load' }); await page.waitForFunction(() => document.querySelector('#wallet-label').textContent === 'Open wallet', null, { timeout: 20000 });
      ok(true, `${path}: a wallet opened on a market page is the one it offers`);
    }
    await page.goto(base + '/pay/#btc', { waitUntil: 'load' }); await asked(page); await page.click('#form [data-gate]'); await closed(page); await inside(page);
    ok((await asked(page)).join() === 'MetaMask sign' && await page.evaluate(() => JSON.parse(localStorage.getItem('tacit-pay-hub-id-v1')).pubHex) === k.pubHex, 'and one press and one signature open it there');
    await ctx.close();
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
  },
});

// ── the sats page: Bitcoin wallets first, and tacit.js under the sign-in ──
const SATS = 'tacit-sats-id-v2', satsOpen = (p) => p.waitForFunction(() => !document.querySelector('#connected').classList.contains('hidden') && /^bc1/.test(document.querySelector('#chip-label').textContent), null, { timeout: 60000 });
const satsShut = (p) => p.waitForFunction(() => !document.querySelector('#connect').classList.contains('hidden') && document.querySelector('#connected').classList.contains('hidden'), null, { timeout: 20000 });
const satsRecord = (p) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), SATS), chip = (p) => p.innerText('#chip-label'), button = (p) => p.innerText('#btn-signin');
const segwitOf = (pubHex) => btcAddress(null, unhex(pubHex));
Object.assign(parts, {
  async 'sats page: a Bitcoin wallet'() {
    const { page, ctx, errors } = await visit('/sats/', { eth: [MM], btc: true });
    ok(await chip(page) === 'Sign in' && await button(page) === 'Sign in', 'signed out, its chip and its one button say Sign in');
    await page.click('#btn-signin'); await see(page, `${D} [data-in="btc"]`); await shot(page, 'sats-sheet');
    ok((await ways(page)).join() === 'btc:unisat,eth:wallet-0,more,new,passkey,paste' && await fits(page), `the sheet every page has, with the Bitcoin wallet first (${(await ways(page)).join(', ')})`);
    await mode(page, 'hold'); await page.click(`${D} [data-in="btc"]`); await heldBy(page, 'UniSat connect'); await page.click(`${D} [data-cancel]`); await see(page, `${D} [data-in="btc"]`); await letGo(page); await page.waitForTimeout(300);
    ok(!(await satsRecord(page)) && await chip(page) === 'Sign in', 'cancelled, a late answer opens nothing');
    await mode(page, 'yes'); await page.click(`${D} [data-in="btc"]`); await closed(page); await satsOpen(page); await shot(page, 'sats-open');
    const k = await satsRecord(page);
    ok(k.mode === 'btc' && await page.innerText('#w-addr') === segwitOf(k.pubHex) && !('priv' in k), 'tacit.js holds the key that was opened, and only its public record is kept');
    await asked(page); await page.reload({ waitUntil: 'load' }); await satsOpen(page);
    ok((await asked(page)).length === 0 && (await satsRecord(page)).pubHex === k.pubHex, 'a reload opens it again with nothing asked');
    await page.click('#btn-lock'); await satsShut(page);
    ok(await chip(page) === 'Open wallet' && await button(page) === 'Open your wallet' && await page.evaluate(() => !sessionStorage.getItem('tacit-tab-key-v2')), 'locked, it offers the same wallet again');
    await mode(page, 'hold'); await page.click('#chip'); await heldBy(page, 'UniSat connect').catch(() => {});
    await mode(page, 'yes'); await letGo(page); await closed(page); await satsOpen(page);
    ok((await satsRecord(page)).pubHex === k.pubHex, 'and one press opens the same key');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sats page: the wallet of its own it kept before'() {
    const first = await visit('/fast/', { eth: [MM] });
    await first.page.click('#wallet'); await first.page.click(`${D} [data-in="eth"]`); await closed(first.page); await signedIn(first.page);
    const was = await record(first.page); await first.ctx.close();
    const { page, ctx, errors } = await visit('/sats/', { eth: [{ ...MM, known: true }], storage: { 'tacit-sats-id-v1:mainnet': JSON.stringify({ mode: 'eth', address: was.address.slice(2), pubkey: was.pubHex }) } });
    await page.waitForFunction(() => document.querySelector('#chip-label').textContent === 'Open wallet', null, { timeout: 20000 });
    ok(await button(page) === 'Open your wallet' && (await satsRecord(page)).pubHex === was.pubHex, 'the wallet it kept under its old record is the one it offers');
    await page.click('#btn-signin'); await closed(page); await satsOpen(page);
    ok((await satsRecord(page)).pubHex === was.pubHex && await page.innerText('#w-addr') === segwitOf(was.pubHex), 'and it opens the same key');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
  async 'sats page: on a phone'() {
    const priv = hex(keyOf('a key typed in on a phone')), { page, ctx, errors } = await visit('/sats/#sp=x', { phone: true, wc: true });
    await shot(page, 'sats-gate-phone'); await page.click('#chip'); await see(page, `${D} [data-in="paste"]`); await shot(page, 'sats-sheet-phone');
    ok(await fits(page), 'the sheet is as wide as what is in it');
    await page.click(`${D} [data-in="paste"]`); await page.fill('#ws-hex', priv); await page.press('#ws-hex', 'Enter'); await closed(page); await satsOpen(page); await shot(page, 'sats-open-phone');
    ok(!(await page.evaluate((h) => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]).includes(h), priv)) && !(await satsRecord(page)), 'a typed key opens, and is not written down in the clear');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'and the page fits the screen');
    ok(!errors.length, `no errors (${errors.join(' | ')})`);
    await ctx.close();
  },
});

// ── every page with a wallet button: one press, one sheet, the same ways in, and the wallet apps on a phone. Where the button is drawn with the page, the press comes before its scripts do ──
const CONNECTS = ['/trade/', '/trade/tac/', '/trade/tac/orders/', '/teth/', '/cbtc/', '/farm/', '/rewards/', '/shop/', '/pq/', '/splitter/', '/discord/', '/tasks/', '/chat/', '/face/', '/govern/', '/relay/', '/vault/', '/prove/'];
const SIGNS = ['/', '/tac/', '/tac/tide/', '/spx/', '/pepe/', '/bold/', '/fast/', '/btc/', '/pay/', '/pay/eth/', '/sats/', '/swap/'];
const LATER = ['/shop/', '/pq/', '/splitter/', '/discord/', '/tasks/', '/face/', '/govern/', '/vault/', '/rewards/'];      // the button comes with the scripts, or the page has no side-early.js
for (const path of [...CONNECTS, ...SIGNS]) parts[`every page: ${path}`] = async () => {
  const { page, ctx, errors, release } = await visit(path, { phone: true, wc: true, held: true }), at = '#wallet-chip, button#wallet, #chip', open = 'dialog[open]', words = () => page.locator(`${open} h2`).first().innerText();
  await see(page, at, { state: 'attached' });
  if (!LATER.includes(path)) {
    await page.locator(at).first().tap();
    ok(await page.evaluate(() => document.querySelector('#wallet-label, #chip-label').textContent) === 'Opening…', `${path}: pressed before its scripts are here, the button says it heard`);
    release();
  } else { release(); await see(page, at); await page.locator(at).first().tap(); }
  await see(page, `${open} [data-in]`); await shot(page, `every${path.replace(/\W+/g, '-')}phone`);
  const t = await words(), here = await page.$(`${open} [data-in="wc"]`);
  ok(t === (CONNECTS.includes(path) ? 'Connect a wallet' : 'Sign in') || (path === '/swap/' && t === 'Connect a wallet'), `${path}: its button opens the sheet (${t})`);
  if (!here) await page.click(`${open} [data-in="more"]`);
  await see(page, `${open} [data-in="wc"]`);
  ok((await page.$$(open)).length === 1 && await page.evaluate(() => { const d = document.querySelector('dialog[open]'); return document.documentElement.scrollWidth <= innerWidth + 1 && d.getBoundingClientRect().right <= innerWidth + 1; }), `${path}: one sheet, as wide as the screen, with the wallet apps on a phone`);
  await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog[open]'), null, { timeout: 20000 });
  ok(await page.evaluate((q) => document.activeElement?.matches(q), at), `${path}: Escape closes it, and the focus is back on the button`);
  ok(!errors.length, `${path}: no errors (${errors.join(' | ')})`);
  await ctx.close();
};

const only = process.argv.slice(2), todo = Object.entries(parts).filter(([name]) => !only.length || only.some((o) => name.includes(o)));
try {
  await Promise.all([0, 1, 2].map(async () => { while (todo.length) { const [name, run] = todo.shift(); try { await run(); } catch (e) { bad++; console.log(`NOT OK - ${name}: ${e.message.split('\n').slice(0, 4).join(' / ')}`); } } }));
} finally { await browser.close(); site.close(); }
console.log(`${n} checks, ${bad} failed`);
assert.equal(bad, 0);
