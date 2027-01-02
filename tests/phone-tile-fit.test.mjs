// The landing tile fits a phone: the cost of a payment is said on the line above the fold (the pinned button covers the quote rows that said it), a toast stands on the bottom bar
// and not over its labels, and the small controls (the tab strip, Balance / Max) have a finger's 44 px to hit. Found by the tile canary at 390 x 844.
import { readFileSync } from 'node:fs';

const rd = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const main = rd('dapp/front/main.js'), html = rd('dapp/index.html') + rd('dapp/front/page.css'), card = rd('dapp/swap/card.css');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = main.indexOf('const hxWayText = '), z = main.indexOf('function hxHaveSend(', a);
ok(a > 0 && z > a, 'hxWayText is found');
const way = (HX, w) => new Function('HX', `${main.slice(a, z)}; return hxWayText;`)(HX)(w);
const w = { say: 'Through the Tacit chain: one signature makes it private, then it is paid. No ETH needed' };
ok(way({ tab: 'send', q: { note: '2.125 TAC leaves your wallet, 0.1117 TAC of it fees.' } }, w) === `${w.say} 2.125 TAC leaves your wallet, 0.1117 TAC of it fees.`, 'once the quote is in, the way line also says what the payment costs');
ok(way({ tab: 'send', q: { busy: true, note: 'x' } }, w) === w.say && way({ tab: 'send', q: null }, w) === w.say && way({ tab: 'send', q: {} }, w) === w.say, 'while the quote is being made, or when it has no note, it is just the way');
ok(way({ tab: 'swap', q: { note: 'x' } }, w) === w.say, 'and only on the Send tab');
ok(way({ tab: 'send', q: { note: 'x' } }, null) === '', 'with no way there is nothing to say');
ok(/way\.textContent = hxWayText\(w\)/.test(main) && /const t = hxWayText\(hxSendWay\(\)\); if \(way\.textContent !== t\) way\.textContent = t;/.test(main), 'the line is drawn with it, and redrawn when the quote lands');
ok(/note: cost \? `\$\{fmt\(total, 18, 4\)\} TAC leaves your wallet, \$\{t4\(cost\.cost\)\} of it fees\.` : ''/.test(main), 'a payment from wallet TAC says how much leaves the wallet and how much of it is fees');
ok(/note: !over && q \? `Fees about \$\{fmt\(q\.holders \+ q\.fee \+ \(q\.merge\?\.fee \?\? 0n\), 8, 4\)\} TAC\.` : ''/.test(main), 'a payment from the chain says its fees, merges included');

ok(/@media \(max-width: 539px\) \{ \.toasts \{ inset: auto 16px calc\(65px \+ env\(safe-area-inset-bottom\)\) 16px; \} \}/.test(html), 'on a phone a toast stands 8 px above the 57 px bar');
ok(/@media \(pointer: coarse\) \{ \.hx-mode button \{ min-height: 44px; \} \.hx-h button \{ position: relative; \} \.hx-h button::after \{ content: ''; position: absolute; inset: -5px 0; \} \}/.test(html), 'under a finger the tab strips are 44 px (the tile’s own keeps its look and gains the hit area)');
ok(/@media \(pointer: coarse\) \{ \.swc \.ff #max, \.swc \.ff #hx-max \{ box-sizing: border-box; min-height: 44px; margin-block: -10px; padding: 10px 8px; margin-inline: -8px; \} \}/.test(card), 'Balance / Max is 44 px to hit, the extra taken from margins so the card does not grow');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
