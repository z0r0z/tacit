#!/usr/bin/env node
// Checks what a CHANGE can have broken, in seconds to a few minutes, instead of running every suite.
//
//   node tools/check.mjs                 the change against origin/main (committed + uncommitted + new files)
//   node tools/check.mjs --base <ref>    against another base
//   node tools/check.mjs --no-tests      the static checks only (no test is run)
//   node tools/check.mjs --max 30        most impacted tests to run (default 30)
//   node tools/check.mjs --list          say what would be checked and run, run nothing
//   node tools/check.mjs --offline       run the tests with the network cut off, as CI does (the default is to leave it on: some wallet suites read the chain)
//
// WHY: the full gate (tools/run-js-suites.mjs, 380 suites) takes an hour on a busy laptop and mostly re-tests code the diff never touched; it also only covers
// suites that touch worker or relay source, so a change to the wallet script or a page was never in it. The full gate stays what CI runs. This is what you run
// before a push, and it asks the diff what to look at:
//
//  1. SYNTAX            node --check on every changed .js/.mjs file.
//  2. NEW UNDEFINED NAMES  the TypeScript binder resolves every name in each changed file; a name that does not resolve now and DID at the base is a reference the
//                       change left dangling (the usual way a removal breaks code, and one a test only finds if it happens to run that line). 5-15 s on the
//                       62,000-line wallet script. Names that were already unresolved at the base are not yours and are ignored.
//  3. BUILD DRIFT       build/build.mjs --verify-only when anything under dapp/ or build/ changed (the cache-bust tokens and CSP pins).
//  4. IMPACTED TESTS    every test file's imports are followed through the repo (static, dynamic, URL and quoted path); a test is impacted when a changed file is in
//                       its closure. A file imported by dozens of tests (tacit.js, secret.js) is narrowed by SYMBOL: the top-level names the diff touched, and the
//                       tests whose own text names one of them. Those run through the gate's runner, offline, with a V8 compile cache and one retry.
//  5. A FAILURE IS CHECKED AGAINST THE BASE: a failing test is run again on a clean checkout of the base, and called yours only if it passes there.
//
// Not covered, said plainly: a behaviour change nothing names, in a file everything imports. CI runs the whole gate after the push for that.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, extname } from 'node:path';

const git = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const gitQuiet = (...a) => execFileSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const ROOT = git('rev-parse', '--show-toplevel');
process.chdir(ROOT);
const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : d; };
const has = (n) => process.argv.includes(n);
const BASE_REF = arg('--base', 'origin/main');
const MAX = Number(arg('--max', 30));
const t00 = Date.now();
const secs = (t) => `${((Date.now() - t) / 1000).toFixed(1)}s`;
let failed = false;
const bad = (m) => { failed = true; console.log(`  ✗ ${m}`); };
const good = (m) => console.log(`  ✓ ${m}`);

let base;
try { base = git('merge-base', BASE_REF, 'HEAD'); } catch { base = BASE_REF; }
const lines = (s) => s.split('\n').filter(Boolean);
const changed = [...new Set([...lines(git('diff', '--name-only', '--diff-filter=ACMR', base)), ...lines(git('ls-files', '--others', '--exclude-standard'))])].filter((f) => existsSync(f)).sort();
const deleted = lines(git('diff', '--name-only', '--diff-filter=D', base));
const isJs = (f) => /\.(m?js|cjs)$/.test(f) && !/\.min\.js$/.test(f);
const changedJs = changed.filter(isJs);
const handJs = () => changedJs.filter((f) => significant.has(f));
// What build/build.mjs rewrites (cache-bust tokens, CSP hashes) changes dozens of files for one edit; a file whose ONLY difference from the base is that is not a change
// to look at (it is covered by step 3), and treating it as one is what made a one-line edit select a hundred tests.
const generated = (t) => t.replace(/\?cb=[0-9a-f]{8}/g, '?cb=').replace(/sha(?:256|384|512)-[A-Za-z0-9+/=]{20,}/g, 'sha-');
const significant = new Set(changed.filter((f) => { try { return generated(gitQuiet('show', `${base}:${f}`)) !== generated(readFileSync(f, 'utf8')); } catch { return true; } }));
console.log(`base ${base.slice(0, 9)} (${BASE_REF}): ${changed.length} changed (${significant.size} by hand, the rest only what the build writes), ${deleted.length} deleted files`);
if (!changed.length && !deleted.length) { console.log('nothing to check'); process.exit(0); }

// ---------------------------------------------------------------------------------------------------- 1. syntax
console.log('\n1. syntax');
{
  const t = Date.now(); let n = 0, badOnes = 0;
  for (const f of changedJs) {
    if (statSync(f).size > 6e6) continue;
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' }); n++;
    if (r.status !== 0) { badOnes++; bad(`${f}: ${(r.stderr || '').split('\n').find((l) => /Error/.test(l)) || 'does not parse'}`); }
  }
  if (!badOnes) good(`${n} changed script${n === 1 ? '' : 's'} parse (${secs(t)})`);
}

// ---------------------------------------------------------------------------------------------------- 2. new undefined names
console.log('\n2. names the change left undefined');
const NODE_GLOBALS = new Set(['process', 'Buffer', 'require', 'module', '__dirname', '__filename', 'global', 'exports', 'setImmediate', 'clearImmediate', 'HTMLRewriter', 'WebSocketPair', 'Deno', 'Bun']);
{
  let ts = null;
  for (const d of [ROOT, join(ROOT, 'build'), join(ROOT, 'worker')]) { try { ts = createRequire(join(d, 'package.json'))('typescript'); break; } catch { /* next */ } }
  if (!ts) console.log('  - typescript is not installed here: skipped (npm i in build/ gives it)');
  else {
    const scope = handJs().filter((f) => /^(dapp|worker|worker-relay|server|fastbridge-lp|tools|build)\//.test(f) && !/^dapp\/vendor\//.test(f) && statSync(f).size < 6e6);
    const unresolved = (text, ext) => {
      const dir = mkdtempSync(join(tmpdir(), 'chk-')); const file = join(dir, 'f' + ext); writeFileSync(file, text);
      try {
        const prog = ts.createProgram([file], { allowJs: true, checkJs: true, noEmit: true, noResolve: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'], types: [] });
        const sf = prog.getSourceFile(file); const out = new Map();
        for (const d of prog.getSemanticDiagnostics(sf)) {
          if (d.code !== 2304) continue;
          const m = /Cannot find name '([^']+)'/.exec(ts.flattenDiagnosticMessageText(d.messageText, '\n')); if (!m) continue;
          (out.get(m[1]) || out.set(m[1], []).get(m[1])).push(sf.getLineAndCharacterOfPosition(d.start).line + 1);
        }
        return out;
      } finally { rmSync(dir, { recursive: true, force: true }); }
    };
    const t = Date.now(); let newOnes = 0;
    for (const f of scope) {
      let before = new Set(); let isNew = false;
      try {
        const blob = gitQuiet('rev-parse', `${base}:${f}`).trim(), cf = join(tmpdir(), 'tacit-check-cache', `${blob}.json`);   // a file at a given blob always has the same unresolved names
        if (existsSync(cf)) before = new Set(JSON.parse(readFileSync(cf, 'utf8')));
        else { before = new Set(unresolved(gitQuiet('show', `${base}:${f}`), extname(f)).keys()); mkdirSync(dirname(cf), { recursive: true }); writeFileSync(cf, JSON.stringify([...before])); }
      } catch { isNew = true; }
      const now = unresolved(readFileSync(f, 'utf8'), extname(f));
      for (const [name, at] of now) {
        if (before.has(name) || (isNew && NODE_GLOBALS.has(name))) continue;
        newOnes++; bad(`${f}:${at[0]} uses '${name}', which nothing defines${at.length > 1 ? ` (${at.length} places)` : ''}`);
      }
    }
    if (!newOnes) good(`no new undefined name in ${scope.length} changed script${scope.length === 1 ? '' : 's'} (${secs(t)})`);
  }
}

// ---------------------------------------------------------------------------------------------------- 3. build drift
console.log('\n3. build drift');
if (changed.concat(deleted).some((f) => /^(dapp|build)\//.test(f))) {
  const t = Date.now();
  if (!existsSync(join(ROOT, 'build/node_modules')) && !existsSync(join(ROOT, 'node_modules'))) console.log('  - no node_modules: skipped');
  else {
    const r = spawnSync(process.execPath, ['build/build.mjs', '--verify-only'], { encoding: 'utf8' });
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.status !== 0 || /drift/i.test(out.replace(/no drift/gi, ''))) bad(`build --verify-only reports drift: run node build/build.mjs (twice) and commit what it changes\n${out.split('\n').filter((l) => /drift|stale|mismatch/i.test(l)).slice(0, 5).join('\n')}`);
    else good(`cache-bust tokens and CSP pins match (${secs(t)})`);
  }
} else console.log('  - nothing under dapp/ or build/ changed');

// ---------------------------------------------------------------------------------------------------- 4. impacted tests
console.log('\n4. impacted tests');
const universe = [];
for (const d of ['tests', 'worker-relay/tests', 'worker/tests']) if (existsSync(d)) for (const f of readdirSync(d)) if (/\.test\.mjs$/.test(f)) universe.push(`${d}/${f}`);
const textCache = new Map();
const text = (f) => { if (!textCache.has(f)) textCache.set(f, (() => { try { return readFileSync(f, 'utf8'); } catch { return ''; } })()); return textCache.get(f); };
const depCache = new Map();
const TOP = '(?:dapp|worker|worker-relay|server|tools|fastbridge-lp|build|contracts)';
function deps(f) {
  if (depCache.has(f)) return depCache.get(f);
  const out = new Set(); depCache.set(f, out);
  if (!/\.(m?js|cjs)$/.test(f)) return out;
  const src = text(f), dir = dirname(f);
  const add = (spec) => {
    spec = spec.split('?')[0].split('#')[0];
    let p = null;
    if (spec.startsWith('.')) p = relative(ROOT, resolve(ROOT, dir, spec));
    else if (spec.startsWith('/') && !spec.startsWith('//')) p = `dapp${spec}`;
    else if (new RegExp(`^${TOP}/`).test(spec)) p = spec;
    if (p && !p.startsWith('..') && existsSync(p) && statSync(p).isFile()) out.add(p);
  };
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"\n]+)['"]/g)) add(m[1]);
  for (const m of src.matchAll(/new URL\(\s*['"]([^'"\n]+)['"]\s*,\s*import\.meta\.url/g)) add(m[1]);
  for (const m of src.matchAll(new RegExp(`['"\`]((?:\\.{1,2}/)*${TOP}/[\\w./-]+\\.(?:m?js|json|html))['"\`]`, 'g'))) add(m[1].replace(/^(\.{1,2}\/)+/, ''));
  for (const m of src.matchAll(/join\(\s*[A-Za-z_$][\w$.]*\s*,\s*((?:'[^']+'\s*,?\s*)+)\)/g)) { const parts = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).join('/'); if (new RegExp(`^${TOP}/`).test(parts)) add(parts); }
  return out;
}
const closureCache = new Map();
function closure(f) {
  if (closureCache.has(f)) return closureCache.get(f);
  const seen = new Set([f]), stack = [f];
  while (stack.length) for (const d of deps(stack.pop())) if (!seen.has(d)) { seen.add(d); stack.push(d); }
  closureCache.set(f, seen); return seen;
}
// the top-level names the diff touched in a file: declared on a changed line, or the declaration that encloses a changed hunk
function changedSymbols(f) {
  const names = new Set();
  const diff = git('diff', '-U0', base, '--', f);
  const src = text(f).split('\n');
  const top = /^(?:export\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/;
  for (const h of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    let at = Math.min(src.length, Number(h[1])) - 1;
    for (let i = at; i >= 0; i--) { const m = top.exec(src[i]); if (m) { names.add(m[1]); break; } }
  }
  for (const l of diff.split('\n')) { if (!/^[+-]/.test(l) || /^(\+\+\+|---)/.test(l)) continue; const m = top.exec(l.slice(1)); if (m) names.add(m[1]); }   // column 0 only: a local variable says nothing about who calls the function
  return [...names].filter((n) => n.length > 4);
}
const HUB = 25;
const selected = new Map();    // test -> why
const notes = [];
for (const f of changed.filter((x) => significant.has(x))) {
  if (universe.includes(f)) { selected.set(f, 'changed itself'); continue; }
  const hits = universe.filter((t) => closure(t).has(f));
  if (!hits.length) continue;
  if (hits.length <= HUB) { for (const t of hits) if (!selected.has(t)) selected.set(t, `imports ${f}`); continue; }
  // a name that most tests mention (init, start, render…) says nothing about which of them the change can reach: it is dropped
  const all = isJs(f) ? changedSymbols(f) : [];
  const syms = all.filter((n) => hits.filter((t) => new RegExp(`\\b${n.replace(/\$/g, '\\$')}\\b`).test(text(t))).length <= 12);
  const dropped = all.length - syms.length;
  const re = syms.length ? new RegExp(`\\b(?:${syms.map((s) => s.replace(/\$/g, '\\$')).join('|')})\\b`) : null;
  const named = re ? hits.filter((t) => re.test(text(t))) : [];
  for (const t of named) if (!selected.has(t)) selected.set(t, `names ${syms.find((s) => new RegExp(`\\b${s.replace(/\$/g, '\\$')}\\b`).test(text(t)))} in ${f}`);
  notes.push(`${f} is imported by ${hits.length} tests: narrowed by what the diff touched (${syms.slice(0, 8).join(', ') || 'nothing nameable'}${syms.length > 8 ? ', …' : ''}${dropped ? `; ${dropped} too common to tell tests apart` : ''}) → ${named.length} test${named.length === 1 ? '' : 's'}`);
}
for (const f of deleted) { const b = f.split('/').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); const re = new RegExp(`['"\`][^'"\`\\n]*${b}[^'"\`\\n]*['"\`]`); for (const t of universe) if (!deleted.includes(t) && re.test(text(t)) && !selected.has(t)) selected.set(t, `opens the deleted ${f}`); }
let picked = [...selected.keys()].sort();
if (picked.length > MAX) { notes.push(`${picked.length} impacted tests: running the first ${MAX} (--max to change)`); picked = picked.slice(0, MAX); }
for (const n of notes) console.log(`  · ${n}`);
if (!picked.length) console.log('  - no test is impacted by name: the static checks above are the whole local check; CI runs the full gate after the push');
else for (const t of picked) console.log(`  · ${t}  (${selected.get(t)})`);

if (has('--list') || has('--no-tests') || !picked.length) { console.log(`\n${failed ? 'FAILED' : 'ok'} (${secs(t00)})`); process.exit(failed ? 1 : 0); }

const runner = (cwd, files, extra = []) => spawnSync(process.execPath, ['tools/run-js-suites.mjs', ...(has('--offline') ? ['--offline'] : []), '--jobs', '2', '--timeout', '150', ...extra, ...files], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
const tT = Date.now();
const r = runner(ROOT, picked);
const outLines = `${r.stdout}\n${r.stderr}`.split('\n');
const failing = outLines.filter((l) => /^FAIL\s/.test(l)).map((l) => l.trim().split(/\s+/).pop());
const slowOnes = outLines.filter((l) => /^TIME\s/.test(l)).map((l) => l.trim().split(/\s+/).pop());
const flaky = outLines.filter((l) => /^ok \(retry\)/.test(l)).map((l) => l.trim().split(/\s+/).pop());
if (slowOnes.length) console.log(`  ~ too slow for this check (over 150 s here; CI runs them): ${slowOnes.join(', ')}`);
if (!failing.length && (r.status === 0 || slowOnes.length)) good(`${picked.length - slowOnes.length} of ${picked.length} impacted tests pass (${secs(tT)})${flaky.length ? `; passed only on retry: ${flaky.join(', ')}` : ''}`);
else {
  // 5. a failure is yours only if it passes at the base
  console.log(`  ${failing.length} failed here (${secs(tT)}); running them on a clean checkout of the base`);
  const wt = mkdtempSync(join(tmpdir(), 'chk-base-'));
  try {
    execFileSync('git', ['worktree', 'add', '-q', '--detach', wt, base]);
    for (const d of ['node_modules', 'worker-relay/node_modules', 'build/node_modules', 'worker/node_modules']) if (existsSync(join(ROOT, d))) { try { symlinkSync(join(ROOT, d), join(wt, d)); } catch { /* exists */ } }
    const rb = runner(wt, failing);
    const baseOut = `${rb.stdout}\n${rb.stderr}`.split('\n');
    const alsoFailing = new Set(baseOut.filter((l) => /^FAIL\s/.test(l)).map((l) => l.trim().split(/\s+/).pop()));
    for (const t of failing) { if (alsoFailing.has(t)) console.log(`  ~ ${t} fails at the base too: not this change`); else bad(`${t} passes at the base and fails with this change`); }
    if (!failing.length) bad('the runner failed without naming a suite (see tools/run-js-suites.mjs output)');
  } catch (e) { bad(`could not check the failures against the base: ${String(e.message).split('\n')[0]}`); }
  finally {
    for (const d of ['node_modules', 'worker-relay/node_modules', 'build/node_modules', 'worker/node_modules']) { try { unlinkSync(join(wt, d)); } catch { /* not there */ } }   // the links, never what they point at
    try { execFileSync('git', ['worktree', 'remove', '--force', wt]); } catch { rmSync(wt, { recursive: true, force: true }); }
  }
}
console.log(`\n${failed ? 'FAILED' : 'ok'} (${secs(t00)})`);
process.exit(failed ? 1 : 0);
