// Moderation tools for the community server, run by tacit-bot through Discord interactions alone. The app has no always-on process, so it cannot watch the chat: a person presses every one of these.
//   /timeout member minutes [reason]   mute for a while (0 minutes lifts it); at most 7 days
//   /kick member [reason]              asks for a confirmation first, from the same person
//   "Remove and warn"                  (a message command) deletes the message, tells its author in a DM, logs it
//                                      ...then offers Timeout 1 h / 24 h / 7 d / No timeout to the same moderator
//   /ticket-panel                      posts an "Open a ticket" button; a click opens a private channel for that person, the moderators and the bot; "Close ticket" locks it
//   /strikes member [clear]            what has been done to a person in the last 30 days; the 3rd strike (MOD_STRIKES_FOR_REVIEW) asks the reviewers (MOD_USER_IDS) to look at a kick
//   /jail member, /unjail member       holds a person out of the community channels (their roles are taken off and kept) while the moderators look, and gives them back
//   POST /mod/flag                     reports from the message watcher (discord-watch, an always-on service that reads the server's messages): a notice in the mod-log with Remove / Timeout / Ignore buttons,
//                                      and, only when MOD_WATCH_AUTODELETE=1, automatic removal of the few kinds of message that are never legitimate (a recovery phrase posted or asked for, a look-alike of our own site)
//   POST /mod/stray                    the watcher's report of a NEW message in a chat channel that reads like a bug report (BUGWARN_MODE: off | shadow | on; see "a bug report in a chat channel" below)
//
// Every action: needs a moderator (MOD_USER_IDS, or a role in MOD_ROLE_IDS) in the community server (DISCORD_GUILD_ID: without it nothing is enabled); refuses staff, bots, anyone holding a
// moderator or administrator permission, and the bot itself as targets; is capped per moderator per hour (MOD_MAX_PER_HOUR, default 30); goes in Discord's audit log with the moderator's name and id;
// and is posted, silently, in MOD_LOG_CHANNEL_ID. Nothing here bans, and nothing here acts on its own.
// Settings (ids, not secrets): MOD_USER_IDS, MOD_ROLE_IDS, MOD_LOG_CHANNEL_ID, DISCORD_GUILD_ID, TICKET_CATEGORY_ID (where ticket channels go), TICKET_ARCHIVE_CATEGORY_ID (where closed ones are moved, so the
// category does not fill), TICKET_MAX_OPEN (default 40), TICKET_MAX_PER_DAY (per person, default 3) and TICKET_MAX_PER_DAY_TOTAL (default 60): closed tickets are locked, not deleted, so without the daily
// caps a person opening and closing tickets could pile channels up toward Discord's limit.
// Jail needs a role and a channel made for it (MOD_QUARANTINE_ROLE_ID, MOD_QUARANTINE_CHANNEL_ID; the names are the owner's to choose): the role has no permissions of its own and the channel is the only place it can see.
// KV keys: mod:s:<guild>:<user> (strike times), mod:t:<nonce> (a removal waiting for its timeout choice), mod:rk:<nonce> (a notice to the reviewers), mod:q:<guild>:<user> (the roles of a quarantined person), mod:rl:<user>:<hour> (the hourly count), mod:k:<nonce> (a kick waiting for its confirmation), ticket:c:<channel> (an open ticket), ticket:u:<user> (that person's open ticket, or "pending" while
// it is being made), ticket:open (the list), ticket:cd:<user> (a one-minute cooldown), ticket:n:<user|all>:<day> (tickets opened today). mod:bw:<mode>:<guild>:<user> (the times of a person's bug-report strikes), mod:bm:<message> (a stray already handled), mod:bwr:<minute> and mod:bwn:<ten minutes> (the brakes), mod:bwx:<nonce> (a reminder's Wrong call), mod:bwc:<channel> and mod:bwu:<guild>:<user> (a private note's channel, and a person's), mod:qd:<guild>:<user> (when a timed jail ends).
import { SILENT } from './nudger.js';
import { cleanText, wellFormed } from './pr-agent.js';

export const MOD_COMMANDS = Object.freeze({ timeout: 'timeout', kick: 'kick', remove: 'Remove and warn', panel: 'ticket-panel', strikes: 'strikes', quarantine: 'jail', release: 'unjail' });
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
    const res = await fetchImpl(`https://discord.com/api/v10${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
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
async function raced(promise, ms = 1200) {
  let t; const timer = new Promise((r) => { t = setTimeout(() => r('slow'), ms); });
  try { return await Promise.race([promise, timer]); } finally { clearTimeout(t); }
}
const logged = (env, text, fetchImpl) => raced(modLog(env, text, fetchImpl));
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
async function memberProblem(env, guild, member, fetchImpl, rolesJson) {
  const roles = member.roles || [];
  if (member.user?.bot) return 'That is a bot: use Discord directly.';
  if (list(env.MOD_USER_IDS).includes(String(member.user?.id)) || roles.some((r) => list(env.MOD_ROLE_IDS).includes(String(r)))) return 'That person is on the moderation team: use Discord directly for that.';
  const all = rolesJson ? { ok: true, json: rolesJson } : await discord(env, 'GET', `/guilds/${guild}/roles`, {}, fetchImpl);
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
    if (name === MOD_COMMANDS.strikes) return await strikesCommand(env, interaction, who, fetchImpl);
    if (name === MOD_COMMANDS.quarantine) return await quarantine(env, interaction, who, fetchImpl);
    if (name === MOD_COMMANDS.release) return reply((await releaseMember(env, interaction.guild_id, String(opt(interaction, 'member') || ''), who.user, fetchImpl)).msg);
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
  const strike = mins ? await strikeAndMaybeReview(env, interaction.guild_id, target, tname, 'a timeout', fetchImpl) : null;
  const state = await logged(env, `${mins ? `**Timeout** · <@${target}> (${tname}) for ${mins} min` : `**Timeout lifted** · <@${target}> (${tname})`} · by <@${who.user.id}>${strike ? strikeLog(strike) : ''}\nReason: ${reason}`, fetchImpl);
  return reply(`${mins ? `Timed out ${tname} for ${mins} minutes.` : `Lifted the timeout on ${tname}.`}${strike ? strikeNote(strike, env) : ''}${logNote(state)}`);
}

// Step one of a kick: nothing happens yet; the same moderator is shown two buttons, valid for ten minutes.
async function kickAsk(env, interaction, who) {
  const target = String(opt(interaction, 'member') || '');
  const bad = targetProblem(env, interaction, target); if (bad) return reply(bad);
  return kickPrompt(env, { target, name: nameOf(interaction.data.resolved?.users?.[target]), reason: cleanText(opt(interaction, 'reason') || '', 200) || 'no reason given', mod: String(who.user.id), guild: interaction.guild_id });
}
const rand = (n) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map((x) => x.toString(16).padStart(2, '0')).join(''); };
async function kickPrompt(env, rec) {
  const nonce = rand(8);
  await env.REGISTRY_KV.put(`mod:k:${nonce}`, JSON.stringify(rec), { expirationTtl: 600 });
  return { type: 4, data: { content: `Kick **${rec.name}** (<@${rec.target}>)? Reason: ${rec.reason}\nThis removes them from the server; they can come back with an invite.`, flags: 64, allowed_mentions: { parse: [] },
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
  const strike = await strikeAndMaybeReview(env, interaction.guild_id, String(author.id), aname, 'a removed message', fetchImpl);
  const state = await logged(env, `**Message removed** · by <@${who.user.id}> · author <@${author.id}> (${aname}) · in <#${m.channel_id}>${strikeLog(strike)}${told ? '' : ' · could not DM them'}\n\`\`\`\n${snippet}\n\`\`\``, fetchImpl);
  // the moderator may now add a timeout to the removal: the same person, ten minutes, no second strike (it is one offence)
  const nonce = rand(8); let offer = true;
  try { await env.REGISTRY_KV.put(`mod:t:${nonce}`, JSON.stringify({ target: String(author.id), name: aname, mod: String(who.user.id), guild: interaction.guild_id }), { expirationTtl: 600 }); } catch (e) { offer = false; console.error('timeout choice not stored:', e?.message); }
  const btn = (label, id, style = 1) => ({ type: 2, style, label, custom_id: `mod:to:${id}:${nonce}` });
  return { type: 4, data: { content: `Removed the message by ${aname}${told ? ' and told them' : ' (I could not DM them)'}.${strikeNote(strike, env)}${offer ? ' Time them out as well?' : ' (Use /timeout if they need one.)'}${logNote(state)}`, flags: 64, allowed_mentions: { parse: [] },
    ...(offer ? { components: [{ type: 1, components: [btn('Timeout 1 h', '60'), btn('Timeout 24 h', '1440'), btn('Timeout 7 d', '10080'), btn('No timeout', 'no', 2)] }] } : {}) } };
}

// ---- strikes: what has been done to a person (a removed message, a timeout) in the last 30 days. Removals and timeouts within ten minutes of each other are ONE offence (one strike): cleaning up a raid
// must not read as a dozen. The third strike brings it to the reviewers once a day at most; only they can start a kick from it, and a kick is still confirmed.
const STRIKE_MS = 30 * 86400000, SAME_OFFENCE_MS = 10 * 60000, strikeKey = (guild, user) => `mod:s:${guild}:${user}`, strikeLimit = (env) => Math.max(1, Number(env.MOD_STRIKES_FOR_REVIEW) || 3);
async function strikesOf(env, guild, user, now = Date.now()) {
  try { return JSON.parse((await env.REGISTRY_KV.get(strikeKey(guild, user))) || '[]').filter((t) => now - t < STRIKE_MS); } catch { return []; }
}
const strikeLog = (s) => (s.failed ? ' · strike not recorded' : ` · strike ${s.count} of ${s.limit}${s.same ? ' (same offence)' : ''}`);
const strikeNote = (s, env) => (s.failed ? ' (The strike could not be recorded.)' : ` Strike ${s.count} of ${s.limit} in 30 days${s.same ? ' (the same offence as a few minutes ago, so no extra strike)' : ''}.`
  + (s.notified === 'sent' || s.notified === 'slow' ? (list(env.MOD_USER_IDS).length ? ' The reviewers have been asked to look at a kick.' : ' A notice is in the mod-log.')
    : s.notified === 'already' ? ' The reviewers were already asked today.' : s.notified === 'jailed' ? '' : s.notified ? ` That reaches the limit, but nobody could be notified (${s.notified === 'unset' ? 'MOD_LOG_CHANNEL_ID is not set' : 'the notice did not post'}).` : ''));
// A strike is bookkeeping: if the store fails AFTER the action succeeded, the action still stands and still gets logged.
async function strikeAndMaybeReview(env, guild, target, name, why2, fetchImpl) {
  const limit = strikeLimit(env);
  try {
    const now = Date.now(), times = await strikesOf(env, guild, target, now), same = times.length > 0 && now - times[times.length - 1] < SAME_OFFENCE_MS, next = same ? times : [...times, now];
    if (!same) await env.REGISTRY_KV.put(strikeKey(guild, target), JSON.stringify(next), { expirationTtl: 31 * 86400 });
    const out = { count: next.length, limit, notified: null, same, at: same ? null : now };
    if (!same && next.length >= limit) {
      if (await env.REGISTRY_KV.get(`mod:q:${guild}:${target}`)) out.notified = 'jailed';                       // already held out: the reviewers know
      else if (await env.REGISTRY_KV.get(`mod:rn:${guild}:${target}`)) out.notified = 'already';                // asked in the last day
      else {
        out.notified = await notifyReviewers(env, { target, name, guild, reason: `repeated violations: ${next.length} strikes in 30 days (the latest: ${why2})`, text: `**Review for a kick**: <@${target}> (${name}) now has ${next.length} strikes in the last 30 days (the latest: ${why2}). Press Review kick to decide, or leave it.`, buttons: [{ id: 'rk', style: 4, label: 'Review kick' }] }, fetchImpl);
        if (out.notified === 'sent' || out.notified === 'slow') await env.REGISTRY_KV.put(`mod:rn:${guild}:${target}`, '1', { expirationTtl: 86400 });
      }
    }
    return out;
  } catch (e) { console.error('strike bookkeeping failed:', e?.message); return { count: 0, limit, notified: null, failed: true }; }
}
// The one message in the mod-log that is NOT silent: it pings only the people in MOD_USER_IDS, and carries the buttons the reviewers press. -> 'sent' | 'unset' | 'failed' | 'slow' (still posting)
async function notifyReviewers(env, { target, name, guild, text, buttons, reason }, fetchImpl) {
  if (!snowflake(env.MOD_LOG_CHANNEL_ID)) return 'unset';
  const nonce = rand(8), reviewers = list(env.MOD_USER_IDS);
  await env.REGISTRY_KV.put(`mod:rk:${nonce}`, JSON.stringify({ target, name, guild, reason }), { expirationTtl: 7 * 86400 });
  return raced(discord(env, 'POST', `/channels/${env.MOD_LOG_CHANNEL_ID}/messages`, { body: { content: `${reviewers.map((id) => `<@${id}>`).join(' ')} ${text}`.trim().slice(0, 1900), allowed_mentions: { parse: [], users: reviewers }, flags: 4,
    components: [{ type: 1, components: buttons.map((b) => ({ type: 2, style: b.style, label: b.label, custom_id: `mod:${b.id}:${nonce}` })) }] } }, fetchImpl).then((r) => (r.ok ? 'sent' : 'failed')));
}
async function strikesCommand(env, interaction, who, fetchImpl) {
  const target = String(opt(interaction, 'member') || ''); if (!snowflake(target)) return reply('Pick a member.');
  const name = nameOf(interaction.data.resolved?.users?.[target]), times = await strikesOf(env, interaction.guild_id, target);
  if (opt(interaction, 'clear') === true) {
    // forgiving is the reviewers' call, and it leaves a trace
    const reviewers = list(env.MOD_USER_IDS); if (reviewers.length && !reviewers.includes(String(who.user.id))) return reply('Only the reviewers can clear strikes.');
    await env.REGISTRY_KV.delete(strikeKey(interaction.guild_id, target)); await env.REGISTRY_KV.delete(`mod:rn:${interaction.guild_id}:${target}`);
    await logged(env, `**Strikes cleared** · <@${target}> (${name}) · ${times.length} removed · by <@${who.user.id}>`, fetchImpl);
    return reply(`Cleared ${times.length} strike${times.length === 1 ? '' : 's'} for ${name}.`);
  }
  return reply(times.length ? `${name} has ${times.length} strike${times.length === 1 ? '' : 's'} in the last 30 days (the limit that brings it to the reviewers is ${strikeLimit(env)}): ${times.map((t) => `<t:${Math.floor(t / 1000)}:R>`).join(', ')}.` : `${name} has no strikes in the last 30 days.`);
}

// ---- jail: a person's roles are taken off and kept, and the jail role (which can see one channel only) is put on, until /unjail. For someone the moderators need to look at, not to punish.
// Why the roles come off: Discord lets ANY of a member's roles allow a channel that another role denies, so the jail role's denies alone would not hide a channel a kept role opens. What cannot be taken off
// (roles Discord manages, such as a booster role) stays, so a channel opened to one of those is still visible: the setup script lists such channels.
const jailing = new Set();   // one jail or unjail of one person at a time in this process
const joinedAfter = (member, rec) => (Date.parse(member?.joined_at) || 0) > rec.at;   // they left and came back since: the saved roles belong to a membership that no longer exists
async function quarantine(env, interaction, who, fetchImpl) {
  const role = env.MOD_QUARANTINE_ROLE_ID, guild = interaction.guild_id, target = String(opt(interaction, 'member') || '');
  if (!snowflake(role)) return reply('Jail is not set up yet: it needs a role for it (MOD_QUARANTINE_ROLE_ID).');
  const bad = targetProblem(env, interaction, target); if (bad) return reply(bad);
  const name = nameOf(interaction.data.resolved?.users?.[target]), reason = cleanText(opt(interaction, 'reason') || '', 200) || 'no reason given';
  return reply((await jailMember(env, { guild, target, name, reason, by: who.user }, fetchImpl)).msg);
}
// Jails one person: `by` is the moderator (a user), or null with `auto` saying who it was (a rule), `hours` > 0 puts a time on it (the timer, below, lets them out), `notice` is what they are told in the jail channel.
// -> { ok, msg }: msg is what the moderator is told. The person must be looked up on Discord first (a failed look-up is no pass), and staff, bots and the bot itself are never jailed.
async function jailMember(env, o, fetchImpl) {
  const role = env.MOD_QUARANTINE_ROLE_ID;
  if (!snowflake(role)) return { ok: false, msg: 'Jail is not set up yet: it needs a role for it (MOD_QUARANTINE_ROLE_ID).' };
  const lock = `${o.guild}:${o.target}`; if (jailing.has(lock)) return { ok: false, msg: 'That is already being handled.' };
  jailing.add(lock);
  try { return await jailLocked(env, o, fetchImpl, role); } finally { jailing.delete(lock); }
}
async function jailLocked(env, o, fetchImpl, role) {
  const { guild, target, name, reason } = o, byText = o.by ? actor(o.by) : String(o.auto || 'a rule'), say = (ok, msg) => ({ ok, msg });
  const [m, all] = await Promise.all([discord(env, 'GET', `/guilds/${guild}/members/${target}`, {}, fetchImpl), discord(env, 'GET', `/guilds/${guild}/roles`, {}, fetchImpl)]);
  if (m.status === 404) return say(false, 'That person is not in this server.');
  if (!m.ok || !all.ok || !Array.isArray(all.json)) return say(false, `Not done. ${why(m.ok ? all : m)}`);
  const stillBad = await memberProblem(env, guild, m.json, fetchImpl, all.json); if (stillBad) return say(false, `Not done. ${stillBad}`);
  const key = `mod:q:${guild}:${target}`, have = m.json.roles || [], raw = await env.REGISTRY_KV.get(key), old = raw ? JSON.parse(raw) : null, current = old && !joinedAfter(m.json, old) ? old : null;
  if (have.includes(role)) return say(false, current ? 'That person is already jailed. /unjail lets them out.' : 'That person already has the jail role, but I have no record of their other roles (so /unjail could not give any back). Take the role off in Discord when you are done.');
  const managed = new Set(all.json.filter((r) => r.managed).map((r) => r.id)), kept = have.filter((x) => managed.has(x)), prev = have.filter((x) => x !== role && !managed.has(x));
  const until = o.hours > 0 ? Date.now() + o.hours * 3600000 : null;
  const saved = { roles: [...new Set([...(current?.roles || []), ...prev])], role, name, by: o.by ? String(o.by.id) : 'auto', at: Date.now(), reason, ...(until ? { until } : {}) };
  await env.REGISTRY_KV.put(key, JSON.stringify(saved), { expirationTtl: 400 * 86400 });   // the hold has no end of its own, so the saved roles must outlive any reasonable one
  const r = await discord(env, 'PATCH', `/guilds/${guild}/members/${target}`, { body: { roles: [role, ...kept] }, reason: `jailed by ${byText}: ${reason}` }, fetchImpl);
  if (!r.ok) {
    if (!retriable(r) || r.status === 429) { if (current) await env.REGISTRY_KV.put(key, raw, { expirationTtl: 400 * 86400 }); else await env.REGISTRY_KV.delete(key); return say(false, `Not done. ${why(r)}`); }   // Discord said no: nothing changed
    return say(false, `Not confirmed. ${why(r)} The person may or may not be jailed; their roles are saved. Run /jail again, or /unjail, to sort it out.`);                 // it may have said yes: the saved roles stay
  }
  if (until) await env.REGISTRY_KV.put(`mod:qd:${guild}:${target}`, String(until), { expirationTtl: Math.ceil((until - Date.now()) / 1000) + 3 * 86400 });   // the timer: the tick lets them out when it is due
  else await env.REGISTRY_KV.delete(`mod:qd:${guild}:${target}`);
  if (snowflake(env.MOD_QUARANTINE_CHANNEL_ID)) await discord(env, 'POST', `/channels/${env.MOD_QUARANTINE_CHANNEL_ID}/messages`, { body: { content: o.notice || `<@${target}> the moderators have paused your access to the rest of the server while they look at something. Wait here: a moderator will talk to you.`, allowed_mentions: { parse: [], users: [target] } } }, fetchImpl);
  const state = await notifyReviewers(env, { target, name, guild, reason: `jailed: ${reason}`, text: `**Jailed** · <@${target}> (${name}) · by ${o.by ? `<@${o.by.id}>` : byText}${until ? ` · until <t:${Math.floor(until / 1000)}:f>` : ''}\nReason: ${reason}\nUnjail them, or review a kick.`, buttons: [{ id: 'rel', style: 3, label: 'Unjail' }, { id: 'rk', style: 4, label: 'Review kick' }] }, fetchImpl);
  return say(true, `${name} is jailed: their roles are kept and come back with /unjail.${state === 'sent' || state === 'slow' ? ' The reviewers have been told.' : state === 'unset' ? ' (nobody was told: MOD_LOG_CHANNEL_ID is not set)' : ' (the notice to the reviewers failed to post)'}`);
}
// -> { msg }. The jail role comes off first (if that fails nothing else has changed), then the kept roles go back ONE AT A TIME: a role the person was given meanwhile is never dropped, a role that no longer
// exists, is managed, or has become a moderator role since is skipped and reported, and a role above the bot's is refused by Discord and reported. Someone who left and came back gets nothing restored.
async function releaseMember(env, guild, target, user, fetchImpl) {
  if (!snowflake(target)) return { msg: 'Pick a member.' };
  const lock = `${guild}:${target}`; if (jailing.has(lock)) return { msg: 'That is already being handled.' };
  jailing.add(lock);
  try {
    const key = `mod:q:${guild}:${target}`, by = user.auto ? String(user.auto) : actor(user), raw = await env.REGISTRY_KV.get(key);
    const cleared = async () => { await env.REGISTRY_KV.delete(key); await env.REGISTRY_KV.delete(`mod:qd:${guild}:${target}`); };   // (the record and its timer go together)
    if (!raw) { await env.REGISTRY_KV.delete(`mod:qd:${guild}:${target}`); return { msg: 'That person is not jailed.' }; }
    const rec = JSON.parse(raw), jailRoles = [...new Set([rec.role, env.MOD_QUARANTINE_ROLE_ID].filter(snowflake))];
    const [m, all] = await Promise.all([discord(env, 'GET', `/guilds/${guild}/members/${target}`, {}, fetchImpl), discord(env, 'GET', `/guilds/${guild}/roles`, {}, fetchImpl)]);
    if (m.status === 404) { await cleared(); return { msg: `${rec.name} has left the server; the jail record is cleared.` }; }
    if (!m.ok || !all.ok || !Array.isArray(all.json)) return { msg: `Not done. ${why(m.ok ? all : m)}` };
    const current = m.json.roles || [];
    for (const id of jailRoles) if (current.includes(id)) { const d = await discord(env, 'DELETE', `/guilds/${guild}/members/${target}/roles/${id}`, { reason: `unjailed by ${by}` }, fetchImpl); if (!d.ok && d.status !== 404) return { msg: `Not done. ${why(d)}` }; }
    if (joinedAfter(m.json, rec)) { await cleared(); return { msg: `${rec.name} left and came back since they were jailed: the jail role is off and the record is cleared, but their old roles were NOT given back (they belonged to the earlier membership).` }; }
    const byId = new Map(all.json.map((r) => [r.id, r])), restorable = [], skipped = [];
    for (const id of rec.roles.filter((x) => !current.includes(x))) { const r = byId.get(id); if (!r) skipped.push('a role that no longer exists'); else if (r.managed || (BigInt(r.permissions || 0) & STAFF_MASK) !== 0n) skipped.push(plain(r.name, 30) || 'a role'); else restorable.push(r); }
    const results = await Promise.all(restorable.map((r) => discord(env, 'PUT', `/guilds/${guild}/members/${target}/roles/${r.id}`, { reason: `unjailed by ${by}` }, fetchImpl)));
    results.forEach((x, i) => { if (!x.ok) skipped.push(plain(restorable[i].name, 30) || 'a role'); });
    await cleared();
    await logged(env, `**Unjailed** · <@${target}> (${rec.name}) · by ${user.auto ? by : `<@${user.id}>`} · ${results.filter((x) => x.ok).length} role${results.filter((x) => x.ok).length === 1 ? '' : 's'} back${skipped.length ? `; not restored: ${skipped.join(', ')}` : ''}`, fetchImpl);
    return { msg: `Unjailed ${rec.name}: ${results.filter((x) => x.ok).length} role${results.filter((x) => x.ok).length === 1 ? '' : 's'} back.${skipped.length ? ` Not restored (check them in Discord): ${skipped.join(', ')}.` : ''}`, released: true };
  } finally { jailing.delete(lock); }
}

// ---- reports from the message watcher ---------------------------------------------------------------------------------------------------------------------
// The watcher (discord-watch/, an always-on service) reads the server's messages and decides locally which ones a moderator should see; it ONLY reports here. This side decides what happens: by default
// every report becomes a notice in the mod-log with buttons (one click to remove and warn, to remove and time out, or to ignore), and nothing is removed without a moderator. With MOD_WATCH_AUTODELETE=1 a report
// that asks for removal AND comes from an allowlisted fixed rule (a posted or requested recovery phrase, a look-alike of our own site) is removed at once, the author told, a strike counted, and the notice carries
// a Wrong call button that takes THAT strike back. The report is not trusted: before anything is removed the message is fetched and must be by the person named, in this server, not a webhook's; the person
// must be checked against Discord's records (a failed check removes nothing); staff and bots are never removed automatically, they get a high-severity notice instead.
// Brakes: a flood cap per minute (urgent reports have their own), at most MOD_WATCH_AUTO_MAX automatic removals in ten minutes (then notices, with one ping), five pings in ten minutes.
// Counters of what was flagged, removed, ignored and called wrong are kept per rule (mod:st:<rule>:<event>), so the rules can be tuned on evidence: GET /mod/stats.
const WATCH_RULES = ['seed-ask', 'seed-posted', 'phish-typosquat', 'phish-link', 'invite-spam', 'mass-mention', 'repeat-spam', 'dm-me-scam', 'shill', 'model'], WATCH_EVENTS = ['flagged', 'removed', 'ignored', 'wrong'];
const AUTO_RULES = new Set(['seed-ask', 'seed-posted', 'phish-typosquat']);   // the only rules whose hits are ever removed without a person
const SEED_WARNING = 'Your message looked like a wallet recovery phrase, so it was removed. If it was real, treat that wallet as compromised: move your funds to a new wallet now, and never share a recovery phrase with anyone, including the moderators.';
const AUTO_WARNING = 'A message you posted in the tacit server was removed because it looked like a scam. If you think this was a mistake, open a ticket from the support channel.';
const bump = async (env, id, event) => { try { const k = `mod:st:${id}:${event}`; await env.REGISTRY_KV.put(k, String((Number(await env.REGISTRY_KV.get(k)) || 0) + 1), { expirationTtl: 120 * 86400 }); } catch {} };
const isGone = (r) => r.status === 404 && r.json?.code === 10008;   // Unknown Message (an unknown CHANNEL is a different thing: a bug in the report)
const watching = new Set();   // reports being handled in this process (a create and an update event for the same message arrive together)

export function parseFlag(b, env) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'body must be an object' };
  if (!snowflake(env.DISCORD_GUILD_ID) || b.guild !== env.DISCORD_GUILD_ID) return { error: 'wrong server' };
  for (const k of ['channel', 'message']) if (typeof b[k] !== 'string' || !snowflake(b[k])) return { error: `${k} must be an id (a string)` };
  if (typeof b.author?.id !== 'string' || !snowflake(b.author.id)) return { error: 'author.id must be an id (a string)' };
  if (!['delete', 'flag'].includes(b.action)) return { error: 'action must be delete or flag' };
  if (!['high', 'normal'].includes(b.severity)) return { error: 'severity must be high or normal' };
  const seen = new Set(), reasons = [];
  for (const r of (Array.isArray(b.reasons) ? b.reasons : []).slice(0, 8)) {
    if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !WATCH_RULES.includes(r.id) || !['rule', 'model'].includes(r.source) || seen.has(r.id)) continue;   // an unknown rule or a repeat is ignored, so the counters cannot grow without bound
    // (the model's own words are shown outside the code block, so a dot is taken out of them: nothing a stranger's message talked it into saying can turn into a link)
    seen.add(r.id); reasons.push({ id: r.id, label: (r.source === 'model' ? plain(r.label, 80).replace(/\./g, ' ').replace(/\s+/g, ' ').trim() : plain(r.label, 80)) || r.id, source: r.source, confidence: Number.isFinite(Number(r.confidence)) ? Math.max(0, Math.min(1, Number(r.confidence))) : null });
  }
  if (!reasons.length) return { error: 'at least one known reason is needed' };
  let snippet = cleanText(b.snippet, 300).replace(/\s*\n+\s*/g, ' ');
  // a recovery phrase is never copied into the log: moderators would hold it, and it would stay in Discord's history
  if (reasons.some((r) => r.id === 'seed-posted')) snippet = `(a recovery phrase, about ${snippet.split(/\s+/).filter(Boolean).length} words: not copied here)`;
  return { flag: { guild: b.guild, channel: b.channel, channelName: plain(b.channelName, 60) || 'channel', message: b.message, author: { id: b.author.id, name: plain(b.author.username, 40) || 'someone' },
    snippet, action: b.action, severity: b.severity, reasons, joinedDays: b.joinedDays != null && Number.isFinite(Number(b.joinedDays)) ? Math.max(0, Math.round(Number(b.joinedDays))) : null } };
}

// The person, as Discord has them (member and roles together; a failed look-up is NOT a pass). -> { gone } | { problem } | { error } | {}
async function checkAuthor(env, guild, authorId, fetchImpl) {
  const [m, all] = await Promise.all([discord(env, 'GET', `/guilds/${guild}/members/${authorId}`, {}, fetchImpl), discord(env, 'GET', `/guilds/${guild}/roles`, {}, fetchImpl)]);
  if (!all.ok || !Array.isArray(all.json)) return { error: why(all) };
  if (m.status === 404) return list(env.MOD_USER_IDS).includes(authorId) ? { problem: 'That person is on the moderation team: use Discord directly for that.' } : { gone: true };   // left the server, or a webhook
  if (!m.ok) return { error: why(m) };
  const problem = await memberProblem(env, guild, m.json, fetchImpl, all.json);
  return problem ? { problem } : {};
}

// -> { status, body }
export async function handleWatchFlag(env, body, fetchImpl = fetch) {
  const { flag, error } = parseFlag(body, env); if (error) return { status: 400, body: { ok: false, error } };
  if (!env.DISCORD_BOT_TOKEN || !snowflake(env.MOD_LOG_CHANNEL_ID)) return { status: 503, body: { ok: false, error: 'the mod-log channel is not set up' } };
  const kv = env.REGISTRY_KV, ruleKey = flag.reasons.map((r) => r.id).sort().join('+');
  const kMsg = `mod:fm:${flag.message}:${ruleKey}`, kAuthor = `mod:fd:${flag.guild}:${flag.author.id}:${ruleKey}`, lock = `${flag.message}:${ruleKey}`;
  if (watching.has(lock) || (await kv.get(kMsg))) return { status: 200, body: { ok: true, handled: 'duplicate' } };   // an edited message, an overlapping event, a retry
  // every reason is a fixed rule (a model verdict anywhere in a report makes it a notice) and at least one is on the short list: a scam that also trips a flag-class rule, a lookalike link with claim wording
  // say, is removed like any other
  const wantsAuto = flag.action === 'delete' && env.MOD_WATCH_AUTODELETE === '1' && flag.reasons.every((r) => r.source === 'rule') && flag.reasons.some((r) => AUTO_RULES.has(r.id));
  const earlier = await kv.get(kAuthor);   // the nonce of the notice made for this person and rule a few minutes ago, if any
  let earlierRec = null; if (earlier) { try { const raw = await kv.get(`mod:f:${earlier}`); if (raw) earlierRec = JSON.parse(raw); } catch {} }
  if (earlier && !wantsAuto) {
    // the same offence again (the same text in another channel): one notice. Its record learns the extra message, so Remove takes them all down.
    try { if (earlierRec) { const rec = earlierRec; if (rec.kind === 'flag' && (rec.extra || []).length < 10) { rec.extra = [...(rec.extra || []), { channel: flag.channel, message: flag.message }]; await kv.put(`mod:f:${earlier}`, JSON.stringify(rec), { expirationTtl: 3 * 86400 }); } } } catch {}
    return { status: 200, body: { ok: true, handled: 'duplicate' } };
  }
  const urgent = flag.severity === 'high' || flag.action === 'delete', minute = Math.floor(Date.now() / 60000), kRate = `mod:fr:${urgent ? 'u' : 'n'}:${minute}`, n = Number(await kv.get(kRate)) || 0;
  if (n >= Math.max(1, Number(urgent ? env.MOD_WATCH_URGENT_PER_MIN : env.MOD_WATCH_PER_MIN) || (urgent ? 120 : 60))) return { status: 429, body: { ok: false, error: 'too many reports this minute' } };   // a flood must not bury the moderators
  await kv.put(kRate, String(n + 1), { expirationTtl: 120 });
  watching.add(lock); await kv.put(kMsg, 'pending', { expirationTtl: 120 });
  try {
    const out = await processFlag(env, flag, { wantsAuto, copyOnly: wantsAuto && earlierRec?.kind === 'auto', ruleKey }, fetchImpl);
    if (out.status === 200) { await kv.put(kMsg, '1', { expirationTtl: 86400 }); if (out.nonce) await kv.put(kAuthor, out.nonce, { expirationTtl: 300 }); } else await kv.delete(kMsg);   // a failure is not remembered, so the watcher's retry is not lost
    return { status: out.status, body: out.body };
  } catch (e) { await kv.delete(kMsg); console.error('watch report failed:', e?.message); return { status: 502, body: { ok: false, error: 'could not handle the report' } }; }
  finally { watching.delete(lock); }
}

async function processFlag(env, flag, { wantsAuto, copyOnly }, fetchImpl) {
  const kv = env.REGISTRY_KV, reviewers = list(env.MOD_USER_IDS), nonce = rand(8);
  const labels = flag.reasons.map((r) => `${r.label}${r.source === 'model' ? ` (model, ${Math.round((r.confidence || 0) * 100)}%)` : ''}`).join('; ');
  const post = (content, components, ping) => discord(env, 'POST', `/channels/${env.MOD_LOG_CHANNEL_ID}/messages`, { body: { content: content.slice(0, 1900), allowed_mentions: ping ? { parse: [], users: reviewers } : { parse: [] }, flags: ping ? 4 : SILENT, components } }, fetchImpl);
  const person = `<@${flag.author.id}> (\`${flag.author.name}\`)`;   // the name in code formatting: a username like "evil.xyz" must not become a link
  let note = '', severity = flag.severity;
  const notice = async () => {   // a flag: a notice with buttons, for a person to decide
    let ping = severity === 'high';
    if (ping) { const k = `mod:fp:${Math.floor(Date.now() / 600000)}`, c = Number(await kv.get(k)) || 0; if (c >= 5) { ping = false; note += ' (ping limit reached: silent)'; } else await kv.put(k, String(c + 1), { expirationTtl: 1200 }); }
    await kv.put(`mod:f:${nonce}`, JSON.stringify({ kind: 'flag', guild: flag.guild, channel: flag.channel, message: flag.message, extra: [], author: flag.author.id, name: flag.author.name, rules: flag.reasons.map((r) => r.id) }), { expirationTtl: 3 * 86400 });
    const btn = (label, id, style = 2) => ({ type: 2, style, label, custom_id: `mod:fl:${id}:${nonce}` });
    const sent = await post(`${ping ? `${reviewers.map((id) => `<@${id}>`).join(' ')} ` : ''}**Flagged** · ${person} in <#${flag.channel}>${flag.joinedDays != null ? ` · joined ${flag.joinedDays} d ago` : ''}\nWhy: ${labels}${flag.action === 'delete' && !wantsAuto ? ' (would be removed automatically: that is switched off, or not allowed for this kind)' : ''}${note}\n\`\`\`\n${flag.snippet}\n\`\`\`\nhttps://discord.com/channels/${flag.guild}/${flag.channel}/${flag.message}`,
      [{ type: 1, components: [btn('Remove and warn', 'rm', 4), btn('Remove + 1 h timeout', 't60'), btn('Remove + 24 h timeout', 't1440'), btn('Ignore', 'ig')] }], ping);
    if (!sent.ok) { await kv.delete(`mod:f:${nonce}`); return { status: 502, body: { ok: false, error: `the notice did not post (${sent.status || 'no answer'})` } }; }
    for (const r of flag.reasons) await bump(env, r.id, 'flagged');
    return { status: 200, nonce, body: { ok: true, handled: 'flagged' } };
  };
  if (!wantsAuto) return notice();
  // the brake: a rule that misfires must not remove, warn and strike people at the rate a flood arrives
  const kAuto = `mod:fa:${Math.floor(Date.now() / 600000)}`, nAuto = Number(await kv.get(kAuto)) || 0, autoMax = Math.max(1, Number(env.MOD_WATCH_AUTO_MAX) || 20);
  if (nAuto >= autoMax) {   // the first notice after the brake goes on pings the reviewers; the rest in that ten minutes are silent
    const kb = `mod:fb:${Math.floor(Date.now() / 600000)}`, first = !(await kv.get(kb)); if (first) await kv.put(kb, '1', { expirationTtl: 1200 });
    note += ` (automatic removal paused: ${nAuto} in ten minutes: check the rules)`; severity = first ? 'high' : 'normal'; return notice();
  }
  const who = await checkAuthor(env, flag.guild, flag.author.id, fetchImpl);
  if (who.error) return { status: 502, body: { ok: false, error: `could not check the author (${who.error})` } };
  if (who.problem) { note += ' (by a moderator or a bot: not removed automatically)'; severity = 'high'; return notice(); }
  // the report must describe the message that is really there: in this server, by this person, not a webhook's
  const [msg, chan] = await Promise.all([discord(env, 'GET', `/channels/${flag.channel}/messages/${flag.message}`, {}, fetchImpl), discord(env, 'GET', `/channels/${flag.channel}`, {}, fetchImpl)]);
  let gone = isGone(msg);
  if (!gone) {
    if (!msg.ok || !chan.ok) return retriable(msg.ok ? chan : msg) ? { status: 502, body: { ok: false, error: 'could not read the message' } } : (note += ' (the message or channel could not be read: not removed automatically)', notice());
    if (msg.json.author?.id !== flag.author.id || msg.json.webhook_id || chan.json.guild_id !== flag.guild) { note += ' (the report did not match the message: not removed)'; return notice(); }
  }
  if (!gone) {
    const del = await discord(env, 'DELETE', `/channels/${flag.channel}/messages/${flag.message}`, { reason: `automatic: ${plain(labels, 120)}` }, fetchImpl);
    if (isGone(del)) gone = true;
    else if (!del.ok) { if (retriable(del)) return { status: 502, body: { ok: false, error: `Discord answered ${del.status}` } }; note += ` (Discord refused to remove it: ${why(del)})`; severity = 'high'; return notice(); }
  }
  await kv.put(kAuto, String(nAuto + 1), { expirationTtl: 1200 });
  if (copyOnly) { for (const r of flag.reasons) await bump(env, r.id, 'removed'); return { status: 200, body: { ok: true, handled: 'removed' } }; }   // another copy of what was just removed: taken down, but no second DM, strike or log
  let told = false;
  if (!gone) { const dm = await discord(env, 'POST', '/users/@me/channels', { body: { recipient_id: flag.author.id } }, fetchImpl); if (dm.ok && dm.json.id) told = (await discord(env, 'POST', `/channels/${dm.json.id}/messages`, { body: { content: flag.reasons.some((r) => r.id === 'seed-posted') ? SEED_WARNING : AUTO_WARNING, allowed_mentions: { parse: [] } } }, fetchImpl)).ok; }
  // (a person whose own recovery phrase was removed is the victim, not the offender: no strike)
  const victim = flag.reasons.every((r) => r.id === 'seed-posted');
  const strike = gone || victim ? null : await strikeAndMaybeReview(env, flag.guild, flag.author.id, flag.author.name, 'an automatically removed message', fetchImpl);
  for (const r of flag.reasons) await bump(env, r.id, 'removed');
  await kv.put(`mod:f:${nonce}`, JSON.stringify({ kind: 'auto', guild: flag.guild, author: flag.author.id, name: flag.author.name, rules: flag.reasons.map((r) => r.id), strikeAt: strike?.at || null }), { expirationTtl: 3 * 86400 });
  const sent = await post(`**Removed automatically** · ${person} in <#${flag.channel}>${strike ? strikeLog(strike) : ''}${gone ? ' · it was already gone' : told ? '' : ' · could not DM them'}\nWhy: ${labels}\n\`\`\`\n${flag.snippet}\n\`\`\``,
    [{ type: 1, components: [{ type: 2, style: 2, label: 'Wrong call', custom_id: `mod:wc:${nonce}` }] }], false);
  if (!sent.ok) console.error('automatic removal logged nothing:', sent.status);
  return { status: 200, nonce, body: { ok: true, handled: 'removed' } };
}

// -> { counts: { rule: { flagged, removed, ignored, wrong } }, autodelete, stray: { mode, counts } }
export async function watchStats(env) {
  const counts = {};
  for (const id of WATCH_RULES) { counts[id] = {}; for (const e of WATCH_EVENTS) counts[id][e] = Number(await env.REGISTRY_KV.get(`mod:st:${id}:${e}`)) || 0; }
  const stray = { mode: bugwarnMode(env), counts: {} };
  for (const e of BW_EVENTS) stray.counts[e] = Number(await env.REGISTRY_KV.get(`mod:st:stray:${e}`)) || 0;
  return { counts, autodelete: env.MOD_WATCH_AUTODELETE === '1', stray };
}

// ---- a bug report in a chat channel ("a stray") -----------------------------------------------------------------------------------------------------------
// The watcher (discord-watch/bugspot.mjs) hands over a NEW message in one of the chat channels that reads like a bug report (the bugs channel is where the maintainers look). This is forward-looking only: a
// report about a message older than BUGWARN_MAX_AGE_MINUTES (default 60; read from the message's own id) is ignored, so nothing that was said before can ever count, and the count of a person starts empty.
// BUGWARN_MODE: off (the default: nothing is kept, nothing is posted) | shadow (it is counted, and the moderators' log gets a silent "Would warn" note: nothing is sent to the person) | on (the ladder below is real).
// A strike is counted when the last one is at least BUGWARN_GAP_MINUTES old (default 60: a burst of messages is one strike, and a person can read the reminder before the next can land); strikes expire after 30
// days. The count is kept per mode (mod:bw:<mode>:<guild>:<user>), so what was counted in shadow never carries over to a live mode. Staff are never counted. Brakes: BUGWARN_PER_MIN (default 30) reports a
// minute; at most 20 notes in ten minutes (the rest are counted, not posted).
// The ladder (on): strike 1 and 2 are a friendly reminder, told privately (a DM; with DMs closed, a private channel that only the person, the bot and BUGWARN_NOTICE_USER_IDS can read, which is MOD_USER_IDS
// unless set: never the moderator role; it is deleted after BUGWARN_NOTICE_DAYS, default 7, and BUGWARN_NOTICE_CATEGORY_ID, else TICKET_CATEGORY_ID, says where it goes); at BUGWARN_STRIKES (default 3) the
// person is jailed for BUGWARN_JAIL_HOURS (default 24; 0 = until a moderator lets them out) and the count starts again. The timer is the cron tick (bugwarnTick): it lets the person out when the time is up, and
// it does so whatever the mode is now. Before anything is sent or done the person is looked up on Discord (a failed look-up is no pass): staff, bots and people who have left get nothing. Every reminder has a
// "Wrong call" button on its note that takes that strike back.
const BW_MS = 30 * 86400000, BW_EVENTS = ['hit', 'struck', 'same', 'staff', 'old', 'busy', 'warned', 'jailed', 'unreached', 'wrong'];
const bugwarnMode = (env) => { const m = String(env.BUGWARN_MODE ?? '').trim().toLowerCase(); return m === 'shadow' || m === 'on' ? m : 'off'; };
const bwNumber = (v, d, lo, hi) => { const n = v === '' || v == null ? NaN : Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
const snowflakeMs = (id) => Number((BigInt(id) >> 22n) + 1420070400000n);   // when Discord made this id (a message's id says when it was written)
const straying = new Set();   // one message, and one person, at a time in this process
const bwJailHours = (env) => bwNumber(env.BUGWARN_JAIL_HOURS, 24, 0, 720);
const bwReaders = (env) => { const l = list(env.BUGWARN_NOTICE_USER_IDS).filter(snowflake); return l.length ? l : list(env.MOD_USER_IDS).filter(snowflake); };
const hoursWord = (h) => `${h} hour${h === 1 ? '' : 's'}`;

export function parseStray(b, env) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'body must be an object' };
  if (!snowflake(env.DISCORD_GUILD_ID) || b.guild !== env.DISCORD_GUILD_ID) return { error: 'wrong server' };
  for (const k of ['channel', 'message']) if (typeof b[k] !== 'string' || !snowflake(b[k])) return { error: `${k} must be an id (a string)` };
  if (typeof b.author?.id !== 'string' || !snowflake(b.author.id)) return { error: 'author.id must be an id (a string)' };
  const matched = (Array.isArray(b.matched) ? b.matched : []).slice(0, 3).map((x) => plain(x, 40)).filter(Boolean);
  const roles = (Array.isArray(b.author.roles) ? b.author.roles : []).slice(0, 60).map(String).filter(snowflake);
  return { stray: { guild: b.guild, channel: b.channel, channelName: plain(b.channelName, 60) || 'channel', message: b.message, author: { id: b.author.id, name: plain(b.author.username, 40) || 'someone', roles },
    snippet: cleanText(b.snippet, 300).replace(/\s*\n+\s*/g, ' '), matched, joinedDays: b.joinedDays != null && Number.isFinite(Number(b.joinedDays)) ? Math.max(0, Math.round(Number(b.joinedDays))) : null } };
}
async function bwTimes(env, mode, guild, user, now) {
  try { return JSON.parse((await env.REGISTRY_KV.get(`mod:bw:${mode}:${guild}:${user}`)) || '[]').filter((t) => Number.isFinite(t) && now - t < BW_MS); } catch { return []; }
}

// What the person is told (plain words: it is the one place the rule is explained to them).
function bwText(env, kind, { channel, count, limit, hours }) {
  const bugs = snowflake(env.BUGS_CHANNEL_ID) ? `<#${env.BUGS_CHANNEL_ID}>` : 'the bugs channel', pause = snowflake(env.MOD_QUARANTINE_CHANNEL_ID) ? `<#${env.MOD_QUARANTINE_CHANNEL_ID}>` : 'the pause channel';
  const length = hours > 0 ? `for ${hoursWord(hours)}` : 'until a moderator lets you back in';
  if (kind === 'warn') return `Thanks for flagging a problem. Your message in <#${channel}> looks like a bug report, and the best place for those is ${bugs}: the team reads every post there, and a fix can be started from it. Please post it there too. This is a friendly reminder (${count} of ${limit}), not a punishment.${count === limit - 1 ? ` One more bug report outside ${bugs} pauses your access to the rest of the server ${length}.` : ''}`;
  if (kind === 'jail') return `That is ${limit} bug reports outside ${bugs}, so your access to the rest of the server is paused ${length}${hours > 0 ? '; it comes back by itself' : ''}. You can still read ${pause}, and a moderator can let you out earlier. Next time, ${bugs} is the place for a bug report.`;
  return 'Your pause is over and your roles are back. Thanks for being part of the community.';
}
let botIdCache = null;
async function botUserId(env, fetchImpl) {
  if (botIdCache) return botIdCache;
  const me = await discord(env, 'GET', '/users/@me', {}, fetchImpl);
  return me.ok && snowflake(me.json.id) ? (botIdCache = String(me.json.id)) : null;
}

// Tells a person something in private. A DM first; when that cannot be sent (their DMs are closed), a private channel that only they, the bot and BUGWARN_NOTICE_USER_IDS can read (one per person: a second
// notice goes into the first). -> { how: 'dm' | 'channel' | 'none', channel? }
async function tellMember(env, { guild, user, name, text }, fetchImpl) {
  const dm = await discord(env, 'POST', '/users/@me/channels', { body: { recipient_id: user } }, fetchImpl);
  if (dm.ok && dm.json.id && (await discord(env, 'POST', `/channels/${dm.json.id}/messages`, { body: { content: text, allowed_mentions: { parse: [] } } }, fetchImpl)).ok) return { how: 'dm' };
  return noticeChannel(env, { guild, user, name, text }, fetchImpl);
}
async function noticeChannel(env, { guild, user, name, text }, fetchImpl) {
  const kv = env.REGISTRY_KV, kUser = `mod:bwu:${guild}:${user}`, days = bwNumber(env.BUGWARN_NOTICE_DAYS, 7, 1, 60);
  const say = async (id) => (await discord(env, 'POST', `/channels/${id}/messages`, { body: { content: `<@${user}> ${text}`.slice(0, 1900), allowed_mentions: { parse: [], users: [user] } } }, fetchImpl)).ok;
  const prev = await kv.get(kUser);
  if (prev) {
    const c = await discord(env, 'GET', `/channels/${prev}`, {}, fetchImpl);
    if (c.ok) return (await say(prev)) ? { how: 'channel', channel: prev } : { how: 'none', channel: prev };
    if (c.status !== 404) return { how: 'none' };
    await kv.delete(kUser); await kv.delete(`mod:bwc:${prev}`);   // it was deleted by hand
  }
  const cap = bwNumber(env.BUGWARN_NOTICE_MAX_OPEN, 30, 1, 200);
  if (((await kv.list({ prefix: 'mod:bwc:', limit: cap })).keys || []).length >= cap) return { how: 'none' };
  const bot = await botUserId(env, fetchImpl); if (!bot) return { how: 'none' };
  const readers = bwReaders(env).filter((id) => id !== user && id !== bot), basic = P.VIEW | P.SEND | P.READ, full = basic | P.ATTACH | P.EMBED, parent = env.BUGWARN_NOTICE_CATEGORY_ID || env.TICKET_CATEGORY_ID;
  const slug = plain(name, 20).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'member', b = new Uint8Array(2); crypto.getRandomValues(b);
  const channelName = `note-${slug}-${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  // everybody is shut out (the @everyone overwrite takes the view away from every role at once); then exactly these are let in: the person, the readers, the bot. The moderator role is not one of them.
  const make = (userAllow, botAllow, category) => ({ name: channelName, type: 0, topic: `A private note for ${name} (${user})`, ...(snowflake(category) ? { parent_id: category } : {}),
    permission_overwrites: [{ id: guild, type: 0, allow: '0', deny: String(P.VIEW) }, { id: user, type: 1, allow: String(userAllow), deny: '0' }, ...readers.map((id) => ({ id, type: 1, allow: String(basic), deny: '0' })), { id: bot, type: 1, allow: String(botAllow), deny: '0' }] });
  const post = (body) => discord(env, 'POST', `/guilds/${guild}/channels`, { body, reason: 'a private note for a member' }, fetchImpl);
  // (the bot may only hand out what it holds itself: if the full set is refused (403) the plain one still works; a category that is full answers 400: it is then made outside it)
  let ch = await post(make(full, basic | P.MANAGE_CHANNELS, parent));
  if (!ch.ok && ch.status === 403) ch = await post(make(basic, basic, parent));
  if (!ch.ok && ch.status === 400 && snowflake(parent)) ch = await post(make(full, basic | P.MANAGE_CHANNELS, ''));
  if (!ch.ok || !ch.json.id) return { how: 'none' };
  const id = String(ch.json.id), ttl = days * 86400 + 2 * 86400;
  await kv.put(`mod:bwc:${id}`, JSON.stringify({ user, guild, at: Date.now() }), { expirationTtl: ttl }); await kv.put(kUser, id, { expirationTtl: ttl });
  return (await say(id)) ? { how: 'channel', channel: id } : { how: 'none', channel: id };   // (a channel that got no words stays: the cleanup removes it with the others)
}
const howTold = (t) => (t.how === 'dm' ? 'told by DM' : t.how === 'channel' ? `told in a private channel (<#${t.channel}>)` : 'could not be told (DMs closed, and no private channel could be made)');
// A silent note in the mod-log, with buttons when given. -> 'sent' | 'failed' | 'unset' | 'slow'
const modLogWith = (env, text, components, fetchImpl) => raced((async () => {
  if (!snowflake(env.MOD_LOG_CHANNEL_ID)) return 'unset';
  const r = await discord(env, 'POST', `/channels/${env.MOD_LOG_CHANNEL_ID}/messages`, { body: { content: String(text).slice(0, 1900), allowed_mentions: { parse: [] }, flags: SILENT, ...(components ? { components } : {}) } }, fetchImpl);
  return r.ok ? 'sent' : 'failed';
})());

// -> { status, body }
export async function handleStray(env, body, fetchImpl = fetch, now = Date.now()) {
  const { stray, error } = parseStray(body, env); if (error) return { status: 400, body: { ok: false, error } };
  const mode = bugwarnMode(env), kv = env.REGISTRY_KV;
  if (mode === 'off') return { status: 200, body: { ok: true, handled: 'off' } };
  const done = (handled, extra = {}) => ({ status: 200, body: { ok: true, handled, ...extra } });
  // forward-looking: only what was written just now (a message from the future is not believable either)
  const age = now - snowflakeMs(stray.message), maxAge = bwNumber(env.BUGWARN_MAX_AGE_MINUTES, 60, 1, 1440) * 60000;
  if (age > maxAge || age < -300000) { await bump(env, 'stray', 'old'); return done('old'); }
  if (list(env.MOD_USER_IDS).includes(stray.author.id) || stray.author.roles.some((r) => list(env.MOD_ROLE_IDS).includes(r))) { await bump(env, 'stray', 'staff'); return done('staff'); }
  if (!env.DISCORD_BOT_TOKEN || !snowflake(env.MOD_LOG_CHANNEL_ID)) return { status: 503, body: { ok: false, error: 'the mod-log channel is not set up' } };
  const lockMsg = `m:${stray.message}`, lockUser = `u:${stray.guild}:${stray.author.id}`, kMsg = `mod:bm:${stray.message}`;
  if (straying.has(lockMsg) || (await kv.get(kMsg))) return done('duplicate');
  if (straying.has(lockUser)) { await bump(env, 'stray', 'busy'); return done('busy'); }   // another report from the same person is being counted: it is the same burst
  const minute = Math.floor(now / 60000), kRate = `mod:bwr:${minute}`, n = Number(await kv.get(kRate)) || 0;
  if (n >= bwNumber(env.BUGWARN_PER_MIN, 30, 1, 600)) return { status: 429, body: { ok: false, error: 'too many reports this minute' } };
  await kv.put(kRate, String(n + 1), { expirationTtl: 120 });
  straying.add(lockMsg); straying.add(lockUser); await kv.put(kMsg, 'pending', { expirationTtl: 120 });
  const remembered = () => kv.put(kMsg, '1', { expirationTtl: 2 * 86400 });
  try {
    // live: the person as Discord has them, before anything is counted or sent (a failed look-up is no pass: the answer is 502 and the watcher tries again)
    if (mode === 'on') {
      const who = await checkAuthor(env, stray.guild, stray.author.id, fetchImpl);
      if (who.error) throw new Error(`could not check the person (${who.error})`);
      if (who.gone || who.problem) { await bump(env, 'stray', 'staff'); await remembered(); return done(who.gone ? 'gone' : 'staff'); }
      const msg = await discord(env, 'GET', `/channels/${stray.channel}/messages/${stray.message}`, {}, fetchImpl);
      if (!msg.ok && retriable(msg)) throw new Error('could not read the message');
      if (!msg.ok || msg.json?.author?.id !== stray.author.id) { await remembered(); return done('gone'); }
    }
    const gap = bwNumber(env.BUGWARN_GAP_MINUTES, 60, 1, 1440) * 60000, limit = bwNumber(env.BUGWARN_STRIKES, 3, 1, 10), key = `mod:bw:${mode}:${stray.guild}:${stray.author.id}`;
    const times = await bwTimes(env, mode, stray.guild, stray.author.id, now), same = times.length > 0 && now - times[times.length - 1] < gap;
    await bump(env, 'stray', 'hit');
    if (same) { await bump(env, 'stray', 'same'); await remembered(); return done('same-burst', { strike: times.length }); }
    const next = [...times, now].slice(-20), count = next.length, ends = count >= limit;
    if (ends) await kv.delete(key); else await kv.put(key, JSON.stringify(next), { expirationTtl: 31 * 86400 });   // (the ladder ends in a jail: after it the count starts again)
    await bump(env, 'stray', 'struck');
    if (mode === 'on') { const out = await strayAct(env, { stray, count, limit, ends, at: now }, fetchImpl); await remembered(); return done(out.handled, { strike: count, ...(out.how ? { how: out.how } : {}) }); }
    // the note: silent, nothing in it can ping, the person's own words in a code block, their name in code formatting
    const kNote = `mod:bwn:${Math.floor(now / 600000)}`, notes = Number(await kv.get(kNote)) || 0; let posted = 'capped';
    if (notes < 20) {
      await kv.put(kNote, String(notes + 1), { expirationTtl: 1200 });
      const words = stray.matched.map((w) => `\`${w}\``).join(' ');
      posted = await logged(env, `**Would warn** · <@${stray.author.id}> (\`${stray.author.name}\`) in <#${stray.channel}> · strike ${count} of ${limit}${stray.joinedDays != null ? ` · joined ${stray.joinedDays} d ago` : ''}\nShadow mode: ${ends ? 'the ladder would end in a jail here' : 'a friendly reminder would be sent'}, and nothing was sent to them. Looks like a bug report${words ? ` (${words})` : ''}.\n\`\`\`\n${stray.snippet}\n\`\`\`\nhttps://discord.com/channels/${stray.guild}/${stray.channel}/${stray.message}`, fetchImpl);
    }
    await remembered();
    return done('shadow', { strike: count, ...(posted === 'failed' ? { note: 'failed' } : {}) });
  } catch (e) { await kv.delete(kMsg); console.error('stray report failed:', e?.message); return { status: 502, body: { ok: false, error: 'could not handle the report' } }; }
  finally { straying.delete(lockMsg); straying.delete(lockUser); }
}

// The live ladder, after the strike is counted: a reminder (strike below the limit) or a jail (the limit). Each is noted in the mod-log. -> { handled, how? }
async function strayAct(env, { stray, count, limit, ends, at }, fetchImpl) {
  const kv = env.REGISTRY_KV, { guild, channel } = stray, user = stray.author.id, name = stray.author.name, hours = bwJailHours(env);
  const person = `<@${user}> (\`${name}\`)`, words = stray.matched.map((w) => `\`${w}\``).join(' '), quote = `\`\`\`\n${stray.snippet}\n\`\`\`\nhttps://discord.com/channels/${guild}/${channel}/${stray.message}`;
  const seen = `Looks like a bug report${words ? ` (${words})` : ''}.`;
  if (!ends) {
    const told = await tellMember(env, { guild, user, name, text: bwText(env, 'warn', { channel, count, limit, hours }) }, fetchImpl);
    const nonce = rand(8);
    await kv.put(`mod:bwx:${nonce}`, JSON.stringify({ guild, user, name, at }), { expirationTtl: 7 * 86400 });
    await modLogWith(env, `**Reminder** · ${person} in <#${channel}> · strike ${count} of ${limit} · ${howTold(told)}\n${seen}\n${quote}`, [{ type: 1, components: [{ type: 2, style: 2, label: 'Wrong call', custom_id: `mod:bx:${nonce}` }] }], fetchImpl);
    await bump(env, 'stray', told.how === 'none' ? 'unreached' : 'warned');
    return { handled: told.how === 'none' ? 'unreached' : 'warned', how: told.how };
  }
  if (await kv.get(`mod:q:${guild}:${user}`)) { await modLogWith(env, `**Third strike** · ${person} in <#${channel}> · already jailed: nothing more was done\n${seen}\n${quote}`, null, fetchImpl); return { handled: 'jailed' }; }
  const notice = `<@${user}> ${bwText(env, 'jail', { channel, count, limit, hours })}`;
  const jail = await jailMember(env, { guild, target: user, name, reason: `${limit} bug reports outside the bugs channel`, by: null, auto: 'the bug-report rule', hours, notice }, fetchImpl);
  if (!jail.ok) {
    await notifyReviewers(env, { target: user, name, guild, reason: `${limit} bug reports outside the bugs channel`, text: `**Third bug report outside the bugs channel** · ${person}: the jail did not happen (${jail.msg})\n${seen}\n${quote}`, buttons: [{ id: 'rk', style: 4, label: 'Review kick' }] }, fetchImpl);
    return { handled: 'jail-failed' };
  }
  const told = await tellMember(env, { guild, user, name, text: bwText(env, 'jail', { channel, count, limit, hours }) }, fetchImpl);
  await modLogWith(env, `**Third strike** · ${person} in <#${channel}> · jailed ${hours > 0 ? `for ${hoursWord(hours)}` : 'until a moderator lets them out'} · ${howTold(told)}\n${seen}\n${quote}`, null, fetchImpl);
  await bump(env, 'stray', 'jailed');
  return { handled: 'jailed', how: told.how };
}

// ---- what runs on the cron tick: the timer of a jail, and the clean-up of the private notes. Both run whatever the mode is now (a person put in jail is always let out; a note is always cleared).
async function releaseDue(env, fetchImpl, now) {
  const kv = env.REGISTRY_KV;
  for (const k of (await kv.list({ prefix: 'mod:qd:', limit: 100 })).keys || []) {
    const [, , guild, target] = k.name.split(':'), due = Number(await kv.get(k.name));
    if (!snowflake(guild) || !snowflake(target) || !Number.isFinite(due)) { await kv.delete(k.name); continue; }
    if (due > now) continue;
    const r = await releaseMember(env, guild, target, { id: 'timer', username: 'timer', auto: 'the timer (time served)' }, fetchImpl);
    // (releaseMember clears the timer with the record, whether it let them out, found nobody to let out, or found they had left; when Discord says no the timer stays and the next tick tries again)
    if (r.released) {   // a DM only: the person is not bothered with a channel for good news
      const dm = await discord(env, 'POST', '/users/@me/channels', { body: { recipient_id: target } }, fetchImpl);
      if (dm.ok && dm.json.id) await discord(env, 'POST', `/channels/${dm.json.id}/messages`, { body: { content: bwText(env, 'released', {}), allowed_mentions: { parse: [] } } }, fetchImpl);
    }
  }
}
async function cleanNotices(env, fetchImpl, now) {
  const kv = env.REGISTRY_KV, keep = bwNumber(env.BUGWARN_NOTICE_DAYS, 7, 1, 60) * 86400000;
  for (const k of (await kv.list({ prefix: 'mod:bwc:', limit: 100 })).keys || []) {
    let rec = null; try { rec = JSON.parse(await kv.get(k.name)); } catch { rec = null; }
    if (rec && now - Number(rec.at) < keep) continue;
    const id = k.name.slice('mod:bwc:'.length), d = await discord(env, 'DELETE', `/channels/${id}`, { reason: 'a private note, after its days' }, fetchImpl);
    if (!d.ok && d.status !== 404) continue;   // try again next time
    await kv.delete(k.name);
    if (rec && (await kv.get(`mod:bwu:${rec.guild}:${rec.user}`)) === id) await kv.delete(`mod:bwu:${rec.guild}:${rec.user}`);
  }
}
// -> nothing; never throws. The API's cron calls it every few minutes.
export async function bugwarnTick(env, fetchImpl = fetch, now = Date.now()) {
  if (!env.DISCORD_BOT_TOKEN || !env.REGISTRY_KV?.list) return;
  for (const step of [releaseDue, cleanNotices]) { try { await step(env, fetchImpl, now); } catch (e) { console.error('bugwarn tick:', e?.message); } }
}

const resolved = (interaction, line) => update(`${String(interaction.message?.content || '').slice(0, 1780)}\n_${line}_`);
// The buttons on a flag notice: Remove and warn / Remove + timeout delete the message and any copies reported with it (already gone is fine), tell the author, count a strike and (for the timeouts) mute them;
// Ignore only records that the flag was not an issue. The message must still be by the person the notice names.
async function flagButton(env, interaction, verb, nonce, fetchImpl) {
  const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
  const key = `mod:f:${nonce}`, raw = await env.REGISTRY_KV.get(key); if (!raw) return update(`${String(interaction.message?.content || '').slice(0, 1780)}\n_That flag has expired._`);
  const rec = JSON.parse(raw), user = who.user;
  if (rec.kind !== 'flag' || interaction.guild_id !== rec.guild) return reply('That flag is not for this server.');
  if (verb === 'ig') { await env.REGISTRY_KV.delete(key); for (const r of rec.rules) await bump(env, r, 'ignored'); return resolved(interaction, `Ignored by ${nameOf(user)}.`); }
  if (kickLocks.has(`fl:${nonce}`)) return reply('That is already being handled.');
  kickLocks.add(`fl:${nonce}`);
  try {
    if (!(await underHourlyCap(env, user.id))) return reply('You have used this hour\'s allowance of moderation actions here. Wait, or do it in Discord directly.');
    const all = [{ channel: rec.channel, message: rec.message }, ...(rec.extra || [])];
    const [who2, first] = await Promise.all([checkAuthor(env, rec.guild, rec.author, fetchImpl), discord(env, 'GET', `/channels/${rec.channel}/messages/${rec.message}`, {}, fetchImpl)]);
    if (who2.error) return reply(`Not done. I could not check the person (${who2.error}). Try again.`);   // a failed check is not a pass
    if (who2.problem) { await env.REGISTRY_KV.delete(key); return resolved(interaction, `Not done: ${who2.problem}`); }
    if (first.ok && first.json.author?.id !== rec.author) return reply('Not done: that message is not by the person the notice names (the report did not match). Remove it in Discord if it should go.');
    const dels = await Promise.all(all.map((x) => discord(env, 'DELETE', `/channels/${x.channel}/messages/${x.message}`, { reason: `${actor(user)}: removed from a flag` }, fetchImpl)));
    const bad = dels.find((d) => !d.ok && !isGone(d)); if (bad) return reply(`Not done. ${why(bad)}`);   // the flag stays, so the moderator can press again
    const removed = dels.filter((d) => d.ok).length, gone = removed === 0;
    const [told, strike, timed] = await Promise.all([
      gone ? false : (async () => { const dm = await discord(env, 'POST', '/users/@me/channels', { body: { recipient_id: rec.author } }, fetchImpl); return dm.ok && dm.json.id ? (await discord(env, 'POST', `/channels/${dm.json.id}/messages`, { body: { content: WARNING, allowed_mentions: { parse: [] } } }, fetchImpl)).ok : false; })(),
      gone ? null : strikeAndMaybeReview(env, rec.guild, rec.author, rec.name, 'a removed message', fetchImpl),
      verb === 'rm' || who2.gone ? '' : (async () => { const mins = verb === 't60' ? 60 : 1440, t = await discord(env, 'PATCH', `/guilds/${rec.guild}/members/${rec.author}`, { body: { communication_disabled_until: new Date(Date.now() + mins * 60000).toISOString() }, reason: `${actor(user)}: after a flagged message` }, fetchImpl); return t.ok ? `, timed out ${mins === 60 ? '1 hour' : '24 hours'}` : ` (the timeout failed: ${why(t)})`; })(),
    ]);
    await env.REGISTRY_KV.delete(key); for (const r of rec.rules) await bump(env, r, 'removed');
    return resolved(interaction, `Handled by ${nameOf(user)}: ${gone ? 'the message was already gone' : `${removed > 1 ? `${removed} messages removed` : 'removed'} and ${told ? 'the author warned' : 'the author could not be messaged'}`}${timed}.${strike ? strikeNote(strike, env) : ''}`);
  } finally { kickLocks.delete(`fl:${nonce}`); }
}
// "Wrong call" under an automatic removal: takes back exactly the strike that removal counted (not an earlier or later one), once, and the rule's wrong-call counter goes up.
async function wrongCall(env, interaction, nonce) {
  const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
  if (kickLocks.has(`wc:${nonce}`)) return reply('That is already being handled.');
  kickLocks.add(`wc:${nonce}`);
  try {
    const key = `mod:f:${nonce}`, raw = await env.REGISTRY_KV.get(key); if (!raw) return update(`${String(interaction.message?.content || '').slice(0, 1780)}\n_That has expired._`);
    const rec = JSON.parse(raw); if (rec.kind !== 'auto' || interaction.guild_id !== rec.guild) return reply('That is not for this server.');
    await env.REGISTRY_KV.delete(key);
    const times = await strikesOf(env, rec.guild, rec.author), left = rec.strikeAt ? times.filter((t) => t !== rec.strikeAt) : times;
    const tookBack = rec.strikeAt && left.length !== times.length;
    if (tookBack) { if (left.length) await env.REGISTRY_KV.put(strikeKey(rec.guild, rec.author), JSON.stringify(left), { expirationTtl: 31 * 86400 }); else await env.REGISTRY_KV.delete(strikeKey(rec.guild, rec.author)); }
    for (const r of rec.rules) await bump(env, r, 'wrong');
    return resolved(interaction, `Marked a wrong call by ${nameOf(who.user)}: ${tookBack ? 'the strike it counted was taken back' : 'it counted no strike (or it had already aged out), so nothing was taken back'}. The message cannot be restored.`);
  } finally { kickLocks.delete(`wc:${nonce}`); }
}

// "Wrong call" under a reminder (a bug-report strike in the live mode): takes back exactly the strike that reminder counted, once. The reminder itself cannot be unsent.
async function strayWrongCall(env, interaction, nonce) {
  const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
  if (kickLocks.has(`bx:${nonce}`)) return reply('That is already being handled.');
  kickLocks.add(`bx:${nonce}`);
  try {
    const key = `mod:bwx:${nonce}`, raw = await env.REGISTRY_KV.get(key); if (!raw) return update(`${String(interaction.message?.content || '').slice(0, 1780)}\n_That has expired._`);
    const rec = JSON.parse(raw); if (interaction.guild_id !== rec.guild) return reply('That is not for this server.');
    await env.REGISTRY_KV.delete(key);
    const times = await bwTimes(env, 'on', rec.guild, rec.user, Date.now()), left = times.filter((t) => t !== rec.at), tookBack = left.length !== times.length;
    if (tookBack) { if (left.length) await env.REGISTRY_KV.put(`mod:bw:on:${rec.guild}:${rec.user}`, JSON.stringify(left), { expirationTtl: 31 * 86400 }); else await env.REGISTRY_KV.delete(`mod:bw:on:${rec.guild}:${rec.user}`); }
    await bump(env, 'stray', 'wrong');
    return resolved(interaction, `Marked a wrong call by ${nameOf(who.user)}: ${tookBack ? 'the strike it counted was taken back' : 'it had aged out or been cleared already, so nothing was taken back'}. The reminder cannot be unsent.`);
  } finally { kickLocks.delete(`bx:${nonce}`); }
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
    if ((m = id.match(/^mod:to:(60|1440|10080|no):([0-9a-f]{16})$/))) return await timeoutChoice(env, interaction, m[1], m[2], fetchImpl);
    if ((m = id.match(/^mod:(rk|rel):([0-9a-f]{16})$/))) return await reviewButton(env, interaction, m[1], m[2], fetchImpl);
    if ((m = id.match(/^mod:fl:(rm|t60|t1440|ig):([0-9a-f]{16})$/))) return await flagButton(env, interaction, m[1], m[2], fetchImpl);
    if ((m = id.match(/^mod:wc:([0-9a-f]{16})$/))) return await wrongCall(env, interaction, m[1]);
    if ((m = id.match(/^mod:bx:([0-9a-f]{16})$/))) return await strayWrongCall(env, interaction, m[1]);
    return reply('Unknown action.');
  } catch (e) { console.error('moderation component failed:', e?.message); return reply('Something went wrong. Check the server before trying again.'); }
}

// The timeout offered after a removal: same moderator, and the person is looked at again as Discord has them now.
async function timeoutChoice(env, interaction, choice, nonce, fetchImpl) {
  const key = `mod:t:${nonce}`, raw = await env.REGISTRY_KV.get(key); if (!raw) return update('That choice has expired. Use /timeout (within ten minutes of the removal it is still the same strike).');
  const rec = JSON.parse(raw), user = userOf(interaction);
  if (String(user.id) !== rec.mod) return reply('Only the moderator who removed the message can choose.');
  const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
  if (interaction.guild_id !== rec.guild) return reply('That request belongs to another server.');
  if (choice === 'no') { await env.REGISTRY_KV.delete(key); return update('Left it at the removal and the warning.'); }
  if (!(await underHourlyCap(env, user.id))) return reply('You have used this hour\'s allowance of moderation actions here. Wait, or do it in Discord directly.');
  const now = await discord(env, 'GET', `/guilds/${rec.guild}/members/${rec.target}`, {}, fetchImpl);
  if (now.status === 404) { await env.REGISTRY_KV.delete(key); return update(`${rec.name} is not in the server any more.`); }
  if (now.ok) { const bad = await memberProblem(env, rec.guild, now.json, fetchImpl); if (bad) { await env.REGISTRY_KV.delete(key); return update(`Not done. ${bad}`); } }
  const mins = Number(choice), label = mins === 60 ? '1 hour' : mins === 1440 ? '24 hours' : '7 days';
  const r = await discord(env, 'PATCH', `/guilds/${rec.guild}/members/${rec.target}`, { body: { communication_disabled_until: new Date(Date.now() + mins * 60000).toISOString() }, reason: `${actor(user)}: after a removed message` }, fetchImpl);
  if (!r.ok && retriable(r)) return update(`Not done. ${why(r)} Press the button again to retry.`, { components: interaction.message?.components || [] });
  await env.REGISTRY_KV.delete(key);
  if (!r.ok) return update(`Not done. ${why(r)}`);
  const state = await logged(env, `**Timeout** · <@${rec.target}> (${rec.name}) for ${label} · by <@${user.id}> (after a removed message; the same strike)`, fetchImpl);
  return update(`Timed out ${rec.name} for ${label}.${logNote(state)}`);
}

// A button on a notice in the mod-log: Review kick starts the ordinary kick confirmation for the reviewer (MOD_USER_IDS; any moderator when none are named); Unjail lets a jailed person out.
async function reviewButton(env, interaction, verb, nonce, fetchImpl) {
  const raw = await env.REGISTRY_KV.get(`mod:rk:${nonce}`); if (!raw) return reply('That notice has expired.');
  const rec = JSON.parse(raw), user = userOf(interaction), reviewers = list(env.MOD_USER_IDS);
  const who = mayModerate(env, interaction); if (!who.ok) return reply(who.why);
  if (interaction.guild_id !== rec.guild) return reply('That notice belongs to another server.');
  if (verb === 'rel') return reply((await releaseMember(env, rec.guild, rec.target, user, fetchImpl)).msg);
  if (reviewers.length && !reviewers.includes(String(user.id))) return reply('Only the reviewers can start a kick from this notice.');
  return kickPrompt(env, { target: rec.target, name: rec.name, reason: cleanText(rec.reason || 'repeated violations (see the mod-log)', 200), mod: String(user.id), guild: rec.guild });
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
    try { await env.REGISTRY_KV.delete(`mod:q:${rec.guild}:${rec.target}`); } catch {}   // a kicked person who comes back is a new member: nothing saved for the old one applies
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
