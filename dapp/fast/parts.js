// What the fast bridge's two cards are drawn with (from Bitcoin, ui.js; to Bitcoin, reverse.js): the two fields with the flip between them, the amounts worth a press under
// the first, the price at each size as a table, and how a provider is named; and the card the page opens on. Strings of markup, no DOM: the cards put them on the page, and the
// build writes the first of them into it (build/build.mjs fastCard).

import { ONE, esc, fmtTac, keyTag } from './fmt.js';
import { costBySize, costOf } from './ladder.js';

const mark = (id, cls = '') => `<svg class="tk${cls}" aria-hidden="true"><use href="#${id}"></use></svg>`;
const COIN = `<span class="coin">${mark('tk-tac')}TAC</span>`;
const WHERE = { btc: `<span class="where">${mark('c-btc', ' xs')}Bitcoin</span>`, priv: '<span class="where priv">Private</span>' };
// (16px and up, and out of a password manager's reach: an amount is not a login)
export const AMOUNT = 'inputmode="decimal" placeholder="0" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false"';
const FLIP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3v17m0 0-4-4m4 4 4-4M16 21V4m0 0-4 4m4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const side = (name, where, middle, foot = '') => `<div class="fx-f${where === 'priv' ? ' priv' : ''}"><div class="fx-fh"><span>${name}</span>${WHERE[where]}</div>${middle}${foot}</div>`;
// the amount that goes in, where it is now, and a line under it for the quick amounts and the balance
export const fromField = ({ id, where, label, quick, foot = '' }) => side('From', where, `<div class="fx-amt"><input id="${id}" ${AMOUNT} aria-label="${label}">${COIN}</div>`, `<div class="fx-ff"><span class="fx-quick" id="${quick}"></span>${foot}</div>`);
// what arrives, and where; a dash until there is an amount to say it of
export const toField = ({ id, of, where }) => side('To', where, `<div class="fx-big"><output class="ph" id="${id}" for="${of}">—</output>${COIN}</div>`);
// the button between the two that turns the card round (app.js)
export const flip = (label) => `<div class="fx-mid"><button class="fx-flip" type="button" data-flip aria-label="${label}" title="${label}">${FLIP}</button></div>`;

// an amount drawn to fit its field, smaller as it gets longer (--n is its length)
export const fit = (el, text) => { const box = el.closest('.fx-amt, .fx-big'); if (box) box.style.setProperty('--n', String(Math.max(1, String(text).length))); };
export function say(el, units) { const t = units == null ? '—' : fmtTac(units); if (el.textContent !== t) el.textContent = t; el.className = units == null ? 'ph' : 'num'; fit(el, t); }

export const share = (fee, of) => (of > 0n ? `${(Number((fee * 1000000n) / of) / 10000).toFixed(2)}%` : '');
export const feeLine = (t) => `${(t.feeBps / 100).toFixed(2)}%${t.flatFee > 0n ? ` + ${fmtTac(t.flatFee)} TAC` : ''}`;
export const range = (a, b) => `${fmtTac(a, 2)} to ${fmtTac(b, 2)} TAC`;
// The end of a provider's key beside the name it is listed by. A provider not known by name is listed by a code made from its key already (fastbridge-board.js adLabel): one is enough.
export const tagOf = (p) => (/^Provider [0-9a-f]{12}$/.test(p.name || '') ? '' : keyTag(p.id));

// to the hundredth, every row alike, so a column of them lines up
const cents = (units) => { const c = units / (ONE / 100n); return `${(c / 100n).toLocaleString('en-US')}.${String(c % 100n).padStart(2, '0')}`; };
const FAIR = 500;      // (hundredths of a percent) sizes that cost more than this are not offered: typed, the form quotes them and says what they cost
// The round amounts worth a press: what the providers would take now at a fair fee, no more than `most` when it is given. Four at the most, the usual ones first.
export function quickSizes(providers, most = null) {
  const out = [];
  for (const n of [1000, 100, 5000, 10000, 500, 50000, 100000]) {
    const u = BigInt(n) * ONE;
    if (out.length === 4 || (most != null && u > most)) continue;
    const r = costOf(u, providers);
    if (r && r.fee * 10000n <= u * BigInt(FAIR)) out.push(u);
  }
  return out.sort((a, b) => (a < b ? -1 : 1));
}
export const quickButtons = (sizes) => sizes.map((u) => `<button type="button" data-size="${u}">${esc(fmtTac(u))}</button>`).join('');

// What each size costs, the way it would be bridged now: what goes in, what arrives, what the provider keeps. A press on a size puts it in the field.
export const costHead = (body) => `<table class="fx-cost"><thead><tr><th scope="col">You send</th><th scope="col">You get</th><th scope="col">Fee</th></tr></thead><tbody>${body}</tbody></table>`;
// (the table before the providers are read: as tall as it will be, so what is under it stays where it is)
export const costWait = () => costHead('<tr aria-hidden="true"><td>&nbsp;</td><td></td><td></td></tr>'.repeat(6));
export function costTable(providers) {
  const L = costBySize(providers, { fairBps: FAIR });
  if (!L.rows.length) return '<p class="note">Every provider is full right now.</p>';
  const split = L.rows.some((r) => r.parts.length > 1), flat = L.rows.some((r) => r.parts.some((x) => x.provider.terms.flatFee > 0n));
  return `${costHead(L.rows.map((r) => `<tr data-size="${r.amount}"><td><button type="button">${esc(fmtTac(r.amount))}</button>${r.amount === L.depth ? '<small>the most now</small>' : ''}</td><td>${esc(cents(r.amount - r.fee))}</td><td>${esc(share(r.fee, r.amount))}${r.parts.length > 1 ? `<small>in ${r.parts.length} parts</small>` : ''}</td></tr>`).join(''))}
    ${split || flat ? `<p class="note">${[split ? 'What no one provider takes whole is split across several.' : '', flat ? 'Part of the fee is flat, so more at once costs less.' : ''].filter(Boolean).join(' ')}</p>` : ''}`;
}
export const costsHtml = (body) => `<div class="fx-h"><h2>What it costs</h2></div>${body}`;

// where private TAC is turned into public TAC in an Ethereum wallet: the front page's Withdraw tab on TAC, set to take it all (the app's own link for it)
export const WITHDRAW = '/#card=shield:tac:wallet';
// The card from Bitcoin as it stands before a key is open and before anything is read: #fx-pre is the amount then, #fx-form with a key.
export const cardHtml = () => `
<p class="fx-sum held" id="fx-lp" aria-live="polite">Reading the providers…</p>
<div class="fx-back" id="fx-back" hidden></div>
<div id="fx-pre">
  ${fromField({ id: 'fx-pre-amt', where: 'btc', label: 'TAC to bridge', quick: 'fx-pre-quick' })}
  ${flip('Send TAC to Bitcoin instead')}
  ${toField({ id: 'fx-pre-big', of: 'fx-pre-amt', where: 'priv' })}
  <p class="status" id="fx-pre-st" aria-live="polite"></p>
  <div id="fx-pre-out" hidden><div class="fx-rc" id="fx-pre-recv" hidden></div></div>
</div>
<div id="fx-form" hidden>
  ${fromField({ id: 'fx-amt', where: 'btc', label: 'TAC to bridge', quick: 'fx-quick', foot: '<span class="who"><span class="num" id="fx-bal"></span><button class="fx-max" id="fx-max" type="button" hidden>Max</button></span>' })}
  ${flip('Send TAC to Bitcoin instead')}
  ${toField({ id: 'fx-big', of: 'fx-amt', where: 'priv' })}
  <div class="fx-rc" id="fx-recv" hidden></div>
  <div id="fx-out" hidden><p class="note fx-tip">Private TAC on Ethereum, in your Tacit wallet. To hold it in an Ethereum wallet, withdraw it afterwards.</p></div>
  <div class="kv" id="fx-wait" hidden><span></span><button class="linkbtn" id="fx-unwait" type="button">Stop waiting</button></div>
  <p class="note" id="fx-wait-note" hidden></p>
  <div id="fx-price" hidden>
    <label class="pv-f"><span>Most fee, %</span><input id="fx-maxfee" inputmode="decimal" placeholder="any" autocomplete="off" data-lpignore="true" data-1p-ignore data-bwignore="true" data-form-type="other" spellcheck="false" aria-label="Most fee in percent, or blank for any"></label>
    <p class="note" id="fx-price-note"></p>
  </div>
</div>
<button class="btn" id="fx-go" type="button">Sign in</button>
<p class="status" id="fx-st" role="status" aria-live="polite"></p>
<p class="alt" id="fx-fix" hidden><button class="linkbtn" id="fx-fit" type="button"></button><span id="fx-fit-or" aria-hidden="true"> · </span><a href="/tac/?v=notes#bridge">Split a note first</a></p>
<div class="fx-sell" id="fx-sell" hidden><a class="btn" href="/trade/tac/?lane=btc">Sell it for sats on Bitcoin</a><p class="note fx-est" id="fx-via-est" aria-live="polite"></p><details class="fx-how fx-via" id="fx-via" open hidden><summary>Or end up with TAC on Ethereum, by way of sats</summary><div class="fx-dest" id="fx-via-dest" role="radiogroup" aria-label="Where the TAC should arrive"></div><ol id="fx-via-in"></ol><p class="note">Three short steps, each on its own page. Each says what it costs before you confirm, and none of them can be taken back once it is done.</p></details><p class="alt" id="fx-lin-wait" hidden><button class="linkbtn" id="fx-lin-go" type="button">Or wait here for a provider that takes it</button></p></div>
<p class="alt" id="fx-alt">In no hurry? The <a href="/#/tac/bridge">regular bridge</a> has no provider fee and takes a few hours.</p>
<details class="fx-how" id="fx-how"><summary>How it works</summary>
  <p class="note">You lock TAC on Bitcoin. A provider pays you the same TAC, less its fee, into your private balance on Ethereum.</p>
  <p class="note">A private balance is not an Ethereum wallet. To hold the TAC in one, <a href="${WITHDRAW}">withdraw it</a> afterwards.</p>
  <p class="note">Keep this page open until it says Done. A bridge that cannot finish sends your TAC back to your Bitcoin address after 12 to 48 hours: open this page with your wallet then, in any browser, and it is returned.</p>
  <p class="note">Your Bitcoin address pays Bitcoin’s fee, a few thousand sats. The quote says how many.</p>
  <p class="note" id="fx-any" hidden>A provider here also takes TAC the regular bridge cannot: TAC with a long history, or out of Bitcoin’s shielded pool.</p>
</details>
<div class="rows" id="fx-list" hidden></div>`;
