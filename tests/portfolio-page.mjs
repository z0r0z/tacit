#!/usr/bin/env node
// What the Portfolio page says while its reads land, in a real browser with a pasted key. The page's own code draws it; what it reads from outside is put in place through a hook this test
// appends to a copy of the page's module (served without its CSP, which hashes that module), so each case is one known state of the reads:
//   · signed out, nothing is claimed about a holder who is not there, and there is no Refresh to press;
//   · public TAC shows and counts while the V1 pool is being read, or could not be;
//   · a place that holds none of an asset is not listed, nor an asset held nowhere;
//   · what the front page says is waiting is under "Needs you", with its press;
//   · an asset's links open on that asset, Send from the place that holds most of it;
//   · a read that lands changes the page in place: the focus stays, a press under way is not lost, rows move with their asset;
//   · Refresh says it is reading for as long as it is, whether or not anything on the page changed;
//   · the wallet's NFTs are shown under all that, and only to one that holds some, each with its picture, which stays as it is while the page above is drawn again; a vault's token is one of the assets.
//
//   PLAYWRIGHT=/Users/z/tacit/node_modules/playwright-core node tests/portfolio-page.mjs      (DAPP=<dir> to try another build)
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { frontPage } from './lib/front-page.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || '/Users/z/tacit/node_modules/playwright-core');
const DAPP = process.env.DAPP || new URL('../dapp/', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

let PAGE = frontPage(join(DAPP, 'index.html')).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
const at = PAGE.indexOf('const store = {'), end = PAGE.indexOf('</script>', at);
if (at < 0 || end < 0) { console.log('FAIL   the page has the names this test hooks into'); process.exit(1); }
PAGE = PAGE.slice(0, end) + '\n;globalThis.__t = { S, P, BTC, TACB, PUBX, MKT, HELD, get CH() { return CH; }, TPX, PV, FARM, PTS, PTS2, DASH, NFTG, TOKEN_POOLS, tokenPoolRow, devBalSet, mktWho, pvWho, paintDash, stub: (f) => { pfLoad = f; } };\n' + PAGE.slice(end);
// the private route as it is, but for the gallery's own fetch, which this test answers (`__nft`), and the points reads, which do not come
const ROUTE = "export * from '/private-route.js?real'; export const nftFetch = () => (u) => window.__nft(u); export const ownFetch = () => () => Promise.reject(Object.assign(new Error('not here'), { routeDown: true }));";
const server = http.createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/private-route.js' && !req.url.endsWith('?real')) { res.writeHead(200, { 'content-type': TYPES['.js'], 'cache-control': 'no-store' }); return res.end(ROUTE); }
  let f = join(DAPP, path);
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, 'index.html');
  if (path !== '/' && !existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': path === '/' ? TYPES['.html'] : TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(path === '/' ? PAGE : readFileSync(f));
}).listen(0);
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`, KEY = '11'.repeat(31) + '22';
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
await ctx.route((u) => !String(u).startsWith(BASE), (r) => r.abort());
const page = await ctx.newPage(), errors = [];
page.on('pageerror', (e) => errors.push(process.env.DEBUG ? String(e.stack || e.message) : String(e.message || e)));

// what the page shows now: each card's words, the assets in sight with their places, the front page's own count of what waits
const HELP = () => { window.__say = () => {
  const t = (e) => (e?.innerText || '').replace(/\s+/g, ' ').trim(), on = (e) => e.getClientRects().length > 0, q = (s) => [...document.querySelectorAll(s)].filter(on);
  return { total: t(document.querySelector('.ppg-o1')), list: t(document.querySelector('.ppg-o3')), needs: t(document.querySelector('.ppg-o2')), pos: t(document.querySelector('.ppg-o4')),
    assets: Object.fromEntries(q('#ppg-body [data-pf-open]').map((b) => [b.dataset.pfOpen, [...b.querySelectorAll('.ppg-tag')].map(t).join(' | ')])), order: q('#ppg-body [data-pf-open]').map((b) => b.dataset.pfOpen).join(),
    due: document.querySelector('#hero-due')?.textContent || '', re: { shown: on(document.querySelector('#ppg-re')), word: t(document.querySelector('#ppg-re')), off: document.querySelector('#ppg-re').disabled } };
}; window.__seed = (x) => {
  const t = globalThis.__t, E18 = 10n ** 18n, E8 = 10n ** 8n, who = t.mktWho().join(), pub = t.S.key.pubHex, never = new Promise(() => {}), none = (id) => ({ id, value: 0n, notes: [] }), big = (n, one) => BigInt(Math.round((n || 0) * 1e6)) * one / 1000000n;
  Object.assign(t.TPX, { at: Date.now(), v: { mid: 0.0005, ethBtc: 30, usdBtc: 60000, wst: 1.2 } });      // ether $2,000, TAC $1
  Object.assign(t.TACB, { who, erc: big(x.tac, E18), err: null });
  Object.assign(t.PUBX, x.unread ? { who: null } : { who, eth: big(x.eth, E18), tacbtc: 0n, tacusd: 0n, tacd: big(x.tacd, E18), tace: big(x.tace, E18) });
  Object.assign(t.FARM, { q: null, errs: x.unread ? { who: t.S.address, precision: null, program: null } : t.FARM.errs });
  Object.assign(t.MKT, { who, held: [], failed: null });
  Object.assign(t.BTC, { pub, got: 3, sats: big(x.btc, E8), silent: 0n, pending: 0n, held: [], err: null, loading: null, at: Date.now() });
  Object.assign(t.HELD, { pub, at: Date.now(), sats: [], forSale: 0n, loading: null });
  for (const p of t.TOKEN_POOLS) if (p.slug !== 'tac') t.devBalSet(p.slug, pub, big(x.pay?.[p.sym], 10n ** BigInt(p.dec)));
  const q = t.NFTG.m?.ask(t.mktWho()); q?.take(q.calls.map((c) => '0x' + BigInt(x.nfts?.[c.to.toLowerCase()] || 0).toString(16).padStart(64, '0')));      // (how many of each, by its contract)
  const rows = Object.entries(x.starfish || {}).map(([k, v]) => ({ asset: { eth: 1, tac: 2 }[k], units: String(big(v, E8)), coming: '0' }));
  const chain = { rows, err: null, p: null };
  Object.assign(t.PV, { who: t.pvWho(), roots: x.starfish ? ['r'] : [], starfish: { ...t.PV.starfish, ...chain }, tide: { ...t.PV.tide, rows: [], err: null, p: null } });
  Object.assign(t.CH, { pub, bal: big(x.ctac, E8), err: null, at: Date.now(), scanP: null });
  t.P.err = x.err ? new Error('x') : null; t.P.scanning = x.reading ? never : null;
  t.P.scan = x.scan === null ? null : { at: Date.now(), since: Date.now(), notes: [], eth: { ...none('e'), value: big(x.teth, E8) }, cusd: { ...none('u'), value: big(x.cusd, E8) }, cusdt: none('t'), tac: { ...none('c'), value: big(x.ptac, E8) }, rtac: none('r'), cbtc: none('b'),
    pending: x.waits ? [{ depositId: '0x01', ticker: 'cETH', shown: 'tETH', sheet: 'eth', value: 20000000n, dec: 8, scale: 10000000000n, index: 0 }] : [], others: [], spentNotes: [], partial: false, cbtcUnread: false, farmPositions: [], leafCount: 1, reading: false, byAsset: {} };
  t.paintDash();
}; };
// one state of the reads, and what the page says of it, in one step: the page's own reads, which find no network here, end when they end. Amounts are whole coins; `scan: null` is the V1 pool
// not read yet, with `err` not readable
const say = () => page.evaluate(() => window.__say()), seed = (o = {}) => page.evaluate((x) => { window.__seed(x); return window.__say(); }, o);
const acts = async (id) => { if ((await page.getAttribute(`[data-pf-open="${id}"]`, 'aria-expanded')) !== 'true') await page.click(`[data-pf-open="${id}"]`); return page.$$eval('#ppg-body .ppg-acts a', (as) => Object.fromEntries(as.map((a) => [a.textContent.trim(), a.getAttribute('href')]))); };

try {
  await page.addInitScript(HELP);
  await page.goto(BASE + '/#portfolio', { waitUntil: 'commit' });
  await page.waitForSelector('#sheet-wallet[open] #ws-in', { timeout: 30000 });
  let s = await say();
  ok(/Open a wallet to see what is waiting on you\./.test(s.needs) && !/No liquidity/.test(s.pos) && !s.re.shown && /Open a wallet to see what it is worth\./.test(s.total), `signed out, nothing is said of what nobody holds, and there is no Refresh (${s.needs} / ${s.pos})`);
  // the page's own reads are kept from starting: each case below says what they found
  await page.evaluate(() => globalThis.__t.stub(() => Promise.resolve()));
  await page.evaluate(() => document.querySelectorAll('details.more-in').forEach((d) => { d.open = true; }));
  await page.click('#ws-in [data-in="paste"]');
  await page.fill('#ws-hex', KEY);
  await page.click('#ws-in [data-in="key"]');
  await page.waitForFunction(() => !!globalThis.__t?.S.key && !document.querySelector('dialog.sheet[open]') && !!document.querySelector('#ppg-body [data-pf-open]'), null, { timeout: 30000 });

  // TAC's two parts are two reads
  s = await seed({ tac: 1000, scan: null, reading: true });
  ok(/1,000 Public/.test(s.assets.tac) && /… V1 pool/.test(s.assets.tac) && /so far \$1,000/.test(s.total) && /Still reading: V1 pool\./.test(s.total), `public TAC shows and counts while the V1 pool is being read (${s.assets.tac} / ${s.total})`);
  ok(/Nothing so far\. Still reading\./.test(s.needs) && /None so far\. Still reading\./.test(s.pos), `and nothing is called none before it is read (${s.needs} / ${s.pos})`);
  s = await seed({ tac: 1000, scan: null, err: true });
  ok(/1,000 Public/.test(s.assets.tac) && /— V1 pool/.test(s.assets.tac) && /\$1,000/.test(s.total) && /Could not read all of: V1 pool\./.test(s.total), `and when it could not be (${s.assets.tac} / ${s.total})`);
  s = await seed({ tac: 1000, unread: true });
  ok(/Could not read all of: public tokens\./.test(s.total) && !/Still reading/.test(s.total), `a balance read that ended without an answer is not called still reading (${s.total})`);

  // what is held nowhere is not listed
  s = await seed({ eth: 1.5, tac: 0 });
  ok(s.order === 'eth' && s.assets.eth === '1.5 Public' && !/0%/.test(s.total), `a place with none of an asset, and an asset held nowhere, are left out (${JSON.stringify(s.assets)} / ${s.total})`);
  s = await seed({ eth: 1.5, tace: 0.25, tac: 0.001 });
  ok(s.assets.eth === '1.75 Public' && s.assets.tac === '<0.01 Public', `a place is named once for an asset, with all it holds there, and an amount too small to show is not called 0 (${JSON.stringify(s.assets)})`);
  s = await seed({});
  ok(s.order === '' && /Nothing to list yet\. Swap or deposit to start\./.test(s.list) && !/press one/.test(s.list) && /Nothing is waiting on you\./.test(s.needs) && /No liquidity, farm or loan yet\./.test(s.pos), `with nothing held the page says so and where to begin (${s.list.slice(0, 80)})`);
  ok((await page.$$eval('#dash-g .wb-go', (es) => es.length)) >= 2, 'the rows stay in the page, out of sight');

  // the pay pools' tokens: dollars and wstETH are worth what they are worth, and a token nobody prices is said to be out of the total (this one has more decimals than ether, too)
  await page.evaluate(() => globalThis.__t.tokenPoolRow({ token: '0x' + 'f0'.repeat(20), sym: 'FOO', dec: 24, pool: '0x' + 'f1'.repeat(20), router: '0x' + 'f2'.repeat(20), maxRelayFee: 1n }));
  s = await seed({ eth: 1, pay: { USDC: 5000, USDT: 2500, wstETH: 1, FOO: 3 } });
  ok(/\$11,900/.test(s.total) && /83% private/.test(s.total) && s.assets['usd:USDC'] === '5,000 Pay pool' && s.assets[':wstETH'] === '1 Pay pool', `USDC, USDT and wstETH in the pay pools count in the total and as private (${s.total} / ${JSON.stringify(s.assets)})`);
  ok(s.assets[':FOO'] === '3 Pay pool' && /No price is known for FOO, so it is not in the total\./.test(s.total), `a token nobody prices is listed, and the total says it is without it (${s.assets[':FOO']})`);
  ok((await acts('usd:USDC')).Send === '/#card=send:usdc' && (await acts('usd:USDT')).Send === '/#card=send:usdt', 'and the dollars can be sent from here');
  s = await seed({ pay: { FOO: 3 } });
  ok(/No price is known for FOO/.test(s.total) && !/\$0|Nothing held|Nothing found/.test(s.total), `with nothing but that, the page does not say that nothing is held (${s.total})`);

  // the total says where it is, in the same words as the assets under it
  s = await seed({ ptac: 10, ctac: 5, tac: 1 });
  ok(/V1 pool \$10\.00/.test(s.total) && /Tacit chain \$5\.00/.test(s.total) && /94% private/.test(s.total) && /10 V1 pool/.test(s.assets.tac) && /5 Tacit chain/.test(s.assets.tac), `what is on the Tacit chain is named for itself in the total, and counts as private (${s.total} / ${s.assets.tac})`);

  // a great deal, on a small phone: the total is set as small as it has to be, and no amount runs over another
  const narrow = async (w) => { await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(60); return page.evaluate(() => { const b = document.querySelector('.ppg-big'), row = document.querySelector('#ppg-body [data-pf-open="tac"]'), r = row.querySelector('.ppg-r').getBoundingClientRect(); return { size: Math.round(parseFloat(getComputedStyle(b).fontSize)), over: b.scrollWidth - b.clientWidth, hit: [...row.querySelectorAll('.ppg-tag')].filter((t) => t.getBoundingClientRect().right > r.left).length, page: document.documentElement.scrollWidth - innerWidth }; }); };
  await seed({ tac: 48e6, ptac: 9.3e6, ctac: 4e6, eth: 20000, starfish: { tac: 9e6 } });
  const fit = []; for (const w of [320, 375, 1280]) fit.push(await narrow(w));
  ok(fit.every((f) => f.over <= 0 && f.hit === 0 && f.page <= 0) && fit[0].size < fit[1].size && fit[2].size === 64, `a total of nine figures and its places fit a small phone (${JSON.stringify(fit)})`);
  await seed({ tac: 5 }); const usual = await narrow(375); await narrow(1280);
  ok(usual.size === 46, `and one of the usual length is as large as it was (${usual.size})`);

  // points that could not be read are not none, and the last amount seen stays on record
  await page.evaluate(() => { const t = globalThis.__t, a = t.S.address.toLowerCase(); Object.assign(t.PTS, { key: a, at: Date.now(), rows: [{ addr: a, points: 4200, owed: 0n, today: 0n, share: 0, read: true }] }); t.paintDash(); });
  const pts = () => page.evaluate(() => ({ row: document.querySelector('#dash-g [data-dash-open="pts"]').innerText.replace(/\s+/g, ' ').trim(), kept: globalThis.__t.DASH.cur.pts }));
  const before = await pts();
  await page.evaluate(() => { const t = globalThis.__t; t.PTS.rows = [{ ...t.PTS.rows[0], points: 0, read: false }]; t.paintDash(); });
  const after = await pts();
  ok(/4,200/.test(before.row) && /Points —/.test(after.row) && /could not read right now/.test(after.row) && after.kept === '4200', `points that could not be read are not shown as none (${JSON.stringify([before, after])})`);

  // points owed by both seasons: one line adds them up, says so, and goes where both are claimed; what season 2 owes is not said of a read that did not go through
  const owing = (two) => page.evaluate((two) => { const t = globalThis.__t, a = t.S.address.toLowerCase(), E = 10n ** 18n; Object.assign(t.PTS, { key: a, at: Date.now(), rows: [{ addr: a, points: 4200, owed: 3n * E, today: 0n, share: 0, read: true }] }); t.PTS2.set(a, { at: Date.now(), p: null, n: 1, s: two && { state: 'live', earned: 2n * E, claimed: 0n, owed: 2n * E, unread: two === 'unread' } }); t.paintDash(); const n = document.querySelector('.ppg-need[data-k="c:pts"]'), g = n?.querySelector('.ppg-go'); return `${n?.innerText.replace(/\s+/g, ' ').trim()} -> ${(g?.getAttribute('href') || g?.dataset.dashOpen || '').replace(a, 'me')}`; }, two);
  const owe = [await owing('live'), await owing(null), await owing('unread')];
  ok(owe[0] === 'Points · 5 TAC to claim from two seasons Claim both -> /rewards/?q=me' && owe[1] === 'Points · 3 TAC to claim Claim -> pts' && owe[2] === owe[1], `points owed by two seasons are one line that says so (${owe.join(' / ')})`);
  await page.evaluate(() => { const t = globalThis.__t; t.PTS2.clear(); t.PTS.rows = [{ ...t.PTS.rows[0], owed: 0n }]; t.paintDash(); });

  // what waits
  s = await seed({ tac: 5, waits: true });
  const words = await page.$eval('#dash-due .dash-due-detail', (e) => e.textContent.trim());
  ok(/^1 thing is waiting/.test(s.due) && s.needs.includes(words) && !/Nothing is waiting/.test(s.needs) && await page.$eval('.ppg-need.hot [data-dash-do="eth"]', (b) => b.textContent === 'Finish'), `what the front page says is waiting is under Needs you, with its press (${s.needs})`);

  // an asset's links
  await seed({ tac: 1000, ptac: 10, eth: 1, teth: 3, btc: 0.1, cusd: 50, tacd: 20 });
  const tac = await acts('tac'), eth = await acts('eth'), btc = await acts('btc'), cusd = await acts('usd:cUSD'), tacd = await acts('usd:TACD');
  ok(tac.Send === '/#card=send:wtac' && tac.Swap === '/#card=swap:tac:ether' && eth.Swap === '/#card=swap:ether:tac' && eth.Send === '/#card=send:eth' && btc.Send === '/#card=send:btc' && cusd.Send === '/#card=send:cusd' && !tacd.Send, `Send opens on the asset pressed, from the place that holds most of it, and is not offered where no card sends it (${JSON.stringify({ tac, eth, btc, cusd, tacd })})`);
  await seed({ tac: 1000, ptac: 2000, starfish: { tac: 50000 } });
  ok((await acts('tac')).Send === '/starfish/?tab=send&asset=tac', 'what Starfish holds is sent from Starfish, which opens on Send');

  // a read that lands while the page is in use
  await seed({ tac: 1000, eth: 1 });
  await acts('tac');
  await page.evaluate(() => { const b = document.querySelector('[data-pf-open="tac"]'); b.focus(); window.__was = b; });
  s = await seed({ tac: 1000, eth: 0.1 });
  ok(s.order === 'tac,eth' && await page.evaluate(() => document.activeElement === window.__was && window.__was.isConnected && window.__was.getAttribute('aria-expanded') === 'true'), 'the rows change places with their worth, and the one in use is the same row, still open and still in focus');
  const box = await page.locator('[data-pf-open="eth"]').boundingBox();
  await page.mouse.move(box.x + 60, box.y + 12);
  await page.mouse.down();
  await seed({ tac: 1001, eth: 0.1 });
  await page.mouse.up();
  ok((await page.getAttribute('[data-pf-open="eth"]', 'aria-expanded')) === 'true' && /1,001 Public/.test((await say()).assets.tac), 'a press that a read lands in the middle of still opens its row');

  // the wallet's NFTs
  const ZOMBI = '0x000000000000765241e6295cd414deabd647a1a1', WNS = '0x0000000000696760e15f265e828db644a0c242eb', VHABIT = '0x00000000693fe15869a74b28aeea6baed5a98696';
  await page.evaluate(([zombi, wns]) => {
    window.__asks = [];
    const svg = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2" fill="#2a2"/></svg>')}`, cards = [...Array.from({ length: 14 }, (_, i) => ({ collection: zombi, tokenId: String(i + 1), kind: 'zombi', rank: i + 1 })), { collection: wns, tokenId: '9'.repeat(77), kind: 'wns', name: 'portfolio-test.wei', expires: Math.floor(Date.now() / 1000) + 20 * 86400 }];
    window.__nft = async (u) => { window.__asks.push(u); return new Response(JSON.stringify(u.includes('/nft/art') ? { ok: true, image: svg } : { ok: true, cards, floors: { zombi: { tac: '3000000000000000000' } }, stale: false })); };
  }, [ZOMBI, WNS]);
  const nf = () => page.evaluate(() => { const e = document.querySelector('.ppg-nft'), t = (x) => (x?.innerText || '').replace(/\s+/g, ' ').trim(); return { shown: !!e && e.getClientRects().length > 0, head: t(e?.querySelector('.ppg-lbl')), tiles: [...(e?.querySelectorAll('.nf a') || [])].map((a) => [a.getAttribute('href'), t(a.querySelector('b')), t(a.querySelector('small'))]), pics: [...(e?.querySelectorAll('.nf-art img') || [])].filter((i) => i.complete && i.naturalWidth > 0).length, last: e === document.querySelector('#ppg-body').lastElementChild, asks: window.__asks.length }; });
  await seed({ tac: 10 });
  let g = await nf();
  ok(!g.shown && g.asks === 0, 'a wallet with no NFT sees nothing of them, and nothing is asked');
  await seed({ tac: 10, nfts: { [ZOMBI]: '14', [WNS]: '1' } });
  await page.locator('.ppg-nft').scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelectorAll('.ppg-nft .nf-art img').length === 11, null, { timeout: 15000 }).catch(() => {});
  g = await nf();
  ok(g.shown && g.last && /^NFTs 15 · about \$42\.00 at the shop’s lowest prices, not in the total$/.test(g.head) && g.tiles.length === 12 && g.pics === 11, `its NFTs are shown last on the page, twelve at first, each with its picture (${g.head}; ${g.tiles.length} tiles, ${g.pics} pictures)`);
  ok(g.tiles[0].join('|') === '/shop/#zombi/1|Zombi #1|Rank 1' && g.tiles.at(-1)[1] === 'portfolio-test.wei' && /^Ends \d+ \w+ \d{4}$/.test(g.tiles.at(-1)[2]), `each goes to its page in the shop, and a name about to run out says when (${JSON.stringify(g.tiles.at(-1))})`);
  s = await say();
  ok(/Total 0% ?|Total \$10\.00/.test(s.total) && !/42/.test(s.total), `and they are not in the total (${s.total})`);
  s = await seed({ nfts: { [ZOMBI]: '14', [WNS]: '1' } });
  ok(/Only NFTs so far, shown below\./.test(s.total), `and a wallet with nothing else is not told it holds nothing (${s.total})`);
  await seed({ tac: 10, nfts: { [ZOMBI]: '14', [WNS]: '1' } });
  await page.evaluate(() => { window.__pic = document.querySelector('.ppg-nft .nf-art img'); });
  await seed({ tac: 25, nfts: { [ZOMBI]: '14', [WNS]: '1' } });
  const after2 = await nf();
  ok(await page.evaluate(() => window.__pic.isConnected) && after2.asks === g.asks, 'a read that lands leaves the pictures as they are and asks for none again');
  await page.click('[data-nf-open]');
  await page.waitForFunction(() => document.querySelectorAll('.ppg-nft .nf-art img').length === 14, null, { timeout: 15000 }).catch(() => {});
  const whole = await nf();
  await page.click('[data-nf-kind="wns"]');
  const one = await nf();
  ok(whole.tiles.length === 15 && whole.pics === 14 && one.tiles.length === 1 && await page.evaluate(() => document.activeElement?.dataset.nfKind === 'wns'), `all of them on a press, and one collection by itself, with the focus where it was (${whole.tiles.length}, ${one.tiles.length})`);
  await page.click('[data-nf-kind=""]');
  await page.setViewportSize({ width: 375, height: 800 });
  const phone = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth, row: new Set([...document.querySelectorAll('.ppg-nft .nf')].slice(0, 3).map((e) => Math.round(e.getBoundingClientRect().top))).size }));
  ok(phone.wide <= 375 && phone.row === 1, `on a phone three stand in a row and the page does not scroll sideways (${JSON.stringify(phone)})`);
  if (process.env.SHOT) await page.locator('.ppg-nft').screenshot({ path: join(process.env.SHOT, 'nfts-375.png') });
  await page.setViewportSize({ width: 1280, height: 900 });
  if (process.env.SHOT) await page.locator('.ppg-nft').screenshot({ path: join(process.env.SHOT, 'nfts-1280.png') });
  s = await seed({ tac: 10, nfts: { [VHABIT]: '2500000000000000000' } });
  g = await nf();
  ok(!g.shown && s.assets[':vHABIT'] === '2.5 Public' && (await acts(':vHABIT'))['Open the vault'] === '/shop/#habit/vault', `a vault's token is one of the assets, with a way to its vault, and the NFTs just sold are gone (${JSON.stringify(s.assets)})`);

  // Refresh
  await page.evaluate(() => globalThis.__t.stub(() => new Promise((r) => { window.__read = r; })));
  await page.click('#ppg-re');
  const busy = (await say()).re;
  await page.evaluate(() => window.__read());
  await page.waitForFunction(() => !document.querySelector('#ppg-re').disabled, null, { timeout: 5000 }).catch(() => {});
  const rest = (await say()).re;
  ok(busy.shown && busy.word === 'Reading…' && busy.off && rest.word === 'Refresh' && !rest.off, `Refresh says it is reading while it is, and comes back though nothing changed (${JSON.stringify([busy, rest])})`);
  ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 2).join(' | ') : ''}`);
} catch (e) { fails++; console.log('FAIL   ' + String(e.stack || e).slice(0, 600)); } finally { await browser.close(); server.close(); }
console.log(`\n${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
