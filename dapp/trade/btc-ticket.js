// The ticket for TAC on Bitcoin, as the price page and the orders page both draw it: what the order book asks and bids now, the last trade, and the buttons that open
// the Bitcoin market (trade/btc.js) on that side. And, for a page that has not read the book itself, a whole ticket: its reads, its sheet and its presses (mountBtcTicket).
import { buildBook, ladderLevels } from '/btc-book.js';
import { lastTrade, lastTradeView } from '/trade/tape.js?cb=4080839b';
import { html, usd, api, ethCall, wordAt, now } from '/trade/util.js?cb=d4b2bf29';
import { grp, satsFmt } from '/trade/fmt.js?cb=5c0001b1';

export const TAC_BTC_ID = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const BTC_USD_FEED = '0xF4030086522a5bEEa4988F8cA5B36dbC97BeE88c';
const tacFmt = (n) => grp(n, n >= 100 ? 0 : 2);

// The cheapest ask and the best bid, each with the TAC behind that price (null for the book itself until it is read; a side with nothing is null).
export function topOfBook(b) {
  if (!b) return null;
  const asks = ladderLevels(b.asks, 'ask'), bids = ladderLevels(b.bids, 'bid'), bl = bids[0];
  const al = asks.find((l) => l.unit === b.bestAsk) || asks[0] || {};   // (at one price a pre-signed lot sorts before an offer a seller confirms)
  const a = b.bestAsk != null ? { unit: b.bestAsk, tac: Number(al.amount || 0) / 1e8, maker: al.flag === 'maker' } : null;
  const d = b.bestBid != null && bl ? { unit: bl.unit, tac: Number(bl.amount) / 1e8, manual: bl.flag === 'manual' } : null;
  return { a, d };
}

// `price`: offer an order at the person's own price beside the one that trades now (the orders page is where those are placed)
export function ticketHtml({ book = null, failed = false, buy = true, mark = null, lastWords = '', btcUsd = null, price = false }) {
  const { a, d } = topOfBook(book) || { a: null, d: null };
  const px = (u) => (btcUsd ? usd((u * btcUsd) / 1e8) : `${satsFmt(u)} sats`);
  const row = (label, unit, small, cls = '') => html`<div${cls ? ` class="${cls}"` : ''}><dt>${label}</dt><dd><b>${unit != null ? px(unit) : '—'}</b>${small ? html`<small>${small}</small>` : ''}</dd></div>`;
  let body, go = '';
  if (!book) body = `<p class="bt-hint">${failed ? 'Could not read the Bitcoin order book. It is read again in a minute.' : 'Reading the Bitcoin order book…'}</p>`;
  else {
    body = html`<dl class="bt">${row('Cheapest ask', a && a.unit, a ? `${satsFmt(a.unit)} sats · ${tacFmt(a.tac)} TAC${a.maker ? ' · the seller confirms, usually in seconds' : ''}` : 'nothing for sale')}${row('Best bid', d && d.unit, d ? `${satsFmt(d.unit)} sats · ${tacFmt(d.tac)} TAC${d.manual ? ' · settles when the bidder is online' : ''}` : 'no bids')}${mark ? row('Last trade', mark, lastWords, 'mute') : ''}</dl>`;
    const act = buy ? (a ? 'buy' : 'bid') : (d ? 'sell' : 'list'), own = buy ? 'bid' : 'list';
    const label = { buy: 'Buy TAC on Bitcoin', bid: 'Place a bid on Bitcoin', sell: 'Sell TAC on Bitcoin', list: 'List TAC for sale on Bitcoin' };
    const hint = act === 'bid' ? 'Nothing is for sale on Bitcoin right now: say what you would pay.' : act === 'list' ? 'No bids right now: list it at your price.' : '';
    go = html`${hint ? html`<p class="bt-hint">${hint}</p>` : ''}<button class="btn" type="button" data-btc-go="${act}">${label[act]}</button>${price && act !== own ? `<button class="btn ghost" type="button" data-btc-go="${own}">${buy ? 'Bid at my price' : 'List at my price'}</button>` : ''}`;
  }
  return html`<div class="seg big" role="group" aria-label="Buy or sell on Bitcoin"><button type="button" data-btc-side="buy" aria-pressed="${buy}">Buy TAC</button><button type="button" data-btc-side="sell" aria-pressed="${!buy}">Sell TAC</button></div>${body}${go}<p class="bt-note">Paid and received in BTC from your own Tacit key, settled on Bitcoin. A listing is bought whole.</p><p class="bt-note"><button type="button" class="linkbtn" data-btc-eth="1">Trade on Ethereum instead →</button></p>`;
}

// What a press on the ticket's buttons opens the market on.
export const primeOf = (act) => ({ buy: { side: 'buy', type: 'market' }, sell: { side: 'sell', type: 'market' }, bid: { side: 'buy', type: 'limit' }, list: { side: 'sell', type: 'limit' } }[act] || null);

const READ_MS = 60e3, WARM_MS = 1200;
// `el` is the ticket's own element; `wallet()` the account connected on the page; `notify` its toast; `onEth()` the way back to Ethereum; `onData()` is called after each
// read and when the key that says which orders are one's own changes, for a page that draws the book itself (`watch(true)` keeps it read while the ticket is not on show).
export function mountBtcTicket(el, { buy = true, wallet = () => null, notify = () => {}, onEth = () => {}, onSide = () => {}, onData = () => {} } = {}) {
  const D = { book: null, failed: false, mark: null, lastTs: null, btcUsd: null, raw: null, pub: null };
  let shown = false, watching = false, readAt = 0, reading = null, market = null, marketP = null, drawn = null, warmT = 0;
  const makers = () => { try { return JSON.parse(localStorage.getItem(`tacit-btc-market-v1:${TAC_BTC_ID}`) || '{}').includeMaker !== false; } catch { return true; } };
  function rebuild() { if (D.raw) D.book = buildBook({ assetId: TAC_BTC_ID, decimals: 8, listings: makers() ? [...D.raw.sales, ...D.raw.makers] : D.raw.sales, bids: D.raw.bids, myPubHex: D.pub }); }
  function paint() {
    if (!shown) return;
    const h = ticketHtml({ book: D.book, failed: D.failed, buy, mark: D.mark, lastWords: lastTradeView({ mark: D.mark, lastTs: D.lastTs, ask: D.book?.bestAsk, now: now() }).words, btcUsd: D.btcUsd, price: true });
    if (h === drawn) return;
    // a button drawn again keeps the focus it had
    const f = el.contains(document.activeElement) ? document.activeElement.dataset : null, at = f && (f.btcGo ? `[data-btc-go="${f.btcGo}"]` : f.btcSide ? `[data-btc-side="${f.btcSide}"]` : null);
    drawn = h; el.innerHTML = h;
    if (at) el.querySelector(at)?.focus({ preventScroll: true });
  }
  function read() {
    return (reading ||= (async () => {
      const [asset, sales, bids, feed, rate] = await Promise.all([api(`/assets/${TAC_BTC_ID}?network=mainnet`), api(`/assets/${TAC_BTC_ID}/preauth-sales?network=mainnet&view=book`), api(`/assets/${TAC_BTC_ID}/bid-intents?network=mainnet`),
        api('/market?network=mainnet'), ethCall(BTC_USD_FEED, '0xfeaf968c').catch(() => null)]);
      const lt = asset ? lastTrade(asset.trades) : null;
      if (lt) { D.mark = lt.price; D.lastTs = lt.t; }
      if (rate && wordAt(rate, 3) > BigInt(now() - 6 * 3600) && wordAt(rate, 1) > 0n) D.btcUsd = Number(wordAt(rate, 1)) / 1e8;
      // (a read that fails keeps what was last read of that part)
      if (Array.isArray(sales?.sales)) D.raw = { sales: sales.sales.map((x) => ({ ...x, kind: 'preauth' })), bids: Array.isArray(bids?.intents) ? bids.intents : D.raw?.bids || [], makers: Array.isArray(feed?.listings) ? feed.listings.filter((l) => l && l.kind === 'intent' && l.asset_id === TAC_BTC_ID) : D.raw?.makers || [] };
      D.failed = !D.raw; readAt = Date.now();
      rebuild(); paint(); onData();
    })().finally(() => { reading = null; }));
  }
  function sheet() {
    return (marketP ||= import('/trade/btc.js?cb=0cf42819').then((m) => (market = m.makeBitcoin({
      lean: true, notify, wallet, onTraded: () => { read(); },
      onChange: () => { const k = market?.session.unlocked ? market.session.key?.pubHex || null : null; if (k !== D.pub) { D.pub = k; rebuild(); paint(); onData(); } },
    }))).catch((e) => { marketP = null; throw e; }));
  }
  const warm = () => { sheet().then((m) => m.warm?.()).catch(() => {}); };      // the wallet library is the slow part: fetched ahead of the press
  async function open(prime) { try { await (await sheet()).open(prime); } catch (e) { notify(`Could not open the Bitcoin market: ${e?.message || e}`, 'error', 9000); } }
  el.addEventListener('click', (e) => {
    const s = e.target.closest('[data-btc-side]'), g = e.target.closest('[data-btc-go]');
    if (s) { buy = s.dataset.btcSide === 'buy'; paint(); onSide(buy ? 'buy' : 'sell'); } else if (g) open(primeOf(g.dataset.btcGo)); else if (e.target.closest('[data-btc-eth]')) onEth();
  });
  for (const type of ['pointerover', 'pointerdown', 'focusin']) el.addEventListener(type, (e) => { if (e.target.closest?.('[data-btc-go]')) warm(); }, { passive: true });
  const again = () => { if ((shown || watching) && !document.hidden && Date.now() - readAt > READ_MS) read(); };
  setInterval(again, 15e3); document.addEventListener('visibilitychange', again);
  return {
    get on() { return shown; },
    get book() { return D.book; },
    get failed() { return D.failed; },
    get btcUsd() { return D.btcUsd; },
    watch(on) { watching = !!on; if (watching && Date.now() - readAt > READ_MS) read(); },
    show(on, side = null) {
      shown = !!on; clearTimeout(warmT);
      if (!shown) return;
      if (side) buy = side === 'buy';
      paint(); if (Date.now() - readAt > READ_MS) read();
      if (!navigator.connection?.saveData) warmT = setTimeout(() => { if (shown && !document.hidden) warm(); }, WARM_MS);
    },
    open,
    // the page's wallet moved to another account: a key the last one opened is not the new one's
    walletMoved(address) { const k = market?.session.unlocked ? market.session.key : null; if (k?.mode === 'eth' && address && String(k.address).toLowerCase() !== String(address).toLowerCase()) market.lock({ here: true }); },
  };
}
