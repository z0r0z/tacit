// dapp/sw-register.js, the line the key-holding pages (Starfish, its wallet page, Tornado) take to register the service worker in place of chrome.js, run as it is in a vm with
// stand-ins (no browser). It does what the block in chrome.js does, with the same guards; it imports nothing, keeps nothing and sends nothing; and the three pages carry it with the
// token of its bytes. The worker's own behaviour is held by sw-fallback.test.mjs, sw-tokened.mjs and importmap-pages.mjs (a real browser: the second visit to each of these pages asks
// the server for no versioned file).
//   node --test tests/sw-register.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const SRC = read('dapp/sw-register.js');

// the page the file runs in: `over` says what is different about it
function page(over = {}) {
  const calls = [], timers = [], listeners = {};
  const navigator = over.noWorker ? {} : { serviceWorker: { register: (...a) => { calls.push(a); return over.refuse ? Promise.reject(new Error('refused')) : Promise.resolve({}); } } };
  if (over.webdriver) navigator.webdriver = true;
  const sandbox = {
    navigator,
    location: { protocol: over.protocol || 'https:' },
    document: { readyState: over.readyState || 'loading' },
    window: over.flag ? { __tacitSw: true } : {},
    addEventListener: (type, fn, opts) => { listeners[type] = { fn, opts }; },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  };
  vm.runInNewContext(SRC, sandbox, { filename: 'sw-register.js' });
  return { calls, timers, listeners };
}
const asked = (p) => JSON.stringify(p.calls);

test('it waits for the page to load, then 1.5 s, then registers /sw.js for the whole site', () => {
  const p = page();
  assert.equal(p.calls.length, 0, 'nothing is registered while the page loads');
  assert.equal(p.timers.length, 0);
  assert.equal(p.listeners.load.opts.once, true, 'one listener for the load event, taken off once it has run');
  p.listeners.load.fn();
  assert.equal(p.timers.length, 1);
  assert.equal(p.timers[0].ms, 1500);
  assert.equal(p.calls.length, 0, 'not before the delay');
  p.timers[0].fn();
  assert.equal(asked(p), '[["/sw.js",{"scope":"/"}]]');
});

test('a page that has already loaded waits the delay and no event', () => {
  const p = page({ readyState: 'complete' });
  assert.equal(p.listeners.load, undefined);
  assert.equal(p.timers.length, 1);
  assert.equal(p.timers[0].ms, 1500);
  p.timers[0].fn();
  assert.equal(asked(p), '[["/sw.js",{"scope":"/"}]]');
});

test('an automated browser registers none unless a test asks for it', () => {
  const quiet = page({ webdriver: true });
  assert.deepEqual([quiet.timers.length, Object.keys(quiet.listeners).length, quiet.calls.length], [0, 0, 0]);
  const asks = page({ webdriver: true, flag: true, readyState: 'complete' });
  assert.equal(asks.timers.length, 1);
  asks.timers[0].fn();
  assert.equal(asked(asks), '[["/sw.js",{"scope":"/"}]]');
  const real = page({ flag: true, readyState: 'complete' });                 // the flag matters only to an automated browser
  assert.equal(real.timers.length, 1);
});

test('a browser with no workers, and a page that is not http(s), do nothing', () => {
  for (const over of [{ noWorker: true }, { protocol: 'file:' }, { protocol: 'chrome-extension:' }, { protocol: 'blob:' }]) {
    const p = page({ ...over, readyState: 'complete' });
    assert.deepEqual([p.timers.length, Object.keys(p.listeners).length, p.calls.length], [0, 0, 0], JSON.stringify(over));
  }
  for (const protocol of ['https:', 'http:']) assert.equal(page({ protocol, readyState: 'complete' }).timers.length, 1, protocol);
});

test('a registration the browser refuses is not an error', async () => {
  const p = page({ refuse: true, readyState: 'complete' });
  p.timers[0].fn();
  await new Promise((r) => setImmediate(r));                                 // an unhandled rejection would fail the run here
  assert.equal(p.calls.length, 1);
});

test('it imports nothing, keeps nothing and sends nothing: one call, to the worker file', () => {
  const code = SRC.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\b(import|export|require)\b/.test(code), 'no import or export');
  assert.ok(!/\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|postMessage|localStorage|sessionStorage|indexedDB|caches|cookie)\b/.test(code), 'no network, storage or message');
  assert.ok(!/\b(document\.(?!readyState)|location\.(?!protocol))/.test(code), 'reads the page only for its ready state and its protocol');
  const registered = [...code.matchAll(/\.register\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(registered, ["'/sw.js', { scope: '/' }"]);
});

test('it registers the worker the way chrome.js does, with the same guards', () => {
  const chrome = read('dapp/chrome.js');
  for (const part of ["navigator.serviceWorker.register('/sw.js', { scope: '/' })", '1500', 'navigator.webdriver && !window.__tacitSw', '/^https?:$/.test(location.protocol)', "'serviceWorker' in navigator"]) {
    assert.ok(chrome.includes(part), `chrome.js has ${part}`);
    assert.ok(SRC.includes(part), `sw-register.js has ${part}`);
  }
});

test('the three pages that hold keys carry it, with the token of its bytes, and none of them loads chrome.js', () => {
  const token = createHash('sha256').update(readFileSync(new URL('../dapp/sw-register.js', import.meta.url))).digest('hex').slice(0, 8);
  for (const f of ['dapp/starfish/index.html', 'dapp/starfish/wallet/index.html', 'dapp/tornado/index.html']) {
    const html = read(f);
    const tags = html.match(/<script [^>]*src="\/sw-register\.js[^"]*"[^>]*><\/script>/g) || [];
    assert.equal(tags.length, 1, `${f} names it once`);
    assert.equal(tags[0], `<script type="module" src="/sw-register.js?cb=${token}" async></script>`, `${f}: a module script, off the page's critical path, with the file's token`);
    assert.ok(!html.includes('/chrome.js'), `${f} takes no chrome.js`);
  }
});
