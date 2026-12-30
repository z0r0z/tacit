// The gift link on the /starfish/ card, drawn by card.js: the sender's panel (make a link, see the links made, take one back) and the claimer's panel
// (open a link, see what it holds, move it to an address of their own). The keys and the rules are gift.js's; this file holds the words and the buttons.
//
// It keeps no secret longer than the screen needs it: the link's secret is in the address bar's fragment (a browser never sends that to a server), the PIN
// is typed by the claimer or derived from the sender's keys, and nothing here is written to storage but gift.js's record (which holds no secret).
import { V2_ASSETS, VALUE_DECIMALS, assetOf, classifyRecipient, formatValue, parseUnits } from '/starfish/wallet/starfish-v2.js?cb=43dc2af1';
import { findGifts, giftAt, giftContents, giftHash, giftUrl, makeGift, normalizePin, openGift, parseGiftHash, putGift, readGifts, sweepGift } from '/starfish/wallet/gift.js?cb=f7fd264e';

const CSS = `
.sfg { display: grid; gap: 14px; margin: 14px 0 0; font-size: 13px; line-height: 1.55; color: var(--ink); }
.sfg[hidden], .sfg [hidden] { display: none !important; }
.sfg h3 { margin: 0; font: 500 15px/1.35 var(--mono); }
.sfg h4 { margin: 0; font: 500 11px/1 var(--mono); letter-spacing: .16em; text-transform: uppercase; color: var(--mute); }
.sfg p { margin: 0; color: var(--mute); overflow-wrap: anywhere; }
.sfg .sfg-tile { display: grid; gap: 8px; padding: 12px 14px; background: color-mix(in srgb, var(--ink) 4.5%, var(--card)); border: 1px solid color-mix(in srgb, var(--ink) 4%, transparent); border-radius: 16px; }
.sfg .sfg-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.sfg .sfg-row > * { min-width: 0; }
.sfg label { display: grid; gap: 4px; font-size: 12px; color: var(--mute); }
.sfg input[type="text"]:not(.amt), .sfg input:not([type]):not(.amt) { width: 100%; min-width: 0; padding: 8px 0 4px; font: inherit; font-size: 16px; color: var(--ink); background: none; border: 0; border-bottom: 1px solid var(--hair-2); border-radius: 0; outline: none; text-overflow: ellipsis; }
.sfg input:not(.amt):focus-visible { border-bottom-color: var(--kem); }
.sfg input[readonly] { font-size: 12.5px; color: var(--ink); }
.sfg input.sfg-pin { font: 500 20px/1.2 var(--mono); letter-spacing: .12em; text-transform: uppercase; }
.sfg button:not(.sfc-coin, [role="option"], .sfg-max) { display: flex; align-items: center; justify-content: center; min-height: 44px; padding: 8px 14px; font: inherit; font-size: 13px; line-height: 1.3; color: var(--ink); background: none; border: 1px solid var(--hair-2); border-radius: 14px; cursor: pointer; text-align: center; transition: border-color .2s ease, opacity .2s ease; }
.sfg button:not(.sfc-coin, [role="option"], .sfg-max):hover:not(:disabled), .sfg button:not(.sfc-coin, [role="option"], .sfg-max):focus-visible { border-color: var(--kem); }
.sfg button:disabled { opacity: .5; cursor: default; }
.sfg button.sfg-go { width: 100%; min-height: 54px; font: 500 15px/1.3 var(--mono); color: var(--card); background: var(--ink); border-color: var(--ink); border-radius: 16px; }
.sfg button.sfg-go:disabled { color: color-mix(in srgb, var(--ink) 70%, var(--card)); background: color-mix(in srgb, var(--ink) 6%, transparent); border-color: var(--hair-2); }
.sfg button.sfg-link { width: fit-content; min-height: 30px; padding: 4px 0; font-size: 12px; border: 0; border-radius: 0; text-decoration: underline; text-underline-offset: 3px; justify-self: start; }
.sfg button.sfg-small { min-height: 32px; padding: 4px 12px; font-size: 12px; border-radius: 999px; flex: none; }
.sfg .sfg-seg { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
.sfg .sfg-seg button { min-height: 40px; font-size: 12.5px; }
.sfg .sfg-seg button[aria-pressed="true"] { border-color: var(--kem); background: color-mix(in srgb, var(--kem) 10%, transparent); }
.sfg .sfg-check { display: flex; align-items: flex-start; gap: 10px; font-size: 12.5px; color: var(--ink); cursor: pointer; }
.sfg .sfg-check input { flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--kem); }
.sfg .sfg-check small { display: block; margin-top: 2px; font-size: 11.5px; color: var(--mute); }
.sfg .sfg-big { margin: 0; font: 500 28px/1.15 var(--mono); color: var(--ink); overflow-wrap: anywhere; }
.sfg .sfg-quote { white-space: pre-line; }
.sfg .sfg-say { padding: 10px 12px; color: var(--ink); background: color-mix(in srgb, var(--ink) 4%, transparent); border-left: 2px solid var(--kem); overflow-wrap: anywhere; }
.sfg .sfg-say:empty { display: none; }
.sfg .sfg-say[data-bad] { border-left-color: var(--orange, #f7931a); }
.sfg .sfg-made { display: grid; gap: 10px; padding: 14px; border: 1px solid color-mix(in srgb, var(--kem) 45%, transparent); border-radius: 16px; background: color-mix(in srgb, var(--kem) 7%, transparent); }
.sfg .sfg-pinbox { display: grid; gap: 2px; }
.sfg .sfg-pinbox b { font: 500 22px/1.2 var(--mono); letter-spacing: .14em; color: var(--ink); }
.sfg .sfg-fine { font-size: 11.5px; line-height: 1.55; }
.sfg ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.sfg li { display: grid; gap: 8px; padding: 10px 12px; border: 1px solid var(--hair-2); border-radius: 14px; min-width: 0; }
.sfg li > .sfg-row { justify-content: space-between; align-items: baseline; }
.sfg li b { font-weight: 500; color: var(--ink); }
.sfg li small { color: var(--mute); }
.sfg li .sfg-acts { display: flex; flex-wrap: wrap; gap: 8px; }
.sfg .sfg-coin { display: inline-block; margin-right: .45em; animation: sfg-bob 2.4s ease-in-out infinite; }
@keyframes sfg-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { .sfg .sfg-coin { animation: none; } }
`;

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...kids.filter((x) => x != null && x !== false));
  return e;
};
export function injectCss() { if (!document.getElementById('sfg-css')) document.head.append(el('style', { id: 'sfg-css' }, CSS)); }

const WAIT = 'usually in about 20 minutes';
const fmt = (units, asset) => `${formatValue(BigInt(units), 8)} ${asset.symbol}`;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const said = (e) => (typeof e === 'string' ? e : String(e?.message || e));
// An Ethereum node that would not answer (a refusal of old records, a rate limit, a slow or dropped connection) is no fault of the gift or of the person, so the node's own notice is never put on the
// screen: a claimer is told the page reads again by itself, and a read the person started is told to try again in a minute.
export const readTrouble = (e) => !!e && (!!e.rpc || Array.isArray(e.all) || /archive requests|personal token|rate.?limit|too many requests|\bhttp (4\d\d|5\d\d)\b|did not answer|no rpc url|too few ethereum endpoints|timed? ?out|failed to fetch|load failed|networkerror/i.test(said(e)));
const SLOW = 'Reading the chain is taking longer than usual. This page tries again by itself.';
const AGAIN = 'Ethereum did not answer just now. Try again in a minute.';
const UNREAD = 'What is on its way to this gift could not be read just now. Try again in a minute.';
/// The smallest gift is FEE_MARGIN times the fee it costs to claim. That fee moves with gas while a link waits for its block, and a gift that only just covers it can be left with nothing to claim
/// when the fee rises; twice leaves room for it to double. (A link nobody can afford to open can still be taken back by its sender, but nobody should have to.)
export const FEE_MARGIN = 2n;
export const smallestGift = (fee) => (fee == null ? null : fee * FEE_MARGIN);
const TIMES = FEE_MARGIN === 2n ? 'twice' : `${FEE_MARGIN} times`;
const mounted = new WeakMap();
// Text a reader may want to copy: the clipboard where the browser allows it, otherwise the field selected for a copy by hand.
async function copy(text, button, field) {
  try { await navigator.clipboard.writeText(text); const was = button.textContent; button.textContent = 'Copied'; setTimeout(() => { button.textContent = was; }, 1600); }
  catch { field?.focus(); field?.select?.(); button.textContent = 'Press copy now'; setTimeout(() => { button.textContent = 'Copy'; }, 2400); }
}
const when = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

/// What the claimer is told about the claim, as one place for the words and the arithmetic. `have` is the gift's worth, `send` the most one move can send (both value units, from
/// gift.js's giftContents), `fee` what a move costs; `partial`: the gift sits in more notes than one move takes. An exit pays out its worth less 10 bps, rounded up.
export function claimQuote({ have, send, fee, asset, partial = false, exit = false }) {
  if (fee == null) return { ok: false, text: 'Getting the Starfish fee…' };
  if (send <= 0n) return { ok: false, net: 0n, text: `This gift is no more than the ${fmt(fee, asset)} fee for moving it, so there is nothing to claim.` };
  const lands = exit ? send - (send + 999n) / 1000n : send;
  const lines = [`Fee ${fmt(fee, asset)}, taken from the gift`, exit ? `About ${fmt(lands, asset)} lands on Ethereum, after the 0.1% exit fee` : `About ${fmt(send, asset)} lands in the wallet you name`];
  if (partial) lines.push(`The gift sits in several notes and one move takes up to ${fmt(send, asset)}. Claim again for the rest.`);
  return { ok: true, net: send, lands, text: lines.join('\n') };
}

// ───────────── the sender ─────────────

/// Draws the sender's panel into `root`. env: { wallet(), root(), factory, ready(), connect(), fee(assetId), balances(), lock(on), cheer(el), plain(e), origin, leave(), asset?, amount? }.
/// Called again it only refreshes what changes (balance, fee, connection): what the reader is typing stays.
// ───────────── the token dropdown: the card's own (icon, symbol, chevron, a menu of the tokens) with its keys ─────────────
// It wears the card's classes (sfc-pick, sfc-coin, sfc-menu), so it looks and moves like the one above it in the light and the dark. The options carry data-gift-asset, not
// data-asset: the card listens to every click inside it for data-asset, data-pct and data-tab, and a gift panel must not press those.
const SUB = { eth: 'Ether', tac: 'Tacit', dai: 'Dai', wsteth: 'Lido staked ETH' };
const SVG = 'http://www.w3.org/2000/svg';
const icon = (key) => { const s = document.createElementNS(SVG, 'svg'), u = document.createElementNS(SVG, 'use'); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', `#tk-${key}`); s.append(u); return s; };
function tokenPick({ get, set }) {
  const now = () => assetOf(get());
  const ico = icon(now().key), sym = el('b', {});
  const coin = el('button', { type: 'button', class: 'sfc-coin', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' }, ico, el('span', { class: 'vh' }, 'Token: '), sym, el('i', { 'aria-hidden': 'true' }));
  const opts = V2_ASSETS.map((a) => el('button', { type: 'button', role: 'option', tabindex: '-1', 'data-gift-asset': a.key, 'aria-selected': 'false' }, icon(a.key), el('span', {}, el('b', {}, a.symbol), el('small', {}, SUB[a.key] || a.name))));
  const menu = el('div', { class: 'sfc-menu', role: 'listbox', 'aria-label': 'Token', hidden: true }, ...opts);
  const node = el('div', { class: 'sfc-pick' }, coin, menu);
  const show = (on) => { menu.hidden = !on; coin.setAttribute('aria-expanded', String(on)); if (on) opts[Math.max(0, V2_ASSETS.findIndex((a) => a.id === get()))].focus({ preventScroll: true }); };
  coin.addEventListener('click', () => show(menu.hidden));
  coin.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); show(true); } });
  menu.addEventListener('click', (e) => {
    const o = e.target.closest('[role="option"]');
    if (!o) return;
    show(false);
    set(V2_ASSETS.find((a) => a.key === o.dataset.giftAsset).id);
    if (e.detail) document.activeElement?.blur?.(); else coin.focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Tab') { show(false); return; }
    if (e.key === 'Escape') { e.preventDefault(); show(false); coin.focus(); return; }
    const i = opts.indexOf(document.activeElement), n = opts.length;
    let to = { ArrowDown: (i + 1) % n, ArrowUp: (i + n - 1) % n, Home: 0, End: n - 1 }[e.key];
    if (to == null && e.key.length === 1 && e.key !== ' ') to = opts.findIndex((o) => o.dataset.giftAsset.startsWith(e.key.toLowerCase()));
    if (to == null || to < 0) return;
    e.preventDefault(); opts[to].focus();
  });
  // a tap outside closes it; the listener goes when the panel does
  const away = (e) => { if (!node.isConnected) { document.removeEventListener('pointerdown', away); return; } if (!menu.hidden && !node.contains(e.target)) show(false); };
  document.addEventListener('pointerdown', away);
  const paint = (busy) => {
    const a = now();
    ico.firstChild.setAttribute('href', `#tk-${a.key}`);
    node.closest('.sfc-tile')?.setAttribute('data-coin', a.key);      // (the breath of its colour behind it)
    sym.textContent = a.symbol;
    for (const o of opts) o.setAttribute('aria-selected', String(o.dataset.giftAsset === a.key));
    coin.disabled = !!busy;
    if (busy) show(false);
  };
  paint(false);
  return { node, paint };
}

export function mountMakeGift(root, env) {
  let m = mounted.get(root);
  if (m) { m.env = env; m.sync(); return m; }
  injectCss();
  const S = { asset: Number(env.asset) || 1, text: env.amount || '', pinned: true, busy: false, msg: '', bad: false, made: null, short: null, shortFor: null, rows: [], detail: null, looking: false, finding: false };
  root.classList.add('sfg');
  const genv = () => ({ wallet: () => m.env.wallet(), root: () => m.env.root(), factory: m.env.factory });
  const say = (text, bad = false) => { S.msg = text || ''; S.bad = bad; paintSay(); };

  const back = el('button', { type: 'button', class: 'sfg-link', onclick: () => { if (!S.busy) m.env.leave?.(); } }, '← Back to send');
  const tokens = tokenPick({ get: () => S.asset, set: (id) => { if (!S.busy) { S.asset = id; sync(); } } });
  const amt = el('input', { class: 'amt sfg-amt', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', 'aria-label': 'Gift amount', value: S.text, oninput: () => { S.text = amt.value; sync(); } });
  const avail = el('span', {});
  const maxBtn = el('button', { type: 'button', class: 'sfg-max', onclick: () => { const m2 = maxUnits(); if (m2 != null) { S.text = formatValue(m2, 8); amt.value = S.text; sync(); } } }, 'Max');
  const pctRow = el('div', { class: 'sfc-pct' }, avail, el('span', { class: 'sfc-pcts' }, maxBtn));
  const pinBox = el('input', { type: 'checkbox', checked: true, onchange: () => { S.pinned = pinBox.checked; sync(); } });
  const quoteP = el('p', { class: 'sfg-quote', 'aria-live': 'polite' });
  const go = el('button', { type: 'button', class: 'sfg-go', onclick: () => create() }, 'Connect wallet');
  const sayP = el('p', { class: 'sfg-say', role: 'status' });
  const paintSay = () => { sayP.textContent = S.msg; sayP.toggleAttribute('data-bad', S.bad); };

  const madeBox = el('div', { class: 'sfg-made', hidden: true });
  const list = el('ul', { 'aria-label': 'Gift links you made' });
  const listHead = el('div', { class: 'sfg-row' }, el('h4', {}, 'Your gift links'));
  const findBtn = el('button', { type: 'button', class: 'sfg-link', onclick: () => find() }, 'Find my gift links');
  const listWrap = el('div', { class: 'sfg-tile', hidden: true }, listHead, list, findBtn, el('p', { class: 'sfg-fine' }, 'This list is kept on this device. A link is made again from your wallet, so a gift is never lost with the list: “Find my gift links” looks for them with your wallet alone, and takes a few minutes.'));

  root.append(
    back,
    el('h3', {}, 'Send a gift link'),
    el('p', {}, 'For someone with no Starfish wallet yet. You get a link, and whoever opens it can move the gift to a wallet or an Ethereum address of their own. Sending and claiming are both ordinary private payments.'),
    el('div', { class: 'sfc-tile' },
      el('span', { class: 'sfc-fh' }, 'Gift'),
      el('div', { class: 'sfc-fm' }, el('span', { class: 'sfc-amtbox' }, amt), tokens.node),
      pctRow),
    el('label', { class: 'sfg-check' }, pinBox, el('span', {}, 'Ask for a PIN', el('small', {}, 'Recommended. You get an 8-character PIN to tell them another way, so the link alone opens nothing.'))),
    quoteP,
    go,
    sayP,
    madeBox,
    listWrap,
    el('p', { class: 'sfg-fine' }, 'Anyone who has the link (and its PIN) can take the gift, so send it only to the person it is for. Until it is claimed you can take it back.'));

  const unitsOf = () => { try { return S.text.trim() ? parseUnits(S.text, VALUE_DECIMALS) : null; } catch { return null; } };
  const feeNow = () => m.env.fee(S.asset);
  // null while the balances are still being read; once they are, a token the wallet holds none of is 0 (the map lists only what is held)
  const balanceNow = () => { const b = m.env.balances?.(); return !b ? null : b[S.asset] != null ? BigInt(b[S.asset]) : 0n; };
  const maxUnits = () => { const b = balanceNow(), f = feeNow(); if (b == null || f == null) return null; return b > f ? b - f : 0n; };
  const problem = () => {
    const a = assetOf(S.asset), u = unitsOf(), f = feeNow(), b = balanceNow();
    if (!S.text.trim()) return { hint: true, text: 'Enter an amount.' };
    if (u == null) return { text: /^\d*,\d*$/.test(S.text) ? 'Use a dot for decimals, like 0.5.' : 'Enter the amount in digits, like 0.5.' };
    if (u <= 0n) return { hint: true, text: 'Enter an amount.' };
    if (f == null) return { hint: true, text: 'Getting the Starfish fee…' };
    if (u < smallestGift(f)) return { text: `A gift has to be at least ${fmt(smallestGift(f), a)}: ${TIMES} the ${fmt(f, a)} fee to claim it, so it can still be claimed if the fee goes up.` };
    if (b != null && u + f > b) return { text: `That is more than your private balance: ${fmt(b, a)}, and the fee is ${fmt(f, a)}.` };
    return null;
  };
  function paintQuote() {
    const a = assetOf(S.asset), u = unitsOf(), f = feeNow(), p = problem();
    if (f == null) { quoteP.textContent = 'Getting the fee…'; return; }
    if (p && !p.hint) { quoteP.textContent = p.text; return; }
    if (!u) { quoteP.textContent = `Fee ${fmt(f, a)} to send it, and the same again for them to claim it, taken from the gift.\nThe smallest gift is ${fmt(smallestGift(f), a)}, ${TIMES} that fee, so it can still be claimed if the fee goes up.\nIt lands in about 20 minutes.`; return; }
    quoteP.textContent = `You pay ${fmt(u + f, a)}: the gift and a ${fmt(f, a)} fee.\nThey get about ${fmt(u - f, a)} after the fee to claim it.${u < f * 4n ? '\nThat fee is a large part of such a small gift.' : ''}`;
  }
  function paintMade() {
    const made = S.made;
    madeBox.hidden = !made;
    if (!made) { madeBox.replaceChildren(); return; }
    if (madeBox.dataset.key === made.key) return;
    madeBox.dataset.key = made.key;
    const link = el('input', { readonly: true, value: made.url, 'aria-label': 'Gift link', onfocus: (e) => e.target.select() });
    const copyLink = el('button', { type: 'button', class: 'sfg-small', onclick: () => copy(made.url, copyLink, link) }, 'Copy');
    const kids = [el('h4', {}, `Your gift link · ${made.text}`), el('div', { class: 'sfg-row' }, link, copyLink)];
    if (made.pin) {
      const copyPin = el('button', { type: 'button', class: 'sfg-small', onclick: () => copy(made.pin, copyPin) }, 'Copy');
      kids.push(el('div', { class: 'sfg-pinbox' }, el('span', { class: 'sfg-fine' }, 'PIN: tell them this another way'), el('div', { class: 'sfg-row' }, el('b', {}, made.pin), copyPin)));
    }
    kids.push(el('p', { class: 'sfg-fine' }, `It works once its block lands (${WAIT}). Until then they see that it is on its way. You can close this page now.`));
    madeBox.replaceChildren(...kids);
  }
  function sync() {
    const w = m.env.wallet(), a = assetOf(S.asset), b = balanceNow();
    tokens.paint(S.busy);
    avail.textContent = !w ? '' : b == null ? 'Reading your private balance…' : `Private balance ${fmt(b, a)}`;
    const most = maxUnits(), least = smallestGift(feeNow());
    maxBtn.hidden = !w || most == null || least == null || most < least;   // under the smallest gift Max would only fill in an amount that is then turned down
    maxBtn.disabled = S.busy;
    pctRow.hidden = !w;
    amt.dataset.len = amt.value.length > 11 ? 'longer' : amt.value.length > 6 ? 'long' : '';   // the card's own shrink for a long figure
    amt.disabled = pinBox.disabled = S.busy;
    paintQuote();
    const p = w ? problem() : null;
    go.disabled = S.busy || (!!w && !S.made && !!p);
    go.textContent = !w ? 'Connect wallet' : S.busy ? 'Working…' : S.made ? 'Make another gift link' : 'Create gift link';
    paintMade();
    paintSay();
    paintList();
    if (w !== S.shortFor) {
      // a different wallet (or the first one): what belongs to the last one goes, and this one's record is read once
      Object.assign(S, { shortFor: w, short: null, rows: [], detail: null, made: null });
      if (w) w.shortAddress().then((short) => { if (S.shortFor !== w) return; S.short = short; refreshRows(); sync(); }, () => {});
    }
  }
  const refreshRows = () => { S.rows = S.short ? readGifts(S.short).sort((x, y) => y.i - x.i) : []; };

  async function create() {
    if (S.busy) return;
    const w = m.env.wallet();
    if (!w) { m.env.connect(); return; }
    if (S.made) { S.made = null; S.text = ''; amt.value = ''; madeBox.dataset.key = ''; say(''); sync(); amt.focus(); return; }   // the next gift starts from an empty form, and sends nothing yet
    const p = problem();
    if (p) { say(p.text, !p.hint); return; }
    const a = assetOf(S.asset), u = unitsOf(), f = feeNow(), pinned = S.pinned;
    S.busy = true; m.env.lock(true); say('Proving on this device…'); sync();
    await sleep(30);   // the line above paints before the proof takes the page's thread
    let revealed = false;
    const reveal = (gift) => {
      if (revealed) return; revealed = true;
      S.made = { key: `${gift.index}:${Date.now()}`, url: giftUrl(m.env.origin, gift.link), pin: gift.pin || '', text: `${fmt(u, a)}` };
      refreshRows();
      say('Sent. The link works once its block lands.');
      m.env.lock(false); m.env.cheer?.(go);
      sync();
    };
    try {
      const gift = await makeGift(genv(), { asset: a.id, amount: u, pinned }, {
        onStage: (stage, info, g) => {
          if (stage === 'accepted') reveal(g);
          else if (stage === 'fee') say('Checking the fee…');
          else if (stage === 'proof') say(info?.fits === false ? 'Proving again…' : 'Proved. Sending…');
          else if (stage === 'retrying') say('Trying again…');
          else if (stage === 'warning' && info?.message) say(info.message, true);
        },
        // the fee shown above, with a margin for a quote that moved while proving: anything higher is asked about in plain words
        confirm: (info) => (f != null && BigInt(info.fee) <= f * 3n / 2n + 10n) || globalThis.confirm(`The fee for this gift is now ${fmt(BigInt(info.fee), a)}, more than the ${f == null ? 'quote' : fmt(f, a)} shown. Continue?`),
      });
      reveal(gift);
    } catch (e) {
      // an error after the node took the spend is the wait for its block giving up: the link stands. A refusal takes it back down.
      if (!revealed || e?.refused) { S.made = null; refreshRows(); say(m.env.plain ? m.env.plain(e) : said(e), true); }
    } finally {
      S.busy = false; m.env.lock(false); m.env.refresh?.(); sync();
    }
  }

  // ── the links made so far ──
  function paintList() {
    listWrap.hidden = !S.short;
    const key = JSON.stringify([S.rows, S.detail], (k, v) => (typeof v === 'bigint' ? String(v) : v));
    if (list.dataset.key === key) return;
    list.dataset.key = key;
    list.replaceChildren(...(S.rows.length ? S.rows.map(row) : [el('li', {}, el('small', {}, 'No gift links made on this device.'))]));
  }
  const stateText = (r) => (r.state === 'failed' ? 'Not sent' : r.state === 'sending' ? 'Not finished: press Check' : 'Sent');
  function row(r) {
    const a = assetOf(r.asset), d = S.detail?.[r.i];
    const acts = el('div', { class: 'sfg-acts' },
      el('button', { type: 'button', class: 'sfg-small', onclick: () => showLink(r) }, 'Show link'),
      el('button', { type: 'button', class: 'sfg-small', onclick: () => check(r) }, 'Check'),
      d?.have != null && d.have > 0n ? el('button', { type: 'button', class: 'sfg-small', onclick: () => takeBack(r, d.have) }, 'Take back') : null);
    const kids = [el('div', { class: 'sfg-row' }, el('b', {}, fmt(r.amount, a)), el('small', {}, `${stateText(r)}${r.at ? ` · ${when(r.at)}` : ''}${r.pinned ? ' · PIN' : ''}`)), acts];
    if (d?.text) kids.push(el('small', {}, d.text));
    if (d?.url) {
      const f2 = el('input', { readonly: true, value: d.url, 'aria-label': 'Gift link', onfocus: (e) => e.target.select() });
      const c2 = el('button', { type: 'button', class: 'sfg-small', onclick: () => copy(d.url, c2, f2) }, 'Copy');
      kids.push(el('div', { class: 'sfg-row' }, f2, c2));
      if (d.pin) kids.push(el('small', {}, `PIN ${d.pin}`));
    }
    return el('li', {}, ...kids);
  }
  const setDetail = (i, patch) => { S.detail = { ...(S.detail || {}), [i]: { ...(S.detail?.[i] || {}), ...patch } }; sync(); };
  async function showLink(r) {
    try {
      const g = await giftAt(genv(), r.i, r.pinned);
      setDetail(r.i, { url: giftUrl(m.env.origin, g.link), pin: g.pin || '' });
    } catch (e) { setDetail(r.i, { text: said(e) }); }
  }
  async function check(r) {
    if (S.looking) return;
    S.looking = true; setDetail(r.i, { text: 'Reading the chain for this gift…', have: null });
    try {
      const a = assetOf(r.asset), g = await giftAt(genv(), r.i, r.pinned), c = await giftContents(g.adapter);
      const have = c.have[a.id] ?? 0n, coming = c.coming[a.id] ?? 0n;   // `coming` is in balance terms (10 bps under the gift's worth), so no figure is given for it
      setDetail(r.i, have > 0n ? { have, text: `Waiting to be claimed: ${fmt(have, a)}.` } : coming > 0n ? { have: null, text: `On its way. It lands in a block (${WAIT}).` } : { have: null, text: r.state === 'failed' ? 'Nothing was sent.' : c.unread ? UNREAD : 'Nothing is left here: it was claimed, or it never went out.' });
    } catch (e) { setDetail(r.i, { text: readTrouble(e) ? AGAIN : m.env.plain ? m.env.plain(e) : said(e) }); }
    S.looking = false;
  }
  async function takeBack(r, have) {
    if (S.busy) return;
    const w = m.env.wallet(), a = assetOf(r.asset);
    S.busy = true; m.env.lock(true); setDetail(r.i, { text: 'Proving on this device…' });
    await sleep(30);
    try {
      const g = await giftAt(genv(), r.i, r.pinned), f = m.env.fee(a.id);
      const res = await sweepGift(g.adapter, { asset: a.id, to: await w.address(), feeUnits: f, hooks: {
        onStage: (stage) => { if (stage === 'accepted') { setDetail(r.i, { have: null, text: `Taken back. It returns to your private balance when its block lands (${WAIT}).` }); m.env.lock(false); } },
        confirm: (info) => f != null && BigInt(info.fee) <= f * 3n / 2n + 10n,
      } });
      // taken and then refused: nothing moved, so it can be asked again
      if (res?.receipt?.status === 'refused') setDetail(r.i, { have, text: 'The leader refused this, so nothing was taken back. The gift is still behind its link.' });
    } catch (e) { setDetail(r.i, { text: m.env.plain ? m.env.plain(e) : said(e) }); }
    S.busy = false; m.env.lock(false); m.env.refresh?.(); sync();
  }
  // From the keys alone: every gift number the chain says this wallet could have used, whether or not this device remembers it.
  async function find() {
    if (S.busy || S.finding || !S.short) return;
    S.finding = true; findBtn.disabled = true; say('Looking through your gift numbers…');
    try {
      const found = await findGifts(genv(), { onStep: (i, of) => say(`Checking gift ${i + 1} of ${of + 1}…`) });
      const known = new Set(readGifts(S.short).map((r) => r.i + (r.pinned ? 'p' : '')));
      let added = 0;
      for (const f of found) {
        const asset = Number(Object.keys(f.have)[0]);
        if (!known.has(f.index + (f.pinned ? 'p' : ''))) { putGift(S.short, { i: f.index, asset, amount: String(f.have[asset]), pinned: f.pinned, at: 0, state: 'sent' }); added++; }
      }
      refreshRows();
      say(found.length ? `Found ${found.length} gift${found.length === 1 ? '' : 's'} still unclaimed${added ? `, ${added} of them new to this device` : ''}.` : 'No unclaimed gifts found.');
    } catch (e) { say(readTrouble(e) ? AGAIN : m.env.plain ? m.env.plain(e) : said(e), !readTrouble(e)); }
    S.finding = false; findBtn.disabled = false; sync();
  }

  m = { env, state: S, sync };
  mounted.set(root, m);
  sync();
  return m;
}

// ───────────── the claimer ─────────────

/// Draws the claimer's panel into `root` for the link in `hash` (the address bar's fragment). env as for the sender, plus done(): the link is spent and
/// may leave the address bar. Opening a link reads the chain as the gift's one-time wallet: it asks nothing of the reader's own wallet.
export function mountClaimGift(root, env, hash) {
  let m = mounted.get(root);
  if (m) { m.env = env; m.sync(); return m; }
  injectCss();
  const link = parseGiftHash(hash);
  const S = { link, pin: '', phase: link ? (link.pinned ? 'pin' : 'opening') : 'bad', adapter: null, have: {}, send: {}, partial: {}, coming: {}, asset: null, dest: 'mine', to: '', mine: null, busy: false, msg: '', bad: false, checking: false, done: null, timer: null };
  root.classList.add('sfg');
  const say = (text, bad = false) => { S.msg = text || ''; S.bad = bad; sayP.textContent = S.msg; sayP.toggleAttribute('data-bad', bad); };
  const genv = () => ({ wallet: () => m.env.wallet(), root: () => m.env.root(), factory: m.env.factory });

  const lead = el('p', {}, 'Someone sent you money on Starfish. This page opens it on your device: the link’s secret stays in your browser.');
  const pinIn = el('input', { class: 'sfg-pin', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXX-XXXX', maxlength: '12', 'aria-label': 'Gift PIN', oninput: () => { S.pin = pinIn.value; sync(); }, onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); open(); } } });
  const pinGo = el('button', { type: 'button', class: 'sfg-go', onclick: () => open() }, 'Open the gift');
  const pinSec = el('div', { class: 'sfg-tile' }, el('label', {}, 'This gift has a PIN. The sender gave it to you apart from the link.', pinIn), pinGo);
  const lookP = el('p', { 'aria-live': 'polite' });
  const big = el('p', { class: 'sfg-big' });
  const quoteP = el('p', { class: 'sfg-quote', 'aria-live': 'polite' });
  const segMine = el('button', { type: 'button', onclick: () => chooseMine() }, 'My Starfish wallet');
  const segOther = el('button', { type: 'button', onclick: () => { S.dest = 'other'; sync(); toIn.focus(); } }, 'Another address');
  const toIn = el('input', { autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'name.wei, tacit2:… or 0x…', 'aria-label': 'Where to send it', oninput: () => { S.to = toIn.value; sync(); } });
  const toLabel = el('label', {}, 'Send it to', toIn);
  const toNote = el('p', { class: 'sfg-fine' });
  const claim = el('button', { type: 'button', class: 'sfg-go', onclick: () => doClaim() }, 'Claim');
  const giftSec = el('div', { class: 'sfg-tile' },
    el('h4', {}, 'Your gift'), big, quoteP,
    el('div', { class: 'sfg-seg', role: 'group', 'aria-label': 'Where it goes' }, segMine, segOther),
    toLabel, toNote, claim);
  const sayP = el('p', { class: 'sfg-say', role: 'status' });
  const again = el('button', { type: 'button', class: 'sfg-link', onclick: () => (S.adapter ? look(true) : open()) }, 'Check again');
  const useCard = el('button', { type: 'button', class: 'sfg-link', onclick: () => m.env.leave?.() }, 'Use the card instead');

  root.append(
    el('h3', {}, el('span', { class: 'sfg-coin', 'aria-hidden': 'true' }, '✦'), 'A private gift for you'),
    lead, pinSec, lookP, giftSec, sayP, again,
    el('p', { class: 'sfg-fine' }, 'Whoever holds this link can take the gift, so keep it to yourself. The person who sent it can take it back until you claim it.'),
    useCard);

  const asset = () => (S.asset != null ? assetOf(S.asset) : null);
  const feeNow = () => (S.asset != null ? m.env.fee(S.asset) : null);
  const destKind = () => {
    if (S.dest === 'mine') return m.env.wallet() ? { kind: 'mine' } : null;
    const t = S.to.trim();
    if (!t) return null;
    const c = classifyRecipient(t);
    if (c.kind === 'v2-short' || c.kind === 'v2-whole') return { kind: 'private', to: t };
    if (c.kind === 'name' && /\.(g?wei|eth)$/i.test(t)) return { kind: 'private', to: t };
    if (c.kind === 'ethereum') return { kind: 'ethereum', to: t };
    return { kind: 'bad', text: c.label };
  };
  function sync() {
    const has = S.asset != null && (S.have[S.asset] ?? 0n) > 0n;
    // a mistyped PIN opens a wallet that holds nothing and raises no error, so the box stays until a gift shows, is on its way, or is claimed: the PIN is typed again here
    pinSec.hidden = !(S.phase === 'pin' || (S.link?.pinned && S.phase === 'open' && !has && !Object.keys(S.coming).length && !S.done));
    pinGo.disabled = !normalizePin(S.pin);
    lookP.hidden = !lookP.textContent || S.phase === 'pin' || S.phase === 'bad' || has || !!S.done;
    giftSec.hidden = !has || !!S.done;
    again.hidden = !(S.phase === 'open' && !has && !S.done) || S.checking;
    lead.hidden = S.phase === 'bad';
    if (S.phase === 'bad') { lookP.hidden = false; lookP.textContent = 'This gift link is not complete. Ask the sender to send it again, whole: it is a long address that ends in .0 or .1.'; }
    if (has) {
      const a = asset(), have = S.have[S.asset], d = destKind(), exit = d?.kind === 'ethereum';
      big.textContent = fmt(have, a);
      const q = claimQuote({ have, send: S.send[S.asset] ?? 0n, fee: feeNow(), asset: a, partial: !!S.partial[S.asset], exit });
      quoteP.textContent = q.text;
      segMine.setAttribute('aria-pressed', String(S.dest === 'mine'));
      segOther.setAttribute('aria-pressed', String(S.dest === 'other'));
      toLabel.hidden = toNote.hidden = S.dest !== 'other';
      toNote.textContent = !d ? '' : d.kind === 'bad' ? d.text : d.kind === 'ethereum' ? 'This pays an Ethereum address in public: the amount and the address can be seen.' : 'This pays a Starfish wallet privately.';
      const connected = !!m.env.wallet();
      claim.disabled = S.busy || !q.ok || (S.dest === 'mine' ? false : !d || d.kind === 'bad');
      claim.textContent = S.busy ? 'Working…' : S.dest === 'mine' && !connected ? 'Connect wallet to claim' : 'Claim';
      segMine.disabled = segOther.disabled = pinIn.disabled = S.busy;
    }
    if (S.done) { giftSec.hidden = true; lookP.hidden = false; lookP.textContent = S.done; }
  }

  async function chooseMine() {
    S.dest = 'mine'; sync();
    if (!m.env.wallet() && !S.busy) { m.env.connect(); }
  }
  async function open() {
    if (S.busy || S.phase === 'looking') return;
    if (S.link.pinned && !normalizePin(S.pin)) { say('A PIN has eight letters and numbers, like 7H2K-9QXM.', true); return; }
    S.phase = 'looking'; say(''); lookP.textContent = S.link.pinned ? 'Opening with your PIN… this takes a moment.' : 'Opening…'; sync();
    try {
      await m.env.ready();
      S.adapter = await openGift(genv(), S.link, S.link.pinned ? S.pin : '');
      S.phase = 'open';
      await look(true);
    } catch (e) {
      S.phase = S.link.pinned ? 'pin' : 'open'; lookP.textContent = ''; say(readTrouble(e) ? AGAIN : m.env.plain ? m.env.plain(e) : said(e), !readTrouble(e)); sync();
    }
  }
  async function look(force = false) {
    if (!S.adapter || S.checking || S.done || S.busy) return;
    if (!force && document.hidden) { schedule(); return; }
    S.checking = true; lookP.textContent = 'Reading the chain… the first time this takes a few seconds.'; sync();
    const adapter = S.adapter;
    try {
      const c = await giftContents(adapter);
      if (S.adapter !== adapter) { S.checking = false; return look(true); }      // another PIN was opened meanwhile: this answer is not about it
      S.slow = 0;
      S.have = c.have; S.send = c.send; S.partial = c.partial; S.coming = c.coming;
      const ids = Object.keys(c.have).map(Number);
      S.asset = ids.length ? ids.sort((x, y) => (c.have[y] > c.have[x] ? 1 : -1))[0] : Object.keys(c.coming).length ? Number(Object.keys(c.coming)[0]) : null;
      const has = S.asset != null && (c.have[S.asset] ?? 0n) > 0n;
      // a read never wipes an error: a failed claim is read again at once, and its reason has to stay on screen
      if (has) { lookP.textContent = ''; if (!S.bad) say(''); if (m.env.fee(S.asset) == null) m.env.refresh?.(); }
      else if (Object.keys(c.coming).length) lookP.textContent = `A gift is on its way to this link. It can be claimed once its block lands (${WAIT}). This page checks again by itself.`;
      else if (c.unread) lookP.textContent = SLOW;   // not known to be empty: the next read is the answer
      else lookP.textContent = S.link.pinned ? 'Nothing is here. If the PIN is right, the gift was already claimed, or has not been sent yet. A wrong PIN also shows nothing.' : 'Nothing is here yet: the gift was already claimed, or has not been sent yet.';
      schedule();
    } catch (e) {
      // nothing in red for a node that did not answer: the next read is the answer, sooner at first
      if (readTrouble(e)) { S.slow = (S.slow || 0) + 1; lookP.textContent = SLOW; schedule(S.slow > 3 ? 60_000 : 20_000); }
      else { lookP.textContent = ''; say(m.env.plain ? m.env.plain(e) : said(e), true); schedule(60_000); }
    }
    S.checking = false; sync();
  }
  // While the gift is on its way, or not yet seen, look again now and then (not in a hidden tab, and never while a claim is going out).
  function schedule(ms = 30_000) {
    clearTimeout(S.timer);
    const has = S.asset != null && (S.have[S.asset] ?? 0n) > 0n;
    if (S.done || has) return;
    if (!mounted.has(root)) return;
    S.timer = setTimeout(() => look(false).catch(() => {}), ms);
    S.timer.unref?.();
  }

  async function doClaim() {
    if (S.busy || S.asset == null) return;
    const a = asset(), d = destKind();
    if (S.dest === 'mine' && !m.env.wallet()) { m.env.connect(); return; }
    if (!d || d.kind === 'bad') { say(d?.text || 'Enter where to send it.', true); return; }
    const f = feeNow();
    S.busy = true; m.env.lock(true); say('Working out where it goes…'); sync();
    try {
      const to = d.kind === 'mine' ? await m.env.wallet().address() : d.to;
      say('Proving on this device…');
      await sleep(30);
      const res = await sweepGift(S.adapter, { asset: a.id, to, feeUnits: f, hooks: {
        onStage: (stage, info) => {
          if (stage === 'fee') say('Checking the fee…');
          else if (stage === 'proof') say(info?.fits === false ? 'Proving again…' : 'Proved. Sending…');
          else if (stage === 'retrying') say('Trying again…');
          else if (stage === 'warning' && info?.message) say(info.message, true);
          else if (stage === 'accepted') {
            const where = d.kind === 'ethereum' ? 'that Ethereum address' : d.kind === 'mine' ? 'your private balance' : 'that Starfish wallet';
            S.done = `Claimed. It reaches ${where} when its block lands (${WAIT}). You can close this page.`;
            say(''); m.env.lock(false); m.env.done?.(); m.env.cheer?.(claim); sync();
          }
        },
        confirm: (info) => f != null && BigInt(info.fee) <= f * 3n / 2n + 10n && Boolean(info.exit) === (d.kind === 'ethereum'),
      } });
      // the leader took the claim and then refused it: nothing moved, so the link goes back into the address bar and the claim is offered again
      if (res?.receipt?.status === 'refused') {
        S.done = '';
        m.env.undone?.(giftHash(S.link));
        say('The leader refused this claim, so the gift did not move. It is still behind this link: claim it again.', true);
        S.busy = false;
        look(true).catch(() => {});
      }
    } catch (e) {
      say(m.env.plain ? m.env.plain(e) : said(e), true);
      S.busy = false;
      // the sweep may have lost to a take-back or an earlier claim: read what the gift holds now
      if (!S.done) look(true).catch(() => {});
    }
    S.busy = false; m.env.lock(false); m.env.refresh?.(); sync();
  }

  m = { env, state: S, sync, open, look };
  mounted.set(root, m);
  sync();
  if (S.phase === 'opening') open();
  return m;
}

/// Takes a panel down: the next mount into `root` starts from the card's current choices.
export function leaveGift(root) { clearTimeout(mounted.get(root)?.state?.timer); mounted.delete(root); root.replaceChildren(); root.classList.remove('sfg'); }
