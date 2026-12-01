// node tools/pr-agent/mutants.test.mjs -- the planted bugs and the search for the ones no test notices: what is masked, what is mutated, and findGap on throwaway git repositories (a bug every test
// still passes with is found; one a test notices is not; a file nothing mentions, a test that already fails, and lines that were not changed lately are each skipped and said so).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { maskCode, mutantsOfLine, applyMutant, parses, changedLines, relatedTests, findGap, importsFile } from './mutants.mjs';
import { functionAround, functionLocator, describeChange, killCheck } from './plant.mjs';
import { findTargets, MAX_FN_LINES } from './mutants.mjs';
import { makeHands } from './engine.mjs';

const NOWEB = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'noweb.cjs');
let fails = 0; const check = (n, c, x = '') => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails++; };
const tmp = mkdtempSync(path.join(tmpdir(), 'mut-'));
const sh = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const W = (root, rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
// a repository with these files in one commit, made now or at `date`
function mkRepo(files, date) {
  const root = mkdtempSync(path.join(tmp, 'repo-')); sh(root, 'init', '-q', '-b', 'main'); sh(root, 'config', 'user.name', 't'); sh(root, 'config', 'user.email', 't@t');
  for (const [rel, text] of Object.entries(files)) W(root, rel, text);
  sh(root, 'add', '-A'); spawnSync('git', ['commit', '-q', '-m', 'base'], { cwd: root, encoding: 'utf8', env: date ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : process.env });
  return root;
}
const ops = (l) => mutantsOfLine(l, maskCode(l)).map((m) => `${m.op}:${m.new.trim()}`);

// ---- what is code
{ const src = "const a = 'x <= y'; // z >= 1\nconst r = /a<b/.test(a) && `t ${n < 3} u`; /* b > 2 */ const d = a / b > 1;", m = maskCode(src), [l1, l2] = m.split('\n');
  check('masking keeps the length and the lines', m.length === src.length && m.split('\n').length === 2);
  check('a string and a comment are blanked: no operator of theirs is left', !/<=|>=/.test(l1));
  check('a regular expression, template text and a block comment are blanked, but the code inside ${ } stays', !/a<b/.test(l2) && !/\bt\b|\bu\b/.test(l2) && !/b > 2/.test(l2) && /n < 3/.test(l2));
  check('a slash after a name is a division and stays code', /a \/ b > 1/.test(l2)); }

// ---- the planted bugs
check('a boundary moves: >= becomes > and <= becomes <', ops('x >= 0 && y <= 9;').includes('cmp-bound:x > 0 && y <= 9;') && ops('x >= 0 && y <= 9;').includes('cmp-bound:x >= 0 && y < 9;'));
check('a strict comparison becomes loose', ops('if (a < b) go();').includes('cmp-strict:if (a <= b) go();') && ops('a > b').includes('cmp-strict:a >= b'));
check('an arrow, a shift and an assignment are left alone', !ops('const f = (a) => a;').some((o) => /^cmp-/.test(o)) && !ops('a >> 2').some((o) => /^cmp-/.test(o)) && !ops('a <<= 2').some((o) => /^cmp-/.test(o)));
check('=== and !== swap, && and || swap, but not the assignment forms', ops('a === b').includes('eq-flip:a !== b') && ops('a !== b').includes('eq-flip:a === b') && ops('a && b').includes('logic-flip:a || b') && ops('a || b').includes('logic-flip:a && b') && !ops('a ||= b').some((o) => /^logic-flip/.test(o)));
check('a number after a comparison goes up by one; a decimal, a BigInt and a name are left alone', ops('n >= 10').includes('bound-number:n >= 11') && !ops('n > 0.5').some((o) => /^bound-number/.test(o)) && !ops('n > 10n').some((o) => /^bound-number/.test(o)) && !ops('n > max').some((o) => /^bound-number/.test(o)));
check('a negated condition loses its !, true and false swap, max and min swap', ops('if (!ok) stop();').includes('not-if:if (ok) stop();') && ops('return true;').includes('bool-flip:return false;') && ops('Math.max(a, b)').includes('minmax:Math.min(a, b)') && ops('Math.min(a, b)').includes('minmax:Math.max(a, b)'));
check('nothing inside a string or a comment is ever changed', ops("const s = 'a <= b && c'; // x === y").length === 0 && ops('const s = `a ${b} c <= d`;').length === 0);
{ const lines = ['x >= 0 && y <= 9;', 'if (!ok && a === b) return true;', 'const m = Math.max(a, 1) < 10 ? a : b;'];
  check('every planted bug changes its line in exactly one place, and the file still parses', lines.every((l) => mutantsOfLine(l, maskCode(l)).every((m) => m.new !== m.old && parses('x.mjs', 'function f(x, y, a, b, ok) {\n' + m.new + '\n}')) && mutantsOfLine(l, maskCode(l)).length > 0)); }
{ const src = 'one\ntwo\nthree', m = { line: 2, old: 'two', new: '2' };
  check('applyMutant replaces that line and only that line', applyMutant(src, m) === 'one\n2\nthree');
  check('and refuses when the line is not what the bug was made from, or the line does not exist', applyMutant(src, { ...m, old: 'zzz' }) === null && applyMutant(src, { ...m, line: 9 }) === null && applyMutant(src, null) === null); }

// ---- where to look, and what to run
const RANGE = 'export const inRange = (n) => n >= 0 && n <= 10;\n';
const RANGE_TEST = "import { inRange } from '../src/range.mjs';\nif (!inRange(5) || inRange(-5)) { console.error('basic'); process.exit(1); }\nconsole.log('ok');\n";
{ const root = mkRepo({ 'src/range.mjs': RANGE, 'tests/range-basic.test.mjs': RANGE_TEST, 'tests/other.test.mjs': 'console.log("ok");\n' });
  check('changedLines: the lines changed in the last days, numbered as they are now', JSON.stringify(changedLines(root, 'src/range.mjs', 3)) === '[1]');
  check('relatedTests: the tests that mention the file, and not the others', JSON.stringify(relatedTests(root, 'src/range.mjs')) === '["tests/range-basic.test.mjs"]');
  const old = mkRepo({ 'src/range.mjs': RANGE }, '2020-01-02T03:04:05');
  check('changedLines: a line that was last changed long ago is not one of them', changedLines(old, 'src/range.mjs', 3).length === 0); }

// ---- the search
{ const root = mkRepo({ 'src/range.mjs': RANGE, 'tests/range-basic.test.mjs': RANGE_TEST }); const before = readFileSync(path.join(root, 'src/range.mjs'), 'utf8'), said = [];
  const r = findGap({ repo: root, noweb: NOWEB, files: ['src/range.mjs'], say: (t) => said.push(t) });
  check('a bug that every test still passes with is found, with the tests that were run', !!r.gap && r.gap.file === 'src/range.mjs' && r.gap.line === 1 && JSON.stringify(r.gap.tests) === '["tests/range-basic.test.mjs"]' && r.gap.new !== r.gap.old, JSON.stringify(r.gap));
  check('the file is put back exactly as it was', readFileSync(path.join(root, 'src/range.mjs'), 'utf8') === before && sh(root, 'status', '--porcelain').stdout.trim() === '');
  if (r.gap) { const mutated = applyMutant(before, r.gap); W(root, 'src/range.mjs', mutated); const run = spawnSync('node', ['tests/range-basic.test.mjs'], { cwd: root, encoding: 'utf8' }); W(root, 'src/range.mjs', before);
    check('and it really is one the test passes with (checked again, apart from the search)', run.status === 0 && mutated !== before); }
  check('what it planted is said, including the one that survived', said.some((t) => /SURVIVED/.test(t)) && r.tried >= 1, said.join(' | ')); }
{ const root = mkRepo({ 'src/range.mjs': RANGE, 'tests/range-basic.test.mjs': RANGE_TEST }); const r = findGap({ repo: root, noweb: NOWEB, files: ['src/range.mjs'], maxMutants: 1 });
  check('the number of tries is bounded', r.tried === 1); }
{ const NEG = 'export const neg = (n) => n < 0;\n', NEG_TEST = "import { neg } from '../src/neg.mjs';\nif (neg(-1) !== true || neg(0) !== false || neg(1) !== false) process.exit(1);\nconsole.log('ok');\n";
  const root = mkRepo({ 'src/neg.mjs': NEG, 'tests/neg.test.mjs': NEG_TEST }); const r = findGap({ repo: root, noweb: NOWEB, files: ['src/neg.mjs'] });
  check('when the tests notice every bug planted there is no gap', r.gap === null && r.tried >= 1, JSON.stringify({ tried: r.tried, gap: r.gap })); }
{ const root = mkRepo({ 'src/solo.mjs': RANGE }); const r = findGap({ repo: root, noweb: NOWEB, files: ['src/solo.mjs'] });
  check('a file no test mentions is skipped, and it says so', r.gap === null && r.tried === 0 && r.notes.some((n) => /no test mentions it/.test(n)), r.notes.join(' | ')); }
{ const root = mkRepo({ 'src/range.mjs': RANGE, 'tests/range-basic.test.mjs': "import '../src/range.mjs';\nprocess.exit(1);\n" }); const r = findGap({ repo: root, noweb: NOWEB, files: ['src/range.mjs'] });
  check('a file whose test already fails is skipped (the test cannot say anything about a bug)', r.gap === null && r.tried === 0 && r.notes.some((n) => /fails before any change/.test(n)), r.notes.join(' | ')); }
{ const root = mkRepo({ 'src/range.mjs': RANGE, 'tests/range-basic.test.mjs': RANGE_TEST }, '2020-01-02T03:04:05'); const r = findGap({ repo: root, noweb: NOWEB, files: ['src/range.mjs'] });
  check('lines that were not changed lately are not looked at', r.gap === null && r.tried === 0 && r.notes.some((n) => /no line changed/.test(n)), r.notes.join(' | ')); }

// ---- a file a test imports comes before one a test only mentions
{ const PAGE = 'export const big = (n) => n > 5;\n', READS = "import { readFileSync } from 'node:fs';\nif (!readFileSync(new URL('../src/page.mjs', import.meta.url), 'utf8').includes('big')) process.exit(1);\nconsole.log('ok');\n";
  const root = mkRepo({ 'src/page.mjs': PAGE, 'tests/page.test.mjs': READS, 'src/range.mjs': RANGE, 'tests/range-basic.test.mjs': RANGE_TEST });
  check('importsFile: a test that imports the file counts, a test that only reads its text does not', importsFile(root, 'src/range.mjs', ['tests/range-basic.test.mjs']) === true && importsFile(root, 'src/page.mjs', ['tests/page.test.mjs']) === false);
  const r = findGap({ repo: root, noweb: NOWEB, files: ['src/page.mjs', 'src/range.mjs'], maxMutants: 1 });
  check('the search tries the file a test imports first, though it is listed second, and says so in the gap', r.gap?.file === 'src/range.mjs' && r.gap.importable === true, JSON.stringify(r.gap && { file: r.gap.file, importable: r.gap.importable }));
  const r2 = findGap({ repo: root, noweb: NOWEB, files: ['src/page.mjs'], maxMutants: 4 });
  check('a file a test only mentions is still searched when it is the only one', r2.tried >= 1 && (!r2.gap || r2.gap.importable === false)); }

// ---- a name is matched as a path token, and a generated or minified file is left alone (what the second real run taught)
{ const root = mkRepo({ 'src/support.js': 'export const a = (n) => n > 1;\n', 'tests/zombi.test.mjs': "// worker/src/zombi-support.js is another file\nimport '../src/zombi-support.js';\n", 'tests/real.test.mjs': "import { a } from '../src/support.js';\nconsole.log(a(2));\n" });
  check('relatedTests: "support.js" is not "zombi-support.js"', JSON.stringify(relatedTests(root, 'src/support.js')) === '["tests/real.test.mjs"]', JSON.stringify(relatedTests(root, 'src/support.js')));
  check('importsFile: the same, a test that imports zombi-support.js does not import support.js', importsFile(root, 'src/support.js', ['tests/zombi.test.mjs']) === false && importsFile(root, 'src/support.js', ['tests/real.test.mjs']) === true); }
{ const min = '(()=>{var a=1;' + 'x'.repeat(400) + '})();\n', root = mkRepo({ 'src/bundle.mjs': min + 'export const b = (n) => n >= 1;\n' + min, 'tests/bundle.test.mjs': "import { b } from '../src/bundle.mjs';\nconsole.log(b(2));\n" });
  const r = findGap({ repo: root, noweb: NOWEB, files: ['src/bundle.mjs'] });
  check('a generated or minified file is left alone, and it says so', r.gap === null && r.tried === 0 && r.notes.some((n) => /generated or minified/.test(n)), r.notes.join(' | ')); }
{ const filler = Array.from({ length: 20 }, (_, i) => '// filler ' + i).join('\n') + '\n', head = 'export const f = (n) => n + 1;\n' + filler;
  const root = mkRepo({ 'src/long.mjs': head + 'export const g = (n) => n >= 0;\n', 'tests/long.test.mjs': "import { g } from '../src/long.mjs';\nconsole.log(g(1));\n" }, '2020-01-02T03:04:05');
  W(root, 'src/long.mjs', head + 'export const g = (n) => n >= 0; // ' + 'x'.repeat(400) + '\n'); sh(root, 'add', '-A'); sh(root, 'commit', '-q', '-m', 'change one line');
  const r = findGap({ repo: root, noweb: NOWEB, files: ['src/long.mjs'] });
  check('a very long line is not planted in, even in an ordinary file (the one line changed lately is long, so there is nothing to plant)', r.gap === null && r.tried === 0 && r.notes.some((n) => /no plantable change/.test(n)), r.notes.join(' | ')); }

// ---- not one planted change but every one nearby that no test notices (plant.mjs and findTargets)
{ const L = ['// top', 'export function a(x) {', '  if (x) {', '    return 1;', '  }', '  return 2;', '}', 'const b = (n) => n + 1;', 'export const c = async (n) => {', '  return n;', '};', 'let z = 3;'];
  const f = (n) => functionAround(L, n);
  check('functionAround: a function runs from its declaration to the first closing bracket at the start of a line (an indented one inside it does not end it)', JSON.stringify(f(4)) === '{"name":"a","start":2,"end":7}' && JSON.stringify(f(2)) === '{"name":"a","start":2,"end":7}' && f(7).end === 7);
  check('functionAround: a one-line arrow function is its line alone; a multi-line one runs to its closing bracket', JSON.stringify(f(8)) === '{"name":"b","start":8,"end":8}' && JSON.stringify(f(10)) === '{"name":"c","start":9,"end":11}');
  check('functionAround: a line before any declaration, or after the last function ends, is in none (null)', f(1) === null && f(12) === null && functionAround([], 1) === null);
  check('functionAround: a function with no closing bracket at the start of a line runs to the end of the file', JSON.stringify(functionAround(['function a() {', '  x;', '  y;'], 3)) === '{"name":"a","start":1,"end":3}'); }
{ const d = (o, n, line = 2) => describeChange({ line, old: o, new: n });
  check('describeChange: an inserted character shows the one next to it, so "<" becomes "<=" and not nothing becomes "="', d("  if (n < 10) return 'low';", "  if (n <= 10) return 'low';") === "line 2: `<` becomes `<=` in `if (n < 10) return 'low';`", d("  if (n < 10) return 'low';", "  if (n <= 10) return 'low';"));
  check('describeChange: a swapped operator names both, and a long line is cut with dots on the sides that were cut', d('a || b', 'a && b', 7) === 'line 7: `||` becomes `&&` in `a || b`' && /^line 2: `>=` becomes `>` in `… x+ >= y+ …`$/.test(d('x'.repeat(90) + ' >= ' + 'y'.repeat(90), 'x'.repeat(90) + ' > ' + 'y'.repeat(90))), d('x'.repeat(90) + ' >= ' + 'y'.repeat(90), 'x'.repeat(90) + ' > ' + 'y'.repeat(90)));
  check('describeChange: backticks in the code never break the code span (the text has exactly three spans)', (d('a = `x` && b', 'a = `x` || b').match(/`/g) || []).length === 6); }
{ const SRC = "export function bucket(n) {\n  if (n < 10) return 'low';\n  if (n >= 100) return 'high';\n  return 'mid';\n}\nexport const other = (n) => n >= 3 && n <= 4;\n";
  const WEAK = "import { bucket } from '../src/bucket.mjs';\nif (bucket(5) !== 'low' || bucket(50) !== 'mid' || bucket(500) !== 'high') process.exit(1);\nconsole.log('ok');\n";   // notices no boundary
  const mk = (test = WEAK) => mkRepo({ 'src/bucket.mjs': SRC, 'tests/bucket.test.mjs': test });
  const gapOf = (root) => { const lines = SRC.split('\n'); return { file: 'src/bucket.mjs', line: 2, op: 'cmp-strict', old: lines[1], new: lines[1].replace('<', '<='), tests: ['tests/bucket.test.mjs'] }; };
  const A = mk(), tA = findTargets({ repo: A, noweb: NOWEB, gap: gapOf(A) });
  check('findTargets: the found change is number 1, then every other change in the same function that the tests pass with, nearest first and no further than the function (nothing from `other`)',
    tA.targets.length === 4 && tA.targets.map((t) => `${t.n}:${t.line}:${t.op}`).join() === '1:2:cmp-strict,2:2:bound-number,3:3:cmp-bound,4:3:bound-number' && tA.targets.every((t) => t.line <= 4), JSON.stringify(tA.targets.map((t) => [t.n, t.line, t.op])));
  { const g3 = { file: 'src/bucket.mjs', line: 3, op: 'cmp-bound', old: SRC.split('\n')[2], new: SRC.split('\n')[2].replace('>=', '>'), tests: ['tests/bucket.test.mjs'] }, t3 = findTargets({ repo: A, noweb: NOWEB, gap: g3 });
    check('findTargets: nearest first, by distance from the found line and not by line number (found on line 3: the rest of line 3, then line 2)', t3.targets.map((t) => `${t.n}:${t.line}`).join() === '1:3,2:3,3:2,4:2', JSON.stringify(t3.targets.map((t) => [t.n, t.line, t.op]))); }
  check('findTargets: the file is left as it was', readFileSync(path.join(A, 'src/bucket.mjs'), 'utf8') === SRC);
  check('findTargets: `max` bounds the list (the found change always stays)', findTargets({ repo: A, noweb: NOWEB, gap: gapOf(A), max: 2 }).targets.map((t) => t.n).join() === '1,2' && findTargets({ repo: A, noweb: NOWEB, gap: gapOf(A), max: 1 }).targets.length === 1);
  const B = mk(WEAK.replace("process.exit(1);", "process.exit(1);\nif (bucket(100) !== 'high') process.exit(1);")), tB = findTargets({ repo: B, noweb: NOWEB, gap: gapOf(B) });
  check('findTargets: a change an existing test already notices is not on the list (a test that checks 100 covers both changes to the line of 100)', tB.targets.map((t) => `${t.line}:${t.op}`).join() === '2:cmp-strict,2:bound-number', JSON.stringify(tB.targets.map((t) => [t.line, t.op])));
  check('findTargets: a change that does not parse is skipped, and nothing is asked of a one-line function beyond its own line', (() => { const R = mkRepo({ 'src/one.mjs': 'export const inRange = (n) => n >= 0 && n <= 10;\nexport const z = (n) => n >= 5;\n', 'tests/one.test.mjs': "import { inRange } from '../src/one.mjs';\nif (!inRange(5) || inRange(-5)) process.exit(1);\n" });
    const g = { file: 'src/one.mjs', line: 1, op: 'cmp-bound', old: 'export const inRange = (n) => n >= 0 && n <= 10;', new: 'export const inRange = (n) => n > 0 && n <= 10;', tests: ['tests/one.test.mjs'] };
    return findTargets({ repo: R, noweb: NOWEB, gap: g }).targets.every((t) => t.line === 1); })());
  // killCheck: each change in turn, the tests that fail say it is killed, and the file always comes back
  const { runTest } = makeHands({ repo: A, noweb: NOWEB });
  W(A, 'tests/kills.test.mjs', "import { bucket } from '../src/bucket.mjs';\nif (bucket(10) !== 'mid' || bucket(100) !== 'high') process.exit(1);\nconsole.log('ok');\n");
  W(A, 'tests/half.test.mjs', "import { bucket } from '../src/bucket.mjs';\nif (bucket(10) !== 'mid') process.exit(1);\nconsole.log('ok');\n");
  const all = killCheck({ repo: A, file: 'src/bucket.mjs', targets: tA.targets, tests: ['tests/kills.test.mjs'], runTest }), half = killCheck({ repo: A, file: 'src/bucket.mjs', targets: tA.targets, tests: ['tests/half.test.mjs'], runTest });
  check('killCheck: a test that checks both boundaries kills all four changes', all.checked.length === 4 && all.checked.every((c) => c.killed && c.by === 'tests/kills.test.mjs') && !all.timedOut, JSON.stringify(all.checked));
  check('killCheck: a test that checks one boundary kills the two changes there and says the other two get through', half.checked.map((c) => c.killed).join() === 'true,true,false,false', JSON.stringify(half.checked));
  check('killCheck: the file is back after every run, after a test run that throws, and after the time ran out',
    readFileSync(path.join(A, 'src/bucket.mjs'), 'utf8') === SRC
    && (() => { let n = 0; try { killCheck({ repo: A, file: 'src/bucket.mjs', targets: tA.targets, tests: ['tests/half.test.mjs'], runTest: () => { if (++n === 2) throw new Error('boom'); return { ok: true }; } }); } catch {} return readFileSync(path.join(A, 'src/bucket.mjs'), 'utf8') === SRC; })()
    && (() => { const r = killCheck({ repo: A, file: 'src/bucket.mjs', targets: tA.targets, tests: ['tests/half.test.mjs'], runTest, wallMs: -1 }); return r.timedOut && r.checked.length === 0 && readFileSync(path.join(A, 'src/bucket.mjs'), 'utf8') === SRC; })());
  check('killCheck: a change that no longer applies (the line moved on) is not killed, and says so', (() => { const c = killCheck({ repo: A, file: 'src/bucket.mjs', targets: [{ n: 9, line: 2, old: 'something else', new: 'x' }], tests: ['tests/half.test.mjs'], runTest }).checked[0]; return c.gone === true && c.killed === false; })()); }

// ---- a change inside a giant function is not a gap anyone can write a test for (the sixth real run chose one inside the 3,000-line router and the model read for 14 turns)
{ const filler = Array.from({ length: 250 }, (_, i) => `  out.push(${i});`).join('\n');
  const GIANT = `export function router(req) {\n  const out = [];\n${filler}\n  if (req >= 5) out.push('big');\n  return out;\n}\n`, SMALL = 'export const small = (n) => n >= 3 && n <= 4;\n';
  const T_ROUTER = "import { router } from '../src/mix.mjs';\nif (router(1).length !== 250) process.exit(1);\nconsole.log('ok');\n", T_SMALL = "import { small } from '../src/mix.mjs';\nif (small(0) !== false) process.exit(1);\nconsole.log('ok');\n";
  const only = mkRepo({ 'src/router.mjs': GIANT, 'tests/router.test.mjs': T_ROUTER.replace('mix', 'router') }), rOnly = findGap({ repo: only, noweb: NOWEB, files: ['src/router.mjs'] });
  check('findGap: a line inside a function longer than 200 lines is not planted in, and the note says why (the router is not a place a test can reach)', rOnly.gap === null && rOnly.tried === 0 && rOnly.notes.some((n) => /longer than 200 lines/.test(n)), JSON.stringify(rOnly));
  const mix = mkRepo({ 'src/mix.mjs': GIANT + SMALL, 'tests/mix.test.mjs': T_ROUTER + T_SMALL.replace("import { small } from '../src/mix.mjs';\n", "import { small } from '../src/mix.mjs';\n").replace("process.exit(1);\nconsole.log('ok');\n", "process.exit(1);\n") }), rMix = findGap({ repo: mix, noweb: NOWEB, files: ['src/mix.mjs'] });
  const smallLine = (GIANT + SMALL).split('\n').findIndex((l) => l.startsWith('export const small')) + 1;
  check('findGap: with a small function in the same file it is found there, and nothing is spent on the giant one', rMix.gap && rMix.gap.line === smallLine && rMix.tried <= 3, JSON.stringify({ gap: rMix.gap && [rMix.gap.line, rMix.gap.op], smallLine, tried: rMix.tried, notes: rMix.notes }));
  const big = findGap({ repo: only, noweb: NOWEB, files: ['src/router.mjs'], maxFnLines: 1000 });
  check('findGap: the limit can be raised (and the default is 200)', big.gap && big.gap.line === 253 && MAX_FN_LINES === 200, JSON.stringify(big.gap && [big.gap.line, big.gap.op]));
  const L = (GIANT + SMALL).split('\n'), at = functionLocator(L), one = functionAround(L, 100);
  check('functionLocator answers for every line from one reading of the file, the same as functionAround', JSON.stringify(at(100)) === JSON.stringify(one) && at(100).name === 'router' && at(100).end - at(100).start + 1 === 255 && at(smallLine).name === 'small' && at(smallLine).start === smallLine && at(0) === null);
  const huge = Array.from({ length: 30000 }, (_, i) => (i % 60 === 0 ? `function f${i}(x) {` : i % 60 === 59 ? '}' : '  return x;')), t1 = Date.now(), loc = functionLocator(huge); let n = 0; for (let i = 1; i <= 30000; i += 7) if (loc(i)) n++;
  check('and it is quick on a file of 30,000 lines asked about thousands of lines (the real worker is that long)', n > 3000 && Date.now() - t1 < 3000, `${n} answers in ${Date.now() - t1} ms`); }

process.exit(fails ? 1 : (console.log('\nmutants: all tests passed'), 0));
