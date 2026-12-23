import { SHARED_PLATFORMS } from './rules.mjs';
// Reads the message watcher's settings from the environment and says what is wrong with them, so a misconfigured service stops with a plain message instead of half working.
// Nothing here prints a secret. loadConfig(env) -> { on, problems: [string], config }
//   MOD_WATCH_ON       the watcher does nothing (and stays alive) unless this is exactly "1"; the other settings are only checked when it is on
//   required when on:  DISCORD_BOT_TOKEN, DISCORD_GUILD_ID, MOD_WATCH_SECRET
//   optional:          MOD_WATCH_API, MOD_USER_IDS, MOD_ROLE_IDS, WATCH_IGNORE_CHANNELS, NUDGER_CHANNEL_ID, MOD_LOG_CHANNEL_ID, MOD_QUARANTINE_CHANNEL_ID (these three are ignored channels too),
//                      WATCH_NEW_MEMBER_DAYS, WATCH_ALLOW_INVITES, WATCH_ALLOW_HOSTS (sites that are ours or that the community links to: never called a lookalike of ours),
//                      AGENT_CHAT_URL, AGENT_SECRET (no model tier without it), WATCH_MIN_CONFIDENCE, WATCH_MODEL_PER_MIN,
//                      WATCH_STATS_MINUTES (a log line of counts every this many minutes, default 15, 0 = none),
//                      WATCH_BUGS_CHANNEL_ID (the bugs channel: a new report from a member and a ✅ reaction are handed to the API, which answers and, for a ✅ from someone allowed, starts the code agent),
//                      WATCH_ASK_CHANNELS (channels where a ✅ is heard although not everyone can read them; a ✅ is heard anyway in the bugs channel and in every channel open to everyone),
//                      WATCH_STRAY_CHANNELS (the chat channels where a NEW message that reads like a bug report is handed to the API as a stray: it is counted there, and told to the moderators; never the bugs channel)
const list = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const snowflake = (v) => /^\d{17,20}$/.test(String(v ?? ''));

export function loadConfig(env = process.env) {
  const problems = [], on = String(env.MOD_WATCH_ON ?? '').trim() === '1';
  const need = (k) => { const v = String(env[k] ?? '').trim(); if (on && !v) problems.push(`${k} is not set`); return v; };
  const ids = (k) => { const l = list(env[k]); for (const id of l) if (!snowflake(id)) problems.push(`${k} has something that is not a Discord id`); return l.filter(snowflake); };
  // a host is written plainly (example.org), no scheme and no path; anything else is reported, never guessed at
  const hosts = (k) => list(env[k]).map((h) => h.toLowerCase()).filter((h) => { const good = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(h); if (!good) { problems.push(`${k} has something that is not a plain host name (write example.org, no https:// and no path)`); return false; }
    // a hosting platform's own name would let anybody's page on it through (tacit-claim.onrender.com): the exact host is wanted
    if (SHARED_PLATFORMS.includes(h)) { problems.push(`${k} has ${h}, a hosting platform anybody can use: give the exact host (name.${h}) instead`); return false; }
    return true; });
  const num = (k, d, lo, hi) => { const raw = String(env[k] ?? '').trim(); if (!raw) return d; const n = Number(raw); if (!Number.isFinite(n) || n < lo || n > hi) { problems.push(`${k} must be a number from ${lo} to ${hi}`); return d; } return n; };
  const url = (k, d) => { const raw = String(env[k] ?? '').trim() || d; try { const u = new URL(raw); if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') throw new Error('not https'); return raw.replace(/\/+$/, ''); } catch { problems.push(`${k} must be an https address`); return d; } };

  const token = need('DISCORD_BOT_TOKEN'), guildId = need('DISCORD_GUILD_ID'), secret = need('MOD_WATCH_SECRET');
  if (guildId && !snowflake(guildId)) problems.push('DISCORD_GUILD_ID must be a Discord id');
  if (on && secret && secret.length < 32) problems.push('MOD_WATCH_SECRET must be at least 32 characters (the API refuses a shorter one)');
  const statsMinutes = num('WATCH_STATS_MINUTES', 15, 0, 1440);
  const bugs = String(env.WATCH_BUGS_CHANNEL_ID ?? '').trim();
  if (bugs && !snowflake(bugs)) problems.push('WATCH_BUGS_CHANNEL_ID must be a Discord id');
  if (!Number.isInteger(statsMinutes)) problems.push('WATCH_STATS_MINUTES must be a whole number of minutes (0 turns the line off)');
  const stray = ids('WATCH_STRAY_CHANNELS');
  if (snowflake(bugs) && stray.includes(bugs)) problems.push('WATCH_STRAY_CHANNELS has the bugs channel: a bug report is what it is for');
  const ignore = [...ids('WATCH_IGNORE_CHANNELS'), ...['NUDGER_CHANNEL_ID', 'MOD_LOG_CHANNEL_ID', 'MOD_QUARANTINE_CHANNEL_ID'].map((k) => String(env[k] ?? '').trim()).filter(snowflake)];
  const config = {
    token, guildId, secret, apiUrl: url('MOD_WATCH_API', 'https://api.tacit.finance'),
    modUserIds: ids('MOD_USER_IDS'), modRoleIds: ids('MOD_ROLE_IDS'), ignoreChannels: new Set(ignore), askChannels: new Set(ids('WATCH_ASK_CHANNELS')), strayChannels: new Set(stray.filter((id) => id !== bugs)),
    newMemberDays: num('WATCH_NEW_MEMBER_DAYS', 7, 0, 365), allowInvites: new Set(list(env.WATCH_ALLOW_INVITES).map((c) => c.toLowerCase())), allowHosts: new Set(hosts('WATCH_ALLOW_HOSTS')),
    agentChatUrl: url('AGENT_CHAT_URL', 'https://tacit-helpdesk.onrender.com/agent/chat'), agentSecret: String(env.AGENT_SECRET ?? '').trim(),
    minConfidence: num('WATCH_MIN_CONFIDENCE', 0.7, 0, 1), modelPerMinute: num('WATCH_MODEL_PER_MIN', 10, 1, 120),
    statsMinutes: Number.isInteger(statsMinutes) ? statsMinutes : 15, bugsChannelId: snowflake(bugs) ? bugs : '',
  };
  return { on, problems, config };
}
