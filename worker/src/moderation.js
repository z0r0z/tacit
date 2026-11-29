// Moderation tools for the community server, run by tacit-bot through Discord interactions alone. The app has no always-on process, so it cannot watch the chat: a person presses every one of these.
//   /timeout member minutes [reason]   mute for a while (0 minutes lifts it); at most 7 days
//   /kick member [reason]              asks for a confirmation first, from the same person
//   "Remove and warn"                  (a message command) deletes the message, tells its author in a DM, logs it
//   /ticket-panel                      posts an "Open a ticket" button; a click opens a private channel for that person, the moderators and the bot; "Close ticket" locks it
//
// Every action: needs a moderator (MOD_USER_IDS, or a role in MOD_ROLE_IDS) in the community server (DISCORD_GUILD_ID: without it nothing is enabled); refuses staff, bots, anyone holding a
// moderator or administrator permission, and the bot itself as targets; is capped per moderator per hour (MOD_MAX_PER_HOUR, default 30); goes in Discord's audit log with the moderator's name and id;
// and is posted, silently, in MOD_LOG_CHANNEL_ID. Nothing here bans, and nothing here acts on its own.
// Settings (ids, not secrets): MOD_USER_IDS, MOD_ROLE_IDS, MOD_LOG_CHANNEL_ID, DISCORD_GUILD_ID, TICKET_CATEGORY_ID (where ticket channels go), TICKET_ARCHIVE_CATEGORY_ID (where closed ones are moved, so the
// category does not fill), TICKET_MAX_OPEN (default 40), TICKET_MAX_PER_DAY (per person, default 3) and TICKET_MAX_PER_DAY_TOTAL (default 60): closed tickets are locked, not deleted, so without the daily
// caps a person opening and closing tickets could pile channels up toward Discord's limit.
// KV keys: mod:rl:<user>:<hour> (the hourly count), mod:k:<nonce> (a kick waiting for its confirmation), ticket:c:<channel> (an open ticket), ticket:u:<user> (that person's open ticket, or "pending" while
// it is being made), ticket:open (the list), ticket:cd:<user> (a one-minute cooldown), ticket:n:<user|all>:<day> (tickets opened today).
import { SILENT } from './nudger.js';
import { cleanText, wellFormed } from './pr-agent.js';

export const MOD_COMMANDS = Object.freeze({ timeout: 'timeout', kick: 'kick', remove: 'Remove and warn', panel: 'ticket-panel' });
export const TICKET_OPEN_ID = 'ticket:open', TICKET_CLOSE_ID = 'ticket:close';
const P = { VIEW: 1024n, SEND: 2048n, READ: 65536n, ATTACH: 32768n, EMBED: 16384n, MANAGE_CHANNELS: 16n, ADMIN: 8n };
// Anyone holding one of these is staff as far as this tool goes: the bot acts with ITS rank, so it must not be a way for a junior moderator to act on someone who outranks them.
const STAFF_MASK = P.ADMIN | (1n << 1n) /* kick */ | (1n << 2n) /* ban */ | P.MANAGE_CHANNELS | (1n << 5n) /* manage server */ | (1n << 13n) /* manage messages */ | (1n << 28n) /* manage roles */ | (1n << 40n) /* moderate members */;
const MAX_TIMEOUT_MIN = 10080, TICKET_KEEP = 60 * 86400;
const OPEN_KEY = 'ticket:open';
const WARNING = 'A message you posted in the tacit server was removed by the moderators because it broke the community rules. If you think this was a mistake, open a ticket from the support channel.';

const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const snowflake = (v) => /^\d{17,20}$/.test(String(v || ''));
const userOf = (i) => i.member?.user || i.user || {};
// A name to show in a log or a topic: the unique username (a display name can pretend to be someone else), letters, digits and . _ - only, cut by code point so nothing is ever half an emoji.
const plain = (s, max) => Array.from(String(s ?? '')).filter((c) => /[\p{L}\p{N}\p{M} ._-]/u.test(c)).slice(0, max).join('').trim();
const nameOf = (u) => plain(u?.username || u?.global_name, 40) || 'someone';
const opt = (i, n) => (i.data?.options || []).find((o) => o.name === n)?.value;
const reply = (content) => ({ type: 4, data: { content: String(content).slice(0, 1800), flags: 64, allowed_mentions: { parse: [] } } });
const update = (content, extra = {}) => ({ type: 7, data: { content: String(content).slice(0, 2000), components: [], allowed_mentions: { parse: [] }, ...extra } });

export const isModCommand = (i) => i.type === 2 && Object.values(MOD_COMMANDS).includes(i.data?.name);
export const isModComponent = (i) => i.type === 3 && /^(mod|ticket):/.test(String(i.data?.custom_id || ''));

// Is this person a moderator, in the right server? (the interaction is signed by Discord, so its roles can be trusted)
export function mayModerate(env, interaction) {
  const users = list(env.MOD_USER_IDS), roles = list(env.MOD_ROLE_IDS);
  if ((!users.length && !roles.length) || !snowflake(env.DISCORD_GUILD_ID)) return { ok: false, why: 'The moderation tools are not enabled yet.' };
  if (interaction.guild_id !== env.DISCORD_GUILD_ID) return { ok: false, why: 'These only work in the community server.' };
  const user = userOf(interaction);
  if (users.includes(String(user.id)) || (interaction.member?.roles || []).some((r) => roles.includes(String(r)))) return { ok: true, user };
  return { ok: false, why: 'Only the moderators can use this.' };
}

async function underHourlyCap(env, userId, now = Date.now()) {
  const cap = Math.max(1, Number(env.MOD_MAX_PER_HOUR) || 30), key = `mod:rl:${userId}:${Math.floor(now / 3600000)}`;
  const n = Number(await env.REGISTRY_KV.get(key)) || 0;
  if (n >= cap) return false;
  await env.REGISTRY_KV.put(key, String(n + 1), { expirationTtl: 2 * 3600 }); return true;
}

// One call to Discord. `reason` goes in the audit log (made well-formed, then percent-encoded, as Discord wants it). -> { ok, status, json }
async function discord(env, method, path, { body, reason } = {}, fetchImpl = fetch) {
  try {
    const headers = { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(reason ? { 'X-Audit-Log-Reason': encodeURIComponent(wellFormed(String(reason).slice(0, 200))) } : {}) };
    const res = await fetchImpl(`https://discord.com/api/v10${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = {}; try { json = text ? JSON.parse(text) : {}; } catch {}
    return { ok: res.ok, status: res.status, json };
  } catch { return { ok: false, status: 0, json: {} }; }
}
const why = (r) => (r.status === 403 ? 'Discord refused: I am missing a permission, or that person\'s role is above mine.'
  : r.status === 404 ? 'Discord does not know that person or message (they may have left).' : r.status === 429 ? 'Discord is rate limiting me: try again in a minute.' : `Discord answered ${r.status || 'nothing'}${r.json?.code ? ` (code ${r.json.code})` : ''}.`);
const retriable = (r) => r.status === 0 || r.status === 429 || r.status >= 500;

// The log of what was done, in the private mod-log channel: silent, mentions nothing. Raced against a short timer so the answer to Discord (which wants one within three seconds) is never held up by it.
async function modLog(env, text, fetchImpl) {
  if (!snowflake(env.MOD_LOG_CHANNEL_ID)) return 'unset';
  const r = await discord(env, 'POST', `/channels/${env.MOD_LOG_CHANNEL_ID}/messages`, { body: { content: String(text).slice(0, 1900), allowed_mentions: { parse: [] }, flags: SILENT } }, fetchImpl);
  return r.ok ? 'sent' : 'failed';
}
async function logged(env, text, fetchImpl) {
  let t; const timer = new Promise((r) => { t = setTimeout(() => r('slow'), 1200); });
  try { return await Promise.race([modLog(env, text, fetchImpl), timer]); } finally { clearTimeout(t); }
}
const logNote = (state) => ({ sent: '', unset: ' (not logged: MOD_LOG_CHANNEL_ID is not set)', failed: ' (the mod-log post failed: check the bot can write there)', slow: '' }[state] ?? '');
const actor = (user) => `${nameOf(user)} (${user.id})`;

// What may not be done to this person, or '' when it may. A member in the interaction's resolved data carries the roles and permissions Discord sent.
function targetProblem(env, interaction, targetId, { requireMember = true } = {}) {
  const me = String(userOf(interaction).id);
  if (!snowflake(targetId)) return 'I could not tell who that is.';
  if (String(targetId) === me) return 'You cannot do that to yourself.';
  if (String(targetId) === String(interaction.application_id)) return 'I will not do that to myself.';
  const resolved = interaction.data?.resolved || {}, member = resolved.members?.[targetId], user = resolved.users?.[targetId] || {};
  if (requireMember && !member) return 'That person is not in this server.';
  if (user.bot) return 'That is a bot: use Discord directly.';
  if (list(env.MOD_USER_IDS).includes(String(targetId)) || (member?.roles || []).some((r) => list(env.MOD_ROLE_IDS).includes(String(r)))) return 'That person is on the moderation team: use Discord directly for that.';
  if (member?.permissions && (BigInt(member.permissions) & STAFF_MASK) !== 0n) return 'That person has moderator or administrator permissions, which this tool will not act on.';
  return '';
}

// The same check from Discord's own record of the member, for a moment later (a kick is confirmed after it is asked): staff by list, a bot, or roles that add up to a moderator permission.
async function memberProblem(env, guild, member, fetchImpl) {
  const roles = member.roles || [];
  if (member.user?.bot) return 'That is a bot: use Discord directly.';
  if (list(env.MOD_USER_IDS).includes(String(member.user?.id)) || roles.some((r) => list(env.MOD_ROLE_IDS).includes(String(r)))) return 'That person is on the moderation team: use Discord directly for that.';
  const all = await discord(env, 'GET', `/guilds/${guild}/roles`, {}, fetchImpl);
  if (all.ok && Array.isArray(all.json)) {
    let perms = 0n; for (const r of all.json) if (r.id === guild || roles.includes(r.id)) perms |= BigInt(r.permissions || 0);
    if ((perms & STAFF_MASK) !== 0n) return 'That person has moderator or administrator permissions, which this tool will not act on.';
  }
  return '';
}

export async function modCommand(env, interaction, fetchImpl = fetch) {
  try {
    const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
    if (!env.DISCORD_BOT_TOKEN) return reply('The bot has no token configured, so it cannot act.');
    const name = interaction.data.name;
    if (name === MOD_COMMANDS.panel) return ticketPanel();
    if (!(await underHourlyCap(env, who.user.id))) return reply('You have used this hour\'s allowance of moderation actions here. Wait, or do it in Discord directly.');
    if (name === MOD_COMMANDS.timeout) return await timeoutMember(env, interaction, who, fetchImpl);
    if (name === MOD_COMMANDS.kick) return await kickAsk(env, interaction, who);
    return await removeAndWarn(env, interaction, who, fetchImpl);
  } catch (e) { console.error('moderation command failed:', e?.message); return reply('Something went wrong. Check the server before trying again.'); }
}

async function timeoutMember(env, interaction, who, fetchImpl) {
  const target = String(opt(interaction, 'member') || ''), mins = Number(opt(interaction, 'minutes'));
  if (!Number.isInteger(mins) || mins < 0 || mins > MAX_TIMEOUT_MIN) return reply(`Minutes must be a whole number from 0 (lifts a timeout) to ${MAX_TIMEOUT_MIN} (7 days).`);
  const bad = targetProblem(env, interaction, target); if (bad) return reply(bad);
  const reason = cleanText(opt(interaction, 'reason') || '', 200) || 'no reason given', tname = nameOf(interaction.data.resolved?.users?.[target]);
  const until = mins ? new Date(Date.now() + mins * 60000).toISOString() : null;
  const r = await discord(env, 'PATCH', `/guilds/${interaction.guild_id}/members/${target}`, { body: { communication_disabled_until: until }, reason: `${actor(who.user)}: ${reason}` }, fetchImpl);
  if (!r.ok) return reply(`Not done. ${why(r)}`);
  const state = await logged(env, `${mins ? `**Timeout** · <@${target}> (${tname}) for ${mins} min` : `**Timeout lifted** · <@${target}> (${tname})`} · by <@${who.user.id}>\nReason: ${reason}`, fetchImpl);
  return reply(`${mins ? `Timed out ${tname} for ${mins} minutes.` : `Lifted the timeout on ${tname}.`}${logNote(state)}`);
}

// Step one of a kick: nothing happens yet; the same moderator is shown two buttons, valid for ten minutes.
async function kickAsk(env, interaction, who) {
  const target = String(opt(interaction, 'member') || '');
  const bad = targetProblem(env, interaction, target); if (bad) return reply(bad);
  const reason = cleanText(opt(interaction, 'reason') || '', 200) || 'no reason given', tname = nameOf(interaction.data.resolved?.users?.[target]);
  const b = new Uint8Array(8); crypto.getRandomValues(b); const nonce = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  await env.REGISTRY_KV.put(`mod:k:${nonce}`, JSON.stringify({ target, name: tname, reason, mod: String(who.user.id), guild: interaction.guild_id }), { expirationTtl: 600 });
  return { type: 4, data: { content: `Kick **${tname}** (<@${target}>)? Reason: ${reason}\nThis removes them from the server; they can come back with an invite.`, flags: 64, allowed_mentions: { parse: [] },
    components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Kick', custom_id: `mod:kick:ok:${nonce}` }, { type: 2, style: 2, label: 'Cancel', custom_id: `mod:kick:no:${nonce}` }] }] } };
}

async function removeAndWarn(env, interaction, who, fetchImpl) {
  const id = interaction.data.target_id, m = interaction.data.resolved?.messages?.[id];
  if (!m?.id || !m.channel_id || !m.author?.id) return reply('I could not read that message.');
  const author = m.author, bad = targetProblem(env, interaction, String(author.id), { requireMember: false }); if (bad) return reply(bad);
  const aname = nameOf(author), snippet = cleanText(m.content || '', 300).replace(/\s*\n+\s*/g, ' ') || (m.attachments?.length ? `(${m.attachments.length} attachment${m.attachments.length === 1 ? '' : 's'}, no text)` : '(no text)');
  const del = await discord(env, 'DELETE', `/channels/${m.channel_id}/messages/${m.id}`, { reason: `${actor(who.user)}: removed by a moderator` }, fetchImpl);
  if (!del.ok) return reply(`Not done. ${why(del)}`);
  let told = false;   // a DM may be closed to the bot: that is not a reason to undo the removal
  const dm = await discord(env, 'POST', '/users/@me/channels', { body: { recipient_id: String(author.id) } }, fetchImpl);
  if (dm.ok && dm.json.id) told = (await discord(env, 'POST', `/channels/${dm.json.id}/messages`, { body: { content: WARNING, allowed_mentions: { parse: [] } } }, fetchImpl)).ok;
  // the removed text goes in a code block: it can be a scam link or an invite, and no moderator should be one click from it
  const state = await logged(env, `**Message removed** · by <@${who.user.id}> · author <@${author.id}> (${aname}) · in <#${m.channel_id}>${told ? '' : ' · could not DM them'}\n\`\`\`\n${snippet}\n\`\`\``, fetchImpl);
  return reply(`Removed the message by ${aname}${told ? ' and told them' : ' (I could not DM them)'}.${logNote(state)}`);
}

// ---- tickets -------------------------------------------------------------------------------------------------------------------------------------------------

function ticketPanel() {
  return { type: 4, data: { content: '**Need help?** Press the button and a private channel opens for you and the moderators.\nNobody on the team will ever ask for your seed phrase, private key or recovery words. Never share them, here or anywhere.',
    allowed_mentions: { parse: [] }, flags: SILENT, components: [{ type: 1, components: [{ type: 2, style: 1, label: 'Open a ticket', custom_id: TICKET_OPEN_ID }] }] } };
}

const openList = async (env) => { try { return JSON.parse((await env.REGISTRY_KV.get(OPEN_KEY)) || '[]').filter((t) => Date.now() - t.t < TICKET_KEEP * 1000); } catch { return []; } };
const saveList = (env, l) => env.REGISTRY_KV.put(OPEN_KEY, JSON.stringify(l), { expirationTtl: TICKET_KEEP });
// Tickets a moderator deleted in Discord instead of closing are still on the list: drop the ones whose channel no longer exists (asked only when the list is full).
async function pruneOpen(env, guild, open, fetchImpl) {
  const all = await discord(env, 'GET', `/guilds/${guild}/channels`, {}, fetchImpl);
  if (!all.ok || !Array.isArray(all.json)) return open;
  const alive = new Set(all.json.map((c) => String(c.id))), kept = open.filter((t) => alive.has(String(t.c)));
  if (kept.length !== open.length) await saveList(env, kept);
  return kept;
}

// Two presses at once from the same person (in this process) make one ticket, and a kick confirmed twice is done once. (Across processes the claim written to KV before the slow call narrows the window.)
const makingTicket = new Set(), kickLocks = new Set();

export async function modComponent(env, interaction, fetchImpl = fetch) {
  try {
    const id = String(interaction.data?.custom_id || ''); let m;
    if (id === TICKET_OPEN_ID) return await openTicket(env, interaction, fetchImpl);
    if (id === TICKET_CLOSE_ID) return await closeTicket(env, interaction, fetchImpl);
    if ((m = id.match(/^mod:kick:(ok|no):([0-9a-f]{16})$/))) return await kickConfirm(env, interaction, m[1], m[2], fetchImpl);
    return reply('Unknown action.');
  } catch (e) { console.error('moderation component failed:', e?.message); return reply('Something went wrong. Check the server before trying again.'); }
}

async function kickConfirm(env, interaction, verb, nonce, fetchImpl) {
  if (kickLocks.has(nonce)) return reply('That is already being handled.');
  kickLocks.add(nonce);
  try {
    const raw = await env.REGISTRY_KV.get(`mod:k:${nonce}`); if (!raw) return update('That request has expired. Run /kick again.');
    const rec = JSON.parse(raw), user = userOf(interaction), key = `mod:k:${nonce}`;
    if (String(user.id) !== rec.mod) return reply('Only the moderator who asked can answer this.');
    const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
    if (interaction.guild_id !== rec.guild) return reply('That request belongs to another server.');
    if (verb === 'no') { await env.REGISTRY_KV.delete(key); return update(`Cancelled. ${rec.name} was not kicked.`); }
    // a few minutes may have passed: look at the person as Discord has them NOW (left the server? made a moderator since?)
    const now = await discord(env, 'GET', `/guilds/${rec.guild}/members/${rec.target}`, {}, fetchImpl);
    if (now.status === 404) { await env.REGISTRY_KV.delete(key); return update(`${rec.name} is not in the server any more.`); }
    if (now.ok) { const bad = await memberProblem(env, rec.guild, now.json, fetchImpl); if (bad) { await env.REGISTRY_KV.delete(key); return update(`Not done. ${bad}`); } }
    const r = await discord(env, 'DELETE', `/guilds/${rec.guild}/members/${rec.target}`, { reason: `${actor(user)}: ${rec.reason}` }, fetchImpl);
    if (!r.ok && retriable(r)) return update(`Not done. ${why(r)} Press Kick again to retry.`, { components: interaction.message?.components || [] });   // the request stays valid
    await env.REGISTRY_KV.delete(key);
    if (r.status === 404) return update(`${rec.name} is not in the server any more.`);
    if (!r.ok) return update(`Not done. ${why(r)}`);
    const state = await logged(env, `**Kick** · <@${rec.target}> (${rec.name}) · by <@${user.id}>\nReason: ${rec.reason}`, fetchImpl);
    return update(`Kicked ${rec.name}.${logNote(state)}`);
  } finally { kickLocks.delete(nonce); }
}

async function openTicket(env, interaction, fetchImpl) {
  const user = userOf(interaction), guild = interaction.guild_id, uid = String(user.id || ''), staffRoles = list(env.MOD_ROLE_IDS), staffUsers = list(env.MOD_USER_IDS);
  if (!guild || !uid || user.bot) return reply('Tickets open from inside the server.');
  if (!snowflake(env.DISCORD_GUILD_ID) || guild !== env.DISCORD_GUILD_ID) return reply('Tickets only open in the community server.');
  if (!env.DISCORD_BOT_TOKEN || (!staffRoles.length && !staffUsers.length)) return reply('Tickets are not available right now.');
  if (makingTicket.has(uid)) return reply('One moment: your ticket is being made.');
  makingTicket.add(uid);
  try { return await openTicketLocked(env, interaction, user, uid, guild, staffRoles, staffUsers, fetchImpl); } finally { makingTicket.delete(uid); }
}

async function openTicketLocked(env, interaction, user, uid, guild, staffRoles, staffUsers, fetchImpl) {
  const kv = env.REGISTRY_KV, kCd = `ticket:cd:${uid}`, kU = `ticket:u:${uid}`;
  if (await kv.get(kCd)) return reply('One moment: you just asked for a ticket. Look for it in the channel list.');
  await kv.put(kCd, '1', { expirationTtl: 60 });
  const fail = async (msg) => { await kv.delete(kCd); return reply(msg); };   // a refusal for a reason of ours must not cost the person their next minute
  const prev = await kv.get(kU);
  if (prev === 'pending') return reply('Your ticket is being made.');
  if (prev) {
    const c = await discord(env, 'GET', `/channels/${prev}`, {}, fetchImpl);
    if (c.ok) return reply(`You already have an open ticket: <#${prev}>`);
    if (c.status !== 404) return fail('Discord is slow right now. Please try again in a moment.');   // only "no such channel" means it is gone
    await kv.delete(kU);
  }
  const cap = Math.max(1, Number(env.TICKET_MAX_OPEN) || 40);
  let open = await openList(env);
  if (open.length >= cap) open = await pruneOpen(env, guild, open, fetchImpl);
  if (open.length >= cap) return fail('There are a lot of open tickets right now. Please try again a little later.');
  const day = new Date().toISOString().slice(0, 10), kUser = `ticket:n:${uid}:${day}`, kAll = `ticket:n:all:${day}`;
  const nUser = Number(await kv.get(kUser)) || 0, nAll = Number(await kv.get(kAll)) || 0;
  if (nUser >= Math.max(1, Number(env.TICKET_MAX_PER_DAY) || 3)) return fail('You have opened a few tickets today already. Please use those, or try again tomorrow.');
  if (nAll >= Math.max(1, Number(env.TICKET_MAX_PER_DAY_TOTAL) || 60)) return fail('A lot of tickets have been opened today. Please try again tomorrow, or ask in the channel.');
  // claim before the slow call, give it back if the call fails
  await kv.put(kU, 'pending', { expirationTtl: 120 }); await kv.put(kUser, String(nUser + 1), { expirationTtl: 2 * 86400 }); await kv.put(kAll, String(nAll + 1), { expirationTtl: 2 * 86400 });
  const release = async () => { await kv.delete(kU); await kv.put(kUser, String(nUser), { expirationTtl: 2 * 86400 }); await kv.put(kAll, String(nAll), { expirationTtl: 2 * 86400 }); };

  const slug = plain(user.username || 'member', 20).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'member';
  const b = new Uint8Array(2); crypto.getRandomValues(b); const name = `ticket-${slug}-${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  const basic = P.VIEW | P.SEND | P.READ, full = basic | P.ATTACH | P.EMBED;
  const make = (userAllow, botAllow, parent) => ({ name, type: 0, topic: `Support ticket for ${nameOf(user)} (${uid})`, ...(snowflake(parent) ? { parent_id: parent } : {}),
    permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: String(P.VIEW) }, { id: uid, type: 1, allow: String(userAllow), deny: '0' },
      ...staffRoles.map((id) => ({ id, type: 0, allow: String(basic), deny: '0' })), ...staffUsers.filter((id) => id !== uid).map((id) => ({ id, type: 1, allow: String(basic), deny: '0' })),
      ...(interaction.application_id ? [{ id: String(interaction.application_id), type: 1, allow: String(botAllow), deny: '0' }] : [])] });
  const post = (body) => discord(env, 'POST', `/guilds/${guild}/channels`, { body, reason: `ticket for ${actor(user)}` }, fetchImpl);
  // the bot may only hand out permissions it holds itself: if the full set is refused (403), the plain one (see, write, read back) still gives a working ticket;
  // a category that is full answers 400: the ticket is then made outside it rather than not at all
  let ch = await post(make(full, basic | P.MANAGE_CHANNELS, env.TICKET_CATEGORY_ID));
  if (!ch.ok && ch.status === 403) ch = await post(make(basic, basic, env.TICKET_CATEGORY_ID));
  if (!ch.ok && ch.status === 400 && snowflake(env.TICKET_CATEGORY_ID)) ch = await post(make(full, basic | P.MANAGE_CHANNELS, ''));
  if (!ch.ok || !ch.json.id) {
    await release(); await logged(env, `**A ticket could not be opened** for <@${uid}> (${nameOf(user)}): Discord answered ${ch.status || 'nothing'}${ch.json?.code ? ` (code ${ch.json.code})` : ''}${ch.json?.message ? `: ${plain(ch.json.message, 120)}` : ''}`, fetchImpl);
    return fail(`I could not open a ticket just now. ${why(ch)} Please tell a moderator.`);
  }
  const id = ch.json.id;
  await kv.put(`ticket:c:${id}`, JSON.stringify({ opener: uid, name, at: Date.now() }), { expirationTtl: TICKET_KEEP });
  await kv.put(kU, id, { expirationTtl: TICKET_KEEP });
  await saveList(env, [...open, { c: id, t: Date.now() }]);
  const welcome = { content: `<@${uid}> thanks for opening a ticket. Tell us what you need help with and ${staffRoles.length ? staffRoles.map((r) => `<@&${r}>`).join(' ') : 'the moderators'} will answer here.\n\n**Nobody on the team will ever ask for your seed phrase, private key or recovery words. Never share them, here or anywhere.**`,
    allowed_mentions: { users: [uid, ...staffUsers], roles: staffRoles }, components: [{ type: 1, components: [{ type: 2, style: 4, label: 'Close ticket', custom_id: TICKET_CLOSE_ID }] }] };
  const sayHello = async () => { let w = await discord(env, 'POST', `/channels/${id}/messages`, { body: welcome }, fetchImpl); if (!w.ok) w = await discord(env, 'POST', `/channels/${id}/messages`, { body: welcome }, fetchImpl); return w.ok; };
  // the greeting and the log do not depend on each other: both at once, so the person is answered inside Discord's three seconds
  const [welcomed] = await Promise.all([sayHello(), logged(env, `**Ticket opened** · <@${uid}> (${nameOf(user)}) · <#${id}>`, fetchImpl)]);
  if (!welcomed) await logged(env, `**A ticket was made but its greeting could not be posted** (no Close button, and nobody was pinged): a moderator should look at <#${id}>`, fetchImpl);
  return reply(`Your ticket is open: <#${id}>${welcomed ? '' : ' (the greeting did not post; the moderators have been told in the log)'}`);
}

async function closeTicket(env, interaction, fetchImpl) {
  const user = userOf(interaction), chId = interaction.channel_id, kv = env.REGISTRY_KV, raw = await kv.get(`ticket:c:${chId}`);
  if (!raw) return reply('This is not an open ticket.');
  const rec = JSON.parse(raw);
  if (String(user.id) !== rec.opener && !mayModerate(env, interaction).ok) return reply('Only the person who opened the ticket, or a moderator, can close it.');
  // lock, do not delete: the person loses the channel, the moderators keep what was said. (A person who has left the server cannot be locked out of anything: that is not a failure.)
  const lock = await discord(env, 'PUT', `/channels/${chId}/permissions/${rec.opener}`, { body: { type: 1, allow: '0', deny: String(P.VIEW | P.SEND) }, reason: `ticket closed by ${actor(user)}` }, fetchImpl);
  if (!lock.ok && lock.status !== 404) return reply(`I could not close it. ${why(lock)}`);
  await discord(env, 'PATCH', `/channels/${chId}`, { body: { name: `closed-${rec.name}`.slice(0, 100), ...(snowflake(env.TICKET_ARCHIVE_CATEGORY_ID) ? { parent_id: env.TICKET_ARCHIVE_CATEGORY_ID } : {}) } }, fetchImpl);
  await kv.delete(`ticket:c:${chId}`); await kv.delete(`ticket:u:${rec.opener}`);
  await saveList(env, (await openList(env)).filter((t) => t.c !== chId));
  await logged(env, `**Ticket closed** · <#${chId}> · opened by <@${rec.opener}> · closed by <@${user.id}>`, fetchImpl);
  return update(`${String(interaction.message?.content || '').slice(0, 1700)}\n\n_Closed by ${nameOf(user)}. The channel is locked; a moderator can delete it._`);
}
