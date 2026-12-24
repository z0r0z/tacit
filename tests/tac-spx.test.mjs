import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { parse, migrationUnits, eligible, mountTacSpx } from '../dapp/spx/tac-spx.js';

test('LP and token precision, minimum and rounding', () => {
  assert.equal(parse('1.00000001', 8), 100000001n);
  assert.equal(parse('0.000000000000000001', 18), 1n);
  for (const v of ['1e9', '-1', '0', '1.000000001', '1.2.3']) assert.throws(() => parse(v, 8));
  assert.equal(migrationUnits(1001n * 10n ** 10n), 995n);
  assert.throws(() => migrationUnits(10n ** 10n));
});

test('only the deployed V1 TAC/SPX pool is eligible', () => {
  const good = { pid: 7, poolId: '0x5d7a58efb396f266f8bd36364e86448ceab4f3d69c8aa54133a1a0cf38b5a842' };
  assert.deepEqual(eligible([{ pid: 'other', pair: 'SPX/TAC' }, good]), [good]);
});

test('preview shows both paths and cannot withdraw, approve or deposit', () => {
  const dom = new JSDOM('<div class="tt-tag"><span></span></div><h1 id="hero-h"></h1><div class="tt-mast"><p class="sub"></p></div><div class="spx-side"></div><main></main>');
  globalThis.document = dom.window.document;
  try {
    const root = document.querySelector('main');
    mountTacSpx(root, {}, {});
    assert.match(root.textContent, /Deposit existing LP/);
    assert.match(root.textContent, /Move from confidential V1/);
    assert.match(root.textContent, /become public/);
    assert.match(root.textContent, /Send LP privately/);
    assert.match(root.textContent, /recipient gets LP shares/);
    assert.match(root.textContent, /Retry unpaid exit with my ETH/);
    assert.equal(root.querySelectorAll('button:enabled').length, 0);
  } finally { delete globalThis.document; dom.window.close(); }
});
