// next-page.js: the page a press leads to is asked for a little before the press ends: while the mouse rests on a link, or as the press goes down. Most of the wait for a page is for its
// first byte, and that wait then starts the sooner. Only this site's own pages, each once and a few in all, and nothing where the browser is told to save data.
const PAGE = /^\/(?:[a-z0-9-]+\/)*$/, TYPED = /[?&](?:amt|enter)=/, MOST = 6, REST = 80;
const asked = new Set(), thrifty = () => !!navigator.connection?.saveData;
const hints = () => !!document.createElement('link').relList?.supports?.('prefetch');
function get(href) {
  if (!hints()) { fetch(href, { priority: 'low' }).then((r) => r.blob()).catch(() => {}); return; }
  const l = document.createElement('link');
  l.rel = 'prefetch'; l.href = href;
  document.head.append(l);
}
/** Asks for one page of this site, by its address. */
export function ask(to) {
  if (!to) return;
  const u = new URL(to, location.href), at = u.pathname + u.search;
  if (u.origin !== location.origin || !PAGE.test(u.pathname) || u.pathname === location.pathname || asked.has(at) || asked.size >= MOST || thrifty()) return;
  asked.add(at);
  get(at);
}
const warmed = new Set();
/** What a page is made of, its scripts and styles by the list in its own head: for a page someone is on the way to. They keep for long, so none is fetched twice. */
export async function warm(page) {
  if (!page || page === location.pathname || warmed.has(page) || thrifty()) return;
  warmed.add(page);
  const html = await fetch(page, { priority: 'low' }).then((r) => (r.ok ? r.text() : ''), () => '');
  for (const [, href] of html.matchAll(/<link rel="(?:modulepreload|stylesheet)" href="(\/[^"]+)"/g)) if (!performance.getEntriesByName(new URL(href, location.href).href).length) get(href);
}
/** Watches the page's links. An address with an amount in it is asked for by the press alone: until then it may still be changed. */
export function follow() {
  let on = null, timer = 0;
  const link = (e) => e.target.closest?.('a[href]:not([target="_blank"], [download])') || null;
  document.addEventListener('pointerover', (e) => {
    const a = e.pointerType === 'mouse' ? link(e) : null;
    if (a === on) return;
    on = a; clearTimeout(timer);
    if (a && !TYPED.test(a.href)) timer = setTimeout(() => ask(a.href), REST);
  }, { passive: true });
  document.addEventListener('pointerdown', (e) => { if (e.button === 0) ask(link(e)?.href); }, { passive: true });
}
