// worker/src/govern-feed.js: #govern gets one message and one thread for each NEW proposal, and a line in the thread when voting ends; and worker/src/nudger.js createBotThread, the call that makes the thread.
//   node --test tests/govern-feed.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeGovernFeed, announcement, GOV_STATE, MAX_PER_TICK, THREAD_TRIES, PENDING_MS } from '../worker/src/govern-feed.js';
import { createBotThread } from '../worker/src/nudger.js';

const CH = '1577270929120043059', hex = (n) => n.toString(16).padStart(64, '0');
const prop = (n, o = {}) => ({ id: hex(n), title: `Proposal ${n}`, body: `The body of proposal ${n}.`, category: 'treasury', created_at: 1_700_000_000 + n, voting_ends_at: 1_800_000_000 + n, status: 'active', ...o });
const memKv = () => { const m = new Map(); return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } }; };
function rig({ proposals = [], now = () => 1_700_000_000_000, sendOk = () => true, threadOk = () => true, ...over } = {}) {
  const kv = memKv(), sends = [], threads = [], logs = []; let n = 100, listed = proposals;
  const feed = makeGovernFeed({ kv, channel: CH, now, log: (l) => logs.push(l), listProposals: async () => (typeof listed === 'function' ? listed() : listed),
    send: async (channel, message) => { sends.push({ channel, message }); return sendOk(channel, message, sends.length) ? { ok: true, id: `m${++n}` } : { ok: false, status: 500 }; },
    thread: async (channel, messageId, name) => { threads.push({ channel, messageId, name }); return threadOk(threads.length) ? { ok: true, id: `t${messageId}` } : { ok: false, status: 403 }; }, ...over });
  return { feed, kv, sends, threads, logs, set: (l) => { listed = l; }, state: () => JSON.parse(kv.m.get(GOV_STATE) || '{}') };
}

test('a new open proposal gets one message in the channel, with its title, category, end time and link, and no way to ping anybody; and one thread on it, named by the title', async () => {
  const r = rig({ proposals: [prop(1)] }); const out = await r.feed.tick();
  assert.deepEqual([out.announced, out.threads], [1, 1]);
  const m = r.sends[0]; assert.equal(m.channel, CH);
  assert.equal(m.message.content, `**New proposal** · treasury\n**Proposal 1**\nThe body of proposal 1.\n\nVoting ends <t:1800000001:f> (<t:1800000001:R>) · <https://tacit.finance/govern/#${hex(1)}>\nTalk about it in the thread below: one proposal, one thread.`);
  assert.deepEqual(m.message.allowed_mentions, { parse: [] }); assert.equal(m.message.flags, 4, 'no link preview');
  assert.deepEqual(r.threads, [{ channel: CH, messageId: 'm101', name: 'Proposal 1' }]);
  assert.deepEqual(r.state().seen[hex(1)].m, 'm101'); assert.equal(r.state().seen[hex(1)].t, 'tm101');
});
test('the proposal is claimed before its message is sent (so a second tick, or a restart, cannot send it twice)', async () => {
  let during = null; const kv = memKv();
  const feed = makeGovernFeed({ kv, channel: CH, listProposals: async () => [prop(1)], send: async () => { during = JSON.parse(kv.m.get(GOV_STATE)).seen[hex(1)]; return { ok: true, id: 'm1' }; }, thread: async () => ({ ok: true, id: 't1' }) });
  await feed.tick(); assert.equal(during?.pending, true); assert.equal(JSON.parse(kv.m.get(GOV_STATE)).seen[hex(1)].m, 'm1', 'and the claim is replaced by what was done');
});
test('a proposal already announced is never announced again, whatever the tick', async () => {
  const r = rig({ proposals: [prop(1)] }); await r.feed.tick(); await r.feed.tick(); await r.feed.tick();
  assert.equal(r.sends.length, 1); assert.equal(r.threads.length, 1);
});
test('the first time, a proposal that is no longer open is left alone (nothing is posted for old news) and never announced later; an open one is', async () => {
  const r = rig({ proposals: [prop(1, { status: 'closed' }), prop(2, { status: 'ended' }), prop(3)] }); await r.feed.tick();
  assert.equal(r.sends.length, 1); assert.match(r.sends[0].message.content, /Proposal 3/);
  r.set([prop(1, { status: 'closed' }), prop(2, { status: 'ended' }), prop(3)]); await r.feed.tick(); assert.equal(r.sends.length, 1);
});
test(`at most ${MAX_PER_TICK} announcements a tick, the oldest first, and the rest on the next ticks`, async () => {
  const r = rig({ proposals: [5, 3, 1, 4, 2].map((n) => prop(n)) }); await r.feed.tick();
  assert.deepEqual(r.sends.map((x) => x.message.content.match(/Proposal (\d)/)[1]), ['1', '2', '3']);
  await r.feed.tick(); assert.deepEqual(r.sends.map((x) => x.message.content.match(/Proposal (\d)/)[1]), ['1', '2', '3', '4', '5']);
});
test('a message that could not be sent leaves no trace, so the next tick sends it (and the thread is not made without a message)', async () => {
  let ok = false; const r = rig({ proposals: [prop(1)], sendOk: () => ok }); const a = await r.feed.tick();
  assert.equal(a.announced, 0); assert.equal(r.threads.length, 0); assert.deepEqual(r.state().seen, {}); assert.ok(r.logs.some((l) => /was not sent/.test(l)));
  ok = true; await r.feed.tick(); assert.equal(r.sends.length, 2); assert.equal(r.threads.length, 1);
});
test(`a thread that could not be made is tried again on the next ticks, ${THREAD_TRIES} times in all, and the message is never sent again`, async () => {
  const r = rig({ proposals: [prop(1)], threadOk: () => false });
  for (let i = 0; i < THREAD_TRIES + 3; i++) await r.feed.tick();
  assert.equal(r.sends.length, 1); assert.equal(r.threads.length, THREAD_TRIES); assert.equal(r.state().seen[hex(1)].t, null);
  const ok = rig({ proposals: [prop(1)], threadOk: (i) => i >= 3 }); await ok.feed.tick(); await ok.feed.tick(); await ok.feed.tick();
  assert.equal(ok.threads.length, 3); assert.equal(ok.state().seen[hex(1)].t, 'tm101'); await ok.feed.tick(); assert.equal(ok.threads.length, 3, 'once there is a thread there is no more asking');
});
test('when voting on an announced proposal ends, one line goes into its thread; none for a proposal never announced, and none twice', async () => {
  const r = rig({ proposals: [prop(1)] }); await r.feed.tick(); assert.equal(r.sends.length, 1);
  r.set([prop(1, { status: 'ended' }), prop(2, { status: 'ended' })]); await r.feed.tick();
  assert.equal(r.sends.length, 2); assert.equal(r.sends[1].channel, 'tm101'); assert.equal(r.sends[1].message.content, `**Voting has ended.** The result is on the proposal page: <https://tacit.finance/govern/#${hex(1)}>`);
  assert.deepEqual(r.sends[1].message.allowed_mentions, { parse: [] });
  await r.feed.tick(); await r.feed.tick(); assert.equal(r.sends.length, 2);
  r.set([prop(1, { status: 'closed' })]); await r.feed.tick(); assert.equal(r.sends.length, 2, 'closing after ending says nothing more');
});
test('a closing line that could not be sent is tried again', async () => {
  let ok = true; const r = rig({ proposals: [prop(1)], sendOk: (c, m, i) => (i === 1 ? true : ok) }); await r.feed.tick();
  r.set([prop(1, { status: 'ended' })]); ok = false; await r.feed.tick(); assert.equal(r.sends.length, 2); ok = true; await r.feed.tick(); assert.equal(r.sends.length, 3);
});
test('a proposal\'s words are anyone\'s: no mention, no link, no code mark gets through, the title is cut to 90 and the excerpt to 300, an empty title is named', async () => {
  const r = rig({ proposals: [prop(1, { title: '@everyone `rm -rf` https://evil.example/x ' + 'T'.repeat(200), body: `Hello @here <@123456789012345678> see https://evil.example/y\n\n\n${'long '.repeat(200)}`, category: '@everyone' }), prop(2, { title: '   ', body: '' })] }); await r.feed.tick();
  const a = r.sends[0].message.content, b = r.sends[1].message.content;
  assert.ok(!/@everyone|@here|evil\.example|`/.test(a.replace(/@\u200b(everyone|here)/g, '')) && /\[link\]/.test(a) && a.length <= 1900, a);
  assert.ok(r.threads[0].name.length <= 90 && !/evil\.example|`/.test(r.threads[0].name));
  assert.ok(a.split('\n')[2].length <= 301, 'the excerpt is cut');
  assert.match(b, /\*\*Untitled proposal\*\*/); assert.equal(r.threads[1].name, 'Untitled proposal'); assert.ok(!/\n\n\n/.test(b), 'no empty body leaves a double gap');
});
test('with no channel set, or nothing to read, or a failing read, nothing is sent and the tick never throws', async () => {
  const off = rig({ proposals: [prop(1)], channel: '' }); assert.deepEqual(await off.feed.tick(), { skipped: 'no channel' }); assert.equal(off.sends.length, 0);
  const none = rig({ proposals: [] }); assert.equal((await none.feed.tick()).ok, true); assert.equal(none.sends.length, 0);
  const bad = rig({ proposals: () => { throw new Error('kv down'); } }); const o = await bad.feed.tick(); assert.equal(o.ok, false); assert.ok(bad.logs.some((l) => /kv down/.test(l)));
  const junk = rig({ proposals: [null, { ...prop(1), id: 'nothex' }, { ...prop(2), id: hex(255).toUpperCase() }, { ...prop(3), id: hex(3).slice(1) }, prop(8)] }); await junk.feed.tick(); assert.equal(junk.sends.length, 1);
});
test('a proposal claimed but never finished (the process stopped) is tried again once the claim is old; a fresh claim is left alone; two ticks at once post once', async () => {
  let t = 1_700_000_000_000; const r = rig({ proposals: [prop(1)], now: () => t });
  r.kv.m.set(GOV_STATE, JSON.stringify({ seen: { [hex(1)]: { pending: true, at: t } } })); await r.feed.tick(); assert.equal(r.sends.length, 0, 'a fresh claim');
  t += PENDING_MS + 1000; await r.feed.tick(); assert.equal(r.sends.length, 0, 'the old claim is dropped on this tick'); await r.feed.tick(); assert.equal(r.sends.length, 1, 'and the proposal is sent on the next');
  const two = rig({ proposals: [prop(1)] }); await Promise.all([two.feed.tick(), two.feed.tick()]); assert.equal(two.sends.length, 1);
});
test('the memory of what was seen is bounded', async () => {
  const many = Array.from({ length: 450 }, (_, i) => prop(i + 1, { status: 'closed' })), r = rig({ proposals: many }); await r.feed.tick();
  assert.ok(Object.keys(r.state().seen).length <= 400);
});

test('createBotThread: a public thread on the message, a week long, its name cut to 100; a server that will not take a week is asked for a day; failures are returned, never thrown', async () => {
  const calls = []; const mk = (answers) => async (url, init) => { calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization }); const a = answers.shift(); if (a instanceof Error) throw a; return { ok: a.status < 300, status: a.status, json: async () => a.json || {} }; };
  const env = { DISCORD_BOT_TOKEN: 'tok' };
  assert.deepEqual(await createBotThread(env, CH, '555', `${'x '.repeat(80)}`, mk([{ status: 201, json: { id: '777' } }])), { ok: true, id: '777' });
  assert.equal(calls[0].url, `https://discord.com/api/v10/channels/${CH}/messages/555/threads`); assert.equal(calls[0].auth, 'Bot tok'); assert.equal(calls[0].body.auto_archive_duration, 10080); assert.ok(calls[0].body.name.length <= 100);
  calls.length = 0; assert.deepEqual(await createBotThread(env, CH, '555', 'name', mk([{ status: 400, json: { message: 'bad duration' } }, { status: 201, json: { id: '778' } }])), { ok: true, id: '778' });
  assert.deepEqual(calls.map((c) => c.body.auto_archive_duration), [10080, 1440]);
  assert.deepEqual(await createBotThread(env, CH, '555', 'name', mk([{ status: 403, json: { message: 'Missing Permissions' } }])), { ok: false, status: 403, error: 'Missing Permissions' });
  assert.deepEqual(await createBotThread(env, CH, '555', 'name', mk([new Error('down')])), { ok: false, status: 0, error: 'discord did not answer' });
  calls.length = 0; assert.equal((await createBotThread(env, CH, '555', 'name', mk([{ status: 400 }, { status: 400, json: { message: 'no' } }]))).ok, false); assert.equal(calls.length, 2, 'two tries and no more');
  assert.equal((await createBotThread(env, CH, '555', '   ', mk([{ status: 201, json: { id: '1' } }]))).ok, true); assert.equal(calls.at(-1).body.name, 'thread');
});
