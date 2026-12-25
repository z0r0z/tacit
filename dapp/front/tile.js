// tile.js: the front page's Deposit card, as markup and as the few choices it holds.
// Everything is a function of a small state, { tab, pool, pay, amt }, so three places draw the same card: the build, which writes it into index.html (tile:begin) so it is
// whole in the first paint; this module, which works it (coins, amount, the button) from the moment it arrives; and front/main.js, which takes it over when that far larger
// file is there and fills in what the pools hold and pay. It reads no network, key or balance. Run in Node (the build) it only gives back its markup.
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
const ico = (ic) => `<svg class="tk" aria-hidden="true"><use href="#tk-${ic}"/></svg>`;

export const PL_BOLD = true;   // BOLD, the Tide Pool's third slot (/bold/): a coin held as itself (`solo`), shown with the other coins; false takes it off the front page
// key, symbol, icon, its pool ('sf' Starfish, 'tide' the Tide Pool), the pool's asset or slot, places shown, what it is paid with: [key, symbol, icon]
export const PL = [
  { k: 'eth', sym: 'ETH', ic: 'eth', at: 'sf', id: 1, dp: 2, virt: 1e5, pay: [['eth', 'ETH', 'eth']] },
  { k: 'tac', sym: 'TAC', ic: 'tac', at: 'sf', id: 2, dp: 0, virt: 1e8, pay: [['tac', 'TAC', 'tac']] },
  { k: 'dai', sym: 'DAI', ic: 'dai', at: 'sf', id: 3, dp: 0, virt: 1e8, pay: [['dai', 'DAI', 'dai'], ['usdc', 'USDC', 'usdc'], ['usdt', 'USDT', 'usdt']] },
  { k: 'wsteth', sym: 'wstETH', ic: 'wsteth', at: 'sf', id: 4, dp: 2, virt: 1e5, pay: [['wsteth', 'wstETH', 'wsteth']] },
  ...(PL_BOLD ? [{ k: 'bold', sym: 'BOLD', ic: 'bold', at: 'tide', id: 3, page: '/bold/', solo: true, pay: [['bold', 'BOLD', 'bold']] }] : []),
  { k: 'taclp', sym: 'TAC', ic: 'tactide', at: 'tide', id: 4, page: '/tac/tide/', pay: [['eth', 'ETH', 'eth'], ['tac', 'TAC', 'tac']] },      // TAC/ETH liquidity of Tacit's own Precision pool
  { k: 'spx', sym: 'SPX', ic: 'spx', at: 'tide', id: 1, page: '/spx/', pay: [['eth', 'ETH', 'eth'], ['spx', 'SPX', 'spx']] },
  { k: 'pepe', sym: 'PEPE', ic: 'pepe', at: 'tide', id: 2, page: '/pepe/', pay: [['eth', 'ETH', 'eth'], ['pepe', 'PEPE', 'pepe']] },
];
export const START = { tab: '', pool: 'eth', pay: '', amt: '' };
export const isPair = (p) => p.at === 'tide' && !p.solo;      // a Tide Pool pair: what is held is the pair's liquidity, not the coin alone
export const poolOf = (k) => PL.find((x) => x.k === k) || PL[0];
export const payOf = (p, k) => p.pay.find(([x]) => x === k) || p.pay[0];
/** A pool and what it is paid with, or null for a pool there is not. A card remembered on a stablecoin (the old picker's USDC and USDT) is DAI's pool, paid with it. */
export function pickPool(k, pay = '') {
  const old = { usdc: ['dai', 'usdc'], usdt: ['dai', 'usdt'] }[k];
  if (old) [k, pay] = old;
  if (!PL.some((x) => x.k === k)) return null;
  return { pool: k, pay: poolOf(k).pay.some(([x]) => x === pay) ? pay : '' };
}
export const amountOk = (v) => /^\d{1,12}(\.\d{1,8})?$/.test(v) && Number(v) > 0;
/** What was typed, as an amount: digits and one point (a comma is a point). */
export function cleanAmount(v) {
  let dot = false;
  return [...v.replace(/,/g, '.')].filter((c) => (c === '.' ? !dot && (dot = true) : /\d/.test(c))).join('');
}
/** Where the button goes: the pool's own page, with the coin and the amount filled in (Starfish: `asset` or `pay` with `amt`; a Tide Pool page: `enter` and `with`). */
export function linkOf(s) {
  const p = poolOf(s.pool), [pk] = payOf(p, s.pay), q = new URLSearchParams(), ok = amountOk(s.amt);
  if (p.at === 'sf') { q.set(pk === p.k ? 'asset' : 'pay', pk); if (ok) q.set('amt', s.amt); return `/starfish/?${q}`; }
  if (ok) { q.set('enter', s.amt); if (!p.solo) q.set('with', pk === 'eth' ? 'eth' : 'token'); }
  const qs = q.toString();
  return qs ? `${p.page}?${qs}` : p.page;
}
/** What a coin it can be paid with becomes, under its name in the picker. */
export const paySub = (p, k) => (p.solo ? `private ${p.sym}` : p.at === 'tide' ? (k === 'eth' ? 'half is swapped for the pair’s coin' : 'half is swapped for ETH')
  : { usdc: 'zapped into private DAI', usdt: 'zapped into private DAI' }[k] || `private ${p.sym}`);
/** The receipt's rows, [name, value, what it means]. `f` is what is known of the pool, in words: { held, gain, apr, pts }. One not known yet is said so, never guessed. */
export function rowsOf(p, pk, f = {}) {
  const sf = p.at === 'sf', solo = !!p.solo, [, psym] = payOf(p, pk), pts = sf ? f.pts : null;
  return [
    ['In the pool', f.held || (sf ? '–' : 'new, opened 23 Dec'),
      sf ? `What the Starfish ${p.sym} pool holds now` : solo ? `${p.sym} the Tide Pool holds now` : `${p.sym}/ETH liquidity the Tide Pool holds now`],
    sf ? ['Gained since it opened', f.gain || '–', `A share of the Starfish ${p.sym} pool is worth this much more than when the pool opened, from the fees that stay in it`]
      : solo ? ['Yield', f.apr || 'after its first day', `From the pool's own fees: every send and exit leaves a little in the pool, for the ${p.sym} that stays. What the pool paid, not a promise`]
      : ['Yield', f.apr || '–', `The ${p.sym}/ETH pair's swap fees over the last 7 days, plus what the pool's own rules add. What the pool paid, not a promise`],
    ['Arrives', sf ? (pk === p.k ? `private ${p.sym}` : `private DAI, from ${psym}`) : solo ? `private ${p.sym}` : `private ${p.sym}/ETH liquidity`,
      sf ? 'A private note in Starfish, yours alone to spend' : solo ? `A private note of ${p.sym} in the Tide Pool, yours alone to spend` : 'A private note of the pair’s liquidity in the Tide Pool, yours alone to spend'],
    pts ? [`Points, over ${pts.days} days`, `≈ ${pts.total >= 10 ? Math.round(pts.total) : pts.total.toFixed(1)}% back in TAC`, 'Starfish points: season 2 pays TAC for them each day, at today’s deposits and prices. The pool’s own gain is on top']
      : ['Exit fee', '0.1%, kept by the pool', 'Each exit leaves 0.1% in the pool, for the notes that stay'],
  ];
}
export const rowsHtml = (rows) => rows.map(([t, v, tip]) => `<div title="${esc(tip)}"><dt>${esc(t)}</dt><dd>${esc(v)}</dd></div>`).join('');
export const goText = (p, psym) => (p.at === 'sf' ? `Deposit ${psym} in Starfish` : p.solo ? `Deposit ${p.sym} in the Tide Pool` : `Deposit in the ${p.sym}/ETH pool`);
export const noteText = (p) => (p.at === 'sf' ? 'Opens Starfish with this filled in. You sign there, after its fee is shown.'
  : p.solo ? `Opens the ${p.sym} page with this filled in. You sign there, after its fee is shown.` : `Opens the ${p.sym}/ETH pool with this filled in. You sign there, after its quote is shown.`);
/** The line about the V1 pool: what this sign-in still holds there ([key, words]), with its ways out; for anyone else one quiet line that it is still there. */
export function v1Html(held = []) {
  const list = held.map(([, t], i) => `${i ? (i === held.length - 1 ? ' and ' : ', ') : ''}<b>${esc(t)}</b>`).join('');
  return `<p>${list ? `In the V1 pool you hold ${list}. <button type="button" class="link" data-sfw>Withdraw</button>${held.some(([k]) => k === 'tac') ? ' · <a href="/starfish/?move=tac">Move TAC to Starfish</a>' : ''}`
    : 'Coins in the V1 pool? <button type="button" class="link" data-sfw>Withdraw them</button>'} · <button type="button" class="link" data-sfv1>Open the V1 pool</button></p>`;
}
/** What the card's markup depends on: drawn again only when this changes (the amount is the field's own, the figures are written into it). */
export const tileKey = (s) => { const p = poolOf(s.pool); return `${s.tab || ''}:${p.k}:${payOf(p, s.pay)[0]}`; };
/** The whole card, as it stands inside #hx-body: its head and its panel. `figs` is what was last known of the pools (keepFigs). */
export function tileHtml(s, figs = null) {
  const p = poolOf(s.pool), [pk, psym, pic] = payOf(p, s.pay), f = figs?.by || {};
  const chip = (x) => { const on = x.k === p.k; return `<button type="button" role="radio" class="hxd-c" data-pl="${x.k}" aria-checked="${on}" tabindex="${on ? 0 : -1}">${ico(x.ic)}<b>${esc(x.sym)}${isPair(x) ? '<i>LP</i>' : ''}</b><small class="num" data-ply="${x.k}">${esc(f[x.k]?.chip)}</small></button>`; };
  const coin = p.pay.length < 2 ? `<span class="coin one">${ico(pic)}${esc(psym)}</span>`
    : `<span class="coin" role="button" tabindex="0" aria-haspopup="dialog" aria-label="Pay with: ${esc(psym)}. Change" data-pk="sf-coin">${ico(pic)}${esc(psym)}<span class="car" aria-hidden="true">▾</span><select id="sf-coin" tabindex="-1" aria-hidden="true" inert><optgroup label="Pay with, from your wallet" data-place="wallet">${p.pay.map(([k, u, ic]) => `<option value="${k}" data-u="${u}" data-ic="${ic}" data-sub="${esc(paySub(p, k))}"${k === pk ? ' selected' : ''}>${u}</option>`).join('')}</optgroup></select></span>`;
  return `<div class="hxd-h"><h2 id="hx-tab-shield">Deposit</h2><p class="num" id="hxd-sum">${esc(figs?.sum)}</p></div>`
    + `<div class="hx-b swc hxd-b" id="hx-panel" role="group" aria-labelledby="hx-tab-shield" data-tile="${tileKey(s)}"><p class="hx-lead" id="hx-lead"></p>`
    + `<div class="hxd" id="hxd" role="radiogroup" aria-label="Coin to deposit"><div class="hxd-cs">${PL.map(chip).join('')}</div></div>`
    + `<div class="f"><div class="fh"><span>You deposit</span><span class="where">your wallet</span></div><div class="fm"><input class="amt" id="sf-amt" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="${esc(psym)} to deposit" value="${esc(s.amt)}">${coin}</div><div class="ff"><span class="num"></span><span id="sf-bal"></span></div></div>`
    + `<dl class="rcpt" id="sf-rc">${rowsHtml(rowsOf(p, pk, { ...f[p.k], pts: figs?.pts }))}</dl>`
    + `<div class="act"><button class="go" type="button" id="sf-go">${esc(goText(p, psym))}</button><p class="q" id="sf-q">${esc(noteText(p))}</p></div>`
    + `<div class="hx-sf1" id="sf-v1">${v1Html()}</div></div>`;
}

/* ---- in the page, until main.js is there ---- */
const FIGS = 'tacit-tile-v1', KEEP = 6 * 3600e3, MEM = 'tacit-hx-card-v1';
/** What the pools held and paid when this browser last read it, in words, for six hours: a card opened again shows it at once, and it is read again as it is shown. */
export const keepFigs = (v) => { try { localStorage.setItem(FIGS, JSON.stringify({ ...v, at: Date.now() })); } catch { } };
function keptFigs() { try { const v = JSON.parse(localStorage.getItem(FIGS) || 'null'); return v?.by && Date.now() - v.at < KEEP ? v : null; } catch { return null; } }
/** The card as this module holds it. `live`: it was drawn by the build and is worked from here; `asked`: what opened it (a data-hx); `then`: what was pressed that only main.js can do. */
export const TILE = { ...START, figs: null, live: false, touched: false, asked: '', then: '', stop() { } };
function early() {
  const root = document.documentElement, box = document.getElementById('hx-body');
  TILE.figs = keptFigs();
  if (root.dataset.hxFirst !== 'starfish' || !box?.querySelector('#hxd')) return;
  TILE.live = true;
  const off = new AbortController(), on = { signal: off.signal };
  TILE.stop = () => off.abort();
  const draw = () => { box.innerHTML = tileHtml(TILE, TILE.figs); };
  const pick = (k, pay = '') => { const v = pickPool(k, pay); if (!v || tileKey({ ...TILE, ...v }) === tileKey(TILE)) return; Object.assign(TILE, v); draw(); };
  const ask = (spec) => { if (spec === 'shield' || spec?.startsWith('pool:')) { TILE.asked = spec; if (spec !== 'shield') pick(spec.slice(5)); } };
  try { const m = JSON.parse(localStorage.getItem(MEM) || 'null'), v = typeof m?.sfa === 'string' && pickPool(m.sfa, typeof m.sfp === 'string' ? m.sfp : ''); if (v) Object.assign(TILE, v); } catch { }
  if (TILE.figs || tileKey(TILE) !== tileKey(START)) draw();
  ask(window.__hxAsk);
  document.addEventListener('click', (e) => { ask(e.target.closest?.('.hero-go [data-hx]')?.dataset.hx); }, on);
  for (const ev of ['pointerdown', 'keydown']) box.addEventListener(ev, () => { TILE.touched = true; }, on);
  box.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-pl], #sf-go, [data-sfw], [data-sfv1], .coin[data-pk]');
    if (!t) return;
    if (t.dataset.pl) { pick(t.dataset.pl); if (e.detail === 0) box.querySelector(`[data-pl="${TILE.pool}"]`)?.focus(); }
    else if (t.id === 'sf-go') location.assign(linkOf(TILE));
    else TILE.then = 'sfw' in t.dataset ? 'withdraw' : 'sfv1' in t.dataset ? 'v1' : 'pay';      // its own code opens these: done when main.js is there
  }, on);
  box.addEventListener('input', (e) => { if (e.target.id !== 'sf-amt') return; const v = cleanAmount(e.target.value); if (v !== e.target.value) e.target.value = v; TILE.amt = v; }, on);
  box.addEventListener('keydown', (e) => {
    if (e.target.id === 'sf-amt') { if (e.key === 'Enter') { e.preventDefault(); location.assign(linkOf(TILE)); } return; }
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d || !e.target.closest?.('#hxd')) return;
    e.preventDefault(); const i = PL.findIndex((x) => x.k === TILE.pool);
    pick(PL[(i + d + PL.length) % PL.length].k); box.querySelector(`[data-pl="${TILE.pool}"]`)?.focus();
  }, on);
}
if (typeof document !== 'undefined') early();
