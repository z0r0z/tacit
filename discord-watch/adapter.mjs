// The plain shapes between discord.js and the watcher, kept apart from index.mjs so that they can be tested without a Discord connection (and without discord.js installed).
// Nothing here talks to Discord except through the objects it is handed, and nothing here is ever given or returns a token.

// What Discord says when it closes the connection for good, in words a person can act on.
export const FATAL = {
  4004: 'the bot token was refused: check DISCORD_BOT_TOKEN', 4010: 'Discord refused the shard settings', 4011: 'Discord says the bot needs sharding', 4012: 'Discord refused the gateway version',
  4013: 'Discord refused the intents the bot asked for',
  4014: 'Discord refused the connection because the Message Content intent is not enabled for the bot: turn on "Message Content Intent" for the bot in the Discord developer portal (the Bot page, Privileged Gateway Intents)',
};

// What to say when the connection could not be made or was closed. `closedWith` is a close code seen on the gateway; `e` is what login() threw. discord.js 14 throws a plain Error with no code
// ("Used disallowed intents", "An invalid token was provided.") when a close ends the connection for good, so the words are read as well as the code.
export const explainClose = (e, closedWith) => {
  if (FATAL[closedWith]) return FATAL[closedWith];
  const text = `${e?.code ?? ''} ${e?.message ?? ''}`.toLowerCase();
  if (/disallowedintents|disallowed intents|privileged intent/.test(text)) return FATAL[4014];
  if (/invalid intents/.test(text)) return FATAL[4013];
  if (/tokeninvalid|invalid token|authentication failed|token was refused/.test(text)) return FATAL[4004];
  return `could not connect (${String(e?.code || e?.name || 'error').slice(0, 40)})`;
};

// the adapter from a discord.js Message to the plain object the watcher takes
export const plainMessage = (m, edited) => ({
  id: m.id, guildId: m.guildId, channelId: m.channelId, channelName: m.channel?.name ?? '', parentChannelId: m.channel?.isThread?.() ? m.channel.parentId ?? null : null, content: m.content ?? '',
  authorId: m.author?.id, authorUsername: m.author?.username ?? '', authorBot: !!m.author?.bot, webhookId: m.webhookId ?? null, system: !!m.system,
  joinedTimestamp: m.member?.joinedTimestamp ?? null, memberRoleIds: m.member ? [...m.member.roles.cache.keys()] : [],
  memberPermissions: m.member?.permissions?.bitfield != null ? String(m.member.permissions.bitfield) : '0',
  mentionUserIds: [...(m.mentions?.users?.keys() ?? [])], mentionsEveryone: !!m.mentions?.everyone, edited, replyToId: m.reference?.messageId ?? null,
});

// A reaction added in the server, from the raw gateway packet (it carries the member's roles, which the reaction event of discord.js does not): { guildId, channelId, messageId, userId, roleIds, emoji },
// or null for anything else. Only the ✅ matters to the watcher (a maintainer's go-ahead on a report in the bugs channel).
export const plainReaction = (packet) => {
  const d = packet?.d; if (packet?.t !== 'MESSAGE_REACTION_ADD' || !d?.guild_id || !d.user_id) return null;
  return { guildId: String(d.guild_id), channelId: String(d.channel_id), messageId: String(d.message_id), userId: String(d.user_id), roleIds: Array.isArray(d.member?.roles) ? d.member.roles.map(String) : [], emoji: String(d.emoji?.name ?? '') };
};

// An edited message as the watcher takes it, or null when there is nothing to look at (no server, or the text did not change). A message read again over REST carries no member, and
// message.member is only what the cache holds: without the member a moderator's edit would look like a new member's, with no roles and no permissions. So the member is fetched first
// (one REST call, no privileged intent); if that fails, the edit is not looked at.
export async function readEdit(before, after) {
  const full = after.partial ? await after.fetch() : after;
  if (!full.guildId || (before?.content != null && before.content === full.content)) return null;
  if (!full.member && full.author && full.guild) { try { await full.guild.members.fetch(full.author.id); } catch { return null; } }
  return plainMessage(full, true);
}
