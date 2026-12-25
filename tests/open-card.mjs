// The front page keeps its card shut behind the first screen's buttons (html.hx-on opens it), and on the plain address the card opens on Deposit, which has
// no tabs. A test about the card itself starts with the tabbed card open, as a visitor has it after "Open the V1 pool": the session mark and the remembered
// tab are the page's own (front/main.js hxV1Go). A card the test remembers itself is left as it is.
//   await openCard(page or context)   before the page is loaded
export const openCard = (at) => at.addInitScript(() => {
  try {
    if (sessionStorage.getItem('tacit-hx-v1') == null) sessionStorage.setItem('tacit-hx-v1', '1');
    if (!localStorage.getItem('tacit-hx-card-v1')) localStorage.setItem('tacit-hx-card-v1', JSON.stringify({ tab: 'swap', flow: 'shield' }));
  } catch { /* storage is shut: the card opens as the page has it */ }
  const on = () => document.documentElement?.classList.add('hx-on');
  on();
  new MutationObserver((_, mo) => { if (document.documentElement) { on(); mo.disconnect(); } }).observe(document, { childList: true });
});
