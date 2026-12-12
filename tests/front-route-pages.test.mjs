// front-route.js sends a page's bare address (no trailing slash), which the host's catch-all answers with the front page, on to the page's own folder.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { isolationHeaders } from '../tools/site-isolation-rules.mjs';

const ROUTE = readFileSync(new URL('../dapp/front-route.js', import.meta.url), 'utf8');
function route(url) {
  const u = new URL(url, 'https://tacit.finance');
  const out = { to: null, replaced: null };
  const window = {
    location: { pathname: u.pathname, search: u.search, hash: u.hash, replace: (to) => { out.to = to; } },
    history: { replaceState: (_s, _t, to) => { out.replaced = to; } },
  };
  const document = { documentElement: { dataset: {} } };
  vm.runInNewContext(ROUTE, { window, document, URLSearchParams });
  if (document.documentElement.dataset.page) out.page = document.documentElement.dataset.page;
  return out;
}
for (const [from, to] of [
  ['/starfish/docs', '/starfish/docs/'],
  ['/starfish/docs?x=1#a', '/starfish/docs/?x=1#a'],
  ['/praxis/signet', '/praxis/signet/'],
  ['/starfish', '/starfish/'],
  ['/zombi', '/zombi/'],
  ['/praxis', '/praxis/'],
]) assert.equal(route(from).to, to, `${from} → ${to}`);
assert.equal(route('/borrow').replaced, '/#borrow', 'a front-page view still stays on the front page');
const redirects = readFileSync(new URL('../dapp/_redirects', import.meta.url), 'utf8');
for (const p of ['/starfish/docs', '/zombi']) assert.match(redirects, new RegExp(`^${p}\\s+${p}/\\s+301$`, 'm'), `_redirects sends ${p} to ${p}/`);
for (const slug of ['swap', 'send', 'request', 'link', 'shield', 'cross']) {
  const path = `/${slug}`;
  const suffix = '?src=menu&src=old#keep';
  for (const tail of ['', '/', '/index.html']) {
    assert.deepEqual(route(path + tail + suffix), { to: null, replaced: tail ? path + suffix : null, page: 'swap' });
    assert.deepEqual(isolationHeaders(path + tail), isolationHeaders('/'));
  }
  assert.ok(redirects.includes(`${path}  ${path}/index.html  200`));
}
assert.equal(route('/swap/#earn').to, '/#farm/public');
assert.equal(route('/swap/#pool').replaced, '/swap?from=tETH&to=TAC&from-at=btc&to-at=btc&pool=1');
assert.equal(route('/swap#bitcoin').replaced, '/swap?from=tETH&to=TAC&from-at=btc&to-at=btc');
console.log('front-route pages: ok');
