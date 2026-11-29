// The message watcher's brain: given one message (a plain object, built from a Discord message by index.mjs), decide whether a moderator should see it and, if so, REPORT it to the API.
// It never acts on Discord itself: no deleting, no timeouts, no replies. The API decides (and by default only flags). Fail open: if anything breaks, the message is simply not reported,
// and handle() never throws.
//
// message: { id, guildId, channelId, channelName, content, authorId, authorUsername, authorBot, webhookId, system, joinedTimestamp, memberRoleIds, memberPermissions (bigint as a string),
//            mentionUserIds, mentionsEveryone, edited }
// config:  { guildId, apiUrl, secret, botUserId (may be set later), modUserIds, modRoleIds, ignoreChannels (Set), newMemberDays, allowInvites (Set), retryDelayMs, apiTimeoutMs }
// The report goes to POST {apiUrl}/mod/flag with the bearer secret; see README.md for the body.
import { createHash } from 'node:crypto';
import { evaluate, makeTracker } from './rules.mjs';

// anyone holding one of these is staff as far as the watcher goes: administrator, kick, ban, manage channels / server / messages / roles, moderate members
const STAFF_MASK = 8n | 2n | 4n | 16n | 32n | 8192n | (1n << 28n) | (1n << 40n);
const MODEL_LABELS = { scam: 'the model thinks this is a scam', manipulation: 'the model thinks this is market manipulation', fud: 'the model thinks this is FUD', harassment: 'the model thinks this is harassment' };
const MAX_REMEMBERED = 5000, MAX_QUEUED = 10;

// Plain text for a report: control characters become spaces, whitespace collapses, lone halves of an emoji are repaired, and the cut is by CODE POINT so no emoji is ever split.
export const cutSnippet = (content, max = 300) => {
  const clean = String(content ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�').replace(/\s+/g, ' ').trim();
  return Array.from(clean).slice(0, max).join('');
};
const plain = (s, max) => Array.from(String(s ?? '')).filter((c) => /[\p{L}\p{N}\p{M} ._-]/u.test(c)).slice(0, max).join('').trim();

export function makeWatcher({ config, fetchImpl = fetch, judge = null, now = Date.now, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const cfg = { newMemberDays: 7, retryDelayMs: 500, apiTimeoutMs: 8000, modUserIds: [], modRoleIds: [], ignoreChannels: new Set(), allowInvites: new Set(), allowHosts: new Set(), ...config };
  const tracker = makeTracker();
  const reportedIds = new Map();                                        // message id -> Set of reason sets sent
  const lanes = new Map();                                              // author|reasons -> { tail: the last report queued for that person, depth: how many are waiting }
  const judgedText = new Map();                                         // message id -> fingerprint of the text the model was last asked about (an unchanged edit is not asked again)
  const fingerprint = (s) => createHash('sha256').update(String(s)).digest('base64').slice(0, 22);
  let lastRefusal = 0;
  const remember = (map, key, value) => { map.delete(key); map.set(key, value); while (map.size > MAX_REMEMBERED) map.delete(map.keys().next().value); };

  const isStaff = (m) => {
    if (cfg.modUserIds.includes(String(m.authorId)) || (m.memberRoleIds || []).some((r) => cfg.modRoleIds.includes(String(r)))) return true;
    try { return (BigInt(m.memberPermissions || 0) & STAFF_MASK) !== 0n; } catch { return false; }
  };

  // One person's reports for the same reasons go out one at a time. The API treats a second report about the same person and offence as part of the first notice (so Remove takes every
  // message down, and automatic removal sees each one), but it can only do that once the first notice exists: two sent together would each make their own. Dropping the later ones instead
  // would leave a spammer's second and third message standing. More than MAX_QUEUED waiting for one person is a flood the API would not keep either.
  async function inLane(key, work) {
    const lane = lanes.get(key) || { tail: Promise.resolve(), depth: 0 };
    if (lane.depth >= MAX_QUEUED) return { skipped: 'repeat' };
    lane.depth++; lanes.set(key, lane);
    const run = lane.tail.then(work);
    lane.tail = run.catch(() => {});                                    // the next one goes whether or not this one failed
    try { return await run; } finally { if (--lane.depth === 0 && lanes.get(key) === lane) lanes.delete(key); }
  }

  // one POST; a network error or a 5xx is tried once more, a 4xx never
  async function post(body) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchImpl(`${String(cfg.apiUrl).replace(/\/+$/, '')}/mod/flag`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.secret}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.apiTimeoutMs) });
        if (res.status >= 500) { if (attempt === 0) { await sleep(cfg.retryDelayMs); continue; } return { ok: false, status: res.status }; }
        let json = null; try { json = await res.json(); } catch { /* no body */ }
        return { ok: res.ok, status: res.status, handled: typeof json?.handled === 'string' ? json.handled.replace(/[^a-z-]/gi, '').slice(0, 20) : undefined };
      } catch { if (attempt === 0) { await sleep(cfg.retryDelayMs); continue; } return { ok: false, status: 0 }; }
    }
    return { ok: false, status: 0 };
  }

  async function inner(m) {
    if (!m || m.guildId !== cfg.guildId || m.authorBot || m.webhookId || m.system) return { skipped: 'not for us' };
    if (config.botUserId && String(m.authorId) === String(config.botUserId)) return { skipped: 'own message' };   // (read live: the id is learned when the connection is ready)
    const name = String(m.channelName ?? '').toLowerCase();
    if (cfg.ignoreChannels.has(String(m.channelId)) || name.startsWith('ticket-') || name.startsWith('closed-')) return { skipped: 'ignored channel' };
    if (!String(m.content ?? '').trim() || isStaff(m)) return { skipped: 'empty or staff' };

    const t = now(), joined = m.joinedTimestamp ? Math.max(0, (t - Number(m.joinedTimestamp)) / 86400000) : null;
    const msg = { content: m.content, authorId: m.authorId, channelId: m.channelId, mentionCount: new Set(m.mentionUserIds || []).size, hasEveryone: !!m.mentionsEveryone };
    // an edit is looked at again, but it is not counted twice as a repeat
    let result = evaluate(msg, { isStaff: false, joinedDays: joined, now: t, recent: m.edited ? null : tracker, allowInvites: cfg.allowInvites, allowHosts: cfg.allowHosts, config: { newMemberDays: cfg.newMemberDays } });

    if (result.action === 'model' && judge) {
      const fp = fingerprint(m.content);
      if (judgedText.get(m.id) === fp) return { skipped: 'already judged' };
      remember(judgedText, m.id, fp);                                   // before the call, so an edit that arrives while the model is thinking is not asked twice
      const v = await judge(m.content, { messageId: m.id, channelName: name, joinedDays: joined });
      if (v && v.label !== 'fine') {
        const why = plain(v.reason, 80);
        result = { action: 'flag', severity: v.label === 'scam' ? 'high' : 'normal', reasons: [{ id: `model-${v.label}`, label: `${MODEL_LABELS[v.label]}${why ? `: ${why}` : ''}`, source: 'model', confidence: Math.round(v.confidence * 100) / 100 }] };
      } else result = { action: 'none', severity: 'normal', reasons: [] };
    }
    if (!result.reasons.length) return { skipped: 'nothing to report' };

    // the same message with the same reasons (an edit) is reported once; another message from the same person is a report of its own, and the API folds it into the first notice
    const set = result.reasons.map((r) => r.id).sort().join(',');
    if (reportedIds.get(m.id)?.has(set)) return { skipped: 'already reported' };

    const body = { guild: m.guildId, channel: m.channelId, channelName: plain(name, 60), message: m.id, author: { id: String(m.authorId), username: plain(m.authorUsername, 40) || 'unknown' },
      snippet: cutSnippet(m.content), action: result.action === 'delete' ? 'delete' : 'flag', severity: result.severity, reasons: result.reasons, joinedDays: joined == null ? null : Math.round(joined * 10) / 10 };
    const ids = result.reasons.map((x) => x.id).join('+');
    return inLane(`${m.authorId}|${set}`, async () => {
      if (reportedIds.get(m.id)?.has(set)) return { skipped: 'already reported' };   // the same message, sent again while this one was waiting its turn
      const r = await post(body);
      if (r.ok) {
        remember(reportedIds, m.id, new Set([...(reportedIds.get(m.id) || []), set]));
        log(`reported rules=${ids} action=${body.action} severity=${body.severity} message=${m.id} channel=${m.channelId} author=${m.authorId} handled=${r.handled || 'ok'}`);
      } else {
        log(`report FAILED rules=${ids} message=${m.id} status=${r.status || 'no answer'}`);
        if ((r.status === 401 || r.status === 503 || r.status === 400) && t - lastRefusal > 60000) { lastRefusal = t; log(r.status === 401 ? 'the API refused the secret: check MOD_WATCH_SECRET on both services' : r.status === 503 ? 'the API says the watcher is not enabled on its side (MOD_WATCH_SECRET unset there)' : 'the API refused the report as invalid: the two services may be on different versions'); }
      }
      return { reported: r.ok, status: r.status, rules: result.reasons.map((x) => x.id), action: body.action };
    });
  }

  // never throws: a failure anywhere means this message is not reported, and nothing else
  async function handle(message) {
    try { return await inner(message); } catch (e) { try { log(`watch error: ${plain(e?.message, 80)}`); } catch { /* the log itself failed */ } return { skipped: 'error' }; }
  }
  return { handle, isStaff };
}
