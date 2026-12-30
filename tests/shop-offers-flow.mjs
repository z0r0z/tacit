// Making, cancelling and accepting offers on the shop page, in a real browser with a made-up wallet that records what it is asked to send (nothing is sent) and made-up
// answers for the board, TAC and the node's balances. What the page asks the wallet for must be exactly the calls tests/shop-offers-fork.mjs proves on the real board:
// a counter-offer on a listed card with a climb (approve TAC, then bid), a collection-wide offer in ETH (one bid with the ETH), accepting an offer as the holder (approve the
// board, sell into the bid, take the listing down), cancelling one's own offer (cancelUnwrap for an ETH bid). The card it works with is one on the live shelf, taken from the
// page after it loads.
//   serve dapp/ first: (cd dapp && python3 -m http.server 8128)     BASE=http://127.0.0.1:8128 node tests/shop-offers-flow.mjs
import { chromium } from 'playwright-core';
import { FLOOR, WETH, bidData, hitNftData, cancelBidData, offerTerms } from '../dapp/shop/offers.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8128';
let fails = 0;
const ok = (c, m) => { console.log(`${c ? 'ok' : 'FAIL'} - ${m}`); if (!c) fails++; };
const TAC = '0xA1313eb9f3A445606D9583bcAc3ebeB56a858279', SHOP = '0x0000000000013C24454E1172517f8aEa9856711f', ZOMBI = '0x000000000000765241E6295cd414DEaBd647A1a1', E18 = 10n ** 18n;
const w = (v) => BigInt(v).toString(16).padStart(64, '0'), a = (x) => x.slice(2).toLowerCase().padStart(64, '0');
const lc = (x) => String(x).toLowerCase();
const BUYER = '0x1D55d28b53001492b69A7cb8B13Afa959493bb16';
// an exact decimal text of a wei amount (no floating point)
const dec = (v) => { const i = v / E18, f = (v % E18).toString().padStart(18, '0').replace(/0+$/, ''); return f ? `${i}.${f.slice(0, 8)}` : String(i); };

function encodeBids(bids) {
  const structs = bids.map((b) => {
    const heads = [w(b.id), a(b.bidder), a(b.token), a(b.quote), w(1), w(b.startTime), w(b.duration), w(b.startPrice), w(b.endPrice), w(b.endPrice), w(1), w(1)];
    return heads.join('') + w(15 * 32) + w(b.startPrice) + w(1) + w(b.ids.length) + b.ids.map(w).join('');
  });
  let off = bids.length * 32, offs = '';
  for (const s of structs) { offs += w(off); off += s.length / 2; }
  return '0x' + w(32) + w(bids.length) + offs + structs.join('');
}
const mkBid = (o) => ({ id: 0n, bidder: BUYER, token: ZOMBI, quote: TAC, startTime: Math.floor(Date.now() / 1000) - 3600, duration: 86400, startPrice: 8n * E18, endPrice: 8n * E18, ids: [], ...o });

// the card worked with: one made-up listing of Zombi 1177 at 12 TAC by a made-up seller, served as the whole shelf (the page's own read of the chain is refused, so the shelf stays
// as served and nothing here depends on what is for sale today)
const SELLER = '0x5E11E4000000000000000000000000000000A001';
const T0 = { tokenId: 1177n, ask: 12n * E18, seller: SELLER };
const LISTING = { id: '0x' + 'ab'.repeat(32), collection: lc(ZOMBI), tokenId: '1177', seller: lc(SELLER), priceTac: String(12n * E18), priceEth: '0', tacCommit: '0x' + '00'.repeat(32), ethCommit: '0x' + '00'.repeat(32), payTo: lc(SELLER), expiry: String(Math.floor(Date.now() / 1000) + 86400), nonce: '0', sig: '0x' + 'cc'.repeat(64) + '1b' };
let T = T0;

const browser = await chromium.launch();
async function scenario(name, optsFn, run) {
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 1300 } });
  T = T0;
  const opts = () => optsFn(T);
  await ctx.exposeFunction('__acct', () => opts().account);
  await ctx.addInitScript(() => {
    window.__sent = []; window.__h = {};
    window.ethereum = { isStub: true, on(ev, fn) { window.__h[ev] = fn; }, removeListener() {},
      request: async ({ method, params }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [await window.__acct()];
        if (method === 'eth_chainId') return '0x1';
        if (method === 'wallet_switchEthereumChain') return null;
        if (method === 'eth_sendTransaction') { window.__sent.push(params[0]); return '0x' + String(window.__sent.length).padStart(64, 'a'); }
        if (method === 'eth_getTransactionReceipt') return { status: '0x1', blockNumber: '0x1', transactionHash: params[0] };
        throw Object.assign(new Error('not in this test'), { code: 4200 });
      } };
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
  await ctx.route(/^https:\/\//, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (req.method() === 'GET' && /api\.tacit\.finance\/shop\/listings/.test(req.url())) return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, block: 1, checkedAt: 1, total: 1, listings: [LISTING], next: null }) });
    if (req.method() === 'POST') {
      try { const j0 = JSON.parse(req.postData() || 'null'); if (j0 && !Array.isArray(j0) && j0.method === 'eth_getLogs') return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ jsonrpc: '2.0', id: j0.id, error: { code: -32000, message: 'logs are not given in this test' } }) }); } catch { /* not json */ }
    }
    if (req.method() === 'POST' && T) {
      try {
        const j = JSON.parse(req.postData() || 'null');
        const reply = (result) => route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ jsonrpc: '2.0', id: j.id, result }) });
        if (j && !Array.isArray(j)) {
          const o = opts();
          if (j.method === 'eth_getBalance') return reply('0x' + (10n * E18).toString(16));
          if (j.method === 'eth_getTransactionReceipt') return reply({ status: '0x1', blockNumber: '0x1' });
          const c = j.method === 'eth_call' ? j.params[0] : null;
          if (c) {
            const to = lc(c.to), data = String(c.data || c.input).toLowerCase(), sel = data.slice(0, 10);
            if (to === lc(FLOOR)) return reply(sel === '0x61b8ce8c' ? '0x' + w(o.bids.length) : sel === '0x86514e26' ? encodeBids(o.bids) : '0x');
            if (to === lc(TAC) && sel === '0x70a08231') return reply('0x' + w(1000n * E18));
            if (to === lc(TAC) && sel === '0xdd62ed3e') return reply('0x' + w(o.allowance || 0n));
            if (o.ownerOfCard && to === lc(ZOMBI) && sel === '0x6352211e' && BigInt('0x' + data.slice(10, 74)) === T.tokenId) return reply('0x' + a(o.ownerOfCard));
          }
        }
      } catch { /* pass on */ }
    }
    try { const r = await route.fetch(); return await route.fulfill({ response: r, headers: { ...r.headers(), ...cors } }); } catch { return route.abort().catch(() => {}); }
  });
  const page = await ctx.newPage(); const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${BASE}/shop/#cards`, { waitUntil: 'commit' });
  await page.waitForSelector('#cards li.card[data-id]', { timeout: 90000 });
  await page.waitForFunction(() => document.querySelector('#cards li.card .cprices'), null, { timeout: 30000 });
  console.log(`-- ${name}`);
  try {
    await run(page);
  } catch (e) {
    ok(false, `${name}: ${e.message.split('\n').slice(0, 6).join(' / ')}`);
    if (process.env.SHOTS) { await page.screenshot({ path: `${process.env.SHOTS}/flow-${name.replace(/\W+/g, '-')}.png` }).catch(() => {}); console.log('   page text:', (await page.locator('dialog[open]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300)); }
  }
  ok(errs.length === 0, `${name}: no page errors ${errs.slice(0, 2).join(' ')}`);
  await ctx.close();
}
const sent = (page) => page.evaluate(() => window.__sent);
const pressAt = (loc) => loc.evaluate((el) => el.click());
const cardOf = (page) => page.locator('#cards li.card[data-id]').first();   // the shelf served has this one card
// the wallet is connected the way a visitor does it (the first press of anything that needs it connects it), before the card's page is opened
const pane = (page, name) => pressAt(page.locator(`.panes [data-pane="${name}"]`));
async function connectWallet(page) {
  await pane(page, 'yours');
  await pressAt(page.locator('#mconnect'));
  await page.waitForFunction(() => !/connect/i.test(document.querySelector('#wallet-label')?.textContent || 'connect'), null, { timeout: 60000 });
  await pane(page, 'items');
  await page.waitForSelector('#cards li.card[data-id]', { timeout: 30000 });
}
// open the card's page, and ask the page to read the board again (it read it, empty, before the card was known)
async function openCard(page) {
  // the shelf redraws as its other reads arrive (the market strip, the sales): a press that lands on a tile being replaced does nothing, so press again until the card's page is open
  for (let i = 0; i < 4; i++) {
    await pressAt(cardOf(page).locator('[data-view]').first());
    if (await page.waitForSelector('dialog[open] .cm', { timeout: 6000 }).then(() => true, () => false)) return;
  }
  await page.waitForSelector('dialog[open] .cm', { timeout: 15000 });
}
// wait until the wallet has been asked for `n` transactions; if it was not, say what the page said
async function sentN(page, n, ms = 45000) { try { await page.waitForFunction((k) => window.__sent.length >= k, n, { timeout: ms }); } catch { throw new Error(`the wallet was not asked (${n}): the page said "${await page.locator('#cnote').first().innerText().catch(() => '')}"`); } return sent(page); }
const bidsFor = (T2) => (T2 ? [] : []);

try {
  // 1. a counter-offer on a listed card, climbing, in TAC: the board is not yet allowed to hold the TAC, so the approval comes first
  await scenario('counter-offer (TAC, climbing)', () => ({ account: BUYER, bids: [] }), async (page) => {
    await connectWallet(page);
    await openCard(page);
    await page.waitForSelector('[data-offer-card]');
    await pressAt(page.locator('[data-offer-card]'));
    await page.waitForSelector('#offerform');
    ok(/Listed at/.test(await page.locator('#offerform').innerText()), 'the form says what the card is listed at');
    await pressAt(page.locator('[data-ofill="90"]'));
    const filled = await page.inputValue('input[name="oprice"]');
    ok(filled !== '' && BigInt(Math.round(Number(filled) * 1e8)) * 10n ** 10n < T.ask, `a 90% chip fills a price below the asking price (${filled} against ${dec(T.ask)})`);
    await pressAt(page.locator('input[name="okind"][value="rising"]'));
    ok(await page.inputValue('input[name="oup"]') === dec(T.ask), 'a rising offer climbs to the asking price unless told otherwise');
    await page.fill('input[name="oup"]', dec(T.ask));
    await page.selectOption('select[name="odays"]', '7');
    await page.waitForSelector('#ofprev svg');
    ok(/The only offer.*10% under the asking price/.test((await page.locator('#ofprev').innerText()).replace(/\s+/g, ' ')), `the picture under it says where it would stand: ${(await page.locator('#ofprev p').innerText()).slice(0, 140)}`);
    ok(/locks/i.test(await page.locator('#ohint').innerText()), `the hint says what it locks: ${(await page.locator('#ohint').innerText()).slice(0, 90)}`);
    await pressAt(page.locator('#ogo'));
    const s = await sentN(page, 2);
    const sp = BigInt(Math.round(Number(filled) * 1e8)) * 10n ** 10n;
    const want = offerTerms({ collection: ZOMBI, tokenId: T.tokenId, tac: TAC, startPrice: sp, endPrice: T.ask, seconds: 7 * 86400 });
    ok(lc(s[0].to) === lc(TAC) && s[0].data.startsWith('0x095ea7b3') && s[0].data.slice(34, 74) === lc(FLOOR).slice(2) && BigInt('0x' + s[0].data.slice(74)) === want.escrow, 'first, TAC approves the board for exactly what the offer locks');
    ok(lc(s[1].to) === lc(FLOOR) && s[1].data === bidData(want.terms), 'then the bid: this card, the climb, seven days, as the contract tests prove');
    ok(!s[1].value || BigInt(s[1].value) === 0n, 'and no ETH goes with a TAC bid');
  });
  // 2. a collection-wide offer in ETH from the shelf: one transaction carrying the ETH
  await scenario('collection offer in ETH', () => ({ account: BUYER, bids: [] }), async (page) => {
    await connectWallet(page);
    await pressAt(page.locator('.kcs [data-kind="zombi"]'));
    await pane(page, 'book');
    await page.waitForSelector('[data-offer-open]');
    await pressAt(page.locator('[data-offer-open]'));
    await page.waitForSelector('#offerform');
    await page.check('input[name="ocur"][value="eth"]');
    await page.fill('input[name="oprice"]', '0.004');
    await pressAt(page.locator('#ogo'));
    const s = await sentN(page, 1);
    const want = offerTerms({ collection: ZOMBI, eth: true, tac: TAC, startPrice: 4n * 10n ** 15n, seconds: 3 * 86400 });
    ok(s.length === 1 && lc(s[0].to) === lc(FLOOR) && s[0].data === bidData(want.terms), 'one bid for any Zombi, in ETH, three days (the default)');
    ok(BigInt(s[0].value) === want.escrow, 'carrying the ETH it locks');
  });
  // 3. the holder accepts: the wallet is the seller of the listed card; one bid names the card and a floor bid also takes it
  await scenario('the holder accepts an offer', (t) => ({ account: t?.seller || BUYER, ownerOfCard: t?.seller, bids: t ? [mkBid({ id: 4n, ids: [t.tokenId], startPrice: 9n * E18, endPrice: 9n * E18 }), mkBid({ id: 5n, startPrice: 7n * E18, endPrice: 7n * E18 })] : [] }), async (page) => {
    await connectWallet(page);
    await openCard(page);
    await page.waitForSelector('[data-accept]', { timeout: 60000 });
    const rows = await page.locator('[data-accept]').allInnerTexts();
    ok(rows.length === 2 && /Sell this NFT for 9 TAC/.test(rows[0]), `the holder is offered a button to sell to each, the best first (${rows.join(' | ')})`);
    for (let i = 0; i < 5 && !(await page.evaluate(() => window.__sent.length)); i++) { await pressAt(page.locator('[data-accept]').first()).catch(() => {}); await page.waitForTimeout(1500); }
    const s = await sentN(page, 3);
    ok(lc(s[0].to) === lc(ZOMBI) && s[0].data.startsWith('0xa22cb465') && s[0].data.slice(34, 74) === lc(FLOOR).slice(2), 'first the collection is approved for the board');
    ok(lc(s[1].to) === lc(FLOOR) && s[1].data === hitNftData(4n, [T.tokenId], 9n * E18, false), 'then the card is sold into the best offer, with that price as the least it takes');
    ok(lc(s[2].to) === lc(SHOP) && s[2].data.startsWith('0x3cdc4632'), 'and the holder\'s own listing of the card is taken off sale');
  });
  // 4. the bidder cancels: an ETH bid is cancelled with cancelUnwrap
  await scenario('the bidder cancels an ETH offer', (t) => ({ account: BUYER, bids: t ? [mkBid({ id: 6n, quote: WETH, ids: [t.tokenId], startPrice: 4n * 10n ** 15n, endPrice: 4n * 10n ** 15n })] : [] }), async (page) => {
    await connectWallet(page);
    await openCard(page);
    await page.waitForSelector('dialog[open] [data-cancelbid]', { timeout: 60000 });
    ok(/\(you\)/.test(await page.locator('.cm-offers .ofcard').first().innerText()), 'the offer is marked as the wallet\'s own');
    // the shelf redraws as its other reads arrive: a press on a button being replaced does nothing, so press again until the wallet is asked
    for (let i = 0; i < 5 && !(await page.evaluate(() => window.__sent.length)); i++) { await pressAt(page.locator('dialog[open] [data-cancelbid]').first()).catch(() => {}); await page.waitForTimeout(1500); }
    const s = await sentN(page, 1);
    ok(s.length === 1 && lc(s[0].to) === lc(FLOOR) && s[0].data === cancelBidData(6n, true), 'cancelUnwrap, so the escrow comes back as ETH and not WETH');
  });
  // 4b. an offer that ran out still holds its ETH: it stays under Your cards with a button that closes it and pays it back
  await scenario('an ended offer is taken back', () => ({ account: BUYER, bids: [mkBid({ id: 16n, quote: WETH, startTime: Math.floor(Date.now() / 1000) - 90000, startPrice: 2n * 10n ** 16n, endPrice: 2n * 10n ** 16n })] }), async (page) => {
    await connectWallet(page);
    await pane(page, 'yours');
    await page.waitForSelector('.yoffers [data-cancelbid]', { timeout: 90000 });
    const text = (await page.locator('.yoffers').innerText()).replace(/\s+/g, ' ');
    ok(/0\.02/.test(text) && /ended, still locked/.test(text) && /Get your ETH back/.test(text), `it is listed with what it holds (${text})`);
    for (let i = 0; i < 5 && !(await page.evaluate(() => window.__sent.length)); i++) { await pressAt(page.locator('.yoffers [data-cancelbid]')).catch(() => {}); await page.waitForTimeout(1500); }
    const s = await sentN(page, 1);
    ok(s.length === 1 && lc(s[0].to) === lc(FLOOR) && s[0].data === cancelBidData(16n, true), 'cancelUnwrap, which pays it back as ETH');
  });
  // 5. a buyer who does not hold the card is not offered Accept, and can make an offer
  await scenario('a buyer sees no Accept', (t) => ({ account: BUYER, bids: t ? [mkBid({ id: 7n, ids: [t.tokenId] })] : [] }), async (page) => {
    await openCard(page);
    await page.waitForSelector('.cm-offers .ofcard', { timeout: 60000 });
    ok(await page.locator('[data-accept]').count() === 0, 'a wallet that does not hold the card is not offered Accept');
    ok(await page.locator('[data-offer-card]').count() === 1, 'and can make an offer of its own');
  });
  // 6. on a phone, the first press of Make an offer for a collection with nothing listed brings the form to the visitor, though the book's code is only then loading
  await scenario('an offer where nothing is listed', () => ({ account: BUYER, bids: [] }), async (page) => {
    await page.setViewportSize({ width: 390, height: 740 });
    await page.evaluate(() => { location.hash = '#milady'; });
    await page.waitForSelector('[data-offer-floor]', { timeout: 60000 });
    await page.locator('[data-offer-floor]').first().click();
    await page.waitForSelector('#offerform', { timeout: 30000 }); await page.waitForTimeout(400);
    const at = await page.evaluate(() => { const f = document.querySelector('#offerform').getBoundingClientRect(), i = document.querySelector('#offerform input[name="oprice"]').getBoundingClientRect(); return { top: Math.round(f.top), price: Math.round(i.bottom), nav: Math.round(document.querySelector('nav[class*="bar"], .tabbar')?.getBoundingClientRect().top || innerHeight), focus: document.activeElement?.name }; });
    ok(at.top >= 0 && at.price < 640 && at.focus === 'oprice', `the form is on the screen with the price ready to type (${JSON.stringify(at)})`);
  });
} finally { await browser.close(); }
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
