// Opening the account from 24 words instead of a wallet signature. The words are the account's root itself (BIP-39 words of 32 random bytes and
// a check byte, as a tacit.finance PQ ID backup phrase and tacit.wei write them; no PBKDF2, no wallet key). The Starfish seed below it is
// HMAC(root, "tacit-v2-seed"), the same as for a signed root. Nothing here keeps the words or the root: the page holds the root for the tab only.
import { rootToPhrase, phraseToRoot } from '/tacit-chain-phrase.js';

// 32 random bytes, never all zero
export function freshRoot(rand = (b) => crypto.getRandomValues(b)) {
  for (;;) { const r = rand(new Uint8Array(32)); if (r.some((b) => b)) return r; }
}
export { rootToPhrase, phraseToRoot };
// three different word positions (1..24) to type back, in order
export function checkPositions(rand = (b) => crypto.getRandomValues(b)) {
  const picked = new Set();
  while (picked.size < 3) picked.add((rand(new Uint8Array(1))[0] % 24) + 1);
  return [...picked].sort((a, b) => a - b);
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const btn = (text, cls = 'pill') => { const b = el('button', cls, text); b.type = 'button'; return b; };

/// The sheet: open with words, or make new words (shown once, three typed back). Resolves to { root, created } or null when closed.
export function askPhrase({ start = 'open' } = {}) {
  return new Promise((done) => {
    const d = el('dialog', 'review phrase'), box = el('div', 'rbox');
    let answer = null;
    const finish = (v) => { answer = v; d.close(); };
    d.addEventListener('close', () => { d.remove(); done(answer); });
    d.addEventListener('click', (e) => { if (e.target === d) d.close(); });

    const openView = () => {
      box.replaceChildren();
      box.append(el('h2', 'rtitle', 'Open with your recovery phrase'));
      box.append(el('p', 'rnote', 'Type or paste your 24 words. The first four letters of each word are enough.'));
      const ta = el('textarea', 'phrase-in'); ta.rows = 4; ta.spellcheck = false; ta.autocomplete = 'off'; ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('aria-label', 'Recovery phrase');
      const err = el('p', 'rerr'); err.setAttribute('role', 'alert');
      const go = btn('Open', 'pill go'), make = btn('Make new words instead', 'v2-link'), no = btn('Cancel');
      go.addEventListener('click', () => { try { finish({ root: phraseToRoot(ta.value), created: false }); } catch (e) { err.textContent = e.message; ta.focus(); } });
      ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) go.click(); });
      make.addEventListener('click', () => makeView());
      no.addEventListener('click', () => d.close());
      const row = el('div', 'rbtns'); row.append(no, go);
      box.append(ta, err, row, make);
      ta.focus();
    };

    // `kept`: the words already shown, which "Show the words again" must show, not new ones
    const makeView = (kept) => {
      const root = kept?.root || freshRoot(), words = kept?.words || rootToPhrase(root).split(' ');
      box.replaceChildren();
      box.append(el('h2', 'rtitle', 'Your new recovery phrase'));
      box.append(el('p', 'rnote', 'Write these 24 words down, in order, and keep them offline. Anyone with them owns this account, and nobody can recover them for you. Never type them into a wallet app.'));
      const grid = el('ol', 'phrase-grid');
      for (const w of words) grid.append(el('li', null, w));
      const ok = el('label', 'fine'); const tick = el('input'); tick.type = 'checkbox'; ok.append(tick, ' I wrote them down');
      const next = btn('Next', 'pill go'), no = btn('Cancel'); next.disabled = true;
      tick.addEventListener('change', () => { next.disabled = !tick.checked; });
      next.addEventListener('click', () => confirmView(root, words));
      no.addEventListener('click', () => d.close());
      const row = el('div', 'rbtns'); row.append(no, next);
      box.append(grid, ok, row);
    };

    const confirmView = (root, words) => {
      const at = checkPositions();
      box.replaceChildren();
      box.append(el('h2', 'rtitle', 'Check your words'));
      box.append(el('p', 'rnote', 'Type these words from your copy, to make sure it is right.'));
      const inputs = at.map((n) => { const l = el('label', 'phrase-check'), i = el('input'); i.autocomplete = 'off'; i.spellcheck = false; i.setAttribute('autocapitalize', 'off'); l.append(`Word ${n}`, i); box.append(l); return [n, i]; });
      const err = el('p', 'rerr'); err.setAttribute('role', 'alert');
      const go = btn('Open my new account', 'pill go'), back = btn('Show the words again');
      go.addEventListener('click', () => {
        const bad = inputs.find(([n, i]) => { const v = i.value.trim().toLowerCase(); return !v || !(v === words[n - 1] || (v.length >= 4 && words[n - 1].startsWith(v.slice(0, 4)))); });
        if (bad) { err.textContent = `Word ${bad[0]} does not match. Check your copy.`; bad[1].focus(); return; }
        finish({ root, created: true });
      });
      back.addEventListener('click', () => makeView({ root, words }));
      const row = el('div', 'rbtns'); row.append(back, go);
      box.append(err, row);
      inputs[0][1].focus();
    };

    d.append(box); document.body.append(d); d.showModal();
    (start === 'make' ? makeView : openView)();
  });
}
