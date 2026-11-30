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
import { parseReport, renderReport, cleanText, parseTarget, parseReport as pr, looksLikeSecurity, BUG_REPLIES } from '../worker/src/pr-agent.js';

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
ok('a suggestion says it is not a PR and why it was held back, with no link and no ping', r2.ok && sug.content.includes('not a PR') && sug.content.includes('Held back by') && !sug.content.includes('evil.example') && sug.content.includes('[link]') && sug.content.includes('@​everyone') && sug.allowed_mentions.parse.length === 0);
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
  ok('a run that found no safe change is answered with the fixed sentence, a run that could not run is answered with that and leaves the report free for another ✅', await (async () => {
    const A = await j(await approve(mid(3)).then(() => report(mid(50), `${BUG} (fifty)`, '333333333333333333'))); void A;
    const runOf = async (m) => JSON.parse(await env.REGISTRY_KV.get(`bug:${m}`)).run;
    const r3 = await runOf(mid(3)); await post('/pr-agent/report', base({ id: r3, status: 'suggestion', prUrl: 'https://github.com/z0r0z/tacit/pull/4401', source: `${BUGS}:${mid(3)}` })); const none = inBugs().at(-1);   // (even with an address, only a status of pr is told as a PR)
    const r20 = await runOf(mid(20)); await post('/pr-agent/report', base({ id: r20, status: 'error', prUrl: '', source: `${BUGS}:${mid(20)}` })); const failed = inBugs().at(-1);
    const g = gh.length, again = await j(await approve(mid(20)));
    return none.body.content === BUG_REPLIES.none && failed.body.content === BUG_REPLIES.failed && again.started === true && gh.length === g + 1; })());
  ok('a report that names a message with no record, or an old run of a message that is running another one, or has no source, is not answered in the channel', await (async () => {
    const n = inBugs().length, now = JSON.parse(await env.REGISTRY_KV.get(`bug:${mid(20)}`)).run;
    await post('/pr-agent/report', base({ id: 'b-old111', source: `${BUGS}:${mid(20)}` })); await post('/pr-agent/report', base({ id: 'b-old222', source: `${BUGS}:${mid(99)}` })); await post('/pr-agent/report', base({ id: 'b-old333', source: '' })); await post('/pr-agent/report', base({ id: 'b-old444', source: `${U1}:${mid(20)}` }));
    return inBugs().length === n && now !== 'b-old111'; })()); }

globalThis.fetch = realFetch; server.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
