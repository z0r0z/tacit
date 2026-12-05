// dapp/tacit.js: own Bitcoin change sealed with a key from the post-quantum root ('write') opens in the root form only,
// classical change still opens with the key alone, and two-party builders (default form) stay classical.
import { test } from 'node:test';
import assert from 'node:assert';
import { bytesToHex } from '../dapp/vendor/tacit-deps.min.js';

const realFetch = globalThis.fetch, realST = globalThis.setTimeout, realCT = globalThis.clearTimeout;
await import('./_domshim.mjs');
globalThis.setTimeout = realST; globalThis.clearTimeout = realCT;
const T = await import('../dapp/tacit.js');
globalThis.fetch = realFetch;

const PRIV = new Uint8Array(32).fill(0x51), ROOT = new Uint8Array(32).fill(0x77), ANCHOR = new Uint8Array(36).fill(0x09);
const hex = (x) => (x == null ? null : typeof x === 'bigint' ? x.toString(16) : bytesToHex(x));

test('no root registered: one classical form, write falls back to classical', () => {
  T.setBtcSelfKey(PRIV, null);
  assert.deepStrictEqual(T.changeForms(PRIV), ['key']);
  assert.strictEqual(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'root'), null);
  assert.strictEqual(hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'write')), hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1)));
});

test('root registered with write: write seals under the root, both forms tried on open', () => {
  T.setBtcSelfKey(PRIV, ROOT, true);
  assert.deepStrictEqual(T.changeForms(PRIV), ['root', 'key']);
  const w = hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'write'));
  assert.strictEqual(w, hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'root')));
  assert.notStrictEqual(w, hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1)));
  assert.strictEqual(hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1)), hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'key')));
});

test('root kept but writing off: seals classical, still opens root-form change', () => {
  T.setBtcSelfKey(PRIV, ROOT, false);
  assert.strictEqual(hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'write')), hex(T.deriveChangeBlinding(PRIV, ANCHOR, 1)));
  assert.notStrictEqual(T.deriveChangeBlinding(PRIV, ANCHOR, 1, 'root'), null);
  T.setBtcSelfKey(PRIV, null);
});

test('a root secret must be 32 bytes', () => {
  assert.throws(() => T.setBtcSelfKey(PRIV, new Uint8Array(31)));
});
