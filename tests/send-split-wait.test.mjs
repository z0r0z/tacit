// The note a send makes first (the split, or the combine) is waited for until a relay has sent it, so one press carries on to the lock instead of ending after the first half.
// The page's code is read as text (front/main.js), the way the other page tests do; the wait itself is tested in tests/confidential-relay.mjs.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const at = src.indexOf('async function noteFor(');
const end = src.indexOf('const inUse = (k, dec, dp, unit)', at);
const fn = src.slice(at, end);
ok(at > 0 && end > at, 'noteFor is found');
ok(/const SPLIT_OPEN_MS = 3 \* 60e3;/.test(fn), 'the split waits three minutes on a proved job that no relay has sent');
ok(/const stepWait = \(\) => \{[\s\S]*?w\.openGraceMs = SPLIT_OPEN_MS;[\s\S]*?return w;\s*\};/.test(fn), 'its wait carries that patience (the default is 20 s)');
ok(/status !== 'open'\) return;[\s\S]{0,60}?run\.say\(status, [\s\S]*?: `\$\{stepNote\}\$\{doing\}: proved, waiting for a relay to send it…`\);/.test(fn), 'and says what it waits for while it does');
ok(/Date\.now\(\) - openAt > 20e3\s*\? html`[^`]*data-openact>Taking long\? Send it from \$\{your\(\)\}<\/button>`/.test(fn), 'and after 20 seconds offers to send it from the person’s own wallet');
ok((fn.match(/stepWait\(\)/g) || []).length >= 3, 'every wait of the split (proved ahead, sent, retried at a higher fee) uses it');
ok(!/run\.wait\(\{ step: picked/.test(fn.replace(/const stepWait[\s\S]*?return w;\s*\};/, '')), 'no other wait of the split is made without it');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
