// The Tacit chain is presented as what it is for a holder: it earns a share of every fee. The pieces: the option's line on the swap card, the nudge on the TAC page
// for TAC held in a wallet, and the line after a shield lands (with the chain's own 7-day figure when the page has read it, without one when it has not).
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const main = read('dapp/front/main.js'), tac = read('dapp/front/tac.js'), card = read('dapp/swap/card.js');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = main.indexOf('function chainEarnsLine()'), z = main.indexOf('function chainShieldTail(', a);
ok(a > 0 && z > a, 'chainEarnsLine is found');
const line = (yld) => new Function('TACP', `${main.slice(a, z)}; return chainEarnsLine();`)({ yld });
ok(line(null) === ' It earns a share of every fee.', 'before the page has the chain’s figure it says only that it earns, with no number');
ok(line({ young: true, ppm: 5000n }) === ' It earns a share of every fee.', 'a chain too young for a week’s figure gets no number either');
ok(line({ apy: 0.0212 }) === ' It earns a share of every fee: 2.1% APY over the past 7 days.', 'with the figure it names it and the window: 2.1% APY over the past 7 days');
ok(line({ apy: 0.0004 }) === ' It earns a share of every fee: under 0.1% APY over the past 7 days.', 'a very small figure is said as under 0.1%');
ok(line({ apy: 0.37 }) === ' It earns a share of every fee: 37% APY over the past 7 days.', 'a large one is rounded');
ok(/\$\{chainEarnsLine\(\)\}/.test(main.slice(main.indexOf('function chainShieldTail('), main.indexOf('const chainAheadKey'))), 'the line after a shield lands carries it');

ok((card.match(/Tacit chain · earns from fees, sends about a cent/g) || []).length === 2, 'the swap card names the Tacit chain option as one that earns, in both lists');
ok(!/quick sends, about a cent each/.test(card), 'and the old line is gone');
ok(/\$\{chain \? ' to earn from fees' : ''\}<\/button>/.test(tac), 'the TAC page’s public-TAC nudge says what shielding is for, on the chain side only');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
