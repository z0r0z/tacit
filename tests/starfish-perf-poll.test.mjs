// The card reads by itself only while a spend waits for its block (every 30 s), never while the tab is hidden, and when nothing waits it reads when the visitor acts, as before.
//   node --test tests/starfish-perf-poll.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { JSDOM } from './_jsdom.mjs';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  if (s.startsWith('/') && s.endsWith('.js')) return { url: new URL('.' + s, ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); }, key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
const { window } = new JSDOM('<link data-v2-css><body></body>');
globalThis.document = window.document;
Object.defineProperty(document.querySelector('link[data-v2-css]'), 'sheet', { value: {} });   // the sheet is taken as loaded: the card is drawn at once
const reply = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
(globalThis.__tacitV2 ||= {}).routeFetch = async () => reply(404, {});
const ui = await import('../dapp/starfish/wallet/starfish-v2.js');
const tick = () => new Promise((r) => setTimeout(r, 0));

// the card is opened with the given pending rows; the number of 30 s timers it set is returned (the timers themselves never run)
async function timersFor(rows, { hidden = false } = {}) {
  const real = globalThis.setTimeout, delays = [];
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  globalThis.setTimeout = (fn, ms, ...a) => { delays.push(ms); return ms === 30_000 ? { unref() {} } : real(fn, ms, ...a); };
  try {
    const wallet = { shortAddress: () => 'cafe', balances: async () => ({}), pending: async () => rows, pendingIncoming: async () => [] };
    const u = ui.createV2Ui({ getWallet: () => ({ v2Root: new Uint8Array(32) }), getBinding: () => wallet });
    const root = document.createElement('main'), accountRoot = document.createElement('section');
    document.body.append(root, accountRoot);
    u.render({ root, accountRoot });
    for (let i = 0; i < 6; i++) await tick();
    return delays.filter((d) => d === 30_000).length;
  } finally { globalThis.setTimeout = real; }
}
const row = (status, more = {}) => ({ id: `r-${status}`, status, payload: '0x' + 'ab'.repeat(40), acceptedAt: Date.now(), kind: 'send', ...more });

test('nothing waiting: the card sets no timer of its own', async () => {
  assert.equal(await timersFor([]), 0);
});

test('a spend nobody took (refused, or kept unsent) waits for no block, so it is not followed', async () => {
  assert.equal(await timersFor([row('refused')]), 0);
  assert.equal(await timersFor([row('unsent')]), 0);
});

test('no block timer for a deposit needing review or a paused withdrawal, unless already force-posted', async () => {
  assert.equal(await timersFor([row('queued', { kind: 'deposit', uncertain: true })]), 0);
  assert.equal(await timersFor([row('queued', { kind: 'deposit', revertedTx: '0x' + 'ab'.repeat(32) })]), 0);
  assert.equal(await timersFor([row('queued', { leader: 'paused', repeatSwap: true })]), 0);
  assert.ok(await timersFor([row('queued', { leader: 'paused', repeatSwap: true, forced: true })]) >= 1);
});

test('a spend the leader has queued is followed every 30 s', async () => {
  assert.ok(await timersFor([row('queued')]) >= 1);
  assert.ok(await timersFor([row('building')]) >= 1);
});

test('on a frozen chain nothing more lands, so nothing is followed', async () => {
  assert.equal(await timersFor([row('queued', { frozen: true })]), 0);
});

test('a hidden tab sets no timer, whatever waits', async () => {
  assert.equal(await timersFor([row('queued')], { hidden: true }), 0);
});
