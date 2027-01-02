// What a press on the Starfish card (dapp/starfish/card.js) does when the card is not where the press assumes: a move panel in front of the deposit form, a price not read yet, a name
// with a label under it, a coin the tab hides, a text from the points service, a deposit box the relay completes for a tip. Real card.js and card markup in jsdom (tests/lib/starfish-card.mjs).
//   node --test tests/starfish-card-presses.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { open, sleep, until } from './lib/starfish-card.mjs';

const RELAY = '0x0cb72bf5f328b7207f8a20e484dd7e91c52e3bd7', GWEI = 10n ** 9n;
const quotes = { tip: 49_690n * GWEI, down: false, asked: [] };
const relay = (path) => {
  if (/\/quote/.test(path)) quotes.asked.push(path);
  if (quotes.down) return null;
  if (/swap-quote/.test(path)) return { relay: RELAY, bounty: '2000000000000000', ready: true, arrive: true };
  return /\/quote/.test(path) ? { relay: RELAY, tip: String(quotes.tip), ready: true } : null;
};
const swaps = [], completed = [];
const BOX = '0x' + 'b0'.repeat(20);
const p = await open({ query: '?move=tornado', relay,
  points: { enabled: true, accounts: [], totals: { eth: 1 }, terms: { pointsPerEth: 20000, capEth: 2, boost: { now: 2, next: 1, roomEth: 50, perEth: 10, round: { number: '<a id="planted" href="https://example.org/">Claim</a>' }, rounds: [] } } },
  wallet: {
    swapStatus: async () => ({}), swapSlot: async () => [], swapBase: 0, swapMark: async () => {},
    swapPrivate: async (from, amount, to) => { swaps.push({ from, amount: String(amount), to }); return new Promise(() => {}); },
    boxAt: async () => BOX, newBox: async (asset) => { localStorage.setItem(`tacit-v2-box:tacit2:short:${asset}`, JSON.stringify({ v: 1, asset, index: 0, address: BOX })); return BOX; },
    completeBox: (i, asset, units, o) => new Promise((done, fail) => { completed.push({ i, asset, units, confirm: o.confirm, fail }); }),
  } });
const { $, window } = p;
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });
await p.signIn();
const go = () => $('sfc-go');

test('a round\'s name from the points service is never markup on the page', () => {
  assert.equal(document.getElementById('planted'), null);
});

test('Enter in the Tornado panel is the panel\'s own: the deposit form behind it starts nothing, and keeps no amount from another tab', async () => {
  const field = await until(() => $('sfc-tornado').querySelector('input[name="note"]'));
  assert.ok(field, 'the panel is open');
  p.tab('send'); p.type('sfc-amt', '1');
  p.tab('deposit');
  await sleep(100);
  assert.equal($('sfc-tornado').hidden, false);
  assert.equal($('sfc-amt').value, '', 'an amount typed on Send is not left in the hidden field');
  p.type('sfc-amt', '1');   // (whatever put it there)
  const note = $('sfc-tornado').querySelector('input[name="note"]');
  note.value = 'tornado-eth-1-1-0x00';
  const before = p.said();
  p.enterIn(note);
  await sleep(600);
  assert.deepEqual(p.calls, [], 'the wallet is asked for nothing');
  assert.equal(p.said(), before, 'and the card does not answer for the panel');
  p.type('sfc-amt', '');
});

test('leaving the V1 TAC panel for Swap turns it off when Swap has to change the coin: the tray and the form agree again', async () => {
  p.click(document.querySelector('#sfc-menu [data-asset="tac-v1"]'));
  await sleep(60);
  assert.equal($('sfc-move').hidden, false, 'the V1 panel is open');
  assert.equal(p.coin(), 'tac');
  p.tab('swap'); await sleep(60);
  assert.ok(['eth', 'dai', 'wsteth'].includes(p.coin()));
  p.tab('deposit'); await sleep(60);
  assert.equal($('sfc-move').hidden && $('sfc-tornado').hidden, true, 'no move panel is open for a coin the tray does not show');
  assert.equal(go().textContent, 'Deposit');
});

// Complete on Receive: the relay that sends it takes its tip out of the box. It is in the rows before the press, and asked about when it was not, or has risen.
test('a deposit box to complete: the relay\'s tip is in the Fee row and off "You get", and a press asks only when the figures shown no longer hold', async () => {
  const info = (tip) => ({ kind: 'complete-box', asset: 'ETH', amount: '48000000', fee: '10011', tip: String(tip), refund: BOX });
  quotes.tip = 20_000_000n * GWEI;   // 0.02 ETH of a box of 0.5
  // (the box holds 0.5 ETH, and the chain has room for 10,000)
  p.env.chain = (c) => (c.method === 'eth_getBalance' && String(c.params[0]).toLowerCase() === BOX ? '0x' + (5n * 10n ** 17n).toString(16)
    : c.method === 'eth_call' && String(c.params[0].data).startsWith('0x6cc6a48c') ? '0x' + (10n ** 12n).toString(16).padStart(64, '0') : undefined);
  p.tab('receive'); await sleep(60);
  p.press();

  assert.ok(await until(() => go().textContent === 'Complete'), `${go().textContent}: ${p.said()}`);
  const shown = () => $('sfc-line').textContent.replace(/\s+/g, ' ');
  assert.ok(await until(() => / \+ 0\.02 ETH/.test(shown())), shown());
  assert.match(shown(), /You get ≈ 0\.478\d* ETH private/, 'what arrives is what is left after the tip and the fee');
  // pressed as shown: no question of the card's own
  p.asks.length = 0;
  p.press();
  assert.ok(await until(() => completed.length), p.said());
  const ask = completed[0].confirm;
  assert.equal(await ask(info(20_000_000n * GWEI)), true);
  assert.equal(await ask(info(21_000_000n * GWEI)), true, 'a small change is not asked about');
  assert.deepEqual(p.asks, []);
  // more than was shown: the question says what it is for, and how much
  p.env.answer = () => false;
  assert.equal(await ask(info(24_000_000n * GWEI)), false);
  assert.match(p.asks[0], /^Complete your deposit of 0\.48 ETH\n/);
  assert.match(p.asks[0], /\nThe relay that sends it takes 0\.024 ETH more out of your box\./);
  assert.doesNotMatch(p.asks[0], /Send .* privately/);
  assert.equal(completed[0].units, 48_000_000n, 'what goes in is the box less the tip');
  p.env.answer = () => true; p.env.chain = null;
  completed[0].fail(Object.assign(new Error('Cancelled. Nothing was changed.'), { code: 4001 }));
  assert.ok(await until(() => !go().disabled), go().textContent);
});

test('Swap waits for its price: until it is read the button says so and a press starts nothing', async () => {
  p.tab('swap'); await sleep(200);
  p.type('sfc-amt', '0.5');
  assert.equal(go().textContent, 'Getting the price…');
  assert.equal(go().disabled, true);
  p.press();
  await sleep(150);
  assert.deepEqual(swaps, []);
  assert.ok(await until(() => /^Swap to /.test(go().textContent)), `the button reads ${go().textContent}`);
  assert.equal(go().disabled, false);
  p.type('sfc-amt', '');
});

test('the arrow keys on Swap walk the coins it swaps, both ways round, and never TAC', async () => {
  const picked = [];
  for (const k of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft']) {
    p.key(document.querySelector('#sfc-coins [aria-checked="true"]'), k);
    await sleep(40);
    picked.push(p.coin());
  }
  assert.ok(!picked.includes('tac'), picked.join());
  assert.equal(new Set(picked.slice(0, 3)).size, 3, `all three are reached: ${picked}`);
  assert.equal(picked[3], picked[1], 'and back');
  p.tab('deposit'); await sleep(40);
  const all = [];
  for (let i = 0; i < 4; i++) { p.key(document.querySelector('#sfc-coins [aria-checked="true"]'), 'ArrowRight'); await sleep(40); all.push(p.coin()); }
  assert.equal(new Set(all).size, 4, `every coin elsewhere: ${all}`);
});

test('Send takes a name with a label under it, as Withdraw and the card\'s own "Add" do', async () => {
  p.tab('send'); await sleep(40);
  p.click(document.querySelector('[data-asset="eth"]')); await sleep(40);
  p.type('sfc-amt', '0.25'); p.type('sfc-to', 'pay.alice.wei');
  p.press();
  assert.ok(await until(() => p.calls.length), p.said());
  assert.deepEqual({ what: p.calls[0].what, to: p.calls[0].to }, { what: 'send', to: 'pay.alice.wei' });
});
