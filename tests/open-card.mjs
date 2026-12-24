// The front page keeps its card shut behind the first screen's buttons (html.hx-on opens it). A test about the card itself starts with it open:
//   await openCard(page or context)   before the page is loaded
export const openCard = (at) => at.addInitScript(() => {
  const on = () => document.documentElement?.classList.add('hx-on');
  on();
  new MutationObserver((_, mo) => { if (document.documentElement) { on(); mo.disconnect(); } }).observe(document, { childList: true });
});
