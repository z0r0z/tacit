// The gates between what the agent did and a person's time. Everything here is mechanical: a patch reaches a human only if every gate passes, and a patch that fails one is
// reported as a suggestion (what was found, which gate said no), never as a PR. Nothing here asks a model anything.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { NO_WRITE, NO_READ, isTestPath, isRunnableTest, makeHands, scrubbedEnv } from './engine.mjs';
import { applyMutant } from './mutants.mjs';
import { killCheck, describeChange } from './plant.mjs';
import { stageChanged } from './stage.mjs';
import { runConfined } from './sandbox.mjs';

export const DEFAULTS = { maxFiles: 5, maxLines: 150, maxTestFiles: 3, maxTestLines: 300, maxRelated: 6, requireFailBefore: true };

// Syntax of one changed file as the code that runs it reads it: dapp/*.js are browser ES modules, which `node --check` on a .js file would read as CommonJS, so it is checked as .mjs.
function syntaxOf(repo, rel) {
  const tmp = mkdtempSync(join(tmpdir(), 'prg-')); const f = join(tmp, rel.endsWith('.cjs') ? 'x.cjs' : 'x.mjs');
  try { writeFileSync(f, readFileSync(join(repo, rel))); const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' }); return { ok: r.status === 0, note: (r.stderr || '').split('\n').filter(Boolean).slice(0, 3).join(' ').slice(0, 220) }; }
  finally { rmSync(tmp, { recursive: true, force: true }); }
}

// checkPatch: the model's edits are in the working tree (not committed); HEAD is the base. -> { ok, gates:[{gate, ok, note}], patch, files, lines, weakTest }
// mutant: { file, line, old, new } for a test-gap task (the change must be ONLY a test, and it must fail with that planted bug put into the file); null for every other task.
export function checkPatch({ repo, noweb, buildCmd = '', limits = {}, say = () => {}, mutant = null }) {
  const L = { ...DEFAULTS, ...limits };
  const { runTest, git } = makeHands({ repo, noweb });
  const gates = []; const add = (gate, ok, note = '') => { gates.push({ gate, ok: !!ok, note }); return !!ok; };
  const stage = () => stageChanged(git);
  const snapshot = () => { const st = stage(); const names = git('diff', '--cached', '--name-only').stdout.split('\n').filter(Boolean);
    const rows = git('diff', '--cached', '--numstat').stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
    return { names, rows, lines: rows.reduce((n, r) => n + (Number(r[0]) || 0) + (Number(r[1]) || 0), 0), binary: rows.filter((r) => r[0] === '-').map((r) => r[2]), patch: git('diff', '--cached', '--no-color').stdout || '', stageError: st.ok ? '' : st.error }; };

  let snap = snapshot();
  if (!add('has a change', snap.names.length > 0, snap.names.length ? `${snap.names.length} file(s)` : snap.stageError ? `the change could not be staged: ${snap.stageError}` : 'nothing was edited')) return { ok: false, gates, patch: '', files: [], lines: 0, weakTest: false };
  const refuse = snap.names.filter((p) => NO_WRITE.test(p) || NO_READ.test(p));
  const ok1 = add('stays out of protected files', !refuse.length && !snap.binary.length, refuse.length ? `touches ${refuse.slice(0, 3).join(', ')}` : snap.binary.length ? `binary change: ${snap.binary[0]}` : '');
  // Tests are counted apart from the code they test: a test that proves a three-line fix is often longer than the fix (a run that found a real bug was stopped here because its 173-line
  // test and 18-line fix came to 191), and a test is the cheapest thing for a person to read.
  const changed = snap.rows.map((r) => ({ path: r[2], lines: (Number(r[0]) || 0) + (Number(r[1]) || 0) })), prodRows = changed.filter((c) => !isTestPath(c.path)), testRows = changed.filter((c) => isTestPath(c.path));
  const prodLines = prodRows.reduce((n, c) => n + c.lines, 0), testLines = testRows.reduce((n, c) => n + c.lines, 0);
  const ok2 = add('small', prodRows.length <= L.maxFiles && prodLines <= L.maxLines && testRows.length <= L.maxTestFiles && testLines <= L.maxTestLines,
    `${prodRows.length} file(s), ${prodLines} changed lines (limits ${L.maxFiles} / ${L.maxLines}); tests: ${testRows.length} file(s), ${testLines} lines (limits ${L.maxTestFiles} / ${L.maxTestLines})`);
  const code = snap.names.filter((p) => /\.(m?js|cjs)$/.test(p) && existsSync(join(repo, p)));
  const bad = code.map((p) => [p, syntaxOf(repo, p)]).filter(([, r]) => !r.ok);
  const ok3 = add('parses', !bad.length, bad.length ? `${bad[0][0]}: ${bad[0][1].note}` : `${code.length} file(s) checked`);
  // a NEW test file must be named so that CI runs it (*.test.mjs): one named anything else passes the gates here and then never runs again
  const addedNames = git('diff', '--cached', '--name-only', '--diff-filter=A').stdout.split('\n').filter(Boolean), orphans = addedNames.filter((p) => isRunnableTest(p) && !/\.test\.mjs$/.test(p));
  const ok4 = add('new tests are named so that CI runs them', !orphans.length, orphans.length ? `${orphans[0]} would never run in CI: name it <topic>.test.mjs` : addedNames.some(isRunnableTest) ? 'named *.test.mjs' : 'no new test file');
  const base = { ok: ok1 && ok2 && ok3 && ok4, weakTest: false };
  if (!base.ok) { for (const g of (mutant ? ['only tests changed', 'new tests pass', 'new test fails with the planted bug', 'new test fails with the other planted bugs', 'build'] : ['new tests pass', 'new tests fail without the fix', 'related tests still pass', 'build'])) add(g, false, 'skipped: an earlier gate failed'); return { ...base, gates, patch: snap.patch, files: snap.names, lines: snap.lines }; }

  const newTests = snap.names.filter((p) => isRunnableTest(p) && existsSync(join(repo, p)));
  const srcChanged = snap.names.filter((p) => !isTestPath(p) && existsSync(join(repo, p)));
  if (mutant) {
    // A test-gap task: nothing but a test may change, the test must pass on the real code, and it must FAIL when the planted bug is put into the file: that is what makes it the missing test.
    add('only tests changed', !srcChanged.length, srcChanged.length ? `${srcChanged[0]} is not a test: this task only adds a test` : 'only test files');
    const runs = newTests.map((p) => runTest(p));
    add('new tests pass', newTests.length > 0 && runs.every((r) => r.ok), newTests.length ? runs.map((r) => `${r.rel}: ${r.ok ? 'pass' : r.timedOut ? 'timed out' : 'FAIL'}`).join('; ') : 'no test was added');
    let killed = [], why = '';
    if (!srcChanged.length && newTests.length && runs.every((r) => r.ok)) {
      const abs = join(repo, mutant.file), orig = existsSync(abs) ? readFileSync(abs, 'utf8') : null, mutated = orig == null ? null : applyMutant(orig, mutant);
      if (mutated == null) why = `the planted bug no longer applies to ${mutant.file}:${mutant.line}`;
      else { try { writeFileSync(abs, mutated); killed = newTests.filter((p) => !runTest(p).ok); } finally { writeFileSync(abs, orig); } }
    }
    add('new test fails with the planted bug', killed.length > 0, killed.length ? `${killed[0]} fails with the bug at ${mutant.file}:${mutant.line}` : why || (newTests.length && runs.every((r) => r.ok) ? `every new test still passes with the bug at ${mutant.file}:${mutant.line}, so it proves nothing` : 'skipped: an earlier gate failed'));
    // The same test against the OTHER changes that were listed with that one (the targets, nearby and noticed by no test): it must fail for every one, except a few (a third at most, one at least) that the
    // model named equivalent, which the PR then says. A test that fails for one change only is weak: the first the bot got merged noticed 4 of the 14 changes that could be made to the lines it was about.
    const others = (mutant.targets || []).filter((t) => t.n !== 1);
    if (!others.length) add('new test fails with the other planted bugs', true, 'none was listed with it');
    else if (!killed.length) add('new test fails with the other planted bugs', false, 'skipped: the test does not fail with the planted bug');
    else {
      const eq = new Set((mutant.equivalent || []).filter((n) => others.some((t) => t.n === n))), cap = Math.max(1, Math.floor((others.length + 1) / 3));
      const { checked, timedOut } = killCheck({ repo, file: mutant.file, targets: others, tests: newTests, runTest });
      const open = checked.filter((c) => !c.killed && !eq.has(c.n)), done = checked.filter((c) => c.killed).length, okAll = !open.length && !timedOut && eq.size <= cap;
      const says = (c) => `#${c.n} (${describeChange(others.find((t) => t.n === c.n) || { line: 0, old: '', new: '' })})`;
      add('new test fails with the other planted bugs', okAll, okAll ? `${done} of ${others.length} other changes noticed${eq.size ? `; said to be equivalent: ${[...eq].map((n) => `#${n}`).join(', ')}` : ''}`
        : eq.size > cap ? `says ${eq.size} of ${others.length} other changes are equivalent (at most ${cap} may be)` : timedOut ? `ran out of time: ${others.length - checked.length} other changes were not tried` : `still passes with ${open.slice(0, 3).map(says).join('; ')}${open.length > 3 ? ` and ${open.length - 3} more` : ''}`);
    }
    add('build', true, 'not needed: only a test was added');
    return { ok: gates.every((g) => g.ok), gates, patch: snap.patch, files: snap.names, lines: snap.lines, weakTest: newTests.length > 0 && !killed.length && runs.every((r) => r.ok) };
  }
  // 1. tests the agent added or changed must pass with its change
  const newRuns = newTests.map((p) => runTest(p));
  add('new tests pass', newRuns.every((r) => r.ok), newTests.length ? newRuns.map((r) => `${r.rel}: ${r.ok ? 'pass' : r.timedOut ? 'timed out' : 'FAIL'}`).join('; ') : 'none added');
  // 2. existing tests that mention the changed files
  const related = new Set();
  for (const p of srcChanged) {
    const r = git('grep', '-l', '-F', '-e', basename(p), '--', 'tests', 'worker-relay/tests', 'helpdesk/*.test.mjs', ':(exclude)tests/lib');
    for (const t of (r.stdout || '').split('\n').filter(Boolean)) if (isRunnableTest(t) && !newTests.includes(t)) related.add(t);
  }
  const relList = [...related].sort().slice(0, L.maxRelated);
  const relRuns = relList.map((t) => runTest(t));
  const relFailed = relRuns.filter((r) => !r.ok);
  // 3. the same source changes put back to the base: a test the agent added must FAIL there (or it proves nothing), and a related test that fails there too was already broken
  let failsOnBase = [], brokenBefore = [];
  if (newTests.length || relFailed.length) {
    const stashed = srcChanged.length && git('stash', 'push', '-q', '--', ...srcChanged).status === 0;
    try {
      failsOnBase = newTests.filter((p) => !runTest(p).ok);
      brokenBefore = relFailed.filter((r) => !runTest(r.rel).ok).map((r) => r.rel);
    } finally { if (stashed) { const pop = git('stash', 'pop', '-q'); if (pop.status !== 0) throw new Error('could not restore the working tree after checking the base: ' + (pop.stderr || '').slice(0, 200)); } }
  }
  const newBroken = relFailed.filter((r) => !brokenBefore.includes(r.rel));
  add('related tests still pass', !newBroken.length, relList.length ? `${relList.length} run${brokenBefore.length ? `, ${brokenBefore.length} already failing before` : ''}${newBroken.length ? `; NEW failure: ${newBroken[0].rel}` : ''}` : 'no related test found');
  const weak = newTests.filter((p) => !failsOnBase.includes(p));
  base.weakTest = weak.length > 0;
  add('new tests fail without the fix', !newTests.length ? !L.requireFailBefore : !weak.length, !newTests.length ? (L.requireFailBefore ? 'no test was added for the change' : 'no test added') : weak.length ? `${weak[0]} also passes without the change: it needs a check that fails first` : `${newTests.length} test(s) fail on the base`);
  // 4. a change to the dapp must still build (the build restamps cache-bust tokens and CSP hashes, which become part of the patch)
  if (buildCmd && snap.names.some((p) => p.startsWith('dapp/') && !isTestPath(p))) {
    const b = runConfined('sh', ['-c', buildCmd], { cwd: repo, encoding: 'utf8', timeout: 300000, maxBuffer: 32 << 20, env: scrubbedEnv() });
    add('build', b.status === 0, b.status === 0 ? 'built and verified' : `exit ${b.status}: ${(b.stderr || b.stdout || '').trim().split('\n').slice(-2).join(' ').slice(0, 200)}`);
    snap = snapshot();
  } else add('build', true, buildCmd ? 'no dapp change' : 'not run');
  return { ok: gates.every((g) => g.ok), gates, patch: snap.patch, files: snap.names, lines: snap.lines, weakTest: base.weakTest };
}
