// node tools/pr-agent/mutants.test.mjs -- the planted bugs and the search for the ones no test notices: what is masked, what is mutated, and findGap on throwaway git repositories (a bug every test
// still passes with is found; one a test notices is not; a file nothing mentions, a test that already fails, and lines that were not changed lately are each skipped and said so).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { maskCode, mutantsOfLine, applyMutant, parses, changedLines, relatedTests, findGap, importsFile } from './mutants.mjs';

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

process.exit(fails ? 1 : (console.log('\nmutants: all tests passed'), 0));
