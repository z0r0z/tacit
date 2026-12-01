// The message watcher: connects to Discord's gateway with the Message Content intent, hands every message in the community server to the watcher (watcher.mjs), and exits cleanly on SIGTERM.
// It only REPORTS. All the logic lives in watcher.mjs, rules.mjs, llm.mjs and adapter.mjs, which the tests cover; this file is only the wiring to discord.js and the reconnect loop.
// No token and no message text is ever logged.
import { loadConfig } from './config.mjs';
import { makeWatcher, startTallyLog } from './watcher.mjs';
import { makeJudge } from './llm.mjs';
import { FATAL, explainClose, plainChannel, plainMessage, plainReaction, readAround, readEdit } from './adapter.mjs';

const say = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
const { on, problems, config } = loadConfig(process.env);
let stopping = false, stopNow = () => {};
const stopped = new Promise((resolve) => { stopNow = resolve; });
let current = null, watcher = null;
const shutdown = () => { if (stopping) return; stopping = true; say('stopping'); stopNow(); current?.destroy().catch(() => {}); setTimeout(() => process.exit(0), 6000).unref(); };
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
process.on('unhandledRejection', (e) => say(`unhandled rejection: ${String(e?.code || e?.name || 'error').slice(0, 40)}`));   // logged by kind only, never the message or its text

if (!on) {
  say('MOD_WATCH_ON is not 1: the watcher is switched off and does nothing. Set it to 1 to start.');
  setInterval(() => {}, 3600000);               // stay alive, so a switched-off service is not restarted in a loop
  await stopped; process.exit(0);
}
if (problems.length) { for (const p of problems) say(`settings problem: ${p}`); say('not starting: fix the settings above'); process.exit(1); }
const { Client, Events, GatewayIntentBits, Partials, Options } = await import('discord.js');   // only now: a switched-off or misconfigured service does not need it

// (what lies around a ✅: read from the channel through the live connection, a few REST calls; the watcher handles a failure or a slow answer itself)
const around = async (channelId, messageId) => { const channel = await current?.channels.fetch(channelId); return channel?.isTextBased?.() ? readAround(channel, messageId) : null; };
// (what a channel is, for a ✅ outside the bugs channel: from the connection's own cache, or one REST call for a thread; nothing known is nothing heard)
const where = async (channelId) => { try { return plainChannel(await current?.channels.fetch(channelId)); } catch { return null; } };
watcher = makeWatcher({ config, judge: config.agentSecret ? makeJudge({ config }) : null, log: say, around, where });
say(`starting: server ${config.guildId}, reports to ${config.apiUrl}, model tier ${config.agentSecret ? 'on' : 'off (no AGENT_SECRET)'}, ${config.ignoreChannels.size} ignored channel(s), ${config.strayChannels.size} chat channel(s) read for bug reports, ${config.statsMinutes > 0 ? `a stats line every ${config.statsMinutes} min` : 'no stats line'}`);
// one line of counts every WATCH_STATS_MINUTES (no text, no names, no ids): how many messages it was handed, how many the rules read, how many were flagged, and whether the connection is up
startTallyLog({ take: watcher.takeTally, say, minutes: config.statsMinutes, ready: () => !!current?.isReady?.() });

let backoff = 5000;
while (!stopping) {
  // (small caches: a big server must not grow this process without limit; a member that has gone from the cache is fetched again when an edit needs it)
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMessageReactions], partials: [Partials.Message, Partials.Channel],
    makeCache: Options.cacheWithLimits({ MessageManager: 50, GuildMemberManager: 500, UserManager: 500, ThreadManager: 50, ReactionManager: 0, PresenceManager: 0 }) });
  current = client; config.botUserId = null;
  let closedWith = null, closed = () => {};
  const gone = new Promise((resolve) => { closed = resolve; });
  client.once(Events.ClientReady, (c) => { config.botUserId = c.user.id; backoff = 5000; say(`connected as ${c.user.tag}`); });
  // (a message that cannot even be read into the plain shape is not reported, and never takes the connection down with it; watcher.handle itself never throws)
  // (a new message is read for moderation first; one the rules flagged never goes on to the bugs flow, so a scam posted in the bugs channel is not thanked: watcher.message does both, in that order)
  client.on(Events.MessageCreate, (m) => { if (m.guildId) { try { watcher.message(plainMessage(m, false)).catch(() => {}); } catch { /* not reported */ } } });
  // a reaction: the raw packet, because it carries the member's roles (the bugs flow only hears a ✅ from the people who may ask for a change)
  client.on('raw', (packet) => { try { const e = plainReaction(packet); if (e) watcher.approve(e); } catch { /* not heard */ } });
  client.on(Events.MessageUpdate, async (before, after) => {
    try { const plain = await readEdit(before, after); if (plain) watcher.handle(plain); } catch { /* an edit we cannot read is not reported */ }
  });
  client.on(Events.ShardDisconnect, (ev) => { if (FATAL[ev?.code]) { closedWith = ev.code; closed(); } });
  client.on(Events.Invalidated, () => closed());
  client.on(Events.Error, (e) => say(`connection error: ${String(e?.code || e?.name || 'error').slice(0, 40)}`));
  try {
    await client.login(config.token);
    await Promise.race([gone, stopped]);
    if (closedWith) say(explainClose(null, closedWith));
  } catch (e) { say(explainClose(e, closedWith)); }
  try { await client.destroy(); } catch { /* already closed */ }
  if (stopping) break;
  say(`trying again in ${Math.round(backoff / 1000)} s`);
  await Promise.race([new Promise((r) => setTimeout(r, backoff)), stopped]);
  backoff = Math.min(backoff * 2, 10 * 60000);   // doubling, never faster than the cap allows a crash loop
}
// stopping: nothing new can arrive (the connection is closed), and the reports already on their way get a moment to finish
await Promise.race([watcher.drain(), new Promise((r) => setTimeout(r, 3000))]);
process.exit(0);
