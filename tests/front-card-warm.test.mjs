// The front page's card (dapp/front/tile.js warm): what the page it leads to is made of, fetched once the card is opened.
//   node --test tests/front-card-warm.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

let n = 0;
async function card(t, { saveData = false, pages = {}, has = [] } = {}) {
  const { window } = new JSDOM('<div class="hero-go"><button data-hx="pool:eth">Starfish</button></div><div id="hx-body"><div id="hxd"><button data-pl="eth" aria-checked="true"></button><button data-pl="spx" aria-checked="false"></button></div><button id="sf-go"></button></div>', { url: 'https://tacit.finance/' });
  const { document } = window, asked = [];
  const set = { window, document, localStorage: window.localStorage, location: window.location, navigator: { connection: { saveData } },
    performance: { now: () => 0, getEntriesByName: (u) => (has.includes(u) ? [{}] : []) }, fetch: async (u) => { asked.push(u); return { ok: u in pages, text: async () => pages[u], blob: async () => null }; } };
  for (const [k, value] of Object.entries(set)) {
    const was = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, value });
    t.after(() => (was ? Object.defineProperty(globalThis, k, was) : delete globalThis[k]));
  }
  t.after(() => window.close());
  return { ...await import(`../dapp/front/tile.js?warm${++n}`), $: (s) => document.querySelector(s), asked };
}
const HEAD = '<link rel="modulepreload" href="/starfish/card.js?cb=1"><link rel="modulepreload" href="/private-route.js?cb=2"><link rel="stylesheet" href="/starfish/tracker.css?cb=3"><link rel="preconnect" href="https://x.example"><link rel="icon" href="/favicon.svg">';
const settle = () => new Promise((r) => setTimeout(r, 20));

test('the scripts and styles the page names, less those already here, and once', async (t) => {
  const c = await card(t, { pages: { '/starfish/': HEAD }, has: ['https://tacit.finance/private-route.js?cb=2'] });
  await c.warm('/starfish/'); await c.warm('/starfish/');
  assert.deepEqual(c.asked, ['/starfish/', '/starfish/card.js?cb=1', '/starfish/tracker.css?cb=3']);
});
test('a page that does not answer, the page that is open, and a browser that saves data: nothing more', async (t) => {
  const c = await card(t);
  await c.warm('/spx/'); await c.warm('/'); await c.warm('');
  assert.deepEqual(c.asked, ['/spx/']);
  const d = await card(t, { saveData: true });
  await d.warm('/starfish/');
  assert.deepEqual(d.asked, []);
});
test('opening the card, or a press in it, fetches for the pool it shows', async (t) => {
  const c = await card(t, { pages: { '/starfish/': '', '/spx/': '' } });
  await settle(); assert.deepEqual(c.asked, [], 'nothing before it is opened');
  c.$('.hero-go button').click(); await settle();
  assert.deepEqual(c.asked, ['/starfish/']);
  c.$('[data-pl="eth"]').setAttribute('aria-checked', 'false'); c.$('[data-pl="spx"]').setAttribute('aria-checked', 'true');
  c.$('[data-pl="spx"]').click(); await settle();
  assert.deepEqual(c.asked, ['/starfish/', '/spx/']);
});
test('a press on Deposit opens the page itself: nothing is fetched ahead of it', async (t) => {
  const c = await card(t, { pages: { '/starfish/': HEAD } });
  c.$('#sf-go').click(); await settle();
  assert.deepEqual(c.asked, []);
});
