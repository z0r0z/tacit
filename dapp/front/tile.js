// tile.js: the front page's card, as markup and as the few choices it holds: a deposit into Starfish or into the Tide Pool, every coin of both in one grid, and under it the other
// things one wallet does, a tile each. Everything is a function of a small state, { pool, pay, amt }, so three places draw the same card: the build, which writes it into index.html (tile:begin) so it is
// whole in the first paint; this module, which works it (coins, amount, the button) from the moment it arrives; and front/main.js, which takes it over when that far larger
// file is there and fills in what the pools hold and pay. It reads no network, key or balance. Run in Node (the build) it only gives back its markup.
const MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => MAP[c]);
const ico = (ic) => (ic === 'tactide' ? '<tk-w class="tk" aria-hidden="true"><svg viewBox="0 0 32 32"><use href="#tk-tac"/></svg><i></i></tk-w>'      // its water runs (index.html, tk-w)
  : `<svg class="tk" aria-hidden="true"><use href="#tk-${ic}"/></svg>`);

export const PL_BOLD = true;   // BOLD, the Tide Pool's third slot (/bold/): a coin held as itself (`solo`), beside the pairs; false takes it off the front page
// key, symbol, icon, its pool ('sf' Starfish, 'tide' the Tide Pool), the pool's asset or slot, places shown, what it is paid with: [key, symbol, icon]
export const PL = [
  { k: 'eth', sym: 'ETH', ic: 'eth', at: 'sf', id: 1, dp: 2, virt: 1e5, pay: [['eth', 'ETH', 'eth']] },
  { k: 'tac', sym: 'TAC', ic: 'tac', at: 'sf', id: 2, dp: 0, virt: 1e8, pay: [['tac', 'TAC', 'tac']] },
  { k: 'dai', sym: 'DAI', ic: 'dai', at: 'sf', id: 3, dp: 0, virt: 1e8, pay: [['dai', 'DAI', 'dai'], ['usdc', 'USDC', 'usdc'], ['usdt', 'USDT', 'usdt']] },
  { k: 'wsteth', sym: 'wstETH', ic: 'wsteth', at: 'sf', id: 4, dp: 2, virt: 1e5, pay: [['wsteth', 'wstETH', 'wsteth']] },
  { k: 'taclp', sym: 'TAC', ic: 'tactide', at: 'tide', id: 4, page: '/tac/tide/', pay: [['eth', 'ETH', 'eth'], ['tac', 'TAC', 'tac']] },      // TAC/ETH liquidity of Tacit's own Precision pool
  { k: 'spx', sym: 'SPX', ic: 'spx', at: 'tide', id: 1, page: '/spx/', pay: [['eth', 'ETH', 'eth'], ['spx', 'SPX', 'spx']] },
  { k: 'pepe', sym: 'PEPE', ic: 'pepe', at: 'tide', id: 2, page: '/pepe/', pay: [['eth', 'ETH', 'eth'], ['pepe', 'PEPE', 'pepe']] },
  ...(PL_BOLD ? [{ k: 'bold', sym: 'BOLD', ic: 'bold', at: 'tide', id: 3, page: '/bold/', solo: true, pay: [['bold', 'BOLD', 'bold']] }] : []),
];
/** The other things, each a tile under the deposit: [icon, name, what it is, where]. The last is the V1 pool's own card, which opens in this one's place. */
const MORE = [
  ['send', 'Send', 'Pay anyone in private', '/starfish/?tab=send'],
  ['swap', 'Swap', 'Best price, private or not', '/#/defi/swap'],
  ['bridge', 'Bridge', 'Bitcoin to Ethereum, and back', '/#/chains'],
  ['farm', 'Farm', 'TAC/ETH, paid in points', '/farm/'],
  ['shop', 'NFTs', 'The NFT shop: pay from your private balance', '/shop/'],
  ['shield', 'V1 pool', 'The first pool, still open', ''],
];
export const START = { pool: 'eth', pay: '', amt: '' };
export const isPair = (p) => p.at === 'tide' && !p.solo;      // a Tide Pool pair: what is held is the pair's liquidity, not the coin alone
const nameOf = (p) => (isPair(p) ? `${p.sym}/ETH` : p.sym);
export const poolOf = (k) => PL.find((x) => x.k === k) || PL[0];
export const payOf = (p, k) => p.pay.find(([x]) => x === k) || p.pay[0];
/** A pool and what it is paid with, or null for a pool there is not. A card remembered on a stablecoin (the old picker's USDC and USDT) is DAI's pool, paid with it. */
export function pickPool(k, pay = '') {
  const old = { usdc: ['dai', 'usdc'], usdt: ['dai', 'usdt'] }[k];
  if (old) [k, pay] = old;
  if (!PL.some((x) => x.k === k)) return null;
  return { pool: k, pay: poolOf(k).pay.some(([x]) => x === pay) ? pay : '' };
}
// Keep the typed text intact. A blank opens the pool, but an invalid amount must never do so.
export function sfAmount(raw, pool, pay) {
  const v = raw.trim();
  if (!v) return { amount: '' };
  if (/[^0-9.,]/.test(v)) return { error: 'Enter a positive number using digits and an optional decimal separator. Leave out spaces, signs and letters.' };
  if (!/^\d*[.,]?\d*$/.test(v)) return { error: 'Use only one decimal point or comma. Leave out thousands separators.' };
  // Comma-only keyboards can disambiguate three decimal places with a trailing zero.
  if (/^[1-9]\d{0,2},\d{3}$/.test(v)) {
    return { error: `For a decimal, add a trailing zero (${v}0). For a whole number, remove the comma (${v.replace(',', '')}).` };
  }
  const [whole, fraction = ''] = v.split(/[.,]/);
  if (!/[1-9]/.test(v)) return { error: 'Enter an amount greater than zero or leave it blank.' };
  if (whole.length > 12) return { error: 'Use at most 12 digits before the decimal point, including leading zeros.' };
  const places = pay === 'usdc' || pay === 'usdt' ? 6 : isPair(pool) && pay !== 'spx' ? 18 : 8;
  if (fraction.length > places) return { error: `Use at most ${places} decimal places for this deposit.` };
  return { amount: (whole || '0') + (fraction ? '.' + fraction : '') };
}
/** What is wrong with the amount, under its field: in the place and shape front/main.js has for the same (amountHint), so each takes up what the other said. */
function amountSays(input, text) {
  const row = input.closest('.fm'), next = row?.nextElementSibling;
  let n = next?.matches('[data-amt-hint]') ? next : null;
  if (!text) { if (n) { n.remove(); input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); } return; }
  if (!n) { n = document.createElement('p'); n.className = 'note err'; n.dataset.amtHint = ''; n.id = `${input.id}-hint`; n.setAttribute('role', 'status'); row.after(n); }
  n.textContent = text;
  input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', n.id);
  input.focus();
}
/** Where the button goes: the pool's own page, with the coin and the amount filled in (Starfish: `asset` or `pay` with `amt`; a Tide Pool page: `enter` and `with`). */
export function linkOf(s, input) {
  const p = poolOf(s.pool), [pk] = payOf(p, s.pay), q = new URLSearchParams();
  const { amount, error } = sfAmount(input?.value ?? s.amt, p, pk);
  input?.setCustomValidity(error || '');
  if (input) amountSays(input, error);
  if (error) return null;
  if (p.at === 'sf') { q.set(pk === p.k ? 'asset' : 'pay', pk); if (amount) q.set('amt', amount); return `/starfish/?${q}`; }
  if (amount) { q.set('enter', amount); if (!p.solo) q.set('with', pk === 'eth' ? 'eth' : 'token'); }
  const qs = q.toString();
  return qs ? `${p.page}?${qs}` : p.page;
}
/** What a coin it can be paid with becomes, under its name in the picker. */
export const paySub = (p, k) => (p.solo ? `private ${p.sym}` : p.at === 'tide' ? (k === 'eth' ? 'half is swapped for the pair’s coin' : 'half is swapped for ETH')
  : { usdc: 'zapped into private DAI', usdt: 'zapped into private DAI' }[k] || `private ${p.sym}`);
/** The days a figure was read over, in words: "over the last …". */
export const spanText = (days) => (days >= 1.5 ? `${Math.round(days)} days` : 'day');
/** The receipt's three rows, [name, value, what it means]. `f` is what is known of the pool, in words: { gain, apr, span, pts }. One not known yet is said so, never guessed. */
export function rowsOf(p, pk, f = {}) {
  const sf = p.at === 'sf', [, psym] = payOf(p, pk), pts = sf ? f.pts : null;
  return [
    ['You get', sf ? (pk === p.k ? `private ${p.sym}` : `private DAI, from ${psym}`) : p.solo ? `private ${p.sym}` : `private ${p.sym}/ETH liquidity`,
      sf ? 'A private note in Starfish, yours alone to spend' : p.solo ? `A private note of ${p.sym} in the Tide Pool, yours alone to spend` : 'A private note of the pair’s liquidity in the Tide Pool, yours alone to spend'],
    sf ? ['Earned since launch', f.gain || '–', `A share of the Starfish ${p.sym} pool is worth this much more than when the pool opened, from the fees that stay in it`]
      : ['Yield a year', f.apr || (p.solo ? 'none yet' : '–'), p.solo ? `From the pool's own fees: every send and exit leaves a little in the pool, for the ${p.sym} that stays. What the pool paid, not a promise`
        : `The ${p.sym}/ETH pair's swap fees over the last ${f.span || '7 days'}, plus what the pool's own rules add. What the pool paid, not a promise`],
    pts ? ['Points on top', `≈ ${pts.total >= 10 ? Math.round(pts.total) : pts.total.toFixed(1)}% in TAC, over ${pts.days} days`, 'Starfish points: season 2 pays TAC for them each day, at today’s deposits and prices']
      : ['Exit fee', '0.1%, kept by the pool', 'Each exit leaves 0.1% in the pool, for the notes that stay'],
  ];
}
export const rowsHtml = (rows) => rows.map(([t, v, tip]) => `<div title="${esc(tip)}"><dt>${esc(t)}</dt><dd>${esc(v)}</dd></div>`).join('');
const goText = (p, psym) => (p.at === 'sf' ? `Deposit ${psym} in Starfish` : p.solo ? `Deposit ${p.sym}` : `Deposit in ${nameOf(p)}`);
/** What this sign-in still holds in the V1 pool ([key, words]), with its ways out; nothing for anyone else, who has the V1 pool's tile below. */
export function v1Html(held = []) {
  if (!held.length) return '';
  const list = held.map(([, t], i) => `${i ? (i === held.length - 1 ? ' and ' : ', ') : ''}<b>${esc(t)}</b>`).join('');
  return `<p>In the V1 pool you hold ${list}. <button type="button" class="link" data-sfw>Withdraw</button>${held.some(([k]) => k === 'tac') ? ' · <a href="/starfish/?move=tac">Move TAC to Starfish</a>' : ''} · <button type="button" class="link" data-sfv1>Open the V1 pool</button></p>`;
}
/** What the card's markup depends on: drawn again only when this changes (the amount is the field's own, the figures are written into it). */
export const tileKey = (s) => { const p = poolOf(s.pool); return `${p.k}:${payOf(p, s.pay)[0]}`; };
/** The line over the coins: where the chosen one goes. */
const leadText = (p) => (p.at === 'sf' ? 'Starfish: private money that earns' : p.solo ? `Tide Pool: private ${p.sym}` : 'Tide Pool: liquidity that stays private');
/** Under a coin's name in the card: what its pool has paid, or what BOLD is until its pool has paid something. */
export const chipText = (p, fig) => fig || (p.solo ? 'dollar coin' : '');
const moreHtml = () => `<nav class="hxd-m" aria-label="More">${MORE.map(([ic, name, say, href]) => {
  const body = `<svg class="gl" aria-hidden="true"><use href="#g-${ic}"/></svg><b>${name}</b>`, tip = `title="${esc(say)}" aria-label="${esc(`${name}: ${say}`)}"`;
  return href ? `<a href="${href}" ${tip}>${body}</a>` : `<button type="button" data-sfv1 ${tip}>${body}</button>`;
}).join('')}</nav>`;
/** The whole card, as it stands inside #hx-body. `figs` is what was last known of the pools (keepFigs). */
export function tileHtml(s, figs = null) {
  const p = poolOf(s.pool), [pk, psym, pic] = payOf(p, s.pay), f = figs?.by || {};
  const chip = (x) => { const on = x.k === p.k; return `<button type="button" role="radio" class="hxd-c" data-pl="${x.k}" aria-checked="${on}" tabindex="${on ? 0 : -1}">${ico(x.ic)}<b>${esc(nameOf(x))}</b><small class="num" data-ply="${x.k}">${esc(chipText(x, f[x.k]?.chip))}</small></button>`; };
  const coin = p.pay.length < 2 ? `<span class="coin one">${ico(pic)}${esc(psym)}</span>`
    : `<span class="coin" role="button" tabindex="0" aria-haspopup="dialog" aria-label="Pay with: ${esc(psym)}. Change" data-pk="sf-coin">${ico(pic)}${esc(psym)}<span class="car" aria-hidden="true">▾</span><select id="sf-coin" tabindex="-1" aria-hidden="true" inert><optgroup label="Pay with, from your wallet" data-place="wallet">${p.pay.map(([k, u, ic]) => `<option value="${k}" data-u="${u}" data-ic="${ic}" data-sub="${esc(paySub(p, k))}"${k === pk ? ' selected' : ''}>${u}</option>`).join('')}</optgroup></select></span>`;
  return `<div class="hx-b swc hxd-b" id="hx-panel" data-tile="${tileKey(s)}">`
    + `<p class="hxd-l"><span>${leadText(p)}</span><span class="num" id="hxd-sum">${esc(figs?.sums?.[p.at])}</span></p>`
    + `<div class="hxd" id="hxd" role="radiogroup" aria-label="What to deposit into">${[...PL.filter((x) => !isPair(x)), ...PL.filter(isPair)].map(chip).join('')}</div>`
    + `<div class="f"><div class="fh"><span>You deposit</span><span class="num" id="sf-bal">from your wallet</span></div><div class="fm"><input class="amt" id="sf-amt" inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="${esc(psym)} to deposit" value="${esc(s.amt)}">${coin}</div><div class="ff"><span class="num" id="sf-usd"></span></div></div>`
    + `<dl class="hxd-r" id="sf-rc">${rowsHtml(rowsOf(p, pk, { ...f[p.k], pts: figs?.pts }))}</dl>`
    + `<div class="act"><button class="go" type="button" id="sf-go">${esc(goText(p, psym))}</button></div><div class="hx-sf1" id="sf-v1"></div>${moreHtml()}</div>`;
}
/** Draws the card in its box: its panel anew, in place of the one that stands. */
export function drawTile(box, s, figs) {
  const next = document.createElement('template');
  next.innerHTML = tileHtml(s, figs);
  const old = box.querySelector(':scope > #hx-panel.hxd-b');
  if (old) old.replaceWith(next.content);
  else box.replaceChildren(next.content);
}
/** The card's presses and keys, all caught at its box, so a card drawn again needs no wiring. `api` is whoever holds its state: get() gives it, set(change) changes it and draws,
 *  amount(v) keeps what is typed, and ask('withdraw' | 'v1' | 'pay') is for what only front/main.js can do. */
export function wireTile(box, api, signal) {
  const on = (ev, f) => box.addEventListener(ev, f, { signal }), focus = (sel) => box.querySelector(sel)?.focus();
  const pool = (k, keys) => { if (k !== api.get().pool) api.set(pickPool(k)); if (keys) focus(`[data-pl="${k}"]`); };
  const go = () => {
    const input = box.querySelector('#sf-amt');
    const url = input && linkOf(api.get(), input);
    if (url) location.assign(url);
  };
  on('click', (e) => {
    const t = e.target.closest?.('[data-pl], #sf-go, [data-sfw], [data-sfv1], .coin[data-pk="sf-coin"]');
    if (!t) return;
    if (t.dataset.pl) pool(t.dataset.pl, e.detail === 0);
    else if (t.id === 'sf-go') go();
    else api.ask('sfw' in t.dataset ? 'withdraw' : 'sfv1' in t.dataset ? 'v1' : 'pay');
  });
  on('input', (e) => {
    if (e.target.id !== 'sf-amt') return;
    const s = api.get(), p = poolOf(s.pool);
    e.target.setCustomValidity('');
    if (!sfAmount(e.target.value, p, payOf(p, s.pay)[0]).error) amountSays(e.target, '');
    api.amount(e.target.value);
  });
  on('change', (e) => { if (e.target.id !== 'sf-coin') return; const s = api.get(), k = e.target.value; if (k === payOf(poolOf(s.pool), s.pay)[0]) return; api.set({ ...pickPool(s.pool, k) }); focus('.coin[data-pk="sf-coin"]'); });
  on('keydown', (e) => {
    if (e.target.id === 'sf-amt') { if (e.key === 'Enter') { e.preventDefault(); go(); } return; }
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key], row = e.target.closest?.('#hxd');
    if (!d || !row) return;
    e.preventDefault();
    const all = [...row.children];
    pool(all[(all.indexOf(e.target.closest('button')) + d + all.length) % all.length].dataset.pl, true);
  });
}

/* ---- in the page, until main.js is there ---- */
const FIGS = 'tacit-tile-v2', KEEP = 6 * 3600e3, MEM = 'tacit-hx-card-v1';
/** What the pools held and paid when this browser last read it, in words, for six hours: a card opened again shows it at once, and it is read again as it is shown.
 *  { sums: { sf, tide }, pts, by: { [pool]: { chip, gain, apr } } } */
export const keepFigs = (v) => { try { localStorage.setItem(FIGS, JSON.stringify({ ...v, at: Date.now() })); } catch { } };
function keptFigs() { try { const v = JSON.parse(localStorage.getItem(FIGS) || 'null'); return v?.by && Date.now() - v.at < KEEP ? v : null; } catch { return null; } }
/** The card as this module holds it. `live`: it was drawn by the build and is worked from here; `asked`: what opened it (a data-hx); `then`: what was pressed that only main.js can do. */
export const TILE = { ...START, figs: null, live: false, touched: false, asked: '', then: '', swap: null, stop() { } };
/** The swap card as /swap/ ships it (build/swap-first.html), until the card itself is there: the amount typed and the last thing pressed are kept in TILE.swap, { amt, press, at }, for
 *  front/main.js to hand to it. A round amount goes into the field at once, as it does in the card. */
function earlySwap(box) {
  const off = new AbortController(), on = { signal: off.signal }, it = TILE.swap = { amt: '', press: '', at: 0 };
  TILE.stop = () => off.abort();
  box.addEventListener('input', (e) => { if (e.target.id === 'amt') it.amt = e.target.value; }, on);
  box.addEventListener('click', (e) => {
    const b = e.target.closest('#hx-swap[data-first] :is(button, [role="button"]), [data-hxm]');
    if (!b || (b.dataset.hxm && !document.documentElement.dataset.hxFirst)) return;      // (the tabs are main.js's from its first drawing on)
    if (b.dataset.quick) { box.querySelector('#amt').value = it.amt = b.dataset.quick; return; }
    it.press = b.id ? `#${b.id}` : ['mode', 'slip'].filter((k) => b.dataset[k]).map((k) => `[data-${k}="${b.dataset[k]}"]`).join('');
    it.at = Date.now();
  }, on);
}
function early() {
  const root = document.documentElement, box = document.getElementById('hx-body');
  TILE.figs = keptFigs();
  if (root.dataset.hxFirst === 'swap' && box?.querySelector('#hx-swap[data-first] #amt')) return earlySwap(box);
  if (root.dataset.hxFirst !== 'starfish' || !box?.querySelector('#hxd')) return;
  TILE.live = true;
  const off = new AbortController(), on = { signal: off.signal };
  TILE.stop = () => off.abort();
  const draw = () => drawTile(box, TILE, TILE.figs);
  const set = (v) => { if (!v || tileKey({ ...TILE, ...v }) === tileKey(TILE)) return; Object.assign(TILE, v); draw(); };
  const ask = (spec) => { if (spec === 'shield' || spec?.startsWith('pool:')) { TILE.asked = spec; if (spec !== 'shield') set(pickPool(spec.slice(5))); } };
  try { const m = JSON.parse(localStorage.getItem(MEM) || 'null'), v = typeof m?.sfa === 'string' && pickPool(m.sfa, typeof m.sfp === 'string' ? m.sfp : ''); if (v) Object.assign(TILE, v); } catch { }
  if (TILE.figs || tileKey(TILE) !== tileKey(START)) draw();
  ask(window.__hxAsk);
  document.addEventListener('click', (e) => { ask(e.target.closest?.('.hero-go [data-hx]')?.dataset.hx); }, on);
  for (const ev of ['pointerdown', 'keydown']) box.addEventListener(ev, () => { TILE.touched = true; }, on);
  wireTile(box, { get: () => TILE, set, amount: (v) => { TILE.amt = v; }, ask: (what) => { TILE.then = what; } }, off.signal);      // its own code opens these: done when main.js is there
}
/* ---- the page the button leads to ---- */
const warmed = new Set();
/** What a page is made of, its scripts and styles by the list in its own head, less those this page has: fetched behind everything else, so the page itself is most of what is left to
 *  load when it is opened. Once for each page, and not where the browser is told to save data. Asking for the page also has the site's edge look for a newer one before it is needed. */
export async function warm(page) {
  if (!page || page === location.pathname || warmed.has(page) || navigator.connection?.saveData) return;
  warmed.add(page);
  const html = await fetch(page, { priority: 'low' }).then((r) => (r.ok ? r.text() : ''), () => '');
  for (const [, href] of html.matchAll(/<link rel="(?:modulepreload|stylesheet)" href="(\/[^"]+)"/g)) {
    if (!performance.getEntriesByName(new URL(href, location.href).href).length) fetch(href, { priority: 'low' }).then((r) => r.blob()).catch(() => {});
  }
}
if (typeof document !== 'undefined') {
  early();
  // once the card is opened or being used, whoever holds it, for the pool it then shows: heard on the window, after everything that draws the card for the same press
  window.addEventListener('click', (e) => {
    const k = e.target.closest?.('.hero-go [data-hx], #hx-body') && !e.target.closest('#sf-go') && document.querySelector('#hxd [aria-checked="true"]')?.dataset.pl;
    if (k) warm(poolOf(k).page || '/starfish/');
  }, { passive: true });
}
