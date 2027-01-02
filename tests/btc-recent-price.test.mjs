#!/usr/bin/env node
// What the Bitcoin market's limits are set from, on the book of 2027-01-02: the API's last trade (999.99 sats) was older than the newest one on its own list
// (1,931.2), so the cap of twice the last trade stood at 2,000 sats and every ask but one large one was "No match at this price". Also: one cheap trade does not
// shut the book, the sheet's first setting does not undo what a person has begun, and a slow read of the trades does not hold the book back.
//
//   node tests/btc-recent-price.test.mjs        (JSDOM_ROOT=<dir with node_modules/jsdom> picks a jsdom; see tests/_jsdom.mjs)
import assert from 'node:assert/strict';
import { JSDOM } from './_jsdom.mjs';
import { recentPrice, tradeUnits } from '../dapp/btc-book.js';

const w = new JSDOM('<!doctype html><body></body>', { pretendToBeVisual: true, url: 'http://localhost/' }).window;
for (const k of ['window', 'document', 'localStorage', 'Event', 'HTMLElement', 'Element', 'Node', 'AbortController']) Object.defineProperty(globalThis, k, { value: k === 'window' ? w : w[k], configurable: true, writable: true });
globalThis.addEventListener = w.addEventListener.bind(w);
w.Element.prototype.scrollIntoView = function () {};
const { mountBtcMarket } = await import('../dapp/btc-market.js');

const now = Math.floor(Date.now() / 1000), AID = 'f0'.repeat(32), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const ok = (c, s) => { assert.ok(c, s); n++; console.log('  ok   ' + s); };
const trade = (sats, amount, ago) => ({ price_sats: sats, amount: String(amount), ts: now - ago });
// newest first, as the API lists them
const TAPE = [trade(13540760, 701156999993n, 130000), trade(103299, 10329999999n, 201000), trade(20826, 1157010226n, 343000), trade(47901, 4239066187n, 770000), trade(999999, 66666666666n, 864000),
  trade(2292000, 133333333332n, 886000), trade(2292000, 133333333332n, 900000), trade(4999995, 333333333330n, 905000), trade(23973332, 1333333333332n, 918000), trade(1199333, 66666666666n, 920000)];
const sale = (id, sats, amount) => ({ kind: 'preauth', asset_id: AID, sale_id: id, min_price_sats: sats, asset_opening: { amount: String(amount) }, seller_pubkey: '02' + 'ab'.repeat(32), expiry: now + 7 * 86400, created_at: now - 5000 });
const ASKS = [sale('big', 3280200, 165000000000n), sale('small', 48373, 2198807151n)];

const r = recentPrice(TAPE, 8, { since: now - 30 * 86400 });
ok(Math.round(r.last.u) === 1931 && r.last.ts === now - 130000, 'the last trade is the newest on the list, whatever order it came in');
ok(r.median > 1500 && r.median < 1900, 'the middle price of the recent trades is not moved by one cheap trade');
ok(tradeUnits([...TAPE, trade(1, 100000000, 1000)], 8).every((x) => x.u > 100), 'a fill far off the ones around it is left out');
ok(recentPrice([], 8).last === null && recentPrice(null, 8).median === null, 'no trades: nothing is known');

async function mount({ trades = TAPE, statsMs = 0, mark = { unit: 999.99, ts: now - 201000 } } = {}) {
  localStorage.clear();
  const host = document.createElement('div'); document.body.append(host);
  const ctl = mountBtcMarket(host, { aid: AID, asset: () => ({ ticker: 'TAC', decimals: 8, markUnit: mark.unit, lastTradeTs: mark.ts }), listings: () => ASKS, loadListings: async () => {}, loadBids: async () => [],
    loadStats: async () => { await sleep(statsMs); return { trades }; }, btcUsd: () => 46000, me: () => null, unlock: async () => {}, fundSats() {}, flags: {}, exec: {}, after: {}, friendlyError: String });
  const q = (k) => host.querySelector(`[data-k="${k}"]`);
  const type = async (k, v) => { q(k).value = v; q(k).dispatchEvent(new w.Event('input', { bubbles: true })); await sleep(90); };
  await sleep(60);
  return { ctl, host, q, type };
}
{
  const m = await mount(); await m.type('amount', '50000');
  ok(m.q('go').textContent === 'Review buy' && !m.q('go').disabled, '50,000 sats buys the 48,373-sat piece, though the API\'s own last trade is the older 999.99');
  ok(/1,931/.test(m.q('spread').textContent), 'the book names the newest trade as the last one'); m.ctl.destroy();
}
{
  const cheap = [trade(10000, 1000000000n, 60), ...TAPE], m = await mount({ trades: cheap, mark: { unit: 1000, ts: now - 60 } }); await m.type('amount', '50000');
  ok(m.q('go').textContent === 'Review buy', 'one trade at 1,000 a minute ago does not shut out the asks at 2,200'); m.ctl.destroy();
}
{
  const m = await mount({ statsMs: 4000 }), t0 = Date.now();
  while (!m.ctl.state.loadedOnce && Date.now() - t0 < 8000) await sleep(50);
  ok(Date.now() - t0 < 3500, 'trades that take four seconds to read do not hold the book back'); await sleep(2200);
  ok(/1,931/.test(m.q('spread').textContent), 'and they are drawn when they come'); m.ctl.destroy();
}
{
  const m = await mount(); ok(m.ctl.state.touchedAt === 0, 'a ticket nobody has touched says so');
  m.host.querySelector('[data-act=type][data-v=limit]').dispatchEvent(new w.Event('click', { bubbles: true }));
  ok(m.ctl.state.touchedAt > 0, 'choosing "At my price" counts as having begun (the sheet is then not set again from the page)'); m.ctl.destroy();
}
console.log(`${n} passed`); process.exit(0);
