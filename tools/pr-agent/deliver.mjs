// Delivery: a DRAFT pull request for a change that passed every gate, and/or a report to the team's Discord channel (as tacit-bot, through the API) for anything: a PR, a
// suggestion that did not pass, or a note that nothing was found. Nothing here merges, approves or marks ready for review: a person does that.
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageChanged } from './stage.mjs';
import { describeChange } from './plant.mjs';
import { visionLine } from './vision.mjs';

// Text that came from a person or a model is shown as text: GitHub notifies whoever is @mentioned and links #123 to an issue, so neither survives into a PR body.
export const defang = (t, n = 2000) => String(t ?? '').replace(/\r/g, '').replace(/@(?=[A-Za-z0-9_-])/g, '@​').replace(/#(?=\d)/g, '#​').slice(0, n);
export const prTitle = (summary) => { const t = String(summary || '').replace(/\s+/g, ' ').replace(/^["'`]+|["'`]+$/g, '').replace(/^(SUGGEST|NOTHING):\s*/i, '').trim().slice(0, 72); return t.length >= 8 ? defang(t, 72) : 'small fix'; };
export const branchOf = (id) => `bot/${String(id).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'change'}`;

export function prBody({ task, result }) {
  const asked = task.kind === 'finding' ? `A reviewer's finding: ${defang(task.finding?.claim, 600)} (${defang(task.finding?.file, 120)}${task.finding?.line ? ':' + defang(task.finding.line, 12) : ''})`
    : task.kind === 'testgap' ? `An autonomous pass planted a one-line bug at ${defang(task.gap?.file, 120)}:${defang(task.gap?.line, 12)} (a change to \`${defang(String(task.gap?.new || '').trim(), 160)}\`) and found that every test that mentions the file still passes with it (${(task.gap?.tests || []).slice(0, 4).map((t) => defang(t, 100)).join(', ') || 'none found'}). This adds the test that was missing: it passes on the real code and fails with that bug.`
    : task.kind === 'touchup' ? 'An autonomous touch-up pass over recently changed files.' : `A request${task.source?.via ? ` from ${defang(task.source.via, 40)}` : ''}: ${defang(task.text, 800)}`;
  // a test-gap PR says which changes the test was made to fail for (all of them, bar the few the model named equivalent: the reviewer sees which and why)
  const targets = task.kind === 'testgap' && Array.isArray(task.gap?.targets) && task.gap.targets.length > 1 ? task.gap.targets.slice(0, 12) : null, eq = new Set(result.gap?.equivalent || task.gap?.equivalent || []);
  const planted = targets ? [`**Planted changes.** Each of these one-line changes passes every test that existed; this test fails for ${eq.size ? 'each of them but' : 'every one of them'}${eq.size ? ` ${eq.size} that the model says no input can tell apart from the real code${result.gap?.equivalentWhy ? ` (${defang(result.gap.equivalentWhy, 300)})` : ''}` : ''}:`, '',
    ...targets.map((t) => `- ${eq.has(t.n) ? '(said to be equivalent) ' : ''}${defang(`${t.n}. ${describeChange(t)}`, 320)}`), ''] : [];
  const rows = (result.gates || []).map((g) => `| ${g.gate} | ${g.ok ? 'pass' : '**no**'} | ${defang(g.note, 200).replace(/\|/g, '/')} |`).join('\n');
  return [`Opened by tacit-bot as a **draft**. A person must read this before anything is merged; nothing here merges itself.`, '',
    `**Asked for.** ${asked}`, '', ...(result.vision?.pictures ? [`**Screenshots.** ${defang(visionLine(result.vision), 200)}. What an image model wrote about them went to the coding agent as context and may be wrong: check the change against the screenshot itself in the Discord message.`, ''] : []),
    `**What changed.** ${defang(result.summary, 300)}`, '', ...(result.admin ? [`**Needs a maintainer.** ${defang(result.admin, 300)}`, ''] : []), ...planted, `Files: ${(result.files || []).map((f) => '`' + f + '`').join(', ')} (${result.lines} changed lines)`, '',
    '**Checks.** Every one of these passed, or this would have been a suggestion in Discord and not a pull request.', '', '| check | result | detail |', '|---|---|---|', rows, '',
    `**How it was made.** ${result.node?.model ? `Model \`${defang(result.node.model, 60)}\` on a community node${result.node.tier ? ` (${result.node.tier})` : ''}` : 'An open model'}; ${result.turns} turns, about ${result.tokens} tokens. The conversation is in the workflow run's artifacts.`, '',
    'The change was written by a small open model and has had only the checks above. Review it as you would an outside contribution.'].join('\n');
}

const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 << 20, ...opts });

// Commits the working tree to a new branch and opens a draft PR. dryRun: only says what it would do.
// `encoded` ({ title, body }, from netspek.mjs) replaces the plain title, body and commit line when the API wrote them in the team's pidgin.
export function deliverPr({ repo, task, result, remote = 'origin', baseBranch = 'main', gh = 'gh', dryRun = false, encoded = null }) {
  const branch = branchOf(task.id), title = encoded?.title || prTitle(result.summary), body = encoded?.body || prBody({ task, result });
  if (dryRun) return { dryRun: true, branch, title, body };
  const git = (...a) => sh('git', ['-C', repo, ...a]);
  // The push token (GH_TOKEN, set by the workflow) goes in as a one-shot header for the push alone: it is never written to .git/config, where a test the model wrote could read it.
  const tok = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const auth = tok ? ['-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${tok}`).toString('base64')}`] : [];
  const redact = (t) => { let x = String(t || ''); if (tok) x = x.split(tok).join('***').split(Buffer.from(`x-access-token:${tok}`).toString('base64')).join('***'); return x.trim().slice(0, 300); };
  // (the files are added by name, see stage.mjs: an exclude pathspec next to a .gitignore that names node_modules made `git add` exit 1 and the PR was never opened)
  const steps = [['checkout', () => git('checkout', '-q', '-b', branch)], ['add', () => { const s = stageChanged(git); return { status: s.ok ? 0 : 1, stderr: s.error }; }],
    ['commit', () => git('-c', 'user.name=tacit-bot', '-c', 'user.email=tacit-bot@users.noreply.github.com', 'commit', '-q', '-m', title)], ['push', () => git(...auth, 'push', '-q', remote, branch)]];
  for (const [label, run] of steps) { const r = run(); if (r.status !== 0) return { error: `git ${label} failed: ${redact(r.stderr)}`, branch }; }
  const dir = mkdtempSync(join(tmpdir(), 'prbody-')); const f = join(dir, 'body.md');
  try {
    writeFileSync(f, body);
    const mk = (labels) => sh(gh, ['pr', 'create', '--draft', '--base', baseBranch, '--head', branch, '--title', title, '--body-file', f, ...(labels ? ['--label', 'bot-pr'] : [])], { cwd: repo });
    let r = mk(true); if (r.status !== 0 && /label/i.test(r.stderr || '')) r = mk(false);   // the label may not exist yet
    if (r.status !== 0) return { error: `gh pr create failed: ${redact(r.stderr)}`, branch };
    return { url: (r.stdout || '').trim().split('\n').pop(), branch, title };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// What the Discord side is told (the API turns it into a message from tacit-bot): the outcome, a short text, which checks failed, and the PR address if there is one.
// What to say when a run ended with nothing and the model gave no words of its own: how it ended, in plain words (a run that used all its turns was still reading, not blocked by anything)
const endNote = (r) => (r.finish === 'turns' ? `Still reading the code at the ${r.turns ? `${r.turns}-turn` : 'turn'} limit, with no change settled yet: a hint at where to look would help.` : r.finish === 'stuck' ? 'Went round the same step again; it needs a different way in.' : '');
export function reportPayload({ task, result, prUrl }) {
  const failed = (result.gates || []).filter((g) => !g.ok).map((g) => `${g.gate}: ${defang(g.note, 120)}`);
  // every check passed but the draft PR could not be opened (a git or gh step failed): Discord is told that, as a suggestion with the reason, and never "Draft PR for review" with no link
  const notOpened = result.status === 'pr' && !prUrl && !!result.deliverError;
  if (notOpened) failed.push(`the draft PR could not be opened: ${defang(result.deliverError, 110)}`);
  return { id: String(task.id).slice(0, 40), kind: task.kind, status: notOpened ? 'suggestion' : result.status, title: defang(result.title || prTitle(result.summary), 90),
    ...(result.admin ? { admin: defang(result.admin, 300) } : {}), text: defang(result.summary || (result.status === 'nothing' ? endNote(result) : ''), 700), failedGates: failed.slice(0, 5), files: (result.files || []).slice(0, 6), lines: result.lines || 0,
    ...(task.kind === 'review' ? { target: task.target, label: defang(result.label, 80), findings: (result.findings || []).slice(0, 8).map((f) => ({ file: String(f.file).slice(0, 160), line: f.line, severity: f.severity, claim: defang(f.claim, 500), suggestion: f.suggestion ? { old: f.suggestion.old, new: f.suggestion.new } : undefined })) } : {}),
    prUrl: prUrl && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(prUrl) ? prUrl : undefined, turns: result.turns, model: result.node?.model || null,
    source: task.source?.ref ? String(task.source.ref).slice(0, 60) : undefined,
    ...(result.vision?.pictures ? { shots: defang(`${visionLine(result.vision)}${result.vision.excerpt ? `: "${result.vision.excerpt}"` : ''}`, 300) } : {}) };
}
// A post at the end of a run goes out after minutes of gates, over a connection that has sat idle, and can fail before it reaches the server ("fetch failed"): two local test runs on a loaded machine lost
// one that way. Both endpoints take a repeat (the API posts a report once per run id, the gateway pays an attempt once), so a thrown network error is tried again, twice, after a short wait. An answer,
// whatever its status, is not retried.
export async function withRetry(fn, { tries = 3, waitMs = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= tries) throw e; await sleep(waitMs * i); } }
}
export async function postReport({ api, secret, payload, fetchImpl = fetch, retry }) {
  const r = await withRetry(() => fetchImpl(`${String(api).replace(/\/+$/, '')}/pr-agent/report`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) }), retry);
  return { ok: r.ok, status: r.status };
}
