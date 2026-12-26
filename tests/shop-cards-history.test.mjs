// A card's ownership history on the shop page (dapp/shop/cards-app.js readHistory): one that could not be read is asked for again the next time the card is opened. The function is
// taken from the page's own source and run with a made-up API.
// Run: node --test tests/shop-cards-history.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/shop/cards-app.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const fn = src.match(/^  async function readHistory\([\s\S]*?^  }$/m)?.[0];
assert.ok(fn, 'readHistory is in cards-app.js');

const CARD = '0x' + 'Ab'.repeat(20), KEY = `${CARD.toLowerCase()}:7`;
const ROWS = { ok: true, more: false, transfers: [{ at: 1, tx: '0x1' }, { at: 2, tx: '0x2' }] };
// `answers`: what the API says to each request in turn (a function is called, so it can throw or wait)
function page(answers) {
  const C = { hist: {}, histOf: KEY, view: {} }, asked = [], timers = [];
  const fetch = async (url) => { asked.push(url); const a = answers.shift(); const j = typeof a === 'function' ? await a() : a; return { json: async () => j }; };
  const read = new Function('C', 'keyOf', 'HISTORY_API', 'fetch', 'renderModal', 'setTimeout', `${fn}\nreturn readHistory;`)(
    C, (c, t) => `${String(c).toLowerCase()}:${t}`, 'https://api.test/nft/history', fetch, () => {}, (f) => { timers.push(f); });
  return { C, asked, timers, open: () => read(CARD, 7n) };
}

for (const [name, answer] of [
  ['a request that fails', () => { throw new Error('timed out'); }],
  ['an API that is busy', { ok: false, error: 'too many requests' }],
]) {
  test(`${name}: the history is asked for again when the card is opened again`, async () => {
    const p = page([answer, ROWS]);
    await p.open();
    assert.equal(p.C.hist[KEY], null, 'it is said to be unread');
    await p.open();
    assert.equal(p.asked.length, 2, 'asked again');
    assert.deepEqual(p.C.hist[KEY].rows.map((x) => x.tx), ['0x2', '0x1'], 'and shown, newest first');
  });
}

test('a history that was read is not asked for again, one with no transfers included', async () => {
  for (const a of [ROWS, { ok: true, more: false, transfers: [] }]) {
    const p = page([a]);
    await p.open(); await p.open();
    assert.equal(p.asked.length, 1);
  }
});

test('a card opened again while its history is on the way asks once', async () => {
  let answer;
  const p = page([() => new Promise((r) => { answer = r; })]);
  const first = p.open();
  await p.open();
  assert.equal(p.asked.length, 1);
  answer(ROWS); await first;
  assert.equal(p.C.hist[KEY].rows.length, 2);
});

test('while the node reads a card for the first time, opening it again does not start a second round of questions', async () => {
  const p = page([{ ok: true, pending: true }, ROWS]);
  await p.open(); await p.open();
  assert.equal(p.asked.length, 1); assert.equal(p.timers.length, 1);
  await p.timers[0]();
  await new Promise((r) => setImmediate(r));
  assert.equal(p.asked.length, 2); assert.equal(p.C.hist[KEY].rows.length, 2);
});
