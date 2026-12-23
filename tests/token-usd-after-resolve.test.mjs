// A private token's dollar worth on the Portfolio is ETH's price over how many of it one ETH buys. The page makes a token's record at once with a guessed 18 decimals and corrects it
// when the pool has been read. A price taken from the guess put 22.6 SPX (8 decimals) at $62 billion for half an hour: the record is now read first, and a record that cannot be read
// gets no price rather than a wrong one. xtUsdSoon is cut out of the page's source and run against a record whose decimals are corrected only when its read ends.
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = main.indexOf('function xtUsdSoon('), z = main.indexOf('\nconst xtSends', a);
ok(a > 0 && z > a, 'xtUsdSoon is found');
const src = main.slice(a, z);

// the market rate as the page computes it from a quote of 0.01 ETH: whole tokens per ETH, read with the record's decimals
const TOKENS_PER_ETH = 6050, ETH_USD = 1670;
const quoteBase = (dec) => TOKENS_PER_ETH * 0.01 * 10 ** dec;
function run({ resolves = true, guessed = 18, real = 8, preResolved = false } = {}) {
  const r = { addr: '0xspx', dec: preResolved ? real : guessed, registered: preResolved ? true : null, p: null, usd: null };
  const log = { dashSoon: 0, resolves: 0 };
  const xtResolve = async (rec) => { log.resolves++; await new Promise((x) => setTimeout(x, 5)); if (resolves) { rec.dec = real; rec.registered = true; } return rec; };
  const xtMarket = async (rec) => (quoteBase(real) / 10 ** rec.dec) / 0.01;
  const SWC = { card: { ethUsd: () => ETH_USD } };
  const f = new Function('SWC', 'xtMarket', 'xtResolve', 'dashSoon', 'hxSwap', 'swcLoad', `${src}; return xtUsdSoon;`)(SWC, xtMarket, xtResolve, () => { log.dashSoon++; }, () => {}, async () => {});
  f(r);
  return new Promise((res) => setTimeout(() => res({ r, log }), 80));
}

{
  const { r, log } = await run();
  ok(Math.abs(r.usd - ETH_USD / TOKENS_PER_ETH) < 1e-6, `a record whose decimals are still the guess is read first, then priced right ($${r.usd?.toFixed(4)}, not billions)`);
  ok(log.resolves === 1 && log.dashSoon === 1, 'the record is read once and the balances are told once');
}
{
  const { r } = await run({ resolves: false });
  ok(r.usd == null, 'a record that cannot be read gets no price, not one made from the guessed decimals');
}
{
  const { r, log } = await run({ preResolved: true });
  ok(Math.abs(r.usd - ETH_USD / TOKENS_PER_ETH) < 1e-6 && log.resolves === 0, 'a record already read is priced at once, with no second read');
}
ok(/if \(r\.registered == null\) await \(r\.p \|\| xtResolve\(r\)\);/.test(src), 'the read comes before the price in the source');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
