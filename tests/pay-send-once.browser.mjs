// /pay and /tac in a real browser: a payment nobody answered for, pressed again, is that same payment, and the payee gets it once.
//   relay   a TAC payment the relay took while its answer was lost; the page is loaded afresh before the second press
//   pool    BTC paid out of the pool, which the relay posts only after the page has stopped waiting: one take-out, one line in the list
//   btc     a Bitcoin payment whose broadcast nobody answered for, with the wallet's one coin in it: a link to it, and Send stays on
//   kept    a purchase and a withdrawal left open by an earlier press: the page asks about them, and says what became of them
//   tac     the first of these on /tac, where the payment has taken the whole balance
// The pool, the relay and Bitcoin are small ones that can lose what they say, and the proof is a stand-in: nothing leaves the machine.
//   PLAYWRIGHT=<path to playwright-core> [SHOTS=<dir>] [ONLY=relay|pool|btc|kept|tac] [DAPP=<dir>] node tests/pay-send-once.browser.mjs

import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join, normalize } from 'node:path';
import { direct } from './direct-route.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/zFi/node_modules/playwright-core');
const secret = await import('../dapp/sats/secret.js');
const { poseidon2 } = await import('../dapp/vendor/tacit-poseidon.min.js');
const { secp, ripemd160 } = await import('../dapp/vendor/tacit-deps.min.js');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.js': 'text/javascript', '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = createServer((r, res) => {
  let f = normalize(join(DAPP, decodeURIComponent(new URL(r.url, 'http://x').pathname)));
  if (!f.startsWith(normalize(DAPP))) { res.writeHead(403); return res.end(); }
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (!existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' });
  res.end(readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
const SECRET_URL = /\/sats\/secret\.js\?cb=[0-9a-f]+/.exec(readFileSync(join(DAPP, 'pay/index.html'), 'utf8'))[0];   // (the page's own copy of the module: the stand-in for the proof goes into that one)

let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
const hexOf = (b) => Buffer.from(b).toString('hex'), bytes = (h) => new Uint8Array(Buffer.from(h, 'hex')), strip = (x) => String(x).replace(/^0x/, '').toLowerCase();
const sha = (b) => createHash('sha256').update(b).digest(), idOf = (s) => hexOf(sha(s));
const keyOf = () => { let k; do { k = randomBytes(32); } while (k[0] === 0 || k[0] > 0xf0); return k.toString('hex'); };
const TAC = '0x' + secret.TAC_ASSET_MAINNET, ONE = 100_000_000n, FEE = 1000n, PAYEE = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', PAYEE_SPK = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (r, body, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
const READS = /^eth_(call|chainId|blockNumber|getBalance|getLogs|getCode|gasPrice|getBlockByNumber|getStorageAt|getTransactionReceipt|getTransactionByHash|getTransactionCount|feeHistory|maxPriorityFeePerGas|estimateGas)$/;

const Z = [0n]; for (let i = 1; i <= 32; i++) Z.push(poseidon2([Z[i - 1], Z[i - 1]]));
const rootOf = (leaves) => { let l = leaves.map(BigInt); for (let i = 0; i < 32; i++) { const up = []; for (let j = 0; j < l.length; j += 2) up.push(poseidon2([l[j], l[j + 1] ?? Z[i]])); l = up.length ? up : [Z[i + 1]]; } return '0x' + l[0].toString(16).padStart(64, '0'); };

// A signed transaction, as far as this needs it: its id, the coins it spends and what it pays.
function readTx(hex) {
  const b = Buffer.from(hex, 'hex'); let o = 4;
  const segwit = b[4] === 0 && b[5] === 1; if (segwit) o = 6;
  const n = () => { const f = b[o++]; if (f < 0xfd) return f; const v = f === 0xfd ? b.readUInt16LE(o) : b.readUInt32LE(o); o += f === 0xfd ? 2 : 4; return v; };
  const start = o, ins = [], outs = [];
  for (let i = n(); i > 0; i--) { const txid = Buffer.from(b.subarray(o, o + 32)).reverse().toString('hex'), vout = b.readUInt32LE(o + 32); o += 36; const len = n(); o += len + 4; ins.push(`${txid}:${vout}`); }
  for (let i = n(); i > 0; i--) { const value = Number(b.readBigUInt64LE(o)); o += 8; const len = n(); outs.push({ value, scriptpubkey: hexOf(b.subarray(o, o + len)) }); o += len; }
  const body = Buffer.concat([b.subarray(0, 4), b.subarray(start, o), b.subarray(b.length - 4)]);
  return { txid: Buffer.from(sha(sha(body))).reverse().toString('hex'), ins, outs };
}

// A wallet with `values` in the pool and `coins` sats at its Bitcoin address, in front of a pool, a relay and a Bitcoin that lose the answers `lose` names.
async function world(name, { values = [], coins = [], lose = {} }) {
  const A = keyOf(), B = keyOf(), me = secret.poolWalletFor(bytes(A), 'mainnet'), them = secret.poolWalletFor(bytes(B), 'mainnet'), relay = secret.poolWalletFor(bytes(keyOf()), 'mainnet');
  const mySpk = '0014' + hexOf(ripemd160(sha(secp.getPublicKey(bytes(A), true))));
  const W = { A, me, them, to: them.addressString, height: 970600, feed: [], nfs: [], quotes: new Map(), loads: new Map(), held: new Map(), mempool: [], submits: 0, txs: new Map(), spentBy: new Map(), lose: { submit: [], dark: false, ...lose }, errors: [], stray: [] };
  const enter = (notes, txid) => { for (const n of notes) W.feed.push({ leafIndex: W.feed.length, txid, height: W.height, leaf: n.leaf, asset: TAC, pk_eph: n.pkEph, ct_note: n.ctNote }); };
  W.height -= 100;
  values.forEach((v, i) => enter([secret.pool.createNote(me.addressString, TAC, v)], idOf(`in${i}${A}`)));
  W.height += 100;
  const utxos = coins.map((value, i) => ({ txid: idOf(`coin${i}${A}`), vout: 0, value, status: { confirmed: true, block_height: W.height - 50, block_time: 1_798_000_000 } }));
  for (const u of utxos) W.txs.set(u.txid, { ins: [`${idOf('elsewhere' + u.txid)}:0`], outs: [{ value: u.value, scriptpubkey: mySpk }], old: true });
  // what was posted is mined, and the pool has counted it
  W.settle = () => {
    W.height += 6;
    for (const [id, p] of W.loads) if (p.state === 'held') { p.state = 'broadcast'; p.carrier = idOf(id); }
    for (const p of W.loads.values()) if (!p.counted && p.carrier && !p.spend.nfs.some((nf) => W.nfs.some(([x]) => x === nf))) { p.counted = true; p.spend.nfs.forEach((nf) => W.nfs.push([nf, W.height])); enter(p.spend.outs, p.carrier); }
  };
  W.holds = (w) => secret.pool.scan(w, W.feed.map((n) => ({ leafIndex: n.leafIndex, leaf: n.leaf, asset: n.asset, pkEph: n.pk_eph, ctNote: n.ct_note }))).reduce((t, n) => t + BigInt(n.value), 0n);

  const b = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || undefined }), ctx = await b.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: 'block' });
  ctx.setDefaultTimeout(90e3);
  // the wait between two looks at the relay, and only that one, made short
  await ctx.addInitScript(() => { const st = window.setTimeout; window.setTimeout = (fn, ms, ...a) => st(fn, ms === 5000 && window.__look ? window.__look : ms, ...a); });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort());
  await ctx.route(/mempool\.space|blockstream\.info|mempool\.emzy\.de|mempool\.bitaroo\.net/, (r) => {
    const q = r.request(), path = new URL(q.url()).pathname.replace(/^\/api/, '');
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    if (q.method() === 'POST') {
      const tx = readTx(q.postData());
      if (!W.txs.has(tx.txid)) {
        if (tx.ins.some((at) => W.spentBy.has(at))) return r.fulfill({ status: 400, headers: CORS, body: 'sendrawtransaction RPC error: {"code":-26,"message":"txn-mempool-conflict"}' });
        W.txs.set(tx.txid, tx); tx.ins.forEach((at) => W.spentBy.set(at, tx.txid));
      }
      return W.lose.dark ? r.abort('connectionreset') : r.fulfill({ status: 200, headers: CORS, body: tx.txid });
    }
    if (/fees\/recommended/.test(path)) return json(r, { fastestFee: 3, halfHourFee: 2, hourFee: 2, economyFee: 1, minimumFee: 1 });
    if (/fee-estimates/.test(path)) return json(r, { 1: 3, 3: 2, 6: 2, 144: 1 });
    if (/blocks\/tip\/height/.test(path)) return r.fulfill({ status: 200, headers: CORS, body: String(W.height) });
    const addr = /^\/address\/([a-z0-9]+)\/utxo$/.exec(path);
    if (addr) return json(r, addr[1].length === 42 && addr[1].startsWith('bc1q') ? [...utxos, ...[...W.txs].filter(([, t]) => !t.old).flatMap(([txid, t]) => t.outs.map((o, vout) => ({ ...o, txid, vout, status: { confirmed: false } })).filter((o) => o.scriptpubkey === mySpk))].filter((u) => !W.spentBy.has(`${u.txid}:${u.vout}`)) : []);
    if (/\/(address|scripthash)\/[^/]+\/txs/.test(path)) return json(r, []);
    const [, id, spent] = /^\/tx\/([0-9a-f]{64})(?:\/(outspends?)(?:\/\d+)?)?$/.exec(path) || [];
    if (id && W.lose.dark) return r.abort('connectionreset');
    const t = id && W.txs.get(id);
    if (t && spent === 'outspends') return json(r, t.outs.map((_, v) => ({ spent: W.spentBy.has(`${id}:${v}`) })));
    if (t && spent) { const at = `${id}:${path.split('/').pop()}`; return json(r, { spent: W.spentBy.has(at), txid: W.spentBy.get(at) }); }
    if (t) return json(r, { txid: id, version: 2, locktime: 0, vin: t.ins.map((at) => ({ txid: at.slice(0, 64), vout: Number(at.slice(65)), witness: ['30'.repeat(71), '02' + '11'.repeat(32)], sequence: 0xffffffff })), vout: t.outs, status: t.old ? { confirmed: true, block_height: W.height - 50 } : { confirmed: false } });
    return r.fulfill({ status: 404, headers: CORS, body: 'Transaction not found' });
  });
  await ctx.route(/api\.tacit\.finance|workers\.dev/, (r) => {
    const q = r.request(), path = new URL(q.url()).pathname;
    if (q.method() === 'POST') { let reads = false; try { reads = [q.postDataJSON()].flat().every((m) => READS.test(m.method)); } catch { /* not one of those */ } if (!reads) W.stray.push(path); }
    if (path.endsWith('/preauth-sales')) return json(r, { sales: [] });
    if (path === `/assets/${secret.TAC_ASSET_MAINNET}`) return json(r, { mark_price: { unit: 1000, ts: Math.floor(Date.now() / 1000) - 3600 } });
    return json(r, []);
  });
  await ctx.route(/^https:\/\/tacit-btc-pool(-relay)?-mainnet\.onrender\.com\//, (r) => {
    const q = r.request(), u = new URL(q.url()), p = u.pathname, says = (status, error) => json(r, { error }, status);
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    if (p === '/btc-pool/relay/info') return json(r, { address: relay.addressString, fees: { [TAC]: String(FEE) }, carrierVb: 1300 });
    if (p === '/btc-pool/relay/quote') { const quoteId = `q${W.quotes.size + 1}`; W.quotes.set(quoteId, { used: false }); return json(r, { quoteId, fee: String(FEE), address: relay.addressString, bind: { txid: idOf(quoteId), vout: 0 }, exitVout: 0 }); }
    if (p === '/btc-pool/relay/submit') {
      const { payload, quoteId } = q.postDataJSON(), spend = JSON.parse(Buffer.from(strip(payload), 'hex').toString()), quote = W.quotes.get(quoteId), how = W.lose.submit.shift();
      W.submits++;
      if (!quote) return says(400, 'unknown quote');
      if (quote.used) return says(400, 'quote already used');
      if (spend.nfs.some((nf) => W.nfs.some(([x]) => x === nf))) return says(400, 'nullifier already spent');
      if (spend.nfs.some((nf) => W.held.has(nf))) return says(400, 'nullifier held by another pending payload');
      quote.used = true;
      const id = `p${W.loads.size + 1}${A.slice(0, 6)}`;
      W.loads.set(id, { spend, state: 'held' }); spend.nfs.forEach((nf) => W.held.set(nf, id));
      return how === 'lost' ? r.abort('connectionreset') : json(r, { id });
    }
    const load = p.startsWith('/btc-pool/relay/status/') ? W.loads.get(p.split('/').pop()) : null;
    if (p.startsWith('/btc-pool/relay/status/')) return load ? json(r, { state: load.state, reason: null, carrier: load.carrier || null }) : says(404, 'unknown payload');
    if (p === '/btc-pool/status') return json(r, { height: W.height, halted: false });
    if (p === '/btc-pool/notes') { const from = Number(u.searchParams.get('from') || 0); return json(r, { notes: W.feed.slice(from), next: W.feed.length }); }
    if (/^\/btc-pool\/root\/\d+$/.test(p)) { const h = Number(p.split('/').pop()); return json(r, { root: rootOf(W.feed.filter((n) => n.height <= h).map((n) => n.leaf)), retained: true }); }
    if (p === '/btc-pool/nullifiers') return json(r, { nullifiers: W.nfs, next: null });
    if (p === '/sp/hints') return json(r, { hints: [], next: null });
    return says(404, 'not found');
  });
  await direct(ctx, ['api', 'rpc', 'btcPool', 'keeper']);
  W.page = await ctx.newPage(); W.end = async () => { ok(!W.errors.length, `${name}: no page errors ${W.errors.join(' | ')}`); await b.close(); };
  W.page.on('pageerror', (e) => W.errors.push(e.message));
  W.shot = (s) => (process.env.SHOTS ? W.page.screenshot({ path: join(process.env.SHOTS, `once-${name}-${s}.png`), fullPage: true }) : null);
  // the proof: what the spend is, as the small relay above reads it
  W.stub = () => W.page.evaluate(async (url) => {
    const m = await import(url), hex = (x) => [...x].map((c) => c.toString(16).padStart(2, '0')).join(''), bare = (x) => String(x).replace(/^0x/, '').toLowerCase();
    m.poolClient.artifactBytes = async () => 0; m.poolClient.system = async () => ({});
    m.pool.prove = async (s) => {
      const payload = new TextEncoder().encode(JSON.stringify({ nfs: s.nullifiers.map(bare), outs: s.outputs.map(({ leaf, pkEph, ctNote }) => ({ leaf, pkEph, ctNote })), exit: s.exit ? { vout: s.exit.exitVout, value: String(s.exit.value) } : null }));
      return { payload, payloadHex: hex(payload) };
    };
  }, SECRET_URL);
  W.status = () => W.page.$eval('#status', (x) => x.textContent.replace(/\s+/g, ' ').trim());
  W.until = (re, sel = '#status', ms = 60e3) => W.page.waitForFunction(([s, q]) => new RegExp(s).test(document.querySelector(q)?.textContent.replace(/\s+/g, ' ') || ''), [re.source, sel], { timeout: ms }).then(() => true, async () => { console.log(`     (waited for ${re}, and it says: ${(await W.page.$eval(sel, (x) => x.textContent).catch(() => '—')).replace(/\s+/g, ' ').slice(0, 300)})`); return false; });
  W.can = (sel = '#f-go') => W.page.waitForFunction((q) => { const x = document.querySelector(q); return x && !x.disabled && x.getAttribute('aria-busy') !== 'true'; }, sel, { timeout: 30e3 }).then(() => true, () => false);
  W.fill = async (to, amount) => { await W.page.fill('#f-to', to); await W.page.fill('#f-amt', amount); };
  W.open = async (hash) => {
    await W.page.goto('about:blank');                                 // (the same address again is not a page loaded afresh)
    await W.page.goto(`${ORIGIN}/pay/${hash}`);
    await W.page.waitForFunction(() => !!document.querySelector('#form [data-gate]') || !document.querySelector('#tabs')?.hidden);
    await W.page.waitForTimeout(300);
    if (await W.page.$('#form [data-gate]')) {
      await W.page.click('#form [data-gate]'); await W.page.click('dialog.bsheet [data-in="paste"]'); await W.page.fill('#ws-hex', A); await W.page.click('dialog.bsheet [data-in="key"]');
    }
    await W.page.waitForSelector('#tabs:not([hidden])');
  };
  W.balance = async (re) => ok(await W.until(re, '#bal'), `${name}: the balance reads ${(await W.page.textContent('#bal')).replace(/\s+/g, ' ').trim()}`);
  return W;
}
const OPEN = /Your last press of this payment is still open\. Pressing again finishes that same one: it can only go out once\./;

const runs = {
  async relay() {
    const W = await world('relay', { values: [ONE, ONE, ONE, ONE], lose: { submit: ['lost'] } }), { page } = W;
    const STILL = /The relay hasn’t posted it yet and may still\..*Pressing again checks on this same payment: it can only go out once\./;
    await W.open('#tac'); await W.balance(/^ ?4 TAC, shielded/); await W.stub();
    await W.fill(W.to, '0.1'); await W.can();
    ok(!OPEN.test(await page.textContent('#f-rcpt')), 'relay: a first payment is offered as one');
    await page.click('#f-go');
    await page.click('#status [data-ask="no"]');
    ok(await W.until(STILL), `relay: after a lost answer it says: ${await W.status()}`);
    await W.balance(/^ ?2 TAC, shielded · 2 set aside for a payment still open/);      // (a payment of one note takes a second along)
    ok(await W.can() && OPEN.test(await page.textContent('#f-rcpt')), 'relay: the form, still filled in, says the payment is open, and Send is on');
    await W.shot('open');

    await W.open('#tac'); await W.balance(/^ ?2 TAC, shielded · 2 set aside for a payment still open/); await W.stub();
    await W.fill(W.to, '0.1');
    ok(await W.can() && OPEN.test(await page.textContent('#f-rcpt')), 'relay: so does the page loaded afresh');
    await W.fill(W.to, '0.2'); await W.can();
    ok(!OPEN.test(await page.textContent('#f-rcpt')), 'relay: another amount is another payment');
    await W.fill(W.to, '0.1'); await W.can();
    await page.click('#f-go');
    await page.click('#status [data-ask="no"]');
    ok(await W.until(STILL) && W.loads.size === 1, `relay: pressed again while the relay has it, with two more notes to spend, it is that same payment (the relay has ${W.loads.size})`);
    await W.can(); W.settle();                                        // the relay posts what it has, and the pool counts it
    await page.click('#f-go');
    ok(await W.until(/^Sent 0\.1 TAC privately through the relay\. This is the payment from your last press: it went out once\./), `relay: and once it is out, it is found: ${await W.status()}`);
    W.settle();
    ok(W.holds(W.them) === ONE / 10n && W.loads.size === 1, `relay: they hold 0.1 TAC (${Number(W.holds(W.them)) / 1e8}), from one payment (${W.loads.size})`);
    await W.shot('found');
    await W.fill(W.to, '0.1'); await W.can();
    ok(!OPEN.test(await page.textContent('#f-rcpt')), 'relay: and the next one of the same amount is a new payment');
    await W.end();
  },
  async pool() {
    const W = await world('pool', { values: [100n * ONE, 100n * ONE] }), { page } = W;
    await W.open('#btc'); await W.stub();
    await W.fill(PAYEE, '0.0005'); await page.click('#f-via');
    ok(await W.can(), `pool: it can be paid through the pool: ${(await page.textContent('#f-rcpt')).replace(/\s+/g, ' ').slice(0, 160)}`);
    await page.evaluate(() => { window.__look = 15; });
    await page.click('#f-go');
    ok(await W.until(/The relay hasn’t posted it yet and may still\..*Pressing again checks on this same payment: it can only go out once\./), `pool: the relay is slow: ${await W.status()}`);
    await page.waitForTimeout(500);
    const jobs = () => page.$$eval('.pooljobs .kv', (x) => x.length);
    ok(await W.can() && OPEN.test(await page.textContent('#f-rcpt')) && await jobs() === 1, `pool: the form says it is open, Send is on, and the list has one (${await jobs()})`);
    await W.shot('open');
    await page.click('#f-rcpt [data-via="direct"]');
    ok(await W.until(/This same payment is still being taken out of the pool, below\. Sending it from here pays them a second time\./, '#f-rcpt'), 'pool: sent directly instead, it warns that they would be paid twice');
    await page.click('#f-rcpt [data-via="pool"]'); await W.can();

    await W.open('#btc'); await W.stub(); await page.evaluate(() => { window.__look = 300; });
    await W.fill(PAYEE, '0.0005'); await page.click('#f-via');
    ok(await W.can() && OPEN.test(await page.textContent('#f-rcpt')), 'pool: so does the page loaded afresh');
    const first = W.submits;
    await page.click('#f-go');
    await page.waitForTimeout(1500);
    W.settle();
    ok(await W.until(/^0\.0005 BTC is on its way\..* This is the payment from your last press: it went out once\./), `pool: pressed again, it is the same one: ${(await W.status()).slice(0, 220)}`);
    await page.waitForTimeout(500);
    ok(W.submits === first && W.loads.size === 1 && await jobs() === 1, `pool: one take-out (${W.loads.size}), handed over once (${W.submits}), one line (${await jobs()})`);
    await W.shot('found');
    await W.end();
  },
  async btc() {
    const W = await world('btc', { coins: [200_000], lose: { dark: false } }), { page } = W;
    // (and the page is done looking at the coin: one it is still checking is held back, and with Bitcoin dark it never could finish)
    await W.open('#btc'); await W.balance(/0\.002 ?BTC(?!.*checking)/);
    await W.fill(PAYEE, '0.0015'); await W.can();
    W.lose.dark = true;
    await page.click('#f-go');
    ok(await W.until(/^Bitcoin did not answer, so this payment may or may not have gone out\. It is kept here: pressing Send again sends this same payment, which can only go out once\./), `btc: nobody answers: ${await W.status()}`);
    const sent = [...W.txs].filter(([, t]) => !t.old), link = await page.$$eval('#status a[href]', (x) => x.map((a) => a.href));
    ok(sent.length === 1 && link.some((h) => h.endsWith(sent[0][0])), `btc: with a link to the transaction (${link.join(' ') || 'none'})`);
    ok(await W.can() && OPEN.test(await page.textContent('#f-rcpt')), 'btc: the form says the payment is open, and Send is on, its one coin in it or not');
    await W.shot('open');
    W.lose.dark = false;
    await page.click('#f-go');
    ok(await W.until(/^Sent 0\.0015 BTC.* This is the payment from your last press: it went out once\./), `btc: pressed again, it is found: ${await W.status()}`);
    const paid = [...W.txs.values()].filter((t) => !t.old).flatMap((t) => t.outs).filter((o) => o.scriptpubkey === PAYEE_SPK);
    ok(paid.length === 1 && paid[0].value === 150_000, `btc: they are paid once (${paid.map((o) => o.value).join(', ')} sats)`);
    await W.shot('found');
    await W.end();
  },
  async kept() {
    const W = await world('kept', { values: [5n * ONE], coins: [200_000] }), { page } = W;
    const name = (...what) => idOf(['tacit-pool-kept', 'mainnet', W.me.addressString, ...what].join('|')).slice(0, 32), id = (s) => idOf(s + W.A);
    const out = (s) => { W.txs.set(id(s), { ins: [`${id(s + '-first')}:0`], outs: [{ value: 546, scriptpubkey: '0014' + '22'.repeat(20) }] }); return { txid: id(s), commitTxid: id(s + '-first'), txs: ['00'], sats: 1500, ins: [], k: s }; };
    const [n] = secret.pool.scan(W.me, W.feed.map((x) => ({ leafIndex: x.leafIndex, leaf: x.leaf, asset: x.asset, pkEph: x.pk_eph, ctNote: x.ct_note })));
    const note = { leaf: '0x' + '33'.repeat(32), asset: TAC, pkEph: '0x02', ctNote: '0x00', value: String(25n * ONE) };
    const open = {
      [name('buy', secret.TAC_ASSET_MAINNET)]: { at: Date.now(), tries: [{ ...out('bought'), back: { poolNote: note, total: note.value, sats: 24_500 } }] },
      [name('exit', secret.TAC_ASSET_MAINNET, String(2n * ONE))]: { at: Date.now(), tries: [{ ...out('withdrawn'), nfs: [strip(n.nf)], leaves: ['44'.repeat(32)], change: String(3n * ONE), left: String(2n * ONE), back: { exit: { vout: 0, value: String(2n * ONE), blinding: '0x' + '05'.repeat(32), cx: '0x01', cy: '0x02' } } }] },
    };
    await page.addInitScript((v) => { if (location.protocol === 'http:' && !sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('tacit-pool-unanswered-v1', v); } }, JSON.stringify(open));
    await W.open('#tac'); await W.balance(/^ ?5 TAC, shielded/); await W.stub();
    await page.click('#tabs [data-tab="move"]');
    ok(await W.until(/^Bitcoin did not answer for your last purchase, so it may or may not have gone out\. Check on it$/, '#f-lots'), `kept: an open purchase takes the place of the lots: ${(await page.textContent('#f-lots')).trim()}`);
    await W.shot('open');
    await W.can('[data-buy-check]'); await page.click('[data-buy-check]');
    ok(await W.until(/^Bought 25 TAC straight into the pool for 24,500 sats\. This is the purchase from your last press: it went out once\./), `kept: and it is found: ${await W.status()}`);
    ok(await W.until(/^(Reading the market|Nothing listed)/, '#f-lots'), 'kept: then the market is there again');
    await page.fill('#f-xamt', '2'); await W.can('#f-exit'); await page.click('#f-exit');
    ok(await W.until(/^Withdrew 2 TAC to your Bitcoin address\. This is the withdrawal from your last press: it went out once\./), `kept: an open withdrawal likewise: ${await W.status()}`);
    ok(!W.loads.size && ![...W.txs].some(([x, t]) => !t.old && ![id('bought'), id('withdrawn')].includes(x)), 'kept: nothing else was sent');
    await W.shot('found');
    await W.end();
  },
  async tac() {
    const W = await world('tac', { values: [ONE], lose: { submit: ['lost'] } }), { page } = W, st = '#tp-st-send';
    await page.goto(`${ORIGIN}/tac/#pool/send`);
    await page.click('#wallet'); await page.click('#ws-in [data-in="paste"]'); await page.fill('#ws-hex', W.A); await page.click('#ws-in [data-in="key"]');
    await page.waitForFunction(() => !!document.querySelector('#wallet-dot.on') && !/Opening/.test(document.querySelector('#wallet-label').textContent));
    await page.evaluate(() => { const d = document.querySelector('#sheet-wallet'); if (d?.open) d.close(); });
    await W.until(/^\s*1(\.0+)? TAC shielded, in 1 note\b/, '#tp-bal'); await W.stub();
    const press = async () => { await page.fill('#tp-send-to', W.to); await page.fill('#tp-send-amt', '0.1'); await page.click('#tp-send-go'); };
    await press();
    await page.click(`${st} button:text-is("Not now")`);
    ok(await W.until(/The relay hasn’t posted it yet and may still\..*Pressing again checks on this same payment: it can only go out once\./, st), `tac: after a lost answer it says: ${(await page.textContent(st)).trim()}`);
    ok(await W.until(/^0 TAC shielded, in 0 notes · 1 TAC set aside for a payment still open/, '#tp-bal'), `tac: the balance says where it is: ${(await page.textContent('#tp-bal')).trim()}`);
    await W.shot('open');
    await W.can('#tp-send-go'); W.settle(); await press();
    ok(await W.until(/^Sent 0\.1 TAC in .*The relay posted it, for a fee in TAC\. This is the payment from your last press: it went out once\./, st), `tac: pressed again with nothing left to spend, it is found: ${(await page.textContent(st)).trim()}`);
    W.settle();
    ok(W.holds(W.them) === ONE / 10n && W.loads.size === 1, `tac: they hold 0.1 TAC (${Number(W.holds(W.them)) / 1e8}), from one payment (${W.loads.size})`);
    await W.shot('found');
    await W.end();
  },
};
const only = process.env.ONLY?.split(',');
try { for (const [name, run] of Object.entries(runs)) if (!only || only.includes(name)) await run().catch((e) => ok(false, `${name}: ${e.message.split('\n')[0]}`)); }
finally { server.close(); }
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
