// The Pool view of the swap page's Bitcoin lane (swap/bitcoin.js): the tETH and TAC pool on Bitcoin, named, with what it holds, its price, the share the
// key has in it, a way into a swap, a form that puts both tokens in, one that takes a share out, and the TAC tETH put in here earns (swap/pool-points.js).
// The lane gives this view its tacit.js, its key's balances and its wallet prompts (`ctx`); nothing here builds or signs a transaction: tacit.js does
// (bitcoinPoolAdd, bitcoinPoolRemove, and signBtcPoolClaim for the points).
import { esc, fmtUnits, parseUnits, plain } from '/trade/util.js?cb=9c8b4133';
import { addrView, addrFlat } from '/address-view.js?cb=58dd4914';
import { offMarket, ackFor, pairCost } from '/lp-zap.js?cb=1cc6342a';
import { joined, join, openNow, tacPerTethDay, tacSays, untilSays, readPoolPoints, registerAdds } from '/swap/pool-points.js?cb=4e1e891c';

const TETH = '3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34', TAC = 'f0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b';
const TOKENS = { [TETH]: { sym: 'tETH', icon: 'teth', dec: 8 }, [TAC]: { sym: 'TAC', icon: 'tac', dec: 8 } };
const MEMPOOL = 'https://mempool.space';
const ADDS_KEY = 'tacit-btc-pool-adds-v1', ADDS_KEEP = 5;
// The add form is on for everyone (z, 12-02). ADD_ON = false turns it off again for all; a key can still switch it on for itself with this set to '1'
// in this browser's storage.
export const ADD_FLAG = 'tacit-btc-pool-add-v1';
export const ADD_ON = false;
export const addEnabled = () => { if (ADD_ON) return true; try { return localStorage.getItem(ADD_FLAG) === '1' || localStorage.getItem('tacit-btc-pool-test-v1') === '1'; } catch { return false; } };
// Taking a share out is on for everyone. The indexer pays a remove from the pool as it stands when it settles (as reflection does), so a swap or an add
// that gets in first changes the amounts and never strands the share. REMOVE_ON = false turns it off again for all (a key can still switch it on).
export const REMOVE_FLAG = 'tacit-btc-pool-remove-v1';
export const REMOVE_ON = false;
export const removeEnabled = () => { if (REMOVE_ON) return true; try { return localStorage.getItem(REMOVE_FLAG) === '1' || localStorage.getItem('tacit-btc-pool-test-v1') === '1'; } catch { return false; } };
const PAUSED = 'Adding is paused while the pool’s records are checked. Nothing was sent.';
const elapsed = (t) => { const x = Math.floor((Date.now() - t) / 1000); return x < 60 ? `${x} s` : `${Math.floor(x / 60)} min ${x % 60} s`; };

const tidy = (s) => s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const fmt = (v, aid, max = 8) => tidy(fmtUnits(v, TOKENS[aid].dec, max));
const sym = (aid) => TOKENS[aid].sym;

// ── the arithmetic (the pool's own: the share an add mints is floor(min(a·S/Ra, b·S/Rb)), and the pool refuses an add that declares any other) ──
const ceilDiv = (n, d) => (n + d - 1n) / d;
export const sharesFor = (da, db, ra, rb, supply) => { const a = (da * supply) / ra, b = (db * supply) / rb; return a < b ? a : b; };
// What it takes to put in `amount` of one side (`side` 'a' or 'b'): the other side at the pool's price, rounded up so the share is the one the amount buys
export function addPlan({ ra, rb, supply, side, amount }) {
  if (!(ra > 0n && rb > 0n && supply > 0n) || !(amount > 0n)) return null;
  const da = side === 'a' ? amount : ceilDiv(amount * ra, rb), db = side === 'a' ? ceilDiv(amount * rb, ra) : amount;
  const shares = sharesFor(da, db, ra, rb, supply);
  return { da, db, shares, total: supply + shares, bps: shares > 0n ? Number((shares * 10000n) / (supply + shares)) : 0 };
}
// The most that both balances can put in, as a plan: whichever side runs out first sets it
export function addMax({ ra, rb, supply, ba, bb }) {
  if (!(ba > 0n && bb > 0n) || !(ra > 0n && rb > 0n)) return null;
  let a = (bb * ra) / rb; if (a > ba) a = ba;
  for (let i = 0; i < 4 && a > 0n; i++, a--) { const p = addPlan({ ra, rb, supply, side: 'a', amount: a }); if (p && p.da <= ba && p.db <= bb) return p; }
  return null;
}
// A share as a percentage: two decimals, never a rounded-up 0.00
export const pctText = (bps) => (bps <= 0 ? '0%' : bps < 1 ? '<0.01%' : `${(bps / 100).toFixed(bps < 100 ? 2 : 1)}%`);
export const inPool = (shares, supply) => (supply > 0n ? Number((shares * 10000n) / supply) : 0);
const usd = (x) => (x >= 1000 ? `$${Math.round(x).toLocaleString('en-US')}` : x >= 0.01 ? `$${x.toFixed(2)}` : '<$0.01');
// The pool against the market (`ratio`: its TAC per tETH over the market's TAC per ETH): what it is said as, or '' while it is close
export function offSay(ratio) {
  const off = offMarket(ratio);
  if (!off) return '';
  const pct = Math.round(off.gap * 100);
  return off.dear
    ? `This pool is priced away from the market: tETH is ${pct}% dearer here than on the market, so TAC buys less tETH than it would elsewhere.`
    : `This pool is priced far from the market: it gives ${pct}% less TAC for tETH than the market does. Swapping tETH for TAC here loses that much.`;
}
// What an add has to be accepted with: { kind: 'box' | 'type' | null, n, text }. `ratio` null: the market is not known.
export function addAccept(ratio, tried) {
  if (ratio == null) return tried ? { kind: 'box', n: null, text: 'The market price could not be read. I have compared this pool’s price with the market myself.' } : { kind: null, wait: true };
  const cost = pairCost(ratio), kind = ackFor(cost, offMarket(ratio)), n = Math.round(cost);
  if (!kind) return { kind: null };
  const why = `Adding at this price, you lose about ${n}% of what you put in once traders bring it back to the market.`;
  return kind === 'type' ? { kind, n, text: `${why} Type ${n} to add anyway.` } : { kind, n, text: `${why} I accept that.` };
}

function loadAdds() {
  try {
    return (JSON.parse(localStorage.getItem(ADDS_KEY) || '[]') || []).filter((s) => /^[0-9a-f]{64}$/.test(s?.txid) && /^\d+$/.test(String(s.da)) && /^\d+$/.test(String(s.db)) && Number.isFinite(s.at))
      .map((s) => ({ ...s, kind: s.kind === 'remove' ? 'remove' : 'add' })).slice(0, ADDS_KEEP);
  } catch { return []; }
}
const saveAdds = (xs) => { try { localStorage.setItem(ADDS_KEY, JSON.stringify(xs.slice(0, ADDS_KEEP))); } catch { /* storage is a convenience */ } };
const ageText = (t) => { const m = Math.floor((Date.now() - t) / 60e3); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`; };

// `ctx`: T() the tacit.js module (or null), unlocked(), unlock(), fund(), bal(aid) (BigInt or undefined), sats() (number or null), notes() (the bridged notes at
// the Taproot address), refresh() (the lane reads the key again), say(text) (the lane's line), price(px) (the lane's price text), swap() (to the Swap view), swapOpen() (false while swaps are on hold)
export function makePoolView({ host, ctx }) {
  const P = { pool: null, noPool: false, pos: null, amt: { a: '', b: '' }, last: 'a', need: null, adds: loadAdds(), busy: false, line: '', cls: '', open: false, readAt: 0, posAt: 0, loading: null,
    check: null, checked: '', pick: 'all', rneed: null, rate: null, rbusy: false, rarm: '', rline: '', rcls: '', ack: false, typed: '', more: {},
    pts: null, joining: false, jline: '' };
  const tried = new Set();            // adds sent to the points service in this sitting
  let timer = 0, poll = 0;
  const $ = (id) => host.querySelector(`#${id}`);
  const T = () => ctx.T();

  host.insertAdjacentHTML('beforeend', `
    <div class="pool" id="b-pool" hidden>
      <div class="fh pl-h"><span class="pl-t"><svg class="tk" aria-hidden="true"><use href="#tk-teth"/></svg><svg class="tk pl-2" aria-hidden="true"><use href="#tk-tac"/></svg>tETH / TAC</span><span class="where"><svg class="tk xs" aria-hidden="true"><use href="#c-btc"/></svg>Bitcoin</span></div>
      <dl class="pl-top" id="pl-stats"></dl>
      <p class="note pl-n" id="pl-line"></p>
      <p class="note warn" id="pl-mkt" hidden></p>
      <div class="pl-pos" id="pl-pos" hidden></div>
      <div class="brd" id="pl-brd" hidden></div>
      <div class="pl-earn" id="pl-earn" hidden></div>
      <div class="pl-a" id="pl-addbox">
        <div class="lbl sep"><span>Add liquidity</span></div>
        <p class="note pl-an">Put in both tokens at the pool’s price and get a share of the pool, and of its swap fees.</p>
        <details class="pl-more"><summary>If the price moves first</summary><p class="note">If a swap settles before your add, the price moves and the pool returns both tokens to your Taproot address. Move them back from your Bitcoin wallet’s Notes.</p></details>
        <div class="f" id="pl-fa"><div class="fh"><span id="pl-la"></span><span id="pl-ba" class="num"></span></div><div class="fm"><input class="amt" id="pl-amt-a" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="tETH to put in"><span class="coin" id="pl-ca"></span></div></div>
        <div class="mid"></div>
        <div class="f" id="pl-fb"><div class="fh"><span id="pl-lb"></span><span id="pl-bb" class="num"></span></div><div class="fm"><input class="amt" id="pl-amt-b" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="TAC to put in"><span class="coin" id="pl-cb"></span></div><div class="ff"><span></span><span class="quick" id="pl-quick"></span></div></div>
        <div id="pl-rcpt" hidden></div>
        <div class="act"><div class="ack" id="pl-ack" hidden><label id="pl-ackl"><input type="checkbox" id="pl-ackbox"> <span id="pl-acktext"></span></label><label id="pl-typel" hidden><span id="pl-typetext"></span><input id="pl-acktype" inputmode="numeric" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" aria-label="Type the percentage to accept"></label></div><button class="go" id="pl-go" type="button" disabled>Open your Tacit wallet</button><p class="q" id="pl-q" role="status"></p></div>
      </div>
      <div class="snt" id="pl-sent" hidden></div>
      <p class="note warn" id="pl-paused" hidden></p>
      <p class="note" id="pl-off" hidden>Adding liquidity is paused for maintenance.</p>
      <div class="pl-go" id="pl-toswap"><button class="link" type="button" data-view="swap">Swap in this pool →</button></div>
    </div>`);

  // compact name and figure rows; the rest of a form behind a disclosure that stays as the reader left it across repaints
  const kv = (rows) => `<dl class="pl-kv">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v && v.html != null ? v.html : esc(v)}</dd></div>`).join('')}</dl>`;
  const more = (id, label, body) => `<details class="pl-more" data-more="${id}"${P.more[id] ? ' open' : ''}><summary>${esc(label)}</summary>${body}</details>`;
  host.addEventListener('toggle', (e) => { const id = e.target?.dataset?.more; if (id) P.more[id] = e.target.open; }, true);
  const say = (h, cls = '') => { P.line = h; P.cls = cls; const q = $('pl-q'); q.className = `q${cls ? ` ${cls}` : ''}`; q.innerHTML = h; };
  const poolOf = () => (P.pool ? { ra: P.pool.assetA === TETH ? P.pool.reserveA : P.pool.reserveB, rb: P.pool.assetA === TETH ? P.pool.reserveB : P.pool.reserveA } : null);
  // the plan for what is typed, in tETH and TAC (the pool's own order is mapped when it is sent)
  function plan() {
    const p = poolOf(); if (!p || !P.pool) return null;
    const side = P.last, v = parseUnits(P.amt[side], 8);
    if (!v || v <= 0n) return null;
    const r = addPlan({ ra: p.ra, rb: p.rb, supply: P.pool.supply, side, amount: v });
    return r;
  }

  async function read() {
    if (!T()) return;
    if (P.loading) return P.loading;
    P.loading = (async () => {
      try {
        const p = await T().bitcoinPoolRead({ assetA: TETH, assetB: TAC });
        P.pool = p; P.noPool = !p; P.readAt = Date.now();
        if (p) checkPool(p);
      } catch { /* the lane's own pool read says if the page cannot reach the worker */ }
      finally { P.loading = null; }
      paint();
    })();
    return P.loading;
  }
  async function readPos() {
    if (!T() || !ctx.unlocked() || Date.now() - P.posAt < 20e3) return;
    P.posAt = Date.now();
    try { P.pos = (await T().bitcoinPoolPositions()).find((x) => P.pool && x.poolId === P.pool.poolId) || null; } catch { P.posAt = 0; }
    paint();
    registerMine();
  }

  // ── TAC for the tETH put in (swap/pool-points.js): one join, then this browser's adds and the share notes the key holds are sent once each ──
  const pubNow = () => { try { return ctx.unlocked() && T() ? T().wallet.pubHex() : null; } catch { return null; } };
  async function readPts(force = false) {
    const pub = pubNow(), v = await readPoolPoints(pub ? joined(pub) : null, { force });
    if (v) { P.pts = v; paint(); }
  }
  const myAdds = () => [...new Set([...(P.pos?.notes || []).filter((n) => n.vout === 0).map((n) => n.txid),
    ...P.adds.filter((s) => s.kind === 'add' && s.state !== 'passed' && s.state !== 'refunded').map((s) => s.txid)])];
  async function registerMine() {
    const pub = pubNow();
    if (!pub || !joined(pub)) return;
    if (!P.pts) await readPts();
    if (!openNow(P.pts)) return;
    const todo = myAdds().filter((t) => !tried.has(t));
    if (!todo.length) return;
    todo.forEach((t) => tried.add(t));
    try {
      const j = await registerAdds({ pub, txids: todo, sign: (c) => T().signBtcPoolClaim(c) });
      if (!j) return;
      for (const x of j.rejected) if (x.why === 'unread' || x.why === 'full') tried.delete(x.txid);
      P.jline = '';
      await readPts(true);
    } catch (e) { todo.forEach((t) => tried.delete(t)); P.jline = esc(e?.message || e); paint(); }
  }
  async function joinPts() {
    if (P.joining) return;
    P.joining = true; P.jline = ''; paint();
    try {
      if (!ctx.unlocked()) await ctx.unlock();
      if (!ctx.unlocked()) return;
      join(T().wallet.pubHex(), await T().keyAccountAddress());
      tried.clear();
      await registerMine();
      await readPts(true);
    } catch (e) { P.jline = esc(e?.message || e); }
    finally { P.joining = false; paint(); }
  }
  function paintEarn() {
    const v = P.pts, box = $('pl-earn'), r = openNow(v) ? tacPerTethDay(v) : null;
    let html = '';
    const pub = pubNow(), me = pub && joined(pub), a = me && v?.account?.address === me ? v.account : null;
    if (r != null && (addEnabled() || myAdds().length || a?.units || a?.pending)) {
      const what = `tETH you put in earns about <b class="num">${tacSays(r)} TAC</b> a day per tETH while it stays in, until ${esc(untilSays(v))}.`;
      const now = a?.pending ? ' Your newest add starts once the pool takes it.' : a?.units ? ` Earning on ${fmt(BigInt(a.units) * 100000n, TETH)} tETH.` : ' You have joined: what you add counts from the next day.';
      html = me
        ? `<div class="lbl sep"><span>${a?.units ? 'Earning TAC' : 'Earn TAC'}</span></div><p class="note">${what}${now} <a href="/#points">Points →</a></p>`
        : `<div class="lbl sep"><span>Earn TAC</span></div><p class="note">${what} <button class="link" type="button" data-pjoin${P.joining ? ' disabled' : ''}>${P.joining ? 'Joining…' : 'Join'}</button></p>`;
      if (P.jline) html += `<p class="q err" role="status">${P.jline}</p>`;
    }
    box.hidden = !html;
    if (box.__h !== html) { box.__h = html; box.innerHTML = html; }
  }
  const rateText = () => `${Number(P.rate).toLocaleString('en-US', { maximumFractionDigits: 2 })} sat/vB, the next-block rate`;
  async function readNeed() {
    try { P.rate = await T().bitcoinPoolFeeRate(); } catch { P.rate = null; }
    try { P.need = await T().bitcoinPoolFundsNeeded(); } catch { /* the gate falls back to the swap's figure */ }
    try { P.rneed = await T().bitcoinPoolRemoveFundsNeeded(); } catch { }
    paint();
  }
  // The pool's recorded reserves against a replay of its Bitcoin transactions, once per set of reserves: where they differ, nothing is offered in or out.
  async function checkPool(p) {
    const key = `${p.reserveA}:${p.reserveB}:${p.supply}`;
    if (P.checked === key) return;
    P.checked = key;
    try { P.check = await T().bitcoinPoolCheck(p.poolId); } catch { P.checked = ''; }
    paint();
  }
  const paused = () => P.check?.ok === false;
  // an add of this browser's that has not landed: what it did not use is on its way back to the Bitcoin address, so a balance read now is short
  const waitingAdd = () => P.adds.find((s) => s.kind !== 'remove' && s.state !== 'added' && s.state !== 'passed' && s.state !== 'refunded' && Date.now() - s.at < 24 * 3600e3);

  // the market (from the card), and the pool's price for tETH over it
  const mkt = () => ctx.market?.() || null;
  const ratio = () => { const m = mkt(), p = poolOf(); return m && p && p.ra > 0n ? Number(p.rb) / Number(p.ra) / m.perEth : null; };
  const accept = () => addAccept(ratio(), ctx.marketTried?.());
  const accepted = (a) => !a.kind || (a.kind === 'type' ? P.typed.trim() === String(a.n) : P.ack);

  // what the add can do now, as the button says it
  function gate() {
    const pl = plan(), ba = ctx.bal(TETH), bb = ctx.bal(TAC);
    if (P.busy) return { label: 'Adding…', off: true };
    if (paused()) return { label: 'Adding is paused', off: true };
    if (!T() || !P.pool && !P.noPool) return { label: 'Loading…', off: true };
    if (P.noPool) return { label: 'No pool yet', off: true };
    if (!ctx.unlocked()) return { label: 'Open your Tacit wallet', act: 'unlock' };
    const need = (aid) => ctx.notes().find((n) => n.aid === aid && n.amount != null && n.confirmed);
    const short = [TETH, TAC].find((aid) => { const b = ctx.bal(aid); return b != null && (b === 0n || (pl && (aid === TETH ? pl.da : pl.db) > b)) && need(aid); });
    if (short) return { label: `Move your bridged ${sym(short)} first`, act: 'move', aid: short };
    const coming = [TETH, TAC].some((aid) => ctx.notes().some((n) => n.aid === aid && !n.confirmed) && ctx.bal(aid) === 0n);
    if (coming) return { label: 'Waiting for your bridged tokens to confirm', off: true };
    if (!P.amt.a && !P.amt.b) return { label: 'Enter an amount', off: true };
    if (!pl) return { label: 'Enter a valid amount', off: true };
    if (pl.shares <= 0n) return { label: 'Too small', off: true };
    const short1 = ba != null && pl.da > ba, short2 = bb != null && pl.db > bb;
    if ((short1 || short2) && waitingAdd()) return { label: 'Waiting for your change', off: true };
    if (short1) return { label: `Not enough tETH on Bitcoin`, off: true };
    if (short2) return { label: `Not enough TAC on Bitcoin`, off: true };
    const sats = ctx.sats(), want = P.need ?? ctx.swapNeed();
    if (sats != null && want != null && sats < want) return { label: 'Add sats for the Bitcoin fees', act: 'fund' };
    if (P.pool.pending > 0) return { label: 'A swap is settling', off: true };
    const a = accept();
    if (a.wait) return { label: 'Reading the market price…', off: true };
    if (!accepted(a)) return { label: 'Add liquidity', off: true };
    return { label: 'Add liquidity', act: 'add' };
  }

  function paint() {
    if (!P.open) return;
    const pool = P.pool, on = addEnabled();
    $('pl-addbox').hidden = !on; $('pl-off').hidden = on || paused(); $('pl-toswap').hidden = ctx.swapOpen?.() === false;
    const stats = $('pl-stats');
    const line = $('pl-line');
    if (!pool) { stats.hidden = !P.noPool; line.hidden = true; stats.innerHTML = P.noPool ? '<div><dt>Pool</dt><dd>None yet</dd><small>for tETH and TAC</small></div>' : ''; $('pl-pos').hidden = true; }
    else {
      const ra = poolOf(), tethR = ra.ra, tacR = ra.rb;
      const px = Number(tacR) / Number(tethR || 1n);                       // TAC per tETH
      stats.hidden = false; line.hidden = false;
      const m = mkt(), tethUsd = m?.ethUsd ?? null, tacUsd = m ? m.ethUsd / m.perEth : null;
      const holds = `${fmt(tethR, TETH)} tETH · ${fmt(tacR, TAC)} TAC`;
      const off = m ? (px / m.perEth - 1) * 100 : null;
      const against = off == null ? (ctx.marketTried?.() ? 'market price could not be read' : 'reading the market…')
        : `market ${ctx.price(m.perEth)} · ${Math.abs(off) < 0.5 ? 'in line' : `${Math.abs(off).toFixed(0)}% ${off > 0 ? 'above' : 'below'}`}`;
      stats.innerHTML = [
        ['Holds', m ? usd(Number(tethR) / 1e8 * tethUsd + Number(tacR) / 1e8 * tacUsd) : `${fmt(tethR, TETH, 6)} tETH`, holds],
        ['1 tETH', `${ctx.price(px)} TAC`, against],
      ].map(([k, v, sub]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd><small>${esc(sub)}</small></div>`).join('');
      line.innerHTML = `${(pool.feeBps / 100).toFixed(2)}% of each swap goes to those who added, by share. ${pool.lastSwapHeight ? `Last swap in block ${pool.lastSwapHeight.toLocaleString('en-US')}.` : 'No swap yet.'}${pool.pending ? ` <span class="warn">${pool.pending} swap${pool.pending > 1 ? 's' : ''} settling.</span>` : ''}`;
      paintPos(pool);
    }
    paintEarn();
    const warn = pool ? offSay(ratio()) : '';
    $('pl-mkt').hidden = !warn; $('pl-mkt').textContent = warn;
    $('pl-paused').hidden = !paused();
    $('pl-paused').textContent = paused() ? PAUSED : '';
    // the add form
    if (on) {
      $('pl-la').textContent = 'tETH'; $('pl-lb').textContent = 'TAC';
      $('pl-ca').innerHTML = `<svg class="tk" aria-hidden="true"><use href="#tk-teth"/></svg>tETH`; $('pl-cb').innerHTML = `<svg class="tk" aria-hidden="true"><use href="#tk-tac"/></svg>TAC`;
      const ba = ctx.bal(TETH), bb = ctx.bal(TAC), un = ctx.unlocked();
      $('pl-ba').textContent = !un ? '' : ba == null ? 'Reading your balance…' : `Balance ${fmt(ba, TETH)} tETH`;
      $('pl-bb').textContent = !un ? '' : bb == null ? 'Reading your balance…' : `Balance ${fmt(bb, TAC)} TAC`;
      $('pl-quick').innerHTML = ba > 0n && bb > 0n ? '<button type="button" data-pmax>Max</button>' : '';
      const pl = plan(), rc = $('pl-rcpt');
      if (pl && pool) {
        rc.hidden = false;
        rc.innerHTML = kv([
          ['You put in', `${fmt(pl.da, TETH)} tETH + ${fmt(pl.db, TAC)} TAC`],
          ['Your share', pctText(pl.bps)],
          ...(openNow(P.pts) && pl.da >= 100000n && tacPerTethDay(P.pts) != null ? [['Earns', `about ${tacSays(tacPerTethDay(P.pts, Number(pl.da / 100000n)) * Number(pl.da) / 1e8)} TAC a day while it stays in`]] : []),
          ...(removeEnabled() ? [] : [['Taking it out', 'paused for maintenance']]),
        ]) + more('add', 'Fees and steps', kv([
          ['You get', `${pl.shares.toLocaleString('en-US')} of the pool’s ${pl.total.toLocaleString('en-US')} shares`],
          ['Sends', 'up to 3 pairs of Bitcoin transactions: cut the tETH, cut the TAC, add'],
          ...(P.rate != null ? [['Fee rate', rateText()]] : []),
          ...(P.need != null ? [['Bitcoin fees', `keep about ${P.need.toLocaleString('en-US')} sats; usually less is spent`]] : []),
          ['Takes', 'a few minutes to send, then one Bitcoin block or several'],
        ]));
      } else rc.hidden = true;
      // holding only one side: the way to the other
      const one = un && ba != null && bb != null && (ba === 0n) !== (bb === 0n), back = waitingAdd();
      if (back && !P.line && !P.busy && (ba === 0n || bb === 0n || (pl && (pl.da > ba || pl.db > bb)))) say('The change from your last add is on its way back to your Bitcoin address. It shows here once Bitcoin confirms it.');
      else if (one && !back && !P.line && !ctx.notes().some((n) => n.aid === (ba === 0n ? TETH : TAC))) say(`Adding takes both tokens at the pool’s price. You hold only ${ba === 0n ? 'TAC' : 'tETH'}: <button class="link" type="button" data-view="swap">swap part of it for ${ba === 0n ? 'tETH' : 'TAC'}</button> first.`);
      const a = pl && pool ? accept() : { kind: null };
      $('pl-ack').hidden = !a.kind; $('pl-ackl').hidden = a.kind !== 'box'; $('pl-typel').hidden = a.kind !== 'type';
      if (a.kind === 'box') { $('pl-acktext').textContent = a.text; $('pl-ackbox').checked = P.ack; }
      if (a.kind === 'type') { $('pl-typetext').textContent = a.text; if ($('pl-acktype').value !== P.typed) $('pl-acktype').value = P.typed; }
      const g = gate(), go = $('pl-go');
      go.textContent = g.label; go.disabled = !!g.off; go.dataset.act = g.act || ''; go.dataset.aid = g.aid || '';
    }
    paintSent();
  }

  // the position: what share the key has, and the form that takes it out (where that is on)
  function paintPos(pool) {
    const pos = P.pos, box = $('pl-pos');
    let html = '';
    if (pos && pos.shares > 0n) {
      const a = pool.assetA === TETH, worth = pos.worth ? `about ${fmt(pos.worth[a ? 'deltaA' : 'deltaB'], TETH)} tETH and ${fmt(pos.worth[a ? 'deltaB' : 'deltaA'], TAC)} TAC` : '';
      html = `<div class="lbl sep"><span>Your liquidity</span></div><p class="pl-mine"><b class="num">${pctText(inPool(pos.shares, pos.total))}</b> of the pool<small>${esc(pos.shares.toLocaleString('en-US'))} shares${worth && !paused() ? `, ${esc(worth)}` : ''}</small></p>`
        + (removeEnabled() ? removeForm(pool) : '<p class="note">Taking liquidity out is paused for maintenance.</p>');
    } else if (!ctx.unlocked()) html = '<p class="note"><span><button class="link" type="button" data-punlock>Open your Tacit wallet</button> to see your share of the pool.</span></p>';
    else if (waitingAdd()) html = '<p class="note">Your share shows here once the pool takes your add.</p>';
    box.hidden = !html;
    if (box.__h !== html) { box.__h = html; box.innerHTML = html; }
  }
  // the share notes a remove would burn: all of them, or one (a part of one cannot be split off)
  function removePick() {
    const notes = P.pos?.notes?.filter((n) => n.confirmed) || [];
    return P.pick === 'all' ? notes : notes.filter((n) => `${n.txid}:${n.vout}` === P.pick);
  }
  function removeQuote(pool) {
    const picked = removePick(), shares = picked.reduce((t, n) => t + n.amount, 0n);
    if (!shares) return null;
    try {
      const o = T().bitcoinPoolRemoveOutputs({ shares, reserveA: pool.reserveA, reserveB: pool.reserveB, supply: pool.supply }), a = pool.assetA === TETH;
      return { picked, shares, teth: a ? o.deltaA : o.deltaB, tac: a ? o.deltaB : o.deltaA };
    } catch { return null; }
  }
  function removeGate(q) {
    if (P.rbusy) return { label: 'Removing…', off: true };
    if (paused()) return { label: 'Removing is paused', off: true };
    if (!q) return { label: 'Waiting for your share to confirm', off: true };
    if (q.teth <= 0n || q.tac <= 0n) return { label: 'Too small to take out', off: true };
    const sats = ctx.sats();
    if (sats != null && P.rneed != null && sats < P.rneed) return { label: 'Add sats for the Bitcoin fees', act: 'fund' };
    if (P.pool.pending > 0) return { label: 'A swap is settling', off: true };
    return P.rarm === `${P.pick}:${q.shares}` ? { label: 'Confirm: remove liquidity', act: 'remove' } : { label: 'Remove liquidity', act: 'arm' };
  }
  function removeForm(pool) {
    const notes = P.pos.notes || [], q = removeQuote(pool), g = removeGate(q);
    let addr = ''; try { addr = T().wallet.address(); } catch { }
    const picks = notes.length > 1 ? `<div class="slip" role="group" aria-label="Which share">${[['all', 'All'], ...notes.filter((n) => n.confirmed).map((n) => [`${n.txid}:${n.vout}`, `${n.amount.toLocaleString('en-US')} shares`])]
      .map(([v, t]) => `<button type="button" data-prpick="${esc(v)}" aria-pressed="${P.pick === v}">${esc(t)}</button>`).join('')}</div>` : '';
    const top = q ? [
      ['You get back', paused() ? 'shown once the check passes' : `about ${fmt(q.teth, TETH)} tETH + ${fmt(q.tac, TAC)} TAC`],
      ['To', addr ? { html: `your Bitcoin address, ${addrView(addr, 6, 10)}` } : 'your Bitcoin address'],
    ] : [];
    const rest = q ? [
      ['Burns', `${q.shares.toLocaleString('en-US')} shares`],
      ...(P.rate != null ? [['Fee rate', rateText()]] : []),
      ...(P.rneed != null ? [['Bitcoin fees', `keep about ${P.rneed.toLocaleString('en-US')} sats`]] : []),
      ['Proof', 'made on this device: a 6.4 MB download the first time, then under a minute'],
      ['Credited', 'once the pool takes it, after Bitcoin confirms it'],
    ] : [];
    return `${picks}${q ? kv(top) + more('rm', 'Fees and steps', `${kv(rest)}<p class="note">It is paid from the pool as it stands when it settles, so a swap that gets in first changes the two amounts a little.</p>`) : ''}
      <div class="act"><button class="go" type="button" data-prgo data-act="${g.act || ''}"${g.off ? ' disabled' : ''}>${esc(g.label)}</button><p class="q${P.rcls ? ` ${P.rcls}` : ''}" role="status">${P.rline}</p></div>`;
  }

  function paintSent() {
    const box = $('pl-sent'), any = P.adds.length; box.hidden = !any;
    box.innerHTML = P.adds.map((s, i) => {
      const link = `<a href="${MEMPOOL}/tx/${esc(s.txid)}" target="_blank" rel="noopener noreferrer">${addrFlat(s.txid, 0, 10)}↗</a>`;
      const out = s.kind === 'remove', done = s.state === 'added' || s.state === 'removed', back = s.state === 'refunded', passed = s.state === 'passed' || back;
      const head = done ? (out ? 'Taken out' : 'In the pool') : back ? 'Returned to you' : passed ? 'The pool did not take it' : 'Waiting for Bitcoin';
      const tail = done ? (out ? 'Your tokens show at your Bitcoin address once read again.' : 'Your share shows above.')
        : back ? 'The price moved before it settled, so the pool returned both tokens to your Taproot address. Move them back with the buttons above, or from your Bitcoin wallet’s Notes.'
        : passed ? 'Keep this link and ask in support before doing anything else.'
        : `Sent ${ageText(s.at)}. The pool settles it a few hours after Bitcoin confirms it.`;
      return `<div class="${done ? 'ok' : 'wait'}"><span><i class="dot" aria-hidden="true"></i><b>${head}</b></span><span>${link}${done || passed ? ` <button class="link" type="button" data-pdismiss="${i}" aria-label="Dismiss">×</button>` : ''}</span><span class="what">${out ? 'Remove: ' : ''}${esc(fmt(BigInt(s.da), TETH))} tETH + ${esc(fmt(BigInt(s.db), TAC))} TAC${done || passed ? '' : ' (about)'}</span><small>${tail}</small></div>`;
    }).join('');
  }
  const settledState = (s) => s.state === 'added' || s.state === 'removed' || s.state === 'passed' || s.state === 'refunded';
  async function follow(wait = 15e3) {
    clearTimeout(poll);
    if (!P.open || !T() || !P.adds.some((s) => !settledState(s))) return;
    poll = setTimeout(async () => {
      if (!document.hidden) {
        for (const s of P.adds.filter((x) => !settledState(x))) {
          try {
            const { state } = await T().bitcoinPoolOpState(s.txid);
            if (['added', 'removed', 'passed', 'refunded'].includes(state)) { s.state = state; if (state !== 'passed') ctx.notify(state === 'added' ? 'Liquidity added' : state === 'refunded' ? 'Your add was returned' : 'Liquidity removed'); P.posAt = 0; read(); readPos(); ctx.refresh(); }
          } catch { /* asked again */ }
        }
        saveAdds(P.adds); paint();
      }
      follow();
    }, wait);
  }

  // ── actions ──
  // a running step with the time it has taken, so a slow one is seen to be going
  function progress(put) {
    const t0 = Date.now(); let text = '';
    const draw = () => put(`${esc(text)} <small>${elapsed(t0)}</small>`);
    const tick = setInterval(() => { if (text) draw(); }, 1000);
    return { set: (x) => { text = x; draw(); }, stop: () => clearInterval(tick) };
  }
  async function add() {
    const pl = plan(); if (!pl || P.busy || P.rbusy || !P.pool) return;
    const aIsTeth = P.pool.assetA === TETH, deltaA = aIsTeth ? pl.da : pl.db, deltaB = aIsTeth ? pl.db : pl.da;
    P.busy = true; const pr = progress((h) => say(h)); pr.set('Checking the pool… (keep this page open)'); paint();
    const stage = {
      check: 'Checking the pool… (keep this page open)',
      'carve:assetA': 'Step 1 of 3: cutting the exact tETH…', 'cut:wait:assetA': 'Step 1 of 3: waiting for the network to show the tETH cut…',
      'carve:assetB': 'Step 2 of 3: cutting the exact TAC…', 'cut:wait:assetB': 'Step 2 of 3: waiting for the network to show the TAC cut…',
      'shares:kernel-sigs': 'Step 3 of 3: signing the add…', 'tx:commit:build': 'Step 3 of 3: building the transactions…', 'tx:commit:broadcast': 'Step 3 of 3: sending the fee transaction…', 'tx:reveal:broadcast': 'Step 3 of 3: sending the add…',
    };
    try {
      const r = await T().bitcoinPoolAdd({ poolId: P.pool.poolId, deltaA, deltaB, onProgress: (x) => { if (stage[x]) pr.set(stage[x]); } });
      P.adds = [{ kind: 'add', txid: r.revealTxid, da: String(pl.da), db: String(pl.db), shares: String(r.shares), at: Date.now(), state: 'waiting' }, ...P.adds].slice(0, ADDS_KEEP);
      saveAdds(P.adds);
      P.amt = { a: '', b: '' }; $('pl-amt-a').value = ''; $('pl-amt-b').value = '';
      pr.stop(); say('Sent. Nothing more to press.', 'ok'); follow(1e3); registerMine();
    } catch (e) {
      pr.stop();
      if (e?.poolUnverified) { P.check = { ok: false }; say(PAUSED, 'err'); }
      else say(esc(e?.message || e), 'err');
    }
    finally { pr.stop(); P.busy = false; P.posAt = 0; paint(); ctx.refresh(); read(); }
  }
  async function remove() {
    const q = P.pool && removeQuote(P.pool); if (!q || P.busy || P.rbusy) return;
    const put = (h, cls = '') => { P.rline = h; P.rcls = cls; paint(); };
    P.rbusy = true; P.rarm = ''; const pr = progress((h) => put(h)); pr.set('Checking the pool… (keep this page open)');
    const stage = {
      check: 'Checking the pool… (keep this page open)', 'receipts:derive-blindings': 'Preparing the payout…', 'proof:groth16': 'Preparing the proof…',
      'proof:key': 'Downloading the proving key (6.4 MB)…', 'proof:prove': 'Making the proof on this device…', 'tx:commit:build': 'Building the transactions…',
      'tx:commit:broadcast': 'Sending the fee transaction…', 'tx:reveal:broadcast': 'Sending the remove…',
    };
    try {
      const r = await T().bitcoinPoolRemove({ poolId: P.pool.poolId, notes: q.picked.map((n) => ({ txid: n.txid, vout: n.vout })), onProgress: (x) => { if (stage[x]) pr.set(stage[x]); } });
      const a = P.pool.assetA === TETH;
      P.adds = [{ kind: 'remove', txid: r.revealTxid, da: String(a ? r.deltaA : r.deltaB), db: String(a ? r.deltaB : r.deltaA), shares: String(r.shares), at: Date.now(), state: 'waiting' }, ...P.adds].slice(0, ADDS_KEEP);
      saveAdds(P.adds); P.pos = null; pr.stop(); P.rline = ''; follow(1e3);
    } catch (e) {
      pr.stop();
      if (e?.poolUnverified) { P.check = { ok: false }; P.rline = 'Removing is paused while the pool’s records are checked. Nothing was sent.'; }
      else P.rline = esc(e?.message || e);
      P.rcls = 'err';
    }
    finally { pr.stop(); P.rbusy = false; P.posAt = 0; paint(); ctx.refresh(); read(); }
  }
  function typed(side, v) {
    P.ack = false; P.typed = '';
    P.last = side; P.amt[side] = v; P.line && P.cls === 'err' && say('');
    const p = poolOf(), other = side === 'a' ? 'b' : 'a';
    const n = parseUnits(v, 8);
    if (p && P.pool && n && n > 0n) {
      const r = addPlan({ ra: p.ra, rb: p.rb, supply: P.pool.supply, side, amount: n });
      P.amt[other] = r ? tidy(plain(side === 'a' ? r.db : r.da, 8)) : '';
    } else P.amt[other] = '';
    $(`pl-amt-${other}`).value = P.amt[other];
    if (P.line && !P.busy && P.cls !== 'err') say('');
    paint();
  }

  host.addEventListener('input', (e) => { if (e.target.id === 'pl-amt-a') typed('a', e.target.value.trim()); else if (e.target.id === 'pl-amt-b') typed('b', e.target.value.trim()); else if (e.target.id === 'pl-acktype') { P.typed = e.target.value; paint(); } });
  host.addEventListener('change', (e) => { if (e.target.id === 'pl-ackbox') { P.ack = e.target.checked; paint(); } });
  host.addEventListener('keydown', (e) => { if (e.key === 'Enter' && /^pl-amt-/.test(e.target.id || '') && !$('pl-go').disabled) $('pl-go').click(); });
  host.addEventListener('click', (e) => {
    const t = e.target;
    if (!t.closest('#b-pool')) return;
    const v = t.closest('#b-pool [data-view]'); if (v) { ctx.swap(); return; }
    const dm = t.closest('[data-pdismiss]'); if (dm) { P.adds.splice(Number(dm.dataset.pdismiss), 1); saveAdds(P.adds); paintSent(); return; }
    if (t.closest('[data-punlock]')) { ctx.unlock().then(() => { read(); readPos(); readNeed(); readPts(true); }); return; }
    if (t.closest('[data-pjoin]')) { joinPts(); return; }
    const rp = t.closest('[data-prpick]'); if (rp) { P.pick = rp.dataset.prpick; P.rarm = ''; paint(); return; }
    const rg = t.closest('[data-prgo]');
    if (rg) {
      const act = rg.dataset.act, q = P.pool && removeQuote(P.pool);
      if (act === 'fund') ctx.fund(); else if (act === 'arm' && q) { P.rarm = `${P.pick}:${q.shares}`; P.rline = ''; paint(); } else if (act === 'remove') remove();
      return;
    }
    if (t.closest('[data-pmax]')) {
      const p = poolOf(), m = p && P.pool ? addMax({ ...p, supply: P.pool.supply, ba: ctx.bal(TETH) ?? 0n, bb: ctx.bal(TAC) ?? 0n }) : null;
      if (m) { $('pl-amt-a').value = tidy(plain(m.da, 8)); typed('a', $('pl-amt-a').value); }
      return;
    }
    if (t.closest('#pl-go')) { const a = $('pl-go').dataset.act; if (a === 'unlock') ctx.unlock().then(() => { read(); readPos(); readNeed(); }); else if (a === 'fund') ctx.fund(); else if (a === 'move') ctx.move($('pl-go').dataset.aid); else if (a === 'add') add(); }
  });

  return {
    // figures from the API, shown until the wallet code's own read replaces them
    seed(p) { if (p && !P.pool) { P.pool = p; paint(); } },
    show() {
      P.open = true; $('b-pool').hidden = false; paint();
      read().then(() => { readPos(); readNeed(); follow(1e3); });
      readPts();
      clearInterval(timer);
      timer = setInterval(() => { if (!document.hidden && P.open) { read(); readPos(); readPts(); } }, 45e3);
    },
    hide() { P.open = false; $('b-pool').hidden = true; clearInterval(timer); clearTimeout(poll); },
    // the lane read the key again: the form's balances and the gate are drawn afresh
    touch() { if (P.open) { P.posAt = 0; paint(); readPos(); } },
    say,
    get adding() { return P.busy || P.rbusy; },
  };
}
