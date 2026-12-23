// The front page's story (dapp/lander/): what its labels say, and that the page, the labels and the scene agree.
//   node --test tests/lander.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MOVES, PARTS, labelOf } from '../dapp/lander/contracts.js';
import { PARTS as PARTS_N, STEP, STILLS, clockAt } from '../dapp/lander/clock.js';

const read = (f) => readFileSync(new URL(`../dapp/${f}`, import.meta.url), 'utf8');
const page = read('index.html');

test('a part with no address, or a wrong one, reads Soon and links nowhere', () => {
  for (const address of [null, undefined, '', '0x', '0x1234', '0x' + '0'.repeat(40), '0x' + 'g'.repeat(40), '0x' + 'a'.repeat(41)])
    assert.deepEqual(labelOf({ name: 'x', address, page: '/x/', word: 'Live' }), { live: false, text: 'Soon', href: null }, String(address));
});
test('an address turns the label into a link: to its page, else to the contract', () => {
  const address = '0x' + 'ab'.repeat(20);
  assert.deepEqual(labelOf({ name: 'x', address, page: '/x/', word: 'Beta' }), { live: true, text: 'Beta', href: '/x/' });
  assert.equal(labelOf({ name: 'x', address, page: null, word: 'Live' }).href, `https://etherscan.io/address/${address}`);
});
test('Taxis is no contract of ours: its label is the link to its demos', () => {
  assert.deepEqual(labelOf(PARTS.taxis), { live: true, text: 'Demos', href: '/taxis/' });
});
test('the story has as many parts as the page has words for', () => {
  assert.equal(page.split('<div class="ld-step">').length - 1, Number(/PARTS = (\d+)/.exec(read('lander/clock.js'))[1]));
});
test('the page shows every part, and says without a script what the script will say', () => {
  const drawn = [...page.matchAll(/<b>([^<]+)<\/b><(a|span) class="ld-chip( live)?" data-part="(\w+)"(?: href="([^"]+)")?><i>([^<]+)<\/i>/g)];
  assert.deepEqual([...new Set(drawn.map((m) => m[4]))].sort(), Object.keys(PARTS).sort());
  for (const [, name, tag, live, key, href, word] of drawn) {
    const want = labelOf(PARTS[key]);
    assert.deepEqual([name, word, !!live, href || null, tag], [PARTS[key].name, want.text, want.live, want.href, want.href ? 'a' : 'span'], key);
    assert.equal(page.includes(`<a class="ld-to" href="${want.href}">Open ${name} `), !!want.href, `${key}: a way in, once it is live`);
  }
});
test('Starfish is the beta contract its own page reads', () => {
  assert.ok(read('starfish/tracker-config.js').toLowerCase().includes(PARTS.starfish.address.toLowerCase()));
});
test('the two V2 buttons and their note are the ones contracts.js names', () => {
  for (const k of ['deposit', 'from']) assert.ok(page.includes(`data-move="${k}" href="${MOVES[k]}"`), k);
  assert.ok(page.includes(`id="ld-note">${MOVES.note}</p>`));
});
test('the story\'s clock only runs forward, and each part\'s picture lands inside its own part', () => {
  assert.equal(STILLS.length, PARTS_N);
  STILLS.forEach((c, k) => assert.ok(c > k * STEP && c < (k + 1) * STEP, `part ${k + 1}`));
  for (let i = 1, was = clockAt(0); i <= 2000; i++) { const c = clockAt(i / 2000); assert.ok(c > was, `at ${i / 2000}`); was = c; }
});
test('Tacit\'s coin is drawn in the colour of its mark', () => {
  const [, hex] = /<symbol id="tk-tac"[\s\S]*?<path[^>]* stroke="#(\w{6})"/.exec(page);
  assert.ok(read('starfish/glyph/coins.js').includes(`tac: { rgb: "${hex.match(/../g).map((x) => parseInt(x, 16)).join()}"`));
});
