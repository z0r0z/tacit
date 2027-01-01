// dapp/next-page.js: which pages are asked for ahead of a press, when, and how many.
//   node --test tests/next-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

let n = 0;
/** The module in a page of its own: what it asked for, and how to point at and press a link. */
async function page(t, { html = '', saveData = false, prefetch = true, pages = {}, seen = [] } = {}) {
  const { window } = new JSDOM(`<head></head><body>${html}</body>`, { url: 'https://tacit.finance/' }), { document } = window, fetched = [];
  const set = { document, location: window.location, navigator: { connection: { saveData } }, performance: { now: () => 0, getEntriesByName: (u) => (seen.includes(u) ? [{}] : []) },
    fetch: async (u) => { fetched.push(u); return { ok: u in pages, text: async () => pages[u], blob: async () => null }; } };
  for (const [k, value] of Object.entries(set)) {
    const was = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { configurable: true, value });
    t.after(() => (was ? Object.defineProperty(globalThis, k, was) : delete globalThis[k]));
  }
  window.HTMLLinkElement.prototype.__defineGetter__('relList', () => ({ supports: (k) => prefetch && k === 'prefetch' }));
  t.after(() => window.close());
  const m = await import(`../dapp/next-page.js?${++n}`);
  const send = (type, el, more) => el.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true }), { button: 0, pointerType: 'mouse' }, more));
  return { ...m, document, fetched, send, asked: () => [...document.head.querySelectorAll('link[rel="prefetch"]')].map((l) => l.getAttribute('href')), $: (s) => document.querySelector(s) };
}
const rest = () => new Promise((r) => setTimeout(r, 110));

test('the mouse resting on a link asks for its page, once; passing over one does not', async (t) => {
  const p = await page(t, { html: '<a id="a" href="/farm/">Farm</a><a id="b" href="/shop/"><b>NFTs</b></a>' });
  p.follow();
  p.send('pointerover', p.$('#a')); p.send('pointerover', p.$('#b b'));
  await rest();
  assert.deepEqual(p.asked(), ['/shop/']);
  p.send('pointerover', p.document.body); p.send('pointerover', p.$('#b')); await rest(); p.send('pointerdown', p.$('#b'));
  assert.deepEqual(p.asked(), ['/shop/']);
});

test('a touch asks as it goes down, and not for passing over; neither does another button of the mouse', async (t) => {
  const p = await page(t, { html: '<a href="/farm/">Farm</a>' });
  p.follow();
  p.send('pointerover', p.$('a'), { pointerType: 'touch' }); await rest(); p.send('pointerdown', p.$('a'), { button: 2 });
  assert.deepEqual(p.asked(), []);
  p.send('pointerdown', p.$('a'), { pointerType: 'touch' });
  assert.deepEqual(p.asked(), ['/farm/']);
});

test('an address with an amount in it is asked for by the press alone', async (t) => {
  const p = await page(t, { html: '<a href="/starfish/?asset=eth&amt=2">Deposit</a>' });
  p.follow();
  p.send('pointerover', p.$('a')); await rest();
  assert.deepEqual(p.asked(), []);
  p.send('pointerdown', p.$('a'));
  assert.deepEqual(p.asked(), ['/starfish/?asset=eth&amt=2']);
});

test('only pages of this site: not a file, another site, a new tab, a download or the page that is open', async (t) => {
  const p = await page(t);
  for (const to of ['/tacit-whitepaper.pdf', '/front/main.js', 'https://etherscan.io/', '/#/chains', '/', null, '']) p.ask(to);
  assert.deepEqual(p.asked(), []);
  const q = await page(t, { html: '<a href="/farm/" target="_blank">x</a><a href="/shop/" download>y</a>' });
  q.follow(); for (const a of q.document.querySelectorAll('a')) q.send('pointerdown', a);
  assert.deepEqual(q.asked(), []);
});

test('six pages in all, and none where the browser saves data', async (t) => {
  const p = await page(t);
  for (let i = 0; i < 9; i++) p.ask(`/p${i}/`);
  assert.equal(p.asked().length, 6);
  const q = await page(t, { saveData: true });
  q.ask('/farm/'); await q.warm('/starfish/');
  assert.deepEqual([q.asked(), q.fetched], [[], []]);
});

test('a page someone is on the way to: its scripts and styles by its own list, less those this page has', async (t) => {
  const html = '<link rel="modulepreload" href="/starfish/card.js?cb=1"><link rel="modulepreload" href="/private-route.js?cb=2"><link rel="stylesheet" href="/starfish/tracker.css?cb=3"><link rel="preconnect" href="https://x.example"><link rel="icon" href="/favicon.svg">';
  const p = await page(t, { pages: { '/starfish/': html }, seen: ['https://tacit.finance/private-route.js?cb=2'] });
  await p.warm('/starfish/'); await p.warm('/starfish/');
  assert.deepEqual(p.fetched, ['/starfish/']);
  assert.deepEqual(p.asked(), ['/starfish/card.js?cb=1', '/starfish/tracker.css?cb=3']);
  await p.warm('/nothing/');
  assert.equal(p.asked().length, 2);
});

test('a browser without prefetch is handed an ordinary request', async (t) => {
  const p = await page(t, { prefetch: false });
  p.ask('/farm/');
  assert.deepEqual([p.asked(), p.fetched], [[], ['/farm/']]);
});
