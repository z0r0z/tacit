// front-route.js sends a page's bare address (no trailing slash), which the host's catch-all answers with the front page, on to the page's own folder.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROUTE = readFileSync(new URL('../dapp/front-route.js', import.meta.url), 'utf8');
function route(url) {
  const u = new URL(url, 'https://tacit.finance');
  const out = { to: null, replaced: null }, on = {};
  const window = {
    location: { pathname: u.pathname, search: u.search, hash: u.hash, replace: (to) => { out.to = to; } },
    history: { replaceState: (_s, _t, to) => { out.replaced = to; } },
  };
  const document = { documentElement: { dataset: {} }, addEventListener: (type, fn) => { on[type] = fn; } };
  vm.runInNewContext(ROUTE, { window, document, URLSearchParams });
  heard = on;
  return out;
}
let heard = null;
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
for (const p of ['/spx/', '/pepe/', '/tac/tide/', '/tac/']) assert.deepEqual(route(p), { to: null, replaced: null }, `${p} stays where it is: its own page, not sent to the front page`);
// the sheets the first paint does not wait for are asked for as print ones: each becomes the screen's as it lands, and nothing else is touched
const sheet = { tagName: 'LINK', rel: 'stylesheet', media: 'print' }, other = { tagName: 'LINK', rel: 'modulepreload', media: 'print' };
heard.load({ target: sheet }); heard.load({ target: other }); heard.load({ target: null });
assert.deepEqual([sheet.media, other.media], ['all', 'print'], 'a print sheet is let in when it has loaded');
const redirects = readFileSync(new URL('../dapp/_redirects', import.meta.url), 'utf8');
for (const p of ['/starfish/docs', '/starfish/app', '/zombi', '/pepe', '/tac/tide']) assert.match(redirects, new RegExp(`^${p}\\s+${p}/\\s+301$`, 'm'), `_redirects sends ${p} to ${p}/`);
console.log('front-route pages: ok');
