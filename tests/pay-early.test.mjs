// Where /pay/ goes before it is drawn (dapp/pay/early.js): on to /pay/eth/ with no view named and for the links ETH's page had before it had its own address,
// with what the link carries; and nowhere for Bitcoin's and TAC's own views, which are this page's.
// Run: node tests/pay-early.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../dapp/pay/early.js', import.meta.url), 'utf8');
function open(hash = '', search = '') {
  const went = [], style = {}, window = {}, location = { hash, search, replace: (to) => went.push(to) };
  runInNewContext(code, { window, location, document: { documentElement: { style } } });
  return { to: went[0] ?? null, n: went.length, leaving: !!window.payLeaving, hidden: style.display === 'none', window, went };
}
const link = 'gift=abc&amt=1', cases = [
  ['', '', '/pay/eth/'], ['#', '', '/pay/eth/'],
  ['#eth', '', '/pay/eth/'], ['#eth/send', '', '/pay/eth/#send'],
  ['#deposit', '', '/pay/eth/#deposit'], ['#send&to=tacit1x', '', '/pay/eth/#send&to=tacit1x'], [`#${link}`, '', `/pay/eth/#${link}`], ['#proof=x', '', '/pay/eth/#proof=x'], ['#base,withdraw', '', '/pay/eth/#base,withdraw'],
  ['#btc', '', null], ['#btc/receive', '', null], ['#tac', '', null], ['#tac&pay=x', '', null], ['#btc&gift=x', '', null], ['#sp=x', '', null], ['', '?to=x', null],
];
for (const [hash, search, to] of cases) {
  const r = open(hash, search), at = `/pay/${search}${hash}`;
  assert.equal(r.to, to, at); assert.equal(r.n, to ? 1 : 0, at); assert.equal(r.leaving, !!to, at); assert.equal(r.hidden, !!to, `${at}: nothing of this page shows while it goes`);
}
const r = open('#btc');
assert.equal(r.window.payElsewhere('#tac/send'), false); assert.equal(r.window.payElsewhere('#eth/receive'), true);
assert.deepEqual(r.went, ['/pay/eth/#receive'], 'a hash the open page is given goes by the same rule');
// the page asks it first, before what it would load or draw
const html = readFileSync(new URL('../dapp/pay/index.html', import.meta.url), 'utf8'), at = html.search(/<script src="\/pay\/early\.js\?cb=[0-9a-f]{8}"><\/script>/);
assert.ok(at > html.indexOf('Content-Security-Policy') && at < html.indexOf('<link ') && at < html.indexOf('<style') && at < html.indexOf('<body'));
console.log(`${cases.length + 2} checks, 0 failed`);
