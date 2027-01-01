#!/usr/bin/env node
// The Bitcoin sheet's scan for silent payments (dapp/front/sheets.js scanSilent, dapp/tacit.js scanSilentPaymentsViaIndex, dapp/sp-scan-worker.js), in a real browser against a stand-in
// index: progress on its own line, a payment sent while it runs, Stop and carry on, and a payment to the test key found and counted. Nothing leaves this machine.
//
//   PLAYWRIGHT=/Users/z/tacit/node_modules/playwright-core node tests/sp-scan-sheet.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { createHash } from 'node:crypto';
import { direct } from './direct-route.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || new URL('../node_modules/playwright-core', import.meta.url).pathname);
const { keccak_256 } = require('@noble/hashes/sha3');
const secp = await import('@noble/secp256k1');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const PORT = 33000 + Math.floor(Math.random() * 900), BASE = `http://127.0.0.1:${PORT}`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let f = join(DAPP, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(readFileSync(f));
}).listen(PORT);

let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

const KEY = '11'.repeat(31) + '22', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const CORS = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
const POSTED = [];   // transactions the page broadcasts (answered with a txid; nothing leaves this machine)
const H = 900000, PROOF = 900100;
// the key's TAC on Bitcoin: three notes the proof tracks, two it does not, and one that holds nothing
const NOTES = [['a1', 600, true], ['a2', 300, true], ['a3', 250, true], ['b1', 120, false], ['b2', 80, false], ['c1', 0, true]]
  .map(([t, v, tracked]) => ({ txid: t.repeat(32), vout: 0, amount: String(BigInt(v) * 100000000n), tracked }));
const key = (txid, vout) => { const b = new Uint8Array(36); b.set(Buffer.from(txid, 'hex').reverse(), 0); new DataView(b.buffer).setUint32(32, vout, true); return '0x' + Buffer.from(keccak_256(b)).toString('hex'); };
const DUMP = { attestedHeight: PROOF, snapshot: { height: PROOF, liveTriples: NOTES.filter((x) => x.tracked).map((x) => [key(x.txid, x.vout), '0x', '0x', '0x', 0]), burnNodes: [], noteLeaves: [] } };
const coin = (t, vout, value) => ({ txid: t.repeat(32), vout, value, status: { confirmed: true, block_height: H, block_time: 1700000000 } });
let COIN = [coin('ee', 1, 250000)];
// what the TAC page's bridge reads for a note the reflection does not track, answered only for the last check: the note's own transaction, its history and the miner's rates
let LATE = false;
const OWN_SPK = '0014' + createHash('ripemd160').update(createHash('sha256').update(Buffer.from(secp.getPublicKey(KEY, true))).digest()).digest().toString('hex');
// (the cBTC lock sync reads the pool, which this test refuses; it is answered as done, so the coins the page counts as free are the address's own and the protected ones seeded below stay)
const TACIT_JS = readFileSync(join(DAPP, 'tacit.js'), 'utf8') + '\n_testSetScanHoldingsOverride(() => (globalThis.__held ? globalThis.__held() : new Map()));\n_ownLocksReserved = () => Promise.resolve();\nglobalThis.__recordSp = (o) => recordSpCredit(o);\n';

const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1400 }, serviceWorkers: 'block' });
  await ctx.addInitScript(([tac, notes, h]) => {
    const utxos = notes.map((x) => ({ utxo: { txid: x.txid, vout: x.vout, value: 546, status: { confirmed: true, block_height: h } }, amount: BigInt(x.amount), blinding: 1n }));
    window.__held = () => new Map([[tac, { assetIdHex: tac, ticker: 'TAC', decimals: 8, balance: utxos.reduce((s, u) => s + u.amount, 0n), utxos, unverified: [] }]]);
  }, [TAC, NOTES, H]);
  await ctx.route('**/*', (r) => {
    const u = r.request().url();
    if (u.startsWith(BASE)) {
      if (new URL(u).pathname === '/tacit.js') return r.fulfill({ status: 200, headers: { 'content-type': TYPES['.js'], 'cache-control': 'no-store' }, body: TACIT_JS });
      return r.continue();
    }
    const json = (o) => r.fulfill({ status: 200, headers: CORS, body: JSON.stringify(o) });
    if (/\/reflection\/dump/.test(u)) return json(DUMP);
    if (/\/reflection\/status/.test(u)) return json({ attestedHeight: PROOF });
    if (LATE && /\/reflection\/burndep\/trace/.test(u)) return json({ ok: true, bundle: { fake: true }, hops: 1 });
    if (LATE && /slipstream\.mara\.com\/api\/rates/.test(u)) return json({ effective_rate: 8, submit_fee_rate: 8, market_rate: 4, multiplier: 2, slipstream_rate: 8, discounted_multiplier: 2 });
    if (LATE && /\/tx\/[0-9a-f]{64}(\?|$)/.test(u)) return json({ status: { confirmed: true, block_height: H, block_time: 1700000000 }, vout: [{ scriptpubkey: OWN_SPK, value: 546 }] });
    if (/\/address\/[^/]+\/utxo/.test(u)) return json(COIN);
    if (/\/scripthash\/|\/address\/[^/]+\/txs/.test(u)) return json([]);   // the lock sync reads the address's history: none
    if (r.request().method() === 'POST' && /\/tx$/.test(u)) { POSTED.push(r.request().postData()); return r.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/plain' }, body: 'ab'.repeat(32) }); }
    if (/\/v1\/fees\/recommended/.test(u)) return json({ fastestFee: 4, halfHourFee: 3, hourFee: 2, economyFee: 1, minimumFee: 1 });
    if (/\/fee-estimates/.test(u)) return json({ 1: 4, 3: 3, 6: 2, 144: 1 });
    if (/\/blocks\/tip\/height/.test(u)) return r.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/plain' }, body: String(PROOF + 30) });
    return r.abort();
  });
  const page = await ctx.newPage(); await direct(ctx);
  const errors = []; page.on('pageerror', (e) => errors.push(String(e.message || e)));
  await page.goto(BASE + '/tac/', { waitUntil: 'commit' });
  await page.waitForSelector('#wallet', { timeout: 30000 });
  await page.click('#wallet');
  await page.waitForSelector('#ws-in', { timeout: 15000 });
  await page.evaluate(() => document.querySelectorAll('details.more-in').forEach((d) => { d.open = true; }));
  await page.click('#ws-in [data-in="paste"]');
  await page.fill('#ws-hex', KEY);
  await page.click('#ws-in [data-in="key"]');
  await page.waitForFunction(() => !!document.querySelector('#wallet-dot.on') && !/Opening/.test(document.querySelector('#wallet-label').textContent), null, { timeout: 30000 });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog.sheet[open]'), null, { timeout: 10000 }).catch(() => {});

  const sheet = '#tac-notes', tick = '#tac-notes input[data-tn]';
  const text = (sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  const at = (p) => `${tick}[data-tn^="${p}"]`;
  const isOn = (sel) => page.$eval(sel, (b) => !b.disabled).catch(() => false);
  // the sheet is drawn again as reads land, so each box is found afresh
  const setTicks = async (ps) => {
    for (const p of ['a1', 'a2', 'a3', 'b1', 'b2']) {
      const el = page.locator(at(p));
      if (await el.isDisabled().catch(() => true)) continue;
      if ((await el.isChecked()) !== ps.includes(p)) await el.click();
    }
    await page.waitForTimeout(300);
  };
  const press = async (sel) => { await page.click(sel); await page.waitForTimeout(300); };

  const { bech32m } = await import('@scure/base');
  const Pt = secp.ProjectivePoint || secp.Point, hex = (u) => Buffer.from(u).toString('hex');
  const t = async (q) => ((await page.textContent(q).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  const wait = (f, ms = 90000) => page.waitForFunction(f, null, { timeout: ms });
  COIN = [coin('a9', 0, 150000)];
  await page.setViewportSize({ width: 420, height: 950 });
  await page.waitForTimeout(500);   // the wallet sheet's close event clears the address as it lands: let it go first
  await page.evaluate(() => { location.hash = '#bitcoin'; });
  await page.waitForSelector('#btc-body button:has-text("Receive")', { timeout: 60000 });
  await page.click('#btc-body button:has-text("Receive")');
  await page.waitForSelector('[data-copy-addr^="sp1"]', { timeout: 30000 });
  const raw = Uint8Array.from(bech32m.fromWords(bech32m.decode(await page.getAttribute('[data-copy-addr^="sp1"]', 'data-copy-addr'), 1023).words.slice(1)));
  const tag = createHash('sha256').update('BIP0352/SharedSecret').digest(), k = 0x1234567890abcdef1234567890abcdefn, N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const shared = Pt.fromHex(hex(raw.slice(0, 33))).multiply(k).toRawBytes(true);
  const tw = BigInt('0x' + createHash('sha256').update(Buffer.concat([tag, tag, Buffer.from(shared), Buffer.alloc(4)])).digest('hex')) % N;
  const out = hex(Pt.BASE.multiply(tw).add(Pt.fromHex(hex(raw.slice(33)))).toRawBytes(true).slice(1));
  const TIP = PROOF + 30, PAY = TIP - 500;
  const noise = (h) => Array.from({ length: 12 }, (_, i) => ({ txid: createHash('sha256').update(`${h}.${i}`).digest('hex'), tweak: hex(Pt.BASE.multiply(BigInt((h % 97) * 20 + i + 1)).toRawBytes(true)), outputs: [{ vout: 0, xonly: '11'.repeat(32), value: 900 }] }));
  const memo = new Map(), noiseOf = (h) => { if (!memo.has(h % 97)) memo.set(h % 97, noise(h)); return memo.get(h % 97); };
  const entry = { txid: 'cd'.repeat(32), tweak: hex(Pt.BASE.multiply(k).toRawBytes(true)), outputs: [{ vout: 1, xonly: out, value: 54321 }] };
  // The first scan is held short of the payment until Stop is pressed, so the order of steps does not depend on how fast it runs.
  let release; const held = new Promise((go) => { release = go; });
  await ctx.route('https://node.tacit.finance/sp/**', async (r) => {
    const u = new URL(r.request().url()), json = (o) => r.fulfill({ status: 200, headers: CORS, body: JSON.stringify(o) }).catch(() => {});
    if (u.pathname === '/sp/tip') return json({ network: 'mainnet', height: TIP, hash: '00', startHeight: TIP - 5000 });
    const from = +u.searchParams.get('from'), to = +u.searchParams.get('to');
    if (to >= PAY - 100) await held;
    return json({ tip: TIP, blocks: Array.from({ length: to - from + 1 }, (_, i) => ({ height: from + i, hash: 'h' + (from + i), time: 1700000000, tweaks: from + i === PAY ? [...noiseOf(from + i), entry] : noiseOf(from + i) })) });
  });
  const t0 = Date.now();
  await page.click('#bt-scan');
  await wait(() => /of 1,008 blocks/.test(document.querySelector('#bt-sp')?.textContent || ''));
  ok(true, 'progress has its own line: ' + await t('#bt-sp'));
  await page.click('#btc-body button:has-text("Send")');
  await page.fill('#bt-to', 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'); await page.fill('#bt-amt', '0.0005');
  await wait(() => /sats/.test(document.querySelector('#bt-fee b')?.textContent || ''), 15000);
  await page.click('#bt-go');
  await wait(() => /Sent\./.test(document.querySelector('#btc-status')?.textContent || ''), 30000);
  const sentAt = Date.now() - t0;
  await page.click('#btc-body button:has-text("Receive")'); await page.waitForTimeout(200);
  const mid = await t('#bt-sp');
  ok(/of 1,008 blocks/.test(mid), `a payment went out while the scan ran (${sentAt} ms in): ${mid}`);
  await page.click('[data-sp-stop]'); release();
  await wait(() => /Stopped/.test(document.querySelector('#bt-sp')?.textContent || ''), 15000);
  const place = await page.evaluate(() => Number(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('tacit-sp-scan-v1') && !k.endsWith(':hash')))));
  ok(place > TIP - 1008 && place < PAY, `Stop keeps the place (${place} of ${TIP})`);
  await page.waitForFunction(() => !document.querySelector('#bt-scan')?.disabled, null, { timeout: 60000 });
  await page.click('#bt-scan');
  await wait(() => /Found 0\.00054321 BTC|No new|could not/.test(document.querySelector('#bt-sp')?.textContent || ''));
  ok(/Found 0\.00054321/.test(await t('#bt-sp')), `the next scan carries on and finds the payment: ${await t('#bt-sp')}`);
  await wait(() => /in silent payments/.test(document.querySelector('#btc-body .bal')?.textContent || ''), 30000);
  ok(true, 'and the balance has it: ' + await t('#btc-body .bal'));
  ok(!errors.length, 'no page errors ' + errors.join(';'));
  await page.locator('#bt-sp').scrollIntoViewIfNeeded();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await ctx.close();
} finally {
  await browser.close(); server.close();
}
console.log(fails ? `\n${fails} FAILED, ${n} ok` : `\nsp scan sheet checks passed (${n})`);
process.exit(fails ? 1 : 0);
