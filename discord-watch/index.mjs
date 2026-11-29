// The message watcher: connects to Discord's gateway with the Message Content intent, hands every message in the community server to the watcher (watcher.mjs), and exits cleanly on SIGTERM.
// It only REPORTS. All the logic lives in watcher.mjs, rules.mjs and llm.mjs, which the tests cover; this file is only the wiring to discord.js and the reconnect loop.
// No token and no message text is ever logged.
import { loadConfig } from './config.mjs';
import { makeWatcher } from './watcher.mjs';
import { makeJudge } from './llm.mjs';

const say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const { on, problems, config } = loadConfig(process.env);
let stopping = false, stopNow = () => {};
const stopped = new Promise((resolve) => { stopNow = resolve; });
let current = null;
const shutdown = () => { if (stopping) return; stopping = true; say('stopping'); stopNow(); current?.destroy().catch(() => {}); setTimeout(() => process.exit(0), 3000).unref(); };
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
process.on('unhandledRejection', (e) => say(`unhandled rejection: ${String(e?.code || e?.name || 'error').slice(0, 40)}`));   // logged by kind only, never the message or its text

if (!on) {
  say('MOD_WATCH_ON is not 1: the watcher is switched off and does nothing. Set it to 1 to start.');
  setInterval(() => {}, 3600000);               // stay alive, so a switched-off service is not restarted in a loop
  await stopped; process.exit(0);
}
if (problems.length) { for (const p of problems) say(`settings problem: ${p}`); say('not starting: fix the settings above'); process.exit(1); }
const { Client, Events, GatewayIntentBits, Partials } = await import('discord.js');   // only now: a switched-off or misconfigured service does not need it

const watcher = makeWatcher({ config, judge: config.agentSecret ? makeJudge({ config }) : null, log: say });
say(`starting: server ${config.guildId}, reports to ${config.apiUrl}, model tier ${config.agentSecret ? 'on' : 'off (no AGENT_SECRET)'}, ${config.ignoreChannels.size} ignored channel(s)`);

// What Discord says when it closes the connection for good, in words a person can act on.
const FATAL = { 4004: 'the bot token was refused: check DISCORD_BOT_TOKEN', 4010: 'Discord refused the shard settings', 4011: 'Discord says the bot needs sharding', 4012: 'Discord refused the gateway version',
  4013: 'Discord refused the intents the bot asked for', 4014: 'Discord refused the connection because the Message Content intent is not enabled for the bot: turn on "Message Content Intent" for the bot in the Discord developer portal (the Bot page, Privileged Gateway Intents)' };
const explain = (e) => (e?.code === 'DisallowedIntents' ? FATAL[4014] : e?.code === 'TokenInvalid' ? FATAL[4004] : `could not connect (${String(e?.code || e?.name || 'error').slice(0, 40)})`);

// the adapter from a discord.js Message to the plain object the watcher takes
const plainMessage = (m, edited) => ({
  id: m.id, guildId: m.guildId, channelId: m.channelId, channelName: m.channel?.name ?? '', content: m.content ?? '',
  authorId: m.author?.id, authorUsername: m.author?.username ?? '', authorBot: !!m.author?.bot, webhookId: m.webhookId ?? null, system: !!m.system,
  joinedTimestamp: m.member?.joinedTimestamp ?? null, memberRoleIds: m.member ? [...m.member.roles.cache.keys()] : [],
  memberPermissions: m.member?.permissions?.bitfield != null ? String(m.member.permissions.bitfield) : '0',
  mentionUserIds: [...(m.mentions?.users?.keys() ?? [])], mentionsEveryone: !!m.mentions?.everyone, edited,
});

let backoff = 5000;
while (!stopping) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], partials: [Partials.Message, Partials.Channel] });
  current = client; config.botUserId = null;
  let closedWith = null, closed = () => {};
  const gone = new Promise((resolve) => { closed = resolve; });
  client.once(Events.ClientReady, (c) => { config.botUserId = c.user.id; backoff = 5000; say(`connected as ${c.user.tag}`); });
  // (a message that cannot even be read into the plain shape is not reported, and never takes the connection down with it; watcher.handle itself never throws)
  const look = (m, edited) => { try { watcher.handle(plainMessage(m, edited)); } catch { /* not reported */ } };
  client.on(Events.MessageCreate, (m) => { if (m.guildId) look(m, false); });
  client.on(Events.MessageUpdate, async (before, after) => {
    try { const full = after.partial ? await after.fetch() : after; if (!full.guildId || (before?.content != null && before.content === full.content)) return; look(full, true); } catch { /* an edit we cannot read is not reported */ }
  });
  client.on(Events.ShardDisconnect, (ev) => { if (FATAL[ev?.code]) { closedWith = ev.code; closed(); } });
  client.on(Events.Invalidated, () => closed());
  client.on(Events.Error, (e) => say(`connection error: ${String(e?.code || e?.name || 'error').slice(0, 40)}`));
  try {
    await client.login(config.token);
    await Promise.race([gone, stopped]);
    if (closedWith) say(FATAL[closedWith]);
  } catch (e) { say(explain(e)); }
  try { await client.destroy(); } catch { /* already closed */ }
  if (stopping) break;
  say(`trying again in ${Math.round(backoff / 1000)} s`);
  await Promise.race([new Promise((r) => setTimeout(r, backoff)), stopped]);
  backoff = Math.min(backoff * 2, 10 * 60000);   // doubling, never faster than the cap allows a crash loop
}
process.exit(0);
