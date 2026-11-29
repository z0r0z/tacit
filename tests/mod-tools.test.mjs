// Community moderation through tacit-bot, on the REAL worker over an in-memory store (Discord's API is the only thing stood in, and every call to it is recorded):
//   /timeout, /kick (with its confirm step), "Remove and warn", /ticket-panel and the ticket buttons: who may use them, who they will not act on, what exactly is sent to Discord,
//   what is logged, the hourly cap, and the paths where Discord says no.
// Run: `node tests/mod-tools.test.mjs`
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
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

const G = '900000000000000001', MODU = '500000000000000001', ROLE = '800000000000000001', MEMBER = '600000000000000001', TARGET = '600000000000000002', ADMIN_T = '600000000000000003',
  BOT = '700000000000000001', LOG = '300000000000000001', CAT = '400000000000000001', CHAN = '200000000000000001', ROLEMOD = '500000000000000002', OTHER_G = '900000000000000002';
const interact = (payload) => { const body = JSON.stringify(payload), ts = String(Math.floor(Date.now() / 1000));
  return fetch(`${base}/discord/interaction`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': sign(null, Buffer.from(ts + body), privateKey).toString('hex'), 'X-Signature-Timestamp': ts }, body }).then((r) => r.json()); };
const resolvedFor = (id, { roles = [], perms = '0', bot = false, name = 'target' } = {}) => ({ users: { [id]: { id, username: name, bot } }, members: { [id]: { roles, permissions: perms } } });
const who = ({ user = MODU, roles = [], guild = G } = {}) => ({ guild_id: guild, application_id: BOT, channel_id: CHAN, member: { user: { id: user, username: `mod${user.slice(-2)}` }, roles } });
const slash = (name, options, o = {}) => interact({ type: 2, id: '1', ...who(o), data: { name, type: 1, options, resolved: o.resolved } });
const timeout = (minutes, o = {}, target = TARGET, reason = 'spamming links') => slash('timeout', [{ name: 'member', type: 6, value: target }, { name: 'minutes', type: 4, value: minutes }, ...(reason === null ? [] : [{ name: 'reason', type: 3, value: reason }])], { resolved: resolvedFor(target), ...o });
const kick = (o = {}, target = TARGET, reason = 'repeated scams') => slash('kick', [{ name: 'member', type: 6, value: target }, { name: 'reason', type: 3, value: reason }], { resolved: resolvedFor(target), ...o });
const MID = '100000000000000009';
const removeCmd = (author, o = {}, content = 'buy now https://scam.example/a @everyone', extra = {}) => interact({ type: 2, id: '2', ...who(o), data: { name: 'Remove and warn', type: 3, target_id: MID,
  resolved: { messages: { [MID]: { id: MID, channel_id: CHAN, content, author: { id: author, username: 'spammer' }, ...extra } }, users: { [author]: { id: author, username: 'spammer', bot: author === BOT } }, members: { [author]: { roles: [], permissions: '0' } } } } });
const click = (custom_id, o = {}) => interact({ type: 3, ...who(o), channel_id: o.channel || CHAN, data: { component_type: 2, custom_id }, message: o.message || { content: 'the message' } });

// Discord stand-in: records every call; answers like Discord unless the test changes `answer`
const calls = []; let seq = 0, answer = null; const channels = new Set();
const realFetch = globalThis.fetch;
const defaultAnswer = (m, p) => {
  if (m === 'POST' && /^\/guilds\/\d+\/channels$/.test(p)) { const id = `2${String(++seq).padStart(17, '0')}`; channels.add(id); return { status: 201, json: { id } }; }
  if (m === 'POST' && p === '/users/@me/channels') return { status: 200, json: { id: 'dm-channel' } };
  if (m === 'POST' && /^\/channels\/[^/]+\/messages$/.test(p)) return { status: 200, json: { id: `1${String(++seq).padStart(17, '0')}` } };
  if (m === 'GET' && /^\/guilds\/\d+\/members\/\d+$/.test(p)) return { status: 200, json: { user: { id: p.split('/')[4] }, roles: [] } };
  if (m === 'GET' && /^\/guilds\/\d+\/roles$/.test(p)) return { status: 200, json: [{ id: G, permissions: '0' }, { id: ROLE, permissions: '8' }] };
  if (m === 'GET' && /^\/guilds\/\d+\/channels$/.test(p)) return { status: 200, json: [...channels].map((id) => ({ id })) };
  if (m === 'GET' && /^\/channels\/\d+$/.test(p)) return channels.has(p.split('/')[2]) ? { status: 200, json: { id: p.split('/')[2] } } : { status: 404, json: {} };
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
const removalLog = () => of('POST', `/channels/${LOG}/messages`).find((c) => /Message removed/.test(c.body.content));
const of = (m, prefix) => calls.filter((c) => c.method === m && c.path.startsWith(prefix));
const reason = (c) => decodeURIComponent(c.headers['X-Audit-Log-Reason'] || '');

// ---- nothing is enabled until someone is named
for (const k of ['MOD_USER_IDS', 'MOD_ROLE_IDS', 'MOD_LOG_CHANNEL_ID', 'DISCORD_GUILD_ID', 'TICKET_CATEGORY_ID', 'MOD_MAX_PER_HOUR']) delete env[k];
env.DISCORD_BOT_TOKEN = 'bot-token';
ok('with nobody named as a moderator every tool says it is not enabled and calls nothing', /not enabled/.test((await timeout(10)).data.content) && /not enabled/.test((await kick()).data.content) && /not enabled/.test((await removeCmd(TARGET)).data.content) && calls.length === 0);
env.MOD_USER_IDS = MODU; env.MOD_ROLE_IDS = ROLE; env.MOD_LOG_CHANNEL_ID = LOG; env.DISCORD_GUILD_ID = G; env.TICKET_CATEGORY_ID = CAT; env.MOD_MAX_PER_HOUR = '1000';
delete env.DISCORD_BOT_TOKEN; const noToken = await timeout(10); env.DISCORD_BOT_TOKEN = 'bot-token';
ok('with no bot token configured they refuse to act', /no token/.test(noToken.data.content) && calls.length === 0);

// ---- who may use them
reset();
ok('someone who is not a moderator is refused, and nothing is called', /Only the moderators/.test((await timeout(10, { user: MEMBER })).data.content) && /Only the moderators/.test((await kick({ user: MEMBER })).data.content) && /Only the moderators/.test((await removeCmd(TARGET, { user: MEMBER })).data.content) && /Only the moderators/.test((await slash('ticket-panel', [], { user: MEMBER })).data.content) && calls.length === 0);
ok('a moderator in another server is refused', /only work in the community server/.test((await timeout(10, { guild: OTHER_G })).data.content) && calls.length === 0);

// ---- /timeout
reset();
const t1 = await timeout(60, {}, TARGET, 'spamming links @everyone https://evil.example/x');
const patch = of('PATCH', `/guilds/${G}/members/${TARGET}`)[0];
ok('a moderator\'s timeout is one PATCH to that member with the end time, private to the moderator', /Timed out target for 60 minutes/.test(t1.data.content) && t1.data.flags === 64 && of('PATCH', '/').length === 1 && patch && Math.abs(Date.parse(patch.body.communication_disabled_until) - Date.now() - 3600000) < 5000, t1);
ok('the audit-log reason names the moderator and is cleaned: no link, no way to ping anyone', reason(patch).startsWith('mod01 (500000000000000001): spamming links') && reason(patch).includes('[link]') && !reason(patch).includes('evil.example') && !/@(?!\u200b)/.test(reason(patch)), reason(patch));
const lg = of('POST', `/channels/${LOG}/messages`)[0];
ok('and it is logged in the mod-log channel: silently, pinging nobody, saying who did what to whom and why', lg && lg.body.flags === 4100 && lg.body.allowed_mentions.parse.length === 0 && lg.body.content.includes(`<@${TARGET}>`) && lg.body.content.includes(`<@${MODU}>`) && lg.body.content.includes('60 min') && !lg.body.content.includes('evil.example'), lg?.body);
reset(); await timeout(30, { user: ROLEMOD, roles: [ROLE] });
ok('a member of the moderator role may do it too', of('PATCH', `/guilds/${G}/members/${TARGET}`).length === 1);
reset(); await timeout(0);
ok('0 minutes lifts a timeout (the end time is cleared) and the log says so', of('PATCH', `/guilds/${G}/members/${TARGET}`)[0]?.body.communication_disabled_until === null && /lifted/.test(of('POST', `/channels/${LOG}/messages`)[0]?.body.content));
reset();
const bad = [await timeout(-1), await timeout(10081), await timeout(2.5)];
ok('minutes outside 0 to 10080 (7 days), or not whole, are refused before any call', bad.every((r) => /whole number from 0/.test(r.data.content)) && calls.length === 0);
reset();
const refusals = [
  [await timeout(10, {}, MODU, 'x'), /yourself/], [await timeout(10, {}, BOT), /myself/], [await timeout(10, { resolved: resolvedFor(TARGET, { bot: true }) }), /bot/],
  [await timeout(10, { resolved: resolvedFor(TARGET, { roles: [ROLE] }) }), /moderation team/],   [await timeout(10, { resolved: resolvedFor(ADMIN_T, { perms: '8' }) }, ADMIN_T), /moderator or administrator permissions/], [await timeout(10, { resolved: { users: {}, members: {} } }), /not in this server/],
];
ok('it will not act on yourself, the bot, another bot, a moderator, an administrator or someone who has left, and calls nothing', refusals.every(([r, re]) => re.test(r.data.content)) && calls.length === 0, refusals.map(([r]) => r.data.content));
reset(); env.MOD_USER_IDS = `${MODU},${ADMIN_T}`; const staffTarget = await timeout(10, { resolved: resolvedFor(ADMIN_T) }, ADMIN_T); env.MOD_USER_IDS = MODU;
ok('and a person named in MOD_USER_IDS is protected as staff even with no role', /moderation team/.test(staffTarget.data.content) && calls.length === 0);
reset(); answer = (m) => (m === 'PATCH' ? { status: 403, json: { code: 50013 } } : null); const refused = await timeout(10);
ok('when Discord refuses (a role above the bot\'s) the moderator is told so and nothing is logged as done', /Not done\. Discord refused/.test(refused.data.content) && of('POST', `/channels/${LOG}/messages`).length === 0);
reset(); env.MOD_MAX_PER_HOUR = '3'; const rl = []; for (let i = 0; i < 4; i++) rl.push(await timeout(5, { user: '500000000000000077', roles: [ROLE] })); env.MOD_MAX_PER_HOUR = '1000';
ok('a moderator\'s hourly allowance is capped: the fourth action in the hour is refused, with no call to Discord', rl.slice(0, 3).every((r) => /Timed out/.test(r.data.content)) && /allowance/.test(rl[3].data.content) && of('PATCH', '/').length === 3);
reset(); env.MOD_LOG_CHANNEL_ID = ''; const nolog = await timeout(5); env.MOD_LOG_CHANNEL_ID = LOG;
ok('with no mod-log channel the action still happens and the moderator is told it was not logged', /not logged/.test(nolog.data.content) && of('PATCH', '/').length === 1);

// ---- /kick: nothing happens until the same moderator confirms
reset();
const k1 = await kick(); const buttons = k1.data.components?.[0]?.components || [];
ok('/kick only asks: a private confirmation with Kick and Cancel buttons, and no call to Discord', /Kick \*\*target\*\*/.test(k1.data.content) && k1.data.flags === 64 && buttons.map((b) => b.label).join() === 'Kick,Cancel' && calls.length === 0);
const okId = buttons[0].custom_id, noId = buttons[1].custom_id;
ok('a different moderator cannot confirm it, and nothing is called', /Only the moderator who asked/.test((await click(okId, { user: ROLEMOD, roles: [ROLE] })).data.content) && calls.length === 0);
ok('someone who is not a moderator cannot confirm it either', /Only the moderator who asked/.test((await click(okId, { user: MEMBER })).data.content) && calls.length === 0);
const k2 = await click(okId);
const del = of('DELETE', `/guilds/${G}/members/${TARGET}`)[0];
ok('the same moderator confirming removes the member, with the moderator and reason in the audit log, and the buttons are gone', del && reason(del) === 'mod01 (500000000000000001): repeated scams' && /Kicked target/.test(k2.data.content) && k2.type === 7 && k2.data.components.length === 0, k2);
ok('the kick is logged in the mod-log channel, silently', /\*\*Kick\*\*/.test(of('POST', `/channels/${LOG}/messages`)[0]?.body.content) && of('POST', `/channels/${LOG}/messages`)[0].body.flags === 4100);
reset(); ok('pressing it again does nothing: the request is spent', /expired/.test((await click(okId)).data.content) && calls.length === 0);
reset(); const k3 = await kick(); const cancel = await click(k3.data.components[0].components[1].custom_id);
ok('Cancel kicks nobody', /Cancelled/.test(cancel.data.content) && of('DELETE', '/').length === 0);
reset(); const refusedKick = [await kick({}, MODU), await kick({ resolved: resolvedFor(TARGET, { roles: [ROLE] }) }), await kick({ resolved: resolvedFor(ADMIN_T, { perms: '8' }) }, ADMIN_T)];
ok('/kick refuses the same targets as /timeout, before even asking', refusedKick.every((r) => !r.data.components) && calls.length === 0);
reset(); const k4 = await kick(); answer = (m) => (m === 'DELETE' ? { status: 403, json: {} } : null); const failedKick = await click(k4.data.components[0].components[0].custom_id);
ok('if Discord refuses the kick, the moderator is told and nothing is logged as done', /Not done\. Discord refused/.test(failedKick.data.content) && of('POST', `/channels/${LOG}/messages`).length === 0);

// ---- "Remove and warn"
reset();
const rw = await removeCmd(TARGET);
ok('removing a message deletes it, tells its author in a DM, and logs it', of('DELETE', `/channels/${CHAN}/messages/${MID}`).length === 1 && of('POST', '/users/@me/channels')[0]?.body.recipient_id === TARGET && of('POST', '/channels/dm-channel/messages')[0]?.body.content.includes('removed by the moderators') && /Removed the message by spammer and told them/.test(rw.data.content), rw);
const rlog = removalLog();
ok('the log has the author, the channel and the text, with the link defused and no ping, silently', rlog && rlog.body.flags === 4100 && rlog.body.content.includes('[link]') && !rlog.body.content.includes('scam.example') && !/@everyone/.test(rlog.body.content.replace('@​', '')) && rlog.body.content.includes(`<#${CHAN}>`) && rlog.body.allowed_mentions.parse.length === 0, rlog?.body.content);
ok('the DM does not name the moderator and mentions nobody', !of('POST', '/channels/dm-channel/messages')[0].body.content.includes(MODU) && of('POST', '/channels/dm-channel/messages')[0].body.allowed_mentions.parse.length === 0);
reset(); answer = (m, p) => (p === '/users/@me/channels' ? { status: 403, json: { code: 50007 } } : null); const rw2 = await removeCmd(TARGET);
ok('if the author cannot be messaged the message is still removed, and the moderator is told', of('DELETE', '/channels/').length === 1 && /could not DM/.test(rw2.data.content) && /could not DM them/.test(removalLog()?.body.content || ''));
reset(); answer = (m, p) => (m === 'DELETE' ? { status: 404, json: {} } : null); const rw3 = await removeCmd(TARGET);
ok('if the message is already gone nobody is warned', /Not done/.test(rw3.data.content) && of('POST', '/users/@me/channels').length === 0);
reset(); const rwr = [await removeCmd(BOT), await removeCmd(MODU), await removeCmd(TARGET, { user: MEMBER })];
ok('it will not remove a message by the bot or by the moderator themselves, nor for someone who is not a moderator', /myself/.test(rwr[0].data.content) && /yourself/.test(rwr[1].data.content) && /Only the moderators/.test(rwr[2].data.content) && calls.length === 0);
reset(); const rwm = await interact({ type: 2, id: '3', ...who(), data: { name: 'Remove and warn', type: 3, target_id: MID, resolved: { messages: { [MID]: { id: MID, channel_id: CHAN, content: 'x', author: { id: TARGET, username: 's' } } }, users: { [TARGET]: { id: TARGET, username: 's' } }, members: { [TARGET]: { roles: [ROLE], permissions: '0' } } } } });
ok('nor for a message by a member of the moderator role', /moderation team/.test(rwm.data.content) && calls.length === 0);
reset(); await removeCmd(TARGET, {}, '', { attachments: [{ id: '1' }, { id: '2' }] });
ok('a message with only attachments is logged as such', /2 attachments, no text/.test(removalLog()?.body.content || ''));

// ---- tickets
reset();
const panel = await slash('ticket-panel', []);
ok('the panel is posted for everyone to see (not private), silently, with one Open a ticket button, and says nobody will ask for a seed phrase', panel.data.flags === 4100 && (panel.data.flags & 64) === 0 && panel.data.components[0].components[0].custom_id === 'ticket:open' && /seed phrase/.test(panel.data.content) && calls.length === 0, panel.data);
reset();
const o1 = await click('ticket:open', { user: MEMBER });
const created = of('POST', `/guilds/${G}/channels`)[0], chId = [...channels][0];
const ow = Object.fromEntries((created?.body.permission_overwrites || []).map((x) => [x.id, x]));
ok('a click makes ONE private channel in the ticket category, named for the person', /Your ticket is open: <#2\d{17}>/.test(o1.data.content) && o1.data.flags === 64 && of('POST', `/guilds/${G}/channels`).length === 1 && created.body.parent_id === CAT && /^ticket-mod01-[0-9a-f]{4}$/.test(created.body.name), created?.body.name);
ok('only the person, the moderators and the bot can see it: everyone is denied View, the person may see and write, the staff role and staff user may, the bot may and can manage the channel',
  ow[G]?.deny === '1024' && ow[MEMBER]?.type === 1 && BigInt(ow[MEMBER].allow) === (1024n | 2048n | 65536n | 32768n | 16384n) && ow[ROLE]?.type === 0 && ow[ROLE].allow === '68608' && ow[MODU]?.type === 1 && ow[BOT]?.type === 1 && (BigInt(ow[BOT].allow) & 16n) === 16n, created?.body.permission_overwrites);
const welcome = of('POST', `/channels/${chId}/messages`)[0];
ok('the first message greets them, mentions the person and the staff, warns about seed phrases, and has a Close ticket button', welcome && welcome.body.content.includes(`<@${MEMBER}>`) && welcome.body.content.includes(`<@&${ROLE}>`) && /seed phrase/.test(welcome.body.content) && welcome.body.allowed_mentions.users.includes(MEMBER) && welcome.body.allowed_mentions.users.includes(MODU) && welcome.body.allowed_mentions.roles.includes(ROLE) && welcome.body.components[0].components[0].custom_id === 'ticket:close', welcome?.body);
ok('the opening is logged in the mod-log channel, silently', /Ticket opened/.test(of('POST', `/channels/${LOG}/messages`)[0]?.body.content) && of('POST', `/channels/${LOG}/messages`)[0].body.flags === 4100);
reset(); const again = await click('ticket:open', { user: MEMBER });
ok('pressing it again straight away opens nothing (a short cooldown)', /One moment/.test(again.data.content) && of('POST', `/guilds/${G}/channels`).length === 0);
await env.REGISTRY_KV.delete(`ticket:cd:${MEMBER}`); reset();
const again2 = await click('ticket:open', { user: MEMBER });
ok('after the cooldown, someone who already has a ticket is pointed to it, and no second one opens', again2.data.content.includes(`<#${chId}>`) && /already have an open ticket/.test(again2.data.content) && of('POST', `/guilds/${G}/channels`).length === 0);
channels.delete(chId); await env.REGISTRY_KV.delete(`ticket:cd:${MEMBER}`); reset();
const again3 = await click('ticket:open', { user: MEMBER });
ok('if that channel was deleted in Discord, a new ticket opens', /Your ticket is open/.test(again3.data.content) && of('POST', `/guilds/${G}/channels`).length === 1);
// fallback: the full set of permissions refused, the plain set accepted
const U2 = '600000000000000011'; reset(); let first = true; answer = (m, p) => { if (m === 'POST' && /\/channels$/.test(p) && first) { first = false; return { status: 403, json: { code: 50013 } }; } return null; };
const o2 = await click('ticket:open', { user: U2 }); const tries = of('POST', `/guilds/${G}/channels`);
ok('if Discord refuses the full permission set the ticket still opens with the plain one (see, write, read back)', tries.length === 2 && /Your ticket is open/.test(o2.data.content) && tries[1].body.permission_overwrites.every((x) => x.id === G || x.allow === '68608'), tries.map((t) => t.body.permission_overwrites.map((x) => x.allow)));
const U3 = '600000000000000012'; reset(); answer = (m, p) => (m === 'POST' && /\/channels$/.test(p) ? { status: 403, json: {} } : null);
const o3 = await click('ticket:open', { user: U3 });
ok('if it cannot open one at all the person is told to ask a moderator, and nothing is remembered', /could not open a ticket/.test(o3.data.content) && /tell a moderator/.test(o3.data.content) && (await env.REGISTRY_KV.get(`ticket:u:${U3}`)) === null);
const U4 = '600000000000000013'; env.TICKET_MAX_OPEN = '1'; reset(); const o4 = await click('ticket:open', { user: U4 }); delete env.TICKET_MAX_OPEN;
ok('there is a cap on open tickets', /a lot of open tickets/.test(o4.data.content) && of('POST', `/guilds/${G}/channels`).length === 0);
const savedUsers = env.MOD_USER_IDS, savedRoles = env.MOD_ROLE_IDS; env.MOD_USER_IDS = ''; env.MOD_ROLE_IDS = ''; reset();
const o5 = await click('ticket:open', { user: '600000000000000014' }); env.MOD_USER_IDS = savedUsers; env.MOD_ROLE_IDS = savedRoles;
ok('with no staff configured tickets do not open (nobody could answer them)', /not available/.test(o5.data.content) && calls.length === 0);

// daily caps: closed tickets stay as locked channels, so opening and closing must not be a way to fill the server with them
const U7 = '600000000000000017'; env.TICKET_MAX_PER_DAY = '1'; reset(); await click('ticket:open', { user: U7 }); const u7ch = await env.REGISTRY_KV.get(`ticket:u:${U7}`);
await click('ticket:close', { user: U7, channel: u7ch }); await env.REGISTRY_KV.delete(`ticket:cd:${U7}`); reset(); const u7again = await click('ticket:open', { user: U7 }); delete env.TICKET_MAX_PER_DAY;
ok('a person can open only a few tickets a day, even by closing each one: the next is refused and no channel is made', /a few tickets today/.test(u7again.data.content) && of('POST', `/guilds/${G}/channels`).length === 0);
env.TICKET_MAX_PER_DAY_TOTAL = '1'; reset(); const u8 = await click('ticket:open', { user: '600000000000000018' }); delete env.TICKET_MAX_PER_DAY_TOTAL;
ok('and there is a cap on all tickets in a day', /A lot of tickets have been opened today/.test(u8.data.content) && of('POST', `/guilds/${G}/channels`).length === 0);

// closing
reset();
const u2ch = await env.REGISTRY_KV.get(`ticket:u:${U2}`);
ok('a stranger cannot close someone else\'s ticket', /Only the person who opened the ticket, or a moderator/.test((await click('ticket:close', { user: MEMBER, channel: u2ch })).data.content) && calls.length === 0);
ok('closing outside a ticket does nothing', /not an open ticket/.test((await click('ticket:close', { user: MODU, channel: CHAN })).data.content) && calls.length === 0);
const cl = await click('ticket:close', { user: U2, channel: u2ch, message: { content: 'Hello. Welcome to your ticket.' } });
const lock = of('PUT', `/channels/${u2ch}/permissions/${U2}`)[0], rename = of('PATCH', `/channels/${u2ch}`)[0];
ok('the person who opened it can close it: they lose the channel (View and Send denied) and it is renamed closed-…, nothing is deleted', lock && lock.body.type === 1 && lock.body.allow === '0' && BigInt(lock.body.deny) === 3072n && /^closed-ticket-/.test(rename?.body.name) && of('DELETE', '/').length === 0 && cl.type === 7 && cl.data.components.length === 0 && /Closed by/.test(cl.data.content), cl);
ok('the closing is logged', /Ticket closed/.test(of('POST', `/channels/${LOG}/messages`)[0]?.body.content));
reset(); ok('and it cannot be closed twice', /not an open ticket/.test((await click('ticket:close', { user: U2, channel: u2ch })).data.content) && calls.length === 0);
const U5 = '600000000000000015'; reset(); await click('ticket:open', { user: U5 }); const u5ch = await env.REGISTRY_KV.get(`ticket:u:${U5}`); reset();
ok('a moderator can close anyone\'s ticket', /Closed by/.test((await click('ticket:close', { user: ROLEMOD, roles: [ROLE], channel: u5ch })).data.content) && of('PUT', `/channels/${u5ch}/permissions/${U5}`).length === 1);
const U6 = '600000000000000016'; reset(); answer = null; await click('ticket:open', { user: U6 }); const u6ch = await env.REGISTRY_KV.get(`ticket:u:${U6}`); reset(); answer = (m) => (m === 'PUT' ? { status: 403, json: {} } : null);
const failedClose = await click('ticket:close', { user: U6, channel: u6ch });
ok('if the channel cannot be locked it does not claim to be closed', /could not close it/.test(failedClose.data.content) && (await env.REGISTRY_KV.get(`ticket:c:${u6ch}`)) !== null);

// ---- what the independent review of this code found: each is a scenario that failed before it was fixed
{ const { cleanText } = await import('../worker/src/pr-agent.js');
  ok('text cut in the middle of an emoji is repaired (encodeURIComponent throws on half an emoji), and a link glued to a letter or a digit is still defused', (() => { try { encodeURIComponent(cleanText('😀'.repeat(30), 41)); return true; } catch { return false; } })() && cleanText('xhttps://evil.example/a 1discord.gg/abc') === 'x[link] 1[link]'); }
reset(); const em = await timeout(10, {}, TARGET, 'x' + '😀'.repeat(150));
ok('a reason cut in the middle of an emoji still works: the timeout happens and the audit-log header is well formed', /Timed out/.test(em.data.content) && of('PATCH', `/guilds/${G}/members/${TARGET}`).length === 1 && (() => { try { return decodeURIComponent(of('PATCH', '/')[0].headers['X-Audit-Log-Reason']).length > 0; } catch { return false; } })(), em);
reset(); const ek = await kick({}, TARGET, 'x' + '😀'.repeat(150)); const ekId = ek.data.components?.[0]?.components?.[0]?.custom_id; const ekDone = ekId ? await click(ekId) : null;
ok('and a kick whose reason is cut that way is asked and done once, not lost', !!ekId && /Kicked/.test(ekDone?.data.content || '') && of('DELETE', `/guilds/${G}/members/${TARGET}`).length === 1);
reset(); const spoof = await slash('timeout', [{ name: 'member', type: 6, value: TARGET }, { name: 'minutes', type: 4, value: 5 }], { resolved: { users: { [TARGET]: { id: TARGET, username: 'real_user', global_name: 'OFFICIAL ADMIN https://evil.example @everyone' } }, members: { [TARGET]: { roles: [], permissions: '0' } } } });
const sl = of('POST', `/channels/${LOG}/messages`)[0]?.body.content || '';
ok('logs and replies name people by their unique username, never by a display name that could pretend to be someone or carry a link', sl.includes('(real_user)') && !/OFFICIAL|evil/.test(sl) && /real_user/.test(spoof.data.content) && !/OFFICIAL/.test(spoof.data.content), sl);
reset(); const hasKick = await timeout(10, { resolved: resolvedFor(TARGET, { perms: '2' }) }), hasManage = await kick({ resolved: resolvedFor(TARGET, { perms: String(1n << 13n) }) }), hasModerate = await timeout(10, { resolved: resolvedFor(TARGET, { perms: String(1n << 40n) }) });
ok('anyone holding a kick, manage-messages or moderate permission is protected too (the bot acts with its own rank: it must not let a junior moderator reach someone who outranks them)', [hasKick, hasManage, hasModerate].every((r) => /moderator or administrator permissions/.test(r.data.content)) && calls.length === 0);
// a kick is confirmed after it is asked: the person is looked at again as Discord has them then
const confirmId = async () => (await kick()).data.components[0].components[0].custom_id;
reset(); let kid = await confirmId(); answer = (m, p) => (m === 'GET' && p === `/guilds/${G}/members/${TARGET}` ? { status: 200, json: { user: { id: TARGET }, roles: [ROLE] } } : null);
const promoted = await click(kid);
ok('if the person was made a moderator between asking and confirming, the kick is refused and nothing is deleted', /Not done\. That person is on the moderation team/.test(promoted.data.content) && of('DELETE', '/').length === 0);
reset(); kid = await confirmId(); answer = (m, p) => (m === 'GET' && p === `/guilds/${G}/members/${TARGET}` ? { status: 200, json: { user: { id: TARGET }, roles: ['800000000000000099'] } } : (m === 'GET' && /roles$/.test(p) ? { status: 200, json: [{ id: G, permissions: '0' }, { id: '800000000000000099', permissions: '8' }] } : null));
const madeAdmin = await click(kid);
ok('or given a role that adds up to administrator', /moderator or administrator permissions/.test(madeAdmin.data.content) && of('DELETE', '/').length === 0);
reset(); kid = await confirmId(); answer = (m, p) => (m === 'GET' && p === `/guilds/${G}/members/${TARGET}` ? { status: 404, json: {} } : null);
const left = await click(kid);
ok('or if they have left the server, the moderator is told so, and nothing is deleted', /not in the server any more/.test(left.data.content) && of('DELETE', '/').length === 0);
reset(); kid = await confirmId(); const both = await Promise.all([click(kid), click(kid)]);
ok('pressing Kick twice at once kicks once: one DELETE, and the other press is told it is already being handled (or that the request is spent)', of('DELETE', `/guilds/${G}/members/${TARGET}`).length === 1 && both.filter((r) => /Kicked/.test(r.data.content)).length === 1 && both.some((r) => /already being handled|expired/.test(r.data.content)), both.map((r) => r.data.content));
reset(); const kE = await kick(); const eId = kE.data.components[0].components[0].custom_id; answer = (m) => (m === 'DELETE' ? { status: 429, json: {} } : null);
const busy = await click(eId, { message: { content: 'Kick?', components: kE.data.components } });
ok('if Discord is rate limiting, the request stays valid and the buttons stay, so the moderator presses again instead of asking again', /Press Kick again/.test(busy.data.content) && busy.data.components.length === 1);
reset(); const retry = await click(eId);
ok('and pressing again then kicks', /Kicked/.test(retry.data.content) && of('DELETE', '/').length === 1);
reset(); kid = await confirmId(); answer = (m) => (m === 'DELETE' ? { status: 404, json: {} } : null); const gone = await click(kid);
ok('and if the person is already gone when Discord is asked, it says so rather than "failed"', /not in the server any more/.test(gone.data.content));
// tickets
const U9 = '600000000000000019'; reset();
const five = await Promise.all([1, 2, 3, 4, 5].map(() => click('ticket:open', { user: U9 })));
ok('five presses at once from one person make ONE ticket', of('POST', `/guilds/${G}/channels`).length === 1 && five.filter((r) => /Your ticket is open/.test(r.data.content)).length === 1, five.map((r) => r.data.content));
{ const lst = JSON.parse(await env.REGISTRY_KV.get('ticket:open')); env.TICKET_MAX_OPEN = String(lst.length); for (const t of lst) channels.delete(t.c);
  reset(); const pr = await click('ticket:open', { user: '600000000000000020' }); delete env.TICKET_MAX_OPEN;
  ok('tickets deleted in Discord instead of closed do not hold the cap forever: at the cap it asks which channels still exist, drops the missing ones and opens the ticket', /Your ticket is open/.test(pr.data.content) && of('GET', `/guilds/${G}/channels`).length === 1, pr.data.content); }
const U11 = '600000000000000021'; reset(); await click('ticket:open', { user: U11 }); const u11ch = await env.REGISTRY_KV.get(`ticket:u:${U11}`); await env.REGISTRY_KV.delete(`ticket:cd:${U11}`); reset();
answer = (m, p) => (m === 'GET' && p === `/channels/${u11ch}` ? { status: 500, json: {} } : null);
const slow = await click('ticket:open', { user: U11 });
ok('if Discord cannot say whether the person\'s ticket still exists (an error, not "no such channel") no second ticket is opened', /slow right now/.test(slow.data.content) && of('POST', `/guilds/${G}/channels`).length === 0);
const U12 = '600000000000000022'; reset(); answer = (m, p) => (m === 'POST' && /^\/channels\/2\d+\/messages$/.test(p) ? { status: 500, json: {} } : null);
const noHello = await click('ticket:open', { user: U12 });
ok('if the greeting cannot be posted (it is tried twice) the person is told, and the log says a moderator should look', /greeting did not post/.test(noHello.data.content) && of('POST', /\/channels\/2\d{17}\/messages/.source ? '/channels/2' : '').filter((c) => /\/messages$/.test(c.path) && c.path !== `/channels/${CHAN}/messages`).length === 2 && /greeting could not be posted/.test(of('POST', `/channels/${LOG}/messages`).map((c) => c.body.content).join(' ')));
{ const U13 = '600000000000000023', day = new Date().toISOString().slice(0, 10), before = await env.REGISTRY_KV.get(`ticket:n:all:${day}`); reset();
  answer = (m, p) => (m === 'POST' && /\/channels$/.test(p) ? { status: 500, json: { code: 0, message: 'boom' } } : null);
  const boom = await click('ticket:open', { user: U13 });
  ok('when a ticket cannot be made the failure is logged with Discord\'s answer, the person can try again at once, and nothing is counted against the day', /could not open a ticket/.test(boom.data.content) && /A ticket could not be opened/.test(of('POST', `/channels/${LOG}/messages`)[0]?.body.content || '') && (await env.REGISTRY_KV.get(`ticket:n:all:${day}`)) === before && (await env.REGISTRY_KV.get(`ticket:cd:${U13}`)) === null && (await env.REGISTRY_KV.get(`ticket:u:${U13}`)) === null); }
const U14 = '600000000000000024'; reset(); answer = (m, p, b) => (m === 'POST' && /\/channels$/.test(p) && b?.parent_id ? { status: 400, json: { code: 50035 } } : null);
const fullCat = await click('ticket:open', { user: U14 }); const posts = of('POST', `/guilds/${G}/channels`);
ok('a full category (Discord answers 400) does not stop a ticket: it is made outside it', /Your ticket is open/.test(fullCat.data.content) && posts.length === 2 && posts[0].body.parent_id === CAT && !('parent_id' in posts[1].body), posts.map((x) => x.body.parent_id));
const U15 = '600000000000000025'; reset(); await click('ticket:open', { user: U15 }); const u15ch = await env.REGISTRY_KV.get(`ticket:u:${U15}`); reset();
answer = (m) => (m === 'PUT' ? { status: 404, json: { code: 10007 } } : null);
const leftClose = await click('ticket:close', { user: ROLEMOD, roles: [ROLE], channel: u15ch });
ok('a ticket whose opener has left the server still closes (there is nobody to lock out), and the records are cleared', /Closed by/.test(leftClose.data.content) && (await env.REGISTRY_KV.get(`ticket:c:${u15ch}`)) === null && (await env.REGISTRY_KV.get(`ticket:u:${U15}`)) === null);
const U16 = '600000000000000026'; reset(); await click('ticket:open', { user: U16 }); const u16ch = await env.REGISTRY_KV.get(`ticket:u:${U16}`); env.TICKET_ARCHIVE_CATEGORY_ID = '400000000000000009'; reset();
await click('ticket:close', { user: U16, channel: u16ch }); delete env.TICKET_ARCHIVE_CATEGORY_ID;
ok('with an archive category set, a closed ticket is moved there so the live category does not fill', of('PATCH', `/channels/${u16ch}`)[0]?.body.parent_id === '400000000000000009');
reset(); const guildId = env.DISCORD_GUILD_ID; delete env.DISCORD_GUILD_ID; const noGuild = [await timeout(10), await click('ticket:open', { user: '600000000000000027' })]; env.DISCORD_GUILD_ID = guildId;
ok('without DISCORD_GUILD_ID nothing is enabled (a moderator named by id would otherwise be a moderator in every server the bot is in)', /not enabled/.test(noGuild[0].data.content) && /only open in the community server/.test(noGuild[1].data.content) && calls.length === 0);

// ---- the ladder: a removal offers a timeout, strikes count for 30 days, the third goes to the reviewers (a kick is still confirmed), and quarantine holds someone out while the moderators look
const SK = '600000000000000031', logsMatching = (re) => of('POST', `/channels/${LOG}/messages`).filter((c) => re.test(c.body.content));
const ageStrikes = async (id, minutes) => { const k = `mod:s:${G}:${id}`; const t = JSON.parse((await env.REGISTRY_KV.get(k)) || '[]').map((x) => x - minutes * 60000); await env.REGISTRY_KV.put(k, JSON.stringify(t)); };   // time passing between offences
const strikesCmd = (id, extra = [], o = {}) => slash('strikes', [{ name: 'member', type: 6, value: id }, ...extra], { resolved: resolvedFor(id, { name: 'spammer' }), ...o });
reset(); const rm1 = await removeCmd(SK); const btns = rm1.data.components?.[0]?.components || [];
ok('a removal counts a strike and offers Timeout 1 h / 24 h / 7 d / No timeout, privately to the moderator; nothing is timed out yet', /Strike 1 of 3/.test(rm1.data.content) && rm1.data.flags === 64 && btns.map((b) => b.label).join() === 'Timeout 1 h,Timeout 24 h,Timeout 7 d,No timeout' && of('PATCH', '/').length === 0, rm1.data);
reset(); ok('another moderator cannot choose, nor a stranger, and nothing is called', /Only the moderator who removed/.test((await click(btns[1].custom_id, { user: ROLEMOD, roles: [ROLE] })).data.content) && /Only the moderator who removed/.test((await click(btns[1].custom_id, { user: MEMBER })).data.content) && calls.length === 0);
const to24 = await click(btns[1].custom_id); const pt = of('PATCH', `/guilds/${G}/members/${SK}`)[0];
ok('choosing 24 h times the person out for 24 hours, logs it as part of the same offence, and the buttons go', pt && Math.abs(Date.parse(pt.body.communication_disabled_until) - Date.now() - 86400000) < 5000 && /Timed out spammer for 24 hours/.test(to24.data.content) && to24.data.components.length === 0 && logsMatching(/after a removed message/).length === 1);
ok('that did not add a second strike (a removal and its timeout are one offence)', /has 1 strike /.test((await strikesCmd(SK)).data.content));
reset(); ok('and the choice is spent: pressing it again does nothing', /expired/.test((await click(btns[1].custom_id)).data.content) && calls.length === 0);
reset(); const same = await removeCmd(SK);
ok('a second removal within ten minutes is the SAME offence: no extra strike (cleaning up a raid must not read as a dozen)', /Strike 1 of 3/.test(same.data.content) && /same offence/.test(same.data.content));
await ageStrikes(SK, 15); reset(); const rm2 = await removeCmd(SK); const none = await click(rm2.data.components[0].components[3].custom_id);
ok('No timeout leaves it at the removal and the warning', /Left it at the removal/.test(none.data.content) && of('PATCH', '/').length === 0 && /Strike 2 of 3/.test(rm2.data.content));
await ageStrikes(SK, 15); reset(); const rm3 = await removeCmd(SK); const notice = logsMatching(/Review for a kick/)[0];
ok('the third strike asks the reviewers: a notice in the mod-log that is NOT silent, pings only the reviewers, and carries a Review kick button', /Strike 3 of 3/.test(rm3.data.content) && /asked to look at a kick/.test(rm3.data.content) && notice && notice.body.flags === 4 && notice.body.allowed_mentions.parse.length === 0 && notice.body.allowed_mentions.users.join() === MODU && notice.body.content.includes(`<@${MODU}>`) && notice.body.components[0].components[0].label === 'Review kick', notice?.body);
const rk = notice.body.components[0].components[0].custom_id; reset();
ok('only a reviewer can press Review kick (a moderator by role cannot, a stranger cannot), and nothing is called', /Only the reviewers/.test((await click(rk, { user: ROLEMOD, roles: [ROLE] })).data.content) && /Only the moderators/.test((await click(rk, { user: MEMBER })).data.content) && calls.length === 0);
const askKick = await click(rk, { user: MODU });
ok('the reviewer pressing it gets the ordinary kick confirmation (Kick / Cancel) with the real reason, and nobody is kicked yet', /Kick \*\*spammer\*\*/.test(askKick.data.content) && /repeated violations: 3 strikes in 30 days \(the latest: a removed message\)/.test(askKick.data.content) && askKick.data.components[0].components.map((b) => b.label).join() === 'Kick,Cancel' && of('DELETE', '/').length === 0);
const doneKick = await click(askKick.data.components[0].components[0].custom_id, { user: MODU });
ok('and confirming it kicks, with the reason, through the same checks', /Kicked spammer/.test(doneKick.data.content) && of('DELETE', `/guilds/${G}/members/${SK}`).length === 1);
// strikes age out after 30 days
const S2 = '600000000000000032'; await env.REGISTRY_KV.put(`mod:s:${G}:${S2}`, JSON.stringify([Date.now() - 31 * 86400000, Date.now() - 40 * 86400000]));
ok('strikes older than 30 days do not count', /no strikes/.test((await strikesCmd(S2)).data.content));
reset(); const afterAge = await removeCmd(S2); ok('so the next removal is strike 1', /Strike 1 of 3/.test(afterAge.data.content));
// /timeout counts a strike, lifting one does not
const S3 = '600000000000000033'; reset();
const tt = await timeout(10, { resolved: resolvedFor(S3, { name: 'raider' }) }, S3), lift = await timeout(0, { resolved: resolvedFor(S3, { name: 'raider' }) }, S3);
ok('/timeout counts a strike; lifting a timeout does not', /Strike 1 of 3/.test(tt.data.content) && !/Strike/.test(lift.data.content) && /has 1 strike /.test((await strikesCmd(S3)).data.content));
ok('/strikes shows when they were, and clear removes them', /<t:\d+:R>/.test((await strikesCmd(S3)).data.content) && /Cleared 1 strike /.test((await strikesCmd(S3, [{ name: 'clear', type: 5, value: true }])).data.content) && /no strikes/.test((await strikesCmd(S3)).data.content));
// the limit with nowhere to send the notice
env.MOD_LOG_CHANNEL_ID = ''; env.MOD_STRIKES_FOR_REVIEW = '1'; const S4 = '600000000000000034'; reset(); const nolog2 = await removeCmd(S4); env.MOD_LOG_CHANNEL_ID = LOG; delete env.MOD_STRIKES_FOR_REVIEW;
ok('if the limit is reached with no mod-log channel the moderator is told nobody could be notified', /nobody could be notified \(MOD_LOG_CHANNEL_ID is not set\)/.test(nolog2.data.content));

// ---- jail
const QROLE = '800000000000000050', QCH = '300000000000000050', R1 = '800000000000000061', R2 = '800000000000000062', MANAGED = '800000000000000063', Q1 = '600000000000000041';
const quarantine = (target = Q1, o = {}) => slash('jail', [{ name: 'member', type: 6, value: target }, { name: 'reason', type: 3, value: 'pumping a token in chat https://evil.example' }], { resolved: resolvedFor(target, { name: 'pumper' }), ...o });
const release = (target = Q1, o = {}) => slash('unjail', [{ name: 'member', type: 6, value: target }], { resolved: resolvedFor(target, { name: 'pumper' }), ...o });
let memberRoles = [R1, R2, MANAGED], roleList = [{ id: G, permissions: '0' }, { id: R1, permissions: '0' }, { id: R2, permissions: '0' }, { id: MANAGED, permissions: '0', managed: true }, { id: QROLE, permissions: '0' }];
const stage = (m, p) => (m === 'GET' && /\/members\/\d+$/.test(p) ? { status: 200, json: { user: { id: p.split('/').pop() }, roles: memberRoles } } : (m === 'GET' && /\/roles$/.test(p) ? { status: 200, json: roleList } : null));
reset(); answer = stage; ok('jail says it is not set up until it has a role', /not set up yet/.test((await quarantine()).data.content) && calls.length === 0);
env.MOD_QUARANTINE_ROLE_ID = QROLE; env.MOD_QUARANTINE_CHANNEL_ID = QCH;
reset(); answer = stage; const q = await quarantine(); const qp = of('PATCH', `/guilds/${G}/members/${Q1}`)[0];
ok('jail takes the person\'s roles off and puts only the quarantine role (and any role Discord manages, such as a booster role) on', /pumper is jailed/.test(q.data.content) && qp && JSON.stringify(qp.body.roles) === JSON.stringify([QROLE, MANAGED]) && /jailed by mod01/.test(reason(qp)) && !reason(qp).includes('evil.example'), qp?.body);
ok('their roles are kept for later, the person is told in the quarantine channel, and the reviewers are pinged with Unjail and Review kick', JSON.parse(await env.REGISTRY_KV.get(`mod:q:${G}:${Q1}`)).roles.join() === `${R1},${R2}` && of('POST', `/channels/${QCH}/messages`)[0]?.body.content.includes(`<@${Q1}>`) && logsMatching(/\*\*Jailed\*\*/)[0]?.body.components[0].components.map((b) => b.label).join() === 'Unjail,Review kick' && logsMatching(/\*\*Jailed\*\*/)[0].body.flags === 4);
memberRoles = [QROLE, MANAGED]; reset(); answer = stage; ok('a second jailing of the same person is refused', /already jailed/.test((await quarantine()).data.content) && of('PATCH', '/').length === 0);
// release: what they were given meanwhile stays, a role that no longer exists is dropped
memberRoles = [QROLE, MANAGED, '800000000000000064']; roleList = roleList.filter((r) => r.id !== R2).concat([{ id: '800000000000000064', permissions: '0' }]);
reset(); answer = stage; const rel = await release(); const NEWR = '800000000000000064';
ok('/unjail takes the jail role off first, then puts the kept roles back one at a time: it keeps the role they were given meanwhile untouched, skips the one that no longer exists and says so', /Unjailed pumper: 1 role back/.test(rel.data.content) && /no longer exists/.test(rel.data.content)
  && of('DELETE', `/guilds/${G}/members/${Q1}/roles/${QROLE}`).length === 1 && of('PUT', `/guilds/${G}/members/${Q1}/roles/${R1}`).length === 1 && of('PUT', `/guilds/${G}/members/${Q1}/roles/${R2}`).length === 0 && of('PUT', `/guilds/${G}/members/${Q1}/roles/${NEWR}`).length === 0
  && of('PATCH', '/').length === 0 && (await env.REGISTRY_KV.get(`mod:q:${G}:${Q1}`)) === null && logsMatching(/Unjailed/).length === 1, rel.data.content);
reset(); answer = stage; ok('unjailing someone who is not jailed says so', /not jailed/.test((await release()).data.content));
// the notice's Release button
memberRoles = [R1]; roleList = [{ id: G, permissions: '0' }, { id: R1, permissions: '0' }, { id: QROLE, permissions: '0' }]; reset(); answer = stage; await quarantine();
const relBtn = logsMatching(/\*\*Jailed\*\*/)[0].body.components[0].components[0].custom_id; memberRoles = [QROLE]; reset(); answer = stage;
ok('a stranger cannot press Unjail; a moderator can, and it lets the person out', /Only the moderators/.test((await click(relBtn, { user: MEMBER })).data.content) && /Unjailed pumper/.test((await click(relBtn, { user: ROLEMOD, roles: [ROLE] })).data.content) && of('DELETE', `/guilds/${G}/members/${Q1}/roles/${QROLE}`).length === 1 && of('PUT', `/guilds/${G}/members/${Q1}/roles/${R1}`).length === 1);
// refusals
reset(); answer = stage; const refusedQ = [await quarantine(MODU, { resolved: resolvedFor(MODU) }), await quarantine(TARGET, { resolved: resolvedFor(TARGET, { roles: [ROLE] }) }), await quarantine(ADMIN_T, { resolved: resolvedFor(ADMIN_T, { perms: '8' }) })];
ok('it will not jail yourself, a moderator or an administrator, and calls nothing', refusedQ.every((r) => /yourself|moderation team|moderator or administrator/.test(r.data.content)) && calls.length === 0);
memberRoles = ['800000000000000099']; roleList = [{ id: G, permissions: '0' }, { id: '800000000000000099', permissions: '8' }]; reset(); answer = stage; const q2 = await quarantine('600000000000000042', { resolved: resolvedFor('600000000000000042') });
ok('nor someone whose roles add up to administrator (looked at again as Discord has them now)', /moderator or administrator permissions/.test(q2.data.content) && of('PATCH', '/').length === 0);
memberRoles = [R1]; roleList = [{ id: G, permissions: '0' }, { id: R1, permissions: '0' }]; const Q3 = '600000000000000043'; reset(); answer = (m, p) => (m === 'PATCH' ? { status: 403, json: {} } : stage(m, p));
const q3 = await quarantine(Q3, { resolved: resolvedFor(Q3) });
ok('if Discord refuses, nothing is remembered and the moderator is told', /Not done\. Discord refused/.test(q3.data.content) && (await env.REGISTRY_KV.get(`mod:q:${G}:${Q3}`)) === null);
reset(); answer = (m, p) => (m === 'GET' && /\/members\/\d+$/.test(p) ? { status: 404, json: {} } : stage(m, p)); const Q4 = '600000000000000044';
ok('someone who has left the server is reported as such', /not in this server/.test((await quarantine(Q4, { resolved: resolvedFor(Q4) })).data.content) && of('PATCH', '/').length === 0);
// ---- what the second independent review found
const resetState = () => { memberRoles = [R1]; roleList = [{ id: G, permissions: '0' }, { id: R1, permissions: '0', name: 'holder' }, { id: QROLE, permissions: '0' }]; };
const joinedLater = (m, p) => (m === 'GET' && /\/members\/\d+$/.test(p) ? { status: 200, json: { user: { id: p.split('/').pop() }, roles: [], joined_at: new Date(Date.now() + 60000).toISOString() } } : stage(m, p));
const J1 = '600000000000000051'; resetState(); reset(); answer = stage; await quarantine(J1);
reset(); answer = joinedLater; const back = await release(J1);
ok('a person who left and came back after being jailed gets none of their old roles (they belonged to the earlier membership); the record is cleared', /left and came back/.test(back.data.content) && of('PUT', '/').length === 0 && (await env.REGISTRY_KV.get(`mod:q:${G}:${J1}`)) === null, back.data.content);
const J1b = '600000000000000052'; resetState(); reset(); answer = stage; await quarantine(J1b); reset(); answer = joinedLater; const rejail = await quarantine(J1b);
ok('and /jail on such a person is not refused as "already jailed": the old record is not theirs', !/already jailed/.test(rejail.data.content) && of('PATCH', '/').length === 1, rejail.data.content);
const J2 = '600000000000000053'; resetState(); reset(); answer = stage; await quarantine(J2); reset(); answer = stage; const kk = await kick({}, J2); await click(kk.data.components[0].components[0].custom_id);
ok('kicking a jailed person clears their jail record (if they come back they are a new member)', of('DELETE', `/guilds/${G}/members/${J2}`).length === 1 && (await env.REGISTRY_KV.get(`mod:q:${G}:${J2}`)) === null);
const J3 = '600000000000000054'; resetState(); reset(); answer = (m, p) => (m === 'PATCH' ? { status: 500, json: {} } : stage(m, p)); const amb = await quarantine(J3);
ok('if Discord does not confirm the jailing (a 500) the roles are KEPT and the moderator is told to check, not told it failed cleanly', /Not confirmed/.test(amb.data.content) && JSON.parse(await env.REGISTRY_KV.get(`mod:q:${G}:${J3}`)).roles.join() === R1);
const J4 = '600000000000000055'; memberRoles = [QROLE]; roleList = [{ id: G, permissions: '0' }, { id: QROLE, permissions: '0' }]; reset(); answer = stage; const noRec = await quarantine(J4);
ok('someone who already has the jail role but has no saved roles is not "jailed again": nothing is overwritten with an empty list', /no record of their other roles/.test(noRec.data.content) && (await env.REGISTRY_KV.get(`mod:q:${G}:${J4}`)) === null && of('PATCH', '/').length === 0);
const J5 = '600000000000000056'; resetState(); reset(); answer = stage; await quarantine(J5); memberRoles = [R2]; roleList = [{ id: G, permissions: '0' }, { id: R2, permissions: '0' }, { id: QROLE, permissions: '0' }]; reset(); answer = stage; await quarantine(J5);
ok('if the jail role was taken off by hand and the person is jailed again, the roles saved the first time are kept and joined by the new ones', JSON.parse(await env.REGISTRY_KV.get(`mod:q:${G}:${J5}`)).roles.sort().join() === [R1, R2].sort().join());
// unjail: a role that has become a moderator role, a managed one, and one Discord refuses are not given back, and the reply names them
const J6 = '600000000000000057', RS = '800000000000000071', RM = '800000000000000072', RX = '800000000000000073';
memberRoles = [R1, RS, RM, RX]; roleList = [{ id: G, permissions: '0' }, { id: R1, permissions: '0', name: 'holder' }, { id: RS, permissions: '0', name: 'helper' }, { id: RM, permissions: '0', managed: true, name: 'booster' }, { id: RX, permissions: '0', name: 'vip' }, { id: QROLE, permissions: '0' }];
reset(); answer = stage; await quarantine(J6);
// (the saved list holds only what jailing could take: managed roles stay on the person, so RM was never saved.) While they were held, the 'helper' role was edited into a moderator role:
roleList = roleList.map((r) => (r.id === RS ? { ...r, permissions: String(1n << 1n) } : r));
memberRoles = [QROLE, RM]; reset(); answer = (m, p) => (m === 'PUT' && p.endsWith(`/roles/${RX}`) ? { status: 403, json: {} } : stage(m, p)); const un6 = await release(J6);
ok('unjail gives back the ordinary role, does NOT give back a role that has become a moderator role since, and reports the one Discord refused', of('PUT', `/guilds/${G}/members/${J6}/roles/${R1}`).length === 1 && of('PUT', `/guilds/${G}/members/${J6}/roles/${RS}`).length === 0 && /1 role back/.test(un6.data.content) && /helper/.test(un6.data.content) && /vip/.test(un6.data.content), un6.data.content);
// the jail role named at jailing time is the one removed, even if the setting has changed since
const J7 = '600000000000000058'; resetState(); reset(); answer = stage; await quarantine(J7); env.MOD_QUARANTINE_ROLE_ID = '800000000000000099'; memberRoles = [QROLE]; reset(); answer = stage; await release(J7); env.MOD_QUARANTINE_ROLE_ID = QROLE;
ok('unjail removes the jail role that was used at the time, even if MOD_QUARANTINE_ROLE_ID has changed since', of('DELETE', `/guilds/${G}/members/${J7}/roles/${QROLE}`).length === 1);
// notices: once a day at most, and not for someone already jailed
const SP = '600000000000000061'; const now0 = Date.now(); await env.REGISTRY_KV.put(`mod:s:${G}:${SP}`, JSON.stringify([now0 - 3 * 3600000, now0 - 2 * 3600000, now0 - 3600000])); reset();
const sp4 = await removeCmd(SP); await ageStrikes(SP, 15); reset(); const sp5 = await removeCmd(SP);
ok('the reviewers are asked once, not at every strike after the limit: the 4th strike pings them, the 5th that day does not', /Strike 4 of 3/.test(sp4.data.content) && /asked to look at a kick/.test(sp4.data.content) && /Strike 5 of 3/.test(sp5.data.content) && /already asked today/.test(sp5.data.content) && logsMatching(/Review for a kick/).length === 0);
const SJ = '600000000000000062'; resetState(); reset(); answer = stage; await quarantine(SJ); await env.REGISTRY_KV.put(`mod:s:${G}:${SJ}`, JSON.stringify([now0 - 3 * 3600000, now0 - 2 * 3600000, now0 - 3600000])); reset(); answer = null;
const spj = await removeCmd(SJ);
ok('and not for someone who is already jailed (the reviewers know)', /Strike 4 of 3/.test(spj.data.content) && !/asked to look/.test(spj.data.content) && logsMatching(/Review for a kick/).length === 0);
// clearing strikes: the reviewers only, and logged
const SC = '600000000000000063'; await env.REGISTRY_KV.put(`mod:s:${G}:${SC}`, JSON.stringify([Date.now() - 1000])); reset();
ok('clearing strikes is for the reviewers: a moderator by role is refused and nothing is cleared', /Only the reviewers can clear/.test((await strikesCmd(SC, [{ name: 'clear', type: 5, value: true }], { user: ROLEMOD, roles: [ROLE] })).data.content) && /has 1 strike /.test((await strikesCmd(SC)).data.content));
reset(); const cleared = await strikesCmd(SC, [{ name: 'clear', type: 5, value: true }]);
ok('and when a reviewer clears them it is logged with who did it', /Cleared 1 strike /.test(cleared.data.content) && /Strikes cleared/.test(logsMatching(/Strikes cleared/)[0]?.body.content || '') && logsMatching(/Strikes cleared/)[0].body.content.includes(`<@${MODU}>`));
// a failure of the strike store AFTER the action must not turn the action into an error
const realPut = env.REGISTRY_KV.put.bind(env.REGISTRY_KV); const SF = '600000000000000064';
env.REGISTRY_KV.put = async (k, ...rest) => { if (/^mod:s:/.test(k) || /^mod:t:/.test(k)) throw new Error('store down'); return realPut(k, ...rest); };
reset(); const kvT = await timeout(10, { resolved: resolvedFor(SF) }, SF); reset(); const kvR = await removeCmd(SF);
env.REGISTRY_KV.put = realPut;
ok('if the store fails after a timeout or a removal, the action still stands and is logged: the moderator is told only that the strike could not be recorded', /Timed out/.test(kvT.data.content) && /could not be recorded/.test(kvT.data.content) && /Removed the message/.test(kvR.data.content) && /could not be recorded/.test(kvR.data.content) && !kvR.data.components && /strike not recorded/.test(logsMatching(/Message removed/)[0]?.body.content || ''), [kvT.data.content, kvR.data.content]);
delete env.MOD_QUARANTINE_ROLE_ID; delete env.MOD_QUARANTINE_CHANNEL_ID; reset();

// ---- the commands are registered, with the Discord limits respected
const bot = readFileSync(new URL('../discord/bot.js', import.meta.url), 'utf8');
ok('discord/bot.js registers the four moderation commands with their permission gates (Moderate Members, Kick Members, Manage Messages, Manage Channels)', ['name: \'timeout\'', 'name: \'kick\'', 'name: \'Remove and warn\'', 'name: \'ticket-panel\'', 'name: \'strikes\'', 'name: \'jail\'', 'name: \'unjail\''].every((s) => bot.includes(s)) && ['1n << 40n', '1n << 1n', '1n << 13n', '1n << 4n', '1n << 28n'].every((s) => bot.includes(s)));

globalThis.fetch = realFetch; server.close();
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
