// A key put on the clipboard (dapp/sign-in.js copySecret) is taken off it after a minute, or as soon after that as the browser lets the page do it, and something
// copied here since is left alone.
//
// Run: node tests/copy-secret.test.mjs
import './register-site-loader.mjs';
import assert from 'node:assert/strict';

const heard = () => { const on = new Map(); return {
  add: (e, f, o) => { const l = on.get(e) || on.set(e, new Set()).get(e); l.add(f); o?.signal?.addEventListener('abort', () => l.delete(f), { once: true }); },
  async tell(e) { for (const f of [...(on.get(e) || [])]) await f({ type: e }); await new Promise((r) => setImmediate(r)); }, count: () => [...on.values()].reduce((a, l) => a + l.size, 0) }; };
const win = heard(), doc = heard();
let focus = true, board = '', let_ = true, read = null, timers = [];
globalThis.window = globalThis;
globalThis.addEventListener = win.add; globalThis.removeEventListener = () => {};
globalThis.document = { addEventListener: doc.add, hasFocus: () => focus };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
  clipboard: { async writeText(t) { if (!let_ || !focus) throw new Error('NotAllowedError'); board = t; }, async readText() { if (!focus) throw new Error('NotAllowedError'); return board; } },
  permissions: { query: async () => { if (read === 'none') throw new TypeError('no such permission'); return { state: read || 'prompt' }; } } } });
const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
globalThis.setTimeout = (f, ms, ...a) => { if (ms !== 60e3) return realSet(f, ms, ...a); const t = { f }; timers.push(t); return t; };
globalThis.clearTimeout = (t) => { if (t?.f) timers = timers.filter((x) => x !== t); else realClear(t); };
const minute = async () => { const all = timers; timers = []; for (const t of all) await t.f(); await new Promise((r) => setImmediate(r)); };

const { copySecret, clearCopied, COPIED } = await import('/sign-in.js?cb=t');
const KEY = 'ab'.repeat(32);
let n = 0;
const check = async (name, run) => { board = ''; focus = let_ = true; read = null; timers = []; await run(); n++; console.log(`ok ${n} ${name}`); };
const quiet = () => assert.equal(win.count() + doc.count(), 0, 'nothing is listened to any more');

await check('a minute later it is gone', async () => {
  await copySecret(KEY); assert.equal(board, KEY); await minute(); assert.equal(board, ''); quiet();
});
await check('with the page behind another window it goes as the person comes back, once', async () => {
  await copySecret(KEY); focus = false; await minute(); assert.equal(board, KEY);
  focus = true; await win.tell('focus'); assert.equal(board, ''); quiet();
  board = 'an address'; await win.tell('focus'); await doc.tell('click'); assert.equal(board, 'an address');
});
await check('a browser that lets a page write only on a press: at the next press', async () => {
  for (const e of ['click', 'keydown']) { let_ = true; await copySecret(KEY); let_ = false; await minute(); await win.tell('focus'); assert.equal(board, KEY); let_ = true; await doc.tell(e); assert.equal(board, ''); quiet(); }
});
await check('something copied here since is left alone', async () => {
  for (const e of ['copy', 'cut']) { await copySecret(KEY); board = 'a note'; await doc.tell(e); quiet(); await minute(); assert.equal(board, 'a note'); }
});
await check('so is what a button of the page copied since, which fires no event; one that was refused changes nothing', async () => {
  const own = navigator.clipboard.writeText;
  await copySecret(KEY); await navigator.clipboard.writeText('an address'); assert.equal(timers.length, 0); quiet(); await minute(); await win.tell('focus'); assert.equal(board, 'an address'); assert.equal(navigator.clipboard.writeText, own, 'the clipboard is as it was');
  await copySecret(KEY); let_ = false; await assert.rejects(navigator.clipboard.writeText('an address')); let_ = true; assert.equal(timers.length, 1); await minute(); assert.equal(board, ''); quiet(); assert.equal(navigator.clipboard.writeText, own);
  await copySecret(KEY); await copySecret(KEY); await minute(); assert.equal(board, ''); assert.equal(navigator.clipboard.writeText, own);
});
await check('where the page may read the clipboard, only the key is taken off it', async () => {
  read = 'granted'; await copySecret(KEY); board = 'from another app'; await minute(); assert.equal(board, 'from another app'); quiet();
  await copySecret(KEY); await minute(); assert.equal(board, ''); quiet();
});
await check('a browser without that permission to ask for clears it all the same', async () => {
  read = 'none'; await copySecret(KEY); await minute(); assert.equal(board, ''); quiet();
});
await check('copied twice: one minute from the second', async () => {
  await copySecret(KEY); await copySecret(KEY); assert.equal(timers.length, 1); await minute(); assert.equal(board, ''); quiet();
});
await check('taken off at once on a press: what is copied after that is left alone', async () => {
  await copySecret(KEY); await clearCopied(); assert.equal(board, ''); assert.equal(timers.length, 0); quiet();
  board = 'a note'; await minute(); await win.tell('focus'); assert.equal(board, 'a note');
  await copySecret(KEY); let_ = false; await assert.rejects(clearCopied()); let_ = true; assert.equal(timers.length, 1); await minute(); assert.equal(board, ''); quiet();
  await clearCopied(); assert.equal(board, '');
});
await check('a copy the browser refused is said, and nothing waits', async () => {
  let_ = false; await assert.rejects(copySecret(KEY)); assert.equal(timers.length, 0); quiet();
});
assert.match(COPIED, /after a minute/);
console.log(`\n${n} checks passed`);
