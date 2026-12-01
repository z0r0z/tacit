// Planted bugs, and the search for the ones no test notices.
//
// A TEST GAP is a one-line change to code that was changed lately, that makes the code wrong, and that every test which mentions the file still passes with. It is the one task the agent
// can be given whose answer is checked by running things instead of by trust: a test that passes on the real code and FAILS with the planted bug is a test that was missing, and that is
// something a person can read in a minute. Nothing here asks a model anything; the model is only asked, afterwards, to write the test.
//
//   maskCode(src)               the source with strings, template text, comments and regular expressions blanked (same length), so a mutation never lands inside one
//   mutantsOfLine(line, masked) the one-token changes of one line: a boundary moved, a comparison turned round, && and || swapped, a condition negated, a number off by one, true and false swapped, max and min swapped
//   applyMutant(src, m)         the source with that line replaced (null when the line is not what the mutant was made from)
//   findTargets({ repo, noweb, gap })  the other changes near a gap that no test notices either: the test is asked to fail for every one of them, not only the first
//   findGap({ repo, noweb, files })  looks, in the lines changed lately, for a mutant that survives the tests that mention the file; returns { gap, tried, notes }
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { makeHands, isRunnableTest, scrubbedEnv } from './engine.mjs';
import { applyMutant, functionAround, functionLocator } from './plant.mjs';

// ---- which characters are code
const REGEX_AFTER = '(,=:[!&|?{};+-*%<>~^';   // after one of these a slash starts a regular expression; after anything else (a name, a number, a closing bracket) it divides
export function maskCode(src) {
  const n = src.length, out = new Array(n).fill(' '); const modes = ['code'], depths = []; let i = 0, prev = '';
  const blank = (a, b) => { for (let k = a; k < Math.min(b, n); k++) out[k] = src[k] === '\n' ? '\n' : ' '; };
  while (i < n) {
    const mode = modes[modes.length - 1], c = src[i], d = src[i + 1];
    if (mode === 'tpl') {                                                   // template text is blanked; ${ ... } is code again
      if (c === '\\') { blank(i, i + 2); i += 2; continue; }
      if (c === '`') { blank(i, i + 1); i++; modes.pop(); prev = 'x'; continue; }
      if (c === '$' && d === '{') { blank(i, i + 2); i += 2; modes.push('expr'); depths.push(1); prev = '('; continue; }
      blank(i, i + 1); i++; continue;
    }
    if (c === '/' && d === '/') { let j = src.indexOf('\n', i); if (j < 0) j = n; blank(i, j); i = j; continue; }
    if (c === '/' && d === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; blank(i, j); i = j; continue; }
    if (c === "'" || c === '"') { let j = i + 1; while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1; const e = Math.min(n, j + 1); blank(i, e); i = e; prev = 'x'; continue; }
    if (c === '`') { blank(i, i + 1); i++; modes.push('tpl'); continue; }
    if (mode === 'expr') {
      if (c === '{') depths[depths.length - 1]++;
      else if (c === '}' && --depths[depths.length - 1] === 0) { blank(i, i + 1); i++; modes.pop(); depths.pop(); continue; }
    }
    if (c === '/' && (prev === '' || REGEX_AFTER.includes(prev))) {          // a regular expression literal
      let j = i + 1, cls = false;
      while (j < n && src[j] !== '\n') { const e = src[j]; if (e === '\\') { j += 2; continue; } if (e === '[') cls = true; else if (e === ']') cls = false; else if (e === '/' && !cls) break; j++; }
      if (j < n && src[j] === '/') { blank(i, j + 1); i = j + 1; while (i < n && /[a-z]/.test(src[i])) { out[i] = src[i]; i++; } prev = 'x'; continue; }
    }
    out[i] = src[i]; if (!/\s/.test(c)) prev = c; i++;
  }
  return out.join('');
}

// ---- the planted bugs: each is one token of one line
const OPS = [
  { id: 'cmp-bound', re: /(?<![<>=!])(<=|>=)(?!=)/g, to: (m) => (m === '<=' ? '<' : '>') },
  { id: 'cmp-strict', re: /(?<![<>=!-])([<>])(?![<>=])/g, to: (m) => (m === '<' ? '<=' : '>=') },
  { id: 'eq-flip', re: /(===|!==)/g, to: (m) => (m === '===' ? '!==' : '===') },
  { id: 'logic-flip', re: /(&&|\|\|)(?!=)/g, to: (m) => (m === '&&' ? '||' : '&&') },
  { id: 'bound-number', re: /(?<=[<>]=?\s*)(\d+)(?![\d.n_])/g, to: (m) => String(Number(m) + 1) },
  { id: 'not-if', re: /\bif \(!(?!=)/g, to: () => 'if (' },
  { id: 'bool-flip', re: /\b(true|false)\b/g, to: (m) => (m === 'true' ? 'false' : 'true') },
  { id: 'minmax', re: /\bMath\.(max|min)\(/g, to: (m) => (m.includes('max') ? 'Math.min(' : 'Math.max(') },
];
export function mutantsOfLine(line, masked = line) {
  const out = [];
  for (const op of OPS) for (const m of masked.matchAll(op.re)) {
    const at = m.index, was = m[0], next = op.to(was);
    if (line.slice(at, at + was.length) !== was) continue;                  // (the masked and the real line must agree on what is there)
    out.push({ op: op.id, col: at, old: line, new: line.slice(0, at) + next + line.slice(at + was.length) });
  }
  return out;
}
export { applyMutant };   // (it lives in plant.mjs, which the engine and the gates use as well)
export function parses(rel, text) {
  const dir = mkdtempSync(join(tmpdir(), 'mut-'));
  try { const f = join(dir, rel.endsWith('.cjs') ? 'x.cjs' : 'x.mjs'); writeFileSync(f, text); return spawnSync(process.execPath, ['--check', f], { encoding: 'utf8', env: scrubbedEnv() }).status === 0; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---- where to look: the lines of a file that were last changed within `days`, as they are numbered now (git blame, not the old diffs, whose line numbers have moved since)
export function changedLines(repo, file, days = 3) {
  const r = spawnSync('git', ['-C', repo, 'blame', '--porcelain', 'HEAD', '--', file], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) return [];
  const cutoff = Date.now() / 1000 - days * 86400, time = new Map(), lines = []; let cur = null;
  for (const l of r.stdout.split('\n')) {
    const h = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l); if (h) { cur = { sha: h[1], line: Number(h[2]) }; continue; }
    const t = /^committer-time (\d+)/.exec(l); if (t && cur) { time.set(cur.sha, Number(t[1])); continue; }
    if (l.startsWith('\t') && cur) { if ((time.get(cur.sha) ?? 0) >= cutoff) lines.push(cur.line); cur = null; }
  }
  return lines;
}
// the existing tests that mention the file (the same search the gates use for "related tests"), those named after it first, at most four: they decide whether a planted bug is noticed
export function relatedTests(repo, file, max = 4) {
  const esc = basename(file).replace(/[.[\]\\^$*+?(){}|]/g, '\\$&');   // the file's name as a path token: "support.js" is not the tail of "zombi-support.js"
  const r = spawnSync('git', ['-C', repo, 'grep', '-l', '-E', '-e', `(^|[^[:alnum:]_.-])${esc}([^[:alnum:]_]|$)`, '--', 'tests', 'worker-relay/tests', 'helpdesk/*.test.mjs', ':(exclude)tests/lib'], { encoding: 'utf8', maxBuffer: 16 << 20 });
  const stem = basename(file).replace(/\.[^.]+$/, '');
  return (r.stdout || '').split('\n').filter((t) => t && t !== file && isRunnableTest(t)).sort((a, b) => Number(basename(b).includes(stem)) - Number(basename(a).includes(stem)) || a.localeCompare(b)).slice(0, max);
}

// Does a test IMPORT this very file (it is a unit under test), or only mention it (it reads the file's text, or loads a page script in a harness)? A model can write a test for the first kind;
// the second is where the first real run lost its way (a 15,000-line page script, a function that cannot be imported).
export function importsFile(repo, file, tests) {
  const base = basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)['"](?:[^'"]*\\/)?${base}['"]`);
  return tests.some((t) => { try { return re.test(readFileSync(join(repo, t), 'utf8')); } catch { return false; } });
}

// The search. For each recently changed file that tests mention (and whose tests pass as they are): plant one bug at a time in the lines changed lately, run those tests, and stop at the
// first bug they all still pass with. The file is put back after every try. Bounded: `maxMutants` tries in all, `perFile` in a file, `wallMs` of time.
export const MAX_FN_LINES = 200;   // a change inside a function longer than this is not looked at: it is a router or a main, and a closure inside it cannot be imported by a test
export function findGap({ repo, noweb, files, days = 3, maxMutants = 8, perFile = 3, wallMs = 12 * 60000, maxFnLines = MAX_FN_LINES, say = () => {} }) {
  const { runTest } = makeHands({ repo, noweb });
  const t0 = Date.now(), notes = []; let tried = 0;
  const rank = (s) => createHash('sha1').update(s).digest('hex');
  // the files a test imports come first (the order of `files`, which is by how often they changed, decides among those)
  const plan = files.map((file, i) => { const tests = existsSync(join(repo, file)) ? relatedTests(repo, file) : []; return { file, i, tests, importable: tests.length > 0 && importsFile(repo, file, tests) }; })
    .sort((a, b) => Number(b.importable) - Number(a.importable) || a.i - b.i);
  for (const { file, tests, importable } of plan) {
    if (tried >= maxMutants || Date.now() - t0 > wallMs) break;
    const abs = join(repo, file); if (!existsSync(abs)) continue;
    const orig = readFileSync(abs, 'utf8'), lines = orig.split('\n'), masked = maskCode(orig).split('\n');
    const longShare = lines.filter((l) => l.length > 300).length / Math.max(1, lines.length);
    if (longShare > 0.1) { notes.push(`${file}: looks generated or minified (${Math.round(longShare * 100)}% of its lines are over 300 characters)`); continue; }   // (a bundle's one-line "gap" cannot be tested)
    const recent = changedLines(repo, file, days).filter((n) => n >= 1 && n <= lines.length), changed = recent.filter((n) => lines[n - 1].length <= 300);
    if (!recent.length) { notes.push(`${file}: no line changed in the last ${days} days`); continue; }
    if (!changed.length) { notes.push(`${file}: every line changed lately is over 300 characters (no plantable change)`); continue; }
    if (!tests.length) { notes.push(`${file}: no test mentions it`); continue; }
    const base = tests.map((t) => runTest(t)), broken = base.find((r) => !r.ok);
    if (broken) { notes.push(`${file}: ${broken.rel} fails before any change`); continue; }
    const cands = changed.flatMap((n) => mutantsOfLine(lines[n - 1], masked[n - 1]).map((m) => ({ ...m, line: n }))).sort((a, b) => rank(`${file}:${a.line}:${a.col}:${a.op}`).localeCompare(rank(`${file}:${b.line}:${b.col}:${b.op}`)));
    let here = 0, giants = 0; const fnAt = functionLocator(lines);
    for (const m of cands) {
      if (here >= perFile || tried >= maxMutants || Date.now() - t0 > wallMs) break;
      // the sixth real run chose a line inside the 3,000-line router of worker/src/index.js (a closure no test can import): the model read for 14 turns and never wrote the test
      const fn = fnAt(m.line); if (fn && fn.end - fn.start + 1 > maxFnLines) { giants++; continue; }
      const mutated = applyMutant(orig, m); if (!mutated || !parses(file, mutated)) continue;
      here++; tried++;
      let survived = false;
      try { writeFileSync(abs, mutated); survived = tests.every((t) => runTest(t).ok); } finally { writeFileSync(abs, orig); }
      say(`planted ${m.op} at ${file}:${m.line}: ${survived ? 'SURVIVED every test' : 'a test noticed'}`);
      if (survived) return { gap: { file, line: m.line, op: m.op, old: m.old, new: m.new, tests, importable }, tried, notes };
    }
    if (!here) notes.push(giants ? `${file}: the lines changed lately are inside a function longer than ${maxFnLines} lines (a router or a main: a closure there cannot be imported by a test)` : `${file}: no plantable change in the lines changed lately`);
  }
  return { gap: null, tried, notes };
}

// A test that fails for the one planted change and for nothing else is a weak test (the first test the bot got merged noticed 4 of the 14 changes that could be made to the lines it was about). So the gap
// is not one change but all that can be made nearby: the one the search found first, then the others in the same function (nearest first, at most `max` in all) that every test mentioning the file
// still passes with. A change an existing test already notices is not on the list: it is covered. -> { targets: [{ n, op, line, old, new }], tried }, the found change as number 1
export function findTargets({ repo, noweb, gap, max = 10, maxTried = 30, wallMs = 6 * 60000, say = () => {} }) {
  const { runTest } = makeHands({ repo, noweb });
  const abs = join(repo, gap.file), orig = readFileSync(abs, 'utf8'), lines = orig.split('\n'), masked = maskCode(orig).split('\n');
  const fn = functionAround(lines, gap.line);
  const lo = Math.max(1, fn ? fn.start : gap.line - 15, gap.line - 25), hi = Math.min(lines.length, fn ? fn.end : gap.line + 15, gap.line + 30);
  const cands = [];
  for (let n = lo; n <= hi; n++) { if (lines[n - 1].length > 300) continue; for (const m of mutantsOfLine(lines[n - 1], masked[n - 1])) cands.push({ ...m, line: n }); }
  cands.sort((a, b) => Math.abs(a.line - gap.line) - Math.abs(b.line - gap.line) || a.line - b.line || a.col - b.col || a.op.localeCompare(b.op));
  const targets = [{ n: 1, op: gap.op, line: gap.line, old: gap.old, new: gap.new }], t0 = Date.now(); let tried = 0;
  for (const m of cands) {
    if (targets.length >= max || tried >= maxTried || Date.now() - t0 > wallMs) break;
    if (m.line === gap.line && m.old === gap.old && m.new === gap.new) continue;   // the one found already
    const mutated = applyMutant(orig, m); if (!mutated || !parses(gap.file, mutated)) continue;
    tried++;
    let survived = false;
    try { writeFileSync(abs, mutated); survived = (gap.tests || []).every((t) => runTest(t).ok); } finally { writeFileSync(abs, orig); }
    if (survived) { targets.push({ n: targets.length + 1, op: m.op, line: m.line, old: m.old, new: m.new }); say(`also unnoticed: ${m.op} at ${gap.file}:${m.line}`); }
  }
  return { targets, tried };
}
