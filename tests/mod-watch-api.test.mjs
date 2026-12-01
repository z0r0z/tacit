// The API side of the message watcher, on the REAL worker over an in-memory store (Discord's API is the only thing stood in, and every call to it is recorded):
//   POST /mod/flag: only with the watcher's secret, strictly validated, one notice per message and per offence, a flood cap, a notice in the mod-log with buttons (silent unless it is serious),
//   and automatic removal ONLY when MOD_WATCH_AUTODELETE=1 and only for a report that asks for it; the buttons (remove and warn, remove and time out, ignore, wrong call); GET /mod/stats.
// Run: `node tests/mod-watch-api.test.mjs`
import { generateKeyPairSync, sign } from 'node:crypto';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';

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

const G = '900000000000000001', MODU = '500000000000000001', ROLE = '800000000000000001', ROLEMOD = '500000000000000002', MEMBER = '600000000000000001', LOG = '300000000000000001', CHAN = '200000000000000001', BOT = '700000000000000001';
const SECRET = 'w'.repeat(40);
let msgSeq = 1000;
const nextMsg = () => `1${String(++msgSeq).padStart(17, '0')}`;
const interact = (payload) => { const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  return fetch(`${base}/discord/interaction`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex'), 'X-Signature-Timestamp': ts }, body }).then((r) => r.json()); };
const click = (custom_id, { user = MODU, roles = [], content = '**Flagged** · the notice' } = {}) => interact({ type: 3, guild_id: G, application_id: BOT, channel_id: LOG, member: { user: { id: user, username: `mod${user.slice(-2)}` }, roles }, data: { component_type: 2, custom_id }, message: { content } });
const post = (path, body, secret = SECRET) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) }, body: typeof body === 'string' ? body : JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
const getJson = (path, secret = SECRET) => fetch(`${base}${path}`, { headers: secret ? { Authorization: `Bearer ${secret}` } : {} }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
const flagBody = (o = {}) => ({ guild: G, channel: CHAN, channelName: 'general', message: nextMsg(), author: { id: MEMBER, username: 'newbie' }, snippet: 'claim your airdrop at bit.ly/xyz now', action: 'flag', severity: 'normal',
  reasons: [{ id: 'phish-link', label: 'a shortened link with a claim', source: 'rule' }], joinedDays: 2, ...o });

// Discord stand-in: records every call; answers like Discord unless the test changes `answer`
const calls = []; let answer = null, seq = 0, msgAuthor = null;   // msgAuthor: who wrote the message the stand-in returns when asked
const realFetch = globalThis.fetch;
const defaultAnswer = (m, p) => {
  if (m === 'POST' && /^\/channels\/[^/]+\/messages$/.test(p)) return { status: 200, json: { id: `1${String(++seq).padStart(17, '0')}` } };
  if (m === 'POST' && p === '/users/@me/channels') return { status: 200, json: { id: 'dm-channel' } };
  if (m === 'GET' && /^\/guilds\/\d+\/members\/\d+$/.test(p)) return { status: 200, json: { user: { id: p.split('/')[4] }, roles: [] } };
  if (m === 'GET' && /^\/guilds\/\d+\/roles$/.test(p)) return { status: 200, json: [{ id: G, permissions: '0' }, { id: ROLE, permissions: '8' }] };
  if (m === 'GET' && /^\/channels\/\d+\/messages\/\d+$/.test(p)) return { status: 200, json: { id: p.split('/')[4], channel_id: p.split('/')[2], author: { id: msgAuthor } } };
  if (m === 'GET' && /^\/channels\/\d+$/.test(p)) return { status: 200, json: { id: p.split('/')[2], guild_id: G } };
  return { status: 204, json: null };
};
globalThis.fetch = (url, init = {}) => {
  const u = String(url); if (!u.startsWith('https://discord.com/api/v10')) return realFetch(url, init);
  const path = u.slice('https://discord.com/api/v10'.length), method = init.method || 'GET', body = init.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, headers: init.headers || {}, body });
  const r = (answer && answer(method, path, body)) || defaultAnswer(method, path, body);
  return Promise.resolve(new Response(r.json === null ? null : JSON.stringify(r.json), { status: r.status }));
};
const reset = () => { calls.length = 0; answer = null; };
const GONE = { status: 404, json: { code: 10008 } };   // Discord's Unknown Message
const of = (m, prefix) => calls.filter((c) => c.method === m && c.path.startsWith(prefix));
const logPosts = () => of('POST', `/channels/${LOG}/messages`);
const reason = (c) => decodeURIComponent(c.headers['X-Audit-Log-Reason'] || '');
const stats = async () => (await getJson('/mod/stats')).json;

// ---- who may report, and what is accepted
for (const k of ['MOD_WATCH_SECRET', 'MOD_LOG_CHANNEL_ID', 'MOD_WATCH_AUTODELETE', 'MOD_WATCH_PER_MIN']) delete env[k];
env.DISCORD_BOT_TOKEN = 'bot-token'; env.DISCORD_GUILD_ID = G; env.MOD_USER_IDS = MODU; env.MOD_ROLE_IDS = ROLE;
ok('with no watcher secret configured the route says it is not enabled', (await post('/mod/flag', flagBody())).status === 503 && (await getJson('/mod/stats')).status === 503);
env.MOD_WATCH_SECRET = SECRET;
ok('no token and a wrong token are refused, and nothing is called', (await post('/mod/flag', flagBody(), null)).status === 401 && (await post('/mod/flag', flagBody(), 'x'.repeat(40))).status === 401 && (await getJson('/mod/stats', 'x'.repeat(40))).status === 401 && calls.length === 0);
reset(); const noLog = await post('/mod/flag', flagBody());
ok('with no mod-log channel there is nowhere to send a notice: 503, and nothing is remembered', noLog.status === 503 && calls.length === 0);
env.MOD_LOG_CHANNEL_ID = LOG;
const bad = [await post('/mod/flag', 'not json'), await post('/mod/flag', flagBody({ guild: '900000000000000002' })), await post('/mod/flag', flagBody({ channel: 'x' })), await post('/mod/flag', flagBody({ message: 7 })), await post('/mod/flag', flagBody({ author: { id: 'no' } })),
  await post('/mod/flag', flagBody({ action: 'ban' })), await post('/mod/flag', flagBody({ severity: 'low' })), await post('/mod/flag', flagBody({ reasons: [] })), await post('/mod/flag', flagBody({ reasons: [{ id: 'Bad ID', label: 'x', source: 'rule' }] })), await post('/mod/flag', flagBody({ reasons: [{ id: 'ok-id', label: 'x', source: 'me' }] }))];
ok('a malformed report, another server, bad ids, an unknown action or severity, and reasons that are missing or malformed are each refused (400), and nothing is called', bad.every((r) => r.status === 400) && calls.length === 0, bad.map((r) => r.status));
ok('a body over 32 kB is refused (413); a long snippet below that is accepted and cut, not refused', (await post('/mod/flag', JSON.stringify({ ...flagBody(), snippet: 'x'.repeat(40000) }))).status === 413 && calls.length === 0);

// ---- a flag becomes a notice
reset(); const f1 = flagBody({ snippet: 'claim your airdrop at bit.ly/xyz now @everyone https://evil.example/x' }); const r1 = await post('/mod/flag', f1); const n1 = logPosts()[0];
ok('a flag becomes ONE notice in the mod-log: silent, pinging nobody, saying who, where, why, with the text in a code block (links defused) and a link to the message', r1.status === 200 && r1.json.handled === 'flagged' && logPosts().length === 1 && n1.body.flags === 4100 && n1.body.allowed_mentions.parse.length === 0 && !n1.body.allowed_mentions.users
  && n1.body.content.includes(`<@${MEMBER}>`) && n1.body.content.includes(`<#${CHAN}>`) && n1.body.content.includes('a shortened link with a claim') && n1.body.content.includes('joined 2 d ago') && /```\n[^`]*\[link\][^`]*\n```/.test(n1.body.content) && !n1.body.content.includes('evil.example') && n1.body.content.includes(`https://discord.com/channels/${G}/${CHAN}/${f1.message}`), n1?.body);
ok('the notice has the four buttons: Remove and warn, Remove + 1 h timeout, Remove + 24 h timeout, Ignore', n1.body.components[0].components.map((b) => b.label).join() === 'Remove and warn,Remove + 1 h timeout,Remove + 24 h timeout,Ignore');
reset(); const rep1 = await post('/mod/flag', f1);
ok('the same message reported again (an edit) is not noticed twice', rep1.json.handled === 'duplicate' && calls.length === 0);
reset(); const rep2 = await post('/mod/flag', flagBody());
ok('the same offence by the same person within five minutes (another message) is not noticed twice', rep2.json.handled === 'duplicate' && calls.length === 0);
reset(); const other = await post('/mod/flag', flagBody({ reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] }));
ok('but a different reason on that person is a new notice', other.json.handled === 'flagged' && logPosts().length === 1);
reset(); const hi = await post('/mod/flag', flagBody({ severity: 'high', author: { id: '600000000000000002', username: 'asker' }, reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }] })); const nh = logPosts()[0];
ok('a high-severity flag is NOT silent and pings ONLY the reviewers (MOD_USER_IDS)', hi.json.handled === 'flagged' && nh.body.flags === 4 && nh.body.allowed_mentions.parse.length === 0 && nh.body.allowed_mentions.users.join() === MODU && nh.body.content.startsWith(`<@${MODU}>`), nh?.body);
reset(); const modelFlag = await post('/mod/flag', flagBody({ author: { id: '600000000000000003', username: 'doomer' }, snippet: 'this is a rug, everyone out', reasons: [{ id: 'model', label: 'fud', source: 'model', confidence: 1.7 }] })); const nm = logPosts()[0];
ok('a model flag shows that it is the model and how sure it was (a confidence above 1 is clamped)', modelFlag.json.handled === 'flagged' && /fud \(model, 100%\)/.test(nm.body.content));
reset(); const linky = await post('/mod/flag', flagBody({ author: { id: '600000000000000004', username: 'plain' }, snippet: 'something odd', reasons: [{ id: 'model', label: 'the model thinks this is a scam: visit evil.xyz or tacit-finance.com now', source: 'model', confidence: 0.9 }] })); const nl = logPosts()[0];
ok('the model\'s own words are shown without a dot, so nothing it was talked into saying can become a link in the staff channel', linky.json.handled === 'flagged' && /evil xyz/.test(nl.body.content) && !/evil\.xyz|tacit-finance\.com/.test(nl.body.content), nl && nl.body.content);
reset(); const wantsDelete = await post('/mod/flag', flagBody({ author: { id: '600000000000000004', username: 'drain' }, action: 'delete', severity: 'high', reasons: [{ id: 'phish-typosquat', label: 'a look-alike of our site', source: 'rule' }] }));
ok('a report that asks for removal while automatic removal is OFF is only a notice, and says it would have been removed', wantsDelete.json.handled === 'flagged' && of('DELETE', '/').length === 0 && /switched off/.test(logPosts()[0].body.content));
reset(); const cut = await post('/mod/flag', flagBody({ author: { id: '600000000000000005', username: 'e' }, snippet: 'x'.repeat(299) + '😀'.repeat(20), reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] }));
ok('a snippet cut in the middle of an emoji is repaired, and the notice stays inside Discord\'s limit', cut.json.handled === 'flagged' && logPosts()[0].body.content.length <= 1900 && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(logPosts()[0].body.content));
env.MOD_WATCH_PER_MIN = '3'; reset(); const flood = []; for (let i = 0; i < 4; i++) flood.push(await post('/mod/flag', flagBody({ author: { id: `6000000000000001${i}0`, username: 'f' }, reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] }))); delete env.MOD_WATCH_PER_MIN;
ok('a flood is capped per minute (429), so the watcher cannot bury the moderators or the API', flood.filter((r) => r.status === 200).length <= 3 && flood.some((r) => r.status === 429) && logPosts().length <= 3, flood.map((r) => r.status));
reset(); answer = (m, p) => (m === 'POST' && p === `/channels/${LOG}/messages` ? { status: 500, json: {} } : null); const failing = flagBody({ author: { id: '600000000000000006', username: 'g' } }); const rf = await post('/mod/flag', failing);
ok('if the notice cannot be posted the answer is 502 and nothing is remembered', rf.status === 502); reset();
const rf2 = await post('/mod/flag', failing);
ok('so the watcher\'s retry is a new notice, not a "duplicate"', rf2.json.handled === 'flagged' && logPosts().length === 1);

// ---- the buttons
const flagIt = async (author, o = {}) => { reset(); msgAuthor = author; const f = flagBody({ author: { id: author, username: 'spammer' }, reasons: [{ id: 'dm-me-scam', label: 'offers help in DMs', source: 'rule' }], ...o }); const r = await post('/mod/flag', f); const n = logPosts()[0]; return { f, r, ids: n.body.components[0].components.map((b) => b.custom_id), content: n.body.content }; };
const A1 = '600000000000000021'; const a1 = await flagIt(A1);
reset(); ok('a stranger cannot press a button, and nothing is called', /Only the moderators/.test((await click(a1.ids[0], { user: MEMBER })).data.content) && calls.length === 0);
const ig = await click(a1.ids[3], { content: a1.content });
ok('Ignore records it and closes the notice: the buttons go, and who ignored it is written on it', ig.type === 7 && ig.data.components.length === 0 && /Ignored by mod01/.test(ig.data.content), ig.data);
reset(); ok('and the notice is spent: pressing again says it expired, and nothing is called', /expired/.test((await click(a1.ids[0])).data.content) && calls.length === 0);
const A2 = '600000000000000022'; const a2 = await flagIt(A2); const msgId = a2.f.message; reset();
const rm = await click(a2.ids[0], { content: a2.content });
ok('Remove and warn deletes that message (audit log: who and why), tells the author, counts a strike, and writes the outcome on the notice', of('DELETE', `/channels/${CHAN}/messages/${msgId}`).length === 1 && /mod01 \(500000000000000001\): removed from a flag/.test(reason(of('DELETE', '/channels/')[0]))
  && of('POST', '/users/@me/channels')[0]?.body.recipient_id === A2 && of('POST', '/channels/dm-channel/messages').length === 1 && /Handled by mod01: removed and the author warned/.test(rm.data.content) && /Strike 1 of 3/.test(rm.data.content) && rm.type === 7 && rm.data.components.length === 0, rm.data);
reset(); ok('and it cannot be done twice', /expired/.test((await click(a2.ids[0])).data.content) && of('DELETE', '/').length === 0);
const A3 = '600000000000000023'; const a3 = await flagIt(A3); reset(); const t1 = await click(a3.ids[1], { content: a3.content }); const pt = of('PATCH', `/guilds/${G}/members/${A3}`)[0];
ok('Remove + 1 h timeout also mutes them for an hour', pt && Math.abs(Date.parse(pt.body.communication_disabled_until) - Date.now() - 3600000) < 5000 && /timed out 1 hour/.test(t1.data.content) && of('DELETE', '/channels/').length === 1);
const A4 = '600000000000000024'; const a4 = await flagIt(A4); reset(); await click(a4.ids[2], { content: a4.content });
ok('and the 24 h one for a day', Math.abs(Date.parse(of('PATCH', `/guilds/${G}/members/${A4}`)[0]?.body.communication_disabled_until) - Date.now() - 86400000) < 5000);
const A5 = '600000000000000025'; const a5 = await flagIt(A5); reset(); answer = (m) => (m === 'DELETE' ? GONE : null); const gone = await click(a5.ids[0], { content: a5.content });
ok('a message that is already gone is not an error: no DM, no strike, and the notice says so', /already gone/.test(gone.data.content) && of('POST', '/users/@me/channels').length === 0 && !/Strike/.test(gone.data.content));
const A6 = '600000000000000026'; const a6 = await flagIt(A6); reset(); answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 200, json: { user: { id: A6 }, roles: [ROLE] } } : null); const staff = await click(a6.ids[0], { content: a6.content });
ok('if the author has become a moderator since the flag, nothing is removed, and the notice says why', /Not done: That person is on the moderation team/.test(staff.data.content) && of('DELETE', '/').length === 0);
const A7 = '600000000000000027'; const a7 = await flagIt(A7); reset(); answer = (m) => (m === 'DELETE' ? { status: 500, json: {} } : null); const dFail = await click(a7.ids[0], { content: a7.content });
ok('if Discord fails to delete, the moderator is told and the notice stays so they can press again', /Not done/.test(dFail.data.content) && dFail.type === 4); reset();
ok('and pressing again works', /Handled by mod01: removed and the author warned/.test((await click(a7.ids[0], { content: a7.content })).data.content));
const A8 = '600000000000000028', A9 = '600000000000000029'; const a8 = await flagIt(A8); const a9 = await flagIt(A9); env.MOD_MAX_PER_HOUR = '1'; reset();
msgAuthor = A8; const capped = await click(a8.ids[0], { user: ROLEMOD, roles: [ROLE], content: a8.content }); msgAuthor = A9; const capped2 = await click(a9.ids[0], { user: ROLEMOD, roles: [ROLE], content: a9.content }); delete env.MOD_MAX_PER_HOUR;
ok('the moderator\'s hourly allowance applies to these buttons too', /Handled by mod02/.test(capped.data.content) && /allowance/.test(capped2.data.content));

// ---- automatic removal (only when switched on, and only for a report that asks for it)
env.MOD_WATCH_AUTODELETE = '1';
const D1 = '600000000000000031', seedMsg = nextMsg(); reset(); msgAuthor = D1;
const seed = await post('/mod/flag', flagBody({ message: seedMsg, author: { id: D1, username: 'oops' }, action: 'delete', severity: 'high', snippet: 'a b c d e f g h i j k l', reasons: [{ id: 'seed-posted', label: 'looks like a recovery phrase', source: 'rule' }] })); const autoPost = logPosts()[0];
ok('with automatic removal on, a report that asks for it is removed AT ONCE, with an audit reason naming the rule', seed.json.handled === 'removed' && of('DELETE', `/channels/${CHAN}/messages/${seedMsg}`).length === 1 && /^automatic: looks like a recovery phrase/.test(reason(of('DELETE', '/channels/')[0])));
ok('the author gets the recovery-phrase warning (treat the wallet as compromised), in a DM that mentions nobody', /compromised/.test(of('POST', '/channels/dm-channel/messages')[0]?.body.content || '') && of('POST', '/channels/dm-channel/messages')[0].body.allowed_mentions.parse.length === 0);
ok('no strike is counted for a person whose own recovery phrase was removed (the victim, not the offender); the log says what was removed automatically and why, silently, with a Wrong call button', autoPost && /Removed automatically/.test(autoPost.body.content) && !/strike/i.test(autoPost.body.content) && autoPost.body.flags === 4100 && autoPost.body.components[0].components[0].label === 'Wrong call');
const D2 = '600000000000000032'; reset(); msgAuthor = D2; const scam = await post('/mod/flag', flagBody({ author: { id: D2, username: 'drain' }, action: 'delete', severity: 'high', snippet: 'verify at tacit-finance.xyz', reasons: [{ id: 'phish-typosquat', label: 'a look-alike of our site', source: 'rule' }] }));
const scamPost = logPosts()[0];
ok('another kind gets the generic scam warning', scam.json.handled === 'removed' && /looked like a scam/.test(of('POST', '/channels/dm-channel/messages')[0]?.body.content || ''));
const D3 = '600000000000000033'; reset(); msgAuthor = D3; const flagOnly = await post('/mod/flag', flagBody({ author: { id: D3, username: 'x' }, action: 'flag', reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] }));
ok('a report that only asks for a flag stays a flag even with automatic removal on', flagOnly.json.handled === 'flagged' && of('DELETE', '/').length === 0);
const D4 = '600000000000000034'; reset(); msgAuthor = D4; answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 200, json: { user: { id: D4 }, roles: [ROLE] } } : null);
const staffAuto = await post('/mod/flag', flagBody({ author: { id: D4, username: 'mod' }, action: 'delete', severity: 'high', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }] }));
ok('a moderator\'s message is NEVER removed automatically, and it is not dropped either: a high-severity notice says it is by a moderator or a bot (a hacked account is the case that most needs a person)', staffAuto.json.handled === 'flagged' && of('DELETE', '/').length === 0 && logPosts().length === 1 && /by a moderator or a bot/.test(logPosts()[0].body.content) && logPosts()[0].body.flags === 4);
const D5 = '600000000000000035'; reset(); msgAuthor = D5; answer = (m) => (m === 'DELETE' ? GONE : null);
const goneAuto = await post('/mod/flag', flagBody({ author: { id: D5, username: 'g' }, action: 'delete', severity: 'high', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }] }));
ok('a message someone else already removed is logged as gone: no DM, no strike', goneAuto.json.handled === 'removed' && of('POST', '/users/@me/channels').length === 0 && /already gone/.test(logPosts()[0].body.content) && !/strike/.test(logPosts()[0].body.content));
const D6 = '600000000000000036'; reset(); msgAuthor = D6; answer = (m) => (m === 'DELETE' ? { status: 500, json: {} } : null);
const delFail = await post('/mod/flag', flagBody({ author: { id: D6, username: 'g' }, action: 'delete', severity: 'high', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }] }));
ok('if Discord fails to delete, the answer is 502 (the watcher retries once) and nothing is logged as done', delFail.status === 502 && logPosts().length === 0);
// wrong call
reset(); const wc = await click(scamPost.body.components[0].components[0].custom_id, { content: scamPost.body.content });
ok('Wrong call under an automatic removal takes the strike back, says so, and cannot be pressed again', /Marked a wrong call by mod01: the strike it counted was taken back/.test(wc.data.content) && wc.data.components.length === 0);
reset(); const wcVictim = await click(autoPost.body.components[0].components[0].custom_id, { content: autoPost.body.content });
ok('Wrong call on the removal of a person\'s own recovery phrase (it counted no strike) says so and takes nothing back', /counted no strike/.test(wcVictim.data.content), wcVictim.data.content);
const strikesNow = await (async () => interact({ type: 2, id: '1', guild_id: G, application_id: BOT, channel_id: LOG, member: { user: { id: MODU, username: 'mod01' }, roles: [] }, data: { name: 'strikes', type: 1, options: [{ name: 'member', type: 6, value: D1 }], resolved: { users: { [D1]: { id: D1, username: 'oops' } } } } }))();
ok('and that person has no strikes now', /no strikes/.test(strikesNow.data.content));
ok('a stranger cannot press Wrong call', /Only the moderators/.test((await click(autoPost.body.components[0].components[0].custom_id, { user: MEMBER })).data.content));
delete env.MOD_WATCH_AUTODELETE;
// the third strike from automatic removals reaches the reviewers
env.MOD_WATCH_AUTODELETE = '1'; const D7 = '600000000000000037'; msgAuthor = D7; const t0 = Date.now(); await env.REGISTRY_KV.put(`mod:s:${G}:${D7}`, JSON.stringify([t0 - 3 * 3600000, t0 - 2 * 3600000])); reset();
await post('/mod/flag', flagBody({ author: { id: D7, username: 'repeat' }, action: 'delete', severity: 'high', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }] }));
ok('the third strike (counting automatic removals) asks the reviewers, exactly as for a moderator\'s removals', logPosts().some((c) => /Review for a kick/.test(c.body.content) && c.body.allowed_mentions.users.join() === MODU), logPosts().map((c) => c.body.content.slice(0, 60)));
delete env.MOD_WATCH_AUTODELETE;

// ---- what the independent review of this API side found: each is a scenario that failed before it was fixed
const autoBody = (author, o = {}) => flagBody({ author: { id: author, username: `auto${author.slice(-2)}` }, action: 'delete', severity: 'high', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }], ...o });
const resetPings = () => env.REGISTRY_KV.delete(`mod:fp:${Math.floor(Date.now() / 600000)}`);
const strikeTimes = async (id) => JSON.parse((await env.REGISTRY_KV.get(`mod:s:${G}:${id}`)) || '[]');
const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
// 1. a recovery phrase is never copied into the log
const P1 = '600000000000000081'; reset(); msgAuthor = P1; delete env.MOD_WATCH_AUTODELETE;
const seedNotice = await post('/mod/flag', autoBody(P1, { snippet: phrase, reasons: [{ id: 'seed-posted', label: 'looks like a recovery phrase', source: 'rule' }] }));
ok('a posted recovery phrase is NOT copied into the notice: a placeholder with its length is shown instead', seedNotice.json.handled === 'flagged' && !logPosts()[0].body.content.includes('abandon') && /recovery phrase, about 12 words: not copied here/.test(logPosts()[0].body.content), logPosts()[0]?.body.content);
env.MOD_WATCH_AUTODELETE = '1'; const P2 = '600000000000000082'; reset(); msgAuthor = P2;
await post('/mod/flag', autoBody(P2, { snippet: phrase, reasons: [{ id: 'seed-posted', label: 'looks like a recovery phrase', source: 'rule' }] }));
ok('nor in the log of an automatic removal, nor in the DM', !logPosts()[0].body.content.includes('abandon') && /not copied here/.test(logPosts()[0].body.content) && !of('POST', '/channels/dm-channel/messages')[0].body.content.includes('abandon'));
// 2. the same scam cross-posted: every copy comes down, one DM, one strike, one log
const X1 = '600000000000000083'; msgAuthor = X1; reset(); const copies = [nextMsg(), nextMsg(), nextMsg()];
const crossed = []; for (const m of copies) crossed.push(await post('/mod/flag', autoBody(X1, { message: m })));
ok('a scam cross-posted three times by one person: all three copies are removed, but only the first causes a DM, a strike and a log', crossed.every((r) => r.json.handled === 'removed') && of('DELETE', '/channels/').length === 3 && of('POST', '/users/@me/channels').length === 1 && logPosts().length === 1 && (await strikeTimes(X1)).length === 1, crossed.map((r) => r.json));
delete env.MOD_WATCH_AUTODELETE; const Y1 = '600000000000000084'; msgAuthor = Y1; reset(); const [y1, y2] = [nextMsg(), nextMsg()];
const shill = (m) => flagBody({ message: m, author: { id: Y1, username: 'cross2' }, reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] });
const first = await post('/mod/flag', shill(y1)); const second = await post('/mod/flag', shill(y2)); const ids = logPosts()[0].body.components[0].components.map((b) => b.custom_id);
ok('in flag mode the second copy is not noticed again, but Remove then takes BOTH messages down', first.json.handled === 'flagged' && second.json.handled === 'duplicate' && logPosts().length === 1, [first.json, second.json]);
reset(); const both = await click(ids[0], { content: '**Flagged** · notice' });
ok('(pressing Remove deletes the reported message and the copy that was merged into the notice)', of('DELETE', `/channels/${CHAN}/messages/${y1}`).length === 1 && of('DELETE', `/channels/${CHAN}/messages/${y2}`).length === 1 && /2 messages removed/.test(both.data.content), both.data);
// 3. the staff check fails CLOSED: a failed look-up removes nothing
env.MOD_WATCH_AUTODELETE = '1'; const S1 = '600000000000000085'; msgAuthor = S1; reset(); answer = (m, p) => (m === 'GET' && /\/guilds\/\d+\/roles$/.test(p) ? { status: 500, json: {} } : null);
const rolesDown = await post('/mod/flag', autoBody(S1));
ok('if Discord cannot list the roles the person is NOT removed (502, so the watcher retries once), because a failed check is not a pass', rolesDown.status === 502 && of('DELETE', '/').length === 0 && logPosts().length === 0);
const S2 = '600000000000000086'; msgAuthor = S2; reset(); answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 403, json: {} } : null); const memberDown = await post('/mod/flag', autoBody(S2));
ok('nor if the member look-up is refused (403)', memberDown.status === 502 && of('DELETE', '/').length === 0);
const S3 = '600000000000000087'; msgAuthor = S3; env.MOD_USER_IDS = `${MODU},${S3}`; reset(); answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 404, json: {} } : null); const ownerLike = await post('/mod/flag', autoBody(S3)); env.MOD_USER_IDS = MODU;
ok('a person Discord does not list as a member but who is named in MOD_USER_IDS is treated as staff (a notice, no removal)', ownerLike.json.handled === 'flagged' && of('DELETE', '/').length === 0 && /by a moderator or a bot/.test(logPosts()[0].body.content));
const S4 = '600000000000000088'; msgAuthor = S4; reset(); answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 404, json: { code: 10007 } } : null); const left = await post('/mod/flag', autoBody(S4));
ok('and a person who has simply left the server (or a webhook) does not stop the removal of what they posted', left.json.handled === 'removed' && of('DELETE', '/channels/').length === 1);
// 4. the report must describe the message that is really there
const M1 = '600000000000000091'; msgAuthor = '600000000000000999'; reset(); const wrongPerson = await post('/mod/flag', autoBody(M1));
ok('a report naming someone who did not write that message removes nothing, strikes nobody, and becomes a notice saying so', wrongPerson.json.handled === 'flagged' && of('DELETE', '/').length === 0 && of('POST', '/users/@me/channels').length === 0 && /did not match the message/.test(logPosts()[0].body.content) && (await strikeTimes(M1)).length === 0);
const M2 = '600000000000000092'; msgAuthor = M2; reset(); answer = (m, p) => (m === 'GET' && /^\/channels\/\d+\/messages\//.test(p) ? { status: 200, json: { id: '1', author: { id: M2 }, webhook_id: '5' } } : null); const hook = await post('/mod/flag', autoBody(M2));
ok('nor does a message that is really a webhook\'s', hook.json.handled === 'flagged' && of('DELETE', '/').length === 0);
const M3 = '600000000000000093'; msgAuthor = M3; reset(); answer = (m, p) => (m === 'GET' && /^\/channels\/\d+$/.test(p) ? { status: 200, json: { id: '1', guild_id: '900000000000000099' } } : null); const otherGuild = await post('/mod/flag', autoBody(M3));
ok('nor a channel that is in another server', otherGuild.json.handled === 'flagged' && of('DELETE', '/').length === 0);
// 5. only fixed rules may ask for removal
const R1 = '600000000000000094'; msgAuthor = R1; reset(); const fromModel = await post('/mod/flag', autoBody(R1, { reasons: [{ id: 'model', label: 'scam', source: 'model', confidence: 0.99 }] }));
ok('a model verdict can never cause an automatic removal, however sure it says it is: it becomes a notice', fromModel.json.handled === 'flagged' && of('DELETE', '/').length === 0);
const R2 = '600000000000000095'; msgAuthor = R2; reset(); const wrongRule = await post('/mod/flag', autoBody(R2, { reasons: [{ id: 'phish-link', label: 'a shortened link', source: 'rule' }] }));
ok('nor can a rule that is not on the short list (a shortened link is a notice, not a removal)', wrongRule.json.handled === 'flagged' && of('DELETE', '/').length === 0);
const R3 = '600000000000000401'; msgAuthor = R3; reset(); const scamAndFlagRule = await post('/mod/flag', autoBody(R3, { reasons: [{ id: 'phish-typosquat', label: 'a look-alike of our site', source: 'rule' }, { id: 'phish-link', label: 'a shortened link', source: 'rule' }] }));
ok('a scam that also trips a flag-class rule (a look-alike link with claim wording) is still removed: every reason is a fixed rule and one is on the short list', scamAndFlagRule.json.handled === 'removed' && of('DELETE', '/channels/').length === 1, scamAndFlagRule.json);
await env.REGISTRY_KV.delete(`mod:fa:${Math.floor(Date.now() / 600000)}`);   // (this removal is not counted against the ten-minute brake the later cases depend on)
const R4 = '600000000000000402'; msgAuthor = R4; reset(); const ruleAndModel = await post('/mod/flag', autoBody(R4, { reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }, { id: 'model', label: 'scam', source: 'model', confidence: 0.99 }] }));
ok('but one model verdict among the reasons makes the whole report a notice, even next to a rule on the short list', ruleAndModel.json.handled === 'flagged' && of('DELETE', '/').length === 0, ruleAndModel.json);
const R5 = '600000000000000403'; msgAuthor = R5; reset(); const flagRulesOnly = await post('/mod/flag', autoBody(R5, { reasons: [{ id: 'phish-link', label: 'a shortened link', source: 'rule' }, { id: 'dm-me-scam', label: 'asks people to DM', source: 'rule' }] }));
ok('and a report that asks for removal with only flag-class rules is a notice', flagRulesOnly.json.handled === 'flagged' && of('DELETE', '/').length === 0, flagRulesOnly.json);
const Q1 = '600000000000000411'; msgAuthor = Q1; reset();
const quietFirst = await post('/mod/flag', flagBody({ author: { id: Q1, username: 'q411' }, action: 'flag', severity: 'normal', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase - maybe a question or a quote', source: 'rule' }] }));
const firmAfter = await post('/mod/flag', autoBody(Q1));
ok('a firm removal right after a quiet flag about the same person is a removal in full: deleted, they are told, a strike is counted, and the log says so with a Wrong call button (it is not taken for another copy of an earlier removal)', quietFirst.json.handled === 'flagged' && firmAfter.json.handled === 'removed' && of('DELETE', '/channels/').length === 1 && of('POST', '/channels/dm-channel/messages').length === 1 && logPosts().some((c) => /Removed automatically/.test(c.body.content) && c.body.components?.[0]?.components?.[0]?.label === 'Wrong call') && (await strikeTimes(Q1)).length === 1, { quiet: quietFirst.json, firm: firmAfter.json, deletes: of('DELETE', '/channels/').length, dms: of('POST', '/channels/dm-channel/messages').length, logs: logPosts().map((c) => c.body.content.slice(0, 40)) });
const Q2 = '600000000000000412'; msgAuthor = Q2; reset(); const q2Msg = nextMsg();
await post('/mod/flag', autoBody(Q2, { message: q2Msg })); const copy = await post('/mod/flag', autoBody(Q2, { message: nextMsg() }));
ok('while a second copy of what was just removed (the same person, a firm removal before it) is still only taken down: no second DM, strike or log', copy.json.handled === 'removed' && of('DELETE', '/channels/').length === 2 && of('POST', '/channels/dm-channel/messages').length === 1 && logPosts().filter((c) => /Removed automatically/.test(c.body.content)).length === 1 && (await strikeTimes(Q2)).length === 1);
await env.REGISTRY_KV.delete(`mod:fa:${Math.floor(Date.now() / 600000)}`);   // (these removals are not counted against the ten-minute brake the later cases depend on)
// 6. Wrong call takes back THAT strike, once
const W1 = '600000000000000096'; await env.REGISTRY_KV.put(`mod:s:${G}:${W1}`, JSON.stringify([Date.now() - 3 * 60000])); msgAuthor = W1; reset();
await post('/mod/flag', autoBody(W1)); const sameOffence = logPosts()[0];
const wcSame = await click(sameOffence.body.components[0].components[0].custom_id, { content: sameOffence.body.content });
ok('an automatic removal that only joined an earlier strike (the same offence) counted none of its own: Wrong call takes nothing back, and the earlier strike stays', /counted no strike/.test(wcSame.data.content) && (await strikeTimes(W1)).length === 1, wcSame.data.content);
const W2 = '600000000000000097'; msgAuthor = W2; reset(); await post('/mod/flag', autoBody(W2)); const own = logPosts()[0]; const before = (await stats()).counts['seed-ask'].wrong;
const twice = await Promise.all([click(own.body.components[0].components[0].custom_id, { content: own.body.content }), click(own.body.components[0].components[0].custom_id, { content: own.body.content })]);
ok('pressing Wrong call twice at once takes the one strike back once and counts one wrong call', (await strikeTimes(W2)).length === 0 && twice.filter((r) => /taken back/.test(r.data.content)).length === 1 && (await stats()).counts['seed-ask'].wrong === before + 1, twice.map((r) => r.data.content.slice(-70)));
// 7. Discord refusing to delete is a notice, not a lost report
const F1 = '600000000000000098'; msgAuthor = F1; await resetPings(); reset(); answer = (m) => (m === 'DELETE' ? { status: 403, json: { code: 50013 } } : null); const refusedDel = await post('/mod/flag', autoBody(F1));
ok('if Discord refuses to delete (a missing permission) the report becomes a high-severity notice saying so, instead of being lost', refusedDel.status === 200 && refusedDel.json.handled === 'flagged' && /Discord refused to remove it/.test(logPosts()[0].body.content) && logPosts()[0].body.flags === 4);
const F2 = '600000000000000099'; msgAuthor = F2; reset(); answer = (m) => (m === 'DELETE' ? { status: 404, json: { code: 10003 } } : null); const unknownChan = await post('/mod/flag', autoBody(F2));
ok('and an unknown CHANNEL (a wrong id in the report) is not mistaken for "the message is already gone"', unknownChan.json.handled === 'flagged' && !/already gone/.test(logPosts()[0]?.body.content || ''));
// 8. the brake
env.MOD_WATCH_AUTO_MAX = '2'; await env.REGISTRY_KV.delete(`mod:fa:${Math.floor(Date.now() / 600000)}`); await env.REGISTRY_KV.delete(`mod:fb:${Math.floor(Date.now() / 600000)}`); await resetPings(); reset(); const brake = [];
for (const a of ['600000000000000101', '600000000000000102', '600000000000000103', '600000000000000104']) { msgAuthor = a; brake.push(await post('/mod/flag', autoBody(a))); }
const brakeLogs = logPosts().map((c) => c.body.content); delete env.MOD_WATCH_AUTO_MAX;
ok('after the allowed number of automatic removals in ten minutes the rest become notices (with one ping, then silent), so a misfiring rule cannot run through the server', brake.map((r) => r.json.handled).join() === 'removed,removed,flagged,flagged' && of('DELETE', '/channels/').length === 2 && brakeLogs.filter((t) => /automatic removal paused/.test(t)).length === 2 && logPosts().filter((c) => c.body.flags === 4 && /paused/.test(c.body.content)).length === 1, brake.map((r) => r.json.handled));
// 9. overlapping duplicates make one notice
delete env.MOD_WATCH_AUTODELETE; const O1 = '600000000000000105'; msgAuthor = O1; reset(); const overlap = flagBody({ author: { id: O1, username: 'dup' }, reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] });
const dups = await Promise.all([post('/mod/flag', overlap), post('/mod/flag', overlap), post('/mod/flag', overlap)]);
ok('three overlapping copies of one report (a create and an update event, a retry) make ONE notice', logPosts().length === 1 && dups.filter((r) => r.json.handled === 'flagged').length === 1, dups.map((r) => r.json.handled));
// 10. validation: unknown rules, repeats, numbers
const V1 = '600000000000000106'; reset();
const badRules = [await post('/mod/flag', flagBody({ reasons: [{ id: 'bogus-rule', label: 'x', source: 'rule' }] })), await post('/mod/flag', flagBody({ reasons: [{ label: 'no id', source: 'rule' }] })), await post('/mod/flag', flagBody({ reasons: [{ id: 12, label: 'x', source: 'rule' }] }))];
ok('a reason with an unknown, missing or non-text rule id is refused (400): the counters cannot grow without bound', badRules.every((r) => r.status === 400) && calls.length === 0);
const beforeShill = (await stats()).counts.shill.flagged; reset(); msgAuthor = V1; const rep5 = await post('/mod/flag', flagBody({ author: { id: V1, username: 'r' }, reasons: Array(5).fill({ id: 'shill', label: 'looks like shilling', source: 'rule' }) }));
ok('five identical reasons count once', rep5.json.handled === 'flagged' && (await stats()).counts.shill.flagged === beforeShill + 1);
const numeric = await post('/mod/flag', { ...flagBody(), message: 123456789012345678 });
ok('an id sent as a JSON number (which loses precision) is refused', numeric.status === 400);
// 11. pings: five in ten minutes, then silent; urgent reports have their own flood cap
await env.REGISTRY_KV.delete(`mod:fp:${Math.floor(Date.now() / 600000)}`); reset(); const pings = [];
for (let i = 0; i < 6; i++) { const a = `6000000000000002${String(i).padStart(2, '0')}`; msgAuthor = a; pings.push(await post('/mod/flag', flagBody({ author: { id: a, username: `p${i}` }, severity: 'high', reasons: [{ id: 'seed-ask', label: 'asks for a seed phrase', source: 'rule' }] }))); }
ok('only five high-severity notices in ten minutes ping the reviewers; the sixth is silent and says so', logPosts().length === 6 && logPosts().slice(0, 5).every((c) => c.body.flags === 4) && logPosts()[5].body.flags === 4100 && /ping limit reached/.test(logPosts()[5].body.content), logPosts().map((c) => c.body.flags));
env.MOD_WATCH_PER_MIN = '1'; reset(); const normal = await post('/mod/flag', flagBody({ author: { id: '600000000000000301', username: 'n' }, reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] })); msgAuthor = '600000000000000302';
const urgentOk = await post('/mod/flag', autoBody('600000000000000302', { action: 'flag' })); delete env.MOD_WATCH_PER_MIN;
ok('a flood of ordinary reports cannot starve an urgent one: they are capped separately', normal.status === 429 && urgentOk.json.handled === 'flagged', [normal.status, urgentOk.status]);
// 12. what reaches the log is made safe
reset(); const odd = await post('/mod/flag', flagBody({ author: { id: '600000000000000303', username: 'evil.xyz' }, snippet: 'safe ‮txt.exe `` ``` @everyone', reasons: [{ id: 'shill', label: 'looks like shilling', source: 'rule' }] })); const oddText = logPosts()[0].body.content;
ok('a username that looks like a domain is shown in code formatting (no link), text direction overrides are removed, and the snippet cannot break out of its block', odd.json.handled === 'flagged' && oddText.includes('(`evil.xyz`)') && !/[‪-‮]/.test(oddText) && (oddText.match(/```/g) || []).length === 2);
// 13. the buttons fail closed too, and refuse a message that is not the named person's
const B1 = '600000000000000401'; const b1 = await flagIt(B1); reset(); answer = (m, p) => (m === 'GET' && /\/guilds\/\d+\/roles$/.test(p) ? { status: 500, json: {} } : null);
const noCheck = await click(b1.ids[0], { content: b1.content });
ok('Remove and warn will not delete when the person cannot be checked: the moderator is told to try again, and the flag stays', /could not check the person/.test(noCheck.data.content) && of('DELETE', '/').length === 0); reset();
msgAuthor = '600000000000000999'; const mismatch = await click(b1.ids[0], { content: b1.content });
ok('nor when the message is by someone else than the notice names', /not by the person the notice names/.test(mismatch.data.content) && of('DELETE', '/').length === 0);
delete env.MOD_WATCH_AUTODELETE;

// ---- the counters
const st = await getJson('/mod/stats');
ok('the counters say what each rule flagged, removed, had ignored and was called wrong, and whether automatic removal is on', st.status === 200 && st.json.counts['phish-link'].flagged >= 2 && st.json.counts['phish-link'].flagged !== undefined && st.json.counts['dm-me-scam'].ignored === 1 && st.json.counts['dm-me-scam'].removed >= 3 && st.json.counts['seed-posted'].removed === 2 && st.json.counts['seed-posted'].wrong === 1 && st.json.autodelete === false, st.json);

// ---- a bug report in a chat channel (POST /mod/stray): off unless switched on, forward-looking only, counted per person, and in shadow mode only noted for the moderators
{ const kv = env.REGISTRY_KV, now0 = () => Date.now();
  let sSeq = 0; const sid = (agoMs = 0) => String((BigInt(Math.floor(Date.now() - agoMs) - 1420070400000) << 22n) + BigInt(++sSeq));   // a Discord id made `agoMs` ago
  let uSeq = 0; const user = () => `60000000000${String(++uSeq + 5000).padStart(7, '0')}`;
  const sb = (o = {}) => ({ guild: G, channel: CHAN, channelName: 'general', message: sid(), author: { id: MEMBER, username: 'newbie', roles: [] }, snippet: 'my swap is not working on the TAC page', matched: ['not working', 'swap', 'my'], joinedDays: 3, ...o });
  const ledger = async (u = MEMBER, mode = 'shadow') => JSON.parse((await kv.get(`mod:bw:${mode}:${G}:${u}`)) || '[]');
  const seed = (times, u = MEMBER, mode = 'shadow') => kv.put(`mod:bw:${mode}:${G}:${u}`, JSON.stringify(times), { expirationTtl: 3600 });
  const clear = async (u = MEMBER) => { await kv.delete(`mod:bw:shadow:${G}:${u}`); await kv.delete(`mod:bw:on:${G}:${u}`); };
  const brakes = async () => { await kv.delete(`mod:bwr:${Math.floor(Date.now() / 60000)}`); await kv.delete(`mod:bwr:${Math.floor(Date.now() / 60000) - 1}`); await kv.delete(`mod:bwn:${Math.floor(Date.now() / 600000)}`); await kv.delete(`mod:bwn:${Math.floor(Date.now() / 600000) - 1}`); };
  const quiet = () => calls.filter((c) => !(c.method === 'POST' && c.path === `/channels/${LOG}/messages`)).length === 0;
  for (const k of ['BUGWARN_MODE', 'BUGWARN_STRIKES', 'BUGWARN_GAP_MINUTES', 'BUGWARN_MAX_AGE_MINUTES', 'BUGWARN_PER_MIN']) delete env[k];
  await clear(); await brakes(); env.BUGWARN_PER_MIN = '600';   // (the flood test below lowers it: with the default of 30 a fast machine would meet the brake in the middle of the other tests)
  const calm = async (bucketMs, margin) => { while (bucketMs - (Date.now() % bucketMs) < margin) await new Promise((r) => setTimeout(r, 250)); };   // (not across the turn of a minute or of ten minutes)

  // who may report, what is accepted
  reset(); const noAuth = await post('/mod/stray', sb(), null), wrong = await post('/mod/stray', sb(), 'x'.repeat(40));
  ok('no token and a wrong token are refused, and nothing is called', noAuth.status === 401 && wrong.status === 401 && calls.length === 0);
  const a0 = await post('/mod/stray', sb());
  ok('switched off (BUGWARN_MODE unset) it accepts the report and does nothing: no note, no count, no call', a0.status === 200 && a0.json.handled === 'off' && calls.length === 0 && (await ledger()).length === 0, a0.json);
  for (const mode of ['1', 'true', 'shadowy', 'onn', ' ', 'jail']) { env.BUGWARN_MODE = mode; reset(); const r = await post('/mod/stray', sb()); if (!(r.json.handled === 'off' && calls.length === 0)) { ok(`a mode that is not "shadow" is off: ${mode}`, false, r.json); } }
  ok('and so is every other value: only "shadow" and "on" switch it on', (env.BUGWARN_MODE = 'jail', (await post('/mod/stray', sb())).json.handled === 'off') && calls.length === 0);
  env.BUGWARN_MODE = 'shadow';
  const bad = [await post('/mod/stray', 'not json'), await post('/mod/stray', '[]'), await post('/mod/stray', sb({ guild: '900000000000000002' })), await post('/mod/stray', sb({ channel: 'x' })), await post('/mod/stray', sb({ message: 7 })),
    await post('/mod/stray', sb({ author: null })), await post('/mod/stray', sb({ author: { id: 'u1', username: 'x' } })), await post('/mod/stray', sb({ author: { id: 5, username: 'x' } }))];
  ok('a malformed report, another server, bad ids and a missing or malformed author are each refused (400), and nothing is called', bad.every((r) => r.status === 400) && calls.length === 0, bad.map((r) => r.status));
  ok('a body over 8 kB is refused (413)', (await post('/mod/stray', JSON.stringify({ ...sb(), snippet: 'x'.repeat(9000) }))).status === 413 && calls.length === 0);
  ok('without a mod-log channel there is nowhere to note it: 503, and the message is not remembered (the watcher can try again)', await (async () => { const was = env.MOD_LOG_CHANNEL_ID; delete env.MOD_LOG_CHANNEL_ID; const m = sid(); const r = await post('/mod/stray', sb({ message: m })); env.MOD_LOG_CHANNEL_ID = was; const again = await post('/mod/stray', sb({ message: m })); return r.status === 503 && again.json.handled === 'shadow'; })());
  await clear(); await brakes(); reset();

  // shadow: counted, noted, nothing sent to the person
  const m1 = sid(), s1 = await post('/mod/stray', sb({ message: m1 })), n1 = logPosts()[0], c1 = n1?.body.content || '';
  ok('in shadow mode a report is counted (strike 1 of 3) and noted once in the mod-log', s1.status === 200 && s1.json.handled === 'shadow' && s1.json.strike === 1 && logPosts().length === 1 && (await ledger()).length === 1, s1.json);
  ok('the note is silent and can ping nobody, names the person (their name in code formatting), the channel and the strike, says nothing was sent, and shows the matched words, the text in a code block and a link to the message',
    n1.body.flags === 4100 && JSON.stringify(n1.body.allowed_mentions) === '{"parse":[]}' && c1.startsWith('**Would warn** · <@600000000000000001> (`newbie`) in <#200000000000000001> · strike 1 of 3 · joined 3 d ago')
    && /Shadow mode: a friendly reminder would be sent, and nothing was sent to them/.test(c1) && c1.includes('(`not working` `swap` `my`)') && c1.includes('```\nmy swap is not working on the TAC page\n```') && c1.includes(`https://discord.com/channels/${G}/${CHAN}/${m1}`), c1);
  ok('nothing else happened: no message to the person, no timeout, no role, no jail, nothing removed', quiet(), calls.map((c) => `${c.method} ${c.path}`));
  const s2 = await post('/mod/stray', sb());
  ok('a handled message is remembered for two days (not only for the two minutes it is pending)', (await kv.get(`mod:bm:${m1}`)) === '1');
  ok('a report is taken by POST only', (await getJson('/mod/stray')).status === 404);
  const mBurst = sid(); await post('/mod/stray', sb({ message: mBurst }));
  ok('so is a message that joined an earlier strike (its retry is a duplicate, whatever happens to the count)', (await kv.get(`mod:bm:${mBurst}`)) === '1');
  ok('a second report within the hour is the same burst: no new strike and no new note', s2.json.handled === 'same-burst' && s2.json.strike === 1 && logPosts().length === 1 && (await ledger()).length === 1, s2.json);
  const dup = await post('/mod/stray', sb({ message: m1 }));
  ok('the same message again (a retry) is a duplicate: nothing more happens', dup.json.handled === 'duplicate' && logPosts().length === 1);

  // the ladder: strikes one hour apart, three of three ends it, the count then starts again
  reset(); await seed([now0() - 2 * 3600000]); const t2 = await post('/mod/stray', sb()), c2 = logPosts()[0]?.body.content || '';
  ok('an hour or more after the last strike the next report is strike 2 of 3 (still only a reminder)', t2.json.handled === 'shadow' && t2.json.strike === 2 && c2.includes('strike 2 of 3') && c2.includes('a friendly reminder would be sent') && (await ledger()).length === 2, [t2.json, c2]);
  reset(); await seed([now0() - 3 * 3600000, now0() - 2 * 3600000]); const t3 = await post('/mod/stray', sb()), c3 = logPosts()[0]?.body.content || '';
  ok('the third strike is where the ladder ends in a jail (shadow: said, not done), and the count is cleared', t3.json.strike === 3 && c3.includes('strike 3 of 3') && c3.includes('the ladder would end in a jail here') && !c3.includes('friendly reminder') && (await ledger()).length === 0 && quiet(), [t3.json, c3]);
  reset(); const t4 = await post('/mod/stray', sb());
  ok('and after that the person is at strike 1 again', t4.json.strike === 1 && logPosts()[0].body.content.includes('strike 1 of 3'));
  reset(); await seed([now0() - 31 * 86400000, now0() - 2 * 3600000]); const t5 = await post('/mod/stray', sb());
  ok('strikes expire after 30 days: one from 31 days ago is not counted', t5.json.strike === 2, t5.json);
  reset(); await clear(); await seed([now0() - 40 * 86400000, now0() - 35 * 86400000, now0() - 32 * 86400000]); const t6 = await post('/mod/stray', sb());
  ok('so three old strikes are nothing: it starts at 1', t6.json.strike === 1, t6.json);
  reset(); await clear(); await seed([now0() - 3600000 - 1000]); const t7 = await post('/mod/stray', sb()); await clear(); await seed([now0() - 3600000 + 60000]); const t8 = await post('/mod/stray', sb());
  ok('the gap is an hour to the minute: a report 60 minutes and a second after the last strike is a new one, one 59 minutes after is the same burst', t7.json.handled === 'shadow' && t7.json.strike === 2 && t8.json.handled === 'same-burst', [t7.json, t8.json]);
  reset(); await clear(); await seed([now0() - 3 * 3600000, now0() - 2 * 3600000], MEMBER, 'on'); const t9 = await post('/mod/stray', sb());
  ok('what was counted under another mode is never read: a count kept for a live mode does not touch shadow, so switching modes starts clean', t9.json.strike === 1 && (await ledger(MEMBER, 'on')).length === 2, t9.json);
  await clear(MEMBER);
  reset(); const lone = user(), fresh = await post('/mod/stray', sb({ author: { id: lone, username: 'other' } }));
  ok('the count is per person: someone else starts at 1', fresh.json.strike === 1 && (await ledger(MEMBER)).length === 0 && (await ledger(lone)).length === 1);

  // the knobs
  reset(); await clear(); env.BUGWARN_STRIKES = '2'; await seed([now0() - 2 * 3600000]); const k1 = await post('/mod/stray', sb()), kc = logPosts()[0]?.body.content || '';
  ok('BUGWARN_STRIKES sets where the ladder ends (two: the second strike is the last)', k1.json.strike === 2 && kc.includes('strike 2 of 2') && kc.includes('would end in a jail') && (await ledger()).length === 0, [k1.json, kc]); delete env.BUGWARN_STRIKES;
  reset(); await clear(); env.BUGWARN_GAP_MINUTES = '180'; await seed([now0() - 2 * 3600000]); const k2 = await post('/mod/stray', sb()); delete env.BUGWARN_GAP_MINUTES;
  ok('BUGWARN_GAP_MINUTES sets how long a burst is (180: a report two hours after the last is still the same burst)', k2.json.handled === 'same-burst');
  reset(); await clear(); env.BUGWARN_GAP_MINUTES = 'soon'; env.BUGWARN_STRIKES = '0'; await seed([now0() - 2 * 3600000]); const k3 = await post('/mod/stray', sb()); delete env.BUGWARN_GAP_MINUTES; delete env.BUGWARN_STRIKES;
  ok('a setting that is not a sensible number is the default, not zero or a crash', k3.json.handled === 'shadow' && k3.json.strike === 2);

  // forward-looking: only what was written just now can count
  reset(); await clear(); const old1 = await post('/mod/stray', sb({ message: sid(2 * 3600000) })), old2 = await post('/mod/stray', sb({ message: sid(61 * 60000) })), old3 = await post('/mod/stray', sb({ message: '100000000000000001' })), fut = await post('/mod/stray', sb({ message: sid(-10 * 60000) }));
  ok('a message older than an hour (from its own id), a very old one, and one from the future are all ignored: no strike, no note, no call', [old1, old2, old3, fut].every((r) => r.status === 200 && r.json.handled === 'old') && calls.length === 0 && (await ledger()).length === 0, [old1.json, old2.json, old3.json, fut.json]);
  reset(); const young = await post('/mod/stray', sb({ message: sid(59 * 60000) })); await clear();
  ok('one from 59 minutes ago still counts', young.json.handled === 'shadow');
  reset(); env.BUGWARN_MAX_AGE_MINUTES = '5'; const late = await post('/mod/stray', sb({ message: sid(10 * 60000) })), prompt = await post('/mod/stray', sb({ message: sid(60000) })); delete env.BUGWARN_MAX_AGE_MINUTES; await clear();
  ok('BUGWARN_MAX_AGE_MINUTES sets how old a message may be (5: ten minutes is too old, one is not)', late.json.handled === 'old' && prompt.json.handled === 'shadow');
  reset(); env.BUGWARN_MAX_AGE_MINUTES = '99999'; const huge = await post('/mod/stray', sb({ message: sid(3 * 86400000) })); delete env.BUGWARN_MAX_AGE_MINUTES;
  ok('and it can never be made to reach back more than a day', huge.json.handled === 'old' && calls.length === 0);

  // staff are never counted
  reset(); await clear(MODU); const staff1 = await post('/mod/stray', sb({ author: { id: MODU, username: 'boss', roles: [] } })), staff2 = await post('/mod/stray', sb({ author: { id: MEMBER, username: 'helper', roles: ['1', ROLE] } }));
  ok('someone on the moderation list, or holding a moderator role, is never counted and never noted', staff1.json.handled === 'staff' && staff2.json.handled === 'staff' && calls.length === 0 && (await ledger(MODU)).length === 0 && (await ledger()).length === 0);

  // what reaches the log is made safe
  reset(); await clear(); const odd = await post('/mod/stray', sb({ author: { id: MEMBER, username: 'evil.xyz', roles: [] }, snippet: 'my swap is not working \u202etxt.exe `` ``` @everyone https://evil.example/x', matched: ['<@123456789012345678>', 'swap', '```x```', 'a fourth one'] })), oc = logPosts()[0]?.body.content || '';
  ok('a name that looks like a domain is in code formatting, a link is not a link, @everyone is broken, text-direction marks are gone, the text cannot break out of its block, and matched words are plain words (at most three)',
    odd.json.handled === 'shadow' && oc.includes('(`evil.xyz`)') && oc.includes('[link]') && oc.includes('@\u200beveryone') && !/[\u202a-\u202e]/.test(oc) && (oc.match(/```/g) || []).length === 2 && !oc.includes('<@123456789012345678>') && !oc.includes('a fourth one'), oc);
  reset(); await clear(); const roles = await post('/mod/stray', sb({ author: { id: MEMBER, username: 'x', roles: [...Array.from({ length: 80 }, (_, i) => `7000000000000${String(i).padStart(5, '0')}`), 'junk', 5] } }));
  ok('roles that are not ids are ignored and an enormous list is cut: it is still accepted', roles.json.handled === 'shadow');

  // the brakes
  await calm(60000, 3000); await clear(); await brakes(); reset(); env.BUGWARN_PER_MIN = '3'; const flood = []; for (let i = 0; i < 5; i++) flood.push(await post('/mod/stray', sb({ author: { id: user(), username: `p${i}`, roles: [] } }))); env.BUGWARN_PER_MIN = '600';
  ok('a flood is limited per minute (BUGWARN_PER_MIN): the first three are taken, the rest are answered 429', flood.slice(0, 3).every((r) => r.status === 200) && flood.slice(3).every((r) => r.status === 429) && logPosts().length === 3, flood.map((r) => r.status));
  await calm(600000, 5000); await brakes(); reset(); const many = []; for (let i = 0; i < 24; i++) many.push(await post('/mod/stray', sb({ author: { id: user(), username: `q${i}`, roles: [] } })));
  ok('at most 20 notes in ten minutes: the others are counted, and still answered as handled', many.every((r) => r.status === 200 && r.json.handled === 'shadow' && r.json.strike === 1) && logPosts().length === 20, [many.length, logPosts().length]);
  await brakes(); reset(); await clear();
  const racer = user(), pair = await Promise.all([post('/mod/stray', sb({ author: { id: racer, username: 'race', roles: [] } })), post('/mod/stray', sb({ author: { id: racer, username: 'race', roles: [] } }))]);
  ok('two reports from one person at the same moment are one strike and one note (never two)', logPosts().length === 1 && (await ledger(racer)).length === 1 && pair.every((r) => r.status === 200), [pair.map((r) => r.json.handled), logPosts().length]);
  reset(); await clear(); answer = (m, p) => (m === 'POST' && p === `/channels/${LOG}/messages` ? { status: 500, json: {} } : null);
  const nolog = await post('/mod/stray', sb()); answer = null;
  ok('if the note cannot be posted the report is still counted (and the answer says the note failed)', nolog.status === 200 && nolog.json.handled === 'shadow' && nolog.json.note === 'failed' && (await ledger()).length === 1, nolog.json);

  // a store that is slow or failing (reads of the count are made slow here, so two reports from one person really do overlap)
  reset(); await clear(); await brakes();
  const realGet = kv.get.bind(kv), realPut = kv.put.bind(kv), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  kv.get = async (k, ...a) => { const v = await realGet(k, ...a); if (String(k).startsWith('mod:bw:')) await sleep(400); return v; };
  const overlap = user(), mA = sid(), mB = sid();
  const pA = post('/mod/stray', sb({ message: mA, author: { id: overlap, username: 'one', roles: [] } }));
  let pending = null; for (let i = 0; i < 200 && pending !== 'pending'; i++) { await sleep(5); pending = await realGet(`mod:bm:${mA}`); }   // (the first report is in the middle of being counted)
  const pB = post('/mod/stray', sb({ message: mB, author: { id: overlap, username: 'one', roles: [] } })); const [rA, rB] = await Promise.all([pA, pB]); kv.get = realGet;
  ok('while one report is being counted its message is marked pending, and a second report from the same person that overlaps it is not counted separately: one strike, one note', pending === 'pending' && rA.json.handled === 'shadow' && rB.json.handled === 'busy' && logPosts().length === 1 && (await ledger(overlap)).length === 1, [pending, rA.json, rB.json, logPosts().length]);
  reset(); await clear(); const mErr = sid(), realErr = console.error; console.error = () => {};
  kv.put = async (k, ...a) => { if (String(k).startsWith('mod:bw:shadow')) throw new Error('disk full'); return realPut(k, ...a); };
  const boom = await post('/mod/stray', sb({ message: mErr })); kv.put = realPut; console.error = realErr;
  const again = await post('/mod/stray', sb({ message: mErr }));
  ok('if the count cannot be kept the answer is 502 (so the watcher tries again), nothing is noted, and the message is not remembered: the retry is counted', boom.status === 502 && logPosts().length === 1 && again.json.handled === 'shadow' && again.json.strike === 1, [boom.status, boom.json, again.json]);
  await clear(); await brakes(); reset();

  // the counters say what happened
  const sst = (await getJson('/mod/stats')).json;
  ok('the counters say the mode and how many reports were counted, struck, merged into a burst, from staff, too old and met together', sst.stray?.mode === 'shadow' && sst.stray.counts.hit >= 10 && sst.stray.counts.struck >= 8 && sst.stray.counts.same >= 2 && sst.stray.counts.staff >= 2 && sst.stray.counts.old >= 5 && sst.stray.counts.busy >= 0 && !('phish-link' in sst.stray.counts), sst.stray);
  ok('and the rule counters are as before', sst.counts['phish-link'].flagged >= 0 && sst.autodelete === false);
  await clear(MEMBER); await brakes(); delete env.BUGWARN_MODE; delete env.BUGWARN_PER_MIN;
  ok('switched off again, the mode in the counters says off', (await getJson('/mod/stats')).json.stray.mode === 'off');
}

globalThis.fetch = realFetch; server.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
