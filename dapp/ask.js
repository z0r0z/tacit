// A yes or no from the reader, asked in the page: what the browser's own `confirm` asked ("tacit.finance says…"), in a sheet of the site's. On a wide
// screen it is a card in the middle; on a phone it rises from the bottom edge, with buttons a thumb reaches. It is a modal <dialog>, so it sits over
// whatever else is open (the front page's sheets are dialogs too), holds the focus, and Escape or a press outside it answers no.
//
//   if (!(await ask('Enter the Tide Pool.\n\nYou pay: 1 ETH, plus network gas.\n\nContinue?'))) return;
//   await ask('Disconnect this wallet from Starfish on this device?', { ok: 'Disconnect' })
//
// The words are the caller's, as they were given to `confirm`: paragraphs apart by a blank line. A short opening sentence is the heading, a short
// "Label: value" paragraph is set as a row, and a closing "Continue?" is the button. `ok` and `cancel` name the buttons, `title` the heading, and
// `danger` marks a yes that cannot be taken back. Nothing here is fetched and nothing is kept: the sheet is made when asked and removed when answered.
// Where a page cannot show a dialog at all, the browser's own confirm asks.

const CSS = `
dialog.tacit-ask { --a-ink: var(--ink, CanvasText); --a-mute: var(--mute, GrayText); --a-card: var(--card, Canvas); --a-hair: var(--hair-2, var(--hair, rgba(128, 128, 128, .35)));
  box-sizing: border-box; width: min(440px, calc(100vw - 32px)); max-width: none; max-height: min(86vh, 720px); margin: auto; padding: 0; overflow: hidden;
  color: var(--a-ink); background: var(--a-card); border: 1px solid var(--a-hair); border-radius: 18px; box-shadow: var(--float, var(--sheet-shadow, 0 24px 70px rgba(0, 0, 0, .45)));
  font: 400 15px/1.5 var(--sans, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif); text-align: left; letter-spacing: 0; text-transform: none; }
dialog.tacit-ask[open] { display: flex; flex-direction: column; animation: tacit-ask-in .2s cubic-bezier(.2, .8, .2, 1); }
dialog.tacit-ask::backdrop { background: rgba(8, 8, 10, .62); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); animation: tacit-ask-fade .2s ease-out; }
@keyframes tacit-ask-in { from { opacity: 0; transform: translateY(12px); } }
@keyframes tacit-ask-fade { from { opacity: 0; } }
.tacit-ask * { box-sizing: border-box; }
.tacit-ask .ask-h { margin: 0; padding: 22px 24px 0; font: 400 26px/1.15 var(--serif, Georgia, 'Times New Roman', serif); letter-spacing: -.01em; color: var(--a-ink); text-transform: none; overflow-wrap: anywhere; }
.tacit-ask .ask-h:focus { outline: none; }
.tacit-ask .ask-b { flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 14px 24px 4px; display: grid; gap: 10px; align-content: start; }
.tacit-ask .ask-b p { margin: 0; color: var(--a-ink); font: inherit; overflow-wrap: anywhere; white-space: pre-line; }
.tacit-ask .ask-b p + p, .tacit-ask .ask-kv + p { color: var(--a-mute); }
.tacit-ask .ask-b p:first-child { color: var(--a-ink); }
.tacit-ask .ask-kv { display: flex; align-items: baseline; justify-content: space-between; gap: 6px 16px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--a-hair); border-radius: 12px; background: var(--field, transparent); }
.tacit-ask .ask-kv span { color: var(--a-mute); font-size: 13px; white-space: nowrap; }
.tacit-ask .ask-kv b { font-weight: 500; color: var(--a-ink); text-align: right; overflow-wrap: anywhere; min-width: 0; }
.tacit-ask .ask-kv.wide { display: grid; justify-content: stretch; }
.tacit-ask .ask-kv.wide b { text-align: left; font: 500 12.5px/1.45 var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace); word-break: break-all; }
.tacit-ask .ask-a { flex: none; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px; padding: 16px 24px 22px; }
.tacit-ask .ask-a button { min-height: 48px; margin: 0; padding: 0 16px; font: 500 15px/1.2 var(--sans, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif); letter-spacing: 0; text-transform: none;
  border-radius: 14px; border: 1px solid var(--a-hair); background: transparent; color: var(--a-ink); box-shadow: none; cursor: pointer; transition: border-color .15s, opacity .15s, transform .08s; -webkit-tap-highlight-color: transparent; }
.tacit-ask .ask-a button:active { transform: scale(.985); }
.tacit-ask .ask-a .ask-yes { background: var(--a-ink); border-color: var(--a-ink); color: var(--a-card); }
.tacit-ask .ask-a .ask-yes.danger { background: var(--err, #c0392b); border-color: var(--err, #c0392b); color: #fff; }
.tacit-ask .ask-a button:focus-visible { outline: 2px solid var(--a-ink); outline-offset: 2px; }
@media (hover: hover) { .tacit-ask .ask-a .ask-no:hover { border-color: var(--a-ink); } .tacit-ask .ask-a .ask-yes:hover { opacity: .88; } }
@media (max-width: 640px) {
  dialog.tacit-ask { width: 100%; max-height: 88vh; max-height: 88dvh; margin: auto 0 0; border-width: 1px 0 0; border-radius: 20px 20px 0 0; }
  dialog.tacit-ask[open] { animation-name: tacit-ask-up; }
  @keyframes tacit-ask-up { from { transform: translateY(100%); } }
  .tacit-ask .ask-h { padding: 22px 18px 0; font-size: 24px; }
  .tacit-ask .ask-b { padding: 12px 18px 4px; }
  .tacit-ask .ask-a { padding: 14px 18px calc(18px + env(safe-area-inset-bottom)); }
  .tacit-ask .ask-a button { min-height: 52px; font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) { dialog.tacit-ask[open], dialog.tacit-ask::backdrop { animation: none; } }
`;

const HEADING_MAX = 48, VALUE_MAX = 64;
const CLAUSE = /^(it|its|they|their|this|that|these|those|the|a|an|your|you|we|our|no|nothing|there|here|if|when|once|anyone|each|every|some|what)\b/;

/// What a confirmation's words become on the sheet: { title, parts: [{ p } | { k, v, wide }], ok }. Pure, so a test reads it without a page.
export function layOut(text, { title = null, ok = null } = {}) {
  // every line is set on its own: a blank line parts paragraphs, and a line break inside one parts its lines (a title, then "Fee: …", then "To: …")
  let lines = String(text ?? '').split(/\n/).map((s) => s.trim()).filter(Boolean);
  let asked = false;
  // a closing "Continue?" is what the button says: on a line of its own, or ending the last line
  if (lines.length > 1 && /^continue\?$/i.test(lines.at(-1))) { lines.pop(); asked = true; }
  else if (lines.length && /[.!?:)]\s+Continue\?$/.test(lines.at(-1))) { lines[lines.length - 1] = lines.at(-1).replace(/\s+Continue\?$/, ''); asked = true; }
  const question = /\?$/.test(lines.at(-1) || '');
  let head = title;
  if (!head && lines.length) {
    // the opening sentence, when it is short and more follows it, is the heading; what follows it on its line stays as the first words
    const first = lines[0], cut = first.search(/[.!?](\s|$)/), sentence = cut < 0 ? first : first.slice(0, cut + 1), rest = cut < 0 ? '' : first.slice(cut + 1).trim();
    if (sentence.length <= HEADING_MAX && (rest || lines.length > 1)) { head = sentence.replace(/[.:]$/, ''); lines = rest ? [rest, ...lines.slice(1)] : lines.slice(1); }
  }
  // a row is a short label and what it comes to: one token (an address), or a short figure. A sentence that happens to hold a colon ("They are public: they show…")
  // is not one: its second half has no figure, or opens as a clause does
  const parts = lines.map((p) => {
    const m = /^([A-Z][^:.]{1,28}):\s+(\S.*)$/.exec(p);
    if (!m) return { p };
    const v = m[2].trim(), one = !/\s/.test(v.replace(/[.,]$/, ''));
    const figure = /\d/.test(v) && v.length <= VALUE_MAX && !CLAUSE.test(v);
    return one || figure ? { k: m[1], v, wide: one && v.length > 34 } : { p };
  });
  return { title: head || 'Confirm', parts, ok: ok || (asked ? 'Continue' : question ? 'Yes' : 'OK') };
}

function wear(doc) {
  if (doc.getElementById('tacit-ask-css')) return;
  const css = doc.createElement('style');
  css.id = 'tacit-ask-css';
  css.textContent = CSS;
  doc.head.append(css);
}

let seq = 0;
/// Asks, and resolves true (yes) or false (no, Escape, a press outside, or a page that went away).
export function ask(text, { title = null, ok = null, cancel = 'Cancel', danger = false } = {}) {
  const doc = globalThis.document;
  const native = () => { try { return !!globalThis.confirm?.(String(text ?? '')); } catch { return false; } };
  if (!doc?.body || typeof doc.createElement('dialog').showModal !== 'function') return Promise.resolve(native());
  return new Promise((resolve) => {
    let d;
    try {
      wear(doc);
      const laid = layOut(text, { title, ok }), id = `tacit-ask-${++seq}`;
      d = doc.createElement('dialog');
      d.className = 'tacit-ask';
      d.askText = String(text ?? '');   // the words as they were asked, whole: what a browser test reads in place of a native dialog's message
      d.setAttribute('role', 'alertdialog'); d.setAttribute('aria-labelledby', `${id}-h`); d.setAttribute('aria-describedby', `${id}-b`);
      const h = doc.createElement('h2'); h.className = 'ask-h'; h.id = `${id}-h`; h.textContent = laid.title;
      const b = doc.createElement('div'); b.className = 'ask-b'; b.id = `${id}-b`;
      for (const part of laid.parts) {
        if (part.k == null) { const p = doc.createElement('p'); p.textContent = part.p; b.append(p); continue; }
        const row = doc.createElement('div'), k = doc.createElement('span'), v = doc.createElement('b');
        row.className = `ask-kv${part.wide ? ' wide' : ''}`; k.textContent = part.k; v.textContent = part.v;
        row.append(k, v); b.append(row);
      }
      const a = doc.createElement('div'); a.className = 'ask-a';
      const no = doc.createElement('button'); no.type = 'button'; no.className = 'ask-no'; no.dataset.ask = 'no'; no.textContent = cancel;
      const yes = doc.createElement('button'); yes.type = 'button'; yes.className = `ask-yes${danger ? ' danger' : ''}`; yes.dataset.ask = 'yes'; yes.textContent = laid.ok;
      a.append(no, yes);
      d.append(h, b, a);
      const prev = doc.activeElement;
      let done = false;
      const end = (answer) => {
        if (done) return;
        done = true;
        try { d.close(); } catch { /* already shut */ }
        d.remove();
        try { prev?.focus?.({ preventScroll: true }); } catch { /* the opener is gone */ }
        resolve(answer);
      };
      no.onclick = () => end(false);
      yes.onclick = () => end(true);
      d.addEventListener('cancel', (e) => { e.preventDefault(); end(false); });          // Escape
      d.addEventListener('close', () => end(false));                                       // shut by anything else
      // a press that starts and ends on the backdrop (the dialog's own box, outside its content) is a no; one that only ends there (a text selection dragged out) is not
      let downOut = false;
      const outside = (e) => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
      d.addEventListener('pointerdown', (e) => { downOut = outside(e); });
      d.addEventListener('click', (e) => { if (downOut && outside(e)) end(false); downOut = false; });
      doc.body.append(d);
      d.showModal();
      yes.focus({ preventScroll: true });
    } catch {
      try { d?.remove(); } catch { /* never added */ }
      resolve(native());
    }
  });
}
