#!/usr/bin/env node
// dapp/front-guard.js reacts to the page's own module failing to load (an external script, /front/main.js) and ignores an optional module (/px-strip.js).
// No browser: the guard runs against a stand-in window and document.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const SRC = readFileSync(join(new URL('../', import.meta.url).pathname, 'dapp', 'front-guard.js'), 'utf8');
let n = 0, fails = 0;
const ok = (c, s) => { if (c) { n++; console.log('  ok   ' + s); } else { fails++; console.log('FAIL   ' + s); } };

function boot(navType = 'navigate') {
  const handlers = [], said = [];
  const el = () => ({ append() {}, after() {}, setAttribute() {}, className: '', textContent: '', isConnected: true });
  const sk = { after(b) { said.push(b); } };
  const win = {
    reloads: 0, location: { reload() { win.reloads++; } },
    addEventListener: (t, f) => { if (t === 'error') handlers.push(f); },
    setTimeout: () => 0,
  };
  const ctx = { window: win, document: { querySelector: () => sk, createElement: el }, performance: { now: () => 0, getEntriesByType: () => [{ type: navType }] } };
  vm.runInNewContext(SRC, ctx);
  const fail = (t) => handlers.forEach((f) => f({ target: t }));
  return { win, said, fail };
}
const script = (src) => ({ tagName: 'SCRIPT', type: 'module', src });

{
  const g = boot();
  g.fail(script('https://tacit.finance/front/main.js?cb=bfe989ab'));
  ok(g.win.reloads === 1, 'a failed /front/main.js reloads the page once');
  g.fail(script('https://tacit.finance/front/main.js?cb=bfe989ab'));
  ok(g.win.reloads === 1 && g.said.length === 1, 'and a second failure says so instead of reloading again');
}
{
  const g = boot();
  g.fail(script('https://tacit.finance/px-strip.js?cb=bbada019'));
  g.fail(script('https://tacit.finance/front/sheets.js'));
  ok(g.win.reloads === 0 && g.said.length === 0, 'an optional module that fails does not reload the page');
}
{
  const g = boot();
  g.fail(script(''));
  ok(g.win.reloads === 1, 'an inline module that fails still reloads the page');
}
{
  const g = boot('reload');
  g.fail(script('/front/main.js?cb=1'));
  ok(g.win.reloads === 0 && g.said.length === 1, 'a page that was itself a reload says so and is not reloaded again');
}
console.log(`${n} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
