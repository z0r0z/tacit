// The pay link's done screen says where the payment settled: the chain's block, named as the Tacit chain's (1702 read as an Ethereum block number), and the Ethereum
// transaction that landed it, as a link, the way the card's status line already does. The page's own tcoPaid is cut out of front/tac.js and run against stubs.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/tac.js', import.meta.url), 'utf8'), main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = src.indexOf('function tcoPaid('), z = src.indexOf('function tcoPaidPaint', a);
ok(a > 0 && z > a, 'tcoPaid is found');
const ctx = { TCO: {} }, calls = { paint: 0, toast: 0 };
const env = { ctx, tcoPaint: () => { calls.paint++; }, tcoPaidPaint: () => { calls.paint++; }, toast: () => { calls.toast++; }, performance: { now: () => 5000 } };
const names = Object.keys(env);
const tcoPaid = new Function(...names, `${src.slice(a, z)}; return tcoPaid;`)(...names.map((n) => env[n]));
await new Promise((ok_) => { tcoPaid(500000000n, 'tacit1…', 'tacit1…', Promise.resolve({ id: 'x', height: 1702, tx: '0xabc123' }), 0); setTimeout(ok_, 5); });
ok(ctx.TCO.paid.landed === true && ctx.TCO.paid.height === 1702, 'a landed payment records its chain block');
ok(ctx.TCO.paid.tx === '0xabc123', 'and the Ethereum transaction that landed it');
const paint = src.slice(src.indexOf('function tcoPaidPaint'), src.indexOf('const tickSvg'));
ok(/in Tacit block <b class="num">\$\{p\.height\}<\/b>/.test(paint), 'the block is named as the Tacit chain’s');
ok(/\$\{p\.tx \? html` \$\{txLink\(p\.tx\)\}` : ''\}/.test(paint), 'the transaction is shown as a link when it is known');
ok(/html`<span>Settled on Ethereum[\s\S]*?<\/span>`/.test(paint), 'the whole settled line is one element: the step row is a flex row, and loose pieces in it drew as three columns on a phone');
ok(/[ ,]txLink[ ,][^\n]*\} = ctx;/.test(src.split('\n').find((l) => / = ctx;$/.test(l)) || '') && /, txLink[ ,][^\n]*get CH\(\)/.test(main), 'txLink is handed to the TAC page by the page’s context');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
