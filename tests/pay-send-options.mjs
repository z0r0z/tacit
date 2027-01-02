#!/usr/bin/env node
// The Send card of the Pay page, for every coin it can send and every kind of address, in a real browser. The page's own code draws it; the key and the balances are put in place through a
// hook this test appends to a copy of the page's module (served without its CSP, which hashes that module). Nothing leaves the machine.
//   · it opens on a coin that is held, and stays there once an amount, a coin or somebody to pay is in;
//   · an address the coin does not pay is named, and one press changes to a coin that pays it, with the address kept;
//   · an empty balance says where it is empty, and its link leads to the place that fills it;
//   · Request asks for a coin anyone can pay with, by a link or on Starfish's page, and Send goes back to the coin it was on;
//   · nothing new goes into the Pay pool: its coins are listed for who holds them, and a wallet's coin is a plain transfer;
//   · what is held in Starfish is handed to its page with the amount and the address, and the link carries neither;
//   · signed out, what the Tacit key holds asks for the sign-in first, by every way there is, and comes back to the payment as it was.
//
//   PLAYWRIGHT=/Users/z/tacit/node_modules/playwright-core node tests/pay-send-options.mjs      (DAPP=<dir> to try another build, SHOTS=<dir> to keep pictures)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/tacit/node_modules/playwright-core');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname, SHOTS = process.env.SHOTS || '';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

const bare = (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
let PAGE = bare(frontPage(join(DAPP, 'index.html')));
const at = PAGE.indexOf('const store = {'), end = PAGE.indexOf('</script>', at);
if (at < 0 || end < 0) { console.log('FAIL   the page has the names this test hooks into'); process.exit(1); }
PAGE = PAGE.slice(0, end) + '\n;globalThis.__t = { S, P, BTC, HXWB, HX, PV, get CH() { return CH; }, TPX, store, TOKEN_POOLS, TAC_BTC_ID, pvWho, setKey, addressFor, get UNI() { return UNI; }, paintHx, hxBalPaint, hxHave, hxSync, stub: () => { pfLoad = pvLoad = () => Promise.resolve(); } };\n' + PAGE.slice(end);
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f = join(DAPP, path);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (path !== '/' && !existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': path === '/' ? TYPES['.html'] : TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(path === '/' ? PAGE : extname(f) === '.html' ? bare(readFileSync(f, 'utf8')) : readFileSync(f));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`, KEY = '11'.repeat(31) + '22';
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
const FEE = JSON.stringify({ assets: [{ asset: 1, least: '1000', tip: '39000' }, { asset: 2, least: '1000000', tip: '37000000' }, { asset: 3, least: '2000000', tip: '57000000' }, { asset: 4, least: '1000', tip: '31000' }] });

// the balances, in whole coins; one left out is held as none
function SEED(x) {
  const t = globalThis.__t, E6 = 10n ** 6n, E8 = 10n ** 8n, E18 = 10n ** 18n, pub = t.S.key.pubHex, big = (v, one) => BigInt(Math.round((v || 0) * 1e6)) * one / 1000000n;
  const pool = (id, v) => ({ id, value: big(v, E8), notes: v ? [{ value: String(big(v, E8)), id: 'n' + id }] : [] }), kept = (slug, v, one) => t.store.set(`tacit-lite-device-bal-v1:${slug}:${pub}`, { v: String(big(v, one)), at: Date.now() });
  Object.assign(t.TPX, { at: Date.now(), v: { mid: 0.0005, ethBtc: 30, usdBtc: 60000, wst: 1.2 } });      // ether $2,000, TAC $1
  t.P.err = t.P.scanning = null;
  t.P.scan = { at: Date.now(), since: Date.now(), notes: [], eth: pool('e', x.eth), cusd: pool('u', x.cusd), cusdt: pool('t'), tac: pool('c', x.tac), rtac: pool('r'), cbtc: pool('b', x.cbtc),
    pending: [], others: [], spentNotes: [], partial: false, cbtcUnread: false, farmPositions: [], leafCount: 1, reading: false, byAsset: {} };
  Object.assign(t.HXWB, { who: t.S.address, at: Date.now(), p: null, v: { ether: big(x.ether, E18), wtac: big(x.wtac, E18), wusdc: big(x.wusdc, E6), wusdt: big(x.wusdt, E6) } });
  kept('1', x.pp, E18);
  for (const [k, sym, one] of [['ptac', 'TAC', E18], ['usdc', 'USDC', E6], ['usdt', 'USDT', E6]]) { const p = t.TOKEN_POOLS.find((q) => q.sym === sym); if (p) kept(p.slug, x[k], one); }
  Object.assign(t.BTC, { pub, got: 3, sats: big(x.btc, E8), silent: 0n, pending: 0n, held: x.tacb ? [{ id: t.TAC_BTC_ID, ticker: 'TAC', decimals: 8, balance: big(x.tacb, E8), notes: [] }] : [], err: null, loading: null, at: Date.now() });
  Object.assign(t.CH, { pub, bal: big(x.ctac, E8), err: null, at: Date.now(), scanP: null });
  const rows = Object.entries(x.starfish || {}).map(([k, v]) => ({ asset: { eth: 1, tac: 2, dai: 3, wsteth: 4 }[k], units: String(big(v, E8)), coming: '0' }));
  Object.assign(t.PV, { who: t.pvWho(), roots: ['r'] });
  Object.assign(t.PV.starfish, { rows, err: null, p: null, at: Date.now() });
  Object.assign(t.PV.tide, { rows: [], err: null, p: null, at: Date.now() });
  t.hxSync();
}
const HELP = () => {
  const on = (e) => !!e && !e.hidden && e.getClientRects().length > 0, t = (q) => { const e = document.querySelector(q); return on(e) ? e.textContent.replace(/\s+/g, ' ').trim() : ''; };
  window.__put = (q, v, ev = 'input') => { const e = document.querySelector(q); e.value = v; e.dispatchEvent(new Event(ev, { bubbles: true })); };
  window.__say = () => ({ coin: document.querySelector('#hx-sa')?.value, where: t('#hx-panel .fh .where'), rc: t('#hx-rc'), warn: on(document.querySelector('#hx-rc.warn')), way: t('#hx-way'), have: t('#hx-have'), line: t('#hx-q'), see: t('#hx-receipt'),
    go: t('#hx-go'), off: !!document.querySelector('#hx-go')?.disabled, amt: document.querySelector('#hx-amt')?.value, to: document.querySelector('#hx-rcpt')?.value, sec: document.documentElement.dataset.sec || '', sheet: document.querySelector('dialog.sheet[open]')?.id || '' });
};
const errors = [];
const open = async ({ hold = null, phone = false, dark = false } = {}) => {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1100, height: 900 }, isMobile: phone, hasTouch: phone, colorScheme: dark ? 'dark' : 'light', serviceWorkers: 'block', reducedMotion: 'reduce' });
  await ctx.route((u) => !String(u).startsWith(BASE), (r) => (/\/v2-beta\/fee/.test(r.request().url()) ? r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: FEE }) : r.abort()));
  await ctx.addInitScript(HELP);
  ctx.setDefaultTimeout(90000);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(String(e.stack || e).slice(0, 300)));
  await p.goto(`${BASE}/#/payments/send`, { waitUntil: 'commit' });
  await p.waitForSelector('#hx-sa', { state: 'attached', timeout: 60000 });
  if (hold) {
    await p.waitForFunction(() => !!globalThis.__t, null, { timeout: 60000 });
    await p.evaluate((priv) => { globalThis.__t.stub(); globalThis.__t.setKey({ priv, mode: 'key' }, { quiet: true }); }, KEY);
    await p.waitForFunction(() => !!globalThis.__t.S.key?.tacit, null, { timeout: 60000 });
    await p.evaluate(SEED, hold);
  }
  return p;
};
const say = (p) => p.evaluate(() => window.__say()), put = (p, q, v, ev) => p.evaluate((a) => window.__put(...a), [q, v, ev]), pick = (p, k) => put(p, '#hx-sa', k, 'change');
const until = (p, f, arg, ms = 20000) => p.waitForFunction(f, arg, { timeout: ms }).then(() => true, () => false);
const shot = (p, name) => (SHOTS ? p.screenshot({ path: join(SHOTS, `${name}.png`) }) : null);

// What each balance pays, as the code that sends it takes it
const KIND = { sfeth: 'starfish', sftac: 'starfish', sfdai: 'starfish', sfwst: 'starfish', pp: 'pay', ptac: 'pay', usdc: 'pay', usdt: 'pay', ctac: 'chain', eth: 'v1', tac: 'v1', cusd: 'v1', cbtc: 'v1', ether: 'wallet', wtac: 'wallet', wusdc: 'wallet', wusdt: 'wallet', btc: 'btc', tacb: 'tacb' };
const PAYS = { starfish: ['eth', 'tacit2', 'name'], pay: ['eth', 'tacit1', 'bp1', 'name'], chain: ['eth', 'tacit1', 'stealth', 'name'], v1: ['eth', 'tacit1', 'name'], wallet: ['eth', 'name'], btc: ['btc', 'tacit1', 'name'], tacb: ['tacit1', 'tcs1', 'name'] };
const X = '0x1111111111111111111111111111111111111111', T2 = `tacit2:${'a1'.repeat(32)}`, BC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const ST = 'st:eth:0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f8179802c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';
const NAMED = { eth: 'an Ethereum address', btc: 'a Bitcoin address', tacit1: 'a tacit1 address', bp1: 'a Pay pool address', tacit2: 'a Starfish address', tcs1: 'a shielded Bitcoin address', stealth: 'a stealth address' };
const ALL = { eth: 1.2, tac: 900, cusd: 50, cbtc: 0.02, ether: 0.8, wtac: 2000, wusdc: 300, wusdt: 20, pp: 0.4, ptac: 700, usdc: 120, usdt: 5, ctac: 60, btc: 0.05, tacb: 40, starfish: { eth: 2.5, tac: 3000, dai: 300, wsteth: 1 } };

const runs = {
  async everyCoin() {
    const p = await open({ hold: ALL });
    let s = await say(p);
    ok(s.coin === 'sfeth' && /Starfish/.test(s.where) && !(await p.evaluate(() => globalThis.__t.HX.sendPick)), `it opens on what is held in Starfish and worth the most (${s.coin}, ${s.where})`);
    await p.evaluate(SEED, { ...ALL, starfish: { eth: 0.1, tac: 9000 } });
    s = await say(p);
    ok(s.coin === 'sfeth', `and stays on it while it is held, whatever lands next (${s.coin})`);
    await shot(p, 'send-open');
    const mine1 = await p.evaluate(() => { const t = globalThis.__t, k = '33'.repeat(32); return { tacit1: t.addressFor(k), bp1: Object.values(t.UNI.unifiedAddress(k, null, null)).find((x) => /^bp1/.test(x)) }; });
    const to = { eth: X, btc: BC, ...mine1, tacit2: T2, tcs1: `tcs1${'q'.repeat(58)}`, stealth: ST, name: 'alice.wei' };
    const rows = await p.evaluate((to) => {
      const out = [], go = () => document.querySelector('#hx-go');
      for (const k of [...document.querySelector('#hx-sa').options].map((o) => o.value)) for (const [is, a] of Object.entries(to)) {
        globalThis.__t.HX.took = 0;
        window.__put('#hx-rcpt', ''); window.__put('#hx-sa', k, 'change'); window.__put('#hx-amt', '1'); window.__put('#hx-rcpt', a);
        const was = window.__say();
        if (/^Switch to /.test(was.go)) { go().click(); go().click(); }      // (pressed twice at once: the second press is not a payment)
        out.push({ k, is, was, now: window.__say() });
      }
      return out;
    }, to);
    const known = rows.filter((r) => KIND[r.k]), pays = (k, is) => PAYS[KIND[k]].includes(is), bad = (list) => list.map((r) => `${r.k}/${r.is}: ${r.was.go} | ${r.was.rc} -> ${r.now.coin} ${r.now.go}`).slice(0, 4).join(' ; ');
    ok(new Set(known.map((r) => r.k)).size === Object.keys(KIND).length && known.length === rows.length, `every coin in the list is one this test knows (${[...new Set(rows.map((r) => r.k))].join()})`);
    const mine = known.filter((r) => pays(r.k, r.is)), other = known.filter((r) => !pays(r.k, r.is));
    let wrong = mine.filter((r) => /^Switch|^Check/.test(r.was.go) || r.was.warn || r.was.off);
    ok(mine.length > 50 && !wrong.length, `an address the coin pays is taken as it is: ${mine.length} cases (${bad(wrong) || 'all'})`);
    wrong = other.filter((r) => !/^Switch to /.test(r.was.go) || !r.was.warn || r.was.off || !r.was.rc.startsWith(`That is ${NAMED[r.is]}. It is paid `));
    ok(other.length > 50 && !wrong.length, `one it does not pay is named, with the coin to change to on the button: ${other.length} cases (${bad(wrong) || 'all'})`);
    wrong = other.filter((r) => r.now.coin === r.k || !pays(r.now.coin, r.is) || r.now.warn || r.now.to !== r.was.to || /^Switch|^Check/.test(r.now.go));
    ok(!wrong.length, `and one press is on a coin that pays it, with the address kept (${bad(wrong) || 'all'})`);
    const sym = await p.evaluate(() => Object.fromEntries([...document.querySelector('#hx-sa').options].map((o) => [o.value, o.textContent.trim().split(' ')[0]])));
    wrong = other.filter((r) => sym[r.now.coin] !== sym[r.k] && known.some((q) => sym[q.k] === sym[r.k] && pays(q.k, r.is)));
    ok(!wrong.length, `the same coin held elsewhere comes before another coin (${wrong.map((r) => `${r.k}/${r.is} -> ${r.now.coin}`).join() || 'always'})`);
    ok(mine.filter((r) => KIND[r.k] === 'starfish').every((r) => r.was.go === 'Continue in Starfish') && mine.filter((r) => r.k === 'ether' && r.is === 'eth').every((r) => r.was.go === 'Send ETH' && /A public transfer/.test(r.was.way))
      && mine.filter((r) => KIND[r.k] === 'wallet' && r.is === 'name').every((r) => /^Send (ETH|TAC|USD[CT])$/.test(r.was.go) && /A public transfer/.test(r.was.way)) && mine.filter((r) => r.k === 'pp' && r.is === 'eth').every((r) => r.was.go === 'Send to the address' && /Taken out of the pool/.test(r.was.way)), 'the button and the line over it say what that press does');

    // what is held in the Pay pool is in the list, under its name, and each coin says who it pays
    const listed = () => p.evaluate(() => { const t = globalThis.__t, sel = document.querySelector('#hx-sa'); document.querySelector('#hx-panel .coin[data-pk="hx-sa"]').click(); document.querySelector('#hx .pk .pk-kind [data-kind="private"]').click();
      const box = document.querySelector('#hx .pk'), seen = (q) => [...box.querySelectorAll(q)].filter((e) => !e.hidden), r = { homes: seen('.pk-sub').map((e) => e.textContent.trim()).join(), coins: seen('.pk-r').map((e) => e.dataset.v).join(), pp: box.querySelector('[data-v="pp"] small')?.textContent.trim() || '', marks: box.querySelectorAll('[data-v="pp"] .cm svg').length }; document.querySelector('#hx').__pkClose(); return r; });
    let l = await listed();
    ok(l.homes === 'Starfish,Pay pool,Tacit chain,V1 pool' && /pp,ptac,usdc,usdt/.test(l.coins) && /^private ETH · pay anyone on/.test(l.pp) && l.marks >= 2, `what is held in the Pay pool is listed under its name (${l.homes}: ${l.coins})`);

    // what is no address is said, by what it looks like
    for (const [v, re] of [['hello', /not an address or a name/], [X.slice(0, 20), /not whole or has a typo/], ['alice.com', /ends in \.wei, \.gwei or \.eth/]]) {
      await pick(p, 'ether'); await put(p, '#hx-amt', '0.1'); await put(p, '#hx-rcpt', v);
      await p.click('#hx-go');
      s = await say(p);
      ok(re.test(s.line) && s.coin === 'ether', `"${v}" is no recipient, and the press says why (${s.line})`);
    }
    await put(p, '#hx-rcpt', `  ${X.slice(0, 20)}\n${X.slice(20)} `);
    ok(await p.evaluate((x) => globalThis.__t.HX.rcpt === x, X) && /A public transfer/.test((await say(p)).way), 'an address pasted in two lines is one address');

    // the same coin held privately is offered for a transfer everyone would see
    s = await say(p);
    ok(/^You also hold 0\.4 ETH in the Pay pool\. Sent from there, nobody sees it is from you\./.test(s.have), `a transfer in the open says what is held privately too, and covers it: 0.1 ETH is more than Starfish's (${s.have})`);
    await put(p, '#hx-amt', '0.05');
    await p.click('#hx-have [data-hxtake]');
    s = await say(p);
    ok(s.coin === 'sfeth' && s.amt === '0.05' && s.to.replace(/\s/g, '') === X && s.go === 'Continue in Starfish', `and one press sends from there, with the amount and the address kept (${s.coin} ${s.amt})`);

    // the caret stays where it was when a read lands and the card is drawn again
    await pick(p, 'wtac'); await put(p, '#hx-rcpt', 'alice.wei');
    await p.evaluate(() => { const r = document.querySelector('#hx-rcpt'); r.focus(); r.setSelectionRange(2, 2); globalThis.__t.paintHx(); });
    ok(await p.evaluate(() => { const r = document.activeElement; return r.id === 'hx-rcpt' && r.selectionStart === 2; }), 'a card drawn again keeps the caret where it was');

    // what is asked for in a request is a coin that whoever pays can have
    await put(p, '#hx-rcpt', ''); await put(p, '#hx-amt', '25');
    const ask = async (k) => { await pick(p, k); await put(p, '#hx-amt', '25'); await p.evaluate(() => { location.hash = '#/payments/request'; }); await until(p, () => globalThis.__t.HX.ask); const r = await say(p); await p.evaluate(() => { location.hash = '#/payments/send'; }); await until(p, () => !globalThis.__t.HX.ask && !!document.querySelector('#hx-rcpt')); return { r, back: await say(p) }; };
    for (const [k, want] of [['wtac', 'sftac'], ['sftac', 'sftac'], ['ptac', 'sftac'], ['ether', 'sfeth'], ['pp', 'sfeth'], ['sfdai', 'sfdai'], ['usdc', 'sfdai'], ['btc', 'btc']]) {
      const { r, back } = await ask(k);
      ok(r.coin === want && back.coin === k && back.amt === '25', `a request from ${k} asks for ${r.coin}, and Send is on ${back.coin} again with ${back.amt} typed`);
    }

    // asked for in Starfish, it is its page that makes the address, for any amount; asked for in BTC, a link does
    await pick(p, 'btc'); await p.evaluate(() => { location.hash = '#/payments/request'; }); await until(p, () => globalThis.__t.HX.ask);
    s = await say(p);
    ok(/^(Copy|Share) payment link$/.test(s.go) && /a Tacit wallet with BTC/.test(s.see) && await p.evaluate(() => !!document.querySelector('#hx-amt')), `BTC is asked for with a link (${s.go} | ${s.see})`);
    await pick(p, 'sfeth');
    s = await say(p);
    ok(s.go === 'Continue in Starfish' && /any wallet or exchange, or Starfish/.test(s.see) && /any amount/.test(await p.evaluate(() => document.querySelector('#hx-panel .f').textContent)) && await p.evaluate(() => !document.querySelector('#hx-amt') && document.querySelector('#hx-qr').hidden), `ETH is asked for on Starfish's page, for any amount (${s.go} | ${s.see})`);
    await shot(p, 'request-starfish');
    ok((await p.evaluate(() => [...document.querySelector('#hx-sa').options].map((o) => o.value).join())) === 'sfeth,sftac,sfdai,sfwst,ctac,tacb,btc', 'and no coin of the Pay pool is asked for');
    await p.evaluate(() => { location.hash = '#/payments/send'; }); await until(p, () => !globalThis.__t.HX.ask && !!document.querySelector('#hx-rcpt'));

    // what Starfish holds is sent from its own page
    await p.evaluate(SEED, ALL);
    await pick(p, 'sfeth'); await put(p, '#hx-rcpt', T2);
    await p.click('#hx-bal');
    ok(await until(p, () => document.querySelector('#hx-amt').value === '2.4996' && /^They get/.test(window.__say().see)), `Max leaves room for the fee, which is on top: 2.5 less 0.0004 (${(await say(p)).amt})`);
    await put(p, '#hx-amt', '0.25');
    ok(await until(p, () => /about 0\.\d+ ETH, on top/.test(window.__say().see)), `Starfish's fee is read and shown (${(await say(p)).see})`);
    await Promise.all([p.waitForURL(/\/starfish\//, { timeout: 30000, waitUntil: 'commit' }), p.click('#hx-go')]);
    ok(p.url() === `${BASE}/starfish/?tab=send&asset=eth`, `it is handed to Starfish, with neither the amount nor the address in the link (${p.url().replace(BASE, '')})`);
    ok(await until(p, (t) => document.querySelector('#sfc-to')?.value === t && document.querySelector('#sfc-amt')?.value === '0.25', T2, 40000), 'and both are filled in there');
    ok(await p.evaluate(() => sessionStorage.getItem('tacit-starfish-send-v1') === null), 'then forgotten');
    await p.context().close();
  },

  async nothingHeld() {
    const p = await open({ hold: {}, phone: true });
    ok((await say(p)).coin === 'sfeth', `with nothing held it opens on ETH in Starfish (${(await say(p)).coin})`);
    await put(p, '#hx-rcpt', X);
    const links = { sfeth: '/starfish/?asset=eth', sftac: '/starfish/?asset=tac', sfdai: '/starfish/?asset=dai', sfwst: '/starfish/?asset=wsteth' };
    for (const [k, href] of Object.entries(links)) { await pick(p, k); const got = await p.getAttribute('#hx-have a.link', 'href'); ok(got === href && /^No \S+ in Starfish yet\./.test((await say(p)).have), `${k}: ${(await say(p)).have} -> ${got}`); }
    // each of the others: where it is empty, and where its link leads (a sheet, the swap, the bridge, or another coin of this card)
    const AT = { pp: [/^No ETH in the Pay pool yet\./, 'sfeth'], ptac: [/^No TAC in the Pay pool yet\./, 'sftac'], usdc: [/^No USDC in the Pay pool yet\./, 'sfdai'], usdt: [/^No USDT in the Pay pool yet\./, 'sfdai'],
      ctac: [/^No TAC on the Tacit chain yet\./, 'shield'], wtac: [/^No TAC in (your wallet|this key’s address) yet\./, 'swap'], wusdc: [/^No USDC in (your wallet|this key’s address) yet\./, 'swap'], wusdt: [/^No USDT in (your wallet|this key’s address) yet\./, 'swap'],
      btc: [/^No BTC on your Bitcoin address yet\./, 'sheet-btc'], tacb: [/^No TAC on your Bitcoin address yet\./, 'bridge'], eth: [/^No tETH in the V1 pool yet\./, 'sfeth'], tac: [/^No TAC in the V1 pool yet\./, 'sftac'], cusd: [/^No cUSD in the V1 pool yet\./, 'sfdai'] };
    for (const [k, [words, place]] of Object.entries(AT)) {
      await p.evaluate(SEED, {});      // (the page's own reads find no network here, and a balance that could not be read is not called none)
      await put(p, '#hx-rcpt', PAYS[KIND[k]].includes('eth') ? X : '');
      await pick(p, k);
      const s = await say(p);
      if (k === 'usdc') await shot(p, 'send-empty-phone');
      if (!(await p.locator('#hx-have .link').isVisible())) { ok(false, `${k} has a link to fill it (${JSON.stringify(s)})`); continue; }
      await p.click('#hx-have .link');
      const there = await until(p, (x) => { const t = globalThis.__t.HX; return document.querySelector('dialog.sheet[open]')?.id === x || t.tab === x || t.flow === x || (t.tab === 'send' && t.send === x); }, place);
      ok(words.test(s.have) && there, `${k}: ${s.have} -> ${place}${there ? '' : ` NOT REACHED (${await p.evaluate(() => JSON.stringify([location.hash, document.querySelector('dialog.sheet[open]')?.id, globalThis.__t.HX.tab, globalThis.__t.HX.flow, globalThis.__t.HX.send]))})`}`);
      await p.evaluate(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); location.hash = '#/payments/send'; });
      await until(p, () => !!document.querySelector('#hx-rcpt') && globalThis.__t.HX.tab === 'send');
      if (k === 'wtac') { const b = await say(p); ok(b.coin === k && b.to === X, `and back, the payment is as it was (${b.coin}, ${b.to.slice(0, 8)}…)`); }
    }
    // the Pay pool's coins are not offered to who holds none; one a read finds joins the list that is open
    await p.evaluate(SEED, {}); await pick(p, 'sfeth');
    await p.evaluate(() => { document.querySelector('#hx-panel .coin[data-pk="hx-sa"]').click(); });
    const seen = () => p.evaluate(() => { const on = (q) => [...document.querySelectorAll('#hx .pk ' + q)].filter((e) => !e.hidden); return `${on('.pk-sub').map((e) => e.textContent.trim()).join()}: ${on('.pk-r').map((e) => e.dataset.v).join()}`; });
    const before = await seen();
    await p.evaluate(() => { const t = globalThis.__t, pool = t.TOKEN_POOLS.find((q) => q.sym === 'USDC'); t.store.set(`tacit-lite-device-bal-v1:${pool.slug}:${t.S.key.pubHex}`, { v: '7000000', at: Date.now() }); document.querySelector('#hx').__pkBals(); });
    const after = await seen();
    ok(before === 'Starfish,Tacit chain: sfeth,sftac,sfdai,sfwst,ctac' && after === 'Starfish,Pay pool,Tacit chain: sfeth,sftac,sfdai,sfwst,usdc,ctac', `the Pay pool is listed once something is held there (${before} -> ${after})`);
    await p.evaluate(() => document.querySelector('#hx').__pkClose());
    await p.evaluate(SEED, {});
    await pick(p, 'wusdc'); await put(p, '#hx-rcpt', BC);
    await shot(p, 'send-switch-phone');
    ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing is wider than the phone, with the longest words in');
    await p.context().close();
  },

  async signedOut() {
    const p = await open({ dark: true });
    await p.waitForFunction(() => !!globalThis.__t, null, { timeout: 60000 });
    const s = await say(p);
    ok(s.coin === 'sfeth' && s.go === 'Continue in Starfish' && !s.off && !/0 ETH/.test(s.have), `signed out it opens on ETH in Starfish, and says nothing of a balance (${s.coin}, ${s.go}, "${s.have}")`);
    await shot(p, 'send-signed-out-dark');
    for (const [k, amt, to] of [['pp', '0.01', X], ['btc', '0.001', BC]]) {
      await pick(p, k); await put(p, '#hx-amt', amt); await put(p, '#hx-rcpt', to);
      const b = await say(p);
      await p.click('#hx-go');
      ok(b.go === 'Sign in to send' && await until(p, () => !!document.querySelector('#sheet-wallet[open] #ws-in')) && new URL(p.url()).pathname === '/', `${k}: the button signs in, and the sheet has every way to (${b.go})`);
      if (k === 'pp') { await p.keyboard.press('Escape'); await until(p, () => !document.querySelector('dialog.sheet[open]') && document.querySelector('#hx-go')?.getClientRects().length > 0); }      // (the sheet has an address of its own: the card is back with the page's)
    }
    await p.evaluate((priv) => { globalThis.__t.stub(); globalThis.__t.setKey({ priv, mode: 'key' }, { quiet: true }); }, KEY);
    ok(await until(p, () => !document.querySelector('dialog.sheet[open]') && document.querySelector('#hx-go').textContent === 'Send BTC'), `signed in, the sheet is gone and the next press sends (${(await say(p)).go})`);
    const a = await say(p);
    ok(a.coin === 'btc' && a.amt === '0.001' && a.to === BC, `and the payment is as it was (${a.coin} ${a.amt} ${a.to.slice(0, 8)}…)`);
    ok(await until(p, () => [...document.querySelector('#hx-sa').options].some((o) => o.value === 'ctac')), 'the coin list has what a signed-in wallet can hold');
    await p.context().close();
  },
};
try {
  const run = (name) => runs[name]().catch((e) => ok(false, `${name} ran to its end (${String(e).slice(0, 400)})`));
  await Promise.all([run('everyCoin'), run('nothingHeld')]);
  await run('signedOut');
  ok(!errors.length, `no page error (${errors.slice(0, 3).join(' | ') || 'none'})`);
} finally { await browser.close(); server.close(); }
console.log(fails ? `\n${fails} FAILED, ${n} passed` : `\n${n} pay-send-options checks passed`);
process.exit(fails ? 1 : 0);
