// The fast bridge turned round: private TAC sent for TAC on Bitcoin, from a provider that holds it there. The same card as the way in (ui.js), which the page turns to
// with the flip between its two fields. What is not DOM is passed in, so its logic runs without a wallet.
//
//   const rv = mountReverse({ root, costs, keyS, open, providers, signIn, hasOpen, face })
//   root        the element the card draws in
//   costs       an element for the price at each size, or none
//   keyS        the key session (trade/key.js)
//   open()      -> { available(), quote({ provider, units }), start({ provider, quote }), records(), run({ onChange }) } for the open key (fast/wire.js openReverse)
//   providers() -> the list discoverProviders gives; the ones with `reverse` terms are the ones that sell this way
//   hasOpen(pub)  whether this browser holds a send of that key's that is not over: it is tended as soon as the key is open, whether or not the card is shown
//   -> { show(on), warm(), busy(), refresh() }: show tells it that the page has turned to it, warm that it is about to; busy is true while a send is not over, so the page
//      can say so before it is closed

import { DEC, ONE, esc, fmtTac, parseTac } from './fmt.js';
import { fromField, toField, flip, fit, say as show, share, feeLine, range, tagOf, quickSizes, quickButtons, costTable, costsHtml } from './parts.js';

const SCAN = 'https://mempool.space/tx/';
// a send takes a Bitcoin confirmation or more before the TAC is locked, as many as the provider's lock needs for the amount (a bigger one waits longer)
const confsFor = (units) => (units >= 10_000n * ONE ? 3 : units >= 1_000n * ONE ? 2 : 1);
const cost = (t, units) => t.flatFee + (units * BigInt(t.feeBps)) / 10000n;
const room = (t) => (t.available != null && t.available < t.maxAmount ? t.available : t.maxAmount);
const plain = (units) => (units / ONE).toString() + (units % ONE ? '.' + (units % ONE).toString().padStart(DEC, '0').replace(/0+$/, '') : '');

export function mountReverse({ root, costs = null, keyS, open, providers, signIn = () => {}, hasOpen = () => false, face = () => '', quoteDelayMs = 350, refreshMs = 60000, tendMs = 15000, hedgeMs = 4000, askMs = 20000, coolMs = 120000, againMs = 30000 }) {
  const doc = root.ownerDocument;
  const S = { on: false, read: false, sess: null, pub: null, bal: null, list: [], recs: [], quote: null, loading: false, busy: false, seq: 0, timer: 0, stop: null, qtimer: 0, quoting: false, bad: new Map() };

  root.innerHTML = `
    <p class="fx-sum" id="rv-lp" aria-live="polite"></p>
    ${fromField({ id: 'rv-amt', where: 'priv', label: 'Private TAC to send', quick: 'rv-quick', foot: '<span class="who"><span class="num" id="rv-bal"></span><button class="fx-max" id="rv-max" type="button" hidden>Max</button></span>' })}
    ${flip('Bring TAC from Bitcoin instead')}
    ${toField({ id: 'rv-big', of: 'rv-amt', where: 'btc' })}
    <div class="fx-rc" id="rv-recv" hidden></div>
    <p class="status" id="rv-quote" role="status" aria-live="polite"></p>
    <button class="btn" id="rv-go" type="button">Sign in</button>
    <a class="btn" id="rv-slow" href="/#/tac/bridge" hidden>Use the regular bridge</a>
    <p class="status" id="rv-st" role="status" aria-live="polite"></p>
    <p class="alt" id="rv-alt">In no hurry? The <a href="/#/tac/bridge">regular bridge</a> has no provider fee and takes a few hours.</p>
    <details class="fx-how"><summary>How it works</summary>
      <p class="note">A provider locks its TAC on Bitcoin for you first. Only then is your private TAC locked, and the two change hands.</p>
      <p class="note">Keep this page open until it says Done. If you have to close it, open it again within a few hours: your Bitcoin has to be taken before the provider’s timelock ends.</p>
      <p class="note">You get TAC as the provider holds it on Bitcoin. Some of it cannot be bridged back to Ethereum later; it trades on Bitcoin all the same.</p>
    </details>
    <div class="rows" id="rv-list" hidden></div>`;
  const $ = (id) => doc.getElementById(id);
  const say = (id, text, bad = false) => { const el = $(id); el.textContent = text; el.className = `status${bad ? ' err' : ''}`; };
  const note = (text, bad = false) => say('rv-st', text, bad);
  const reverse = () => (S.list || []).filter((p) => p.reverse);
  const ended = (r) => !!r.ended;

  // what is wrong with an amount before anyone is asked for a quote
  function problem(units) {
    if (units == null) return $('rv-amt').value.trim() ? 'That is not an amount.' : '';
    if (S.bal != null && units > S.bal) return `That is more than the ${fmtTac(S.bal)} private TAC you can send now.`;
    return '';
  }
  const options = (units) => reverse().filter((p) => units >= p.reverse.minAmount && units <= room(p.reverse)).sort((a, b) => { const x = cost(a.reverse, units), y = cost(b.reverse, units); return x < y ? -1 : x > y ? 1 : 0; });
  function noRoom(units) {
    const all = reverse();
    if (!all.length) return '';      // (said over the card, with the way on as its press)
    const least = all.reduce((m, p) => (p.reverse.minAmount < m ? p.reverse.minAmount : m), all[0].reverse.minAmount), most = all.reduce((m, p) => (room(p.reverse) > m ? room(p.reverse) : m), 0n);
    if (units < least) return `The least a provider takes is ${fmtTac(least)} TAC.`;
    if (units > most) return most > 0n ? `The most a provider can take now is ${fmtTac(most)} TAC.` : 'The providers have no TAC on Bitcoin to sell right now.';
    return 'No provider can take that amount now.';
  }

  // the receipt: of the quote, or before a key opens of what the cheapest provider that takes the amount lists
  function receipt(p, fee, units, arrives, sure) {
    const n = confsFor(arrives);
    return `<div class="kv"><span>Fee</span><b class="num">${esc(fmtTac(fee))} TAC<small>${esc(share(fee, units))} of it</small></b></div>
      <div class="kv"><span>Time</span><b class="num">${10 * n + 10} to ${10 * n + 25} minutes<small>${n} Bitcoin confirmation${n === 1 ? '' : 's'}, then the pool</small></b></div>
      <div class="kv"><span>Provider</span><b>${face(p.id)}${esc(p.name)}${tagOf(p) ? `<small class="num">${esc(tagOf(p))}</small>` : ''}</b></div>${sure ? '' : `
      <p class="note">An estimate. Signed in, the provider quotes it.</p>`}`;
  }
  function paintQuote(units) {
    const recv = $('rv-recv'), q = S.quote, opts = !keyS.unlocked && units != null ? options(units) : [], est = opts.length ? { p: opts[0], fee: cost(opts[0].reverse, units) } : null;
    const html = q ? receipt(q.p, q.q.fee, q.q.evmAmount, q.q.btcValue, true) : est && est.fee < units ? receipt(est.p, est.fee, units, units - est.fee, false) : '';
    show($('rv-big'), q ? q.q.btcValue : html ? units - est.fee : null);
    recv.hidden = !html;
    if (recv.dataset.html !== html) { recv.dataset.html = html; recv.innerHTML = html; }
  }

  function paintList() {
    const list = $('rv-list'), recs = S.recs || [];
    list.hidden = !recs.length;
    list.innerHTML = recs.length ? `<div class="rows-h"><span>Your sends</span>${recs.some((r) => !ended(r)) ? '<span class="fx-keep">Keep this page open until it is done</span>' : ''}</div>${recs.map((r) => `<div class="fx-rec rv-swap" data-id="${esc(r.id)}">
        <div class="kv"><b>${esc(r.title)}</b><span class="num">${esc(fmtTac(r.amount || '0'))} TAC → ${esc(fmtTac(r.receive || '0'))} on Bitcoin</span></div>
        <p class="note">${esc(r.provider || '')}${r.provider && r.detail ? ' · ' : ''}${esc(r.detail || '')}${r.error && !r.ended ? ` (${esc(String(r.error).slice(0, 120))})` : ''}${r.lockTxid ? ` <a href="${SCAN}${esc(r.lockTxid)}" target="_blank" rel="noopener noreferrer">Provider's lock ↗</a>` : ''}${r.takeTxid ? ` <a href="${SCAN}${esc(r.takeTxid)}" target="_blank" rel="noopener noreferrer">Your Bitcoin ↗</a>` : ''}</p>
      </div>`).join('')}` : '';
  }

  // who sells this way, and the price at each size
  const asTerms = () => reverse().map((p) => ({ id: p.id, name: p.name, terms: p.reverse }));
  function paintSellers() {
    const ps = reverse(), e = $('rv-lp');
    const open = ps.filter((p) => room(p.reverse) >= p.reverse.minAmount && room(p.reverse) > 0n), from = open.length ? open : ps;
    const best = from.length ? from.reduce((a, b) => (b.reverse.feeBps < a.reverse.feeBps ? b : a)) : null;
    const least = from.reduce((m, p) => (m == null || p.reverse.minAmount < m ? p.reverse.minAmount : m), null), most = open.reduce((m, p) => (room(p.reverse) > m ? room(p.reverse) : m), 0n);
    const html = !S.read ? 'Reading the providers…' : !best ? 'No provider is sending TAC to Bitcoin right now. The regular bridge does, with no provider fee, in a few hours.'
      : `<b>${ps.length > 1 ? `${ps.length} providers online` : esc(best.name)}</b><span>${from.length > 1 ? 'cheapest ' : ''}${esc(feeLine(best.reverse))} fee</span><span>${most > 0n ? `${esc(range(least, most))} now` : 'full right now'}</span>`;
    if (e.dataset.html !== html) { e.dataset.html = html; e.innerHTML = html; }
    if (!costs) return;
    costs.hidden = !ps.length;
    const table = ps.length ? costsHtml(costTable(asTerms())) : '';
    if (costs.dataset.html !== table) { costs.dataset.html = table; costs.innerHTML = table; }
  }

  function paint() {
    const units = parseTac($('rv-amt').value), go = $('rv-go'), locked = !keyS.unlocked, none = S.read && !reverse().length;
    fit($('rv-amt'), $('rv-amt').value || '0');
    $('rv-bal').textContent = locked ? '' : S.bal == null ? (S.loading ? 'Reading your private balance…' : '') : `${fmtTac(S.bal)} TAC private`;
    $('rv-max').hidden = locked || !(S.bal > 0n) || none;
    const quick = quickButtons(quickSizes(asTerms(), locked ? null : S.bal)), row = $('rv-quick');
    if (row.dataset.html !== quick) { row.dataset.html = quick; row.innerHTML = quick; }
    for (const b of row.children) b.setAttribute('aria-pressed', String(units != null && b.dataset.size === String(units)));
    if (locked) { const bad = units == null ? ($('rv-amt').value.trim() ? 'That is not an amount.' : '') : S.read && !options(units).length ? noRoom(units) : ''; say('rv-quote', bad, !!bad); }
    paintQuote(units);
    go.textContent = S.busy ? 'Working…' : locked ? ($('rv-recv').hidden ? 'Sign in' : 'Sign in to send') : S.sure ? 'Press again to send' : 'Send to Bitcoin';
    go.disabled = S.busy || (!locked && (!S.sess || !S.quote || units == null || S.quoting));
    // with no one to sell, the press is the other way there
    go.hidden = none && !S.busy; $('rv-slow').hidden = !go.hidden; $('rv-alt').hidden = none;
    paintSellers(); paintList();
  }

  async function refresh() {
    if (!S.sess) return;
    // the balance and the provider list are read together: neither waits for the other
    await Promise.all([
      (async () => { try { const sess = S.sess, bal = await sess.available(); if (S.sess === sess) S.bal = bal; } catch (e) { note(String((e && e.message) || e).slice(0, 160), true); } })(),
      readSellers(),
    ]);
    paint();
  }
  // Who sells this way now. Read as the page draws, so the card is ready when it turns; again when it turns, as an amount is typed, and on a beat while no one does. (The page
  // keeps one reading of the providers for a few seconds, app.js: asking again is not reading again.) A reading that fails leaves the list as it was.
  async function readSellers() { try { S.list = await providers(); } catch { /* as it was */ } S.read = true; paint(); }

  // the key's session is opened when the card is on the page, and when a send of this key is not over: it has to be seen to its end, whatever the page shows
  const wanted = () => keyS.unlocked && (S.on || hasOpen(keyS.key.pubHex));
  async function load() {
    if (S.sess || S.loading || !keyS.unlocked) return;
    const pub = keyS.key.pubHex;
    let failed = false;
    S.loading = true; paint();
    try {
      const sess = await open();
      if (!keyS.unlocked || keyS.key.pubHex !== pub) return;
      S.sess = sess; S.pub = pub;
      S.stop = sess.run({ everyMs: tendMs, onChange: (recs) => { S.recs = recs; paintList(); refreshSoon(); } });
      await refresh();
      clearInterval(S.timer);
      S.timer = setInterval(refresh, refreshMs);
      if ($('rv-amt').value.trim()) requoteSoon();      // an amount typed before the key opened is quoted now
    } catch (e) { S.sess = null; failed = true; note(String((e && e.message) || e).slice(0, 160), true); } finally {
      S.loading = false; paint();
      if (keyS.unlocked && !S.sess && wanted() && (!failed || keyS.key.pubHex !== pub)) load();      // the key was changed, or locked and opened again, while it was read
    }
  }
  // the balance moves as a swap goes on; read it again a moment after the swaps change
  let soon = 0;
  const refreshSoon = () => { clearTimeout(soon); soon = setTimeout(refresh, 2000); };

  async function requote() {
    const my = ++S.seq, units = parseTac($('rv-amt').value);
    S.quote = null; S.sure = null; say('rv-quote', ''); S.quoting = false;
    if (!S.sess) { paint(); return; }
    const bad = problem(units);
    if (bad) { say('rv-quote', bad, true); paint(); return; }
    if (units == null) { paint(); return; }
    const opts = options(units);
    if (!opts.length) { say('rv-quote', noRoom(units), true); paint(); return; }
    // a provider that failed to quote a moment ago goes to the back (the order by cost is kept otherwise)
    const cool = (p) => Date.now() - (S.bad.get(p.id) || 0) < coolMs;
    const order = [...opts.filter((p) => !cool(p)), ...opts.filter(cool)].slice(0, 3);
    S.quoting = true; say('rv-quote', `Asking ${order[0].name}…`); paint();
    const got = await firstQuote(order, units, () => my !== S.seq);
    if (my !== S.seq) return;
    S.quoting = false;
    if (got.q) { S.quote = { p: got.p, q: got.q }; say('rv-quote', got.q.highFee ? 'That fee is high.' : '', !!got.q.highFee); } else say('rv-quote', got.error ? `${String((got.error && got.error.message) || got.error).slice(0, 160)}` : 'No provider gave a quote.', true);
    paint();
  }
  // The cheapest provider is asked first. If it has not answered within `hedgeMs` the next is asked as well (and the next after that), and one that fails is
  // followed by the next at once; the first good quote wins. A dead provider so costs a few seconds, not its whole timeout, and in the usual case only one is asked.
  function firstQuote(list, units, stale) {
    return new Promise((resolve) => {
      let next = 0, live = 0, last = null, done = false, hedge = 0;
      const end = (v) => { done = true; clearTimeout(hedge); resolve(v); };
      const launch = () => {
        clearTimeout(hedge);
        if (done) return;
        if (stale()) return end({ stale: true });
        if (next >= list.length) { if (!live) end({ error: last }); return; }
        const p = list[next++];
        live++;
        if (next < list.length) hedge = setTimeout(launch, hedgeMs);
        let t;
        const late = new Promise((_, no) => { t = setTimeout(() => no(new Error(`${p.name} did not answer in time`)), askMs); });
        Promise.race([S.sess.quote({ provider: p, units }), late]).finally(() => clearTimeout(t)).then(
          (q) => { S.bad.delete(p.id); if (!done) end({ p, q }); },
          (e) => { S.bad.set(p.id, Date.now()); last = e; live--; launch(); },
        );
      };
      launch();
    });
  }
  const requoteSoon = () => { clearTimeout(S.qtimer); S.quote = null; S.sure = null; say('rv-quote', ''); paint(); S.qtimer = setTimeout(requote, quoteDelayMs); };

  async function go() {
    if (!keyS.unlocked) { signIn(); return; }
    const q = S.quote;
    if (!S.sess || S.busy || !q) return;
    // the first press says what is sent, what arrives and what the provider keeps; the same press again, within three minutes, sends it
    const key = `${q.p.id}|${q.q.id}`;
    if (!(S.sure && S.sure.key === key && Date.now() - S.sure.at < 180e3)) {
      S.sure = { key, at: Date.now() };
      const pct = Number((q.q.fee * 10000n) / q.q.evmAmount) / 100;
      note(`${q.q.highFee ? `High fee: ${q.p.name} keeps ${fmtTac(q.q.fee)} TAC (${pct}%). ` : ''}This sends ${fmtTac(q.q.evmAmount)} private TAC once ${q.p.name}'s Bitcoin lock has confirmed, for ${fmtTac(q.q.btcValue)} TAC on Bitcoin. Press again to send.`, !!q.q.highFee);
      paint();
      return;
    }
    S.sure = null;
    S.busy = true; note('Asking the provider to lock its Bitcoin…'); paint();
    try {
      await S.sess.start({ provider: q.p, quote: q.q });
      $('rv-amt').value = ''; S.quote = null; say('rv-quote', '');
      note('Started. The provider is locking its Bitcoin. Keep this page open until it says Done.');
      try { S.recs = await S.sess.records(); } catch { /* the next pass */ }
    } catch (e) { note(String((e && e.message) || e).slice(0, 200), true); } finally { S.busy = false; paint(); refreshSoon(); }
  }

  $('rv-amt').addEventListener('input', () => { note(''); S.sure = null; requoteSoon(); if (!S.sess) readSellers(); });
  $('rv-go').addEventListener('click', go);
  // a size pressed, under the field or in the table, and Max: what is held, or the most a provider takes when that is less
  const put = (units) => { $('rv-amt').value = plain(units); $('rv-amt').dispatchEvent(new (doc.defaultView.Event)('input', { bubbles: true })); };
  const size = (e) => { const b = e.target.closest('[data-size]'); if (b) put(BigInt(b.dataset.size)); };
  root.addEventListener('click', size);
  if (costs) costs.addEventListener('click', size);
  $('rv-max').addEventListener('click', () => { const most = reverse().reduce((m, p) => (room(p.reverse) > m ? room(p.reverse) : m), 0n); if (S.bal > 0n) put(most > 0n && most < S.bal ? most : S.bal); });
  keyS.onChange(() => {
    if (!keyS.unlocked || (S.pub && keyS.key.pubHex !== S.pub)) {
      clearInterval(S.timer); if (S.stop) S.stop(); S.stop = null;
      Object.assign(S, { sess: null, pub: null, bal: null, recs: [], quote: null, busy: false });
      note(''); say('rv-quote', '');
    }
    paint();
    if (wanted() && !S.sess) load();
  });

  readSellers();
  setInterval(() => { if (S.on && !S.sess && S.read && !reverse().length && doc.visibilityState !== 'hidden') readSellers(); }, againMs);
  paint();
  if (wanted()) load();
  const warm = () => { if (keyS.unlocked && !S.sess) load(); };
  return { show: (on) => { S.on = !!on; if (S.on) { warm(); readSellers(); } }, warm, busy: () => (S.recs || []).some((r) => !ended(r)), refresh };
}
