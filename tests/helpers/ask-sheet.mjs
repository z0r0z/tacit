// The site asks a yes or no in its own sheet (dapp/ask.js) where it used to open the browser's own box. For a browser test this answers each sheet as
// `page.on('dialog')` answered the box: the words, whole as they were asked, go to `onText`, and the sheet is answered yes (`accept`) or no.
//   await answerAsks(page, { accept: true, onText: (t) => seen.push(t) });
// Call it once per page, before or after the page has loaded: it stays through reloads and navigations.
export async function answerAsks(page, { accept = true, onText = () => {} } = {}) {
  await page.exposeFunction('__tacitAskSeen', (text) => { onText(String(text)); });
  const watch = (yes) => {
    if (window.__tacitAskWatch) return;
    const look = () => {
      for (const d of document.querySelectorAll('dialog.tacit-ask[open]')) {
        if (d.__answered) continue;
        d.__answered = true;
        window.__tacitAskSeen(d.askText || d.textContent);
        d.querySelector(yes ? '[data-ask="yes"]' : '[data-ask="no"]')?.click();
      }
    };
    window.__tacitAskWatch = new MutationObserver(look);
    window.__tacitAskWatch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['open'] });
    look();
  };
  await page.addInitScript(watch, accept);
  await page.evaluate(watch, accept).catch(() => { /* between loads: the init script covers the next one */ });
}
