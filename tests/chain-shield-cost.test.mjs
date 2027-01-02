// A shield says what it costs in all, and a shield whose costs are half of it or more is not offered. Found on the live card as a wallet with TAC and no ETH: a 1 TAC shield
// cost 7.5% (leader's fee 0.0266 + gas 0.0483 + margin) with no word of it, since the only check looked at the gas alone and only above 10%; 0.05 TAC would have paid 0.10 TAC
// to land 0.023. The "does not fit" sentence also named a figure (27.1634) other than its own button (27.1583). The page's own helper is cut out of front/main.js.
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8'), tac = readFileSync(new URL('../dapp/front/tac.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = main.indexOf('function chainShieldCost('), z = main.indexOf('const chainOverCap', a);
ok(a > 0 && z > a, 'chainShieldCost is found');
const fmt = (v, dec, max) => (Number(v) / 10 ** dec).toFixed(max);
const H = new Function('fmt', `${main.slice(a, z)}; return { chainShieldCost, chainCostPct, chainCostWorth, chainCostBlockLine };`)(fmt);
const T = (n) => BigInt(Math.round(n * 1e8));

const big = H.chainShieldCost(T(27.15832385), { holders: T(0.0054), fee: T(0.0266) }, T(0.0512));
ok(big && !big.dear && !big.block && H.chainCostPct(big) === '0.3%', 'a 27 TAC shield costs 0.3% and is not remarked on');
const one = H.chainShieldCost(T(1), { holders: T(0.0002), fee: T(0.0266) }, T(0.0483));
ok(one.dear && !one.block && H.chainCostPct(one) === '7.5%' && one.cost === T(0.0751), 'a 1 TAC shield costs 0.0751 TAC, 7.5%: said, not blocked');
ok(H.chainCostWorth(one) === ' From about 1.50 TAC the fees come to under 5%.', 'and the size from which it is 5% or less is named (1.50 TAC)');
const tiny = H.chainShieldCost(T(0.05), { holders: 0n, fee: T(0.0266) }, T(0.0512));
ok(tiny.block && tiny.pct > 1, 'a 0.05 TAC shield whose fees are more than it is blocked');
ok(/^Too small to be worth it: the fees would be 156% of this shield \(0\.0778 TAC\)\. From about 1\.56 TAC/.test(H.chainCostBlockLine(tiny)), 'with the percentage, the amount and the size that works');
ok(H.chainShieldCost(100n, { holders: 0n, fee: 50n }, 0n).block && !H.chainShieldCost(100n, { holders: 0n, fee: 49n }, 0n).block, 'the line is half of it: 50 of 100 is blocked, 49 is not');
ok(H.chainShieldCost(T(1), { holders: T(0.0002), fee: T(0.0266) }, 0n).cost === T(0.0268), 'a wallet that pays its own gas is counted without it');
ok(H.chainShieldCost(0n, { holders: 0n, fee: 1n }) === null && H.chainShieldCost(T(1), null) === null && H.chainShieldCost(T(1), {}) === null, 'with no amount or no quote there is nothing to say');
ok(H.chainShieldCost(T(1), { holders: T(0.1), fee: T(0.001) }, 0n).worth === null, 'a margin that is itself over 5% has no size that fixes it');

const press = (src, from) => src.slice(src.indexOf(from), src.indexOf(from) + 1400);
ok(/chainShieldCost\(units, await chainQuote\('shield', units\)[\s\S]*?if \(cost\?\.block\) return say\(st, html`<span class="err">\$\{chainCostBlockLine\(cost\)\}/.test(press(main, 'async function hxChainShieldGo(')), 'the landing tile refuses a blocked shield on the press');
ok(/chainShieldCost\(units, await chainQuote\('shield', units\)[\s\S]*?if \(cost\?\.block\) return say\(st, tcdErr\(chainCostBlockLine\(cost\)\)\);/.test(press(tac, 'async function tcardPress(')), 'the TAC card refuses it on the press');
ok(/if \(cost\?\.block\) return \[tcdErr\(chainCostBlockLine\(cost\)\), false\];/.test(tac), 'the card’s quote disables its button for it');
ok(/if \(cost\?\.block\) return \{ out: '—', go: 'Shield TAC', warn: true, line: chainCostBlockLine\(cost\), rc: \[\] \};/.test(main), 'the tile’s quote shows the reason in place of rows');
ok(/\['Fees in all'/.test(main) && /tcdRow\('Fees in all'/.test(tac), 'both quotes carry an "all in" fees row when they are over 5%');
ok(!/const dear = way === 'permit'/.test(tac), 'the gas row no longer carries a second, gas-only percentage');
ok(/With \$\{t4\(sf\)\} TAC of gas, up to \$\{fmt\(\(fits - sf \/ 10n\) \/ E10, 8, 4\)\} TAC fits\./.test(tac), 'the card’s "does not fit" line names the amount its own button fills, and calls the gas gas');
ok(/\{ chainShieldCost, chainCostPct, chainCostWorth, chainCostBlockLine \}|, chainShieldCost, chainCostPct, chainCostWorth, chainCostBlockLine/.test(main) && /chainShieldCost, chainCostPct, chainCostWorth, chainCostBlockLine\b[\w, ]* \} = ctx/.test(tac), 'the TAC page gets the helpers from the page’s context');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
