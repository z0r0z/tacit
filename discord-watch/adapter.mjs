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

// The pictures a message carries, as the bugs flow takes them: PNG, JPEG and WebP only, from Discord's own file hosts, at most 10 MB each (a GIF, a video or any other file is not read), and at most 4
// of them. { url, proxy, name, type, size, w, h }: `url` is the address Discord signed for the attachment, `proxy` the same file through Discord's media proxy (which can resize it).
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']), IMAGE_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']), MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const hostOf = (u) => { try { const x = new URL(String(u)); return x.protocol === 'https:' && !x.username && !x.password ? x.hostname : ''; } catch { return ''; } };
export const plainImages = (m) => {
  const out = [];
  for (const a of m?.attachments?.values?.() ?? []) {
    const type = String(a?.contentType ?? '').split(';')[0].trim().toLowerCase(), size = Number(a?.size);
    if (!IMAGE_TYPES.has(type) || !IMAGE_HOSTS.has(hostOf(a.url)) || !(size > 0 && size <= MAX_IMAGE_BYTES)) continue;
    out.push({ url: String(a.url), proxy: IMAGE_HOSTS.has(hostOf(a.proxyURL)) ? String(a.proxyURL) : '', name: String(a.name ?? '').replace(/[^\w. -]/g, '').slice(0, 60) || 'image', type, size, w: Number(a.width) || 0, h: Number(a.height) || 0 });
    if (out.length >= 4) break;
  }
  return out;
};

// the adapter from a discord.js Message to the plain object the watcher takes (`images`: how many pictures it carries that a report can use)
export const plainMessage = (m, edited) => ({
  id: m.id, guildId: m.guildId, channelId: m.channelId, channelName: m.channel?.name ?? '', parentChannelId: m.channel?.isThread?.() ? m.channel.parentId ?? null : null, content: m.content ?? '',
  authorId: m.author?.id, authorUsername: m.author?.username ?? '', authorBot: !!m.author?.bot, webhookId: m.webhookId ?? null, system: !!m.system,
  joinedTimestamp: m.member?.joinedTimestamp ?? null, memberRoleIds: m.member ? [...m.member.roles.cache.keys()] : [],
  memberPermissions: m.member?.permissions?.bitfield != null ? String(m.member.permissions.bitfield) : '0',
  mentionUserIds: [...(m.mentions?.users?.keys() ?? [])], mentionsEveryone: !!m.mentions?.everyone, edited, replyToId: m.reference?.messageId ?? null, images: plainImages(m).length,
});

// A message read from the channel next to a ✅ (the one that was checked, the ones around it, the one it replies to): only what the bugs flow looks at.
export const plainNear = (m) => ({
  id: String(m.id), authorId: String(m.author?.id ?? ''), authorBot: !!m.author?.bot || !!m.webhookId, system: !!m.system, type: Number(m.type ?? 0), content: String(m.content ?? ''),
  at: Number(m.createdTimestamp) || 0, replyToId: m.reference?.messageId ? String(m.reference.messageId) : null, images: plainImages(m),
});

// The checked message and its neighbours, read over REST from a channel (discord.js: channel.messages.fetch): the message itself, up to `each` messages before it and `each` after it (the nearest ones),
// and the message it replies to. null when the checked message cannot be read; a neighbour that cannot be read is simply missing. -> { message, before, after, replied }
export async function readAround(channel, messageId, each = 5) {
  const one = async (id) => { try { return plainNear(await channel.messages.fetch(id)); } catch { return null; } };
  const many = async (options) => { try { return [...(await channel.messages.fetch({ ...options, limit: each })).values()].map(plainNear); } catch { return []; } };
  const message = await one(messageId);
  if (!message) return null;
  const [before, after, replied] = await Promise.all([many({ before: messageId }), many({ after: messageId }), message.replyToId ? one(message.replyToId) : null]);
  return { message, before, after, replied };
}

// A reaction added in the server, from the raw gateway packet (it carries the member's roles, which the reaction event of discord.js does not): { guildId, channelId, messageId, userId, roleIds, emoji },
// or null for anything else. Only the ✅ matters to the watcher (a maintainer's go-ahead on a report in the bugs channel, or on any message in a channel everyone can read).
export const plainReaction = (packet) => {
  const d = packet?.d; if (packet?.t !== 'MESSAGE_REACTION_ADD' || !d?.guild_id || !d.user_id) return null;
  return { guildId: String(d.guild_id), channelId: String(d.channel_id), messageId: String(d.message_id), userId: String(d.user_id), roleIds: Array.isArray(d.member?.roles) ? d.member.roles.map(String) : [], emoji: String(d.emoji?.name ?? '') };
};

// What the watcher asks about the channel of a ✅ before it reads anything from it (outside the bugs channel): its name, the channel it is a thread of (and that one's name), and whether EVERYONE in the
// server can read it: the channel lets the @everyone role view it and read its history, and a thread is judged by the channel it hangs from (a private thread never is). Anything that cannot be
// told is not open. -> { name, parentId, parentName, open }, or null when there is no channel.
const PRIVATE_THREAD = 12;   // discord.js ChannelType.PrivateThread
export const plainChannel = (channel) => {
  if (!channel) return null;
  const thread = !!channel.isThread?.(), base = thread ? channel.parent : channel;
  let open = false;
  try {
    const p = base?.permissionsFor?.(channel.guild?.roles?.everyone);
    open = !!p && p.has('ViewChannel') === true && p.has('ReadMessageHistory') === true && !(thread && channel.type === PRIVATE_THREAD);
  } catch { open = false; }
  return { name: String(channel.name ?? ''), parentId: thread && channel.parentId ? String(channel.parentId) : null, parentName: thread ? String(base?.name ?? '') : '', open };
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
