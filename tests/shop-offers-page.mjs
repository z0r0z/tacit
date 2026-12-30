// The shop page's offers (dapp/shop/cards-app.js + offers.js) in a real browser, with zSwap's Floorboard answering from a made-up list (the real board has no live bid for our
// cards): a one-card offer on a card that is on the shelf, and two collection-wide offers. The card shows an offer pill, its page lists the offers best first, and the shelf says the
// best offer for the collection once it is chosen. Everything else (the shelf, the sales, the nodes) is the live site's. Serve dapp/ first: (cd dapp && python3 -m http.server 8127)
//   BASE=http://127.0.0.1:8127 node tests/shop-offers-page.mjs        (or BASE=https://tacit.finance once deployed)
import { chromium } from 'playwright-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8127';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'ok' : 'FAIL'} - ${m}`); if (!c) fails++; };
const FLOOR = '0x00000080198137f790da4c52bb902cf87c276748', TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', WETH = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
const ZOMBI = '0x000000000000765241E6295cd414DEaBd647A1a1', BIDDER = '0x1111111111111111111111111111111111111111', E18 = 10n ** 18n;
const w = (v) => BigInt(v).toString(16).padStart(64, '0'), a = (x) => x.slice(2).toLowerCase().padStart(64, '0');

// BidView[] as the board returns it: an offset, a count, an offset to each struct, and each struct with its ids at the end
function encodeBids(bids) {
  const structs = bids.map((b) => {
    const head = [b.id, a(b.bidder), a(b.token), a(b.quote), b.isNFT ? 1 : 0, b.startTime, b.duration, b.startPrice, b.endPrice, b.endPrice, b.initial, b.remaining];
    const heads = head.map((x) => (typeof x === 'string' ? x : w(x)));
    const tail = w(b.ids.length) + b.ids.map(w).join('');
    return heads.join('') + w(15 * 32) + w(b.price ?? b.startPrice) + w(1) + tail;
  });
  let off = bids.length * 32, offs = '';
  for (const s of structs) { offs += w(off); off += s.length / 2; }
  return '0x' + w(32) + w(bids.length) + offs + structs.join('');
}

// the API can answer 502 for a moment while it restarts for a deploy: ask again
// (every page of the shelf, as the page itself reads it: the card the offer names has to be one of the first tiles, and the shelf opens with the cheapest)
let live = null;
for (let i = 0; i < 8 && !live; i++) {
  try {
    const rows = [];
    for (let cursor = '0', n = 0; cursor && n < 8; n++) { const r = await fetch(`https://api.tacit.finance/shop/listings?limit=100&cursor=${cursor}`); if (!r.ok) throw new Error(String(r.status)); const j = await r.json(); rows.push(...j.listings); cursor = j.next || ''; }
    live = { listings: rows };
  } catch { /* again */ }
  if (!live) await new Promise((x) => setTimeout(x, 3000));
}
if (!live) { console.log('the API did not answer'); process.exit(1); }
const target = live.listings.filter((l) => l.collection === ZOMBI.toLowerCase() && BigInt(l.priceTac || 0) > 0n).sort((x, y) => (BigInt(x.priceTac) < BigInt(y.priceTac) ? -1 : 1))[0];
if (!target) { console.log('no Zombi on the shelf to test with'); process.exit(1); }
const now = Math.floor(Date.now() / 1000);
const bids = [
  { id: 0n, bidder: BIDDER, token: ZOMBI, quote: TAC, isNFT: true, startTime: now - 3600, duration: 86400, startPrice: 8n * E18, endPrice: 12n * E18, initial: 1n, remaining: 1n, ids: [BigInt(target.tokenId)] },
  { id: 1n, bidder: BIDDER, token: ZOMBI, quote: WETH, isNFT: true, startTime: now - 3600, duration: 86400, startPrice: 5n * 10n ** 15n, endPrice: 5n * 10n ** 15n, initial: 1n, remaining: 1n, ids: [] },
  { id: 2n, bidder: BIDDER, token: ZOMBI, quote: TAC, isNFT: true, startTime: now - 3600, duration: 86400, startPrice: 9n * E18, endPrice: 9n * E18, initial: 1n, remaining: 1n, ids: [] },
];

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 1100 } });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
  let boardReads = 0;
  await ctx.route(/^https:\/\//, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (req.method() === 'POST') {
      try {
        const j = JSON.parse(req.postData() || 'null');
        const c = j && !Array.isArray(j) && j.method === 'eth_call' ? j.params[0] : null;
        if (c && String(c.to).toLowerCase() === FLOOR) {
          boardReads++;
          const sel = String(c.data || c.input).slice(0, 10);
          const result = sel === '0x61b8ce8c' ? '0x' + w(bids.length) : sel === '0x86514e26' ? encodeBids(bids) : '0x';
          return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ jsonrpc: '2.0', id: j.id, result }) });
        }
      } catch { /* pass on */ }
    }
    try { const r = await route.fetch(); return route.fulfill({ response: r, headers: { ...r.headers(), ...cors } }); } catch { return route.abort(); }
  });
  const page = await ctx.newPage(); const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${BASE}/shop/#cards`, { waitUntil: 'commit' });
  await page.waitForSelector('#cards li.card[data-id]', { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.offerpill'), null, { timeout: 30000 }).catch(() => {});
  ok(boardReads >= 2, `the page asked the board for its bids (${boardReads} reads: the count, then the list)`);
  const pills = await page.locator('.offerpill').allInnerTexts();
  ok(pills.length === 1 && /^Offer 8\.\d+ TAC$/.test(pills[0]), `one card shows an offer pill (${pills.join(' | ')}): only the card an offer names, not the whole collection`);
  const tile = page.locator(`#cards li.card:has(.offerpill)`);
  ok(/(Zombi|Zorgified) #/.test(await tile.innerText()), 'on a Project Zombi card (a Zorgified one is also in that collection)');

  await page.click('.kcs [data-kind="zombi"]');
  const line = (await page.locator('.offerhint').innerText()).replace(/\s+/g, ' ');
  ok(/Offer: 9 TAC .*for any Project Zombi card/.test(line), `the shelf says in one line what any Zombi can be sold for (${line})`);
  await page.click('.offerhint [data-to="book"]');
  await page.waitForSelector('.offershelf .ofcard', { timeout: 15000 });
  // the ladder: listings above, offers under them, the best of each side by the gap; what each is beside the floor
  const book = await page.evaluate(() => { const p = (sel) => [...document.querySelectorAll(sel)].map((e) => ({ price: parseFloat(e.querySelector('.p').textContent.replace(/,/g, '')), top: e.getBoundingClientRect().top })); return { all: p('.bk-r:not(.h)').map((x) => x.price), sides: [p('.bk-r.ask').map((x) => x.price), p('.bk-r.bid').map((x) => x.price)], asks: p('.bk-r.ask:not(.pool)'), bids: p('.bk-r.bid:not(.pool)'), gap: document.querySelector('.bk-gap')?.innerText.replace(/\s+/g, ' '), gapTop: document.querySelector('.bk-gap')?.getBoundingClientRect().top }; });
  ok(book.sides.every((l) => l.every((v, i) => !i || v <= l[i - 1])), `every row of a side stands by its price, the vault's among them (${book.all.join(' ')})`);
  ok(book.bids.length === 1 && book.bids[0].price === 9 && book.asks.length > 0 && book.asks.every((a, i) => !i || a.price < book.asks[i - 1].price) && book.asks.every((a) => a.top < book.gapTop) && book.bids[0].top > book.gapTop, `the ladder has the listings above and the 9 TAC offer under them (${book.asks.map((a) => a.price).join(' ')} | ${book.gap} | ${book.bids.map((b) => b.price).join(' ')})`);
  ok(await page.locator('.bk svg.dp path.bl.bid').count() === 1 && await page.locator('.bk svg.dp path.bl:not(.bid)').count() === 1, 'the depth picture draws both sides');
  const shelf = (await page.locator('.bk').innerText()).replace(/\s+/g, ' ');
  ok(/for any Project Zombi card/.test(shelf) && /\b9 TAC\b/.test(shelf), `the order book shows the best offer for any Zombi as a card (${shelf.slice(0, 110)})`);
  ok(/from 0x1111…1111/.test(shelf), 'and who is bidding');
  ok(/Sell a Project Zombi card to this offer/.test(shelf), 'and how a holder takes it: a button to sell a card to it');
  ok(await page.locator('.bk [data-offer-open]').count() === 1 && await page.locator('.bk [data-sellto]').count() >= 1, 'beside the buttons to make an offer of one\'s own and to sell into the best one');
  ok(await page.locator('#cards [data-gomine]').count() === 1, 'a "Sell an NFT" button is beside the views, so selling is found without scrolling');
  // the other currency has a book of its own
  if (await page.locator('.bk [data-bk-cur="eth"]').count()) { await page.click('.bk [data-bk-cur="eth"]'); ok(/0\.005/.test(await page.locator('.bk-r.bid').first().innerText()), 'the ETH book shows the ETH offer'); await page.click('.bk [data-bk-cur="tac"]'); }
  // a link or Back to another collection while an offer is being typed: the new collection's book, and no form left over from the old one
  { const at = await page.evaluate(() => location.hash); await page.click('.bk [data-offer-open]'); await page.focus('#offerform [name="oprice"]'); await page.keyboard.type('5'); await page.evaluate(() => { location.hash = '#habit/book'; });
    ok(await page.waitForFunction(() => /^Bad Habits/.test(document.querySelector('.bk h3')?.textContent || ''), null, { timeout: 8000 }).then(() => true, () => false) && await page.locator('#offerform').count() === 0, 'a link pressed while typing an offer shows the other collection, without the old form');
    await page.evaluate((h) => { location.hash = h; }, at); await page.waitForFunction(() => /Zombi/.test(document.querySelector('.bk h3')?.textContent || ''), null, { timeout: 8000 }).catch(() => {}); }
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/offers-book.png`, fullPage: true });
  await page.click('.panes [data-pane="items"]');
  await page.click('.kcs [data-kind="all"]');
  ok(await page.locator('.offershelf').count() === 0 && await page.locator('.offerhint [data-kind="zombi"]').count() === 1, 'for all collections together: no offer cards, but one line saying a Zombi offer is open, with a button to it');

  await tile.locator('[data-view]').first().click();
  await page.waitForSelector('.cm-offers .ofcard', { timeout: 15000 });
  const rows = (await page.locator('.cm-offers .ofcard').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
  ok(rows.length === 3, `the card's page lists its 3 offers (${rows.length})`);
  ok(/for any Project Zombi card/.test(rows[0]) && /\b9 TAC\b/.test(rows[0]), `the best TAC offer first: ${rows[0].slice(0, 90)}`);
  ok(/Rising offer/.test(rows[1]) && /for this card/.test(rows[1]) && /up to 12/.test(rows[1]) && /began 8/.test(rows[1]), `then the one that names this card and rises: ${rows[1].slice(0, 120)}`);
  ok(/ETH/.test(rows[2]) && /0\.005/.test(rows[2]), `ETH offers after TAC ones: ${rows[2].slice(0, 70)}`);
  ok(await page.locator('.cm-offers .ofcard.rising svg.ofsvg .dot').count() === 1 && /Rising offer/.test(await page.locator('.cm-offers .ofcard.rising .ofsvg').first().getAttribute('aria-label') || ''), 'the rising offer has its picture, described for a screen reader');
  ok(/Only the holder of this card can sell/.test(rows[1]), 'and says who can sell to it');
  if (process.env.SHOTS) await page.locator('.cm-offers').screenshot({ path: `${process.env.SHOTS}/offers-modal.png` });
  if (process.env.SHOTS) {
    await page.locator('[data-offer-card]').first().click();
    await page.waitForSelector('#offerform', { timeout: 10000 });
    await page.locator('#offerform').screenshot({ path: `${process.env.SHOTS}/offer-form.png` });
    await page.locator('input[name="okind"][value="rising"]').check({ force: true });
    await page.waitForSelector('#offerform [name="oup"]');
    await page.locator('#offerform').screenshot({ path: `${process.env.SHOTS}/offer-form-climb.png` });
  }
  // an offer naming one .wei name, with no offer for any name: it is the best offer of the collection, in what happened, and under the order book
  const WNS = '0x0000000000696760e15F265e828DB644A0c242EB', named = live.listings.find((l) => l.collection === WNS.toLowerCase());
  if (named) {
    bids.push({ id: 3n, bidder: BIDDER, token: WNS, quote: TAC, isNFT: true, startTime: now - 600, duration: 86400, startPrice: 45n * E18, endPrice: 45n * E18, initial: 1n, remaining: 1n, ids: [BigInt(named.tokenId)] });
    const two = await ctx.newPage(); two.on('pageerror', (e) => errs.push(e.message));
    await two.goto(`${BASE}/shop/#wns/activity`, { waitUntil: 'commit' });
    await two.waitForSelector('.feed .fk.offer', { timeout: 60000 }).catch(() => {});
    const feed = (await two.locator('.feed li:has(.fk.offer)').allInnerTexts()).map((t) => t.replace(/\s+/g, ' '));
    ok(feed.length === 1 && /45 TAC/.test(feed[0]) && /\.wei/.test(feed[0]), `activity lists the offer for the one name (${feed.join(' | ')})`);
    await two.waitForFunction(() => /Best offer[\s\S]*45[\s\S]*for [^\s]+\.wei/i.test(document.querySelector('.mk-stats')?.innerText || ''), null, { timeout: 30000 }).catch(() => {});
    const strip = (await two.locator('.mk-stats').innerText()).replace(/\s+/g, ' ');
    ok(/Best offer.*45.*TAC.*for \S+\.wei/i.test(strip), `the strip's best offer is that one, with its name (${strip.slice(0, 120)})`);
    if (process.env.SHOTS) await two.screenshot({ path: `${process.env.SHOTS}/offers-named-activity.png`, fullPage: true });
    await two.click('.panes [data-pane="book"]');
    await two.waitForSelector('.offershelf .feed li', { timeout: 15000 }).catch(() => {});
    ok(/Offers for one NFT/i.test(await two.locator('.bk').innerText()) && await two.locator('.offershelf .feed li').count() === 1, 'the order book lists it under the ladder');
    if (process.env.SHOTS) await two.screenshot({ path: `${process.env.SHOTS}/offers-named-book.png`, fullPage: true });
    await two.click('.offershelf .feed .fe');
    ok(await two.waitForSelector('.cm-offers .ofcard', { timeout: 15000 }).then(() => true, () => false), 'and pressing it opens that name, with the offer on its page');
  } else console.log('skip - no .wei name on the shelf to offer for');
  ok(errs.length === 0, `no page errors ${errs.slice(0, 2).join(' ')}`);
} finally { await browser.close(); }
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
