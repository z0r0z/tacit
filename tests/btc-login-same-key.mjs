// The Bitcoin sign-in (dapp/btc-login.js) opens the very key tacit.js opens with the same wallet: both are run in one page of a real browser, tacit.js with its own
// sats-connect bundle, against the same signing wallets. Also measured: what each one downloads to do it. Needs playwright-core and Chrome.
// Run: [PW_EXE=<chromium>] node tests/btc-login-same-key.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright-core');
const DAPP = fileURLToPath(new URL('../dapp/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
let bytes = 0;
const server = createServer((q, r) => {
  const path = new URL(q.url, 'http://x').pathname;
  if (path === '/blank') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<!doctype html><title>t</title><body></body>'); }
  const f = join(DAPP, path);
  if (!f.startsWith(DAPP) || !existsSync(f)) { r.writeHead(404); return r.end(); }
  const b = readFileSync(f); bytes += gzipSync(b).length;
  r.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); r.end(b);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const base = `http://localhost:${server.address().port}`;
const browser = await chromium.launch(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : { channel: process.env.CHANNEL || 'chrome' });

// Runs in the page: the wallets, each signing with one real key.
const WALLETS = `(${async function wallets() {
  const { secp, sha256, ripemd160, hmac, bech32, base58, bytesToHex } = await import('/vendor/tacit-deps.min.js');
  secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, secp.etc.concatBytes(...m));
  const enc = (t) => new TextEncoder().encode(t), priv = sha256(enc('one person')), pub = secp.getPublicKey(priv, true), h = ripemd160(sha256(pub));
  const segwit = bech32.encode('bc', [0, ...bech32.toWords(h)]), p2sh = Uint8Array.of(5, ...ripemd160(sha256(Uint8Array.of(0, 20, ...h)))), nested = base58.encode(Uint8Array.of(...p2sh, ...sha256(sha256(p2sh)).slice(0, 4)));
  const b64 = (u) => btoa(String.fromCharCode(...u));
  const ecdsa = (t, head) => { const m = enc(t), s = secp.sign(sha256(sha256(Uint8Array.of(...enc('\x18Bitcoin Signed Message:\n'), ...(m.length < 253 ? [m.length] : [253, m.length & 255, m.length >> 8]), ...m))), priv, { lowS: true }); return b64(Uint8Array.of(head + s.recovery, ...s.toCompactRawBytes())); };
  const bip322 = (t) => { const c = secp.sign(sha256(enc('322' + t)), priv, { lowS: true }).toCompactRawBytes(); return b64(Uint8Array.of(2, 71, 0x30, 68, 2, 32, ...c.slice(0, 32).map((x, i) => (i ? x : x & 127)), 2, 32, ...c.slice(32), 1, 33, ...pub)); };
  const pubHex = bytesToHex(pub), rpc = (result) => ({ jsonrpc: '2.0', id: '1', result }), bad = (code, message) => ({ jsonrpc: '2.0', id: '1', error: { code, message } });
  window.__shown = [];
  const show = (x) => window.__shown.push(x);
  window.__wallets = {
    unisat: () => { window.unisat = { getAccounts: async () => [segwit], requestAccounts: async () => [segwit], getPublicKey: async () => pubHex, getNetwork: async () => 'livenet', on() {}, removeListener() {}, signMessage: async (t, k) => { show('sign ' + k); return k === 'ecdsa' ? ecdsa(t, 39) : bip322(t); } }; },
    xverse: (noEcdsa) => { window.XverseProviders = { BitcoinProvider: { request: async (m, p) => {
      if (m === 'getInfo') return rpc({ version: '1.9.0', platform: 'web', methods: ['getInfo', 'getAccounts', 'signMessage'] });
      const all = [{ address: 'bc1p' + 'q'.repeat(58), publicKey: pubHex.slice(2), purpose: 'ordinals', addressType: 'p2tr', walletType: 'software' }, { address: nested, publicKey: pubHex, purpose: 'payment', addressType: 'p2sh', walletType: 'software' }];
      if (m === 'wallet_getAccount') return rpc({ id: 'x', walletType: 'software', addresses: all });
      if (m === 'getAccounts') return rpc(all);
      if (m === 'signMessage') { show('sign ' + p.protocol); if (noEcdsa && p.protocol === 'ECDSA') return bad(-32602, 'Invalid parameters'); return rpc({ address: nested, messageHash: '', protocol: p.protocol, signature: p.protocol === 'ECDSA' ? ecdsa(p.message, 35) : bip322(p.message) }); }
      return bad(-32601, 'Method not found'); } } }; },
    leather: () => { window.LeatherProvider = { request: async (m, p) => {
      if (m === 'getAddresses') { show('connect'); return rpc({ addresses: [{ symbol: 'BTC', type: 'p2wpkh', address: segwit, publicKey: pubHex }, { symbol: 'STX', address: 'SP1' }] }); }
      if (m === 'signMessage') { show('sign bip322'); return rpc({ address: segwit, message: p.message, signature: bip322(p.message) }); }
      throw bad(-32601, '"' + m + '" is not supported'); } }; },
  };
  // tacit.js, as the pages drive it, and the sign-in module; each gives the private key it opened
  window.__old = async () => { globalThis.__TACIT_NO_INIT__ = true; const T = await import('/tacit.js'); try { await T.extWallet.connectDefault(); await T.btcWallet.enroll(); return { priv: bytesToHex(T.wallet.priv), rec: { ...T.btcWallet.state } }; } catch (e) { return { error: e?.message || JSON.stringify(e) }; } };
  window.__new = async (opts) => { const M = await import('/btc-login.js'); try { const o = await M.openWithBtc(opts); return { priv: o.priv, rec: o.btc, address: o.address, pubHex: o.pubHex }; } catch (e) { return { error: e?.message }; } };
}})()`;
async function page(run) {
  const cx = await browser.newContext({ serviceWorkers: 'block' });
  await cx.route((u) => u.hostname !== 'localhost', (r) => r.abort());
  const p = await cx.newPage(); await p.goto(base + '/blank'); await p.evaluate(WALLETS);
  try { return await run(p); } finally { await cx.close(); }
}
const both = (arrange, prefs = {}) => Promise.all(['__old', '__new'].map((which) => page(async (p) => {
  await p.evaluate(([a, s]) => { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); for (const [n, arg] of a) window.__wallets[n](arg); }, [arrange, prefs]);
  const r = await p.evaluate((w) => window[w](), which); r.shown = await p.evaluate(() => window.__shown); return r;
})));
let n = 0; const ok = (m) => { n++; console.log('  ok  ' + m); };
try {
  const X = { 'sats-connect_defaultProvider': 'XverseProviders.BitcoinProvider' };
  const [uni, xv, xvOld] = await Promise.all([both([['unisat']]), both([['xverse']], X), both([['xverse', true]], X)]);
  for (const [name, [a, b]] of [['UniSat', uni], ['Xverse', xv], ['Xverse by BIP-322', xvOld]]) {
    assert.equal(a.error, undefined, `${name}: ${a.error}`); assert.equal(b.error, undefined, `${name}: ${b.error}`);
    assert.equal(a.priv, b.priv, `${name}: another key`); assert.equal(a.rec.tacitPubkey, b.rec.tacitPubkey); assert.equal(a.rec.kind, b.rec.kind); assert.equal(a.rec.provider, b.rec.provider); assert.equal(a.rec.address, b.rec.address);
    ok(`${name}: the same key, and a record tacit.js reads (${b.shown.join(', ')})`);
  }
  // UniSat reached through sats-connect, as a browser that also has Xverse did it: the record it left opens the same key
  const relayed = await page(async (p) => {
    await p.evaluate(() => { localStorage.setItem('sats-connect_defaultProvider', 'unisat'); window.__wallets.unisat(); window.__wallets.xverse(); });
    const a = await p.evaluate(() => window.__old()); const b = await p.evaluate((rec) => window.__new({ known: { mode: 'btc', address: rec.address, pubHex: rec.tacitPubkey, btc: rec } }), a.rec || {});
    return { a, b, kind: a.rec?.kind };
  });
  assert.equal(relayed.a.error, undefined, relayed.a.error); assert.equal(relayed.b.error, undefined, relayed.b.error); assert.equal(relayed.a.priv, relayed.b.priv); ok('UniSat through sats-connect: its record opens the same key');
  // and the other way round: a record this module writes opens in tacit.js
  const back = await page(async (p) => {
    await p.evaluate(() => { localStorage.setItem('sats-connect_defaultProvider', 'XverseProviders.BitcoinProvider'); window.__wallets.xverse(); });
    const b = await p.evaluate(() => window.__new());
    return p.evaluate(async (rec) => { globalThis.__TACIT_NO_INIT__ = true; const T = await import('/tacit.js'); await T.extWallet.connectDefault(); T.btcWallet.state = rec.rec; await T.btcWallet.login(); return [...T.wallet.priv].map((x) => x.toString(16).padStart(2, '0')).join('') === rec.priv; }, b);
  });
  assert.equal(back, true); ok('a record of this module opens the same key in tacit.js');
  const [lo, ln] = await both([['leather']], { 'sats-connect_defaultProvider': 'LeatherProvider' });
  console.log(`      Leather through tacit.js: ${lo.error || 'opened'}`);
  assert.equal(ln.error, undefined, ln.error); assert.match(ln.rec.address, /^bc1q/); ok(`Leather opens here (${ln.shown.join(', ')})`);
  const cost = async (which) => { bytes = 0; await page(async (p) => { await p.evaluate(() => { localStorage.setItem('sats-connect_defaultProvider', 'XverseProviders.BitcoinProvider'); window.__wallets.xverse(); }); bytes = 0; return p.evaluate((w) => window[w](), which); }); return Math.round(bytes / 1024); };
  const o = await cost('__old'), m = await cost('__new');
  assert.ok(m < 40, `the sign-in downloads ${m} KB`); ok(`downloaded to sign in with Xverse: ${o} KB through tacit.js, ${m} KB here (compressed)`);
  console.log(`btc-login-same-key: ${n} checks passed`);
} finally { await browser.close(); server.close(); }
