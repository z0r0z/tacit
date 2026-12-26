// The Starfish wallet page carries its card in its HTML as page.js first draws it, so it is on screen before the script is. The two must stay one: this draws the card
// for a visitor with no wallet open and compares it with what the page carries.
//   node --test tests/starfish-wallet-first-view.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from './_jsdom.mjs';

const html = readFileSync(new URL('../dapp/starfish/wallet/index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'https://tacit.finance/starfish/wallet/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event });
Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true });
Object.defineProperty(globalThis, 'location', { value: dom.window.location, configurable: true });
globalThis.fetch = async () => { throw new Error('no network in this test'); };
const { createV2Ui } = await import('../dapp/starfish/wallet/starfish-v2.js');

test('the card in the page is the card the script first draws', () => {
  const carried = document.getElementById('card').innerHTML;
  assert.match(carried, /Connect wallet/);
  const root = document.createElement('div'), accountRoot = document.createElement('div');
  createV2Ui({ getWallet: () => null, getAddress: () => null, connect: async () => {} }).render({ root, accountRoot });
  assert.equal(carried, root.innerHTML);
});

test('its sheet is in the page, so the script asks for no second one', () => {
  assert.equal(document.querySelectorAll('link[data-v2-css]').length, 1);
  assert.ok(document.querySelector('link[data-v2-css][data-in-page]').getAttribute('href').startsWith('/starfish/wallet/v2.css'));
});
