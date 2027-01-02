// What the swap card keeps until it is finished: ETH that left the private pool and did not get where it was going, and a deposit box its relay never completed. The real card
// (dapp/swap/card.js) in a page over a stand-in chain (tests/lib/swap-card.mjs).
//   - each has a row of its own under the card, with the button that finishes it, and typing in the card does not take it away
//   - its record is let go only when two nodes say nothing is left there: one that is behind says so of money that has just come in
//   node --test tests/swap-card-leftovers.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { openCard, sleep, until, word } from './lib/swap-card.mjs';

const NOW = Math.floor(Date.now() / 1000), E18 = 10n ** 18n, a = (x) => '0x' + x.repeat(20);
const STUCK = a('e1'), GONE = a('e2'), DONE = a('e3'), BOX = a('b1'), BOX2 = a('b2'), USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', TO = a('77');
const exit = (escrow, age, sym) => ({ escrow, what: 'About 0.05 ETH', sym, at: NOW - age, recipe: { finalRecipient: TO, deadline: NOW + 3600, calls: [] } });
const box = (at) => ({ box: at, token: USDC, router: a('7e'), intent: { amount: '1000000', refund: a('9a'), deadline: String(NOW - 600) }, deadline: NOW - 600, pay: 'eth', at: Date.now() - 3600e3 });
const EXITS = 'tacit-swap-exits-v1', BOXES = 'tacit-swap-into-boxes-v1', kept = (k) => JSON.parse(localStorage.getItem(k) || '[]');

// the first node is behind: it has not seen what came to GONE and to BOX
const FIRST = 'https://tacit-node-gw.onrender.com/eth', behind = new Set([GONE, BOX]), holds = { [STUCK]: E18 / 20n, [GONE]: E18 / 20n, [DONE]: 0n, [BOX]: 4_200_000n, [BOX2]: 0n };
const has = (at, node, other) => (holds[at] == null ? other : node === FIRST && behind.has(at) ? 0n : holds[at]);
const p = await openCard({
  balance: (at, node) => has(at.toLowerCase(), node, 10n * E18),
  call: (to, data, node) => (data.startsWith('0x70a08231') ? '0x' + word(to === USDC ? has('0x' + data.slice(34, 74), node, 0n) : 0n) : null),
  before: () => {
    localStorage.setItem(EXITS, JSON.stringify([exit(STUCK, 600, 'USDC'), exit(GONE, 2 * 86400, 'DAI'), exit(DONE, 2 * 86400, 'USDT')]));
    localStorage.setItem(BOXES, JSON.stringify([box(BOX), box(BOX2)]));
  },
});
after(() => { setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref?.(); });

test('ETH at its escrow is a row under the card with its button, and stays while the card is used', async () => {
  const run = await until(() => p.$(`#steps [data-exit-run="${STUCK}"]`));
  assert.ok(run, 'the button that runs the swap from the wallet');
  assert.match(run.closest('section').textContent, /About 0\.05 ETH.*to USDC.*has not run/s);
  p.type('#amt', '1'); await sleep(60); p.type('#amt', '2'); await sleep(60);
  assert.ok(p.$(`#steps [data-exit-run="${STUCK}"]`), 'typing does not take it away');
  assert.equal(p.$('#steps').hidden, false);
});

test('a record of money is let go only when two nodes say nothing is left there', async () => {
  assert.ok(await until(() => !kept(EXITS).some((x) => x.escrow === DONE)), 'an exit both nodes see empty, two days on, is done with');
  assert.ok(kept(EXITS).some((x) => x.escrow === GONE), 'one that only the first node sees empty is kept');
  assert.ok(await until(() => kept(BOXES).find((x) => x.box === BOX2)?.empty), 'so is a deposit box both see empty');
  await until(() => p.asked.filter((q) => JSON.stringify(q.body || '').includes(BOX.slice(2))).length >= 3); await sleep(100);
  assert.equal(kept(BOXES).find((x) => x.box === BOX).empty, undefined, 'and one that only the first sees empty is kept');
  assert.equal(p.sent.length, 0);
});
