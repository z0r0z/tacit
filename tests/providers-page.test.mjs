// The providers page (dapp/providers/): its copy of tETH's asset id is fastbridge-teth.js's, and its amounts read as the pairs' pages read them.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const src = readFileSync(new URL('../dapp/providers/app.js', import.meta.url), 'utf8');
const teth = readFileSync(new URL('../dapp/fastbridge-teth.js', import.meta.url), 'utf8');
const idOf = (s) => (/export const TETH_ASSET = '([0-9a-f]{64})'/.exec(s) || [])[1];

test('the page lists tETH by the asset id the bridge uses', () => {
  assert.ok(idOf(src));
  assert.equal(idOf(src), idOf(teth));
});

test('amounts, fees and room', async () => {
  // the page's helpers, without its site-path imports
  const body = src.replace(/^import .*$/gm, '').replace(/if \(typeof document[\s\S]*$/, '');
  const m = await import(`data:text/javascript,${encodeURIComponent(body)}`);
  assert.equal(m.fmtUnits(123456789n, 8), '1.2345');
  assert.equal(m.fmtUnits(100000000000n, 8), '1,000');
  assert.equal(m.fmtUnits(10n ** 17n, 18), '0.1');
  assert.equal(m.feeText(30, 10_000_000n, 8, 'TAC'), '0.3% + 0.1 TAC');
  assert.equal(m.feeText(25, 0n, 8, 'BTC'), '0.25%');
  assert.equal(m.roomOf(10n, 100n, 40n), 40n);
  assert.equal(m.roomOf(10n, 100n, null), 100n);
  assert.equal(m.roomOf(10n, 100n, 500n), 100n);
});
