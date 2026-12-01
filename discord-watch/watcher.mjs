// The message watcher's brain: given one message (a plain object, built from a Discord message by index.mjs), decide whether a moderator should see it and, if so, REPORT it to the API.
// It never acts on Discord itself: no deleting, no timeouts, no replies. The API decides (and by default only flags). Fail open: if anything breaks, the message is simply not reported,
// and handle() never throws.
//
// message: { id, guildId, channelId, channelName, content, authorId, authorUsername, authorBot, webhookId, system, joinedTimestamp, memberRoleIds, memberPermissions (bigint as a string),
//            mentionUserIds, mentionsEveryone, edited }
// config:  { guildId, apiUrl, secret, botUserId (may be set later), modUserIds, modRoleIds, ignoreChannels (Set), newMemberDays, allowInvites (Set), retryDelayMs, apiTimeoutMs }
// The report goes to POST {apiUrl}/mod/flag with the bearer secret; see README.md for the body.
// Besides a flag it also hands over: bug(message) for a new report in the bugs channel (config.bugsChannelId), and approve(reaction) for a ✅ from the bugs channel or from any channel everyone can read
// (POST /bugs/report and /bugs/approve), and stray(message) for a NEW message in one of the chat channels (WATCH_STRAY_CHANNELS) that reads like a bug report (POST /mod/stray; bugspot.mjs says what that is).
import { createHash } from 'node:crypto';
import { evaluate, makeTracker, redactSecrets } from './rules.mjs';
import { looksLikeBugReport } from './bugspot.mjs';

// anyone holding one of these is staff as far as the watcher goes: administrator, kick, ban, manage channels / server / messages / roles, moderate members
const STAFF_MASK = 8n | 2n | 4n | 16n | 32n | 8192n | (1n << 28n) | (1n << 40n);
const MODEL_LABELS = { scam: 'the model thinks this is a scam', manipulation: 'the model thinks this is market manipulation', fud: 'the model thinks this is FUD', harassment: 'the model thinks this is harassment' };
const MAX_REMEMBERED = 5000, MAX_QUEUED = 10, MAX_PENDING = 100, MODEL_PER_AUTHOR = 3, MODEL_AUTHOR_WINDOW_MS = 10 * 60000, NOTE_EVERY_MS = 5 * 60000;
const QUIET_SKIPS = new Set(['low confidence', 'busy', 'no model configured']);   // what the model client reports that is normal, not a problem worth a line in the log

// Plain text for a report: control characters become spaces, whitespace collapses, lone halves of an emoji are repaired, and the cut is by CODE POINT so no emoji is ever split.
export const cutSnippet = (content, max = 300) => {
  const clean = String(content ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('');
};
const plain = (s, max) => Array.from(String(s ?? '')).filter((c) => /[\p{L}\p{N}\p{M} ._-]/u.test(c)).slice(0, max).join('').trim();

// The counter: what the watcher did, in counts only (never a text, a name or an id). index.mjs writes one line of these every WATCH_STATS_MINUTES, so a log with nothing in it can be told from
// a watcher that hears nothing. `seen` is every message handed in, and seen = checked + bots + staff + empty + ignored + errors; `edits` is a part of `seen` (an edit is counted again).
const TALLY_KEYS = ['seen', 'checked', 'bots', 'staff', 'empty', 'ignored', 'edits', 'model', 'flagged', 'failed', 'dropped', 'errors'];
const blankTally = () => Object.fromEntries(TALLY_KEYS.map((k) => [k, 0]));
const whole = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0; };
export const tallyLine = (t, { minutes, ready = true } = {}) => `stats ${whole(minutes)}m gateway=${ready ? 'ready' : 'not-ready'} ${TALLY_KEYS.map((k) => `${k}=${whole(t?.[k])}`).join(' ')}`;

// Every `minutes` minutes (0 = never) one line says what was done in that time, and the counts start again. `every` and `cancel` are the timer functions (tests give their own).
// Returns a function that stops it. A failing log never throws out of the timer.
export function startTallyLog({ take, say, minutes, ready = () => true, every = setInterval, cancel = clearInterval }) {
  if (!(minutes > 0)) return () => {};
  const id = every(() => { try { say(tallyLine(take(), { minutes, ready: !!ready() })); } catch { /* the log itself failed */ } }, minutes * 60000);
  id?.unref?.();
  return () => cancel(id);
}

// `around(channelId, messageId)` (optional) reads a ✅'s message and its neighbours from the channel (adapter.mjs readAround); without it a ✅ goes over with nothing but the ids.
// `where(channelId)` (optional) says what a channel is (adapter.mjs plainChannel); without it a ✅ is heard in the bugs channel only.
export function makeWatcher({ config, fetchImpl = fetch, judge = null, now = Date.now, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), around = null, where = null }) {
  const cfg = { newMemberDays: 7, retryDelayMs: 500, apiTimeoutMs: 8000, aroundTimeoutMs: 6000, modUserIds: [], modRoleIds: [], ignoreChannels: new Set(), askChannels: new Set(), strayChannels: new Set(), allowInvites: new Set(), allowHosts: new Set(), ...config };
  const tracker = makeTracker();
  const reportedIds = new Map();                                        // message id -> Set of reason sets sent
  const lanes = new Map();                                              // author|reasons -> { tail: the last report queued for that person, depth: how many are waiting }
  const judgedText = new Map();                                         // message id -> fingerprint of the text the model was last asked about (an unchanged edit is not asked again)
  const fingerprint = (s) => createHash('sha256').update(String(s)).digest('base64').slice(0, 22);
  const modelUse = new Map();                                           // author id -> times the model was asked about them recently (one member cannot use up the model's budget)
  let pending = 0;                                                      // reports waiting for the API or being sent, in all
  let tally = blankTally();                                             // since the last takeTally()
  const NOT_CHECKED = { 'not for us': 'bots', 'own message': 'bots', 'ignored channel': 'ignored', error: 'errors' };   // dealt with before the rules read the text, or broken
  const count = (message, r) => {
    tally.seen++; if (message?.edited) tally.edits++;
    const why = r?.skipped, kind = why === 'empty or staff' ? (String(message?.content ?? '').trim() ? 'staff' : 'empty') : NOT_CHECKED[why];
    if (kind) { tally[kind]++; return; }
    tally.checked++;
    if (why === 'repeat' || why === 'busy') tally.dropped++;            // a report the queue limits turned away
    else if (r?.reported === true) tally.flagged++;                     // the API took it
    else if (r?.reported === false) tally.failed++;                     // the API did not
  };
  const takeTally = () => { const t = tally; tally = blankTally(); return t; };
  const remember = (map, key, value) => { map.delete(key); map.set(key, value); while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value); };
  // a line about a problem that keeps happening is written once in a while, not for every message
  const noted = new Map();
  const note = (key, line, every = NOTE_EVERY_MS) => { const t = now(); if (t - (noted.get(key) ?? -Infinity) < every) return; noted.set(key, t); while (noted.size > 50) noted.delete(noted.keys().next().value); try { log(line); } catch { /* the log itself failed */ } };
  const modelBudgetLeft = (authorId, t) => {
    const recent = (modelUse.get(authorId) || []).filter((x) => t - x < MODEL_AUTHOR_WINDOW_MS);
    if (recent.length >= MODEL_PER_AUTHOR) { modelUse.set(authorId, recent); return false; }
    recent.push(t); remember(modelUse, authorId, recent); return true;
  };

  const isStaff = (m) => {
    if (cfg.modUserIds.includes(String(m.authorId)) || (m.memberRoleIds || []).some((r) => cfg.modRoleIds.includes(String(r)))) return true;
    try { return (BigInt(m.memberPermissions || 0) & STAFF_MASK) !== 0n; } catch { return false; }
  };

  // One person's reports for the same reasons go out one at a time. The API treats a second report about the same person and offence as part of the first notice (so Remove takes every
  // message down, and automatic removal sees each one), but it can only do that once the first notice exists: two sent together would each make their own. Dropping the later ones instead
  // would leave a spammer's second and third message standing. More than MAX_QUEUED waiting for one person is a flood the API would not keep either.
  // (And at most MAX_PENDING reports wait or are being sent in all: with the API not answering, thousands of messages must not become thousands of requests.)
  async function inLane(key, work) {
    const lane = lanes.get(key) || { tail: Promise.resolve(), depth: 0 };
    if (lane.depth >= MAX_QUEUED) return { skipped: 'repeat' };
    if (pending >= MAX_PENDING) { note('pending', `too many reports are waiting for the API (${MAX_PENDING}): new ones are dropped until it answers`); return { skipped: 'busy' }; }
    lane.depth++; pending++; lanes.set(key, lane);
    const run = lane.tail.then(work);
    lane.tail = run.catch(() => {});                                    // the next one goes whether or not this one failed
    try { return await run; } finally { pending--; if (--lane.depth === 0 && lanes.get(key) === lane) lanes.delete(key); }
  }

  // one POST; a network error or a 5xx is tried once more, a 4xx never
  async function post(body, path = '/mod/flag') {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchImpl(`${String(cfg.apiUrl).replace(/\/+$/, '')}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.secret}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.apiTimeoutMs) });
        if (res.status >= 500) { if (attempt === 0) { await sleep(cfg.retryDelayMs); continue; } return { ok: false, status: res.status }; }
        let json = null; try { json = await res.json(); } catch { /* no body */ }
        return { ok: res.ok, status: res.status, handled: typeof json?.handled === 'string' ? json.handled.replace(/[^a-z-]/gi, '').slice(0, 20) : undefined, ...(json?.need === 'around' ? { need: 'around' } : {}), ...(json?.ignored === 'not allowed' ? { notAllowed: true } : {}) };
      } catch { if (attempt === 0) { await sleep(cfg.retryDelayMs); continue; } return { ok: false, status: 0 }; }
    }
    return { ok: false, status: 0 };
  }

  // What the model makes of a message: { reason, severity } when it says something is wrong, {} when it says fine or could not be asked, { skipped } when it was not asked (an edit it has seen, over its budget).
  async function askModel(m, name, joined, t) {
    const fp = fingerprint(m.content);
    if (judgedText.get(m.id) === fp) return { skipped: 'already judged' };
    remember(judgedText, m.id, fp);                                   // before the call, so an edit that arrives while the model is thinking is not asked twice
    if (!modelBudgetLeft(String(m.authorId), t)) return { skipped: 'model budget' };
    tally.model++;
    const v = await judge(m.content, { messageId: m.id, channelName: name, joinedDays: joined });
    if (v?.skipped && !QUIET_SKIPS.has(v.skipped)) note(`model:${v.skipped}`, `model tier: not judged (${plain(v.skipped, 30)})`);
    if (!(v && v.label !== 'fine' && MODEL_LABELS[v.label])) return {};
    // the model's own words are shown in the staff channel outside a code block: no dot, so nothing a stranger's message talked it into saying can turn into a link
    const why = plain(v.reason, 80).replace(/\./g, ' ').replace(/\s+/g, ' ').trim();
    return { severity: v.label === 'scam' ? 'high' : 'normal', reason: { id: 'model', kind: v.label, label: `${MODEL_LABELS[v.label]}${why ? ` - ${why}` : ''}`.slice(0, 80).trim(), source: 'model', confidence: Math.round(v.confidence * 100) / 100 } };
  }

  async function inner(m) {
    if (!m || m.guildId !== cfg.guildId || m.authorBot || m.webhookId || m.system) return { skipped: 'not for us' };
    if (config.botUserId && String(m.authorId) === String(config.botUserId)) return { skipped: 'own message' };   // (read live: the id is learned when the connection is ready)
    const name = String(m.channelName ?? '').toLowerCase();
    if (cfg.ignoreChannels.has(String(m.channelId)) || (m.parentChannelId && cfg.ignoreChannels.has(String(m.parentChannelId))) || name.startsWith('ticket-') || name.startsWith('closed-')) return { skipped: 'ignored channel' };
    if (!String(m.content ?? '').trim() || isStaff(m)) return { skipped: 'empty or staff' };

    const t = now(), joined = m.joinedTimestamp ? Math.max(0, (t - Number(m.joinedTimestamp)) / 86400000) : null;
    const msg = { content: m.content, authorId: m.authorId, channelId: m.channelId, mentionCount: new Set(m.mentionUserIds || []).size, hasEveryone: !!m.mentionsEveryone };
    // an edit is looked at again, but it is not counted twice as a repeat
    let result = evaluate(msg, { isStaff: false, joinedDays: joined, now: t, recent: m.edited ? null : tracker, allowInvites: cfg.allowInvites, allowHosts: cfg.allowHosts, config: { newMemberDays: cfg.newMemberDays } });

    if (result.action === 'model' && judge) {
      const a = await askModel(m, name, joined, t);
      if (a.skipped) return { skipped: a.skipped };
      result = a.reason ? { action: 'flag', severity: a.severity, reasons: [a.reason] } : { action: 'none', severity: 'normal', reasons: [] };
    } else if (result.weakOnly && judge) {
      // all that was found is a quiet flag (it reads as a question, a quote or code, or has only a weak cue): the model gets a look, and if it says scam or worse the flag is no longer quiet.
      // (Not asked again for an edit it has seen, and not past its budget: then the quiet flag stands.)
      const a = await askModel(m, name, joined, t);
      if (a.reason) result = { action: 'flag', severity: a.severity, reasons: [...result.reasons, a.reason] };
    }
    if (!result.reasons.length) return { skipped: 'nothing to report' };

    // the same message with the same reasons (an edit) is reported once; another message from the same person is a report of its own, and the API folds it into the first notice
    const set = result.reasons.map((r) => (r.kind ? `${r.id}:${r.kind}` : `${r.id}${r.weak ? ':weak' : ''}`)).sort().join(',');   // (an edit from a question into an order must get through)
    if (reportedIds.get(m.id)?.has(set)) return { skipped: 'already reported' };

    // A recovery phrase or a key never leaves this process: a posted one is sent as placeholders (the API only counts the words), and the words of one with a typo in it, which the rules did not
    // take for a phrase, are masked as well. (The API keeps its own copy of this rule: it never copies a phrase into the log either.)
    const posted = result.reasons.some((r) => r.id === 'seed-posted'), snippet = cutSnippet(redactSecrets(m.content));
    const body = { guild: m.guildId, channel: m.channelId, channelName: plain(name, 60), message: m.id, author: { id: String(m.authorId), username: plain(m.authorUsername, 40) || 'unknown' },
      snippet: posted ? cutSnippet(m.content).split(/\s+/).filter(Boolean).map(() => 'x').join(' ') : snippet, action: result.action === 'delete' ? 'delete' : 'flag', severity: result.severity,
      reasons: result.reasons.map(({ id, label, source, confidence }) => ({ id, label, source, ...(confidence != null ? { confidence } : {}) })), joinedDays: joined == null ? null : Math.round(joined * 10) / 10 };
    const ids = result.reasons.map((x) => x.id).join('+');
    return inLane(`${m.authorId}|${set}`, async () => {
      if (reportedIds.get(m.id)?.has(set)) return { skipped: 'already reported' };   // the same message, sent again while this one was waiting its turn
      const r = await post(body);
      if (r.ok) {
        remember(reportedIds, m.id, new Set([...(reportedIds.get(m.id) || []), set]));
        log(`reported rules=${ids} action=${body.action} severity=${body.severity} message=${m.id} channel=${m.channelId} author=${m.authorId} handled=${r.handled || 'ok'}`);
      } else {
        log(`report FAILED rules=${ids} message=${m.id} status=${r.status || 'no answer'}`);
        const why = { 401: 'the API refused the secret: check MOD_WATCH_SECRET on both services', 503: 'the API says the watcher is not ready on its side: MOD_WATCH_SECRET unset there or shorter than 32 characters, or its mod-log channel not set',
          400: 'the API refused the report as invalid: the two services may be on different versions', 429: 'the API is limiting reports (too many in a minute): some are being dropped' }[r.status];
        if (why) note(`api:${r.status}`, why, 60000);
      }
      return { reported: r.ok, status: r.status, rules: result.reasons.map((x) => x.id), action: body.action };
    });
  }

  // never throws: a failure anywhere means this message is not reported, and nothing else
  const active = new Set();                                             // every message being looked at, from the moment it arrives until its report is done
  async function handle(message) {
    const p = (async () => {
      let r;
      try { r = await inner(message); } catch (e) { try { log(`watch error: ${plain(e?.message, 80)}`); } catch { /* the log itself failed */ } r = { skipped: 'error' }; }
      try { count(message, r); } catch { /* the counter never takes a report down with it */ }
      return r;
    })();
    active.add(p);
    try { return await p; } finally { active.delete(p); }
  }

  // The bugs channel. A new report from a member (not staff, not a bot, not a reply, not an edit, at least a sentence) is handed to the API, which answers it under the message; a recovery phrase or a key in it
  // is masked here, as for a flag. A ✅ reaction in that channel (or in any other channel everyone can read: see openChannel) is handed over with the roles of whoever added it; the API hears it only from the
  // people who may ask for a change.
  // Neither is counted in the tally, and neither ever throws. The text and the names are never logged.
  const track = (p) => { active.add(p); p.then(() => active.delete(p), () => active.delete(p)); return p; };
  const inBugs = (guildId, channelId) => !!cfg.bugsChannelId && String(guildId) === String(cfg.guildId) && String(channelId) === String(cfg.bugsChannelId);
  const bug = (m) => track((async () => {
    try {
      if (!m || !inBugs(m.guildId, m.channelId)) return { skipped: 'not the bugs channel' };
      if (m.authorBot || m.webhookId || m.system || m.edited || m.replyToId) return { skipped: 'not a new report' };
      if (config.botUserId && String(m.authorId) === String(config.botUserId)) return { skipped: 'own message' };
      if (isStaff(m)) return { skipped: 'staff' };
      const text = cutSnippet(redactSecrets(m.content), 1500), shots = Math.min(10, Math.max(0, Math.floor(Number(m.images)) || 0));
      if (text.length < (shots ? 8 : 30)) return { skipped: 'too short' };   // a screenshot is most of a report: a few words beside it are enough
      const r = await post({ guild: m.guildId, channel: m.channelId, message: m.id, author: { id: String(m.authorId), username: plain(m.authorUsername, 40) || 'unknown' }, text, ...(shots ? { images: shots } : {}) }, '/bugs/report');
      log(`bug report message=${m.id} author=${m.authorId} ${r.ok ? 'sent' : `FAILED status=${r.status || 'no answer'}`}`);
      return { sent: r.ok, status: r.status };
    } catch (e) { try { log(`bug error: ${plain(e?.message, 80)}`); } catch { /* the log itself failed */ } return { skipped: 'error' }; }
  })());

  // A message that tags the bot (its mention, written in the text: a reply that only pings it does not count) in the bugs channel or in a channel everyone can read is a request for a maintainer's eye. It goes to the
  // API's report route with `tag: true`: the API answers it under the message ("noted") and tells the review channel where it is, so a maintainer's ✅ finds it; and when the one who tags may ask for a change, the tag
  // is their ✅ on their own message and a run starts. The mention itself is taken out of the text, secrets are masked, and a tag in a ticket, ignored or private channel is not heard (as for a ✅).
  const tagged = (m) => track((async () => {
    try {
      const id = config.botUserId, raw = String(m?.content ?? '');
      if (!id || !cfg.bugsChannelId || !m || m.authorBot || m.webhookId || m.system || m.edited || String(m.guildId) !== String(cfg.guildId)) return { skipped: 'not a tag' };
      const mention = new RegExp(`<@!?${String(id).replace(/\D/g, '')}>`, 'g');
      if (!mention.test(raw)) return { skipped: 'not a tag' };
      if (String(m.authorId) === String(id)) return { skipped: 'own message' };
      const bugs = inBugs(m.guildId, m.channelId);
      if (!bugs && !(await openChannel({ channelId: m.channelId }))) { log(`bug tag ignored: the channel is not open to everyone message=${m.id} by=${m.authorId}`); return { skipped: 'not an open channel' }; }
      const text = cutSnippet(redactSecrets(raw.replace(mention, ' ')), 1500), shots = Math.min(10, Math.max(0, Math.floor(Number(m.images)) || 0));
      if (text.length < (shots ? 8 : 12)) return { skipped: 'too short' };   // a bare tag says nothing to look at
      const r = await post({ guild: m.guildId, channel: m.channelId, message: m.id, author: { id: String(m.authorId), username: plain(m.authorUsername, 40) || 'unknown', roles: (m.memberRoleIds || []).map(String).slice(0, 60) }, text, tag: true, ...(bugs ? {} : { open: true }), ...(shots ? { images: shots } : {}) }, '/bugs/report');
      log(`bug tag message=${m.id} by=${m.authorId} ${r.ok ? 'sent' : `FAILED status=${r.status || 'no answer'}`}${bugs ? '' : ' (not the bugs channel)'}`);
      return { sent: r.ok, status: r.status };
    } catch (e) { try { log(`bug error: ${plain(e?.message, 80)}`); } catch { /* the log itself failed */ } return { skipped: 'error' }; }
  })());

  // A bug report in a chat channel. Only a NEW message counts (not an edit, not a reply: a reply is part of a conversation, often somebody helping), from a member (not staff, not a bot), in a channel named in
  // WATCH_STRAY_CHANNELS (or a thread of one), and not one that tags the bot (that asks for a maintainer on purpose, and is answered as a tag). bugspot.mjs decides, on the text with secrets masked; a hit goes to
  // the API as a stray, with the masked start of the text and the words that matched. What is done about it (a count, a note to the moderators, later a warning) is the API's. The log carries ids only, never
  // the text; it never throws.
  const strayIds = new Map();                                           // message id -> true (a message is reported once)
  const stray = (m) => track((async () => {
    try {
      if (!cfg.strayChannels.size || !m || String(m.guildId) !== String(cfg.guildId)) return { skipped: 'not a stray channel' };
      const channel = String(m.channelId), parent = m.parentChannelId ? String(m.parentChannelId) : '';
      if (!cfg.strayChannels.has(channel) && !(parent && cfg.strayChannels.has(parent))) return { skipped: 'not a stray channel' };
      if (cfg.ignoreChannels.has(channel) || (parent && cfg.ignoreChannels.has(parent)) || inBugs(m.guildId, channel)) return { skipped: 'ignored channel' };
      const name = String(m.channelName ?? '').toLowerCase();
      if (name.startsWith('ticket-') || name.startsWith('closed-')) return { skipped: 'ignored channel' };
      if (m.authorBot || m.webhookId || m.system || m.edited || m.replyToId) return { skipped: 'not a new message' };
      if (config.botUserId && String(m.authorId) === String(config.botUserId)) return { skipped: 'own message' };
      if (isStaff(m)) return { skipped: 'staff' };
      const botId = String(config.botUserId ?? '').replace(/\D/g, '');
      if (botId && new RegExp(`<@!?${botId}>`).test(String(m.content ?? ''))) return { skipped: 'tags the bot' };
      if (strayIds.has(String(m.id))) return { skipped: 'already reported' };
      const text = redactSecrets(String(m.content ?? '')), shots = Math.min(10, Math.max(0, Math.floor(Number(m.images)) || 0)), seen = looksLikeBugReport(text, { images: shots });
      if (!seen.hit) return { skipped: 'not a report' };
      remember(strayIds, String(m.id), true);
      const joined = m.joinedTimestamp ? Math.max(0, (now() - Number(m.joinedTimestamp)) / 86400000) : null;
      const r = await post({ guild: m.guildId, channel, channelName: plain(name, 60), message: String(m.id), author: { id: String(m.authorId), username: plain(m.authorUsername, 40) || 'unknown', roles: (m.memberRoleIds || []).map(String).slice(0, 60) },
        snippet: cutSnippet(text, 300), matched: seen.matched, joinedDays: joined == null ? null : Math.round(joined * 10) / 10 }, '/mod/stray');
      log(`stray report message=${m.id} author=${m.authorId} channel=${channel} ${r.ok ? `sent handled=${r.handled || 'ok'}` : `FAILED status=${r.status || 'no answer'}`}`);
      return { sent: r.ok, status: r.status, handled: r.handled };
    } catch (e) { try { log(`stray error: ${plain(e?.message, 80)}`); } catch { /* the log itself failed */ } return { skipped: 'error' }; }
  })());

  // What goes along with a ✅: the checked message as it is NOW (an edit since the report counts), the few messages before and after it, and the message it replies to, so that a report spread
  // over several messages (a screenshot first, the words after) is read whole. Every text is masked here (a recovery phrase or a key never leaves this process), and a neighbour is left out when it is
  // from a bot, is not an ordinary message or reply, has nothing in it, is more than two hours away from the checked message, or the rules would flag it (a scam is not handed on as context).
  const NEAR_EACH = 3, NEAR_WINDOW_MS = 2 * 3600000, NEAR_TEXT = 400, REPORT_TEXT = 1500;
  const byId = (a, b) => (a.id.length - b.id.length) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);   // snowflakes, oldest first (no number is made of them)
  const shapeAround = (got) => {
    const m = got?.message; if (!m) return null;
    const t = now();
    const flagged = (n) => {
      try {
        const r = evaluate({ content: n.content, authorId: n.authorId, channelId: cfg.bugsChannelId, mentionCount: 0, hasEveryone: false },
          { isStaff: false, joinedDays: null, now: t, recent: null, allowInvites: cfg.allowInvites, allowHosts: cfg.allowHosts, config: { newMemberDays: cfg.newMemberDays } });
        return r.action === 'delete' || (r.action === 'flag' && !r.weakOnly);
      } catch { return true; }   // a message the rules cannot read is not handed on
    };
    const usable = (n, windowed) => !!n && !n.authorBot && !n.system && (n.type === 0 || n.type === 19) && !!(String(n.content ?? '').trim() || n.images?.length)
      && (!windowed || Math.abs((n.at || 0) - (m.at || 0)) <= NEAR_WINDOW_MS) && !flagged(n);
    const words = (n, max) => cutSnippet(redactSecrets(n.content), max), shots = (list) => (list || []).slice(0, 3).map(({ url, proxy, name, type, size, w, h }) => ({ url, ...(proxy ? { proxy } : {}), name, type, size, w, h }));
    const near = (rel, n) => ({ rel, id: String(n.id), author: String(n.authorId), at: n.at, text: words(n, NEAR_TEXT), images: shots(n.images) });
    const before = (got.before || []).filter((n) => usable(n, true)).sort(byId).slice(-NEAR_EACH), after = (got.after || []).filter((n) => usable(n, true)).sort(byId).slice(0, NEAR_EACH);
    const replied = got.replied && usable(got.replied, false) && !before.some((n) => n.id === got.replied.id) ? [got.replied] : [];
    return { message: { author: String(m.authorId), bot: !!m.authorBot, type: m.type, replyTo: m.replyToId || null, at: m.at, text: words(m, REPORT_TEXT), images: shots(m.images) },
      nearby: [...replied.map((n) => near('replied-to', n)), ...before.map((n) => near('before', n)), ...after.map((n) => near('after', n))] };
  };
  // never throws and never waits longer than aroundTimeoutMs: with nothing read the ✅ still goes over, with just its ids
  const gatherAround = async (e) => {
    if (typeof around !== 'function') return null;
    let timer;
    try {
      const got = await Promise.race([around(String(e.channelId), String(e.messageId)), new Promise((resolve) => { timer = setTimeout(() => resolve(null), cfg.aroundTimeoutMs); timer.unref?.(); })]);
      return shapeAround(got);
    } catch { return null; } finally { clearTimeout(timer); }
  };
  // Where a ✅ is heard: in the bugs channel always, and in any other channel of the server that EVERYONE can read (what is read from it, and what a pull request then says, was public there already), except an
  // ignored channel (review, log, quarantine, WATCH_IGNORE_CHANNELS, or a thread of one), a ticket, and a private channel or thread. WATCH_ASK_CHANNELS names channels that are heard though not everyone can
  // read them (the operator vouches for those). A channel that cannot be looked up is not heard.
  const openChannel = async (e) => {
    const id = String(e.channelId);
    if (cfg.ignoreChannels.has(id) || typeof where !== 'function') return false;
    let c = null; try { c = await where(id); } catch { c = null; }
    if (!c || (c.parentId && cfg.ignoreChannels.has(String(c.parentId)))) return false;
    if ([c.name, c.parentName].some((n) => /^(ticket|closed)-/i.test(String(n ?? '')))) return false;
    return c.open === true || cfg.askChannels.has(id) || (!!c.parentId && cfg.askChannels.has(String(c.parentId)));
  };
  // Who the API said may not ask: their ✅ are not sent again for ten minutes. A ✅ is a common reaction and is now heard in every open channel, so this keeps what the API hears to about one request a person.
  const denied = new Map(), DENY_MS = 10 * 60000, DENY_MAX = 500;
  const deny = (who) => { const t = now(); for (const [k, until] of denied) if (until <= t) denied.delete(k); if (denied.size >= DENY_MAX) denied.delete(denied.keys().next().value); denied.set(who, t + DENY_MS); };
  const approve = (e) => track((async () => {
    try {
      if (!e || e.emoji !== '✅' || !cfg.bugsChannelId || String(e.guildId) !== String(cfg.guildId)) return { skipped: 'not for us' };   // (no bugs channel set: none of the bugs flow happens, a ✅ anywhere included)
      if (config.botUserId && String(e.userId) === String(config.botUserId)) return { skipped: 'own reaction' };
      if ((denied.get(String(e.userId)) ?? 0) > now()) return { skipped: 'not allowed' };
      const bugs = inBugs(e.guildId, e.channelId);
      if (!bugs && !(await openChannel(e))) { log(`bug go-ahead ignored: the channel is not open to everyone message=${e.messageId} by=${e.userId}`); return { skipped: 'not an open channel' }; }
      // Two steps. The ✅ goes over first with just who added it (and the offer to read around it); the API hears only the people who may ask, and for one of them asks for the reading ({ need: 'around' }) when
      // the ✅ would start a run. Only then are the channel's messages read, so a stranger's ✅ costs nothing but one request, however often it is added and taken away.
      const body = { guild: e.guildId, channel: e.channelId, message: e.messageId, user: { id: String(e.userId), roles: (e.roleIds || []).map(String).slice(0, 60) }, ...(bugs ? {} : { open: true }) };
      let r = await post(typeof around === 'function' ? { ...body, canAround: true } : body, '/bugs/approve'), near = null;
      if (r.notAllowed) deny(String(e.userId));
      if (r.ok && r.need === 'around') { near = await gatherAround(e); r = await post({ ...body, ...(near ? { around: near } : {}) }, '/bugs/approve'); }
      log(`bug go-ahead message=${e.messageId} by=${e.userId} ${near ? `near=${near.nearby.length} images=${near.message.images.length + near.nearby.reduce((n, x) => n + x.images.length, 0)}` : 'near=none'} ${r.ok ? 'sent' : `FAILED status=${r.status || 'no answer'}`}${bugs ? '' : ' (not the bugs channel)'}`);
      return { sent: r.ok, status: r.status };
    } catch (err) { try { log(`bug error: ${plain(err?.message, 80)}`); } catch { /* the log itself failed */ } return { skipped: 'error' }; }
  })());

  // A new message, as index.mjs hands it over: read for moderation first, and only one the rules did not flag goes on to the bugs flow (a scam posted in the bugs channel is not thanked).
  async function message(m) { const r = await handle(m); if (!r?.rules?.length) { const b = await bug(m); if (b?.skipped) { const t = await tagged(m); if (t?.skipped) await stray(m); } } return r; }   // (a tag is looked at only when the message was not taken as a new report, and a stray only when it was neither)

  // resolves once every message that is being looked at has been dealt with (the service waits for this, briefly, when it is stopped)
  const drain = async () => { while (active.size) await Promise.allSettled([...active]); };
  return { handle, message, bug, tagged, stray, approve, isStaff, drain, takeTally };
}
