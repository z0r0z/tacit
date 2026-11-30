// Planting one of the search's changes in a file for a moment, naming a change in words, and finding the function a line is in. Shared by the search (mutants.mjs), by the model's check_mutants
// tool and its finish (engine.mjs) and by the gate (gates.mjs); it imports nothing from them.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The source with line m.line replaced by m.new (null when that line is not the text the change was made from: the file has moved on).
export function applyMutant(src, m) {
  const lines = String(src).split('\n');
  if (!m || !(m.line >= 1 && m.line <= lines.length) || lines[m.line - 1] !== m.old || typeof m.new !== 'string') return null;
  lines[m.line - 1] = m.new; return lines.join('\n');
}

// The function a line is in, as { name, start, end } (1-based, both included), or null: it starts at the nearest declaration at the start of a line above, and ends at the first closing bracket at the
// start of a line below that one.
const DECL = [/^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function\b|[A-Za-z_$][\w$]*\s*=>)/];
export function functionAround(lines, at) {
  let start = 0, name = '';
  for (let i = Math.min(at, lines.length) - 1; i >= 0; i--) { const m = DECL[0].exec(lines[i]) || DECL[1].exec(lines[i]); if (m) { start = i + 1; name = m[1]; break; } }
  if (!start) return null;
  const decl = lines[start - 1], balanced = (decl.match(/[{(\[]/g) || []).length <= (decl.match(/[})\]]/g) || []).length;   // `const f = (n) => n + 1;` is all on its line
  let end = balanced ? start : lines.length;
  if (!balanced) for (let i = start; i < lines.length; i++) if (/^[})\]]/.test(lines[i])) { end = i + 1; break; }
  return at >= start && at <= end ? { name, start, end } : null;
}

// A change in words for a list: the line, the few characters that differ, and the text around them (backticks out, so it can sit inside a code span).
export function describeChange(t) {
  const a = String(t.old), b = String(t.new);
  let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let ea = a.length, eb = b.length; while (ea > i && eb > i && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  while ((ea === i || eb === i) && i > 0) i--;   // an insertion or a deletion: show the character next to it too
  const q = (s) => s.replace(/`/g, "'");
  const from = Math.max(0, i - 40), to = Math.min(a.length, ea + 40);
  return `line ${t.line}: \`${q(a.slice(i, ea))}\` becomes \`${q(b.slice(i, eb))}\` in \`${from ? '… ' : ''}${q(a.slice(from, to).trim())}${to < a.length ? ' …' : ''}\``;
}

// Puts each of `targets` ({ n, line, old, new }) into `file` in turn, runs the test files `tests` against it (runTest(rel) -> { ok }), and puts the file back after each one and at the end, whatever
// happens. A change is KILLED when a test fails with it in. -> { checked: [{ n, killed, by }], timedOut } (a change not reached before `wallMs` ran out is not in `checked`)
export function killCheck({ repo, file, targets, tests, runTest, wallMs = 5 * 60000 }) {
  const abs = join(repo, file), orig = readFileSync(abs, 'utf8'), t0 = Date.now(), checked = []; let timedOut = false;
  try {
    for (const t of targets) {
      if (Date.now() - t0 > wallMs) { timedOut = true; break; }
      const mutated = applyMutant(orig, t);
      if (mutated == null) { checked.push({ n: t.n, killed: false, by: null, gone: true }); continue; }
      writeFileSync(abs, mutated);
      const by = tests.find((p) => !runTest(p).ok);
      checked.push({ n: t.n, killed: by !== undefined, by: by ?? null });
    }
  } finally { writeFileSync(abs, orig); }
  return { checked, timedOut };
}
