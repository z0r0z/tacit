// After a Tacit chain shield lands, or an exit is paid out, the wallet's public TAC is read again (now, and once more a little later).
// Found on the live page: right after a 2 TAC shield the Your Tacit total went from $29.85 to $31.37 (the 2 TAC counted on the chain AND still in the wallet)
// and stayed there for 90 s: the total's public TAC (TACB) is read on a 60 s clock that nothing ticks on the landing page, and the card's own balance
// (HXWB) was forced once, at the landing, which a node can answer from the block before. The page's own functions are cut out of front/main.js.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const at = src.indexOf('const TAC_PUBLIC_AGAIN_MS'), end = src.indexOf('function chainShieldTail(', at);
ok(at > 0 && end > at, 'tacPublicAgain is found');
const timers = [], log = { bals: 0, held: 0, dash: 0 };
const env = { hxWalletBals: (f) => { log.bals += f === true ? 1 : 0; }, loadTacHoldings: (f) => { log.held += f === true ? 1 : 0; return Promise.resolve(); }, dashSoon: () => { log.dash++; }, setTimeout: (fn, ms) => { timers.push([fn, ms]); } };
const names = Object.keys(env);
const tacPublicAgain = new Function(...names, `${src.slice(at, end)}; return tacPublicAgain;`)(...names.map((n) => env[n]));
tacPublicAgain();
await Promise.resolve(); await Promise.resolve();
ok(log.bals === 1 && log.held === 1, 'it forces both reads at once: the card’s wallet balance and the total’s public TAC');
ok(log.dash === 1, 'and redraws the total when the second one answers');
ok(timers.length === 1 && timers[0][1] === 15e3, 'it asks again 15 s later');
timers[0][0]();
await Promise.resolve(); await Promise.resolve();
ok(log.bals === 2 && log.held === 2 && log.dash === 2, 'the second read does the same');

const tail = src.slice(src.indexOf('function chainShieldTail('), src.indexOf('const chainAheadKey'));
ok(/landing\.then\(\(\) => \{[\s\S]*?tacPublicAgain\(\);/.test(tail), 'a shield that has landed reads it again');
const sent = src.slice(src.indexOf('function chainSentLine('), src.indexOf('async function hxChainPayGo'));
ok(/Paid out[\s\S]*?tacPublicAgain\(\);\s*return;/.test(sent), 'an exit that has been paid out reads it again');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
