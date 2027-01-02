// front-route.js sends a page's bare address (no trailing slash), which the host's catch-all answers with the front page, on to the page's own folder, and lets in the sheets the
// first paint does not wait for. Run as the file reads, and as the front page carries it (the build writes it in: dapp/index.html, between the route markers).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const FILE = readFileSync(new URL('../dapp/front-route.js', import.meta.url), 'utf8');
const CARRIED = /<!-- route:begin -->\n<script>([\s\S]*?)<\/script>\n<!-- route:end -->/.exec(readFileSync(new URL('../dapp/index.html', import.meta.url), 'utf8'))[1];
for (const ROUTE of [FILE, CARRIED]) {
function route(url, { nodes = {}, stored = {} } = {}) {
  const u = new URL(url, 'https://tacit.finance');
  const out = { to: null, replaced: null }, on = {};
  const window = {
    location: { pathname: u.pathname, search: u.search, hash: u.hash, replace: (to) => { out.to = to; } },
    history: { replaceState: (_s, _t, to) => { out.replaced = to; } },
  };
  out.attrs = {};
  const has = new Set(), root = { dataset: {}, classList: { add: (c) => has.add(c), contains: (c) => has.has(c), remove: (c) => has.delete(c) }, setAttribute: (k, v) => { out.attrs[k] = v; }, getAttribute: () => null, removeAttribute() {}, hasAttribute: () => false };
  const document = { documentElement: root, addEventListener: (type, fn) => { on[type] = fn; }, getElementById: (id) => nodes[id] || null, querySelector: (q) => (/page\.css/.test(q) ? nodes.sheet || null : null),
    createElement: () => ({}), write: (t) => { wrote.push(t); }, head: { appendChild: (x) => { put.push(x); } } };
  for (const k of ['localStorage', 'sessionStorage']) window[k] = { getItem: (n) => stored[n] ?? null };
  window.matchMedia = () => ({ matches: false });
  wrote = []; put = []; paints = []; timers = [];
  vm.runInNewContext(ROUTE, { window, document, history: {}, URLSearchParams, setTimeout: (fn, ms) => { timers.push([fn, ms]); }, PerformanceObserver: class { constructor(fn) { this.fn = fn; } observe(o) { paints.push([this.fn, o]); } } });
  heard = on;
  return out;
}
let heard = null, wrote = null, put = null, paints = null, timers = null;
for (const [from, to] of [
  ['/starfish/docs', '/starfish/docs/'],
  ['/starfish/docs?x=1#a', '/starfish/docs/?x=1#a'],
  ['/praxis/signet', '/praxis/signet/'],
  ['/starfish', '/starfish/'],
  ['/starfish/app', '/starfish/app/'],
  ['/zombi', '/zombi/'],
  ['/praxis', '/praxis/'],
  ['/pepe', '/pepe/'],
  ['/pepe?x=1#a', '/pepe/?x=1#a'],
  ['/tac/tide', '/tac/tide/'],
  ['/tac/tide?x=1#a', '/tac/tide/?x=1#a'],
]) assert.equal(route(from).to, to, `${from} → ${to}`);
assert.equal(route('/borrow').replaced, '/#borrow', 'a front-page view still stays on the front page');
// a section's view of the front page is named before the first paint, with the page under its head held back until chrome.js has drawn that head; a view that is a page of its own, an
// address that is no view, and every other page are left alone
for (const [hash, sec] of [['#/tac/bridge', 'tac/bridge'], ['#/chains/bridge', 'chains/bridge'], ['#/chains', 'chains/overview'], ['#/defi', 'defi/swap'], ['#/payments/request', 'payments/request'],
  ['#/tac', null], ['#/tac/price', null], ['#/chains/btc', null], ['#/chains/constructor', null], ['#/nothing/bridge', null], ['#tac', null], ['', null]]) {
  const a = route(`/${hash}`).attrs;
  assert.deepEqual([a['data-sec'] ?? null, 'data-sec-wait' in a], [sec, !!sec], `/${hash} is ${sec ? `named ${sec}` : 'not named'}`);
}
assert.equal(route('/tac/#/tac/bridge').attrs['data-sec'], undefined, 'another page is not');
for (const p of ['/spx/', '/pepe/', '/tac/tide/', '/tac/']) assert.deepEqual((({ to, replaced }) => ({ to, replaced }))(route(p)), { to: null, replaced: null }, `${p} stays where it is: its own page, not sent to the front page`);
// the sheets the first paint does not wait for are asked for as print ones: each becomes the screen's as it lands, and nothing else is touched
const sheet = { tagName: 'LINK', rel: 'stylesheet', media: 'print' }, other = { tagName: 'LINK', rel: 'modulepreload', media: 'print' };
heard.load({ target: sheet }); heard.load({ target: other }); heard.load({ target: null });
assert.deepEqual([sheet.media, other.media], ['all', 'print'], 'a print sheet is let in when it has loaded');
// the page's own sheet, which the plain address already shows its part of, comes in once something is painted, or a second later where nothing is
const own = () => ({ tagName: 'LINK', rel: 'stylesheet', media: 'print', id: 'page-css' }), link = { getAttribute: () => '/front/page.css?cb=1' }, warm = { content: 'the card\'s links' };
route('/', { nodes: { sheet: link, warm } });
let css = own(); heard.load({ target: css });
assert.deepEqual([css.media, paints.length, paints[0][1].type, paints[0][1].buffered, wrote.length, put.length], ['print', 1, 'paint', true, 0, 0], 'the plain address waits for its first paint, and asks for nothing of the card');
paints[0][0](); timers.at(-1)[0](); assert.equal(css.media, 'all', 'and lets the sheet in after it');
css = own(); heard.load({ target: css }); timers.find(([, ms]) => ms === 1000)[0](); assert.equal(css.media, 'print', 'a timer of another load does nothing here');
timers.at(-1)[0](); assert.equal(css.media, 'all', 'a page that paints nothing lets it in by its own timer');
// any other address shows more than that part: the whole sheet is written in as a blocking one, and the kept-back copy stays out
for (const at of ['/#portfolio', '/#/chains', '/#card=swap', '/?from=eth&to=tac', '/?amt=1', '/#tac']) {
  route(at, { nodes: { sheet: link, warm } });
  assert.deepEqual(wrote, ['<link rel="stylesheet" href="/front/page.css?cb=1">'], `${at} waits for the whole sheet`);
  css = own(); heard.load({ target: css }); assert.deepEqual([css.media, paints.length], ['print', 0], `${at} does not take the sheet twice`);
}
// a link to the swap card asks for the card's code from the page's #warm template; no other address does
for (const [at, asks] of [['/?from=eth&to=tac', 1], ['/#card=swap', 1], ['/#/defi/swap', 1], ['/#shield/eth', 1], ['/#portfolio', 0], ['/#/chains', 0], ['/#card=earn', 0], ['/', 0]]) {
  route(at, { nodes: { sheet: link, warm } });
  assert.equal(put.filter((x) => x === warm.content).length, asks, `${at} ${asks ? 'asks' : 'does not ask'} for the card`);
}
}
const redirects = readFileSync(new URL('../dapp/_redirects', import.meta.url), 'utf8');
for (const p of ['/starfish/docs', '/starfish/app', '/zombi', '/pepe', '/tac/tide']) assert.match(redirects, new RegExp(`^${p}\\s+${p}/\\s+301$`, 'm'), `_redirects sends ${p} to ${p}/`);
console.log('front-route pages: ok');
