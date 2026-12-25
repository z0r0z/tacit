// Light or dark: the system's choice, or the one the header button set. The page's styles follow `prefers-color-scheme`, so a choice is made by switching those
// media rules on or off. The build puts this first in the page's one script, before the wallet is unpacked, so a chosen look does not flash the other. It runs
// before shared-store.js takes over `localStorage`, so the choice is kept even where the page shares its storage; it is read back only as 'light' or 'dark'.
(() => {
  const KEY = 'tacit-v2-dapp-theme', root = document.documentElement, button = document.getElementById('theme');
  let store = null; try { store = globalThis.localStorage; } catch { /* storage is blocked: the choice lasts for this visit */ }
  const kept = () => { try { const v = store?.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch { return null; } };
  const system = globalThis.matchMedia?.('(prefers-color-scheme: dark)');
  // every rule written for a dark system, with its query as written
  const rules = [];
  const walk = (list) => { for (const r of list) { if (r.media && /prefers-color-scheme:\s*dark/.test(r.media.mediaText)) rules.push([r.media, r.media.mediaText]); else if (r.cssRules) walk(r.cssRules); } };
  for (const sheet of document.styleSheets) walk(sheet.cssRules);
  let chosen = kept();
  const apply = () => {
    // a query that always holds, or never does, stands in for the system's answer (any other condition in the rule stays)
    const query = chosen === 'dark' ? '(min-width: 0px)' : chosen === 'light' ? '(max-width: 0px)' : null;
    for (const [media, written] of rules) media.mediaText = query ? written.replace(/\(prefers-color-scheme:\s*dark\)/g, query) : written;
    root.style.colorScheme = chosen || '';
    const shown = chosen || (system?.matches ? 'dark' : 'light');
    const next = `Switch to ${shown === 'dark' ? 'light' : 'dark'} mode`;
    button?.setAttribute('data-shown', shown); button?.setAttribute('aria-label', next); button?.setAttribute('title', next);
  };
  apply();
  system?.addEventListener?.('change', apply);
  button?.addEventListener('click', () => {
    const want = button.getAttribute('data-shown') === 'dark' ? 'light' : 'dark';
    // choosing what the system already shows is not kept, so the page goes on following the system
    chosen = want === (system?.matches ? 'dark' : 'light') ? null : want;
    try { if (chosen) store?.setItem(KEY, chosen); else store?.removeItem(KEY); } catch { /* for this visit */ }
    apply();
  });
})();
