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
  vm.runInNewContext(ROUTE, { window, URLSearchParams });
  return out;
}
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
const redirects = readFileSync(new URL('../dapp/_redirects', import.meta.url), 'utf8');
for (const p of ['/starfish/docs', '/starfish/app', '/zombi', '/pepe', '/tac/tide']) assert.match(redirects, new RegExp(`^${p}\\s+${p}/\\s+301$`, 'm'), `_redirects sends ${p} to ${p}/`);
console.log('front-route pages: ok');
