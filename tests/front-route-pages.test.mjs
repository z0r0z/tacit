// front-route.js sends a page's bare address (no trailing slash), which the host's catch-all answers with the front page, on to the page's own folder.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROUTE = readFileSync(new URL('../dapp/front-route.js', import.meta.url), 'utf8');
function route(url) {
  const u = new URL(url, 'https://tacit.finance');
  const out = { to: null, replaced: null };
  const window = {
    location: { pathname: u.pathname, search: u.search, hash: u.hash, replace: (to) => { out.to = to; } },
    history: { replaceState: (_s, _t, to) => { out.replaced = to; } },
  };
  const on = [], document = { addEventListener: (type, fn, capture) => on.push({ type, fn, capture }), documentElement: { dataset: {}, setAttribute() {}, removeAttribute() {}, getAttribute: () => null, classList: { add() {}, remove() {}, contains: () => false, toggle() {} } } };
  vm.runInNewContext(ROUTE, { window, document, URLSearchParams });
  out.on = on;
  return out;
}
// a sheet the first paint does not wait for (a print one, index.html) is the screen's as soon as it is here, and nothing else is touched
const loaded = route('/').on.find((x) => x.type === 'load');
assert.equal(loaded?.capture, true, 'a load does not rise to the document: it is caught on the way down');
for (const [target, media] of [[{ tagName: 'LINK', rel: 'stylesheet', media: 'print' }, 'all'], [{ tagName: 'LINK', rel: 'preload', media: 'print' }, 'print'], [{ tagName: 'IMG', media: 'print' }, 'print']]) { loaded.fn({ target }); assert.equal(target.media, media, `${target.tagName} ${target.rel || ''}`); }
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
for (const p of ['/spx/', '/pepe/', '/tac/tide/', '/tac/']) assert.deepEqual((({ to, replaced }) => ({ to, replaced }))(route(p)), { to: null, replaced: null }, `${p} stays where it is: its own page, not sent to the front page`);
const redirects = readFileSync(new URL('../dapp/_redirects', import.meta.url), 'utf8');
for (const p of ['/starfish/docs', '/starfish/app', '/zombi', '/pepe', '/tac/tide']) assert.match(redirects, new RegExp(`^${p}\\s+${p}/\\s+301$`, 'm'), `_redirects sends ${p} to ${p}/`);
console.log('front-route pages: ok');
