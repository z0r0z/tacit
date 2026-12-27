// A note the regular bridge will not take for its history (it passed through Bitcoin's shielded pool, or is too long for the proof) can still be
// merged and split from the TAC notes sheet (dapp/front/tac.js): both are transfers to the key's own address, and a holder merges such notes to reach a
// governance tier with 8 of them. What the sheet must never do is merge a note the bridge CAN take into one it cannot: the merged note would be
// refused, and TAC that could have gone to Ethereum could not any more. So refused notes merge with refused notes only:
//   · the card reads the history of every ticked note that has no verdict yet, and shuts, naming the notes, when one of them could still be bridged;
//   · with a verdict against every ticked note it opens at once and says what the merged note is;
//   · a refused note and one Bitcoin's proof tracks are never merged; Bridge stays shut for a refused note, Split is open.
// In a real browser under the page's own CSP, with a pasted key; every outside host is answered here or refused. Nothing is confirmed, so nothing is
// signed or sent.
//
//   PLAYWRIGHT=<playwright-core> node tests/tac-notes-refused.mjs      (DAPP=<dir> to try another build)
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
// which notes' histories the reader refuses (by txid; it passes through Bitcoin's shielded pool); every other note's history reads clean
let REFUSED = new Set();
const traced = [];
// the reader's answers can be held back, so the sheet is seen as it is before the page's own background read has reached a note
let hold = null;
const holdReads = () => { let go; hold = new Promise((r) => { go = r; }); return () => { hold = null; go(); }; };
const OWN_SPK = '0014' + createHash('ripemd160').update(createHash('sha256').update(Buffer.from(secp.getPublicKey(KEY, true))).digest()).digest().toString('hex');
// (the cBTC lock sync reads the pool, which this test refuses; it is answered as done, so the coins the page counts as free are the address's own and the protected ones seeded below stay)
const TACIT_JS = readFileSync(join(DAPP, 'tacit.js'), 'utf8') + '\n_testSetScanHoldingsOverride(() => (globalThis.__held ? globalThis.__held() : new Map()));\n_ownLocksReserved = () => Promise.resolve();\nglobalThis.__recordSp = (o) => recordSpCredit(o);\n';

const b1 = 'b1'.repeat(32), b2 = 'b2'.repeat(32);
const sheet = '#tac-notes', tick = '#tac-notes input[data-tn]';
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
const errors = [];
// a fresh browser with the key pasted and the sheet open (seed: what the browser already keeps, as [key, value] pairs)
async function open(seed = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1400 }, serviceWorkers: 'block' });
  await ctx.addInitScript(([tac, notes, h, seed]) => {
    const utxos = notes.map((x) => ({ utxo: { txid: x.txid, vout: x.vout, value: 546, status: { confirmed: true, block_height: h } }, amount: BigInt(x.amount), blinding: 1n }));
    window.__held = () => new Map([[tac, { assetIdHex: tac, ticker: 'TAC', decimals: 8, balance: utxos.reduce((s, u) => s + u.amount, 0n), utxos, unverified: [] }]]);
    for (const [k, v] of Object.entries(seed)) if (localStorage.getItem(k) === null) localStorage.setItem(k, JSON.stringify(v));
  }, [TAC, NOTES, H, seed]);
  await ctx.route('**/*', async (r) => {
    const u = r.request().url();
    if (u.startsWith(BASE)) {
      if (new URL(u).pathname === '/tacit.js') return r.fulfill({ status: 200, headers: { 'content-type': TYPES['.js'], 'cache-control': 'no-store' }, body: TACIT_JS });
      return r.continue();
    }
    const json = (o) => r.fulfill({ status: 200, headers: CORS, body: JSON.stringify(o) });
    if (/\/reflection\/dump/.test(u)) return json(DUMP);
    if (/\/reflection\/status/.test(u)) return json({ attestedHeight: PROOF });
    if (/slipstream\.mara\.com\/api\/rates/.test(u)) return json({ effective_rate: 8, submit_fee_rate: 8, market_rate: 4, multiplier: 2, slipstream_rate: 8, discounted_multiplier: 2 });
    if (/\/reflection\/burndep\/trace/.test(u)) {
      if (hold) await hold;
      const t = String(r.request().postDataJSON()?.note?.txid || '').replace(/^0x/, '');
      traced.push(t);
      if (REFUSED.has(t)) return r.fulfill({ status: 422, headers: CORS, body: JSON.stringify({ error: `burndep-live-tracer: input ${'9d'.repeat(32)} is not a resolvable leaf (opcode 0x6d)` }) });
      return json({ ok: true, bundle: { fake: true }, hops: 1 });
    }
    if (/\/tx\/[0-9a-f]{64}(\?|$)/.test(u)) return json({ status: { confirmed: true, block_height: H, block_time: 1700000000 }, vout: [{ scriptpubkey: OWN_SPK, value: 546 }] });
    if (/\/address\/[^/]+\/utxo/.test(u)) return json(COIN);
    if (/\/scripthash\/|\/address\/[^/]+\/txs/.test(u)) return json([]);
    if (/\/v1\/fees\/recommended/.test(u)) return json({ fastestFee: 4, halfHourFee: 3, hourFee: 2, economyFee: 1, minimumFee: 1 });
    if (/\/fee-estimates/.test(u)) return json({ 1: 4, 3: 3, 6: 2, 144: 1 });
    if (/\/blocks\/tip\/height/.test(u)) return r.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/plain' }, body: String(PROOF + 30) });
    return r.abort();
  });
  const page = await ctx.newPage(); await direct(ctx);
  page.on('pageerror', (e) => errors.push(String(e.message || e)));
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
  await page.waitForSelector('#tpg-notes:not([hidden]) [data-tn-open]', { timeout: 60000 });
  await page.click('#tpg-notes [data-tn-open]');
  await page.waitForSelector(`${sheet}[open] input[data-tn]`, { timeout: 30000 });
  const text = (sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  const at = (p) => `${tick}[data-tn^="${p}"]`;
  const isOn = (sel) => page.$eval(sel, (b) => !b.disabled).catch(() => false);
  const setTicks = async (ps) => {
    for (const p of ['a1', 'a2', 'a3', 'b1', 'b2']) {
      const el = page.locator(at(p));
      if (await el.isDisabled().catch(() => true)) continue;
      if ((await el.isChecked()) !== ps.includes(p)) await el.click();
    }
    await page.waitForTimeout(300);
  };
  const press = async (sel) => { await page.click(sel); await page.waitForTimeout(300); };
  const rowOf = (p) => page.$eval(at(p), (i) => i.closest('li').textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
  // the merge card once its history line has settled (it says "Reading…" until then)
  const card = async () => {
    await page.waitForFunction(() => { const h = document.querySelector('#tn-hist'); return !h || !/^Reading/.test(h.textContent); }, null, { timeout: 30000 }).catch(() => {});
    await page.waitForFunction(() => !/Checking/.test(document.querySelector('#tn-fee')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    await page.waitForTimeout(200);
    return { head: await text('#tn-cf h3'), hist: await text('#tn-hist'), then: await text('#tn-then'), go: await isOn('#tn-go') };
  };
  return { ctx, page, text, isOn, setTicks, press, rowOf, card };
}
const VERDICT = { name: 'trace', unprovable: true, through: 'shielded' };
const KEPT = (...txids) => ({ 'tacit-lite-bridge-deep-v1': Object.fromEntries(txids.map((t) => [`${t}:0`, VERDICT])) });
const NOT_BOTH = /The regular bridge can take 120 TAC and not 80 TAC\. Merged together, it could take none of it\. Go back and tick only one kind\./;

try {
  // ── the one that would cost the holder TAC: a note the bridge can still take (120), ticked with one it cannot (80)
  {
    // neither has been read yet: both rows say "ready", and the card's own read finds one refused and one clean
    REFUSED = new Set([b2]); traced.length = 0;
    const release = holdReads();
    const s = await open();
    ok(/ready · bridges in two steps/.test(await s.rowOf('b1')) && /ready · bridges in two steps/.test(await s.rowOf('b2')), 'two notes with no verdict yet both say ready');
    await s.setTicks(['b1', 'b2']);
    await s.press('[data-tn-act="merge"]');
    ok(/Reading each note’s history/.test(await s.text('#tn-hist')) && !(await s.isOn('#tn-go')), 'the merge stays shut while their histories are read');
    release();
    let c = await s.card();
    ok(NOT_BOTH.test(c.hist) && !c.go && c.then === 'Not merged', `one clean and one refused, found by the card's read: the merge is shut and names them (${c.hist})`);
    await s.press('[data-tn-back]');
    ok(/shielded pool, which the bridge does not follow/.test(await s.rowOf('b2')) && /ready · bridges in two steps/.test(await s.rowOf('b1')), 'and the row of the refused one says so from then on');
    // with the verdict now known for one of them, the other is still read before anything opens
    traced.length = 0;
    await s.setTicks(['b1', 'b2']);
    await s.press('[data-tn-act="merge"]');
    c = await s.card();
    ok(NOT_BOTH.test(c.hist) && !c.go, `a refused note and one not read yet: the unread one is read, not assumed, and the merge is shut (${c.hist})`);
    ok(traced.includes(b1), 'its history was read for this');
    await s.ctx.close();
  }
  {
    // the verdict kept from an earlier visit, the clean note never read
    REFUSED = new Set([b2]); traced.length = 0;
    const s = await open(KEPT(b2));
    await s.page.waitForFunction((sel) => /shielded pool/.test(document.querySelector(sel)?.closest('li')?.textContent || ''), `${tick}[data-tn^="b2"]`, { timeout: 30000 }).catch(() => {});
    await s.setTicks(['b1', 'b2']);
    ok(await s.isOn('[data-tn-act="merge"]'), 'a refused note and an unread one can be ticked for a merge (the card decides, once it has read)');
    await s.press('[data-tn-act="merge"]');
    const c = await s.card();
    ok(NOT_BOTH.test(c.hist) && !c.go, `a kept verdict and a clean note: shut, with both named (${c.hist})`);
    await s.ctx.close();
  }
  // ── refused notes with refused notes: the merge is open, and says what the merged note is
  {
    REFUSED = new Set([b1, b2]); traced.length = 0;
    const s = await open();
    await s.setTicks(['b1', 'b2']);
    await s.press('[data-tn-act="merge"]');
    let c = await s.card();
    ok(/Merge 2 notes → 1 note of 200 TAC/.test(c.head) && /^The regular bridge does not follow this history, so it will not take the merged note either\./.test(c.hist) && c.then === 'The regular bridge will not take it', `two notes both found refused merge, and the card says the regular bridge will not take the result (${c.hist})`);
    ok(c.go, 'and that merge can be confirmed');
    ok(!/stays on Bitcoin/i.test(c.hist + c.then) && /the fast bridge may take it/.test(c.hist), 'it does not say the TAC can never leave Bitcoin: the fast bridge may take it');
    await s.press('[data-tn-back]');
    // both rows carry their verdict now
    ok(/shielded pool/.test(await s.rowOf('b1')) && /shielded pool/.test(await s.rowOf('b2')), 'both rows say why from then on, and can still be ticked');
    traced.length = 0;
    await s.setTicks(['b1', 'b2']);
    ok(!(await s.isOn('[data-tn-act="bridge"]')) && await s.isOn('[data-tn-act="merge"]') && /The regular bridge does not take these notes\. They can still be merged\./.test(await s.text(sheet)), 'ticked again: Bridge is shut and says why, Merge is open');
    await s.press('[data-tn-act="merge"]');
    c = await s.card();
    ok(c.go && c.then === 'The regular bridge will not take it' && traced.length === 0, 'with a verdict against each, the card opens at once and reads nothing again');
    await s.press('[data-tn-back]');
    // one refused note: Split, not Bridge
    await s.setTicks(['b1']);
    ok(!(await s.isOn('[data-tn-act="bridge"]')) && await s.isOn('[data-tn-act="split"]') && /The regular bridge does not take this note\. It can still be split\./.test(await s.text(sheet)), 'one refused note: Bridge shut, Split open');
    await s.press('[data-tn-act="split"]');
    ok(/Then ?The regular bridge will not take either note/.test(await s.text('#tn-cf')), 'the split card does not promise a bridge');
    await s.press('[data-tn-back]');
    // a refused note and one Bitcoin's proof tracks: never together
    await s.setTicks(['a2', 'b1']);
    ok(!(await s.isOn('[data-tn-act="merge"]')) && /The regular bridge takes 300 TAC and not 120 TAC: merged together, it would take none of it\. Tick only one kind\./.test(await s.text(sheet)), 'a refused note and a tracked one are not merged, and the bar says what it would cost');
    // the box over the card does not count refused notes as ready to bridge
    ok(/3 ready to bridge/.test(await s.text('#tpg-notes')), `the box counts three ready to bridge, not five (${await s.text('#tpg-notes')})`);
    await s.ctx.close();
  }
  // ── two clean notes still merge as they did
  {
    REFUSED = new Set(); traced.length = 0;
    const s = await open();
    await s.setTicks(['b1', 'b2']);
    await s.press('[data-tn-act="merge"]');
    const c = await s.card();
    ok(/transfers at most, of the \d+ the bridge proves/.test(c.hist) && /Bridged in two steps/.test(c.then) && c.go, `two clean untracked notes merge as before (${c.hist})`);
    await s.ctx.close();
  }
  ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
} finally {
  await browser.close(); server.close();
}
console.log(fails ? `\n${fails} FAILED, ${n} ok` : `\ntac refused notes checks passed (${n})`);
process.exit(fails ? 1 : 0);
