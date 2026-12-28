// Limit orders on the TAC trade page: the ticket's Limit tab and the "Yours" list that tracks them. The orders rest on zSwap's
// Swapboard (evm-limit-orders.js has the calldata and the reads, fork-tested), so zSwap's own users see them and the page's order
// book already shows them. The page hands this module its wallet, its reads and its status line (`c`); the module owns the price
// field, the placing and cancelling transactions, and the list of the connected wallet's open orders.
import { EXPIRY_CHOICES, TAC_ERC20, SWAPBOARD, buildPlaceOrder, buildCancel, legsFromPrice, readTacOrders, readInitial, filledBps } from '/evm-limit-orders.js';

const KEY = 'tacit-trade-limit-v1', PREF = 'tacit-trade-limit-pref-v1';
const WORSE_BPS = 50, GAS = 260000n, WINDOW = 400, CLOSED_KEEP = 8, E18 = 10n ** 18n;
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const lc = (s) => String(s || '').toLowerCase();
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { } } };

export function mountLimit(host, c) {
  const pref = ls.get(PREF, {});
  const L = {
    px: '', p: null, unit: pref.unit === 'tac' ? 'tac' : 'eth', touched: false, ack: false, busy: false,
    exp: EXPIRY_CHOICES.some(([v]) => v === String(pref.exp)) ? String(pref.exp) : '604800', partial: pref.partial !== false,
    mine: [], closed: [], loaded: false, failed: false, cancelling: new Set(), job: null,
  };
  const market = () => c.marketEthPerTac();                       // ETH per TAC now, or null
  const parse = (t) => c.parseUnits(String(t || ''), 18);
  // The price is kept as ETH per TAC (L.p, 1e18-scaled), whichever way the field reads it: TAC per ETH is the same price turned over, so the order placed is the same.
  const price = () => L.p;
  const pOf = (x) => BigInt(Math.round(x * 1e18));
  const shown = (p) => (L.unit === 'tac' ? plain(1e18 / Number(p)) : plain(Number(p) / 1e18));
  const savePref = () => ls.set(PREF, { exp: L.exp, partial: L.partial, unit: L.unit });
  function setP(p) { L.p = p && p > 0n ? p : null; L.px = L.p ? shown(L.p) : ''; pxIn.value = L.px; }
  function setText(t) {
    L.px = t;
    const q = parse(t);
    L.p = !q || q <= 0n ? null : L.unit === 'tac' ? (E18 * E18) / q : q;
    if (L.p === 0n) L.p = null;
  }
  const fmtPx = (p) => c.fmtUnits(p, 18, 10);
  // A price as the Limit tab's unit reads it, so the open orders follow the toggle.
  const pxTxt = (p) => (L.unit === 'tac' ? `${Number((1e18 / Number(p)).toPrecision(4)).toLocaleString('en-US', { maximumFractionDigits: 6 })} TAC per ETH` : `${fmtPx(p)} ETH per TAC`);
  const expLabel = () => (EXPIRY_CHOICES.find(([v]) => v === L.exp) || [0, '7 days'])[1];
  const nowS = () => c.chainT?.() ?? Math.floor(Date.now() / 1000);   // the chain's clock once read, else this device's
  const plain = (n) => (n > 0 && Number.isFinite(n) ? Number(n.toPrecision(4)).toFixed(14).replace(/0+$/, '').replace(/\.$/, '') : '');
  const span = (t) => { if (t <= 0) return 'expired'; const d = Math.floor(t / 86400), h = Math.floor((t % 86400) / 3600), m = Math.floor((t % 3600) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${Math.max(1, m)}m`; };
  const expired = (o) => o.expiry > 0n && BigInt(nowS()) > o.expiry;

  // The terms the ticket would place: null until there is an amount and a price.
  function view() {
    const amt = c.amountWei(), p = price();
    if (!amt || !p || p <= 0n) return null;
    const side = c.side() === 'buy' ? 'buy' : 'sell';
    const legs = legsFromPrice({ side: side === 'sell' ? 'sell' : 'buy', amount: amt, priceE18: p });
    if (legs.want <= 0n) return null;
    const m = market(), pf = Number(p) / 1e18;
    const diff = m && pf > 0 ? Math.round(((side === 'sell' ? pf / m : m / pf) - 1) * 10000) : null; // + = better for you
    return { amt, p, side, legs, diff, worse: diff != null && diff <= -WORSE_BPS };
  }
  const feeWei = (v) => (c.gasPrice() == null ? null : (GAS + (v.side === 'sell' ? 60000n : 0n)) * c.gasPrice());

  // ── the ticket's panel ─────────────────────────────────────────────────────
  host.innerHTML = `
    <div class="lbl"><span>Limit price</span><div class="seg sm" id="lim-unit" role="group" aria-label="Price in"><button type="button" data-unit="eth">ETH per TAC</button><button type="button" data-unit="tac">TAC per ETH</button></div></div>
    <div class="amt lim-px"><input id="lim-px" inputmode="decimal" placeholder="0.00" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="Limit price in ETH per TAC"><span class="u" id="lim-ulbl">ETH per TAC</span></div>
    <div class="chips" id="lim-chips" role="group" aria-label="Price from the market"></div>
    <p class="note" id="lim-hint"></p>
    <p class="note lim-more"><a class="linkbtn" href="/trade/tac/orders/?src=limit">Falling prices, private offers and the best price across both boards →</a></p>
    <div id="lim-sum"></div>
    <div class="slip"><span class="mute">Rests</span><div class="seg sm" id="lim-exp" role="group" aria-label="How long the order rests">${EXPIRY_CHOICES.map(([v, l]) => `<button type="button" data-exp="${v}">${l}</button>`).join('')}</div></div>
    <label class="ack lim-part"><input type="checkbox" id="lim-part"><span>Let it fill in parts. Otherwise a taker must take the whole order.</span></label>`;
  const $ = (s) => host.querySelector(s);
  const pxIn = $('#lim-px');

  function paint() {
    const m = market(), v = view(), side = c.side();
    if (!L.p && !L.touched && m) setP(pOf(Number(plain(m))));
    const tacU = L.unit === 'tac';
    $('#lim-unit').querySelectorAll('[data-unit]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.unit === L.unit)));
    $('#lim-ulbl').textContent = tacU ? 'TAC per ETH' : 'ETH per TAC';
    pxIn.setAttribute('aria-label', `Limit price in ${tacU ? 'TAC per ETH' : 'ETH per TAC'}`);
    const steps = side === 'sell' ? [1, 5, 10] : [-1, -5, -10];
    $('#lim-chips').innerHTML = m ? `<button type="button" data-p="${pOf(Number(plain(m)))}">Market</button>${steps.map((s) => `<button type="button" data-p="${pOf(Number(plain(m * (1 + s / 100))))}">${s > 0 ? '+' : '−'}${Math.abs(s)}%</button>`).join('')}` : '';
    $('#lim-hint').textContent = m ? (tacU ? `Market ≈ ${plain(1 / m)} TAC per ETH` : `Market ≈ ${plain(m)} ETH per TAC`) : '';
    $('#lim-exp').querySelectorAll('[data-exp]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.exp === L.exp)));
    $('#lim-part').checked = L.partial;
    const kv = (k, val) => `<div class="kv"><span>${k}</span><b>${val}</b></div>`;
    let h = '';
    if (v) {
      const sell = v.side === 'sell', got = sell ? 'ETH' : 'TAC', gotUsd = sell && c.ethUsd() ? ` · ${c.usd(Number(v.legs.want) / 1e18 * c.ethUsd())}` : '';
      const fee = feeWei(v);
      h += kv('You get once filled', `${c.fmtUnits(v.legs.want, 18, sell ? 5 : 2)} ${got}${gotUsd}`);
      h += kv('Locked until filled', `${c.fmtUnits(v.amt, 18, sell ? 2 : 5)} ${sell ? 'TAC' : 'ETH'}, back when you cancel`);
      if (v.diff != null) h += kv('Against the market', `<span class="${v.diff >= 0 ? '' : 'err'}">${Math.abs(v.diff) < 5 ? 'at market' : `${(Math.abs(v.diff) / 100).toFixed(Math.abs(v.diff) < 1000 ? 1 : 0)}% ${v.diff >= 0 ? 'better' : 'worse'} for you`}</span>`);
      if (fee != null) h += kv('Network fee', `≈ ${c.fmtUnits(fee, 18, 5)} ETH${sell ? ' (approval first the first time)' : ''}`);
      if (v.worse) h += `<label class="ack"><input type="checkbox" id="lim-ack"${L.ack ? ' checked' : ''}><span>This price is ${(Math.abs(v.diff) / 100).toFixed(1)}% worse than the market, so anyone can take your ${sell ? 'TAC' : 'ETH'} at once. Place it anyway.</span></label>`;
      else if (v.diff != null && v.diff >= 2000) h += `<p class="note">This price is far from the market, so the order may rest a long time.</p>`;
      if (sell) h += `<p class="note">A buyer pays in WETH (wrapped ETH, 1:1): unwrap it any time.</p>`;
    }
    $('#lim-sum').innerHTML = h;
  }

  // The Go button while the Limit tab is up.
  function goState() {
    if (!c.account()) return { text: 'Connect wallet', disabled: false };
    if (L.busy) return { text: 'Working…', disabled: true };
    if (!c.amountWei()) return { text: 'Enter an amount', disabled: true };
    if (market() == null) return { text: 'Reading the market price…', disabled: true };
    const p = price();
    if (!p || p <= 0n) return { text: 'Set a limit price', disabled: true };
    const v = view();
    if (!v) return { text: 'Amount or price too small', disabled: true };
    const have = c.spendable();
    if (have != null && v.amt > have) return { text: `Not enough ${v.side === 'buy' ? 'ETH' : 'TAC'}`, disabled: true };
    const b = c.bal(), fee = feeWei(v);
    if (b && b.eth != null && fee != null && (v.side === 'buy' ? v.amt + fee : fee) > b.eth) return { text: 'Leave ETH for the network fee', disabled: true };
    if (v.worse && !L.ack) return { text: 'Confirm the price above', disabled: true };
    return { text: v.side === 'buy' ? 'Place limit buy' : 'Place limit sell', disabled: false };
  }

  async function place() {
    const from = c.account();
    if (!from) { c.connect(); return; }
    const v = view();
    if (!v || L.busy || c.busy()) return;
    L.busy = true; c.setBusy(true);
    try {
      const now = Number(await c.chainNow());   // the deadline and the expiry count from the chain's clock
      const built = buildPlaceOrder({ account: from, side: v.side, sell: v.legs.sell, want: v.legs.want, partial: L.partial, expirySecs: Number(L.exp), now });
      if (built.approval) {
        const have = BigInt('0x' + (await c.ethCall(built.approval.token, '0xdd62ed3e' + word(BigInt(from)) + word(BigInt(built.approval.spender))) || '0x0').slice(2) || '0');
        if (have < built.approval.amount) {
          c.say('Approve your TAC for the order router in your wallet.');
          const h = await c.wallet.sendTx({ to: built.approval.token, data: '0x095ea7b3' + word(BigInt(built.approval.spender)) + word(built.approval.amount), from });
          c.say(`Waiting for the approval ${c.txLink(h)}`);
          if ((await c.wallet.receipt(h)).status !== '0x1') throw new Error('The approval did not go through.');
        }
      }
      c.say('Checking it first…');
      const value = built.value > 0n ? '0x' + built.value.toString(16) : undefined;
      try { await c.ethCall(built.to, built.data, 'latest', { from, value }); }
      catch (e) { throw new Error(/insufficient funds/i.test(String(e?.message)) ? 'Not enough ETH for this order and its network fee.' : 'The board would refuse this order right now, so nothing was sent.'); }
      c.say('Confirm the order in your wallet.');
      const hash = await c.wallet.sendTx({ to: built.to, data: built.data, value: built.value, from });
      c.say(`Sent ${c.txLink(hash)}. Waiting for it to land…`);
      const rc = await c.wallet.receipt(hash);
      if (rc.status !== '0x1') throw new Error(`The order failed (${hash.slice(0, 10)}…). Nothing was lost but its network fee.`);
      c.clearAmount(); L.ack = false;
      c.say(`<span class="ok">Limit order placed.</span> ${v.side === 'sell' ? `${c.fmtUnits(v.amt, 18, 2)} TAC for ${c.fmtUnits(v.legs.want, 18, 5)} ETH` : `${c.fmtUnits(v.amt, 18, 5)} ETH for ${c.fmtUnits(v.legs.want, 18, 2)} TAC`} · ${c.txLink(hash)} · <button class="linkbtn" type="button" data-lim-yours>See your open orders</button>`);
      await Promise.all([c.readBalances(), refresh()]);
    } catch (e) {
      c.say(`<span class="err">${c.esc(String(e?.message || e).slice(0, 220))}</span>`);
    } finally { L.busy = false; c.setBusy(false); c.changed(); }
  }

  // ── your open orders ───────────────────────────────────────────────────────
  const ledger = () => { const l = ls.get(KEY, {}); return l && typeof l === 'object' ? l : {}; };
  function track(me, mine, lowId) {
    if (!me) { L.closed = []; return; }
    const all = ledger(), mem = all[me] || { seen: {}, cancelled: [], closed: [] };
    const live = new Set(mine.map((o) => String(o.id)));
    for (const [id, o] of Object.entries(mem.seen)) {
      if (live.has(id) || Number(id) < lowId) continue;
      mem.closed.unshift({ ...o, id, how: mem.cancelled.includes(id) ? 'cancelled' : 'closed' }); delete mem.seen[id];
    }
    for (const o of mine) mem.seen[String(o.id)] = { kind: o.kind, tac: o.tac.toString(), priceE18: o.priceE18.toString() };
    mem.closed = mem.closed.slice(0, CLOSED_KEEP); mem.cancelled = mem.cancelled.slice(-40);
    all[me] = mem; ls.set(KEY, all); L.closed = mem.closed;
  }
  function refresh() {
    if (L.job) return L.job;
    const me = lc(c.account());
    L.job = (async () => {
      try {
        const r = await readTacOrders({ ethCall: (to, data) => c.ethCall(to, data), window: WINDOW, chunk: 200, maker: me });
        const mine = me ? r.rows.filter((o) => lc(o.maker) === me) : [];
        await Promise.all(mine.slice(0, 12).map(async (o) => { o.filled = filledBps(await readInitial({ ethCall: (to, data) => c.ethCall(to, data), id: o.id }), o.aB); }));
        if (lc(c.account()) !== me) return;
        for (const o of mine) if (o.filled == null) o.filled = 0;
        L.mine = mine; L.loaded = true; L.failed = false; track(me, mine, Math.max(0, r.total - WINDOW));
      } catch { if (!L.loaded) L.failed = true; }
      finally { L.job = null; c.changed(); }
    })();
    return L.job;
  }

  async function cancel(id) {
    const o = L.mine.find((x) => String(x.id) === String(id)), from = c.account();
    if (!o || !from || L.busy || c.busy()) return;
    L.busy = true; c.setBusy(true); L.cancelling.add(String(o.id)); c.changed();
    try {
      const built = buildCancel({ id: o.id, order: o });
      c.say('Checking it first…');
      try { await c.ethCall(built.to, built.data, 'latest', { from }); }
      catch { throw new Error('This order can no longer be cancelled. It may already be filled. Refreshing.'); }
      c.say(`${expired(o) ? 'Reclaim' : 'Cancel'}: confirm in your wallet. The unfilled ${o.kind === 'sell' ? 'TAC' : 'ETH'} comes back to you.`);
      const hash = await c.wallet.sendTx({ to: built.to, data: built.data, from });
      c.say(`Sent ${c.txLink(hash)}. Waiting for it to land…`);
      const rc = await c.wallet.receipt(hash);
      if (rc.status !== '0x1') throw new Error('The cancel failed. The order may have just been filled.');
      const all = ledger(), me = lc(from), mem = all[me] || { seen: {}, cancelled: [], closed: [] };
      mem.cancelled.push(String(o.id)); all[me] = mem; ls.set(KEY, all);
      c.say(`<span class="ok">Order cancelled.</span> Your ${o.kind === 'sell' ? 'TAC' : 'ETH'} is back in your wallet · ${c.txLink(hash)}`);
      await Promise.all([c.readBalances(), refresh()]);
    } catch (e) {
      c.say(`<span class="err">${c.esc(String(e?.message || e).slice(0, 220))}</span>`);
    } finally { L.busy = false; c.setBusy(false); L.cancelling.delete(String(o.id)); refresh(); c.changed(); }
  }

  // The "Yours" tab's block for these orders.
  function mineHtml() {
    const e = c.esc, acct = c.account();
    if (!acct) return '';
    let h = `<p class="mine-h">Limit orders <span>resting on zSwap’s Swapboard, open to anyone to fill at your price</span></p>`;
    if (!L.loaded) return h + `<p class="note">${L.failed ? 'Could not read your orders. <button type="button" class="linkbtn" data-lim-retry>Try again</button>' : 'Reading your orders…'}</p>`;
    if (!L.mine.length) h += `<p class="note">No open limit orders. Choose Limit on the ticket, set a price, and your order waits here until someone fills it.</p>`;
    else h += `<table class="table trades yours"><thead><tr><th>Order</th><th class="r">TAC</th><th class="r">Price</th><th class="r opt">Ends</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${L.mine.map((o) => {
      const exp = expired(o), pend = L.cancelling.has(String(o.id));
      const note = [o.filled > 0 ? `${(o.filled / 100).toFixed(o.filled < 1000 ? 1 : 0)}% filled` : 'not filled yet', o.partial ? '' : 'taken whole', exp ? 'expired' : ''].filter(Boolean).join(' · ');
      const usd = c.ethUsd() ? `${c.usd(Number(o.priceE18) / 1e18 * c.ethUsd())}` : pxTxt(o.priceE18);
      return `<tr><td>${o.kind === 'sell' ? 'Selling' : 'Bid'}<small>${e(note)}</small></td><td class="r num">${e(c.fmtUnits(o.tac, 18, 2))}</td><td class="r num">${e(usd)}<small>${e(pxTxt(o.priceE18))}</small></td><td class="r opt">${o.expiry > 0n ? e(span(Number(o.expiry) - nowS())) : ''}</td><td class="go"><button type="button" class="fillbtn" data-lim-cancel="${e(String(o.id))}"${pend || L.busy ? ' disabled' : ''}>${pend ? 'Cancelling…' : exp ? 'Reclaim' : 'Cancel'}</button></td></tr>`;
    }).join('')}</tbody></table>`;
    if (L.closed.length) h += `<p class="mine-h">Closed <span>limit orders that left the board</span></p><table class="table trades yours recent"><tbody>${L.closed.map((x) => `<tr><td>${x.kind === 'sell' ? 'Selling' : 'Bid'} <b>${e(c.fmtUnits(BigInt(x.tac), 18, 2))}</b> TAC at ${e(pxTxt(BigInt(x.priceE18)))}</td><td class="r">${x.how === 'cancelled' ? 'Cancelled by you' : 'Filled, or cancelled elsewhere'}</td></tr>`).join('')}</tbody></table>`;
    return h;
  }
  const count = () => L.mine.length + L.closed.length;

  // ── events ─────────────────────────────────────────────────────────────────
  host.addEventListener('click', (e) => {
    const px = e.target.closest('[data-p]'), ex = e.target.closest('[data-exp]'), un = e.target.closest('[data-unit]');
    if (px) { setP(BigInt(px.dataset.p)); L.touched = true; L.ack = false; c.changed(); }
    else if (un) { if (L.unit !== un.dataset.unit) { L.unit = un.dataset.unit; savePref(); setP(L.p); c.changed(); } }
    else if (ex) { L.exp = ex.dataset.exp; savePref(); c.changed(); }
  });
  host.addEventListener('change', (e) => {
    if (e.target.id === 'lim-ack') { L.ack = e.target.checked; c.changed(); }
    else if (e.target.id === 'lim-part') { L.partial = e.target.checked; savePref(); c.changed(); }
  });
  pxIn.addEventListener('input', () => { setText(pxIn.value); L.touched = true; L.ack = false; c.changed(); });
  pxIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') c.go(); });

  return {
    paint, goState, place, refresh, cancel, mineHtml, count,
    resetPrice() { L.p = null; L.px = ''; L.touched = false; L.ack = false; pxIn.value = ''; },
    get busy() { return L.busy; },
  };
}
