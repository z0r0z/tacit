// tacit-bot's code agent, Discord side, on the REAL worker over an in-memory store (Discord's and GitHub's APIs are the only things stood in):
//   /pr-agent/report: only with the secret; one message per report (a retry posts nothing twice); no pings, no links but a GitHub PR address, buttons that label it; a touch-up pass
//     that found nothing says nothing.
//   /improve and the "Prepare a PR" message command: only for the people the maintainers allowed, capped per day, text cleaned, one GitHub workflow_dispatch each, and an honest
//     answer when GitHub says no.
//   the "Prepare a fix" button: only when switched on, only in the review channel, once per finding.
//   /review: the same allowlist and cap; a pull request, a commit or a file (nothing else); a review report lists its findings, drops any that name no readable file, and puts a Fix button under
//     the first few, each once, each carrying its finding (and suggested replacement, code kept as it is) into the fix run.
// Run: `node tests/pr-agent-api.test.mjs`
import { generateKeyPairSync, sign } from 'node:crypto';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';
import { parseReport, renderReport, cleanText, parseTarget, parseReport as pr, looksLikeSecurity, BUG_REPLIES, cleanAround } from '../worker/src/pr-agent.js';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };

globalThis.caches = createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const driver = createMemDriver(); const env = buildEnv(driver);
env.DISCORD_PUBLIC_KEY = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const server = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

const SECRET = 's'.repeat(40), CH = '323456789012345678', OTHER = '423456789012345678', ASKER = '523456789012345678', STRANGER = '623456789012345678';
const post = (path, body, secret = SECRET) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const get = (path, secret = SECRET) => fetch(`${base}${path}`, { headers: secret ? { Authorization: `Bearer ${secret}` } : {} });
const interact = (payload) => { const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  return fetch(`${base}/discord/interaction`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex'), 'X-Signature-Timestamp': ts }, body }).then((r) => r.json()); };
const slash = (text, user = ASKER, extra = {}) => interact({ type: 2, id: '777', channel_id: OTHER, member: { user: { id: user, username: 'u' }, roles: [] }, data: { name: 'improve', type: 1, options: text === undefined ? [] : [{ name: 'text', type: 3, value: text }] }, ...extra });
const msgCmd = (content, user = ASKER) => interact({ type: 2, id: '778', channel_id: OTHER, member: { user: { id: user, username: 'u' }, roles: [] }, data: { name: 'Prepare a PR', type: 3, target_id: '999', resolved: { messages: { 999: { id: '999', content } } } } });
const click = (custom_id, { channel = CH, user = ASKER, message } = {}) => interact({ type: 3, channel_id: channel, member: { user: { id: user, username: 'u', global_name: 'U' }, roles: [] }, data: { component_type: 2, custom_id }, message });

const realFetch = globalThis.fetch; const sent = [], gh = [], edits = [], messages = new Map(); let nextId = 1, ghStatus = 204, discordEdit = 200, discordRead = 200;   // sent: what was posted; edits: every read or edit of a posted message; messages: what Discord holds
globalThis.fetch = (url, init) => {
  const u = String(url);
  if (u.startsWith('https://discord.com/')) {
    const m = /\/messages\/(\d+)$/.exec(u), res = (o, status = 200) => Promise.resolve(new Response(JSON.stringify(o), { status }));
    if (m) {   // a posted message is read (GET) or edited (PATCH)
      const have = messages.get(m[1]), body = init.body ? JSON.parse(init.body) : undefined; edits.push({ url: u, method: init.method, body });
      if (!have) return res({ message: 'Unknown Message' }, 404);
      if (init.method === 'GET' && discordRead !== 200) return res({ message: 'refused' }, discordRead);
      if (init.method === 'GET') return res({ id: m[1], content: have.content, ...(have.author ? { author: have.author, type: have.type ?? 0, ...(have.replyTo ? { message_reference: { message_id: have.replyTo } } : {}) } : {}) });
      if (discordEdit !== 200) return res({ message: 'refused' }, discordEdit);
      have.content = body.content; return res({ id: m[1], content: have.content });
    }
    const body = JSON.parse(init.body), id = `9${String(nextId++).padStart(17, '0')}`; sent.push({ url: u, body }); messages.set(id, { content: body.content });
    return res({ id });
  }
  if (u.startsWith('https://api.github.com/')) { gh.push({ url: u, init, body: JSON.parse(init.body) }); return Promise.resolve(new Response(ghStatus === 204 ? null : '{}', { status: ghStatus })); }
  return realFetch(url, init);
};

const rep = (o = {}) => ({ id: 'r-abc123', kind: 'request', status: 'pr', title: 'add returns the sum of its arguments', text: 'add returns the sum', failedGates: [], files: ['src/add.mjs', 'tests/add-new.test.mjs'], lines: 5, prUrl: 'https://github.com/z0r0z/tacit/pull/4242', turns: 9, model: 'qwen3.6-35b-a3b-q4', source: 'discord', ...o });

// ---- the pure parts
ok('a request\'s text loses links and invites, cannot name anyone, and keeps its lines', cleanText('fix it https://evil.example/x and discord.gg/abc @everyone\n\n\n\nsecond `line`') === "fix it [link] and [link] @​everyone\n\nsecond 'line'");
ok('a report is refused for a bad id, kind or status', [parseReport(null), parseReport({ ...rep(), id: 'x' }), parseReport({ ...rep(), kind: 'rm' }), parseReport({ ...rep(), status: 'merged' }), parseReport([])].every((r) => r.error));
ok('a PR address that is not a GitHub pull request is dropped, and odd numbers fall back', pr(rep({ prUrl: 'https://evil.example/pull/1' })).report.prUrl === '' && pr(rep({ lines: -4, turns: 'x' })).report.lines === 0 && pr(rep()).report.prUrl === 'https://github.com/z0r0z/tacit/pull/4242');
{ const withShots = renderReport(parseReport(rep({ shots: '1 of 2 read by an image model (HTTP 404): "Failed in red" see https://evil.example @everyone' })).report, 'n261128-21'), none = renderReport(parseReport(rep()).report, 'n261128-22');
  ok('a report that read screenshots shows one line about them, cleaned (no link, nobody named), and one that read none shows no such line', /\nScreenshots: 1 of 2 read by an image model \(HTTP 404\): "Failed in red" see \[link\] @\u200beveryone\n/.test(withShots.content) && !/Screenshots:/.test(none.content)
    && !/evil\.example/.test(withShots.content) && parseReport(rep({ shots: 'x'.repeat(900) })).report.shots.length <= 300 && parseReport(rep()).report.shots === '', withShots.content); }
{ const m = renderReport(parseReport(rep()).report, 'n261128-20'); ok('a PR message shows the PR, the files and who made it, pings nobody, shows no previews, and has the three labels', m.content.includes('https://github.com/z0r0z/tacit/pull/4242') && m.content.includes('src/add.mjs') && m.content.includes('qwen3.6-35b-a3b-q4') && m.allowed_mentions.parse.length === 0 && m.flags === 4100 && m.components[0].components.map((b) => b.custom_id).join() === 'nudge:useful:n261128-20,nudge:noise:n261128-20,nudge:known:n261128-20'); }

// ---- the report route
ok('without NUDGER_SECRET configured the report route refuses', (await post('/pr-agent/report', rep())).status === 500);
env.NUDGER_SECRET = SECRET;
ok('no token and a wrong token are refused', (await post('/pr-agent/report', rep(), null)).status === 401 && (await post('/pr-agent/report', rep(), 'w'.repeat(40))).status === 401);
ok('a malformed report is refused (400)', (await post('/pr-agent/report', { ...rep(), status: 'merged' })).status === 400 && (await post('/pr-agent/report', 'not json')).status === 400);
ok('with the secret but no channel configured it is refused and posts nothing', (await post('/pr-agent/report', rep())).status === 500 && sent.length === 0);
env.NUDGER_CHANNEL_ID = CH; env.DISCORD_BOT_TOKEN = 'bot-token';
const r1 = await (await post('/pr-agent/report', rep())).json();
ok('a PR report is posted as one message in the review channel', r1.ok && /^n\d{6}-20$/.test(r1.id) && sent.length === 1 && sent[0].url.endsWith(`/channels/${CH}/messages`), r1);
const again = await (await post('/pr-agent/report', rep())).json();
ok('the same report sent again posts nothing twice', again.duplicate === true && again.id === r1.id && sent.length === 1);
const r2 = await (await post('/pr-agent/report', rep({ id: 'r-def456', status: 'suggestion', prUrl: '', title: 'trim the name', text: 'greet should trim @everyone see https://evil.example/a', failedGates: ['new tests fail without the fix: no test was added for the change'], files: ['src/greet.mjs'] }))).json();
const sug = sent[1].body;
ok('a suggestion says it is not a PR and why it was held back, with no link and no ping', r2.ok && sug.content.includes('not a PR') && sug.content.includes('Before this can be a PR') && !sug.content.includes('evil.example') && sug.content.includes('[link]') && sug.content.includes('@​everyone') && sug.allowed_mentions.parse.length === 0);
const none = await (await post('/pr-agent/report', rep({ id: 'r-nada01', status: 'nothing', text: 'NOTHING: could not find where' }))).json();
ok('a request that found nothing still gets an answer, without the labels', none.ok && sent[2].body.content.includes('Nothing to change') && sent[2].body.components.length === 0);
const before = sent.length;
const quiet = [await (await post('/pr-agent/report', rep({ id: 't-quiet01', kind: 'touchup', status: 'nothing' }))).json(), await (await post('/pr-agent/report', rep({ id: 't-quiet02', kind: 'touchup', status: 'unavailable' }))).json()];
ok('an autonomous pass that found nothing, or could not run, says nothing in the channel', quiet.every((q) => q.skipped) && sent.length === before);
const t1 = await (await post('/pr-agent/report', rep({ id: 't-found01', kind: 'touchup', title: 'fix a missing await', files: ['dapp/x.js'] }))).json();
ok('but one that opened a PR is posted', t1.ok && sent.length === before + 1);

// ---- a click labels it, and the labels report counts the bot apart
const label = await click(`nudge:useful:${r1.id}`, { user: ASKER });
ok('a click on the report\'s Useful button labels it (the same buttons as a finding)', label.type === 7 && /marked useful/.test(label.data.content), label);
const labels = await (await get('/nudger/labels?since=2026-11-01')).json();
ok('the labels report lists the bot\'s reports, marked as the bot\'s, with its own totals', labels.findings.some((f) => f.id === r1.id && f.agent === true && f.label === 'useful' && f.pr === 'https://github.com/z0r0z/tacit/pull/4242') && labels.agent.posted >= 3 && labels.agent.useful === 1, labels.agent);

// ---- /improve and the message command
ok('with nobody allowed the commands say they are not enabled and call nothing', /not enabled/.test((await slash('make the swap button blue please')).data.content) && gh.length === 0);
env.IMPROVE_USER_IDS = `${ASKER}, 999999999999999999`; env.GITHUB_DISPATCH_TOKEN = 'ghs_' + 'x'.repeat(30);
ok('someone who is not allowed is refused, and nothing is called', /Only the people/.test((await slash('make the swap button blue please', STRANGER)).data.content) && gh.length === 0);
ok('an allowed person with a request that is too short is told so', /dozen characters/.test((await slash('fix it')).data.content) && gh.length === 0);
const q = await slash('Make the swap page say "fee" in the button, see https://evil.example/x and @everyone');
ok('an allowed request starts ONE workflow run, and the answer is private to the asker', /Queued as `r-/.test(q.data.content) && q.data.flags === 64 && gh.length === 1);
const call = gh[0], task = JSON.parse(call.body.inputs.task);
ok('the call goes to the repo\'s workflow with the least-privilege token and nothing else in it', call.url === 'https://api.github.com/repos/z0r0z/tacit/actions/workflows/pr-agent.yml/dispatches' && call.init.headers.Authorization === `Bearer ${env.GITHUB_DISPATCH_TOKEN}` && call.body.ref === 'main' && Object.keys(call.body.inputs).join() === 'task');
ok('the task carries the cleaned text: no link, no way to name anyone, and where it came from', task.kind === 'request' && /^r-[a-z0-9]{6}$/.test(task.id) && !task.text.includes('evil.example') && task.text.includes('[link]') && task.text.includes('@​everyone') && task.source.via === 'discord' && task.source.ref === `${OTHER}:777`, task);
const mc = await msgCmd('The relay fee label on /swap/ still says "gas" after the change; it should say "network fee".');
ok('the "Prepare a PR" message command takes the text of the message it was used on', /Queued as/.test(mc.data.content) && JSON.parse(gh[1].body.inputs.task).text.includes('network fee') && JSON.parse(gh[1].body.inputs.task).source.ref === `${OTHER}:999`);
env.IMPROVE_MAX_DAY = '3'; await slash('Rename the confusing button on the pay page to say Send');
ok('a day\'s total is capped: the fourth ask is refused and calls nothing', /limit/.test((await slash('One more small copy change on the bridge page')).data.content) && gh.length === 3);
delete env.IMPROVE_MAX_DAY;
ok('a person with an allowed ROLE may ask even when not on the list', (() => { env.IMPROVE_ROLE_IDS = '888888888888888888'; return true; })() && /Queued as/.test((await interact({ type: 2, id: '1', channel_id: OTHER, member: { user: { id: STRANGER, username: 's' }, roles: ['888888888888888888'] }, data: { name: 'improve', type: 1, options: [{ name: 'text', type: 3, value: 'Fix the typo in the farm page heading' }] } })).data.content));
delete env.IMPROVE_ROLE_IDS;
ghStatus = 403;
const refused = await slash('Fix the typo in the pool page footer text');
ok('when GitHub refuses the run the asker is told so, plainly', /could not start/.test(refused.data.content) && /403/.test(refused.data.content), refused);
ghStatus = 204; delete env.GITHUB_DISPATCH_TOKEN;
ok('with no GitHub token configured the asker is told it cannot start', /could not start/.test((await slash('Fix the typo in the pool page footer text again')).data.content));
env.GITHUB_DISPATCH_TOKEN = 'ghs_' + 'x'.repeat(30);
// a request that could not be started gives its place in the day's count back (found by the code agent's own autonomous pass: the count was taken first, so a failing dispatch used up the day)
{ const capNow = async () => Number(await env.REGISTRY_KV.get(`pra:cap:${new Date().toISOString().slice(0, 10)}`)) || 0;
  const before = await capNow(); ghStatus = 403;
  await slash('Fix the typo in the pool page footer text, a try GitHub refuses'); const afterImprove = await capNow();
  await msgCmd('The relay fee label on /swap/ still says "gas"; it should say "network fee" (a try GitHub refuses).'); const afterMsg = await capNow();
  delete env.GITHUB_DISPATCH_TOKEN; await slash('Fix the typo in the pool page footer text, a try with no token'); const afterNoToken = await capNow();
  env.GITHUB_DISPATCH_TOKEN = 'ghs_' + 'x'.repeat(30); ghStatus = 204;
  await slash('Fix the typo in the pool page footer text, this one starts'); const afterOk = await capNow();
  ok('a request that GitHub refuses, or that has no token to go with, does not use up the day: /improve and the message command both leave the count where it was', afterImprove === before && afterMsg === before && afterNoToken === before, { before, afterImprove, afterMsg, afterNoToken });
  ok('and one that starts is still counted', afterOk === before + 1, { before, afterOk }); }

// ---- the Prepare a fix button
const fid = 'n261128-3';
ok('with the code agent off a finding has three buttons and no fix button', (await (async () => { const m = (await import('../worker/src/nudger.js')).renderFinding({ id: fid, severity: 'low', status: 'candidate', file: 'a.js', line: 1, claim: 'c' }); return m.components[0].components.length === 3; })()));
ok('with it on a finding has a fourth button, Prepare a fix, with the finding in its id', (await (async () => { const m = (await import('../worker/src/nudger.js')).renderFinding({ id: fid, severity: 'low', status: 'candidate', file: 'a.js', line: 1, claim: 'c' }, { fix: true }); const b = m.components[0].components[3]; return b.label === 'Prepare a fix' && b.custom_id === `nudge:fix:${fid}`; })()));
// post a digest so the finding is stored, with the agent switched on
const dig = await post('/nudger/digest', { day: '2026-11-28', reviewed: 4, findings: [{ id: fid, file: 'dapp/confidential-relay.js', line: 46, severity: 'low', status: 'real', claim: 'status() is not retried, so one failed read ends the poll.', evidence: 'pollStatus() has the retry' }] });
const posted = sent.at(-1).body;
ok('the digest posts the fix button when the agent is on', (await dig.json()).ok && posted.components[0].components.length === 4 && posted.components[0].components[3].custom_id === `nudge:fix:${fid}`);
const before2 = gh.length;
ok('the button refuses another channel and someone who may not ask, and calls nothing', /review channel/.test((await click(`nudge:fix:${fid}`, { channel: OTHER })).data.content) && /Only the people/.test((await click(`nudge:fix:${fid}`, { user: STRANGER })).data.content) && gh.length === before2);
const fx = await click(`nudge:fix:${fid}`, { message: { content: posted.content, components: posted.components } });
ok('a click by an allowed person starts a run for the finding and notes it on the message', fx.type === 7 && /fix requested/.test(fx.data.content) && gh.length === before2 + 1, fx);
const ft = JSON.parse(gh.at(-1).body.inputs.task);
ok('the task is the finding: file, line and claim, with where it came from', ft.kind === 'finding' && ft.id === `f-${fid}` && ft.finding.file === 'dapp/confidential-relay.js' && ft.finding.line === 46 && ft.finding.claim.includes('not retried') && ft.source.ref === fid, ft);
ok('a second click does not start a second run', /already requested/.test((await click(`nudge:fix:${fid}`)).data.content) && gh.length === before2 + 1);
ok('an unknown finding is refused', /no longer stored/.test((await click('nudge:fix:n261128-9')).data.content));

// ---- /review
env.IMPROVE_MAX_DAY = '50';
const rv = (target, user = ASKER) => interact({ type: 2, id: '779', channel_id: OTHER, member: { user: { id: user, username: 'u' }, roles: [] }, data: { name: 'review', type: 1, options: target === undefined ? [] : [{ name: 'target', type: 3, value: target }] } });
const T = (raw, e = {}) => parseTarget(e, raw);
ok('a review target is a pull request number or address, a commit hash or address, or a path inside the repository',
  JSON.stringify(T('123')) === '{"type":"pr","value":"123"}' && JSON.stringify(T(' #45 ')) === '{"type":"pr","value":"45"}' && T('https://github.com/z0r0z/tacit/pull/77/files').value === '77'
  && JSON.stringify(T('3F2A9C1')) === '{"type":"commit","value":"3f2a9c1"}' && T('https://github.com/z0r0z/tacit/commit/3f2a9c1de4').value === '3f2a9c1de4' && JSON.stringify(T('worker/src/index.js')) === '{"type":"file","value":"worker/src/index.js"}');
ok('anything else is refused: another repository\'s address, a path out of the repository or to a protected file, a space, nothing',
  [T('https://github.com/evil/other/pull/77'), T('../x'), T('.env'), T('dapp/.git/config'), T('keys/a.json'), T('/etc/passwd'), T('a b'), T(''), T(undefined)].every((x) => x === null) && T('https://github.com/me/mine/pull/5', { GITHUB_REPO: 'me/mine' }).value === '5');
const g0 = gh.length;
ok('someone who may not ask is refused and nothing is called', /Only the people/.test((await rv('12', STRANGER)).data.content) && gh.length === g0);
ok('a target that is not one of those is answered with what to give, and nothing is called', /pull request number/.test((await rv('not a target!')).data.content) && /pull request number/.test((await rv(undefined)).data.content) && gh.length === g0);
const rq = await rv('#12');
ok('an allowed review starts ONE workflow run, private to the asker', /Queued as `v-/.test(rq.data.content) && /pull request #12/.test(rq.data.content) && rq.data.flags === 64 && gh.length === g0 + 1);
const rt = JSON.parse(gh.at(-1).body.inputs.task);
ok('the task is a review with its target and where it came from, and nothing else goes to GitHub', rt.kind === 'review' && /^v-[a-z0-9]{6}$/.test(rt.id) && JSON.stringify(rt.target) === '{"type":"pr","value":"12"}' && rt.source.ref === `${OTHER}:779` && Object.keys(gh.at(-1).body.inputs).join() === 'task', rt);
const rev = (o = {}) => ({ id: 'v-abc123', kind: 'review', status: 'review', title: 'pull request #12: 2 findings', text: 'DONE: x', failedGates: [], files: ['src/a.js'], lines: 0, prUrl: '', turns: 9, model: 'qwen3.6-35b-a3b-q4', source: '', label: 'pull request #12', target: { type: 'pr', value: '12' }, findings: [
  { file: 'src/a.js', line: 10, severity: 'nit', claim: 'the comment says two but the code does three here' },
  { file: 'src/a.js', line: 3, severity: 'bug', claim: 'greet crashes when name is undefined, because trim is called on it @everyone', suggestion: { old: "'Hello ' + name.trim()", new: "`Hello ${String(name ?? '').trim()}`" } },
  { file: '../etc/passwd', line: 1, severity: 'bug', claim: 'a path that leaves the repository should be dropped' }, { file: '.env', line: 1, severity: 'bug', claim: 'a protected file should be dropped too ok' },
  { file: 'src/b.js', line: 0, severity: 'bug', claim: 'line zero is not a line and should be dropped' }, { file: 'src/b.js', line: 4, severity: 'critical', claim: 'an unknown severity is dropped as well here' }, { file: 'src/b.js', line: 5, severity: 'risk', claim: 'short' }, 'not an object'], ...o });
const pv = parseReport(rev()).report;
ok('a review report keeps only findings that name a readable file, a real line, a known severity and a real claim, worst first, with mentions defanged', pv.findings.length === 2 && pv.findings[0].severity === 'bug' && pv.findings[1].severity === 'nit' && pv.findings[0].claim.includes('@​everyone') && pv.label === 'pull request #12' && pv.target.value === '12', pv.findings);
ok('a suggested replacement is code and is kept as it is (backticks included), bounded', pv.findings[0].suggestion.new === "`Hello ${String(name ?? '').trim()}`" && parseReport(rev({ findings: [{ ...rev().findings[1], suggestion: { old: 'x'.repeat(900), new: 'y' } }] })).report.findings[0].suggestion.old.length === 400);
ok('a target that is not a pull request, commit or path is dropped, and a report that is not a review has no findings', parseReport(rev({ target: { type: 'pr', value: '../1' } })).report.target === null && !('findings' in parseReport(rep()).report));
{ const m = renderReport(pv, 'n261128-30', { fix: true });
  ok('a review message says what was reviewed, counts the findings, gives each one a line (kind, place, claim, and a short replacement), pings nobody and stays short enough to be edited later',
    m.content.includes('**Review** · pull request #12') && m.content.includes('1 bug, 1 nit') && m.content.includes("1. **bug** `src/a.js:3`") && m.content.includes("change `'Hello ' + name.trim()` to `'Hello ${") && m.content.includes('2. **nit**') && m.content.length <= 1700 && m.allowed_mentions.parse.length === 0 && m.flags === 4100, m.content);
  ok('it has the three label buttons, and a Fix button for each finding that is not a nit, with the finding\'s number in its id', m.components.length === 2 && m.components[0].components.length === 3 && m.components[1].components.map((b) => b.custom_id).join() === 'nudge:fix:n261128-30:1' && m.components[1].components[0].label === 'Fix 1');
  ok('with the code agent not enabled there are no Fix buttons', renderReport(pv, 'n261128-30').components.length === 1);
  const many = parseReport(rev({ findings: Array.from({ length: 9 }, (_, i) => ({ file: `src/f${i}.js`, line: i + 1, severity: 'bug', claim: `finding ${i} ` + 'z'.repeat(480), suggestion: { old: 'a', new: 'b' } })) })).report;
  const big = renderReport(many, 'n261128-31', { fix: true });
  ok('eight long findings still fit in one message with room left for the lines added when fixes are requested; the ninth is dropped, and at most four Fix buttons', many.findings.length === 8 && big.content.length <= 1700 && big.components[1].components.length === 4);
  const none = renderReport(parseReport(rev({ status: 'nothing', findings: [] })).report, 'n261128-32', { fix: true });
  ok('a review that found nothing says so, with no buttons', /No problems found/.test(none.content) && /pull request #12/.test(none.content) && none.components.length === 0); }
const rr = await (await post('/pr-agent/report', rev())).json(); const rmsg = sent.at(-1).body;
ok('a review report is posted with its Fix button (the agent is on), and its findings are stored for the buttons', rr.ok && /^n\d{6}-\d+$/.test(rr.id) && rmsg.components[1].components[0].custom_id === `nudge:fix:${rr.id}:1` && JSON.parse(await env.REGISTRY_KV.get(`nudge:f:${rr.id}`)).findings.length === 2);
ok('a click on its Useful button labels it, like any other report', /marked useful/.test((await click(`nudge:useful:${rr.id}`, { user: ASKER })).data.content));
const gf = gh.length;
ok('a Fix button refuses another channel and someone who may not ask, and an unknown finding number, and calls nothing', /review channel/.test((await click(`nudge:fix:${rr.id}:1`, { channel: OTHER })).data.content) && /Only the people/.test((await click(`nudge:fix:${rr.id}:1`, { user: STRANGER })).data.content)
  && /no longer stored/.test((await click(`nudge:fix:${rr.id}:5`)).data.content) && /Unknown action/.test((await click(`nudge:fix:${rr.id}:9`)).data.content) && gh.length === gf);
const fb = await click(`nudge:fix:${rr.id}:1`, { message: { content: rmsg.content, components: rmsg.components } });
ok('a Fix click starts a run for that finding, notes it on the message and greys the button that was pressed', fb.type === 7 && /_fix 1 requested by/.test(fb.data.content) && fb.data.components[1].components[0].disabled === true && !fb.data.components[0].components.some((b) => b.disabled) && gh.length === gf + 1, fb.data);
const fk = JSON.parse(gh.at(-1).body.inputs.task);
ok('the task is that finding with its suggested replacement, code unchanged', fk.kind === 'finding' && fk.id === `f-${rr.id}-1` && fk.finding.file === 'src/a.js' && fk.finding.line === 3 && fk.finding.claim.includes('trim is called') && fk.finding.new === "`Hello ${String(name ?? '').trim()}`" && fk.finding.old === "'Hello ' + name.trim()" && fk.source.ref === `${rr.id}:1`, fk);
ok('a second click on the same Fix does not start a second run', /already requested/.test((await click(`nudge:fix:${rr.id}:1`)).data.content) && gh.length === gf + 1);
const rn = await (await post('/pr-agent/report', rev({ id: 'v-nada02', status: 'nothing', findings: [] }))).json();
ok('a review that found nothing is posted too', rn.ok && sent.at(-1).body.content.includes('No problems found'));
delete env.IMPROVE_MAX_DAY;

// Discord refuses the WHOLE command list (and keeps the old one) if any description is over 100 characters or a name is not allowed: /review was 101 on the first try
{ const { readFileSync } = await import('node:fs'); const src = readFileSync(new URL('../discord/bot.js', import.meta.url), 'utf8');
  const descs = [...src.matchAll(/description: '((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]), names = [...src.matchAll(/^\s+name: '([^']*)'/gm)].map((m) => m[1]);
  ok('every command and option description in discord/bot.js is 1 to 100 characters, and the commands include /review', descs.length >= 5 && descs.every((d) => d.length >= 1 && d.length <= 100) && names.includes('review') && names.includes('improve'), descs.filter((d) => d.length > 100)); }

// every post to the review channel is silent for members (no push or desktop notification: Discord's SUPPRESS_NOTIFICATIONS, 4096) and has no previews (4); the private replies to the person who typed a command are separate (64)
{ const rr = (o) => parseReport(rev(o)).report, silent = (m) => (m.flags & 4096) === 4096 && (m.flags & 4) === 4 && m.allowed_mentions.parse.length === 0;
  ok('a PR report, a suggestion, a nothing-to-change, a review with findings and a review that found nothing are all posted silently, and ping nobody', [renderReport(parseReport(rep()).report, 'n261128-20'), renderReport(parseReport(rep({ status: 'suggestion', prUrl: '' })).report, 'n261128-21'), renderReport(parseReport(rep({ status: 'nothing' })).report, 'n261128-22'), renderReport(rr(), 'n261128-23', { fix: true }), renderReport(rr({ status: 'nothing', findings: [] }), 'n261128-24')].every(silent));
  const { renderFinding, renderQuiet, renderPing } = await import('../worker/src/nudger.js');
  ok('the code reviewer\'s findings, its quiet digest and its connection ping are silent too', [renderFinding({ id: 'n261128-3', severity: 'low', status: 'candidate', file: 'a.js', line: 1, claim: 'c' }), renderQuiet('2026-11-28', 4), renderPing()].every(silent)); }

// ---- a test-gap pass is shown as one, and a bot PR's report says when its PR is merged or closed
{ const g = rep({ id: 'g-gap0001', kind: 'testgap', title: 'a test for the trace route', files: ['tests/trace.test.mjs'], prUrl: 'https://github.com/z0r0z/tacit/pull/4300' });
  ok('a test-gap report is accepted, and an unknown kind still is not', !parseReport(g).error && parseReport({ ...g, kind: 'rm' }).error === 'unknown kind');
  const m = renderReport(parseReport(g).report, 'n261128-20');
  ok('its message names the pass "test gap" and not "touchup"', /^\*\*Draft PR for review\*\* · test gap · qwen/.test(m.content) && !/touchup/.test(m.content), m.content.split('\n')[0]);
  const before = sent.length, quiet2 = [];
  for (const status of ['nothing', 'unavailable', 'error']) quiet2.push(await (await post('/pr-agent/report', { ...g, id: `g-quiet0${quiet2.length}`, status })).json());
  ok('a test-gap pass that found nothing, or could not run, says nothing in the channel (as a touch-up pass does)', quiet2.every((q) => q.skipped) && sent.length === before);
  const posted = await (await post('/pr-agent/report', g)).json();
  ok('and one that opened a PR is posted, as a test gap', posted.ok && sent.length === before + 1 && sent.at(-1).body.content.startsWith('**Draft PR for review** · test gap ·'), sent.at(-1)?.body.content.split('\n')[0]); }

const URL42 = 'https://github.com/z0r0z/tacit/pull/4242';
const state = (o, secret = SECRET) => post('/pr-agent/pr-state', { branch: 'bot/r-abc123', url: URL42, state: 'merged', ...o }, secret);
const recOf = async (id) => JSON.parse(await env.REGISTRY_KV.get(`nudge:f:${id}`));
const patches = () => edits.filter((e) => e.method === 'PATCH').length;
ok('the state route refuses no token and a wrong token, and touches nothing', (await state({}, null)).status === 401 && (await state({}, 'w'.repeat(40))).status === 401 && edits.length === 0);
{ const bad = ['not json', [], {}, { branch: 'main' }, { branch: 'bot/../x' }, { branch: 'bot/UPPER' }, { branch: 'bot/' + 'a'.repeat(41) }, { url: 'https://evil.example/pull/1' }, { state: 'open' }, { state: 'toString' }, { state: undefined }];
  const codes = []; for (const b of bad) codes.push((await post('/pr-agent/pr-state', typeof b === 'string' || Array.isArray(b) || !Object.keys(b).length ? b : { branch: 'bot/r-abc123', url: URL42, state: 'merged', ...b })).status);
  ok('a malformed body is refused (400): no run branch, a link that is not a GitHub PR, a state other than merged or closed; a body over 2000 characters is refused (413)', codes.every((c) => c === 400) && (await post('/pr-agent/pr-state', 'x'.repeat(2001))).status === 413 && edits.length === 0, codes); }
ok('a branch that has no report is not an error: nothing was edited, and Discord was not asked', await (async () => { const o = await (await state({ branch: 'bot/r-nothere' })).json(); return o.ok && o.edited === false && /no report/.test(o.reason) && edits.length === 0; })());
ok('a report for another PR address is left alone', await (async () => { const o = await (await state({ url: 'https://github.com/z0r0z/tacit/pull/9999' })).json(); return o.ok && o.edited === false && /another pull request/.test(o.reason) && edits.length === 0; })());
{ const mid = (await recOf(r1.id)).message;
  messages.get(mid).content += label.data.content;   // the click on Useful edited the message in Discord: what it said, then a blank line and "_marked useful by U_"
  const was = messages.get(mid).content.split('\n');
  const out = await (await state({})).json(), patch = edits.find((e) => e.method === 'PATCH'), now = messages.get(mid).content.split('\n');
  ok('a merged PR: the report is edited in place, and only its first line changes ("Draft PR for review" becomes "Merged")', out.ok && out.edited === true && patch.url.endsWith(`/channels/${CH}/messages/${mid}`) && now[0] === was[0].replace('**Draft PR for review**', '**Merged**') && now.slice(1).join('\n') === was.slice(1).join('\n'), now[0]);
  ok('the label people gave it, and its link, stay; the edit pings nobody and sends no buttons of its own (the ones there stay)', /_marked useful by U_$/.test(messages.get(mid).content) && messages.get(mid).content.includes(URL42) && patch.body.allowed_mentions.parse.length === 0 && !('components' in patch.body));
  ok('the outcome is kept with the label, to count what became of the bot\'s PRs', (await recOf(r1.id)).outcome === 'merged' && (await recOf(r1.id)).outcome_at > 0);
  const n = patches(), again = await (await state({})).json();
  ok('telling it again changes nothing (it already says so)', again.ok && again.edited === false && /already says so/.test(again.reason) && patches() === n); }
{ const L = await (await post('/pr-agent/report', rep({ id: 'g-legacy1', kind: 'touchup', title: 'posted before the kind existed', prUrl: 'https://github.com/z0r0z/tacit/pull/4301' }))).json(), mid = (await recOf(L.id)).message;
  const out = await (await state({ branch: 'bot/g-legacy1', url: 'https://github.com/z0r0z/tacit/pull/4301', state: 'closed' })).json();
  ok('a closed PR says "Closed without merging", and a test-gap run posted as a touch-up (its id begins with g-) is corrected to "test gap"', out.edited === true && /^\*\*Closed without merging\*\* · test gap · qwen/.test(messages.get(mid).content), messages.get(mid).content.split('\n')[0]);
  const T = await (await post('/pr-agent/report', rep({ id: 't-real001', kind: 'touchup', title: 'a real touch-up', prUrl: 'https://github.com/z0r0z/tacit/pull/4304' }))).json(), tid = (await recOf(T.id)).message;
  await state({ branch: 'bot/t-real001', url: 'https://github.com/z0r0z/tacit/pull/4304' });
  ok('a real touch-up keeps the name touch-up', /^\*\*Merged\*\* · touchup · qwen/.test(messages.get(tid).content), messages.get(tid).content.split('\n')[0]); }
{ const G = await (await post('/pr-agent/report', rep({ id: 'r-gone001', prUrl: 'https://github.com/z0r0z/tacit/pull/4302' }))).json(); messages.delete((await recOf(G.id)).message);
  const o = await (await state({ branch: 'bot/r-gone001', url: 'https://github.com/z0r0z/tacit/pull/4302' })).json();
  ok('a report whose message was deleted is not an error', o.ok && o.edited === false && /gone/.test(o.reason), o); }
{ const F = await (await post('/pr-agent/report', rep({ id: 'r-refus01', prUrl: 'https://github.com/z0r0z/tacit/pull/4303' }))).json(), mid = (await recOf(F.id)).message, body = { branch: 'bot/r-refus01', url: 'https://github.com/z0r0z/tacit/pull/4303' };
  discordEdit = 500; const bad = await state(body); discordEdit = 200;
  ok('when Discord refuses the edit the route says so (502), so the workflow shows red and can be run again', bad.status === 502 && !/\*\*Merged\*\*/.test(messages.get(mid).content));
  const good = await (await state(body)).json();
  ok('and running it again then edits it', good.edited === true && /^\*\*Merged\*\*/.test(messages.get(mid).content)); }
{ const ch = env.NUDGER_CHANNEL_ID; delete env.NUDGER_CHANNEL_ID; const r = await state({}); env.NUDGER_CHANNEL_ID = ch;
  ok('with no review channel configured it is refused (500)', r.status === 500); }
{ const { retitleReport } = await import('../worker/src/pr-agent.js');
  const head = '**Draft PR for review** · request · qwen3.6-35b-a3b-q4';
  ok('only a report\'s first line is changed, and only when it is a draft PR\'s: a suggestion, a review, an empty text and a state that is not merged or closed are left (null)', retitleReport(`${head}\n**a touchup · touchup**\nlink`, 'merged', 'r-x') === '**Merged** · request · qwen3.6-35b-a3b-q4\n**a touchup · touchup**\nlink'
    && [retitleReport('**Suggestion** (not a PR) · request', 'merged', 'r-x'), retitleReport('**Review** · a PR', 'merged', 'r-x'), retitleReport('', 'merged', 'r-x'), retitleReport(head, 'open', 'r-x'), retitleReport(head, 'toString', 'r-x')].every((x) => x === null));
  ok('merged then closed and closed then merged each read as the latest state, and "touchup" becomes "test gap" only for a g- id and only in the first line', retitleReport('**Merged** · request · m', 'closed', 'r-x') === '**Closed without merging** · request · m' && retitleReport('**Closed without merging** · request · m', 'merged', 'r-x') === '**Merged** · request · m'
    && retitleReport(`**Draft PR for review** · touchup · m\n**touchup · touchup**`, 'merged', 'g-1') === '**Merged** · test gap · m\n**touchup · touchup**' && retitleReport('**Draft PR for review** · touchup · m', 'merged', 't-1') === '**Merged** · touchup · m'); }


// ---- the bugs channel: a report is answered, a ✅ from someone who may ask starts a run, and the run's outcome is answered under the report (the watcher hands over both events with its own secret)
{ const BUGS = '723456789012345678', GUILD = '823456789012345678', MODSECRET = 'm'.repeat(40), ROLE = '923456789012345678', U1 = '111111111111111111', U2 = '222222222222222222';
  const mid = (n) => '91' + String(n).padStart(17, '0');   // a member's message id (19 digits: the stand-in's own ids for the bot's posts have 18)
  const bpost = (path, body, secret = MODSECRET) => post(path, body, secret), report = (m, text, author = U1, extra = {}) => bpost('/bugs/report', { guild: GUILD, channel: BUGS, message: m, author: { id: author }, text, ...extra });
  const approve = (m, user = ASKER, roles = [], extra = {}) => bpost('/bugs/approve', { guild: GUILD, channel: BUGS, message: m, user: { id: user, roles }, ...extra });
  const inBugs = () => sent.filter((x) => x.url.includes(`/channels/${BUGS}/`)), inReview = () => sent.filter((x) => x.url.includes(`/channels/${CH}/`));
  const BUG = 'The send button on the pay page does nothing when I pick ETH and type an amount, I tried twice today.';
  const j = async (r) => r.json();
  ok('the bugs routes refuse a missing or wrong watcher secret, and say so when the API has none set', (await bpost('/bugs/report', {}, null)).status === 503 && (env.MOD_WATCH_SECRET = MODSECRET, (await bpost('/bugs/report', {}, null)).status === 401) && (await bpost('/bugs/approve', {}, 'w'.repeat(40))).status === 401);
  ok('with no bugs channel set they do nothing (200, and nothing is sent)', await (async () => { const n = sent.length, r = await j(await report(mid(1), BUG)), a = await j(await approve(mid(1))); return r.ignored === 'not configured' && a.ignored === 'not configured' && sent.length === n; })());
  env.BUGS_CHANNEL_ID = BUGS; env.IMPROVE_MAX_DAY = '40'; ghStatus = 204;
  ok('a body without real ids is refused (400), and another channel is ignored', (await report('x', BUG)).status === 400 && (await bpost('/bugs/report', { channel: BUGS, message: mid(1), author: {} , text: BUG })).status === 400 && (await bpost('/bugs/report', 'not json')).status === 400
    && (await j(await bpost('/bugs/report', { guild: GUILD, channel: '123456789012345678', message: mid(1), author: { id: U1 }, text: BUG }))).ignored === 'not the bugs channel' && inBugs().length === 0);
  const n0 = sent.length, r1 = await j(await report(mid(1), BUG)), rep1 = inBugs().at(-1);
  ok('a report is answered under it in the bugs channel: noted, as a reply that pings nobody, with no previews, and nothing is posted in the review channel', r1.ok && r1.status === 'noted' && r1.acked === true && sent.length === n0 + 1 && rep1.url === `https://discord.com/api/v10/channels/${BUGS}/messages`
    && rep1.body.content === BUG_REPLIES.noted && rep1.body.message_reference.message_id === mid(1) && rep1.body.message_reference.channel_id === BUGS && rep1.body.allowed_mentions.parse.length === 0 && rep1.body.allowed_mentions.replied_user === false && (rep1.body.flags & 4) === 4, JSON.stringify(rep1?.body).slice(0, 300));
  ok('the same report again is answered once; a short one and a reply to someone are not answered', await (async () => { const n = sent.length, d = await j(await report(mid(1), BUG)), sh = await j(await report(mid(2), 'it is broken')); return d.duplicate === true && sh.ignored === 'too short' && sent.length === n; })());
  ok('one person is answered three times a day, not more (the fourth is ignored, and the day has a limit of its own)', await (async () => { const out = []; for (let i = 3; i <= 6; i++) out.push(await j(await report(mid(i), `${BUG} (${i})`, U2))); return out.slice(0, 3).every((o) => o.status === 'noted') && out[3].ignored === 'limit'; })());
  const sec = await j(await report(mid(10), 'I found a way to drain the pool with an exploit in the swap route, details below ...', U1)), secBugs = inBugs().at(-1), secReview = inReview().at(-1);
  ok('a report that reads like a vulnerability is pointed to the security email in the channel, and shown in the review channel with a link: and nothing in the channel repeats the details', sec.status === 'security' && secBugs.body.content === BUG_REPLIES.security && /security@tacit\.finance/.test(secBugs.body.content) && !/drain|exploit/.test(secBugs.body.content)
    && /Security-looking report/.test(secReview.body.content) && secReview.body.content.includes(`https://discord.com/channels/${GUILD}/${BUGS}/${mid(10)}`) && secReview.body.allowed_mentions.parse.length === 0 && (secReview.body.flags & 4096) === 4096, secReview?.body.content);
  ok('looksLikeSecurity reads exploit-type words only (not "my funds are stuck" or an ordinary bug)', ['an exploit in the router', 'someone could drain it', 'hacked', 'bypass the check', 'reentrancy bug', 'my private key', 'seed phrase'].every(looksLikeSecurity) && !['my funds are stuck on the pay page', BUG, 'the button is blue', ''].some(looksLikeSecurity));
  // the go-ahead
  const g0 = gh.length;
  ok('a ✅ from someone who may not ask is not heard: nothing is run and nothing is said', await (async () => { const n = sent.length, a = await j(await approve(mid(1), STRANGER)); return a.ignored === 'not allowed' && gh.length === g0 && sent.length === n; })());
  const n1 = sent.length, a1 = await j(await approve(mid(1))), call1 = gh[g0], task1 = call1 && JSON.parse(call1.body.inputs.task), rep2 = inBugs().at(-1);
  ok('a ✅ from someone who may ask starts ONE run on the report: a request carrying the report as data, from the bugs channel, and the channel is told which run', a1.started === true && /^b-[a-z0-9]{6}$/.test(a1.run) && gh.length === g0 + 1 && task1.kind === 'request' && task1.id === a1.run && /^Bug report from a community member/.test(task1.text) && task1.text.includes('send button on the pay page')
    && task1.source.via === 'bugs' && task1.source.ref === `${BUGS}:${mid(1)}` && rep2.body.content === BUG_REPLIES.started(a1.run) && rep2.body.message_reference.message_id === mid(1) && sent.length === n1 + 1, JSON.stringify({ a1, task1 }));
  ok('the same ✅ again, or a second one right behind it, starts nothing more', await (async () => { const a = await j(await approve(mid(1))); return a.ignored === 'started' && gh.length === g0 + 1; })());
  env.IMPROVE_ROLE_IDS = ROLE;
  ok('someone with an allowed ROLE is heard too', await (async () => { const a = await j(await approve(mid(3), STRANGER, [ROLE])); return a.started === true && gh.length === g0 + 2; })());
  delete env.IMPROVE_ROLE_IDS;
  ok('with the server id set, the roles and the ✅ are what Discord says they are', await (async () => {
    const before = globalThis.fetch, g = gh.length;
    let roles = [], reacted = [];
    globalThis.fetch = (url, init) => {
      const u = String(url);
      if (u.includes(`/guilds/${GUILD}/members/`)) return Promise.resolve(Response.json({ roles }));
      if (u.includes('/reactions/')) return Promise.resolve(Response.json(reacted.map((id) => ({ id }))));
      return before(url, init);
    };
    env.DISCORD_GUILD_ID = GUILD; env.IMPROVE_ROLE_IDS = ROLE;
    try {
      const noRole = await j(await approve(mid(30), STRANGER, [ROLE]));
      roles = [ROLE];
      const noTick = await j(await approve(mid(30), STRANGER, [ROLE]));
      return noRole.ignored === 'not allowed' && noTick.ignored === 'not allowed' && gh.length === g;
    } finally { globalThis.fetch = before; delete env.DISCORD_GUILD_ID; delete env.IMPROVE_ROLE_IDS; }
  })());
  ok('a ✅ on a report that reads like a vulnerability starts no run: the channel is pointed to the security email once, and a second ✅ says nothing', await (async () => { const n = sent.length, a = await j(await approve(mid(10))), said = inBugs().at(-1), b = await j(await approve(mid(10))); return a.ignored === 'security' && said.body.content === BUG_REPLIES.securityNoRun && gh.length === g0 + 2 && b.ignored === 'security' && sent.length === n + 1; })());
  // a report the watcher did not hand over: read from the channel
  const human = (n, o) => messages.set(mid(n), { content: BUG, author: { id: U1, bot: false }, type: 0, ...o });
  human(20, {}); human(21, { author: { id: U1, bot: true } }); human(22, { replyTo: mid(20) }); human(23, { content: 'ok thanks' }); human(24, { type: 19 });
  ok('a ✅ on a report the watcher never handed over reads it from the channel and starts a run; a bot\'s message, a reply, a short one and a message that is not a plain post are not reports; one that is gone is ignored', await (async () => {
    const g = gh.length, a = await j(await approve(mid(20))), others = [];
    for (const n of [21, 22, 23, 24]) others.push((await j(await approve(mid(n)))).ignored);
    const gone = await j(await approve(mid(29)));
    return a.started === true && gh.length === g + 1 && JSON.parse(gh[g].body.inputs.task).source.ref === `${BUGS}:${mid(20)}` && others.every((x) => x === 'not a report') && gone.ignored === 'no such message' && gh.length === g + 1; })());
  ok('when the channel cannot be read the ✅ answers 502 (the watcher logs it) and starts nothing', await (async () => { const g = gh.length; human(30, {}); discordRead = 500; const r = await approve(mid(30)); discordRead = 200; return r.status === 502 && gh.length === g; })());
  // the daily limit, and a run that could not be started
  ok('past the day\'s limit a ✅ is answered with that in the channel, starts nothing, and can be given again', await (async () => { human(40, {}); const g = gh.length, was = env.IMPROVE_MAX_DAY; env.IMPROVE_MAX_DAY = '1'; const day = new Date().toISOString().slice(0, 10); await env.REGISTRY_KV.put(`pra:cap:${day}`, '5');
    const a = await j(await approve(mid(40))), said = inBugs().at(-1), left = gh.length; env.IMPROVE_MAX_DAY = was; await env.REGISTRY_KV.put(`pra:cap:${day}`, '0'); const again = await j(await approve(mid(40)));
    return a.ignored === 'limit' && left === g && said.body.content === BUG_REPLIES.limit && again.started === true && gh.length === g + 1; })());
  ok('a run that GitHub refuses is told to the review channel (not the bugs channel), gives back its place in the day\'s count, leaves the report free for another ✅, and then starts', await (async () => {
    human(41, {}); const day = new Date().toISOString().slice(0, 10), capKey = `pra:cap:${day}`; await env.REGISTRY_KV.put(capKey, '3'); const g = gh.length, nb = inBugs().length;
    ghStatus = 500; const bad = await j(await approve(mid(41))); ghStatus = 204; const told = inReview().at(-1), cap = await env.REGISTRY_KV.get(capKey);
    const ok2 = await j(await approve(mid(41)));
    return bad.started === false && /GitHub answered 500/.test(told.body.content) && inBugs().length === nb + 1 && cap === '3' && ok2.started === true && gh.length === g + 2; })());
  // the answer to the report, when the run reports back (the job's report carries where it came from)
  const run1 = a1.run, base = (o) => ({ id: run1, kind: 'request', status: 'pr', title: 'fix the pay button', text: 'a summary the model wrote with evil words @everyone and https://evil.example', failedGates: [], files: ['dapp/pay/x.js'], lines: 3, prUrl: 'https://github.com/z0r0z/tacit/pull/4400', turns: 8, model: 'qwen3.6-35b-a3b-q4', source: `${BUGS}:${mid(1)}`, ...o });
  const n2 = sent.length, f1 = await j(await post('/pr-agent/report', base({}))), reply3 = inBugs().at(-1), review3 = inReview().at(-1);
  ok('when the run opens a draft PR the report is answered with its address and nothing else of the model\'s (a fixed sentence and a GitHub link), and the review channel gets the usual report', f1.ok && sent.length === n2 + 2 && reply3.body.content === BUG_REPLIES.pr('https://github.com/z0r0z/tacit/pull/4400') && !/evil|everyone/.test(reply3.body.content)
    && reply3.body.message_reference.message_id === mid(1) && reply3.body.allowed_mentions.replied_user === true && reply3.body.allowed_mentions.parse.length === 0 && /Draft PR for review/.test(review3.body.content), reply3?.body.content);
  ok('the report is then done: a ✅ again starts nothing', (await j(await approve(mid(1)))).ignored === 'done');
  ok('a run that came back with a suggestion is not answered in the channel at all (what it found went to the review channel), a run that could not run is answered with its own sentence and leaves the report free for another ✅', await (async () => {
    const A = await j(await approve(mid(3)).then(() => report(mid(50), `${BUG} (fifty)`, '333333333333333333'))); void A;
    const runOf = async (m) => JSON.parse(await env.REGISTRY_KV.get(`bug:${m}`)).run;
    const r3 = await runOf(mid(3)), nb3 = inBugs().length; await post('/pr-agent/report', base({ id: r3, status: 'suggestion', prUrl: 'https://github.com/z0r0z/tacit/pull/4401', source: `${BUGS}:${mid(3)}` })); const quiet = inBugs().length === nb3;   // (even with an address, only a status of pr is told as a PR)
    const r20 = await runOf(mid(20)); await post('/pr-agent/report', base({ id: r20, status: 'error', prUrl: '', source: `${BUGS}:${mid(20)}` })); const failed = inBugs().at(-1);
    const g = gh.length, again = await j(await approve(mid(20)));
    return quiet && failed.body.content === BUG_REPLIES.failed && again.started === true && gh.length === g + 1; })());
  // ---- a ✅ read together with what is around it: the messages before and after, the one it replies to, and the pictures (the watcher reads them; nothing here asks Discord for them)
  { const T0 = 1_700_000_000_000, shot = (n, o = {}) => ({ url: `https://cdn.discordapp.com/attachments/1/2/shot${n}.png?ex=1&is=2&hm=3`, proxy: `https://media.discordapp.net/attachments/1/2/shot${n}.png?ex=1&is=2&hm=3`, name: `shot${n}.png`, type: 'image/png', size: 15317, ...o });
    let nid = 0; const around = (message = {}, nearby = []) => ({ message: { author: U1, bot: false, type: 0, replyTo: null, at: T0, text: BUG, images: [], ...message }, nearby });
    const near = (rel, author, text, mins, o = {}) => ({ rel, id: mid(800 + nid++), author, at: T0 + (rel === 'after' ? 1 : -1) * mins * 60000, text, images: [], ...o });
    const taskAt = (g) => JSON.parse(gh[g].body.inputs.task), same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    let g = gh.length;
    const a1 = await j(await approve(mid(60), ASKER, [], { around: around({}, [near('before', U1, 'here is a screenshot of what I see', 3), near('after', ASKER, 'checking this now', 2), near('after', STRANGER, 'same on my phone too', 5)]) })), t1 = taskAt(g);
    ok('a ✅ with what was around it starts one run whose task carries the nearby messages, and who each one is is worked out here: the same person, a maintainer, another member', a1.started === true && gh.length === g + 1
      && same(t1.context, [{ who: 'the same person', rel: 'before', mins: 3, text: 'here is a screenshot of what I see' }, { who: 'a maintainer', rel: 'after', mins: 2, text: 'checking this now' }, { who: 'another member', rel: 'after', mins: 5, text: 'same on my phone too' }])
      && /^Bug report from a community member/.test(t1.text) && t1.text.includes(BUG) && !('images' in t1), JSON.stringify({ a1, t1 }));
    ok('the watcher\'s own labels are not believed: a "maintainer" label on a stranger, a "replied-to" on a message that is not the one replied to, and a wrong side are all worked out again', await (async () => {
      g = gh.length; const n = near('before', STRANGER, 'it also fails for me', 4, { who: 'a maintainer' }); n.rel = 'replied-to';
      await approve(mid(61), ASKER, [], { around: around({ replyTo: mid(700) }, [n]) }); const c = taskAt(g).context; return same(c, [{ who: 'another member', rel: 'before', mins: 4, text: 'it also fails for me' }]); })());
    ok('the message a ✅ is on replies to is read as context, and a ✅ on a reply is taken when the watcher read what it is about', await (async () => {
      g = gh.length; const r = near('before', U1, 'my deposit shows Failed after I press Finish', 10, { id: mid(701) });
      const a = await j(await approve(mid(62), ASKER, [], { around: around({ type: 19, replyTo: mid(701), text: 'same here' }, [r]) })), c = taskAt(g).context; return a.started === true && same(c, [{ who: 'the same person', rel: 'replied-to', mins: 10, text: 'my deposit shows Failed after I press Finish' }]); })());
    ok('the same short reply, read on its own (no watcher reading), is still not a report', await (async () => { human(63, { content: 'same here', type: 19, replyTo: mid(701) }); const n = gh.length, a = await j(await approve(mid(63))); return a.ignored === 'not a report' && gh.length === n; })());
    ok('a neighbour that reads like a security report, one with nothing in it, and one that is only a picture and has none to give are left out of the context (a picture is kept for reading)', await (async () => {
      g = gh.length; await approve(mid(64), ASKER, [], { around: around({}, [near('before', STRANGER, 'I can drain the pool with an exploit, details by mail', 2), near('before', STRANGER, '', 3), near('after', U1, 'the error is in red', 1), near('after', STRANGER, '', 4, { images: [shot(1)] })]) });
      const t = taskAt(g); return same(t.context, [{ who: 'the same person', rel: 'after', mins: 1, text: 'the error is in red' }]) && t.images.length === 1 && t.images[0].from === 'after'; })());
    ok('texts are cleaned again here: a link becomes [link], an @ cannot name anyone, and a neighbour is cut at 400 characters', await (async () => {
      g = gh.length; await approve(mid(65), ASKER, [], { around: around({ text: `${BUG} see https://evil.example/x @everyone` }, [near('before', U1, `x${'y'.repeat(600)} https://evil.example`, 1)]) });
      const t = taskAt(g); return t.text.includes('[link]') && !t.text.includes('evil.example') && t.text.includes('@​everyone') && t.context[0].text.length <= 400 && !t.context[0].text.includes('evil.example'); })());
    ok('the pictures to read are at most three: the checked message\'s own first, then the same person\'s, then a maintainer\'s, then another member\'s, each with where it was found', await (async () => {
      g = gh.length; await approve(mid(66), ASKER, [], { around: around({ images: [shot(1)] }, [near('before', STRANGER, 'me too', 1, { images: [shot(2)] }), near('before', ASKER, 'here is mine', 2, { images: [shot(3)] }), near('after', U1, 'more', 3, { images: [shot(4), shot(5)] })]) });
      const im = taskAt(g).images; return im.length === 3 && same(im.map((x) => [x.name, x.from]), [['shot1.png', 'report'], ['shot4.png', 'after'], ['shot5.png', 'after']]) && im.every((x) => x.url.startsWith('https://cdn.discordapp.com/') && x.proxy.startsWith('https://media.discordapp.net/') && x.type === 'image/png'); })());
    ok('only PNG, JPEG and WebP on Discord\'s own file hosts, over https and up to 10 MB, are kept: any other address, a GIF, a file that is too big or empty, and an address with a name and password in it are dropped', await (async () => {
      g = gh.length; await approve(mid(67), ASKER, [], { around: around({ images: [shot(1, { url: 'https://evil.example/a.png' }), shot(2, { type: 'image/gif' }), shot(3, { size: 10 * 1024 * 1024 + 1 }), shot(4, { size: 0 }), shot(5, { url: 'http://cdn.discordapp.com/a.png' }),
        shot(6, { url: 'https://user:pw@cdn.discordapp.com/a.png' }), shot(7, { url: 'https://cdn.discordapp.com.evil.example/a.png' }), shot(8, { proxy: 'https://evil.example/p.png' }), shot(9, { type: 'image/webp' })] }) });
      const im = taskAt(g).images; return same(im.map((x) => x.name), ['shot8.png', 'shot9.png']) && !('proxy' in im[0]) && im[1].type === 'image/webp'; })());
    ok('a short message, or one that is only a picture, is a report when what is around it makes one, and alone it is not', await (async () => {
      g = gh.length; const a = await j(await approve(mid(68), ASKER, [], { around: around({ text: 'it is broken' }, [near('before', U1, 'the swap says moved and then nothing arrives', 2)]) }));
      const b = await j(await approve(mid(69), ASKER, [], { around: around({ text: '', images: [shot(1)] }) })), tb = taskAt(g + 1);
      const c = await j(await approve(mid(70), ASKER, [], { around: around({ text: 'it is broken' }) })), d = await j(await approve(mid(71), ASKER, [], { around: around({ text: 'it is broken' }, [near('before', U1, '', 2)]) }));
      return a.started === true && b.started === true && /no words/.test(tb.text) && tb.images.length === 1 && c.ignored === 'not a report' && d.ignored === 'not a report' && gh.length === g + 2; })());
    ok('a message from a bot, and one that is not an ordinary post or reply, are not reports however much is around them', await (async () => {
      const n = gh.length, x = await j(await approve(mid(72), ASKER, [], { around: around({ bot: true }, [near('before', U1, BUG, 1)]) })), y = await j(await approve(mid(73), ASKER, [], { around: around({ type: 7 }, [near('before', U1, BUG, 1)]) }));
      return x.ignored === 'not a report' && y.ignored === 'not a report' && gh.length === n; })());
    ok('with a record from the report, the message as it is now is what the run gets (an edit since counts), and an edit into a security report ends the run', await (async () => {
      const A = '333333333333333333', B = '444444444444444444'; await report(mid(74), `${BUG} (first words)`, A); await report(mid(75), `${BUG} (other words)`, B); g = gh.length;
      const a = await j(await approve(mid(74), ASKER, [], { around: around({ author: A, text: 'the send button is greyed out after I pick ETH, edited to add this' }) })), t = taskAt(g);
      const n = gh.length, b = await j(await approve(mid(75), ASKER, [], { around: around({ author: B, text: 'edited: I can drain funds with an exploit in the swap route' }) }));
      return a.started === true && t.text.includes('greyed out') && !t.text.includes('first words') && b.ignored === 'security' && gh.length === n; })());
    ok('what was read is kept with the report\'s record (how many messages and pictures), and the context never passes six messages, nor the pictures three', await (async () => {
      g = gh.length; await approve(mid(76), ASKER, [], { around: around({ images: [shot(1)] }, Array.from({ length: 10 }, (_, i) => near(i % 2 ? 'after' : 'before', U1, `line ${i}`, i + 1))) });
      const t = taskAt(g), rec = JSON.parse(await env.REGISTRY_KV.get(`bug:${mid(76)}`)); return t.context.length === 6 && t.images.length === 1 && rec.read.near === 6 && rec.read.images === 1; })());
    ok('around that is not an object, or has no author for the message, is no reading at all: the ✅ is then handled from the channel as before', await (async () => {
      human(77, {}); const n = gh.length, a = await j(await approve(mid(77), ASKER, [], { around: 'x' })), b = await j(await approve(mid(78), ASKER, [], { around: { message: { author: 'nope' } } }));
      return a.started === true && gh.length === n + 1 && b.ignored === 'no such message'; })());
    ok('a watcher that can read around a message is asked to, by an allowed person\'s ✅ that would start a run (no record, or one only noted), and nothing is started or said until it sends the reading', await (async () => {
      const A = '888888888888888881', n = gh.length, s0 = sent.length; await report(mid(90), `${BUG} (ninety)`, A);
      const x = await j(await approve(mid(91), ASKER, [], { canAround: true })), y = await j(await approve(mid(90), ASKER, [], { canAround: true }));
      return x.need === 'around' && y.need === 'around' && gh.length === n && sent.length === s0 + 1; })());
    ok('and not by a stranger (turned away as before), nor for a report already running or done, nor one that reads like a vulnerability', await (async () => {
      const n = gh.length, stranger = await j(await approve(mid(90), STRANGER, [], { canAround: true })), running = await j(await approve(mid(1), ASKER, [], { canAround: true })), sec = await j(await approve(mid(10), ASKER, [], { canAround: true }));
      return stranger.ignored === 'not allowed' && !('need' in stranger) && ['started', 'done'].includes(running.ignored) && !('need' in running) && sec.ignored === 'security' && !('need' in sec) && gh.length === n; })());
    ok('the same ✅ sent again with the reading starts the run (the offer in the body does no harm), and a watcher that makes no offer and sends no reading is handled as it always was', await (async () => {
      g = gh.length; const a = await j(await approve(mid(90), ASKER, [], { canAround: true, around: around({ author: '888888888888888881', text: `${BUG} (ninety)` }, [near('after', ASKER, 'looking', 1)]) }));
      human(92, {}); const b = await j(await approve(mid(92), ASKER)), t = taskAt(g); return a.started === true && t.context.length === 1 && b.started === true && gh.length === g + 2; })());
    ok('cleanAround alone: null for what is not a reading, at most 7 neighbours, and ids that are not Discord ids are skipped', cleanAround({}, null) === null && cleanAround({}, { message: {} }) === null
      && cleanAround({}, around({}, Array.from({ length: 30 }, (_, i) => near('before', U1, `m${i}`, i)))).nearby.length === 7 && cleanAround({}, around({}, [near('before', 'not-an-id', 'x', 1), near('before', U1, 'y', 1)])).nearby.length === 1);
    ok('neighbours with nothing in them do not use up the places for real ones (seven empty ones, then one with words, still gives the one)', cleanAround({}, around({}, [...Array.from({ length: 7 }, () => near('before', U1, '', 1)), near('before', U1, 'real words', 2)])).nearby.map((n) => n.text).join() === 'real words');
    ok('a report with a picture needs only a few words: 12 characters and one picture is noted, 5 is too short, and a picture count that is not a number counts for nothing', await (async () => {
      const a = await j(await report(mid(80), 'see attached', '555555555555555555', { images: 1 })), b = await j(await report(mid(81), 'see', '666666666666666666', { images: 1 })), c = await j(await report(mid(82), 'see attached', '777777777777777777', { images: 'x' }));
      return a.status === 'noted' && b.ignored === 'too short' && c.ignored === 'too short'; })());
  }
  // ---- the wording of what the bot says in public: nothing that sounds like a threat, and each outcome has a sentence of its own
  ok('no fixed reply that is not about security uses a word that sounds like a threat (safe, risk, danger, attack, vulnerability, exploit, hack), and none says "by myself"', Object.entries(BUG_REPLIES).filter(([k]) => !/^security/.test(k)).every(([k, v]) => {
    const text = typeof v === 'function' ? v(k === 'pr' ? 'https://github.com/z0r0z/tacit/pull/1' : 'b-abc123') : v; return !/\b(safe|unsafe|safely|risk\w*|danger\w*|attack\w*|vulnerab\w*|exploit\w*|hack\w*)\b/i.test(text) && !/by myself/i.test(text); }));
  ok('the two sentences that ARE about security still point to the security email', /security@tacit\.finance/.test(BUG_REPLIES.security) && /security@tacit\.finance/.test(BUG_REPLIES.securityNoRun));
  ok('a run that had something to suggest but no change that passed the checks is not answered in the channel (what it found went to the maintainers), and a run that found nothing is answered with its own sentence', await (async () => {
    await report(mid(120), `${BUG} (suggest)`, '999999999999999991'); await report(mid(121), `${BUG} (nothing)`, '999999999999999992'); const g = gh.length;
    await approve(mid(120)); await approve(mid(121));
    const run = async (m) => JSON.parse(await env.REGISTRY_KV.get(`bug:${m}`)).run, r120 = await run(mid(120)), r121 = await run(mid(121));
    const nb120 = inBugs().length; await post('/pr-agent/report', base({ id: r120, status: 'suggestion', prUrl: '', source: `${BUGS}:${mid(120)}` })); const quiet = inBugs().length === nb120;
    await post('/pr-agent/report', base({ id: r121, status: 'nothing', prUrl: '', source: `${BUGS}:${mid(121)}` })); const non = inBugs().at(-1);
    return quiet && non.body.content === BUG_REPLIES.none && gh.length === g + 2; })());
  ok('the report of a run that found nothing lists no check as "held back" (nothing was edited, so nothing was held back) and says how it ended; a suggestion still lists what held its change back', await (async () => {
    await post('/pr-agent/report', base({ id: 'b-held01', status: 'nothing', prUrl: '', failedGates: ['has a change: nothing was edited'], text: 'Still reading the code at the 40-turn limit, with no change settled yet: a hint at where to look would help.', source: '' })); const none = inReview().at(-1).body.content;
    await post('/pr-agent/report', base({ id: 'b-held02', status: 'suggestion', prUrl: '', failedGates: ['small: 400 lines'], text: 'a change', source: '' })); const sug = inReview().at(-1).body.content;
    await post('/pr-agent/report', base({ id: 'b-held03', status: 'error', prUrl: '', failedGates: ['has a change: nothing was edited'], text: '', source: '' })); const err = inReview().at(-1).body.content;
    return !/Before this can be a PR/.test(none) && /Nothing to change/.test(none) && /Still reading the code at the 40-turn limit/.test(none) && /Before this can be a PR: small: 400 lines/.test(sug) && !/Before this can be a PR/.test(err) && /Could not run/.test(err); })());
  // ---- a run that found nothing leaves the report free to be tried again; one that ended in a PR or a suggestion is done
  ok('after a run that found nothing the report can be tried again with another ✅ (a new run, not the old one), and after a suggestion or a PR it cannot', await (async () => {
    const A = '999999999999999993', B = '999999999999999994'; await report(mid(130), `${BUG} (retry)`, A); await report(mid(131), `${BUG} (suggest)`, B);
    await approve(mid(130)); await approve(mid(131)); const run = async (m) => JSON.parse(await env.REGISTRY_KV.get(`bug:${m}`)).run, r1 = await run(mid(130)), s1 = await run(mid(131));
    await post('/pr-agent/report', base({ id: r1, status: 'nothing', prUrl: '', source: `${BUGS}:${mid(130)}` })); await post('/pr-agent/report', base({ id: s1, status: 'suggestion', prUrl: '', source: `${BUGS}:${mid(131)}` }));
    const g = gh.length, again = await j(await approve(mid(130))), second = await run(mid(130)), stuck = await j(await approve(mid(131)));
    return again.started === true && second !== r1 && /^b-[a-z0-9]{6}$/.test(second) && gh.length === g + 1 && stuck.ignored === 'done'; })());
  ok('an older record that says a run found nothing is free too, and the offer to read around is made for it (the same ✅ is asked for its reading once, then starts a run)', await (async () => {
    const id = mid(132); await env.REGISTRY_KV.put(`bug:${id}`, JSON.stringify({ id, channel: BUGS, guild: GUILD, author: U1, text: `${BUG} (old)`, status: 'done', outcome: 'nothing', run: 'b-old999', at: 1 }));
    const offer = await j(await approve(id, ASKER, [], { canAround: true })), g = gh.length, go = await j(await approve(id));
    return offer.need === 'around' && go.started === true && go.run !== 'b-old999' && gh.length === g + 1; })());
  ok('a record that is done with a PR, or with a suggestion, or is running is not offered a reading and starts nothing', await (async () => {
    const g = gh.length, a = await j(await approve(mid(131), ASKER, [], { canAround: true })), b = await j(await approve(mid(1), ASKER, [], { canAround: true }));
    return !('need' in a) && a.ignored === 'done' && !('need' in b) && ['started', 'done'].includes(b.ignored) && gh.length === g; })());
  ok('a report that names a message with no record, or an old run of a message that is running another one, or has no source, is not answered in the channel', await (async () => {
    const n = inBugs().length, now = JSON.parse(await env.REGISTRY_KV.get(`bug:${mid(20)}`)).run;
    await post('/pr-agent/report', base({ id: 'b-old111', source: `${BUGS}:${mid(20)}` })); await post('/pr-agent/report', base({ id: 'b-old222', source: `${BUGS}:${mid(99)}` })); await post('/pr-agent/report', base({ id: 'b-old333', source: '' })); await post('/pr-agent/report', base({ id: 'b-old444', source: `${U1}:${mid(20)}` }));
    return inBugs().length === n && now !== 'b-old111'; })());

  // a ✅ outside the bugs channel: the watcher says `open: true` for a channel everyone in the server can read, and the run and its answers then go the same way, under the message in ITS channel
  const GEN = '723456789012345999', inGen = () => sent.filter((x) => x.url.includes(`/channels/${GEN}/`));
  const gen = (m, user = ASKER, roles = [], extra = {}) => bpost('/bugs/approve', { guild: GUILD, channel: GEN, message: m, user: { id: user, roles }, ...extra });
  const T1 = Date.now(); let nearN = 0;   // what the watcher reads around a ✅ (the same shape as above)
  const aroundG = (message = {}, nearby = []) => ({ message: { author: U1, bot: false, type: 0, replyTo: null, at: T1, text: BUG, images: [], ...message }, nearby });
  const nearG = (rel, author, text, mins) => ({ rel, id: mid(900 + nearN++), author, at: T1 + (rel === 'after' ? 1 : -1) * mins * 60000, text, images: [] });
  ok('a ✅ in another channel is ignored unless the watcher says the channel is open (a real true, nothing else): nothing is run, read or said', await (async () => {
    human(200, {}); const g = gh.length, n = sent.length, e0 = edits.length;
    const r = [await gen(mid(200)), await gen(mid(200), ASKER, [], { open: 'true' }), await gen(mid(200), ASKER, [], { open: 1 }), await gen(mid(200), ASKER, [], { open: false }), await gen(mid(200), ASKER, [], { canAround: true })];
    const bodies = await Promise.all(r.map(j));
    return bodies.every((x) => x.ignored === 'not an open channel' && !('need' in x)) && gh.length === g && sent.length === n && edits.length === e0; })());
  ok('with open: true only someone who may ask is heard, and the run starts from that message with its source in that channel; the "taking a look" answer goes under the message there, not in the bugs channel', await (async () => {
    human(201, {}); const g = gh.length, n = sent.length, nb = inBugs().length;
    const s = await j(await gen(mid(201), STRANGER, [], { open: true })), same = sent.length === n && gh.length === g, a = await j(await gen(mid(201), ASKER, [], { open: true })), task = JSON.parse(gh[g]?.body.inputs.task || '{}'), said = inGen().at(-1);
    return s.ignored === 'not allowed' && same && a.started === true && gh.length === g + 1 && task.source.ref === `${GEN}:${mid(201)}` && sent.length === n + 1 && inBugs().length === nb
      && said.body.content === BUG_REPLIES.started(a.run) && said.body.message_reference.message_id === mid(201) && said.body.message_reference.channel_id === GEN; })());
  ok('the run\'s outcome is answered under the message in that channel (the draft PR address and a fixed sentence), the record keeps the channel, and a second ✅ starts nothing', await (async () => {
    const rec = JSON.parse(await env.REGISTRY_KV.get(`bug:${mid(201)}`)), nb = inBugs().length, n = sent.length;
    await post('/pr-agent/report', base({ id: rec.run, source: `${GEN}:${mid(201)}`, prUrl: 'https://github.com/z0r0z/tacit/pull/4402' }));
    const said = inGen().at(-1), done = JSON.parse(await env.REGISTRY_KV.get(`bug:${mid(201)}`)), g = gh.length, again = await j(await gen(mid(201), ASKER, [], { open: true }));
    return rec.channel === GEN && said.body.content === BUG_REPLIES.pr('https://github.com/z0r0z/tacit/pull/4402') && said.body.message_reference.channel_id === GEN && said.body.allowed_mentions.replied_user === false && said.body.allowed_mentions.parse.length === 0
      && inBugs().length === nb && sent.length === n + 2 && done.status === 'done' && again.ignored === 'done' && gh.length === g; })());
  ok('the offer to read around the message is made for an open channel (once, for someone who may ask), and the reading is taken with the same checks', await (async () => {
    human(203, {}); const g = gh.length, offer = await j(await gen(mid(203), ASKER, [], { open: true, canAround: true })), none = await j(await gen(mid(203), STRANGER, [], { open: true, canAround: true }));
    const go = await j(await gen(mid(203), ASKER, [], { open: true, around: aroundG({ author: '888888888888888882', text: `${BUG} (two hundred three)` }, [nearG('after', ASKER, 'looking at it', 1)]) })), t = JSON.parse(gh[g]?.body.inputs.task || '{}');
    return offer.need === 'around' && !('need' in none) && go.started === true && t.context?.length === 1 && t.source.ref === `${GEN}:${mid(203)}`; })());
  ok('a message in another channel that reads like a vulnerability gets no run: the security email is named under it, once, and a second ✅ says nothing', await (async () => {
    human(202, { content: 'I found an exploit that lets me drain the pool, details by mail please' }); const g = gh.length, n = inGen().length;
    const a = await j(await gen(mid(202), ASKER, [], { open: true })), told = inGen().at(-1), b = await j(await gen(mid(202), ASKER, [], { open: true }));
    return a.ignored === 'security' && gh.length === g && inGen().length === n + 1 && told.body.content === BUG_REPLIES.securityNoRun && b.ignored === 'security'; })());
  ok('a new post in another channel is still not a report (the bugs routes for new reports stay with the bugs channel, whatever the body says)', await (async () => {
    const n = sent.length, r = await j(await bpost('/bugs/report', { guild: GUILD, channel: GEN, message: mid(210), author: { id: U1 }, text: BUG, open: true }));
    return r.ignored === 'not the bugs channel' && sent.length === n; })());

  // a message that tags the bot (the watcher saw its mention in the text): the same "noted" answer in any channel everyone can read, the review channel told, and a maintainer's own tag is their ✅
  const TAGGER = '444444444444444441', tagBody = (m, o = {}) => ({ guild: GUILD, channel: GEN, message: m, author: { id: TAGGER, roles: [] }, text: 'Could the shop list the FACE collection? A feature request from a member.', tag: true, open: true, ...o });
  const tagpost = (m, o) => bpost('/bugs/report', tagBody(m, o));
  ok('a member\'s tag in another channel is answered "noted" under the message in THAT channel, the review channel is told where it is (silent), the record says it was tagged, and no run starts', await (async () => {
    const g = gh.length, nr = inReview().length, ng = inGen().length, r = await j(await tagpost(mid(300))), rec = JSON.parse(await env.REGISTRY_KV.get(`bug:${mid(300)}`)), said = inGen().at(-1), note = inReview().at(-1);
    return r.status === 'noted' && r.acked === true && inGen().length === ng + 1 && said.body.content === BUG_REPLIES.noted && said.body.message_reference.channel_id === GEN && gh.length === g && inReview().length === nr + 1
      && note.body.content.includes('Tagged in Discord') && note.body.content.includes(`https://discord.com/channels/${GUILD}/${GEN}/${mid(300)}`) && note.body.allowed_mentions.parse.length === 0 && note.body.flags !== 0 && rec.tagged === true && rec.status === 'noted' && rec.channel === GEN; })());
  ok('the same message again, and the same tag without the channel being open (or without `tag`), are ignored: nothing is sent', await (async () => {
    const n = sent.length, dup = await j(await tagpost(mid(300))), closed = await j(await tagpost(mid(301), { open: false })), plainOther = await j(await bpost('/bugs/report', { ...tagBody(mid(302)), tag: undefined })), loose = await j(await tagpost(mid(303), { open: 'yes' }));
    return dup.duplicate === true && closed.ignored === 'not an open channel' && plainOther.ignored === 'not the bugs channel' && loose.ignored === 'not an open channel' && sent.length === n; })());
  ok('a tag in the bugs channel is answered the same way (it needs no `open`), and the review channel is told too', await (async () => {
    const nb = inBugs().length, nr = inReview().length, r = await j(await tagpost(mid(304), { channel: BUGS, open: undefined }));
    return r.status === 'noted' && inBugs().length === nb + 1 && inBugs().at(-1).body.content === BUG_REPLIES.noted && inReview().length === nr + 1 && /Tagged in Discord/.test(inReview().at(-1).body.content); })());
  ok('a tag counts against the same daily limit as a report (3 a person), and a text too short to look at is ignored', await (async () => {
    const x = await j(await tagpost(mid(305))), n = sent.length, over = await j(await tagpost(mid(306))), short = await j(await tagpost(mid(307), { author: { id: '444444444444444442', roles: [] }, text: 'hi' }));
    return x.status === 'noted' && over.ignored === 'limit' && short.ignored === 'too short' && sent.length === n; })());
  ok('a tag that reads like a vulnerability is pointed to the security email, the review channel hears of it as such, and nothing is run', await (async () => {
    const g = gh.length, nr = inReview().length, ng = inGen().length, r = await j(await tagpost(mid(308), { author: { id: '444444444444444443', roles: [] }, text: 'I found an exploit that lets me drain the pool, details by mail please' }));
    return r.status === 'security' && inGen().at(-1).body.content === BUG_REPLIES.security && inGen().length === ng + 1 && inReview().length === nr + 1 && /Security-looking tag/.test(inReview().at(-1).body.content) && !/Tagged in Discord/.test(inReview().at(-1).body.content) && gh.length === g; })());
  ok('when the one who tags may ask for a change, the tag is their ✅: a run starts from the message (its source in that channel), "taking a look" goes under it, and there is no "noted" and no note to the review channel', await (async () => {
    human(310, { author: { id: ASKER, bot: false }, content: 'a feature request: show the sale price in the recent sales list, in TAC and in dollars' });
    const g = gh.length, nr = inReview().length, ng = inGen().length, r = await j(await tagpost(mid(310), { author: { id: ASKER, roles: [] } })), task = JSON.parse(gh[g]?.body.inputs.task || '{}');
    return r.started === true && gh.length === g + 1 && task.source.ref === `${GEN}:${mid(310)}` && inGen().length === ng + 1 && inGen().at(-1).body.content === BUG_REPLIES.started(r.run) && inReview().length === nr; })());
  ok('and that holds for a person with an allowed role, while a maintainer\'s tag in a channel that is not open is ignored like anyone\'s', await (async () => {
    human(311, { author: { id: STRANGER, bot: false } }); const was = env.IMPROVE_ROLE_IDS; env.IMPROVE_ROLE_IDS = ROLE;
    const g = gh.length, withRole = await j(await tagpost(mid(311), { author: { id: STRANGER, roles: [ROLE, 'not-an-id'] } })), closed = await j(await tagpost(mid(312), { author: { id: ASKER, roles: [] }, open: false }));
    env.IMPROVE_ROLE_IDS = was;
    return withRole.started === true && gh.length === g + 1 && closed.ignored === 'not an open channel' && gh.length === g + 1; })()); }


// ---- the review channel's words and the code agent's pull request text go through the team's private pidgin when the host has its translator (env.netspek, from secret files; server/netspek-host.mjs)
{ const { retitleReport, speak } = await import('../worker/src/pr-agent.js');
  const inReview = () => sent.filter((x) => x.url.includes(`/channels/${CH}/`));
  let nrep = 0; const rep = (o = {}) => ({ id: `r-nk${++nrep}`, kind: 'request', status: 'suggestion', title: 'trim the name before greeting', text: 'greet should trim the name', failedGates: ['small: 400 lines'], files: ['src/a.js'], lines: 4, turns: 8, model: 'qwen3.6-35b-a3b-q4', ...o });
  env.netspek = { encode: (s) => `NK(${s})` };
  await post('/pr-agent/report', rep()); const enc = inReview().at(-1).body.content.split('\n');
  ok('with a translator, the free words of a suggestion are written through it (title, what it found, what it needs), and the head line, the file names and the id are not', enc[0] === '**Suggestion** (not a PR) · request · qwen3.6-35b-a3b-q4' && enc[1] === '**NK(trim the name before greeting)**' && enc[2] === '> NK(greet should trim the name)'
    && enc[3] === 'NK(Before this can be a PR: small: 400 lines)' && enc.some((l) => l.startsWith('`src/a.js` · 4 lines')) && /^`n\d{6}-\d+`$/.test(enc.at(-1)), enc);
  await post('/pr-agent/report', rep({ status: 'pr', prUrl: 'https://github.com/z0r0z/tacit/pull/9001', failedGates: [] })); const pr = inReview().at(-1).body.content;
  ok('a draft PR report is the same: the link stays whole, and the first line can still be edited to "Merged" when the PR lands', pr.includes('https://github.com/z0r0z/tacit/pull/9001') && pr.includes('**NK(trim the name before greeting)**') && retitleReport(pr, 'merged', 'r-nk2')?.startsWith('**Merged**'));
  await post('/pr-agent/report', rev({ id: 'v-nkabc1' })); const rv = inReview().at(-1).body.content;
  ok('a review has its findings written through the translator too, and keeps the severity, the file and the line as they are', /\*\*(bug|risk|nit)\*\* `src\/a\.js:\d+` NK\(/.test(rv) && rv.startsWith('**Review**'), rv);
  for (const [label, enc2] of [['no answer', () => null], ['an empty answer', () => ''], ['not a string', () => 7], ['an error', () => { throw new Error('boom'); }]]) {
    env.netspek = { encode: enc2 }; const n0 = inReview().length; await post('/pr-agent/report', rep()); const c = inReview().at(-1).body.content;
    ok(`a translator that gives ${label} leaves the words as they were, and the report is still posted`, inReview().length === n0 + 1 && c.includes('**trim the name before greeting**') && c.includes('> greet should trim the name') && c.includes('Before this can be a PR: small: 400 lines') && !/NK\(/.test(c));
  }
  delete env.netspek; await post('/pr-agent/report', rep()); const plain = inReview().at(-1).body.content;
  ok('with no translator on the host everything is plain, and speak() hands the text back whatever it is given', plain.includes('**trim the name before greeting**') && speak(env, 'a b') === 'a b' && speak(null, 'a b') === 'a b' && speak({ netspek: { encode: () => 'x' } }, 'a') === 'x' && speak({ netspek: {} }, undefined) === '');
  // the endpoint the runner asks (GitHub Actions has no translator)
  const nk = (body, secret = SECRET) => post('/pr-agent/netspek', body, secret);
  ok('the encode route refuses a missing or wrong secret', (await nk({ texts: ['a b'] }, null)).status === 401 && (await nk({ texts: ['a b'] }, 'x'.repeat(40))).status === 401);
  ok('and says 503 when the host has no translator, nothing else', (await nk({ texts: ['a b'] })).status === 503);
  env.netspek = { encode: (s) => `NK(${s})` };
  const good = await nk({ texts: ['the title', 'the body\n\nwith two lines'] }), gj = await good.json();
  ok('with one it gives back the texts, written, in the same order', good.status === 200 && gj.ok === true && gj.texts.length === 2 && gj.texts[0] === 'NK(the title)' && gj.texts[1] === 'NK(the body\n\nwith two lines)' && /no-store/.test(good.headers.get('cache-control') || ''));
  const bad = [{}, { texts: 'a b' }, { texts: [] }, { texts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, { texts: [7] }, { texts: ['  '] }, { texts: ['x'.repeat(8001)] }, { texts: ['x'.repeat(7000), 'y'.repeat(7000), 'z'.repeat(3000)] }, [], null];
  const badStatus = []; for (const b of bad) badStatus.push((await nk(b)).status);
  ok('a body that is not 1 to 6 texts of words, each up to 8000 characters (16000 together), is refused (400)', badStatus.every((x) => x === 400), badStatus);
  ok('a body over 20000 characters is refused (413)', (await nk({ texts: ['a b'], pad: 'x'.repeat(20001) })).status === 413);
  env.netspek = { encode: (s) => (s === 'b b' ? null : `NK(${s})`) };
  ok('a text the translator cannot write answers 502 and sends none of them', (await nk({ texts: ['a a', 'b b'] })).status === 502);
  env.netspek = { encode: () => { throw new Error('boom'); } };
  ok('a translator that throws answers 502 as well', (await nk({ texts: ['a a'] })).status === 502);
  delete env.netspek; }


// ---- a run that made its change but left a step only a maintainer can take: the report says so and tags the people who may ask
{ const inReview = () => sent.filter((x) => x.url.includes(`/channels/${CH}/`));
  let na = 0; const rep = (o = {}) => ({ id: `r-ad${++na}`, kind: 'request', status: 'pr', title: 'list FACE on the shop', text: '', failedGates: [], files: ['dapp/shop/cards.js'], lines: 4, prUrl: 'https://github.com/z0r0z/tacit/pull/9100', turns: 8, model: 'qwen3.6-35b-a3b-q4', ...o });
  const was = env.IMPROVE_USER_IDS; env.IMPROVE_USER_IDS = `${ASKER},${STRANGER}`;
  await post('/pr-agent/report', rep({ admin: 'allow the collection on the shop from the multisig' })); const m1 = inReview().at(-1).body;
  ok('a report with an admin step shows it and tags the people who may ask: their mention is the only one allowed, and the message is no longer silent', m1.content.includes('Needs a maintainer: allow the collection on the shop from the multisig') && m1.content.includes(`<@${ASKER}>`) && m1.content.includes(`<@${STRANGER}>`)
    && m1.allowed_mentions.parse.length === 0 && m1.allowed_mentions.users.join() === `${ASKER},${STRANGER}` && m1.flags === 0, m1);
  await post('/pr-agent/report', rep()); const m2 = inReview().at(-1).body;
  ok('one without stays as quiet as before: no line, no mention, the silent flag', !/Needs a maintainer/.test(m2.content) && !/<@/.test(m2.content) && !('users' in m2.allowed_mentions) && m2.flags !== 0);
  env.IMPROVE_USER_IDS = 'not-an-id,' + '1'.repeat(30) + `,${ASKER}`; await post('/pr-agent/report', rep({ admin: 'deploy it' })); const m3 = inReview().at(-1).body;
  ok('only real ids are tagged (and at most three)', m3.allowed_mentions.users.join() === ASKER && (m3.content.match(/<@/g) || []).length === 1);
  env.IMPROVE_USER_IDS = ['111111111111111111', '222222222222222222', '333333333333333333', '444444444444444444', '555555555555555555'].join(','); await post('/pr-agent/report', rep({ admin: 'deploy it' })); const m3b = inReview().at(-1).body;
  ok('at most three people are tagged, the first three named', m3b.allowed_mentions.users.join() === '111111111111111111,222222222222222222,333333333333333333' && (m3b.content.match(/<@/g) || []).length === 3);
  env.IMPROVE_USER_IDS = ''; await post('/pr-agent/report', rep({ admin: 'deploy it' })); const m4 = inReview().at(-1).body;
  ok('with nobody to tag the step is still said, quietly', m4.content.includes('Needs a maintainer: deploy it') && !/<@/.test(m4.content) && m4.flags !== 0);
  env.IMPROVE_USER_IDS = ASKER; env.netspek = { encode: (s) => `NK(${s})` }; await post('/pr-agent/report', rep({ admin: 'allow it' })); const m5 = inReview().at(-1).body;
  ok('with the translator the step is written through it and the mention is not', m5.content.includes('NK(Needs a maintainer: allow it)') && m5.content.includes(`<@${ASKER}>`) && !m5.content.includes(`NK(<@`));
  delete env.netspek;
  const long = parseReport(rep({ admin: ` ${'x'.repeat(600)} link https://evil.example/x @everyone` })).report, none = parseReport(rep()).report;
  ok('the report body keeps the step cleaned (no link, no mention) and bounded (300), and an absent one as empty', long.admin.length === 300 && none.admin === '' && !/evil|@everyone/.test(parseReport(rep({ admin: 'see https://evil.example/x @everyone' })).report.admin));
  env.IMPROVE_USER_IDS = was; }

globalThis.fetch = realFetch; server.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
