// The live mode of the chat-channel notes (worker/src/moderation.js handleStray with BUGWARN_MODE=on, strayAct, tellMember, bugwarnTick), on the REAL worker over an in-memory store; Discord's API is the only thing
// stood in, and every call to it is recorded: the friendly reminder by DM, the private channel when DMs are closed (who may read it, what happens when it cannot be made), the third strike and the jail with its
// timer, who is never touched (looked up on Discord first, fail closed), the Wrong call button, and the cron tick that lets people out and clears the notes.
// Run: `node tests/bugwarn-live.test.mjs`   (offline, a few seconds)
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createMemDriver } from '../server/driver-mem.mjs';
import { createCacheStorage } from '../server/cache-mem.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ''}`); } };

globalThis.caches = createCacheStorage({ maxBytes: 8 * 1024 * 1024 });
const { buildEnv, createCtxFactory, createTacitServer } = await import('../server/harness.mjs');
const workerModule = (await import('../worker/src/index.js')).default;
const { bugwarnTick } = await import('../worker/src/moderation.js');
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const driver = createMemDriver(); const env = buildEnv(driver);
env.DISCORD_PUBLIC_KEY = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
const server = createTacitServer({ workerModule, env, driver, ctxFactory: createCtxFactory() });
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const kv = env.REGISTRY_KV;

const G = '900000000000000001', MODU = '500000000000000001', ROLE = '800000000000000001', BOT = '700000000000000001', LOG = '300000000000000001', QROLE = '800000000000000050', QCH = '300000000000000050',
  BUGS = '300000000000000099', CHAN = '200000000000000001', CAT = '400000000000000001', R1 = '800000000000000061', R2 = '800000000000000062', MANAGED = '800000000000000063', OTHER = '500000000000000077', SECRET = 'w'.repeat(40);
const interact = (payload) => { const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  return fetch(`${base}/discord/interaction`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex'), 'X-Signature-Timestamp': ts }, body }).then((r) => r.json()); };
const click = (custom_id, { user = MODU, roles = [], content = '**Reminder** · the note' } = {}) => interact({ type: 3, guild_id: G, application_id: BOT, channel_id: LOG, member: { user: { id: user, username: `mod${user.slice(-2)}` }, roles }, data: { component_type: 2, custom_id }, message: { content } });
const post = (path, body, secret = SECRET) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret ? { Authorization: `Bearer ${secret}` } : {}) }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
const getJson = (path) => fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${SECRET}` } }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));
let sSeq = 0; const sid = (agoMs = 0) => String((BigInt(Math.floor(Date.now() - agoMs) - 1420070400000) << 22n) + BigInt(++sSeq));
let uSeq = 0; const user = () => `60000000000${String(++uSeq + 6000).padStart(7, '0')}`;
const sb = (o = {}) => ({ guild: G, channel: CHAN, channelName: 'general', message: sid(), author: { id: MEMBER, username: 'newbie', roles: [] }, snippet: 'my swap is not working on the TAC page', matched: ['not working', 'swap', 'my'], joinedDays: 3, ...o });
// Live mode checks the original message and its author before recording a strike.
const messages = new Map();
const stray = (o) => {
  const report = sb(o);
  const path = `/channels/${report.channel}/messages/${report.message}`;
  if (!messages.has(path)) messages.set(path, { id: report.message, author: { id: report.author.id } });
  return post('/mod/stray', report);
};

// Discord stand-in: members with roles, DMs that can be closed, channels that can be made, and a record of every call
const calls = []; let seq = 0, answer = null;
const members = new Map(), channels = new Map(), dmClosed = new Set(), gone = new Set();   // members: id -> { roles, bot }; channels: id -> body it was made with
let roleList = [{ id: G, permissions: '0' }, { id: ROLE, permissions: '8' }, { id: R1, permissions: '0' }, { id: R2, permissions: '0' }, { id: MANAGED, permissions: '0', managed: true }, { id: QROLE, permissions: '0' }];
const realFetch = globalThis.fetch;
const defaultAnswer = (m, p, body) => {
  let x;
  if (m === 'GET' && messages.has(p)) return { status: 200, json: messages.get(p) };
  if (m === 'GET' && p === '/users/@me') return { status: 200, json: { id: BOT } };
  if (m === 'POST' && p === '/users/@me/channels') return { status: 200, json: { id: `dm-${body.recipient_id}` } };
  if (m === 'POST' && (x = p.match(/^\/channels\/dm-(\d+)\/messages$/))) return dmClosed.has(x[1]) ? { status: 403, json: { code: 50007 } } : { status: 200, json: { id: `1${String(++seq).padStart(17, '0')}` } };
  if (m === 'POST' && /^\/guilds\/\d+\/channels$/.test(p)) { const id = `2${String(++seq).padStart(17, '0')}`; channels.set(id, body); return { status: 201, json: { id } }; }
  if (m === 'POST' && /^\/channels\/[^/]+\/messages$/.test(p)) return { status: 200, json: { id: `1${String(++seq).padStart(17, '0')}` } };
  if (m === 'GET' && (x = p.match(/^\/guilds\/\d+\/members\/(\d+)$/))) return gone.has(x[1]) ? { status: 404, json: {} } : { status: 200, json: { user: { id: x[1], bot: !!members.get(x[1])?.bot }, roles: members.get(x[1])?.roles || [], joined_at: '2020-01-01T00:00:00Z' } };
  if (m === 'GET' && /^\/guilds\/\d+\/roles$/.test(p)) return { status: 200, json: roleList };
  if (m === 'PATCH' && (x = p.match(/^\/guilds\/\d+\/members\/(\d+)$/))) { const mem = members.get(x[1]) || { roles: [] }; members.set(x[1], { ...mem, roles: body.roles ?? mem.roles }); return { status: 200, json: {} }; }
  if (m === 'DELETE' && (x = p.match(/^\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/))) { const mem = members.get(x[1]) || { roles: [] }; members.set(x[1], { ...mem, roles: mem.roles.filter((r) => r !== x[2]) }); return { status: 204, json: null }; }
  if (m === 'PUT' && (x = p.match(/^\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/))) { const mem = members.get(x[1]) || { roles: [] }; members.set(x[1], { ...mem, roles: [...mem.roles, x[2]] }); return { status: 204, json: null }; }
  if (m === 'GET' && (x = p.match(/^\/channels\/(\d+)$/))) return channels.has(x[1]) ? { status: 200, json: { id: x[1] } } : { status: 404, json: {} };
  if (m === 'DELETE' && (x = p.match(/^\/channels\/(\d+)$/))) { channels.delete(x[1]); return { status: 200, json: {} }; }
  return { status: 204, json: null };
};
globalThis.fetch = (url, init = {}) => {
  const u = String(url); if (!u.startsWith('https://discord.com/api/v10')) return realFetch(url, init);
  const path = u.slice('https://discord.com/api/v10'.length), method = init.method || 'GET', body = init.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, path, headers: init.headers || {}, body });
  const r = (answer && answer(method, path, body)) || defaultAnswer(method, path, body);
  return Promise.resolve(new Response(r.json === null ? null : JSON.stringify(r.json), { status: r.status }));
};
const MEMBER = '600000000000000001';
const reset = () => { calls.length = 0; answer = null; };
const of = (m, prefix) => calls.filter((c) => c.method === m && c.path.startsWith(prefix));
const logPosts = () => of('POST', `/channels/${LOG}/messages`);
const dmTexts = (u) => of('POST', `/channels/dm-${u}/messages`).map((c) => c.body.content);
const ledger = async (u = MEMBER, mode = 'on') => JSON.parse((await kv.get(`mod:bw:${mode}:${G}:${u}`)) || '[]');
const seed = (times, u = MEMBER, mode = 'on') => kv.put(`mod:bw:${mode}:${G}:${u}`, JSON.stringify(times), { expirationTtl: 3600 });
const brakes = async () => { for (const d of [0, 1]) { await kv.delete(`mod:bwr:${Math.floor(Date.now() / 60000) - d}`); await kv.delete(`mod:bwn:${Math.floor(Date.now() / 600000) - d}`); } };
const fresh = async (roles = [R1, R2]) => { const u = user(); members.set(u, { roles: [...roles] }); await brakes(); return u; };   // a new member, with these roles
const hrs = 3600000;

for (const k of ['BUGWARN_STRIKES', 'BUGWARN_GAP_MINUTES', 'BUGWARN_MAX_AGE_MINUTES', 'BUGWARN_JAIL_HOURS', 'BUGWARN_NOTICE_USER_IDS', 'BUGWARN_NOTICE_DAYS', 'BUGWARN_NOTICE_CATEGORY_ID', 'BUGWARN_NOTICE_MAX_OPEN', 'TICKET_CATEGORY_ID']) delete env[k];
Object.assign(env, { DISCORD_BOT_TOKEN: 'bot-token', DISCORD_GUILD_ID: G, MOD_USER_IDS: MODU, MOD_ROLE_IDS: ROLE, MOD_LOG_CHANNEL_ID: LOG, MOD_WATCH_SECRET: SECRET, BUGS_CHANNEL_ID: BUGS, MOD_QUARANTINE_ROLE_ID: QROLE, MOD_QUARANTINE_CHANNEL_ID: QCH, BUGWARN_MODE: 'on', BUGWARN_PER_MIN: '600' });
members.set(MEMBER, { roles: [R1, R2, MANAGED] });

// ---- strike 1 and 2: a friendly reminder by DM, with a note and a Wrong call button
await brakes(); reset(); const m1 = sid(); const a1 = await stray({ message: m1 });
const dm1 = dmTexts(MEMBER)[0] || '', note1 = logPosts()[0], wcId = note1?.body.components?.[0]?.components?.[0]?.custom_id || '';
ok('the first report is counted (strike 1 of 3) and answered with a reminder by DM', a1.status === 200 && a1.json.handled === 'warned' && a1.json.how === 'dm' && a1.json.strike === 1 && (await ledger()).length === 1, a1.json);
ok('the person is looked up on Discord first (member and roles), then the DM is opened and sent', calls[0].method === 'GET' && calls.slice(0, 2).every((c) => /^\/guilds\/\d+\/(members\/\d+|roles)$/.test(c.path)) && of('POST', '/users/@me/channels').length === 1 && of('POST', '/users/@me/channels')[0].body.recipient_id === MEMBER && dmTexts(MEMBER).length === 1, calls.map((c) => `${c.method} ${c.path}`));
ok('the reminder is friendly and plain: it names the message\'s channel, points to the bugs channel, says it is not a punishment and which strike it is, and can ping nobody', dm1.includes(`<#${CHAN}>`) && dm1.includes(`<#${BUGS}>`) && /friendly reminder \(1 of 3\), not a punishment/.test(dm1) && !/pauses your access/.test(dm1) && JSON.stringify(of('POST', '/channels/dm-')[0].body.allowed_mentions) === '{"parse":[]}', dm1);
ok('the mod-log gets a silent note: who, where, which strike, how they were told, the words that matched, the text in a code block, a link, and a Wrong call button',
  logPosts().length === 1 && note1.body.flags === 4100 && JSON.stringify(note1.body.allowed_mentions) === '{"parse":[]}' && note1.body.content.startsWith(`**Reminder** · <@${MEMBER}> (\`newbie\`) in <#${CHAN}> · strike 1 of 3 · told by DM`)
  && note1.body.content.includes('(`not working` `swap` `my`)') && note1.body.content.includes('```\nmy swap is not working on the TAC page\n```') && note1.body.content.includes(`https://discord.com/channels/${G}/${CHAN}/${m1}`) && /^mod:bx:[0-9a-f]{16}$/.test(wcId) && note1.body.components[0].components[0].label === 'Wrong call', note1.body);
ok('nothing else is done to them: no jail, no timeout, no role change, nothing removed', of('PATCH', '/').length === 0 && of('DELETE', '/').length === 0 && of('PUT', '/').length === 0 && (await ledger(MEMBER, 'shadow')).length === 0);
reset(); await seed([Date.now() - 2 * hrs]); const a2 = await stray(), dm2 = dmTexts(MEMBER)[0] || '';
ok('the second strike is a reminder too, and it says what the next one will do (a pause of 24 hours)', a2.json.handled === 'warned' && a2.json.strike === 2 && /friendly reminder \(2 of 3\)/.test(dm2) && /One more bug report outside <#300000000000000099> pauses your access to the rest of the server for 24 hours\./.test(dm2) && of('PATCH', '/').length === 0, [a2.json, dm2]);

// ---- strike 3: the jail, with a timer
await brakes(); reset(); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs]); const t0 = Date.now(); const a3 = await stray();
const jailPatch = of('PATCH', `/guilds/${G}/members/${MEMBER}`)[0], rec3 = JSON.parse((await kv.get(`mod:q:${G}:${MEMBER}`)) || 'null'), timer3 = Number(await kv.get(`mod:qd:${G}:${MEMBER}`));
ok('the third strike jails the person: the answer says so, and their count starts again', a3.json.handled === 'jailed' && a3.json.strike === 3 && (await ledger()).length === 0, a3.json);
ok('the jail takes their roles off and puts only the jail role on (a role Discord manages stays), the audit log says the rule did it', jailPatch && JSON.stringify(jailPatch.body.roles) === JSON.stringify([QROLE, MANAGED]) && /jailed by the bug-report rule: 3 bug reports outside the bugs channel/.test(decodeURIComponent(jailPatch.headers['X-Audit-Log-Reason'] || '')), jailPatch);
ok('their roles are kept for later, with who did it ("auto") and when it ends (24 hours from now), and a timer is set', rec3 && JSON.stringify(rec3.roles) === JSON.stringify([R1, R2]) && rec3.by === 'auto' && Math.abs(rec3.until - (t0 + 24 * hrs)) < 60000 && timer3 === rec3.until, [rec3, timer3]);
const qMsg = of('POST', `/channels/${QCH}/messages`)[0], jailDm = dmTexts(MEMBER)[0] || '';
ok('they are told in the jail channel (a ping for them alone) and by DM, in plain words: three reports, 24 hours, it comes back by itself, a moderator can let them out earlier',
  qMsg && qMsg.body.content.includes(`<@${MEMBER}>`) && /for 24 hours; it comes back by itself/.test(qMsg.body.content) && JSON.stringify(qMsg.body.allowed_mentions) === JSON.stringify({ parse: [], users: [MEMBER] })
  && /3 bug reports outside <#300000000000000099>/.test(jailDm) && /for 24 hours; it comes back by itself/.test(jailDm) && jailDm.includes(`<#${QCH}>`) && /a moderator can let you out earlier/.test(jailDm), [qMsg?.body, jailDm]);
const revNote = logPosts().find((c) => /\*\*Jailed\*\*/.test(c.body.content)), strikeNote = logPosts().find((c) => /\*\*Third strike\*\*/.test(c.body.content));
ok('the reviewers are pinged with Unjail and Review kick (it says the rule did it, and until when), and a silent note says what was said and how the person was told',
  revNote && revNote.body.flags === 4 && JSON.stringify(revNote.body.allowed_mentions.users) === JSON.stringify([MODU]) && /by the bug-report rule · until <t:\d+:f>/.test(revNote.body.content) && revNote.body.components[0].components.map((c) => c.label).join() === 'Unjail,Review kick'
  && strikeNote && strikeNote.body.flags === 4100 && /jailed for 24 hours · told by DM/.test(strikeNote.body.content) && strikeNote.body.content.includes('my swap is not working on the TAC page'), logPosts().map((c) => c.body.content.slice(0, 60)));

// ---- the length of the jail, and a person who is already jailed
await brakes(); reset(); const ua = await fresh(); env.BUGWARN_JAIL_HOURS = '0'; await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], ua); const z0 = await stray({ author: { id: ua, username: 'zero', roles: [] } }); delete env.BUGWARN_JAIL_HOURS;
const recZ = JSON.parse((await kv.get(`mod:q:${G}:${ua}`)) || 'null');
ok('BUGWARN_JAIL_HOURS=0 jails until a moderator lets them out: no end time, no timer, and the words say so', z0.json.handled === 'jailed' && recZ && !('until' in recZ) && (await kv.get(`mod:qd:${G}:${ua}`)) === null && /until a moderator lets you back in/.test(dmTexts(ua)[0]) && !/by itself/.test(dmTexts(ua)[0]), [z0.json, recZ]);
for (const bad of ['soon', '', '-3', '9999']) { await brakes(); reset(); const ub = await fresh(); env.BUGWARN_JAIL_HOURS = bad; await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], ub); await stray({ author: { id: ub, username: 'x', roles: [] } }); delete env.BUGWARN_JAIL_HOURS;
  const r = JSON.parse((await kv.get(`mod:q:${G}:${ub}`)) || 'null'); if (!(r && Math.abs(r.until - (Date.now() + 24 * hrs)) < 120000)) ok(`a jail length that is not sensible is 24 hours: ${JSON.stringify(bad)}`, false, r); }
await brakes(); reset(); env.BUGWARN_JAIL_HOURS = '6'; const uh = await fresh(); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], uh); await stray({ author: { id: uh, username: 'six', roles: [] } }); delete env.BUGWARN_JAIL_HOURS;
ok('and BUGWARN_JAIL_HOURS sets it (6 hours)', Math.abs(JSON.parse(await kv.get(`mod:q:${G}:${uh}`)).until - (Date.now() + 6 * hrs)) < 120000 && /for 6 hours/.test(dmTexts(uh)[0]));
await brakes(); reset(); const uj = await fresh([QROLE]); await kv.put(`mod:q:${G}:${uj}`, JSON.stringify({ roles: [R1], role: QROLE, name: 'jailed', by: MODU, at: Date.now() - hrs }), { expirationTtl: 3600 }); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], uj);
const aj = await stray({ author: { id: uj, username: 'jailed', roles: [] } });
ok('someone who is already jailed is not jailed again: nothing is changed, and a silent note says so', aj.json.handled === 'jailed' && of('PATCH', '/').length === 0 && of('POST', `/channels/${QCH}/messages`).length === 0 && logPosts().some((c) => /already jailed: nothing more was done/.test(c.body.content)), logPosts().map((c) => c.body.content.slice(0, 70)));
await brakes(); reset(); delete env.MOD_QUARANTINE_ROLE_ID; const un = await fresh(); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], un); const anj = await stray({ author: { id: un, username: 'nojail', roles: [] } }); env.MOD_QUARANTINE_ROLE_ID = QROLE;
const needNote = logPosts().find((c) => /Third bug report outside the bugs channel/.test(c.body.content));
ok('with no jail set up the third strike changes nothing but pings the reviewers (Review kick), saying why', anj.json.handled === 'jail-failed' && of('PATCH', '/').length === 0 && needNote && needNote.body.flags === 4 && /Jail is not set up yet/.test(needNote.body.content) && needNote.body.components[0].components.map((c) => c.label).join() === 'Review kick', needNote?.body);
await brakes(); reset(); const uf = await fresh(); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], uf); answer = (m, p) => (m === 'PATCH' ? { status: 403, json: {} } : null); const af = await stray({ author: { id: uf, username: 'refused', roles: [] } });
ok('if Discord refuses the jail, no record or timer is left behind, and the reviewers are told', af.json.handled === 'jail-failed' && (await kv.get(`mod:q:${G}:${uf}`)) === null && (await kv.get(`mod:qd:${G}:${uf}`)) === null && logPosts().some((c) => c.body.flags === 4 && /the jail did not happen/.test(c.body.content)), logPosts().map((c) => c.body.content.slice(0, 80)));

// ---- who is never touched: looked up on Discord first, and a failed look-up is no pass
await brakes(); reset(); members.set('600000000000000401', { roles: [ROLE] }); const s1 = await stray({ author: { id: '600000000000000401', username: 'helper', roles: [] } });
ok('someone whose roles add up to a moderator permission (as Discord has them, whatever the report said) is not counted, reminded or jailed', s1.json.handled === 'staff' && dmTexts('600000000000000401').length === 0 && of('PATCH', '/').length === 0 && (await ledger('600000000000000401')).length === 0, s1.json);
await brakes(); reset(); members.set('600000000000000402', { roles: [], bot: true }); const s2 = await stray({ author: { id: '600000000000000402', username: 'robot', roles: [] } });
ok('a bot is not either', s2.json.handled === 'staff' && of('POST', '/users/@me/channels').length === 0 && (await ledger('600000000000000402')).length === 0);
await brakes(); reset(); gone.add('600000000000000403'); const s3 = await stray({ author: { id: '600000000000000403', username: 'left', roles: [] } });
ok('someone who has left the server gets nothing and is not counted', s3.json.handled === 'gone' && of('POST', '/users/@me/channels').length === 0 && (await ledger('600000000000000403')).length === 0, s3.json);
await brakes(); reset(); const s4 = await stray({ author: { id: MODU, username: 'boss', roles: [] } });
ok('the person on the moderation list is passed over before Discord is even asked', s4.json.handled === 'staff' && calls.length === 0);
await brakes(); reset(); const s5id = await fresh(); const m5 = sid(); answer = (m, p) => (m === 'GET' && /\/roles$/.test(p) ? { status: 500, json: {} } : null); const s5 = await stray({ message: m5, author: { id: s5id, username: 'unknown', roles: [] } });
ok('if the roles cannot be read the answer is 502 (the watcher tries again): nothing is counted, nothing is sent, and the message is not remembered', s5.status === 502 && (await ledger(s5id)).length === 0 && of('POST', '/users/@me/channels').length === 0 && (await kv.get(`mod:bm:${m5}`)) === null, [s5.status, s5.json]);
reset(); const s5b = await stray({ message: m5, author: { id: s5id, username: 'unknown', roles: [] } });
ok('and when Discord answers again the same message is counted and answered', s5b.json.handled === 'warned' && (await ledger(s5id)).length === 1);
await brakes(); reset(); const s6id = await fresh(); answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 500, json: {} } : null); const s6 = await stray({ author: { id: s6id, username: 'unknown', roles: [] } });
ok('nor is a member look-up that fails taken for a pass', s6.status === 502 && (await ledger(s6id)).length === 0 && of('POST', '/users/@me/channels').length === 0);

for (const [reason, response] of [
  ['deleted', { status: 404, json: { code: 10008 } }],
  ['by another author', { status: 200, json: { author: { id: MEMBER } } }],
  ['temporarily unreadable', { status: 500, json: {} }],
]) {
  reset();
  const author = { id: await fresh(), username: 'reader', roles: [] }, message = sid();
  const path = `/channels/${CHAN}/messages/${message}`;
  answer = (m, p) => m === 'GET' && p === path ? response : null;
  const result = await stray({ message, author });
  const retry = response.status === 500;
  ok(`a message that is ${reason} causes no strike or Discord write`,
    calls.some(c => c.path === path) && calls.every(c => c.method === 'GET') && (await ledger(author.id)).length === 0 &&
    (retry ? result.status === 502 : result.status === 200 && result.json.handled === 'gone'), result.json);
  if (retry) {
    reset();
    const again = await stray({ message, author });
    ok('the same report can be retried after the message lookup recovers',
      again.json.handled === 'warned' && (await ledger(author.id)).length === 1 && dmTexts(author.id).length === 1);
  }
}

// ---- the same rules as before still hold in the live mode
await brakes(); reset(); const old = await stray({ message: sid(2 * hrs), author: { id: MEMBER, username: 'old', roles: [] } });
ok('forward-looking still: a message from two hours ago is ignored, nothing is sent', old.json.handled === 'old' && calls.length === 0);
await brakes(); reset(); const ub1 = await fresh(); const b1 = await stray({ author: { id: ub1, username: 'burst', roles: [] } }), b2 = await stray({ author: { id: ub1, username: 'burst', roles: [] } }), d1 = await stray({ message: b1 && sb().message, author: { id: ub1, username: 'burst', roles: [] } });
ok('a burst of messages is one strike and one reminder', b1.json.handled === 'warned' && b2.json.handled === 'same-burst' && d1.json.handled === 'same-burst' && dmTexts(ub1).length === 1 && (await ledger(ub1)).length === 1);
await brakes(); reset(); const m7 = sid(), ud = await fresh(); await stray({ message: m7, author: { id: ud, username: 'dup', roles: [] } }); const dup = await stray({ message: m7, author: { id: ud, username: 'dup', roles: [] } });
ok('a retry of the same message is a duplicate: no second reminder', dup.json.handled === 'duplicate' && dmTexts(ud).length === 1);
await brakes(); reset(); const uo = await fresh(); await seed([Date.now() - 2 * hrs], uo, 'shadow'); const lo = await stray({ author: { id: uo, username: 'shadowed', roles: [] } });
ok('what was counted in shadow mode does not count in the live mode: the first live report is strike 1', lo.json.strike === 1 && (await ledger(uo, 'shadow')).length === 1);
await brakes(); reset(); env.BUGWARN_MODE = 'shadow'; const us = await fresh(); const sh = await stray({ author: { id: us, username: 'sh', roles: [] } }); env.BUGWARN_MODE = 'on';
ok('in shadow mode nothing is sent to anyone, as before', sh.json.handled === 'shadow' && of('POST', '/users/@me/channels').length === 0 && of('GET', '/guilds/').length === 0);
await brakes(); reset(); const wasLog = env.MOD_LOG_CHANNEL_ID; delete env.MOD_LOG_CHANNEL_ID; const nl = await stray({ author: { id: await fresh(), username: 'nolog', roles: [] } }); env.MOD_LOG_CHANNEL_ID = wasLog;
ok('with no mod-log channel nothing is done at all (503)', nl.status === 503 && calls.length === 0);

// ---- DMs closed: a private channel that only the person, the bot and the named reader can read
await brakes(); reset(); const ui = await fresh(); dmClosed.add(ui); answer = (m, p) => (m === 'GET' && p === '/users/@me' ? { status: 500, json: {} } : null); const noId = await stray({ author: { id: ui, username: 'noid', roles: [] } });
ok('if the bot\'s own id cannot be read no channel is made (it could not be let in), and the person counts as not reached', noId.json.handled === 'unreached' && of('POST', `/guilds/${G}/channels`).length === 0 && (await ledger(ui)).length === 1, noId.json);
await brakes(); reset(); const uc = await fresh(); dmClosed.add(uc); const c1 = await stray({ author: { id: uc, username: 'Closed DM!', roles: [] } });
const chId = [...channels.keys()].at(-1), chBody = channels.get(chId), ow = (id) => chBody?.permission_overwrites.find((x) => x.id === id);
ok('with DMs closed a private channel is made, and the answer and the note say so', c1.json.handled === 'warned' && c1.json.how === 'channel' && of('POST', `/guilds/${G}/channels`).length === 1 && logPosts()[0].body.content.includes(`told in a private channel (<#${chId}>)`), [c1.json, logPosts()[0]?.body.content]);
ok('it is a text channel with a plain name and no category (none is set)', chBody && chBody.type === 0 && /^note-closed-dm-[0-9a-f]{4}$/.test(chBody.name) && !('parent_id' in chBody), chBody);
ok('everybody is shut out (the @everyone overwrite denies viewing) and exactly three are let in: the person, the one reader (z, from MOD_USER_IDS), and the bot; the moderator role is not among them',
  chBody.permission_overwrites.length === 4 && ow(G)?.deny === '1024' && ow(G)?.allow === '0' && ow(uc)?.type === 1 && BigInt(ow(uc).allow) === 1024n + 2048n + 65536n + 32768n + 16384n && ow(MODU)?.type === 1 && ow(MODU).allow === String(1024n + 2048n + 65536n) && ow(BOT)?.type === 1 && BigInt(ow(BOT).allow) === 1024n + 2048n + 65536n + 16n && !ow(ROLE), chBody.permission_overwrites);
const chMsg = of('POST', `/channels/${chId}/messages`)[0];
ok('the reminder is posted in it with a ping for that person alone, and the channel is remembered (for the clean-up and for the next notice)', chMsg && chMsg.body.content.startsWith(`<@${uc}> Thanks for flagging a problem.`) && JSON.stringify(chMsg.body.allowed_mentions) === JSON.stringify({ parse: [], users: [uc] }) && (await kv.get(`mod:bwu:${G}:${uc}`)) === chId && !!(await kv.get(`mod:bwc:${chId}`)), [chMsg?.body]);
reset(); await seed([Date.now() - 2 * hrs], uc); const c2 = await stray({ author: { id: uc, username: 'Closed DM!', roles: [] } });
ok('the next notice goes into the same channel: no second one is made', c2.json.how === 'channel' && of('POST', `/guilds/${G}/channels`).length === 0 && of('POST', `/channels/${chId}/messages`).length === 1 && /\(2 of 3\)/.test(of('POST', `/channels/${chId}/messages`)[0].body.content), [c2.json]);
reset(); await seed([Date.now() - 2 * hrs], uc); answer = (m, p) => (m === 'GET' && p === `/channels/${chId}` ? { status: 500, json: {} } : null); const c2b = await stray({ author: { id: uc, username: 'Closed DM!', roles: [] } });
ok('if the earlier channel cannot be looked up (Discord says 500) no second one is made: the person counts as not reached this time', c2b.json.handled === 'unreached' && of('POST', `/guilds/${G}/channels`).length === 0, c2b.json);
reset(); channels.delete(chId); await seed([], uc); await kv.put(`mod:bw:on:${G}:${uc}`, JSON.stringify([Date.now() - 2 * hrs]), { expirationTtl: 3600 }); const c3 = await stray({ author: { id: uc, username: 'Closed DM!', roles: [] } }); const chId2 = [...channels.keys()].at(-1);
ok('if that channel was deleted by hand a new one is made, and the old records are replaced', c3.json.how === 'channel' && chId2 !== chId && (await kv.get(`mod:bwu:${G}:${uc}`)) === chId2 && (await kv.get(`mod:bwc:${chId}`)) === null && !!(await kv.get(`mod:bwc:${chId2}`)), [c3.json, chId, chId2]);
await brakes(); reset(); const ur = await fresh(); dmClosed.add(ur); env.BUGWARN_NOTICE_USER_IDS = OTHER; await stray({ author: { id: ur, username: 'reader', roles: [] } }); delete env.BUGWARN_NOTICE_USER_IDS; const rBody = [...channels.values()].at(-1);
ok('BUGWARN_NOTICE_USER_IDS names who else can read it (and then it is not MOD_USER_IDS)', rBody.permission_overwrites.some((x) => x.id === OTHER) && !rBody.permission_overwrites.some((x) => x.id === MODU) && rBody.permission_overwrites.length === 4, rBody.permission_overwrites.map((x) => x.id));
await brakes(); reset(); const udup = await fresh(); dmClosed.add(udup); env.BUGWARN_NOTICE_USER_IDS = `${udup},${OTHER}`; await stray({ author: { id: udup, username: 'duplicate', roles: [] } }); delete env.BUGWARN_NOTICE_USER_IDS; const dBody = [...channels.values()].at(-1);
ok('a reader who is the person themselves (or the bot) is not listed twice: Discord would refuse a duplicate', dBody.permission_overwrites.filter((x) => x.id === udup).length === 1 && dBody.permission_overwrites.filter((x) => x.id === OTHER).length === 1 && new Set(dBody.permission_overwrites.map((x) => x.id)).size === dBody.permission_overwrites.length, dBody.permission_overwrites.map((x) => x.id));
await brakes(); reset(); const uk = await fresh(); dmClosed.add(uk); env.BUGWARN_NOTICE_CATEGORY_ID = CAT; await stray({ author: { id: uk, username: 'category', roles: [] } }); delete env.BUGWARN_NOTICE_CATEGORY_ID; const kBody = [...channels.values()].at(-1);
ok('BUGWARN_NOTICE_CATEGORY_ID says where the channel goes (the ticket category is the fallback)', kBody.parent_id === CAT);
await brakes(); reset(); const ut = await fresh(); dmClosed.add(ut); env.TICKET_CATEGORY_ID = '400000000000000002'; await stray({ author: { id: ut, username: 'tickets', roles: [] } }); delete env.TICKET_CATEGORY_ID;
ok('...and TICKET_CATEGORY_ID is that fallback', [...channels.values()].at(-1).parent_id === '400000000000000002');
await brakes(); reset(); const u4 = await fresh(); dmClosed.add(u4); env.BUGWARN_NOTICE_CATEGORY_ID = CAT; let tries = 0; answer = (m, p, b) => (m === 'POST' && /\/guilds\/\d+\/channels$/.test(p) && ++tries === 1 && b.parent_id ? { status: 400, json: {} } : null);
const full = await stray({ author: { id: u4, username: 'full', roles: [] } }); delete env.BUGWARN_NOTICE_CATEGORY_ID;
ok('a full category (400) makes the channel outside it rather than none', full.json.how === 'channel' && of('POST', `/guilds/${G}/channels`).length === 2 && !('parent_id' in of('POST', `/guilds/${G}/channels`)[1].body), of('POST', `/guilds/${G}/channels`).map((c) => c.body.parent_id));
await brakes(); reset(); const u5 = await fresh(); dmClosed.add(u5); tries = 0; answer = (m, p) => (m === 'POST' && /\/guilds\/\d+\/channels$/.test(p) && ++tries === 1 ? { status: 403, json: {} } : null);
const plainPerm = await stray({ author: { id: u5, username: 'plain', roles: [] } }), pb = of('POST', `/guilds/${G}/channels`)[1]?.body;
ok('if the full set of permissions is refused (403) the plain one still gives a working channel', plainPerm.json.how === 'channel' && pb && BigInt(pb.permission_overwrites.find((x) => x.id === u5).allow) === 1024n + 2048n + 65536n && BigInt(pb.permission_overwrites.find((x) => x.id === BOT).allow) === 1024n + 2048n + 65536n, pb?.permission_overwrites);
await brakes(); reset(); const u6 = await fresh(); dmClosed.add(u6); answer = (m, p) => (m === 'POST' && p === '/users/@me/channels' ? { status: 403, json: {} } : null); const noDmChannel = await stray({ author: { id: u6, username: 'nodm', roles: [] } });
ok('if the DM itself cannot even be opened the private channel is used', noDmChannel.json.how === 'channel');
await brakes(); reset(); const u7 = await fresh(); dmClosed.add(u7); answer = (m, p) => (m === 'POST' && /\/guilds\/\d+\/channels$/.test(p) ? { status: 500, json: {} } : null); const noCh = await stray({ author: { id: u7, username: 'nochannel', roles: [] } });
ok('if no channel can be made either the strike is still counted, the answer says they were not reached, and the note says it', noCh.json.handled === 'unreached' && (await ledger(u7)).length === 1 && /could not be told \(DMs closed, and no private channel could be made\)/.test(logPosts()[0].body.content), [noCh.json, logPosts()[0]?.body.content]);
await brakes(); reset(); const u8 = await fresh(); dmClosed.add(u8); env.BUGWARN_NOTICE_MAX_OPEN = '1'; const capped = await stray({ author: { id: u8, username: 'capped', roles: [] } }); delete env.BUGWARN_NOTICE_MAX_OPEN;
ok('at most BUGWARN_NOTICE_MAX_OPEN notes are open at once: past that nobody is bothered with a new channel', capped.json.handled === 'unreached' && of('POST', `/guilds/${G}/channels`).length === 0, capped.json);
await brakes(); reset();
ok('a person whose DM works is never given a channel', (await stray({ author: { id: await fresh(), username: 'works', roles: [] } })).json.how === 'dm' && of('POST', `/guilds/${G}/channels`).length === 0);

// ---- Wrong call
await brakes(); reset(); const uw = await fresh(); const w1 = await stray({ author: { id: uw, username: 'wrong', roles: [] } }), wc1 = logPosts()[0].body.components[0].components[0].custom_id;
await seed([...(await ledger(uw)), Date.now() + 1], uw);   // (a later strike: the button must take back only its own)
const times0 = await ledger(uw);
const strangers = await click(wc1, { user: '600000000000000999' });
ok('a stranger cannot press Wrong call', /Only the moderators/.test(strangers.data.content) && (await ledger(uw)).length === 2);
const pressed = await click(wc1, { content: '**Reminder** · the note' });
ok('a moderator takes back exactly that strike (the later one stays), and the note says so', /Marked a wrong call by mod01: the strike it counted was taken back/.test(pressed.data.content) && (await ledger(uw)).length === 1 && (await ledger(uw))[0] === times0[1], [pressed.data.content, await ledger(uw)]);
const again = await click(wc1);
ok('it cannot be pressed twice', /expired/.test(again.data.content) && (await ledger(uw)).length === 1);
await brakes(); reset(); const ux = await fresh(); await stray({ author: { id: ux, username: 'gone', roles: [] } }); const wc2 = logPosts()[0].body.components[0].components[0].custom_id; await kv.delete(`mod:bw:on:${G}:${ux}`);
const late = await click(wc2);
ok('if the strike has been cleared or has aged out the button says nothing was taken back', /nothing was taken back/.test(late.data.content));
await kv.put('mod:bwx:00000000000000aa', JSON.stringify({ guild: '900000000000000002', user: MEMBER, name: 'elsewhere', at: 1 }), { expirationTtl: 600 });
const foreign = await click('mod:bx:00000000000000aa');
ok('a Wrong call record that belongs to another server is refused', /not for this server/.test(foreign.data.content));
const wstat = (await getJson('/mod/stats')).json.stray;
ok('the counters say how many were warned, jailed, not reached and called wrong', wstat.mode === 'on' && wstat.counts.warned >= 5 && wstat.counts.jailed >= 3 && wstat.counts.unreached >= 2 && wstat.counts.wrong >= 2, wstat);

// ---- the timer: a jail with an end is let out by the cron tick, whatever the mode is now
const tj = await fresh([R1, R2, MANAGED]); await brakes(); reset(); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], tj); await stray({ author: { id: tj, username: 'timed', roles: [] } });
const until = Number(await kv.get(`mod:qd:${G}:${tj}`)); reset();
await bugwarnTick(env, fetch, until - 60000);
ok('before the end of a jail the tick leaves that person alone (other jails that are already due are let out meanwhile)', !calls.some((c) => c.path.includes(tj)) && members.get(tj).roles.includes(QROLE) && (await kv.get(`mod:q:${G}:${tj}`)) !== null);
env.BUGWARN_MODE = 'off'; reset(); await bugwarnTick(env, fetch, until + 1000);
ok('when the time is up the tick lets the person out, even with the mode switched off now: the jail role comes off, the kept roles come back, the record and the timer are gone', !members.get(tj).roles.includes(QROLE) && [R1, R2].every((r) => members.get(tj).roles.includes(r)) && (await kv.get(`mod:q:${G}:${tj}`)) === null && (await kv.get(`mod:qd:${G}:${tj}`)) === null, [members.get(tj), calls.map((c) => `${c.method} ${c.path}`)]);
ok('the audit log says the timer did it, the mod-log gets a silent line, and the person gets a short DM (never a channel)', of('DELETE', `/guilds/${G}/members/${tj}/roles/${QROLE}`).every((c) => /unjailed by the timer \(time served\)/.test(decodeURIComponent(c.headers['X-Audit-Log-Reason'] || ''))) && logPosts().some((c) => /\*\*Unjailed\*\* · .* by the timer \(time served\)/.test(c.body.content) && c.body.flags === 4100)
  && /Your pause is over/.test(dmTexts(tj)[0]) && of('POST', `/guilds/${G}/channels`).length === 0, [dmTexts(tj), logPosts().map((c) => c.body.content.slice(0, 80))]);
env.BUGWARN_MODE = 'on'; reset(); await bugwarnTick(env, fetch, until + 2000);
ok('a second tick finds nothing to do', calls.length === 0 || calls.every((c) => c.method === 'GET'));
const tl = await fresh(); await kv.put(`mod:q:${G}:${tl}`, JSON.stringify({ roles: [R1], role: QROLE, name: 'leaver', by: 'auto', at: Date.now() - hrs, until: Date.now() - 1000 }), { expirationTtl: 3600 }); await kv.put(`mod:qd:${G}:${tl}`, String(Date.now() - 1000), { expirationTtl: 3600 }); gone.add(tl); reset();
await bugwarnTick(env, fetch, Date.now());
ok('someone who left the server while jailed: the record and the timer are cleared, and nobody is messaged', (await kv.get(`mod:q:${G}:${tl}`)) === null && (await kv.get(`mod:qd:${G}:${tl}`)) === null && of('POST', '/users/@me/channels').length === 0);
const tf = await fresh([R1]); await kv.put(`mod:q:${G}:${tf}`, JSON.stringify({ roles: [R1], role: QROLE, name: 'retry', by: 'auto', at: Date.now() - hrs, until: Date.now() - 1000 }), { expirationTtl: 3600 }); await kv.put(`mod:qd:${G}:${tf}`, String(Date.now() - 1000), { expirationTtl: 3600 }); members.set(tf, { roles: [QROLE] });
reset(); answer = (m, p) => (m === 'GET' && /\/members\//.test(p) ? { status: 500, json: {} } : null); await bugwarnTick(env, fetch, Date.now());
ok('if Discord says no the timer stays and the person stays jailed', (await kv.get(`mod:qd:${G}:${tf}`)) !== null && (await kv.get(`mod:q:${G}:${tf}`)) !== null && members.get(tf).roles.includes(QROLE));
reset(); await bugwarnTick(env, fetch, Date.now());
ok('and the next tick (Discord answers) lets them out', (await kv.get(`mod:qd:${G}:${tf}`)) === null && (await kv.get(`mod:q:${G}:${tf}`)) === null && !members.get(tf).roles.includes(QROLE));
const tm = await fresh([R1]); await brakes(); reset(); await seed([Date.now() - 3 * hrs, Date.now() - 2 * hrs], tm); await stray({ author: { id: tm, username: 'manual', roles: [] } });
const relBtn = logPosts().find((c) => /\*\*Jailed\*\*/.test(c.body.content)).body.components[0].components[0].custom_id; reset();
const unjail = await click(relBtn, { content: '**Jailed**' });
ok('a moderator\'s Unjail button on the jail notice lets the person out and also cancels the timer', /Unjailed manual/.test(unjail.data.content) && (await kv.get(`mod:qd:${G}:${tm}`)) === null && (await kv.get(`mod:q:${G}:${tm}`)) === null, [unjail.data.content]);
const tn = await fresh(); await kv.put(`mod:qd:${G}:${tn}`, String(Date.now() - 1000), { expirationTtl: 600 }); reset(); await bugwarnTick(env, fetch, Date.now());
ok('a timer whose jail record is already gone (someone let them out by hand) is cleared without any call that changes anything', (await kv.get(`mod:qd:${G}:${tn}`)) === null && of('PUT', '/').length === 0 && of('DELETE', '/').length === 0 && of('PATCH', '/').length === 0 && of('POST', '/users/@me/channels').length === 0, calls.map((c) => `${c.method} ${c.path}`));
await kv.put(`mod:qd:${G}:600000000000009991`, 'soon', { expirationTtl: 600 }); await kv.put('mod:qd:nonsense', String(Date.now() - 1000), { expirationTtl: 600 }); reset(); await bugwarnTick(env, fetch, Date.now());
ok('a timer that makes no sense is removed, not run', (await kv.get(`mod:qd:${G}:600000000000009991`)) === null && (await kv.get('mod:qd:nonsense')) === null);

// ---- the clean-up of private notes
const day = 86400000; const oldCh = '200000000000009001', youngCh = '200000000000009002', goneCh = '200000000000009003', uOld = user(), uYoung = user(), uGone = user();
channels.set(oldCh, {}); channels.set(youngCh, {});
for (const [id, u, at] of [[oldCh, uOld, Date.now() - 8 * day], [youngCh, uYoung, Date.now() - 2 * day], [goneCh, uGone, Date.now() - 9 * day]]) { await kv.put(`mod:bwc:${id}`, JSON.stringify({ user: u, guild: G, at }), { expirationTtl: 3600 }); await kv.put(`mod:bwu:${G}:${u}`, id, { expirationTtl: 3600 }); }
reset(); await bugwarnTick(env, fetch, Date.now());
ok('a note older than a week is deleted with its records; a younger one is left; one that was deleted by hand is just forgotten', of('DELETE', `/channels/${oldCh}`).length === 1 && !channels.has(oldCh) && (await kv.get(`mod:bwc:${oldCh}`)) === null && (await kv.get(`mod:bwu:${G}:${uOld}`)) === null
  && channels.has(youngCh) && (await kv.get(`mod:bwc:${youngCh}`)) !== null && (await kv.get(`mod:bwu:${G}:${uYoung}`)) === youngCh && (await kv.get(`mod:bwc:${goneCh}`)) === null, calls.map((c) => `${c.method} ${c.path}`));
const oldCh2 = '200000000000009005', newer = '200000000000009006', uSwap = user(); channels.set(oldCh2, {}); channels.set(newer, {});
await kv.put(`mod:bwc:${oldCh2}`, JSON.stringify({ user: uSwap, guild: G, at: Date.now() - 8 * day }), { expirationTtl: 3600 }); await kv.put(`mod:bwu:${G}:${uSwap}`, newer, { expirationTtl: 3600 }); reset(); await bugwarnTick(env, fetch, Date.now());
ok('the clean-up of an old note leaves the person\'s record alone when it already points at a newer channel', !channels.has(oldCh2) && (await kv.get(`mod:bwu:${G}:${uSwap}`)) === newer);
reset(); env.BUGWARN_NOTICE_DAYS = '1'; await bugwarnTick(env, fetch, Date.now()); delete env.BUGWARN_NOTICE_DAYS;
ok('BUGWARN_NOTICE_DAYS sets how long (1 day: the two-day-old one goes now)', !channels.has(youngCh) && (await kv.get(`mod:bwc:${youngCh}`)) === null);
const stuck = '200000000000009004'; channels.set(stuck, {}); await kv.put(`mod:bwc:${stuck}`, JSON.stringify({ user: uOld, guild: G, at: Date.now() - 9 * day }), { expirationTtl: 3600 }); reset(); answer = (m, p) => (m === 'DELETE' ? { status: 500, json: {} } : null); await bugwarnTick(env, fetch, Date.now());
ok('if Discord will not delete it the record stays, to try again next time', (await kv.get(`mod:bwc:${stuck}`)) !== null && channels.has(stuck));
const flaky = '200000000000009007', uFl = user(); channels.set(flaky, {}); await kv.put(`mod:bwc:${flaky}`, JSON.stringify({ user: uFl, guild: G, at: Date.now() - 9 * day }), { expirationTtl: 3600 });
const realList = kv.list.bind(kv), realErr = console.error; kv.list = async (o, ...a) => { if (o?.prefix === 'mod:qd:') throw new Error('the store failed'); return realList(o, ...a); }; console.error = () => {}; reset();
const survived = await bugwarnTick(env, fetch, Date.now()).then(() => 'fine', () => 'threw'); kv.list = realList; console.error = realErr;
ok('if one part of the tick fails (the store cannot list the timers) the other still runs, and nothing throws: the old note is cleared', survived === 'fine' && !channels.has(flaky) && (await kv.get(`mod:bwc:${flaky}`)) === null);
reset(); answer = () => ({ status: 500, json: {} }); const sturdy = await bugwarnTick(env, fetch, Date.now()).then(() => 'fine', () => 'threw');
ok('the tick never throws, even with Discord down', sturdy === 'fine');
const tNo = await fresh([QROLE]); await kv.put(`mod:q:${G}:${tNo}`, JSON.stringify({ roles: [R1], role: QROLE, name: 'waiting', by: 'auto', at: Date.now() - hrs, until: Date.now() - 1000 }), { expirationTtl: 3600 }); await kv.put(`mod:qd:${G}:${tNo}`, String(Date.now() - 1000), { expirationTtl: 3600 });
const noTok = env.DISCORD_BOT_TOKEN; delete env.DISCORD_BOT_TOKEN; reset(); await bugwarnTick(env, fetch, Date.now()); const idle = calls.length; env.DISCORD_BOT_TOKEN = noTok;
ok('without a bot token the tick does nothing at all, even with a jail that is due (it waits)', idle === 0 && (await kv.get(`mod:qd:${G}:${tNo}`)) !== null && (await kv.get(`mod:q:${G}:${tNo}`)) !== null);
reset(); await bugwarnTick(env, fetch, Date.now());
ok('and with the token back the same tick lets that person out', (await kv.get(`mod:qd:${G}:${tNo}`)) === null && !members.get(tNo).roles.includes(QROLE));

// ---- the API's cron tick runs it (a source check: running the whole scheduled handler would call every other service)
const src = readFileSync(new URL('../worker/src/index.js', import.meta.url), 'utf8');
ok('the API\'s cron tick calls bugwarnTick (imported from moderation.js) and logs a failure instead of throwing', /import \{[^}]*\bbugwarnTick\b[^}]*\} from '\.\/moderation\.js'/.test(src) && /ctx\.waitUntil\(bugwarnTick\(env\)\.catch\(\(e\) => _logCronError\(env, 'bugwarn'/.test(src));

globalThis.fetch = realFetch; server.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
