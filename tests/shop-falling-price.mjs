// A card whose price changes while someone has it open, on the real shop page in Chrome with a stand-in node and wallet. An NFT vault's sale (contracts/src/NFTVaultSale.sol) asks less
// by the second and posts each lower price as a listing of its own: the open card and its buy panel move to it, Pay buys it, and an older, dearer one posted again changes nothing.
//   node tests/shop-falling-price.mjs
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { CARDS_SHOP_V2, CARDS_V2_FROM_BLOCK, CARD_TOPICS_V2, HABIT, listingWords, buyData, doneData, ownerOfData, isApprovedForAllData } from '../dapp/shop/cards.js';
import { nextIdData } from '../dapp/shop/offers.js';
import { MULTICALL3 } from '../dapp/trade/batch.js';
import { QUICK_MS } from '../dapp/wallet-prompts.js';

const w32 = (n) => BigInt(n).toString(16).padStart(64, '0'), idOf = (n) => '0x' + w32(n), hex = (n) => '0x' + BigInt(n).toString(16), lower = (s) => String(s).toLowerCase();
const SALE = '0x5a1e5a1e5a1e5a1e5a1e5a1e5a1e5a1e5a1e5a1e', BUYER = '0x1111111111111111111111111111111111111111', FRIEND = '0x3333333333333333333333333333333333333333', E16 = 10n ** 16n, NFT = 77n;
const now = BigInt(Math.floor(Date.now() / 1000));
const listing = (o) => ({ collection: HABIT, tokenId: NFT, seller: SALE, priceTac: 0n, priceEth: 5n * E16, tacCommit: idOf(0), ethCommit: idOf(0), payTo: SALE, expiry: now + 7n * 86400n, nonce: 0n, feeBps: 50n, royaltyBps: 500n, ...o });
const priceSig = (l) => '0x' + w32(l.priceEth) + '00'.repeat(33), walletSig = () => '0x' + 'cc'.repeat(64) + '1b';

// The chain: the shop's Listed events, who holds the card, and an offers board with nothing on it. Everything else a page asks of a node reverts, or is empty.
function makeChain() {
  const chain = { block: CARDS_V2_FROM_BLOCK + 1000, logs: [], holder: SALE };
  chain.post = (n, l, sig = priceSig(l)) => {
    chain.block++;
    chain.logs.push({ address: CARDS_SHOP_V2, topics: [CARD_TOPICS_V2.listed, idOf(n), '0x' + w32(HABIT), '0x' + w32(l.tokenId)], data: '0x' + listingWords(l) + w32(13 * 32) + w32(65) + sig.slice(2) + '00'.repeat(31),
      blockNumber: hex(chain.block), logIndex: '0x0', transactionHash: idOf(1000 + n), blockHash: idOf(chain.block), transactionIndex: '0x0', removed: false });
  };
  const is = (data, like) => data.slice(0, 10) === like.slice(0, 10);
  const read = (to, data) => is(data, ownerOfData(1n)) ? w32(chain.holder) : is(data, isApprovedForAllData(SALE, SALE)) ? w32(1) : is(data, doneData(idOf(1))) || is(data, nextIdData()) ? w32(0) : null;
  const batch = (data) => {
    const h = data.slice(10), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * (i + 1)))), n = at(1);
    let head = '', tail = '', off = n * 32;
    for (let i = 0; i < n; i++) {
      const e = 2 + at(2 + i) / 32, r = read('0x' + h.slice(64 * e + 24, 64 * e + 64), '0x' + h.slice(64 * (e + 4), 64 * (e + 4) + at(e + 3) * 2)), one = r ? w32(1) + w32(64) + w32(32) + r : w32(0) + w32(64) + w32(0);
      head += w32(off); tail += one; off += one.length / 2;
    }
    return '0x' + w32(32) + w32(n) + head + tail;
  };
  chain.answer = (method, [p] = []) => {
    if (method === 'eth_blockNumber') return hex(chain.block);
    if (method === 'eth_chainId') return '0x1';
    if (method === 'eth_getBalance') return hex(10n ** 18n);
    if (method === 'eth_getCode') return '0x';
    if (method === 'eth_getTransactionReceipt') return { status: '0x1', transactionHash: p, blockNumber: hex(chain.block), logs: [] };
    if (method === 'eth_getLogs') {
      const from = Number(p.fromBlock), to = Number(p.toBlock), shops = [p.address].flat().map(lower), kinds = [p.topics?.[0]].flat();
      return chain.logs.filter((l) => shops.includes(lower(l.address)) && kinds.includes(l.topics[0]) && Number(l.blockNumber) >= from && Number(l.blockNumber) <= to);
    }
    if (method === 'eth_call' && lower(p.to) === lower(MULTICALL3)) return batch(p.data);
    if (method === 'eth_call' && lower(p.to) === lower(CARDS_SHOP_V2) && p.from) return '0x';          // the purchase, tried before it is sent
    const r = method === 'eth_call' && read(p.to, p.data || '0x');
    if (!r) throw Object.assign(new Error('execution reverted'), { code: 3 });
    return '0x' + r;
  };
  return chain;
}

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
async function open(chain) {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, serviceWorkers: 'block' }), page = await ctx.newPage(), errors = [], sent = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  let decide = () => idOf(0xabc);                            // what the wallet does with a transaction: its hash, or a refusal
  await ctx.exposeFunction('__wallet', async (method, params) => {
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return { ok: [BUYER] };
    if (method === 'eth_sendTransaction') { sent.push(params[0]); try { return { ok: await decide() }; } catch (e) { return { no: e.message, code: e.code }; } }
    try { return { ok: chain.answer(method, params) }; } catch (e) { return { no: e.message, code: e.code }; }
  });
  await ctx.addInitScript(() => { window.ethereum = { isStub: true, on() {}, removeListener() {}, request: async ({ method, params }) => { const r = await window.__wallet(method, params); if ('ok' in r) return r.ok; throw Object.assign(new Error(r.no), { code: r.code }); } }; });
  await ctx.route('**/*', (route) => {
    const req = route.request(), url = new URL(req.url()), cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
    if (url.host !== 'localhost') {
      let q = null; try { q = JSON.parse(req.postData() || 'null'); } catch { /* not a node's */ }
      if (!q || ![q].flat()[0]?.method) return route.fulfill({ status: req.method() === 'OPTIONS' ? 204 : 404, headers: cors });
      const one = ({ id, method, params }) => { try { return { jsonrpc: '2.0', id, result: chain.answer(method, params) }; } catch (e) { return { jsonrpc: '2.0', id, error: { code: e.code || -32000, message: e.message } }; } };
      return route.fulfill({ contentType: 'application/json', headers: cors, body: JSON.stringify(Array.isArray(q) ? q.map(one) : one(q)) });
    }
    const file = resolve('dapp', '.' + (url.pathname === '/shop/' ? '/shop/index.html' : url.pathname));
    if (!file.startsWith(resolve('dapp') + '/') || !existsSync(file)) return route.abort();
    if (url.pathname !== '/shop/cards-app.js') return route.fulfill({ path: file });
    // the shelf is read again when the test says so, not a minute later
    const src = readFileSync(file, 'utf8'), at = 'async function readShelf() {';
    assert.equal(src.split(at).length, 2);
    return route.fulfill({ contentType: 'text/javascript', body: src.replace(at, () => `window.readAgain = () => readShelf();\n  ${at}`) });
  });
  await page.goto(`http://localhost/shop/#habit/${NFT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#cmodal[open] [data-pick]', { timeout: 30000 });
  const seen = () => page.evaluate(() => {
    const t = (s) => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? null, to = document.querySelector('#cto');
    return { open: !!document.querySelector('#cmodal')?.open, price: t('#cmodal .cprices'), pay: t('#paygo'), note: t('#cmodal #cnote'), shelf: [...document.querySelectorAll('#cards .card[data-id] .cprice')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      to: to && [to.value, to.selectionStart, document.activeElement === to] };
  });
  return { page, seen, sent, errors, wallet: (f) => { decide = f; }, again: async () => { await page.evaluate(() => window.readAgain()); await page.waitForTimeout(50); }, close: () => ctx.close() };
}
const buyPanel = async (p) => { await p.page.click('#cmodal [data-pick][data-with="wallet"]'); await p.page.waitForSelector('#buyform'); };
const L5 = listing(), L4 = listing({ priceEth: 4n * E16 }), L3 = listing({ priceEth: 3n * E16 });

try {
  {
    const chain = makeChain(); chain.post(1, L5);
    const p = await open(chain);
    assert.match((await p.seen()).price, /0\.05 ETH/);
    chain.post(2, L4); await p.again();
    let s = await p.seen();
    assert.equal(s.open, true); assert.match(s.price, /0\.04 ETH/); assert.equal(s.shelf.length, 1);
    console.log('ok - an open card stays open and shows the lower price');

    await buyPanel(p);
    assert.equal((await p.seen()).pay, 'Pay 0.04 ETH');
    await p.page.fill('#cto', FRIEND.slice(0, 12));
    await p.page.evaluate(() => document.querySelector('#cto').setSelectionRange(5, 5));
    chain.post(3, L3); await p.again();
    s = await p.seen();
    assert.equal(s.pay, 'Pay 0.03 ETH'); assert.equal(s.note, 'The price just went down.'); assert.deepEqual(s.to, [FRIEND.slice(0, 12), 5, true]);
    console.log('ok - so does its buy panel, with what was typed left as it was');

    chain.post(1, L5); await p.again();
    s = await p.seen();
    assert.equal(s.pay, 'Pay 0.03 ETH'); assert.match(s.price, /0\.03 ETH/); assert.match(s.shelf[0], /0\.03 ETH/); assert.equal(s.shelf.length, 1);
    console.log('ok - the first, dearer listing posted again changes nothing');

    // while the wallet asks, a lower price arrives; then the buyer says no
    await p.page.fill('#cto', FRIEND);
    const L2 = listing({ priceEth: 2n * E16 });
    let asked, refuse; const asking = new Promise((r) => { asked = r; });
    p.wallet(() => new Promise((_, no) => { refuse = () => no(Object.assign(new Error('User rejected the request.'), { code: 4001 })); asked(); }));
    await p.page.click('#paygo');                              // the first press connects the wallet, the second pays
    await p.page.waitForFunction(() => !/connect/i.test(document.querySelector('#wallet-label').textContent), null, { timeout: 15000 });
    await p.page.click('#paygo');
    await asking;
    chain.post(4, L2); await p.again();
    s = await p.seen();
    assert.equal(s.open, true); assert.equal(s.pay, 'Pay 0.03 ETH');
    console.log('ok - a price that falls while the wallet asks leaves the card as it was');
    await p.page.waitForTimeout(QUICK_MS + 100);               // (a wallet that refuses faster than a person can is asked once more)
    refuse();
    await p.page.waitForFunction(() => document.querySelector('#paygo')?.textContent.trim() === 'Pay 0.02 ETH' && !document.querySelector('#paygo').disabled, null, { timeout: 15000 });
    assert.deepEqual((await p.seen()).to.slice(0, 1), [FRIEND]);
    console.log('ok - and once the buyer has said no, it moves to the lower price');

    p.wallet(() => { chain.holder = FRIEND; return idOf(0xabc); });
    p.sent.length = 0;
    await p.page.click('#paygo');
    await p.page.waitForSelector('#bought', { timeout: 15000 });
    assert.equal(p.sent.length, 1);
    assert.equal(lower(p.sent[0].to), lower(CARDS_SHOP_V2)); assert.equal(BigInt(p.sent[0].value), 2n * E16); assert.equal(p.sent[0].data, buyData(L2, priceSig(L2), FRIEND));
    assert.deepEqual(p.errors, []);
    console.log('ok - Pay buys the listing of that price, for that price');
    await p.close();
  }
  {
    // an offer being typed is for the card, not for the listing: it stays
    const chain = makeChain(); chain.post(1, L5);
    const p = await open(chain), form = () => p.page.evaluate(() => { const i = document.querySelector('#cmodal #offerform [name="oprice"]'); return i && [i.value, i.selectionStart, document.activeElement === i]; });
    await p.page.click('#cmodal [data-offer-card]');
    await p.page.waitForFunction(() => document.activeElement?.name === 'oprice');
    await p.page.keyboard.type('0.0');
    chain.post(2, L4); await p.again();
    assert.deepEqual(await form(), ['0.0', 3, true]);
    await p.page.keyboard.type('1');
    await p.page.check('#cmodal #offerform [value="rising"]');  // a choice in the form draws it again
    assert.deepEqual((await form())?.slice(0, 1), ['0.01']); assert.match((await p.seen()).price, /0\.04 ETH/);
    assert.deepEqual(p.errors, []);
    console.log('ok - an offer being typed stays as it is');
    await p.close();
  }
  {
    // a holder who asks more: nobody is moved to a dearer price
    const chain = makeChain(); chain.post(1, L4, walletSig());
    const p = await open(chain);
    await buyPanel(p);
    chain.post(2, L5, walletSig()); await p.again();
    const s = await p.seen();
    assert.equal(s.open, true); assert.match(s.price, /0\.05 ETH/); assert.equal(s.pay, null); assert.equal(s.note, 'The seller just changed the price.');
    // and one that is sold still closes
    chain.holder = FRIEND; await p.again();
    assert.equal((await p.seen()).open, false);
    assert.deepEqual(p.errors, []);
    console.log('ok - a dearer price closes the buy panel, not the card');
    await p.close();
  }
} finally { await browser.close(); }
