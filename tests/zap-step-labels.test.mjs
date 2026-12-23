// A one-sided zap into a farm is four steps (a note to swap, the swap, a note to pair with it, the entry); one that splits a single note is two (the swap, the entry).
// The status line counts them: the swap line said "Step 0 of 2" for a split zap, a number that does not exist. Each label is cut out of the page's source and run.
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../dapp/front/main.js', import.meta.url), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok   ' + m); } else { fail++; console.log('FAIL   ' + m); } };

const a = main.indexOf('async function joinNow('), z = main.indexOf('\nasync function ', a + 10) > 0 ? main.indexOf('\nasync function ', a + 10) : main.length;
const body = main.slice(a, z);
ok(a > 0, 'joinNow is found');
const tellLine = (needle) => { const l = body.split('\n').find((x) => x.includes(needle)); return l; };
const tpl = (needle) => { const l = tellLine(needle); const m = l && /tell\((`[^\n]*`)\)/.exec(l); return m && m[1]; };

const swapT = tpl('The relay is proving your swap');
const joinT = tpl('The relay is proving your farm entry…`');
const pairT = tpl('if (!made) tell(');
ok(swapT && joinT && pairT, 'the swap, pair and entry labels are all found');
const label = (t, z, of, extra = {}) => new Function('z', 'of', 'fmt', 'dp', 'kS', 'unitS', 'need', `return ${t};`)(z, of, () => '1', { a: 8 }, 'a', 'tETH', 5n);

// a split zap: two steps
ok(label(swapT, { split: true }, 2).startsWith('Step 1 of 2 · '), 'a split zap’s swap is step 1 of 2');
ok(label(joinT, { split: true }, 2).startsWith('Step 2 of 2 · '), 'and its entry is step 2 of 2');
ok(!/^Step /.test(label(pairT, { split: true }, 2)), 'a pairing note made on the way (no step of its own in two) carries no number, never a repeated "Step 1 of 2"');
// a one-sided zap: four steps
ok(label(swapT, { split: false }, 4).startsWith('Step 2 of 4 · '), 'a one-sided zap’s swap is step 2 of 4 (step 1 is the note to swap)');
ok(label(pairT, { split: false }, 4).startsWith('Step 3 of 4 · '), 'its pairing note is step 3 of 4');
ok(label(joinT, { split: false }, 4).startsWith('Step 4 of 4 · '), 'and its entry is step 4 of 4');
ok(/tell\(`Step 1 of 4 · Making a note of /.test(body), 'the first line of a one-sided zap is step 1 of 4');
ok(!/Step 0 of/.test(body) && !/Step \$\{of - 2\} of \$\{of\} · The relay is proving your swap/.test(body), 'no label can compute to step 0');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
