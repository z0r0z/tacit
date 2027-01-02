// The routes a swap is offered by are listed one under the other, to be compared: their amounts have the same number of decimals, and never a digit that was not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { group } from '../dapp/trade/fmt.js';
const read = (f) => readFileSync(new URL(`../dapp/${f}`, import.meta.url), 'utf8'), src = read('swap/card.js');
const fmtUnits = new Function('group', `${/export (function fmtUnits[\s\S]*?\n\})/.exec(read('trade/util.js'))[1]}\nreturn fmtUnits;`)(group);
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
const { amtCol, amtFmt, tidy } = new Function('fmtUnits', `${cut('const placesOf = ', 'function balFmt')}\nreturn { amtCol, amtFmt, tidy };`)(fmtUnits);
const u = (t, dec) => { const [a, b = ''] = t.split('.'); return BigInt(a + b.padEnd(dec, '0').slice(0, dec)); };

test('amounts of one list line up at the point', () => {
  assert.deepEqual(amtCol(['1521.302', '1521.13', '1520.934'].map((t) => u(t, 6)), 6), ['1,521.30', '1,521.13', '1,520.93']);
  assert.deepEqual(amtCol(['0.5', '0.499981', '0.49'].map((t) => u(t, 18)), 18), ['0.500000', '0.499981', '0.490000']);
  assert.deepEqual(amtCol(['12', '12.0004'].map((t) => u(t, 18)), 18), ['12.0000', '12.0004']);
});

test('none gets longer than it has to, and whole ones stay whole', () => {
  assert.deepEqual(amtCol(['1521.3', '1521.1'].map((t) => u(t, 6)), 6), ['1,521.3', '1,521.1']);
  assert.deepEqual(amtCol(['1500', '1499'].map((t) => u(t, 6)), 6), ['1,500', '1,499']);
  assert.deepEqual(amtCol([u('7', 0), u('6', 0)], 0), ['7', '6']);
  assert.deepEqual(amtCol([], 18), []);
  assert.deepEqual(amtCol([u('1521.3', 6)], 6), [tidy(amtFmt(u('1521.3', 6), 6))], 'one by itself is written as anywhere else');
});

test('a zero is only written where the amount was read that far', () => {
  // (999.9 is written to four places and 1,000.05 to two: what its third and fourth are is not said)
  assert.deepEqual(amtCol(['1000.0567', '999.9123'].map((t) => u(t, 18)), 18), ['1,000.05', '999.9123']);
  assert.deepEqual(amtCol(['1.00014', '0.999912'].map((t) => u(t, 18)), 18), ['1.0001', '0.999912']);
  for (const [a, b] of [['1000.0567', '999.9123'], ['1.00014', '0.999912'], ['0.0100009', '0.00999991']]) {
    const vs = [u(a, 18), u(b, 18)], got = amtCol(vs, 18);
    for (const i of [0, 1]) assert.ok(u(got[i].replace(/,/g, ''), 18) <= vs[i] && [a, b][i].padEnd(20, '0').startsWith(got[i].replace(/,/g, '')), `${got[i]} is a cut of ${[a, b][i]}`);
  }
});
