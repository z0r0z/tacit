#!/usr/bin/env node
// Measures what the code agent's review mode finds, on real bugs from this repository's history.
//
//   node tools/yardstick/review-bench.mjs split/dev.jsonl out/review-1.jsonl --repo /root/repo --wt /root/wt-rv \
//        --agent /root/review-agent/tools/pr-agent/pr-agent.mjs --noweb /root/review-agent/tools/noweb.cjs \
//        --chat-url http://127.0.0.1:8080/v1/chat/completions [--limit 20] [--max-lines 400] [--turns 30] [--wall-min 15] [--intro intro.json]
//   node tools/yardstick/review-bench.mjs split/dev.jsonl --repo DIR --precompute intro.json     only find the introducing commits (needs the FULL history: a blobless clone makes git blame fetch every old
//        version of a file from the network, which took more than ten minutes on one file), then run the reviews elsewhere with --intro
//
// The tasks are the validated fixes of the yardstick (a commit whose test fails on its parent and passes on it). For each fix the commit that INTRODUCED the bug is found the way
// bug-introducing commits are found in the literature (SZZ): the lines the fix removes or changes are blamed in the fix's parent, and the commit that owns most of them is it.
// The agent is then asked to review that commit exactly as /review would (a commit target: the diff, the code as the commit leaves it, read-only tools).
//   hit       a finding in the file the fix changed, within 3 lines of a line the fix touched (mapped back to the introducing commit's own line numbers)
//   fileHit   a finding anywhere in a file the fix changed
// Findings that are not hits may still be real problems; the benchmark cannot tell. They are listed so a person can read some. A fix that only ADDS lines (a missing guard) has no
// line to blame and is skipped, as is an introducing commit larger than --max-lines or touching more than 8 files (a review of that is a different task).
// Resumable: ids already in the output file are skipped. The model never sees the fix, the test or the history after the introducing commit.
import { spawnSync } from 'node:child_process';
import { readFileSync, appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const PRE = flag('--precompute', ''), INTRO = flag('--intro', '');
const [inFile, outFile] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const REPO = resolve(flag('--repo', '')), WT = resolve(flag('--wt', '')), AGENT = resolve(flag('--agent', '')), NOWEB = resolve(flag('--noweb', ''));
const CHAT = flag('--chat-url', ''), LIMIT = Number(flag('--limit', 20)), MAX_LINES = Number(flag('--max-lines', 400)), TURNS = flag('--turns', '30'), WALL = flag('--wall-min', '15');
const BASE_REF = flag('--base-ref', 'ys-main'), STYLE = flag('--review-style', 'explore');
if (!inFile || !flag('--repo') || (!PRE && (!outFile || !flag('--wt') || !flag('--agent') || !CHAT))) { console.error('usage: review-bench.mjs in.jsonl out.jsonl --repo DIR --wt DIR --agent pr-agent.mjs --noweb noweb.cjs --chat-url URL'); process.exit(2); }

const git = (...a) => spawnSync('git', ['-C', REPO, ...a], { encoding: 'utf8', maxBuffer: 256 << 20, timeout: 180000, killSignal: 'SIGKILL' });

// -> { sha, lines: [{ file, line }] } or { skip: reason }
export function introducer(c) {
  const count = new Map(), at = new Map(); const bugFiles = new Set();
  for (const f of c.src || c.scope || []) {   // validated.jsonl calls them src, the split files scope
    const d = git('diff', '-U0', '--no-color', c.parent, c.commit, '--', f).stdout;
    for (const m of d.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)) {
      const a = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]); if (n === 0) continue;   // pure insertion: nothing to blame
      const bl = git('blame', '--porcelain', '-L', `${a},${a + n - 1}`, c.parent, '--', f); if (bl.status !== 0) return { skip: 'git blame failed or timed out' };
      const b = bl.stdout.split('\n');
      const fileOf = new Map(); let cur = null, boundary = false;
      for (const l of b) {
        const h = l.match(/^([0-9a-f]{40}) (\d+) (\d+)/);
        if (h) { cur = { sha: h[1], orig: Number(h[2]) }; boundary = false; continue; }
        if (l.startsWith('boundary')) { boundary = true; continue; }
        if (l.startsWith('filename ') && cur) { fileOf.set(cur.sha, l.slice(9)); continue; }
        if (l.startsWith('\t') && cur && !boundary) {
          count.set(cur.sha, (count.get(cur.sha) || 0) + 1);
          at.set(cur.sha, [...(at.get(cur.sha) || []), { file: fileOf.get(cur.sha) || f, line: cur.orig }]);
        }
      }
    }
    bugFiles.add(f);
  }
  if (!count.size) return { skip: 'the fix only adds lines (nothing to blame)' };
  const sha = [...count.entries()].sort((x, y) => y[1] - x[1])[0][0];
  if (sha === c.commit) return { skip: 'blame points at the fix itself' };
  const ns = git('show', '--numstat', '--format=', sha).stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
  const lines = ns.reduce((n, x) => n + (Number(x[0]) || 0) + (Number(x[1]) || 0), 0);
  if (ns.length > 8) return { skip: `the introducing commit touches ${ns.length} files` };
  if (lines > MAX_LINES) return { skip: `the introducing commit changes ${lines} lines` };
  if (lines < 2) return { skip: 'the introducing commit changes almost nothing' };
  return { sha, diffLines: lines, files: ns.length, lines: at.get(sha), subject: git('log', '-1', '--format=%s', sha).stdout.trim() };
}

export function score(findings, bug) {
  const hit = findings.some((f) => bug.lines.some((b) => b.file === f.file && Math.abs(b.line - f.line) <= 3));
  const fileHit = findings.some((f) => bug.lines.some((b) => b.file === f.file));
  return { hit, fileHit };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rowsAll = readFileSync(inFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.kind === 'fix');
  if (PRE) {
    const all = {}; let usable = 0; for (const c of rowsAll) { const b = introducer(c); all[c.id] = b; if (!b.skip) usable++; console.log(`${c.id} ${b.skip ? 'skip: ' + b.skip : `<- ${b.sha.slice(0, 10)} (${b.diffLines} lines, ${b.files} files)`}`); }
    writeFileSync(resolve(PRE), JSON.stringify(all, null, 1)); console.log(`${rowsAll.length} fixes, ${usable} usable, written to ${PRE}`); process.exit(0);
  }
  const intro = INTRO ? JSON.parse(readFileSync(INTRO, 'utf8')) : null;
  const done = new Set(existsSync(outFile) ? readFileSync(outFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
  const rows = rowsAll;
  mkdirSync(dirname(resolve(outFile)), { recursive: true });
  if (!existsSync(WT)) { const r = spawnSync('git', ['-C', REPO, 'worktree', 'add', '-f', '--detach', WT, BASE_REF], { encoding: 'utf8' }); if (r.status !== 0) { console.error(r.stderr); process.exit(2); } }
  const picked = []; const skipped = {};
  for (const c of rows) {
    if (picked.length >= LIMIT) break;
    if (done.has(c.id)) continue;
    const b = intro ? (intro[c.id] || { skip: 'not in the intro file' }) : introducer(c); if (b.skip) { skipped[b.skip.replace(/\d+/g, 'N')] = (skipped[b.skip.replace(/\d+/g, 'N')] || 0) + 1; continue; }
    picked.push({ c, b });
  }
  console.log(`${rows.length} fixes; ${picked.length} usable this round (${done.size} already done); skipped: ${JSON.stringify(skipped)}`);
  let n = 0, hits = 0, fileHits = 0, errs = 0, total = 0;
  for (const { c, b } of picked) {
    n++; const out = join(dirname(resolve(outFile)), `review-${c.id}`); mkdirSync(out, { recursive: true });
    const task = join(out, 'task.json'); writeFileSync(task, JSON.stringify({ id: `v-${c.id}`, kind: 'review', target: { type: 'commit', value: b.sha } }));
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [AGENT, '--task', task, '--repo', WT, '--out', out, '--noweb', NOWEB, '--chat-url', CHAT, '--turns', TURNS, '--wall-min', WALL, '--deliver', 'none', '--base', BASE_REF, '--review-style', STYLE],
      { encoding: 'utf8', maxBuffer: 64 << 20, env: { ...process.env, PR_AGENT_RETRY_MS: '2000' } });
    let res = null; try { res = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8')); } catch {}
    const findings = (res?.findings || []).map((f) => ({ file: f.file, line: f.line, severity: f.severity, claim: String(f.claim).slice(0, 160), suggestion: !!f.suggestion }));
    const s = score(findings, b);
    const row = { id: c.id, fixSubject: c.subject, intro: b.sha.slice(0, 10), introSubject: b.subject, diffLines: b.diffLines, files: b.files, bugLines: b.lines.slice(0, 6), status: res?.status || 'error', finish: res?.finish, turns: res?.turns, wallMs: Date.now() - t0,
      nFindings: findings.length, ...s, findings, note: res?.note || res?.summary?.slice(0, 120) || r.stderr?.slice(-200) };
    appendFileSync(outFile, JSON.stringify(row) + '\n');
    if (row.status === 'error') errs++; total += findings.length; if (s.hit) hits++; if (s.fileHit) fileHits++;
    console.log(`${c.id} #${n}/${picked.length} ${s.hit ? 'HIT' : s.fileHit ? 'file' : 'miss'} | ${row.status} | ${findings.length} findings | ${row.turns} turns | ${Math.round(row.wallMs / 1000)} s | ${hits} hit, ${fileHits} file, ${errs} err`);
  }
  console.log(`done: ${n} reviews; ${hits} hit the bug (a finding within 3 lines of a line the fix touched), ${fileHits} found something in the right file, ${errs} errors; ${n ? (total / n).toFixed(1) : 0} findings per review`);
}
