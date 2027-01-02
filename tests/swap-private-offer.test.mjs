// "Swap privately" on an amount refused for its size (dapp/swap/card.js): the card names one that goes through, the button fills it in, and what comes for an amount no longer there is not shown.
// The real card in jsdom (tests/lib/swap-card.mjs) over a stand-in for the private way itself (dapp/swap/hop.js, whose own part is in swap-hop-rows.test.mjs).
//   node --test tests/swap-private-offer.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { openCard, sleep, until } from './lib/swap-card.mjs';

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  return s.startsWith('/swap/hop.js') ? { url: 'data:text/javascript,' + encodeURIComponent('export const makeHops = () => globalThis.__hops;'), format: 'module', shortCircuit: true } : next(s, c);
}`));
// the private way: ENS takes up to `most` and is worth its fees from `least` on; `offer` holds back what `fits` answers
const way = { most: 42_000_000n, least: 5_000_000n, asked: [], looked: [], offer: null, readied: 0, row: '', tick: async () => {} };
const fees = { depositFee: 40_000n, sendFee: 40_000n, bounty: 90_000n };
globalThis.__hops = { rows: () => [], html: () => way.row, tick: (...a) => way.tick(...a), warm: async () => {}, busy: () => false, goes: () => false, ready: async () => { way.readied++; },
  quote: async (_from, units) => { way.asked.push(units); if (units > way.most) throw Object.assign(new Error('Uniswap’s ENS pools are too thin to hold a private swap of this much to a fair price.'), { pools: {} });
    if (units < way.least) throw Object.assign(new Error('That is too little: the fees come to 0.0017 ETH right now.'), { worth: () => true });
    return { ...fees, floor: units * 300n * 10n ** 10n, about: units * 310n * 10n ** 10n }; },
  fits: async (_from, units, _out, e, was) => { way.looked.push([units, !!e.pools, was ?? null]); const u = e.pools ? way.most : way.least; if (way.offer) await way.offer; return u; } };
const p = await openCard({ url: 'https://tacit.finance/swap?from=ETH&to=ENS&private=swap' }); p.card.load(new URLSearchParams('from=ETH&to=ENS&private=swap'));
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });
const { $, type, go } = p, line = () => $('#hop-line')?.textContent || '', says = (re) => until(() => re.test(line()));
const held = () => { let free; way.offer = new Promise((ok) => { free = () => { way.offer = null; ok(); }; }); return free; };

test('an amount the pools do not carry: the most that goes through is named, and the button fills it in', async () => {
  assert.ok(await until(() => $('#hop-on')?.getAttribute('aria-checked') === 'true'), 'the link opens the private way');
  // (to a screen reader the switch is called by its name, and the figures that change under it are what it says besides)
  assert.equal($(`#${$('#hop-on').getAttribute('aria-labelledby')}`).textContent, 'Swap privately'); assert.equal($('#hop-on').getAttribute('aria-describedby'), $('#hop-line').id);
  const free = held(); type('#amt', '5');
  assert.ok(await says(/too thin to hold a private swap of this much to a fair price\.$/), line()); assert.equal(go().textContent.trim(), 'Try another amount or coin'); assert.equal(go().disabled, true);
  free(); assert.ok(await says(/fair price\. Up to 0\.42 ETH goes through\.$/), line());
  assert.equal(go().textContent.trim(), 'Use 0.42 ETH'); assert.equal(go().disabled, false); assert.equal($('#amt').value, '5', 'nothing is changed until it is pressed');
  go().click(); assert.equal($('#amt').value, '0.42'); assert.ok(await says(/^About /), line()); assert.match(go().textContent, /^Swap privately/); assert.equal(way.asked.at(-1), 42_000_000n);
  assert.equal(p.sent.length, 0, 'and it is the amount alone that the press changes');
  assert.ok(await until(() => way.readied === 1, 5000), 'a figure that has stood a moment: what the press needs is read ahead of it'); assert.equal(p.sent.length, 0);
});
test('an amount too little for its fees: the least that is worth them is named', async () => {
  type('#amt', '0.001'); assert.ok(await says(/^That is too little: .* right now\. From 0\.05 ETH up, the fees are under a tenth\.$/), line());
  assert.equal(go().textContent.trim(), 'Use 0.05 ETH'); go().click(); assert.equal($('#amt').value, '0.05'); assert.ok(await says(/^About /), line());
});
test('what is found for an amount that is no longer on the card is not shown', async () => {
  const free = held(); type('#amt', '6'); assert.ok(await says(/too thin/)); type('#amt', '0.2'); assert.ok(await says(/^About /), line());
  free(); await sleep(60); assert.match(line(), /^About /); assert.match(go().textContent, /^Swap privately/);
  type('#amt', '7'); assert.ok(await says(/Up to 0\.42 ETH goes through/), line());
});
test('a coin whose pools carry no amount worth its fees: that is said, with what to do instead, and no amount is offered', async () => {
  const most = way.most; way.most = 0n; type('#amt', '8');
  assert.ok(await says(/fair price\. No amount worth its fees goes through: swap to it publicly, or receive another coin\.$/), line()); assert.equal(go().textContent.trim(), 'Try another coin'); assert.equal(go().disabled, true);
  way.most = most; type('#amt', '7'); assert.ok(await says(/Up to 0\.42 ETH goes through/), line());
});
test('read again a minute on, the amount named stays while it is looked at again, and follows the pools', async () => {
  const now = Date.now; try {
    Date.now = () => now() + 61_000; way.looked.length = 0; const free = held(); way.most = 30_000_000n; type('#amt', '7.0'); type('#amt', '7');
    assert.ok(await until(() => way.looked.length), 'it is read again'); assert.deepEqual(way.looked[0], [700_000_000n, true, 42_000_000n], 'and told what was named before');
    assert.equal(go().textContent.trim(), 'Use 0.42 ETH'); free(); assert.ok(await says(/Up to 0\.3 ETH goes through/), line()); assert.equal(go().textContent.trim(), 'Use 0.3 ETH');
  } finally { Date.now = now; }
});
test('"Sign in to carry on" under a private swap on its way: what the wallet is asked for is said, and gone once it is signed; why it was not signed is said', async () => {
  const q = () => $('#q').textContent.trim(), SIGN = 'Sign the Starfish message in your wallet. It opens your private balance and moves nothing.'; let end;
  way.row = '<section class="plan"><button type="button" class="btn" data-hop-sign>Sign in to carry on</button></section>';
  way.tick = (sign, onStep) => (sign ? new Promise((ok, no) => { end = { ok, no }; onStep('sign'); }) : Promise.resolve());
  document.dispatchEvent(new window.Event('visibilitychange')); const press = async () => { end = null; (await until(() => $('#hop-rows [data-hop-sign]'))).click(); assert.ok(await until(() => end)); };
  await press(); assert.equal(q(), SIGN); end.ok(); assert.ok(await until(() => q() === ''), q());
  await press(); assert.equal(q(), SIGN); end.no(new Error('Cancelled in your wallet.')); assert.ok(await until(() => q() === 'Cancelled in your wallet.'), q());
  way.row = '';
});
