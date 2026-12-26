import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';

const read = file => readFileSync(new URL('../dapp/' + file, import.meta.url), 'utf8');
const main = read('front/main.js');
// Exercise the real listener handoff without starting unrelated homepage services.
const start = main.indexOf('if (TILE.live) {');
const end = main.indexOf('\npaintHx();', start);
assert.ok(start >= 0 && end > start);

for (const action of ['click', 'Enter']) {
  test(`deposit ${action} before and after homepage takeover`, async t => {
    const { window } = new JSDOM(read('index.html').replace(/<style[^>]*>[^]*?<\/style>/gi, ''), { url: 'https://example.invalid/' });
    const { document, AbortController, localStorage } = window;
    document.documentElement.dataset.hxFirst = 'starfish';
    const urls = [];
    const location = { assign: url => urls.push(url) };
    t.after(() => window.close());
    for (const [key, value] of Object.entries({ window, document, AbortController, localStorage, location })) {
      const old = Object.getOwnPropertyDescriptor(globalThis, key);
      t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    const { TILE, wireTile } = await import('../dapp/front/tile.js?' + action);
    assert.equal(TILE.live, true);
    const $ = selector => document.querySelector(selector);
    const input = $('#sf-amt');
    const type = value => {
      input.value = value;
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
      assert.equal(input.validationMessage, '');
    };
    const submit = () => {
      if (action === 'click') $('#sf-go').click();
      else {
        const event = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        assert.ok(event.defaultPrevented);
      }
    };
    const reject = (value, reason) => {
      type(value);
      submit();
      assert.equal(input.value, value);
      assert.match(input.validationMessage, reason);
      assert.deepEqual(urls, []);
    };
    reject('1 000', /spaces/);
    type('0,5');
    submit();
    assert.deepEqual(urls.splice(0), ['/starfish/?asset=eth&amt=0.5']);

    type('1,25');
    const HX = { tab: 'starfish' };
    runInNewContext(main.slice(start, end), {
      TILE, wireTile, HX, $, hxShut: () => false, sfWorth: () => {},
      sfState: () => ({ pool: HX.sfa, pay: HX.sfp, amt: HX.sfAmt }),
    });
    assert.equal(HX.sfAmt, '1,25');
    assert.equal(input.value, '1,25');
    submit();
    assert.deepEqual(urls.splice(0), ['/starfish/?asset=eth&amt=1.25']);
    reject('00000000000001', /12 digits.*leading zeros/);
    reject('1\u202f000', /spaces/);
    type('2.75');
    assert.equal(HX.sfAmt, '2.75');
    assert.equal(TILE.amt, '1,25');
    submit();
    assert.deepEqual(urls, ['/starfish/?asset=eth&amt=2.75']);
  });
}
