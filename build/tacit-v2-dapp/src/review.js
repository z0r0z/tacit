// The one sheet the page asks with before anything is proven or sent: what it is, the figures, Cancel or Confirm. It answers true only for
// Confirm; Escape, Cancel or a click outside answer false. Text goes in as text, never as markup.
import { formatValue, feeShare } from '/starfish/wallet/starfish-v2.js';

let open = null;
export function review({ title, rows = [], note = '', ok = 'Confirm', cancel = 'Cancel', danger = false }) {
  if (typeof document === 'undefined' || typeof HTMLDialogElement === 'undefined') return Promise.resolve(globalThis.confirm?.([title, ...rows.map(([k, v]) => `${k}: ${v}`), note].filter(Boolean).join('\n')) === true);
  open?.close('');
  return new Promise((done) => {
    const d = document.createElement('dialog');
    d.className = 'review';
    const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const box = el('div', 'rbox');
    // (the sheet is named by its title, for a screen reader)
    const head = el('h2', 'rtitle', title); head.id = 'review-title'; d.setAttribute('aria-labelledby', head.id);
    box.append(head);
    if (rows.length) {
      const dl = el('dl', 'rrows');
      for (const [k, v] of rows) { const r = el('div'); r.append(el('dt', '', k), el('dd', '', v)); dl.append(r); }
      box.append(dl);
    }
    if (note) box.append(el('p', 'rnote', note));
    const btns = el('div', 'rbtns'), no = el('button', 'pill', cancel), yes = el('button', danger ? 'pill go danger' : 'pill go', ok);
    no.type = yes.type = 'button';
    no.addEventListener('click', () => d.close(''));
    yes.addEventListener('click', () => d.close('yes'));
    btns.append(no, yes);
    box.append(btns);
    d.append(box);
    d.addEventListener('click', (e) => { if (e.target === d) d.close(''); });
    d.addEventListener('close', () => { if (open === d) open = null; d.remove(); done(d.returnValue === 'yes'); });
    document.body.append(d);
    open = d;
    d.showModal();
    (danger ? no : yes).focus();   // Enter must not reset settings or post a spend the node refused
  });
}

const shown = (units, asset, places = 6) => `${formatValue(BigInt(units), places)} ${asset}`;
// a fee that is 1% or more of what moves is said as a share of it, beside the figure
const share = (fee, of, what) => { const s = fee != null && of != null ? feeShare(fee, of) : ''; return s ? ` (${s} of ${what})` : ''; };
// The wallet's confirm hook (see `confirmSpend` in starfish-v2-wallet.js): the same facts the wallet passes, as a sheet.
export function reviewSpend(i) { return review(spendRows(i)); }
// What the sheet says for a spend: { title, rows, note, ok }.
export function spendRows(i) {
  const rows = [];
  if (i.kind === 'deposit') {
    // what lands private first, then the fee on top of it, then what leaves the wallet (and in which coin, when it is swapped)
    if (i.lands != null) {
      rows.push(['Lands private', `${i.exact === false ? 'about ' : ''}${shown(i.lands, i.asset, i.places ?? 6)}`], ['Fee', `${shown(i.fee, i.asset, i.places ?? 6)}, added on top${share(i.fee, i.lands, 'what lands')}`], ['You pay', String(i.pay || shown(i.amount, i.asset))]);
      return ({ title: 'Review deposit', rows, note: i.more || '', ok: 'Deposit' });
    }
    rows.push(['You send', shown(i.amount, i.asset)], ['Fee', `${shown(i.fee, i.asset)}, part of what you send${share(i.fee, i.amount, 'it')}`]);
    return ({ title: 'Review deposit', rows, note: i.note || '', ok: 'Deposit' });
  }
  if (i.kind === 'send' && i.exit) {
    rows.push(['Withdraw', shown(i.amount, i.asset, 8)]);
    if (i.exitProceeds != null) rows.push(['Arrives', `${shown(i.exitProceeds, i.asset, 8)} (after the 0.1% withdrawal fee)`]);
    rows.push(['Fee', `${shown(i.fee, i.asset, 8)} from your private balance${share(i.fee, i.amount, 'the amount')}`], ['To', i.name ? `${i.name} → ${i.recipient}` : String(i.recipient || '')]);
    return ({ title: 'Review withdrawal', rows, note: i.note || '', ok: 'Withdraw' });
  }
  if (i.kind === 'send') {
    rows.push(['Send', shown(i.amount, i.asset)], ['Fee', `${shown(i.fee, i.asset)}${share(i.fee, i.amount, 'the amount')}`], ['To', String(i.recipient || '')]);
    return ({ title: 'Review private send', rows, note: i.note || '', ok: 'Send' });
  }
  if (i.kind === 'complete-box') {
    // the relay's tip is paid from the box, in the asset's own smallest units (1e-10 of a value unit)
    rows.push(['Moves in', shown(i.amount, i.asset)], ['Fee', `${shown(i.fee, i.asset)}, part of it${share(i.fee, i.amount, 'it')}`]);
    if (BigInt(i.tip || 0) > 0n) rows.push(['Relay', `${shown(BigInt(i.tip) / 10_000_000_000n, i.asset, 8)}, from your deposit address`]);
    return ({ title: 'Review deposit', rows, note: 'This moves what arrived at your deposit address into your private balance. Anything it does not use goes back to that address.', ok: 'Complete' });
  }
  if (i.amount != null) rows.push(['Amount', shown(i.amount, i.asset)]);
  if (i.fee != null) rows.push(['Fee', shown(i.fee, i.asset)]);
  if (i.to) rows.push(['To', i.name ? `${i.name} → ${i.to}` : String(i.to)]);
  return ({ title: 'Review', rows, note: i.note || '' });
}
