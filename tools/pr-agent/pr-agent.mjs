#!/usr/bin/env node
// tacit-bot's code agent. One task in (a request from Discord, a reviewer's finding, or an autonomous touch-up pass), one outcome out:
//   pr          a small change that passed every gate: a DRAFT pull request (a person reviews and merges)
//   suggestion  something found, or a change that failed a gate: reported in Discord, never opened as a PR
//   nothing     nothing obvious to do
// The model is a community node's (through the help desk gateway's /agent/chat) or any OpenAI-compatible server; this program is the hands and the gates.
//
//   node tools/pr-agent/pr-agent.mjs --task task.json --out out/ --chat-url https://tacit-helpdesk.onrender.com/agent/chat --token-env AGENT_SECRET [--deliver none|pr|report|both]
//   node tools/pr-agent/pr-agent.mjs --auto-testgap --out out/ ...      the autonomous pass: plant bugs in the lines changed lately, find one that every test still passes with, and ask for the missing test
//                                                                       (the model's work is then checked by running it); when there is none, the touch-up pass below
//   node tools/pr-agent/pr-agent.mjs --auto-touchup --out out/ ...      pick the files changed in the last days and look for one obvious mistake
//   task.json: { "id": "r-1a2b3c", "kind": "request" | "finding" | "touchup" | "review", "target": { "type": "pr" | "commit" | "file", "value": "123" | "3f2a9c1" | "worker/src/x.js" } (review), "text": "…", "finding": { file, line, claim, old, new }, "files": [...], "source": { "via": "discord", "ref": "…" } }
//   --repo DIR (default .)  --base REV (default HEAD)  --build-cmd "npm run build && npm run build:verify"  --turns 40  --max-lines 150  --dry-run (no push, no PR, no post)
//   --report-api URL --report-secret-env NAME      where the Discord report goes (the API's /pr-agent/report)
// RUN IT ONLY IN A THROWAWAY CHECKOUT (a CI runner): the model's edits and the tests it runs execute there. It exits 0 for every outcome; look at out/result.json.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, runReview, NO_WRITE, NO_READ, isTestPath, insideRepo } from './engine.mjs';
import { checkPatch } from './gates.mjs';
import { findGap, findTargets } from './mutants.mjs';
import { deliverPr, postReport, reportPayload, prTitle, withRetry } from './deliver.mjs';
import { encodePrText } from './netspek.mjs';
import { cleanExtras } from './extras.mjs';
import { readScreenshots } from './vision.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const has = (n) => argv.includes(n);
const repo = resolve(flag('--repo', '.')), out = resolve(flag('--out', 'pr-agent-out'));
const noweb = resolve(flag('--noweb', join(HERE, '..', 'noweb.cjs')));
const dry = has('--dry-run'), deliver = flag('--deliver', 'none');
const say = (t) => console.error(`${new Date().toISOString().slice(11, 19)} ${t}`);
const git = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 });
// the commit the run starts from, as a hash: 'HEAD' would move when a review checks out a pull request, and the run must end where it began
const base = git('rev-parse', '--verify', '-q', flag('--base', 'HEAD')).stdout.trim() || flag('--base', 'HEAD');
const reset = (rev) => { git('checkout', '-q', '-f', '--detach', rev); git('clean', '-fdq', '-e', 'node_modules'); };

// the files changed lately that a bot may write and a person would read: what an autonomous pass looks at
export function recentFiles(days = 3, max = 8) {
  const r = git('log', `--since=${days} days ago`, '--no-merges', '--name-only', '--pretty=format:', '--', 'dapp', 'worker', 'worker-relay', 'server', 'helpdesk', 'tools');
  const count = new Map(); for (const f of (r.stdout || '').split('\n').filter(Boolean)) if (/\.(m?js|cjs)$/.test(f) && !isTestPath(f) && !NO_WRITE.test(f) && !NO_READ.test(f) && !/(^|\/)(vendor|generated)\//.test(f)) count.set(f, (count.get(f) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([f]) => f);
}

// What a review looks at: the code as the change leaves it checked out, and the diff of the change. A review only reads; nothing here runs the code under review.
// target: { type: 'pr' | 'commit' | 'file', value } -> { diff, files, label } or { error }. `base` is the commit the checkout started on (main).
const MAX_DIFF = 300000;
// a test-gap task's planted bug: one line of one file, replaced by another line
export const validGap = (g) => !!g && typeof g.file === 'string' && /^[\w][\w./@-]{0,159}$/.test(g.file) && !g.file.split('/').includes('..') && !NO_READ.test(g.file) && Number.isInteger(g.line) && g.line > 0
  && typeof g.old === 'string' && typeof g.new === 'string' && g.old !== g.new && g.old.length < 600 && g.new.length < 600
  && (g.targets === undefined || (Array.isArray(g.targets) && g.targets.length <= 12 && g.targets.every((t) => !!t && Number.isInteger(t.n) && t.n >= 1 && t.n <= 12 && Number.isInteger(t.line) && t.line > 0 && typeof t.op === 'string'
    && typeof t.old === 'string' && typeof t.new === 'string' && t.old !== t.new && t.old.length < 600 && t.new.length < 600)));
export const validTarget = (t) => !!t && ((t.type === 'pr' && /^\d{1,6}$/.test(String(t.value)))
  || (t.type === 'commit' && /^[0-9a-f]{7,40}$/i.test(String(t.value)))
  || (t.type === 'file' && /^[\w][\w./@-]{0,159}$/.test(String(t.value)) && !String(t.value).split('/').includes('..') && !NO_READ.test(String(t.value))));
export function prepareTarget({ repo, target, base = 'HEAD', context = 3 }) {
  const g = (...a) => spawnSync('git', ['-C', repo, ...a], { encoding: 'utf8', maxBuffer: 128 << 20 });
  if (!validTarget(target)) return { error: 'the review target is not a pull request number, a commit hash or a file path' };
  const cut = (d) => (d.length > MAX_DIFF ? `${d.slice(0, MAX_DIFF)}\n[the rest of the diff is cut: it is longer than ${MAX_DIFF} characters]` : d);
  const names = (...a) => g('diff', '--name-only', ...a).stdout.split('\n').filter(Boolean);
  if (target.type === 'file') {
    const abs = join(repo, target.value);
    let ok = false; try { ok = insideRepo(repo, abs) && readFileSync(abs).length < 400000; } catch {}
    return ok ? { diff: '', files: [target.value], label: `file ${target.value}` } : { error: `${target.value} is not a readable file in the repository` };
  }
  if (target.type === 'pr') {
    const ref = `refs/review/pr-${Number(target.value)}`;
    let r = g('fetch', '-q', '--no-tags', '--depth=200', 'origin', `+pull/${Number(target.value)}/head:${ref}`);
    if (r.status !== 0) return { error: `pull request #${Number(target.value)} could not be fetched` };
    let mb = g('merge-base', base, ref); if (mb.status !== 0) { g('fetch', '-q', '--no-tags', '--deepen=1000', 'origin', `${base}`); g('fetch', '-q', '--no-tags', '--deepen=1000', 'origin', `+pull/${Number(target.value)}/head:${ref}`); mb = g('merge-base', base, ref); }
    if (mb.status !== 0) return { error: `could not find where pull request #${Number(target.value)} branched from main` };
    const from = mb.stdout.trim(), diff = g('diff', '--no-color', `--unified=${context}`, from, ref).stdout;
    if (!diff.trim()) return { error: `pull request #${Number(target.value)} changes nothing against main` };
    g('checkout', '-q', '-f', '--detach', ref);
    return { diff: cut(diff), files: names(from, ref), label: `pull request #${Number(target.value)}` };
  }
  let rev = g('rev-parse', '--verify', '-q', `${target.value}^{commit}`);
  if (rev.status !== 0) { g('fetch', '-q', '--no-tags', '--depth=2', 'origin', target.value); rev = g('rev-parse', '--verify', '-q', 'FETCH_HEAD^{commit}'); }
  if (rev.status !== 0) return { error: `commit ${target.value} was not found` };
  const sha = rev.stdout.trim(); const hasParent = g('rev-parse', '--verify', '-q', `${sha}^`).status === 0;
  const diff = hasParent ? g('diff', '--no-color', `--unified=${context}`, `${sha}^`, sha).stdout : g('show', '--no-color', '--format=', `--unified=${context}`, sha).stdout;
  if (!diff.trim()) return { error: `commit ${sha.slice(0, 10)} changes no files` };
  g('checkout', '-q', '-f', '--detach', sha);
  return { diff: cut(diff), files: hasParent ? names(`${sha}^`, sha) : names('--root', sha), label: `commit ${sha.slice(0, 10)}` };
}

// A review's outcome: its findings if it made any (even if it ran out of room after them), "nothing" when it finished with none, an error when it stopped without either.
export function decideReview(agent) {
  if (agent.findings?.length) return { status: 'review', note: agent.finish === 'finish' ? undefined : 'the review ran out of room: these are the findings it made before that' };
  if (agent.finish === 'finish') return { status: 'nothing' };
  return { status: 'error', note: agent.finish === 'error' ? agent.error : `the review ended (${agent.finish}) before it reported anything` };
}

export function decide(agent, check) {
  const sum = (agent.summary || '').trim();
  if (check && check.gates?.[0]?.gate === 'has a change' && !check.files?.length) check = null;
  // a run that was cut off (the gateway went away for good) after it had already edited is still judged by the gates: a patch that passes every one is as reviewable as any other
  if (agent.finish === 'error' && !check) return { status: 'error', note: agent.error };
  if (agent.finish === 'stuck' && !check) return { status: 'nothing', note: 'the model kept repeating the same call and was stopped' };
  if (check) return check.ok ? { status: 'pr' } : { status: 'suggestion', note: 'a change was written but did not pass every check' };
  if (!sum || /^NOTHING\b/i.test(sum)) return { status: 'nothing' };
  if (/^SUGGEST:/i.test(sum) || sum.length >= 15) return { status: 'suggestion', note: 'no change was made' };
  return { status: 'nothing' };
}

async function main() {
  mkdirSync(out, { recursive: true });
  let task;
  if (has('--auto-testgap')) task = { id: `g-${Date.now().toString(36)}`, kind: 'testgap', source: { via: 'autonomous pass' } };   // the gap itself is looked for after the gateway check: no time is spent when nothing can answer
  else if (has('--auto-touchup')) { const files = recentFiles(Number(flag('--days', 3))); task = { id: `t-${Date.now().toString(36)}`, kind: 'touchup', files, source: { via: 'autonomous pass' } }; if (!files.length) { writeFileSync(join(out, 'result.json'), JSON.stringify({ id: task.id, kind: 'touchup', status: 'nothing', summary: 'NOTHING: no recently changed files', gates: [] }, null, 1)); say('no recently changed files'); return; } }
  else { try { task = JSON.parse(readFileSync(flag('--task', 'task.json'), 'utf8')); } catch (e) { console.error(`cannot read the task: ${e.message}`); process.exit(2); } }
  if (!task || !/^[A-Za-z0-9-]{3,40}$/.test(task.id || '') || !['request', 'finding', 'touchup', 'review', 'testgap'].includes(task.kind)) { console.error('task needs an id (3-40 letters, digits, dashes) and a kind: request, finding, touchup, review or testgap'); process.exit(2); }
  task = cleanExtras(task);   // (what a request carries besides its text, the messages around it and its pictures, is cut down to the shape and size the prompt and the picture reader take)
  if (task.kind === 'review' && !validTarget(task.target)) { console.error('a review needs a target: { type: pr | commit | file, value }'); process.exit(2); }
  if (task.kind === 'request' && !String(task.text || '').trim()) { console.error('a request needs text'); process.exit(2); }
  if (task.kind === 'testgap' && task.gap ? !validGap(task.gap) : task.kind === 'testgap' && !has('--auto-testgap')) { console.error('a test-gap task needs a gap: { file, line, old, new } (or run it with --auto-testgap)'); process.exit(2); }
  const chatUrl = flag('--chat-url', process.env.PR_AGENT_CHAT_URL || ''); if (!chatUrl) { console.error('give --chat-url (the gateway /agent/chat, or any OpenAI-compatible chat-completions URL)'); process.exit(2); }
  const token = process.env[flag('--token-env', 'AGENT_SECRET')] || '';
  const result = { id: task.id, kind: task.kind, status: 'error', summary: '', gates: [], files: [], lines: 0, turns: 0, tokens: 0 };
  const finishUp = async () => {
    writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 1));
    let prUrl;
    if (!dry && (deliver === 'pr' || deliver === 'both') && result.status === 'pr') {
      // the PR's title, body and commit line are written in the team's pidgin by the API (it holds the translator); plain when it cannot
      const plain = deliverPr({ repo, task, result, dryRun: true }), apiBase = flag('--report-api', process.env.PR_AGENT_REPORT_API || ''), apiSecret = process.env[flag('--report-secret-env', 'NUDGER_SECRET')] || '';
      const encoded = await encodePrText({ api: apiBase, secret: apiSecret, title: plain.title, body: plain.body }); say(`pull request text: ${encoded ? 'written in netspek' : 'plain'}`);
      const d = deliverPr({ repo, task, result, encoded }); if (d.error) { result.deliverError = d.error; say(d.error); } else { prUrl = d.url; result.prUrl = prUrl; say(`draft PR: ${prUrl}`); } writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 1)); }
    if (dry && result.status === 'pr') { const d = deliverPr({ repo, task, result, dryRun: true }); writeFileSync(join(out, 'pr-body.md'), `# ${d.title}\nbranch: ${d.branch}\n\n${d.body}\n`); }
    if (deliver === 'report' || deliver === 'both') {
      const api = flag('--report-api', process.env.PR_AGENT_REPORT_API || ''), secret = process.env[flag('--report-secret-env', 'NUDGER_SECRET')] || '';
      const payload = reportPayload({ task, result, prUrl });
      if (dry || !api || !secret) { writeFileSync(join(out, 'report.json'), JSON.stringify(payload, null, 1)); say(dry ? 'dry run: report written, not sent' : 'no report API or secret: report written, not sent'); }
      else { try { const r = await postReport({ api, secret, payload }); say(`report ${r.ok ? 'sent' : 'REFUSED'} (${r.status})`); result.reported = r.ok; } catch (e) { say(`report failed: ${e.message}`); } writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 1)); }
    }
    // tell the gateway how the attempt ended: the machines that served its turns are paid by that. Not on a dry run, and not when nothing was served (the gateway was unavailable).
    // (a review that reported findings pays as a suggestion: the gateway knows no other kind of report)
    const paid = result.status === 'review' ? 'suggestion' : result.status;
    if (!dry && /\/agent\/chat$/.test(chatUrl) && token && ['pr', 'suggestion', 'nothing'].includes(paid)) {
      try { const r = await withRetry(() => fetch(chatUrl.replace(/\/chat$/, '/outcome'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ attempt: task.id, status: paid }), signal: AbortSignal.timeout(20000) })); say(`outcome reported (${r.status})`); }
      catch (e) { say(`outcome not reported: ${e.message}`); }
    }
    if (!has('--keep')) reset(base);
    console.log(JSON.stringify({ id: result.id, status: result.status, title: result.title, prUrl: result.prUrl }));
  };

  // is any node able to take a turn? (the gateway says; any other endpoint is assumed up) -- do not start, and do not burn a run, when nothing can answer
  if (/\/agent\/chat$/.test(chatUrl) && !has('--no-status-check')) {
    try { const r = await fetch(chatUrl.replace(/\/chat$/, '/status'), { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(20000) });
      const j = await r.json().catch(() => ({})); if (!r.ok || !(j.nodes > 0)) { Object.assign(result, { status: 'unavailable', summary: r.ok ? 'no community node can take an agent turn right now' : `the model gateway answered ${r.status}` }); say(result.summary); return finishUp(); } }
    catch (e) { Object.assign(result, { status: 'unavailable', summary: `the model gateway is unreachable: ${e.message}` }); say(result.summary); return finishUp(); }
  }
  reset(base);
  say(`task ${task.id} (${task.kind}) on ${git('rev-parse', '--short', 'HEAD').stdout.trim()}`);
  if (task.images?.length) {   // (cleanExtras left pictures on a request only)
    // the pictures that came with the report (a ✅ on it read them from the channel) are read by an image model before the run, and the run is told what they say (and how many it could not see)
    const v = await readScreenshots({ task, chatUrl, token, say });
    task = { ...task, screenshots: v.screenshots, unread: v.unread };
    result.vision = { pictures: task.images.length, read: v.screenshots.length, why: v.why, ...(v.screenshots.length ? { excerpt: v.screenshots[0].text.replace(/\s+/g, ' ').slice(0, 200) } : {}) };
  }
  if (task.kind === 'testgap' && !task.gap) {
    // look for a bug the tests do not notice (no model is asked anything here); when there is none, fall back to the touch-up pass
    const days = Number(flag('--gap-days', 3));
    const found = findGap({ repo, noweb, files: recentFiles(days, 12), days, maxMutants: Number(flag('--gap-mutants', 8)), wallMs: Number(flag('--gap-wall-min', 12)) * 60000, say });
    for (const n of found.notes) say(n);
    result.search = { tried: found.tried, importable: found.gap ? !!found.gap.importable : null, notes: found.notes.slice(0, 8) };   // (kept in the result: the run log is hard to get at, and a pass that found nothing should say why)
    if (found.gap) {
      say(`a test gap: ${found.gap.file}:${found.gap.line} (${found.gap.op}): every test that mentions the file still passes with that bug planted`);
      // not that one change alone: every change nearby that no test notices, and the test has to fail for all of them
      const tg = findTargets({ repo, noweb, gap: found.gap, max: Number(flag('--gap-targets', 10)), wallMs: Number(flag('--gap-target-wall-min', 6)) * 60000, say });
      found.gap.targets = tg.targets; Object.assign(result.search, { targets: tg.targets.length, targetsTried: tg.tried });
      say(`${tg.targets.length} change(s) in all that no test notices (${tg.tried} more tried): the test has to fail for every one`);
      task = { ...task, gap: found.gap, files: [found.gap.file] };
    }
    else {
      const files = recentFiles(days);
      say(`no test gap found (${found.tried} planted); ${files.length ? 'falling back to the touch-up pass' : 'nothing was changed lately'}`);
      if (!files.length) { Object.assign(result, { status: 'nothing', summary: 'NOTHING: no test gap and no recently changed files' }); return finishUp(); }
      task = { id: `t-${task.id.slice(2)}`, kind: 'touchup', files, source: task.source }; result.id = task.id; result.kind = 'touchup';
    }
  }
  if (task.kind === 'review') {
    // inline (the default): the diff, numbered, is in the prompt and the model records findings without reading code; explore: it reads and searches freely. Measured on real bug-introducing commits: see the README.
    const style = flag('--review-style', 'inline') === 'explore' ? 'explore' : 'inline';
    const prep = prepareTarget({ repo, target: task.target, base, context: style === 'inline' ? 12 : 3 });
    if (prep.error) { Object.assign(result, { status: 'error', summary: prep.error, target: task.target }); say(prep.error); return finishUp(); }
    task = { ...task, diff: prep.diff, files: prep.files };
    const agent = await runReview({ repo, noweb, style, task, model: { url: chatUrl, token, retryMs: Number(process.env.PR_AGENT_RETRY_MS) || undefined }, limits: { turns: Number(flag('--turns', 40)), wallMs: Number(flag('--wall-min', 25)) * 60000 }, say });
    writeFileSync(join(out, 'transcript.json'), JSON.stringify(agent.log, null, 1));
    const d = decideReview(agent);
    Object.assign(result, { status: d.status, note: d.note, summary: agent.summary || (d.status === 'error' ? d.note : ''), title: `${prep.label}: ${agent.findings.length} finding${agent.findings.length === 1 ? '' : 's'}`, target: task.target, label: prep.label, findings: agent.findings,
      files: prep.files, turns: agent.turns, tokens: agent.tokens, calls: agent.calls, finish: agent.finish, repeats: agent.repeats, toolErrors: agent.toolErrors, compactions: agent.compactions, cutOff: agent.cutOff, badCalls: agent.badCalls, node: agent.node, wallMs: agent.wallMs, passes: agent.passes, skippedPasses: agent.skippedPasses, ...(agent.error ? { error: agent.error } : {}) });
    say(`${d.status}${d.note ? ` (${d.note})` : ''}: ${agent.findings.length} findings`);
    return finishUp();
  }
  const agent = await runAgent({ repo, noweb, task, model: { url: chatUrl, token, retryMs: Number(process.env.PR_AGENT_RETRY_MS) || undefined }, limits: { turns: Number(flag('--turns', 40)), wallMs: Number(flag('--wall-min', 25)) * 60000 }, say });
  writeFileSync(join(out, 'transcript.json'), JSON.stringify(agent.log, null, 1));
  if (task.kind === 'testgap' && task.gap) task.gap.equivalent = agent.equivalent || [];   // (the numbers of listed changes the model says no input can tell apart: the gate allows a few and the PR says which)
  const check = checkPatch({ repo, noweb, buildCmd: flag('--build-cmd', ''), limits: { maxLines: Number(flag('--max-lines', 150)), maxFiles: Number(flag('--max-files', 5)), maxTestLines: Number(flag('--max-test-lines', 300)), maxTestFiles: Number(flag('--max-test-files', 3)), requireFailBefore: !has('--allow-weak-test') }, say, mutant: task.kind === 'testgap' ? task.gap : null });
  if (check.patch) writeFileSync(join(out, 'patch.diff'), check.patch);
  const d = decide(agent, check);
  Object.assign(result, { status: d.status, note: d.note, summary: agent.summary || (d.status === 'error' ? agent.error : ''), ...(agent.admin ? { admin: agent.admin } : {}), title: prTitle(agent.summary), gates: check.gates, files: check.files, lines: check.lines, weakTest: check.weakTest,
    turns: agent.turns, tokens: agent.tokens, calls: agent.calls, finish: agent.finish, repeats: agent.repeats, toolErrors: agent.toolErrors, compactions: agent.compactions, cutOff: agent.cutOff, badCalls: agent.badCalls, node: agent.node, wallMs: agent.wallMs,
    ...(agent.error ? { error: agent.error } : {}), ...(task.kind === 'testgap' ? { gap: { file: task.gap.file, line: task.gap.line, op: task.gap.op, tests: (task.gap.tests || []).slice(0, 4), targets: (task.gap.targets || []).map(({ n, op, line }) => ({ n, op, line })), equivalent: task.gap.equivalent || [], ...(agent.equivalentWhy ? { equivalentWhy: agent.equivalentWhy } : {}) } } : {}) });   // (the reason a run ended in error was thrown away: a run that had written a change could not say why it stopped)
  say(`${d.status}${d.note ? ` (${d.note})` : ''}: ${result.summary.slice(0, 100)}`);
  await finishUp();
}
if (import.meta.url === `file://${process.argv[1]}`) await main();
