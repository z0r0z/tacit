// What a page reads back while the browser's storage is full (dapp/safe-storage.js).
//   node --test tests/safe-storage.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { guardedStorage } from '../dapp/safe-storage.js';

// a storage that takes `room` characters in all
const full = (room) => { const m = new Map(), used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0); return { room, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, removeItem: (k) => { m.delete(k); },
  setItem(k, v) { const was = m.get(k); m.delete(k); if (used() + k.length + v.length > this.room) { if (was != null) m.set(k, was); throw new Error('QuotaExceededError'); } m.set(k, String(v)); } }; };

test('a write the browser had no room for is what is read back, not the older value it still holds', () => {
  const base = full(40), s = guardedStorage(base);
  s.setItem('swap', 'waiting'); s.setItem('swap', 'paid, with a hash that does not fit any more');
  assert.equal(base.getItem('swap'), 'waiting'); assert.equal(s.getItem('swap'), 'paid, with a hash that does not fit any more');
  base.room = 200; s.setItem('swap', 'done'); assert.equal(base.getItem('swap'), 'done'); assert.equal(s.getItem('swap'), 'done');
  base.setItem('swap', 'from another tab'); assert.equal(s.getItem('swap'), 'from another tab', 'with room again, storage is what is read');
  s.removeItem('swap'); assert.equal(s.getItem('swap'), null); assert.equal(s.getItem('none'), null);
});
test('a storage that is refused altogether still reads back what this visit wrote', () => {
  const s = guardedStorage({ getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } });
  assert.equal(s.getItem('a'), null); s.setItem('a', 1); assert.equal(s.getItem('a'), '1'); s.removeItem('a'); assert.equal(s.getItem('a'), null);
});
