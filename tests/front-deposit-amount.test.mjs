import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PL, linkOf } from '../dapp/front/tile.js';

for (const pool of PL) for (const [pay] of pool.pay) {
  test(`deposit handoff: ${pool.k} paid with ${pay}`, () => {
    const link = amt => linkOf({ pool: pool.k, pay, amt });
    const places = ['usdc', 'usdt'].includes(pay) ? 6
      : ['taclp', 'pepe'].includes(pool.k) || (pool.k === 'spx' && pay === 'eth') ? 18 : 8;
    const exact = '1.' + '2'.repeat(places);
    for (const invalid of ['1,234.56', '1.234,56', '1,234', '-1', '1e3', '0', exact + '1']) {
      assert.equal(link(invalid), null, invalid);
    }
    for (const [raw, value] of [['', null], ['0,5', '0.5'], [exact, exact]]) {
      const url = new URL(link(raw), 'https://test.invalid');
      assert.equal(url.pathname, pool.page || '/starfish/');
      // what a server is asked for names the coin and never the amount: that is after the #, which a browser does not send
      assert.deepEqual(Object.fromEntries(url.searchParams), pool.at === 'sf' ? { [pay === pool.k ? 'asset' : 'pay']: pay } : {});
      const own = {};
      if (value) {
        own[pool.at === 'sf' ? 'amt' : 'enter'] = value;
        if (pool.at === 'tide' && !pool.solo) own.with = pay === 'eth' ? 'eth' : 'token';
      }
      assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(1))), own);
    }
  });
}
