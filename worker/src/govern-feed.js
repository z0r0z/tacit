// #govern: every NEW proposal gets one message and its own thread, so a proposal is talked about in one place and the channel stays readable. When voting on a proposal ends, one line says so inside its
// thread. A tick (the API's cron, every few minutes) reads the proposals, and for each one the channel has not seen:
//   - first time ever: proposals that are no longer open are marked seen and left alone (a channel opened late is not flooded with old news); open ones are announced;
//   - at most `max` announcements a tick, oldest first;
//   - the message and the thread are made one after the other, and what was done is kept after each step: a message that went out is never sent twice, a thread that could not be made is tried again on
//     the next ticks (up to five times, then left), and a send that failed leaves no trace so the next tick tries it again.
// A proposal's words are anyone's (a TAC holder writes them): they are cleaned before they are posted (no link, no mention, no code mark), and nothing in the message can ping anybody.
// Off unless GOVERN_CHANNEL_ID is set. Nothing here ever throws into the cron.
import { clean } from './nudger.js';

export const GOV_STATE = 'govfeed:state', MAX_PER_TICK = 3, THREAD_TRIES = 5, PENDING_MS = 30 * 60000, KEEP_IDS = 400;
const ID = /^[0-9a-f]{64}$/;
const excerpt = (s, n) => { const t = clean(s, 4000).replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

// The text of an announcement (at most 2000 characters, as Discord takes).
export function announcement(p, link) {
  const title = clean(p.title, 90) || 'Untitled proposal', cat = clean(p.category, 24), body = excerpt(p.body, 300), ends = Number(p.voting_ends_at);
  return [`**New proposal**${cat ? ` · ${cat}` : ''}`, `**${title}**`, body, '', `${ends > 0 ? `Voting ends <t:${Math.floor(ends)}:f> (<t:${Math.floor(ends)}:R>) · ` : ''}<${link}>`, 'Talk about it in the thread below: one proposal, one thread.'].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n').slice(0, 1900);
}

// kv: { get, put }; listProposals() -> the public views; send(channel, message) -> { ok, id }; thread(channel, messageId, name) -> { ok, id }
export function makeGovernFeed({ kv, listProposals, send, thread, channel, link = (id) => `https://tacit.finance/govern/#${id}`, now = Date.now, log = () => {}, max = MAX_PER_TICK }) {
  const load = async () => { try { const s = JSON.parse((await kv.get(GOV_STATE)) || 'null'); return s && typeof s === 'object' && s.seen && typeof s.seen === 'object' ? s : { seen: {} }; } catch { return { seen: {} }; } };
  const save = async (s) => {
    const ids = Object.keys(s.seen); if (ids.length > KEEP_IDS) for (const id of ids.sort((a, b) => (s.seen[a].at || 0) - (s.seen[b].at || 0)).slice(0, ids.length - KEEP_IDS)) delete s.seen[id];
    await kv.put(GOV_STATE, JSON.stringify(s));
  };
  let busy = false;
  async function tick() {
    if (!channel) return { skipped: 'no channel' };
    if (busy) return { skipped: 'busy' };
    busy = true;
    try {
      const list = (await listProposals()).filter((p) => p && ID.test(String(p.id))).sort((a, b) => (a.created_at || 0) - (b.created_at || 0)), s = await load(), t = now();
      let posted = 0, changed = false; const done = { announced: 0, threads: 0, closed: 0 };
      for (const p of list) {
        const seen = s.seen[p.id], open = p.status === 'active';
        if (!seen) {
          if (!open) { s.seen[p.id] = { silent: true, at: t }; changed = true; continue; }
          if (posted >= max) continue;
          posted++; s.seen[p.id] = { pending: true, at: t }; await save(s);   // claimed before the send, so a second tick right behind this one posts nothing
          const m = await send(channel, { content: announcement(p, link(p.id)), allowed_mentions: { parse: [] }, flags: 4 });
          if (!m?.ok || !m.id) { delete s.seen[p.id]; await save(s); log(`govern feed: the message for a proposal was not sent (${m?.status || 'no answer'})`); continue; }
          s.seen[p.id] = { m: String(m.id), t: null, tries: 0, at: t }; await save(s); done.announced++;
          const th = await thread(channel, m.id, clean(p.title, 90) || 'Untitled proposal');
          s.seen[p.id].tries = 1; if (th?.ok && th.id) { s.seen[p.id].t = String(th.id); done.threads++; } else log(`govern feed: no thread for a proposal yet (${th?.status || 'no answer'})`);
          await save(s); continue;
        }
        if (seen.pending && t - (seen.at || 0) > PENDING_MS) { delete s.seen[p.id]; changed = true; continue; }   // a claim that never finished: tried again next tick
        if (seen.m && !seen.t && (seen.tries || 0) < THREAD_TRIES) {
          const th = await thread(channel, seen.m, clean(p.title, 90) || 'Untitled proposal'); seen.tries = (seen.tries || 0) + 1; changed = true;
          if (th?.ok && th.id) { seen.t = String(th.id); done.threads++; }
        }
        if (seen.t && !seen.ended && !open) {
          const r = await send(seen.t, { content: `**Voting has ended.** The result is on the proposal page: <${link(p.id)}>`, allowed_mentions: { parse: [] }, flags: 4 });
          if (r?.ok) { seen.ended = true; changed = true; done.closed++; }
        }
      }
      if (changed) await save(s);
      return { ok: true, ...done };
    } catch (e) { log(`govern feed: ${String(e?.message || e).slice(0, 120)}`); return { ok: false, error: 'failed' }; }
    finally { busy = false; }
  }
  return { tick };
}
