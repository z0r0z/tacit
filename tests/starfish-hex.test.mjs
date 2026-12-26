// The Starfish wallet turns hexadecimal text into bytes and bytes into text all day (every leaf, memo, nullifier and deposit record of every block, twice a
// scan), and does it by table. This holds the two helpers to the ones they replaced, which read two characters at a time through `parseInt` and wrote a byte
// at a time through `toString`: the same bytes, the same text and the same refusals, on fixed cases and on twenty thousand made ones.
//   node --test tests/starfish-hex.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const DAPP = new URL('../dapp/', import.meta.url).href;
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (s.startsWith('/') && s.includes('?cb=')) return { url: new URL('.' + s.split('?')[0], ${JSON.stringify(DAPP)}).href, format: 'module', shortCircuit: true };
  const r = await next(s, c);
  return r.url.startsWith(${JSON.stringify(DAPP)}) && r.url.endsWith('.js') ? { ...r, format: 'module' } : r;
}`));
const { __test: W } = await import('../dapp/starfish/wallet/starfish-v2-wallet.js');

// the helpers as they were
const stripWas = (x) => x instanceof Uint8Array ? [...x].map((b) => b.toString(16).padStart(2, '0')).join('') : String(x || '').replace(/^0x/, '');
const bytesWas = (x, size = null) => {
  if (x instanceof Uint8Array) { if (size != null && x.length !== size) throw new Error(`expected ${size} bytes`); return new Uint8Array(x); }
  const s = stripWas(x);
  if (!/^[0-9a-f]*$/i.test(s) || s.length % 2) throw new Error('malformed hexadecimal data');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  if (size != null && out.length !== size) throw new Error(`expected ${size} bytes`);
  return out;
};
const answer = (f, ...a) => { try { return { got: f(...a) }; } catch (e) { return { refused: String(e?.message) }; } };
const show = (x) => (x instanceof Uint8Array ? `bytes[${x.length}]` : typeof x === 'string' ? JSON.stringify(x.length > 40 ? x.slice(0, 40) + '…' : x) : `${typeof x} ${String(x)}`);
function same(x, size = null) {
  const was = answer(bytesWas, x, size), is = answer(W.bytes, x, size), what = `bytes(${show(x)}${size == null ? '' : ', ' + size})`;
  assert.equal(is.refused, was.refused, what);
  if (!was.refused) { assert.ok(is.got instanceof Uint8Array, what); assert.deepEqual([...is.got], [...was.got], what); }
  const wasText = answer(stripWas, x), isText = answer(W.strip, x);
  assert.deepEqual(isText, wasText, `strip(${show(x)})`);
  return is;
}
const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };

test('fixed cases: every byte value, either case of letters, with and without 0x, and what is refused', () => {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  const text = W.strip(all);
  assert.equal(text, Buffer.from(all).toString('hex'), 'bytes are written in lower case, two characters each');
  assert.deepEqual([...W.bytes(text)], [...all]); assert.deepEqual([...W.bytes('0x' + text.toUpperCase())], [...all]);
  for (const x of [all, all.subarray(3, 77), new Uint8Array(0), Buffer.from('00ff10', 'hex'), text, '0x' + text, text.toUpperCase(), '0x', '', null, undefined, 0, 12, 'abc', '0x0', '0xzz', '0X00', ' 00', '00 ', '00\n', '0x0x00', 'ſf', 'İ0', '１２', '\u0000\u0000', [1, 2], { a: 1 }, true, 255n])
    for (const size of [null, 0, 1, 32, 256]) same(x, size);
  assert.match(answer(W.bytes, '0xzz').refused, /malformed hexadecimal data/);
  assert.match(answer(W.bytes, '0x00', 32).refused, /expected 32 bytes/);
  assert.match(answer(W.bytes, new Uint8Array(3), 32).refused, /expected 32 bytes/);
  // a copy, never the caller's own array
  const mine = Uint8Array.of(1, 2, 3), copy = W.bytes(mine); copy[0] = 9; assert.equal(mine[0], 1);
});
test('twenty thousand made cases give the bytes, the text and the refusals the old helpers gave', () => {
  const next = rng(20261226), pick = (n) => Math.floor(next() * n), digits = '0123456789abcdefABCDEF', odd = 'gGxX -_\n\u00e9\u0131\u017f';
  let taken = 0, refused = 0;
  for (let i = 0; i < 20000; i++) {
    const n = [0, 1, 2, 20, 32, 33, 64, 128, 1152][pick(9)] * 2 + (pick(12) ? 0 : 1);
    let s = ''; for (let k = 0; k < n; k++) s += digits[pick(pick(3) ? 16 : 22)];
    if (!pick(8) && n) { const at = pick(n); s = s.slice(0, at) + odd[pick(odd.length)] + s.slice(at + 1); }
    if (pick(2)) s = '0x' + s;
    const size = pick(3) ? null : [0, 1, 20, 32, 64, 128, 1152][pick(7)];
    (same(s, size).refused ? refused++ : taken++);
    if (!(i % 4)) { const u = Uint8Array.from({ length: [0, 1, 20, 32, 128, 1152][pick(6)] }, () => pick(256)); same(u, size); same(u.subarray(pick(u.length + 1))); }
  }
  assert.ok(taken > 8000 && refused > 4000, `both outcomes are met (${taken} taken, ${refused} refused)`);
});
test('a memo (1,152 bytes) goes to text and back unchanged, several times faster than through the old helpers', () => {
  const next = rng(7), memo = Uint8Array.from({ length: 1152 }, () => Math.floor(next() * 256));
  assert.deepEqual([...W.bytes(W.strip(memo), 1152)], [...memo]);
  const text = '0x' + W.strip(memo);
  // (the two are timed turn about in one process, the best of five each, so a busy machine slows both alike)
  const timed = (toBytes, toText) => { const t0 = performance.now(); for (let i = 0; i < 300; i++) { const b = toBytes(text); if (b.length !== 1152) throw new Error('length'); toText(b); } return performance.now() - t0; };
  let was = Infinity, is = Infinity;
  for (let round = 0; round < 5; round++) { was = Math.min(was, timed(bytesWas, stripWas)); is = Math.min(is, timed(W.bytes, W.strip)); }
  assert.ok(is * 3 < was, `a third of a megabyte each way: ${is.toFixed(1)} ms now, ${was.toFixed(1)} ms before`);
});
