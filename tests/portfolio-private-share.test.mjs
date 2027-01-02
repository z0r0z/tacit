// The Portfolio's total says what part of it is private (dapp/front/main.js dashWorth). It must agree with the places shown beside it (dapp/portfolio.js placeOf):
// a token bridged to Bitcoin sits at the key's own Bitcoin address, under "On Bitcoin", and is not private; the shielded pool on Bitcoin (sats-) is. Before, the
// bridged rows counted as private, so an account with nothing but private holdings and bridged ones read "all private" next to an "On Bitcoin" chip.
//
// Run: node tests/portfolio-private-share.test.mjs

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { frontPage } from './lib/front-page.mjs';
import { placeOf } from '../dapp/portfolio.js';

const page = frontPage(join(dirname(fileURLToPath(import.meta.url)), '..', 'dapp/index.html'));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log(`  ok - ${m}`); } else { fail++; console.log(`  FAIL - ${m}`); } };
const line = (start) => { const a = page.indexOf(start); if (a < 0) throw new Error(`cannot find ${start}`); return page.slice(a, page.indexOf('\n', a) + 1); };
const between = (from, to) => { const a = page.indexOf(from), b = page.indexOf(to, a); if (a < 0 || b < 0) throw new Error(`cannot find ${from} .. ${to}`); return page.slice(a, b); };

const src = line('const DASH_PX = ') + line('const DASH_PRIV = ') + line('const DASH_BTC_KIND = ') + line('const dashKind = ') + between('function dashWorth(', 'const usdFmt = ');
const PX = { eth: 2000, btc: 60000, usd: 1, tac: 1 };
const dashWorth = new Function('dashPx', `${src}; return dashWorth;`)(() => PX);
const E18 = 10n ** 18n;
const row = (key, v, extra = {}) => ({ key, v, dec: 8, label: 'x', ...extra });
const share = (items) => { const w = dashWorth(items); return w.priv / w.all; };

// what one ETH-sized private holding looks like, and the same amount on Bitcoin
const privEth = row('teth', 100_000_000n, { meta: 'private' });
const bridged = row('tethbtc', 100_000_000n, { meta: 'on Bitcoin · 1 note' });
ok(share([privEth]) === 1, 'all private: the share is 1');
ok(share([privEth, bridged]) === 0.5, 'tETH bridged to Bitcoin is not private: half and half');
ok(share([bridged]) === 0, 'only bridged tETH: none of it is private');

// TAC and a dollar token bridged the same way
ok(share([row('tac', 100n * E18, { dec: 18, priv: 100n * E18 }), row('tacbridged', 10_000_000_000n)]) === 0.5, 'bridged TAC is not private');
ok(share([row('cusdt', 100_000_000n, { dec: 6 }), row('usdtbtc', 100_000_000n, { dec: 6 })]) === 0.5, 'bridged USDT is not private');

// the address read's row (btc-…) and the bridged read's row (tethbtc) are the same kind of holding and count the same
ok(share([privEth, row('btc-3cba71e1114af183', 100_000_000n, { kind: 'eth' })]) === share([privEth, bridged]), 'a note at the address and one the bridge delivered count alike');

// the shielded pool on Bitcoin is private
ok(share([row('sats-tac', 10_000_000_000n, { label: 'TAC' }), row('btc', 1000n)]) > 0.99, 'Secret Sats (the shielded pool) count as private');

// TAC's two parts are read apart: what is known of it counts while the other part is out, and a share of a token's pool is private liquidity
ok(dashWorth([row('tac', null, { dec: 18, priv: null, pub: 40n * E18 })]).all === 40, 'public TAC counts while the pool is still being read');
ok(dashWorth([row('tac', null, { dec: 18, priv: 30n * E18, pub: null })]).priv === 30, 'and private TAC while the wallet is');
ok(dashWorth([row('tac', null, { dec: 18, priv: null, pub: null })]).all === 0, 'neither part read counts for nothing');
ok(share([row('lpx0x' + 'ab'.repeat(20), E18, { dec: 18, kind: 'eth' }), row('pubeth', E18, { dec: 18, kind: 'eth' })]) === 0.5, 'a share of a token\'s private pool counts as private');

// the pay pools' tokens are private whether they are dollars or carry a price of their own
ok(share([row('devtok-xa0b86991c6', 2_000_000_000n, { dec: 6, kind: 'usd' }), row('pubeth', E18, { dec: 18, kind: 'eth' })]) === 0.5, 'USDC in the pay pool is counted, and private');
ok(share([row('devtok-x7f39c581f5', E18, { dec: 18, usdPer: 2000 }), row('pubeth', E18, { dec: 18, kind: 'eth' })]) === 0.5, 'so is wstETH there, at its own price');

// whatever the Portfolio files under On Bitcoin is not private, but for the shielded pool
for (const key of ['btc', 'btc-3cba71e1114af183', 'tethbtc', 'tacbridged', 'usdtbtc', 'xbtc-0xe0f63a424a4439cbe457d80e4f4b51ad25b2c56c']) {
  const it = row(key, 100_000_000n, { kind: 'eth', meta: 'on Bitcoin' });
  ok(placeOf(it) === 'bitcoin', `${key.slice(0, 20)} is filed under On Bitcoin`);
  ok(share([privEth, it]) < 1, `${key.slice(0, 20)} lowers the private share`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
