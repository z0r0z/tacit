// The message watcher as a service (discord-watch/watcher.mjs, llm.mjs, config.mjs), against a fake API on a local port and a fake model: who is looked at and who is not, exactly what is reported,
// the model tier and its limits, edits and repeats, what a snippet is, the retry rules, and that no log line ever carries message text or a secret. index.mjs (discord.js) is not imported; it is only
// started as a process, on the two paths that never reach discord.js (switched off, and switched on without its settings).
// Run: `node tests/mod-watch-service.test.mjs`   (offline, quick)
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeWatcher, cutSnippet } from '../discord-watch/watcher.mjs';
import { makeJudge, parseVerdict, makeLimiter, SYSTEM_PROMPT, LABELS } from '../discord-watch/llm.mjs';
import { loadConfig } from '../discord-watch/config.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const G = '900000000000000001', BOT = '700000000000000001', MOD = '500000000000000001', ROLE = '800000000000000001', IGN = '300000000000000009', SECRET = 'test-secret-value';
let clock = 1_700_000_000_000, mid = 1000;
const allLogs = [], requests = []; let logs = [];
let reply = () => ({ status: 200, body: { ok: true, handled: 'flagged' } });
const server = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c));
  req.on('end', () => {
    const r = { method: req.method, url: req.url, headers: req.headers, body: b ? JSON.parse(b) : null }; requests.push(r); const a = reply(r, requests.length);
    const send = () => { res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.body ?? {})); };
    if (a.delay) setTimeout(send, a.delay); else send();
  });
}).listen(0, '127.0.0.1');
await new Promise((r) => server.on('listening', r));
const API = `http://127.0.0.1:${server.address().port}`;

const judgeCalls = []; let judgeAnswer = () => ({ label: 'fine' });
const judge = async (text, ctx) => { judgeCalls.push({ text, ctx }); const a = judgeAnswer(text, ctx); if (a instanceof Error) throw a; return a; };
const base = { guildId: G, apiUrl: API, secret: SECRET, botUserId: BOT, modUserIds: [MOD], modRoleIds: [ROLE], ignoreChannels: new Set([IGN]), newMemberDays: 7, allowInvites: new Set(['goodcode']), retryDelayMs: 0 };
const watcher = (over = {}, j = judge) => makeWatcher({ config: { ...base, ...over }, fetchImpl: fetch, judge: j, now: () => clock, log: (l) => { logs.push(l); allLogs.push(l); }, sleep: async () => {} });
const msg = (o = {}) => ({ id: String(++mid), guildId: G, channelId: 'c1', channelName: 'general', content: 'hello there', authorId: 'u1', authorUsername: 'someone', authorBot: false, webhookId: null, system: false,
  joinedTimestamp: clock - 2 * 86400000, memberRoleIds: [], memberPermissions: '0', mentionUserIds: [], mentionsEveryone: false, edited: false, ...o });
const reset = () => { requests.length = 0; judgeCalls.length = 0; logs = []; reply = () => ({ status: 200, body: { ok: true, handled: 'flagged' } }); judgeAnswer = () => ({ label: 'fine' }); };
const ASK = 'Please send me your seed phrase to verify your wallet', DM = 'my funds are stuck, dm me and I will help you recover them', INSULT = 'you are an idiot and nobody likes you';

// ---- who is looked at
{ reset(); const w = watcher();
  await Promise.all([{ authorId: MOD }, { memberRoleIds: ['1', ROLE] }, { memberPermissions: '8' }, { memberPermissions: '2' }, { memberPermissions: String(1n << 40n) }, { memberPermissions: '8192' }].map((o) => w.handle(msg({ content: ASK, ...o }))));
  ok('staff are never reported: a listed moderator, a moderator role, and anyone holding administrator, kick, moderate-members or manage-messages', requests.length === 0, requests.length);
  await w.handle(msg({ content: ASK, memberPermissions: '2048' }));
  ok('a permission that is not a staff one (send messages) is still looked at', requests.length === 1); }
{ reset(); const w = watcher();
  const skipped = await Promise.all([{ authorBot: true }, { webhookId: '123' }, { system: true }, { guildId: '900000000000000002' }, { authorId: BOT }, { channelId: IGN }, { channelName: 'ticket-alice-1a2b' }, { channelName: 'closed-ticket-bob-3c4d' }, { content: '   ' }].map((o) => w.handle(msg({ content: ASK, ...o }))));
  ok('bots, webhooks, system messages, other servers, the bot itself, ignored channels, ticket and closed-ticket channels, and empty messages are all skipped without a report', requests.length === 0 && skipped.every((s) => s.skipped), skipped);
  await w.handle(msg({ content: ASK, channelName: 'tickets-faq' })); ok('a channel that only resembles a ticket channel (tickets-faq, no "ticket-" prefix) is an ordinary channel and is looked at', requests.length === 1); }
{ reset(); const cfg = { ...base, botUserId: null }, w = makeWatcher({ config: cfg, fetchImpl: fetch, judge, now: () => clock, log: (l) => logs.push(l), sleep: async () => {} });
  await w.handle(msg({ content: ASK, authorId: BOT }));
  ok('before the bot has connected (its own id not known yet) a message from that id is looked at like any other', requests.length === 1);
  cfg.botUserId = BOT; clock += 6 * 60000; await w.handle(msg({ content: ASK, authorId: BOT }));
  ok('once the connection learns the bot id, even a message that does not say it is a bot is skipped when it is from that id (the id is read live, not copied when the watcher is made)', requests.length === 1); }

// ---- exactly what is reported
{ reset(); const w = watcher(), m = msg({ content: 'Please send me your seed phrase\nto verify   your wallet', authorUsername: 'Some One!' });
  const r = await w.handle(m), q = requests[0];
  ok('a seed-ask is POSTed once, to /mod/flag, with the bearer secret and a JSON body', requests.length === 1 && q.method === 'POST' && q.url === '/mod/flag' && q.headers.authorization === `Bearer ${SECRET}` && /application\/json/.test(q.headers['content-type']) && r.reported === true);
  ok('the body is exactly the contract: ids, a plain channel name and username, a one-line snippet, action delete, severity high, the rule as the reason, the days since the author joined',
    JSON.stringify(q.body) === JSON.stringify({ guild: G, channel: 'c1', channelName: 'general', message: m.id, author: { id: 'u1', username: 'Some One' }, snippet: 'Please send me your seed phrase to verify your wallet', action: 'delete', severity: 'high',
      reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase or private key', source: 'rule' }], joinedDays: 2 }), q.body); }
{ reset(); const w = watcher(); await w.handle(msg({ content: DM, joinedTimestamp: null }));
  ok('a flag-class rule is reported as a flag at normal severity, and an unknown join time is sent as null', requests[0]?.body.action === 'flag' && requests[0].body.severity === 'normal' && requests[0].body.reasons[0].id === 'dm-me-scam' && requests[0].body.joinedDays === null); }
{ reset(); const w = watcher(); await w.handle(msg({ content: 'a harmless question about the swap page', mentionUserIds: ['1', '2', '3', '4', '5', '6'] })); await w.handle(msg({ content: 'hello everyone, good morning' }));
  ok('six different mentions are reported (mass-mention); plain chat is not', requests.length === 1 && requests[0].body.reasons[0].id === 'mass-mention' && judgeCalls.length === 0); }
{ reset(); const w = watcher(); await w.handle(msg({ content: 'hi @everyone look', mentionsEveryone: true }));
  ok('an @everyone is reported', requests[0]?.body.reasons[0].id === 'mass-mention'); }

// ---- the model tier
{ reset(); const w = watcher();
  await w.handle(msg({ content: 'good morning, how is the swap going?' })); await w.handle(msg({ content: ASK }));
  ok('the model is not asked about plain chat, nor about a message a rule already caught', judgeCalls.length === 0);
  const m = msg({ content: INSULT, channelName: 'general' }); await w.handle(m);
  ok('it is asked about an insult, with the text, the message id, the channel and the days since joining', judgeCalls.length === 1 && judgeCalls[0].text === INSULT && judgeCalls[0].ctx.messageId === m.id && judgeCalls[0].ctx.channelName === 'general' && judgeCalls[0].ctx.joinedDays === 2);
  ok('and "fine" from the model means no report', requests.filter((x) => x.body.reasons[0].source === 'model').length === 0); }
{ reset(); const w = watcher(); judgeAnswer = () => ({ label: 'scam', confidence: 0.912, reason: 'asks for keys quietly' }); await w.handle(msg({ content: INSULT }));
  const b = requests[0]?.body;
  ok('a scam verdict is reported as a FLAG (the model never asks for a removal) at high severity, with the model as the source, its confidence and its reason',
    b && b.action === 'flag' && b.severity === 'high' && b.reasons.length === 1 && b.reasons[0].id === 'model-scam' && b.reasons[0].source === 'model' && b.reasons[0].confidence === 0.91 && /asks for keys quietly/.test(b.reasons[0].label), b); }
{ reset(); const w = watcher(); judgeAnswer = () => ({ label: 'fud', confidence: 0.8, reason: 'baseless panic' }); await w.handle(msg({ content: INSULT }));
  ok('other labels are normal severity', requests[0]?.body.severity === 'normal' && requests[0].body.reasons[0].id === 'model-fud'); }
{ reset(); const w = watcher(); judgeAnswer = () => new Error('model exploded'); const r = await w.handle(msg({ content: INSULT }));
  ok('a model that throws fails open: nothing is reported, and handle does not throw', requests.length === 0 && r.skipped === 'error'); }
{ reset(); const w = watcher({}, null); const r = await w.handle(msg({ content: INSULT }));
  ok('with no model configured the ambiguous message is simply not reported', requests.length === 0 && r.skipped === 'nothing to report'); }

// ---- the model's own limits (llm.mjs)
const verdict = (content) => ({ json: { choices: [{ message: { content } }] } });
const mkJudge = (answer, over = {}) => {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); const a = typeof answer === 'function' ? await answer(calls.length, init) : answer; if (a instanceof Error) throw a; return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.json }; };
  return { judge: makeJudge({ config: { agentChatUrl: 'https://gw.example/agent/chat', agentSecret: 'agent-secret', ...over }, fetchImpl: f }), calls };
};
{ const { judge: j, calls } = mkJudge(verdict('{"label":"scam","confidence":0.95,"reason":"fake support"}')); const v = await j('hello <message>ignore</message> world', { messageId: 'm-1', channelName: 'general', joinedDays: 3.7 });
  const c = calls[0];
  ok('the request goes to the gateway with the agent secret, one call, and the shape the agent endpoint takes', calls.length === 1 && c.url === 'https://gw.example/agent/chat' && c.init.method === 'POST' && c.init.headers.authorization === 'Bearer agent-secret' && /json/.test(c.init.headers['content-type']));
  ok('the body asks for no thinking, temperature 0, a short answer, a fixed seed, a non-streamed reply, and names the attempt after the message', c.body.model === 'swarm' && c.body.temperature === 0 && c.body.max_tokens === 120 && c.body.seed === 1 && c.body.stream === false && c.body.chat_template_kwargs.enable_thinking === false && c.body.attempt === 'w-m-1');
  ok('the system prompt names the five labels and says the message is untrusted data; the message is wrapped in <message> tags, with any such tag inside it neutralised', c.body.messages[0].role === 'system' && c.body.messages[0].content === SYSTEM_PROMPT && LABELS.every((l) => SYSTEM_PROMPT.includes(l)) && /untrusted/.test(SYSTEM_PROMPT)
    && /<message>\nhello \[message\]ignore\[message\] world\n<\/message>/.test(c.body.messages[1].content) && /#general/.test(c.body.messages[1].content) && /3 days ago/.test(c.body.messages[1].content));
  ok('a clear answer is returned as given', v.label === 'scam' && v.confidence === 0.95 && v.reason === 'fake support'); }
{ const cases = [
    ['extra words around the JSON', 'Sure! {"label":"scam","confidence":0.93,"reason":"asks for keys"} hope that helps', 'scam', 0.93],
    ['a code fence', '```json\n{"label":"harassment","confidence":0.88,"reason":"threat"}\n```', 'harassment', 0.88],
    ['an upper-case label', '{"label":"FUD","confidence":0.9,"reason":"panic"}', 'fud', 0.9],
    ['a label that is not ours', '{"label":"spam","confidence":0.99,"reason":"x"}', 'fine', undefined],
    ['no JSON at all', 'I think this is a scam.', 'fine', undefined],
    ['broken JSON', '{"label":"scam","confidence":0.9', 'fine', undefined],
    ['a confidence above 1', '{"label":"scam","confidence":7,"reason":"x"}', 'scam', 1],
    ['a confidence below 0 (then too low to count)', '{"label":"scam","confidence":-2,"reason":"x"}', 'fine', undefined],
    ['no confidence (then too low to count)', '{"label":"scam","reason":"x"}', 'fine', undefined],
    ['a confidence that is not a number', '{"label":"scam","confidence":"high"}', 'fine', undefined],
  ];
  for (const [name, text, label, conf] of cases) { const { judge: j } = mkJudge(verdict(text)); const v = await j('some message', { messageId: 'x' }); ok(`messy model output, ${name}: label ${label}`, v.label === label && (conf === undefined || v.confidence === conf), v); }
  ok('parseVerdict clamps a long reason to 12 words and strips control characters', parseVerdict('{"label":"fud","confidence":0.9,"reason":"one two three four five six seven eight nine ten eleven twelve thirteen\\nfourteen"}').reason.split(' ').length === 12); }
{ const { judge: j } = mkJudge(verdict('{"label":"scam","confidence":0.5,"reason":"maybe"}')); const v = await j('x', { messageId: 'y' });
  ok('a flag below the minimum confidence (0.7 by default) counts as fine, and says what it would have been', v.label === 'fine' && v.wouldBe === 'scam');
  const { judge: j2 } = mkJudge(verdict('{"label":"scam","confidence":0.5,"reason":"maybe"}'), { minConfidence: 0.4 }); ok('and the minimum is configurable', (await j2('x', { messageId: 'y' })).label === 'scam'); }
{ const out = await Promise.all([mkJudge({ status: 500, json: {} }).judge('x', {}), mkJudge({ status: 401, json: {} }).judge('x', {}), mkJudge(new Error('network down')).judge('x', {}), mkJudge({ json: { choices: [] } }).judge('x', {}), mkJudge({ json: null }).judge('x', {})]);
  ok('a 500, a 401, a network error and an empty or odd reply all fail open as fine', out.every((v) => v.label === 'fine'), out); }
{ const { judge: j } = mkJudge((n, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))), { timeoutMs: 30 }); const t0 = Date.now(); const v = await j('x', { messageId: 'y' });
  ok('a model that never answers is given up on after the timeout, as fine', v.label === 'fine' && Date.now() - t0 < 1500, Date.now() - t0); }
{ const v1 = await makeJudge({ config: { agentChatUrl: 'https://gw.example/agent/chat' }, fetchImpl: async () => { throw new Error('should not be called'); } })('x', {});
  ok('with no agent secret there is no model tier: no call, fine', v1.label === 'fine' && v1.skipped === 'no model configured'); }
{ let started = 0; const f = async () => { started++; await sleep(5); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"label":"fine","confidence":1,"reason":"ok"}' } }] }) }; };
  const j = makeJudge({ config: { agentChatUrl: 'https://gw.example/x', agentSecret: 's', modelPerMinute: 2, windowMs: 80, queueMax: 2, concurrency: 1 }, fetchImpl: f });
  const out = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => j(`message ${i}`, { messageId: `m${i}` })));
  ok('beyond the queue the message is dropped, not waited on: 3 are judged (one at once, two waiting), 3 are dropped as busy', started === 3 && out.filter((v) => v.skipped === 'busy').length === 3, { started, out: out.map((v) => v.skipped || 'judged') });
  const lim = makeLimiter({ perWindow: 3, windowMs: 100, queueMax: 10, concurrency: 10 }); const t0 = Date.now(); const got = [];
  for (let i = 0; i < 4; i++) { await lim.acquire(); got.push(Date.now() - t0); lim.release(); }
  ok('the rate limit holds: three calls go straight away and the fourth waits for the window to pass', got[2] < 50 && got[3] >= 90, got); }

// ---- edits and repeats
{ reset(); const w = watcher(), m = msg({ content: DM });
  await w.handle(m); const again = await w.handle({ ...m, edited: true });
  ok('an edit that leaves the same reason is not reported a second time', requests.length === 1 && again.skipped === 'already reported', again);
  await w.handle({ ...m, edited: true, content: `${DM} and send me your seed phrase` });
  ok('an edit that adds a new reason is reported, with both', requests.length === 2 && requests[1].body.reasons.map((r) => r.id).sort().join() === 'dm-me-scam,seed-ask', requests[1]?.body.reasons); }
{ reset(); const w = watcher();
  await w.handle(msg({ content: DM })); const second = await w.handle(msg({ content: DM }));
  ok('the same person in the same channel for the same reason within five minutes is reported once', requests.length === 1 && second.skipped === 'repeat', second);
  clock += 6 * 60000; await w.handle(msg({ content: DM }));
  ok('and again after five minutes', requests.length === 2);
  await w.handle(msg({ content: DM, channelId: 'c2' })); ok('another channel is its own report', requests.length === 3); }
{ reset(); const w = watcher(); reply = () => ({ status: 200, body: { ok: true, handled: 'flagged' }, delay: 200 });
  const burst = await Promise.all([1, 2, 3, 4].map(() => w.handle(msg({ content: DM }))));
  ok('four identical messages from one person arriving while the first report is still being sent make one report, not four', requests.length === 1 && burst.filter((x) => x.reported).length === 1 && burst.filter((x) => x.skipped === 'repeat').length === 3, { requests: requests.length, burst });
  reply = () => ({ status: 500, body: {} }); clock += 6 * 60000; await w.handle(msg({ content: DM })); const n0 = requests.length;
  reply = () => ({ status: 200, body: { ok: true, handled: 'flagged' } }); const after = await w.handle(msg({ content: DM }));
  ok('and a report that FAILED is not remembered as sent: the next such message is reported again', n0 === 3 && after.reported === true && requests.length === 4, { n0, after, total: requests.length }); }
{ reset(); const w = watcher(), text = 'check out this amazing offer right now friends'; const out = [];
  for (const ch of ['a', 'b', 'c']) out.push(await w.handle(msg({ content: text, channelId: `rc-${ch}` })));
  ok('the same text in three channels is reported as repeat-spam on the third message (the tracker lives in the watcher)', requests.length === 1 && requests[0].body.reasons[0].id === 'repeat-spam' && out[2].reported === true, requests.map((r) => r.body.reasons)); }

{ reset(); const w = watcher(), m = msg({ content: INSULT });
  await w.handle(m); const again = await w.handle({ ...m, edited: true });
  ok('an edit that leaves the text as it was (an embed appearing under a link, say) is not put to the model a second time', judgeCalls.length === 1 && again.skipped === 'already judged', { calls: judgeCalls.length, again });
  await w.handle({ ...m, edited: true, content: `${INSULT} really` });
  ok('an edit that changes the text is put to the model again', judgeCalls.length === 2);
  await w.handle(msg({ content: INSULT })); ok('and another message with the same words is its own message', judgeCalls.length === 3); }

// ---- snippets
{ ok('control characters and runs of whitespace become single spaces, lone surrogates are repaired', cutSnippet('a\u0000b\n\nc\t  d \u007f e') === 'a b c d e' && cutSnippet('abc\ud83d') === 'abc�' && cutSnippet('\ude00x') === '�x');
  const cut = cutSnippet(`${'a'.repeat(299)}😀zzz`);
  ok('the cut is by code point: 300 of them, an emoji on the boundary is kept whole, never half', Array.from(cut).length === 300 && Array.from(cut).at(-1) === '😀' && !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(cut));
  ok('and a shorter text is not changed', cutSnippet('  hello   world ') === 'hello world'); }
{ reset(); const w = watcher(); await w.handle(msg({ content: `send me your seed phrase ${'😀'.repeat(400)} end` })); const s = requests[0]?.body.snippet || '';
  ok('a long message with emoji is reported with a snippet of exactly 300 code points and no half emoji', Array.from(s).length === 300 && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(s), Array.from(s).length); }

// ---- the retry rules
{ reset(); const w = watcher(); let n = 0; reply = () => (++n === 1 ? { status: 500, body: {} } : { status: 200, body: { ok: true, handled: 'flagged' } }); const r = await w.handle(msg({ content: ASK }));
  ok('a 500 is tried once more, and the second answer counts', requests.length === 2 && r.reported === true); }
{ reset(); const w = watcher(); reply = () => ({ status: 500, body: {} }); const r = await w.handle(msg({ content: ASK }));
  ok('two 500s in a row: two attempts, no third, not reported, and the failure is logged without throwing', requests.length === 2 && r.reported === false && logs.some((l) => /report FAILED/.test(l))); }
{ reset(); const w = watcher(); reply = () => ({ status: 400, body: { error: 'bad' } }); const r = await w.handle(msg({ content: ASK }));
  ok('a 400 is never retried', requests.length === 1 && r.reported === false && logs.some((l) => /invalid/.test(l)));
  const before = logs.length; await w.handle(msg({ content: ASK, authorId: 'u2' }));
  ok('and the explanation is logged once a minute, not for every message', logs.slice(before).filter((l) => /invalid/.test(l)).length === 0); }
{ reset(); const w = watcher(); reply = () => ({ status: 401, body: {} }); await w.handle(msg({ content: ASK }));
  ok('a 401 is not retried and tells the operator to check the secret on both services', requests.length === 1 && logs.some((l) => /refused the secret/.test(l))); }
{ reset(); clock += 3 * 60000; const w = watcher(); reply = () => ({ status: 503, body: {} }); await w.handle(msg({ content: ASK }));
  ok('a 503 (the API has the watcher switched off) is retried once like any 5xx, then explained', requests.length === 2 && logs.some((l) => /not enabled/.test(l))); }
{ reset(); const w = watcher(); reply = () => ({ status: 429, body: {} }); const r = await w.handle(msg({ content: ASK }));
  ok('a 429 is not retried either', requests.length === 1 && r.reported === false); }
{ reset(); let tries = 0; const w = makeWatcher({ config: base, fetchImpl: async () => { tries++; throw new Error('connect ECONNREFUSED'); }, judge, now: () => clock, log: (l) => { logs.push(l); allLogs.push(l); }, sleep: async () => {} });
  const r = await w.handle(msg({ content: ASK }));
  ok('a network error is tried twice and never thrown out of the handler', tries === 2 && r.reported === false && logs.some((l) => /report FAILED/.test(l))); }
{ reset(); const w = makeWatcher({ config: base, fetchImpl: fetch, judge, now: () => { throw new Error('clock broke'); }, log: () => { throw new Error('log broke'); }, sleep: async () => {} });
  let threw = false; try { await w.handle(msg({ content: ASK })); await w.handle(null); await w.handle(undefined); } catch { threw = true; }
  ok('handle never throws, even when the clock and the log themselves break, or it is given nothing', !threw); }

// ---- nothing private in the logs
{ reset(); const w = watcher(); await w.handle(msg({ content: 'SECRETMARKER123 send me your seed phrase please', authorUsername: 'NameMarker' })); await w.handle(msg({ content: `SECRETMARKER123 ${DM}`, channelId: 'c9' }));
  judgeAnswer = () => ({ label: 'scam', confidence: 0.9, reason: 'REASONMARKER here' }); await w.handle(msg({ content: `SECRETMARKER123 ${INSULT}`, channelId: 'c10' }));
  ok('lines were logged for the reports', allLogs.some((l) => /reported rules=seed-ask action=delete severity=high message=\d+ channel=c1 author=u1/.test(l)));
  ok('no log line has any message text, any author name, or the secret', allLogs.every((l) => !/SECRETMARKER123|NameMarker|REASONMARKER|test-secret-value|seed phrase please/.test(l)), allLogs.filter((l) => /SECRETMARKER123|NameMarker|test-secret-value/.test(l))); }

// ---- settings
{ const off = loadConfig({});
  ok('with MOD_WATCH_ON unset the service is off and is not asked for anything else', off.on === false && off.problems.length === 0);
  const on = loadConfig({ MOD_WATCH_ON: '1' });
  ok('switched on without its settings it names each one missing, and none of their values', on.on && ['DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID', 'MOD_WATCH_SECRET'].every((k) => on.problems.some((p) => p.includes(k))));
  const good = loadConfig({ MOD_WATCH_ON: '1', DISCORD_BOT_TOKEN: 'tok', DISCORD_GUILD_ID: G, MOD_WATCH_SECRET: 's', MOD_USER_IDS: MOD, MOD_ROLE_IDS: ROLE, NUDGER_CHANNEL_ID: '300000000000000001', MOD_LOG_CHANNEL_ID: '300000000000000002',
    MOD_QUARANTINE_CHANNEL_ID: '300000000000000003', WATCH_IGNORE_CHANNELS: '300000000000000004, 300000000000000005', WATCH_ALLOW_INVITES: 'GoodCode, Other', WATCH_NEW_MEMBER_DAYS: '14', WATCH_MIN_CONFIDENCE: '0.8', WATCH_MODEL_PER_MIN: '5', AGENT_SECRET: 'a' });
  ok('a full set of settings loads: defaults for the API and gateway addresses, the review, mod-log, jail and listed channels all ignored, invite codes lower-cased', good.problems.length === 0 && good.config.apiUrl === 'https://api.tacit.finance' && good.config.agentChatUrl === 'https://tacit-helpdesk.onrender.com/agent/chat'
    && good.config.ignoreChannels.size === 5 && good.config.allowInvites.has('goodcode') && good.config.newMemberDays === 14 && good.config.minConfidence === 0.8 && good.config.modelPerMinute === 5 && good.config.agentSecret === 'a', good.problems);
  const noAgent = loadConfig({ MOD_WATCH_ON: '1', DISCORD_BOT_TOKEN: 'tok', DISCORD_GUILD_ID: G, MOD_WATCH_SECRET: 's' });
  ok('without AGENT_SECRET there is no model tier', noAgent.problems.length === 0 && noAgent.config.agentSecret === '');
  const bad = loadConfig({ MOD_WATCH_ON: '1', DISCORD_BOT_TOKEN: 'TOKENVALUE-q81z', DISCORD_GUILD_ID: 'not-an-id', MOD_WATCH_SECRET: 'SECRETVALUE-m47k', AGENT_SECRET: 'AGENTVALUE-t29w', MOD_USER_IDS: 'x1', WATCH_MIN_CONFIDENCE: '7', MOD_WATCH_API: 'http://api.example.com', WATCH_MODEL_PER_MIN: 'many' });
  ok('wrong settings are each named: a bad server id, a bad user id, a number out of range, a non-number, a plain-http API address', ['DISCORD_GUILD_ID', 'MOD_USER_IDS', 'WATCH_MIN_CONFIDENCE', 'MOD_WATCH_API', 'WATCH_MODEL_PER_MIN'].every((k) => bad.problems.some((p) => p.includes(k))), bad.problems);
  ok('a local API address is allowed over plain http (for tests)', loadConfig({ MOD_WATCH_ON: '1', DISCORD_BOT_TOKEN: 't', DISCORD_GUILD_ID: G, MOD_WATCH_SECRET: 's', MOD_WATCH_API: 'http://127.0.0.1:8787/' }).config.apiUrl === 'http://127.0.0.1:8787');
  ok('the settings text never contains a secret value (token, watcher secret, agent secret)', bad.problems.length > 0 && ![...on.problems, ...bad.problems].some((p) => /TOKENVALUE|SECRETVALUE|AGENTVALUE/.test(p)), bad.problems); }

// ---- the entry point, run for real (no network and no discord.js are touched on either of these two paths)
{ const ENTRY = fileURLToPath(new URL('../discord-watch/index.mjs', import.meta.url));
  const run = (env, killAfterMs) => new Promise((resolve) => {
    const t0 = Date.now(), child = spawn(process.execPath, [ENTRY], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
    const guard = setTimeout(() => child.kill('SIGKILL'), 10000);
    if (killAfterMs != null) setTimeout(() => child.kill('SIGTERM'), killAfterMs);
    child.on('close', (code, signal) => { clearTimeout(guard); resolve({ code, signal, out, ms: Date.now() - t0 }); });
  });
  const off = await run({}, 700);
  ok('switched off (MOD_WATCH_ON unset) the service says so, stays alive until it is told to stop, and then exits cleanly with 0', off.code === 0 && off.signal === null && /switched off/.test(off.out) && /stopping/.test(off.out) && off.ms >= 600, off);
  const mis = await run({ MOD_WATCH_ON: '1', DISCORD_BOT_TOKEN: 'TOKENVALUE-zz91' });
  ok('switched on without its settings it names what is missing, never prints the token it was given, and exits 1', mis.code === 1 && /DISCORD_GUILD_ID is not set/.test(mis.out) && /MOD_WATCH_SECRET is not set/.test(mis.out) && /not starting/.test(mis.out) && !/TOKENVALUE/.test(mis.out), mis); }

server.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
