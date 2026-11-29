// The commit feed (tools/commit-feed.mjs and .github/workflows/commit-feed.yml): what a message is, what is neutralised, how a post is retried, that a webhook address never leaks into an
// error, and that the workflow never puts event text where a shell could read it. Plain-English fixtures only.
// Run: node tests/commit-feed.test.mjs   (offline, instant)
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { oneLine, escapeMd, feedLines, buildMessages, post, main, WEBHOOK_RE, INVISIBLE, MAX_CHARS, MAX_MESSAGES, SUPPRESS_EMBEDS, SUPPRESS_NOTIFICATIONS } from '../tools/commit-feed.mjs';

let pass = 0, fail = 0;
const ok = (name, cond, detail) => { if (cond) { pass++; console.log(`  ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}${detail !== undefined ? ` - ${JSON.stringify(detail)}` : ''}`); } };
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = 'https://github.com/z0r0z/tacit';
const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcDEFghi_JKL-0123456789mnopqrstuv';
const id = (n) => `${n.toString(16).padStart(8, '0')}${'ab12'.repeat(8)}`;                      // a 40-character commit id
const push = (messages, over = {}) => ({ ref: 'refs/heads/main', repository: { html_url: REPO, default_branch: 'main' }, compare: `${REPO}/compare/aaaa...bbbb`,
  commits: messages.map((message, i) => ({ id: id(i + 1), message, url: 'https://evil.example/x' })), ...over });
const lineOf = (n, text) => `[${id(n).slice(0, 7)}](<${REPO}/commit/${id(n)}>) ${text}`;
const noInvisible = (s) => !new RegExp(INVISIBLE.source).test(s);
const BIDI = String.fromCodePoint(0x202e), ZW = String.fromCodePoint(0x200b), BOM = String.fromCodePoint(0xfeff), EMOJI = String.fromCodePoint(0x1f600);

// ---- the webhook address
ok('a Discord webhook address is accepted, on either Discord host', WEBHOOK_RE.test(HOOK) && WEBHOOK_RE.test(HOOK.replace('discord.com', 'discordapp.com')));
ok('anything else is refused: plain http, another host, a look-alike host, a longer path, a query, no token, a host smuggled into the path',
  ['http://discord.com/api/webhooks/123456789012345678/abcDEFghi_JKL-0123456789mnopqrstuv', 'https://discord.com.evil.example/api/webhooks/123456789012345678/abcDEFghi_JKL-0123456789mnopqrstuv', `${HOOK}/x`, `${HOOK}?wait=true`,
    'https://discord.com/api/webhooks/123456789012345678/', 'https://discord.com/api/webhooks/123/abcDEFghi_JKL-0123456789mnopqrstuv', `https://evil.example/${HOOK}`, ''].every((u) => !WEBHOOK_RE.test(u)));

// ---- one line of text
ok('only the first line of a commit message is used, whitespace is collapsed, nothing or undefined is empty', oneLine('first line\n\nthe body goes on') === 'first line' && oneLine('  a \t  b  ') === 'a b' && oneLine('') === '' && oneLine(undefined) === '');
{ const sneaky = oneLine(`pa${BIDI}ss${ZW}word${BOM}!`);
  ok('control characters and the invisible ones that disguise text (bidirectional override, zero-width, byte order mark) are dropped', noInvisible(sneaky) && sneaky === 'pa ss word !', sneaky); }
{ const long = oneLine('x'.repeat(300)), cut = oneLine(`${'a'.repeat(190)}${EMOJI.repeat(20)}`);
  ok('a long line is cut to 200 characters ending in three dots, by code point: no emoji is split in half', long.length === 200 && long.endsWith('...') && Array.from(cut).length === 200 && cut.endsWith('...') && [...cut].every((c) => { const k = c.codePointAt(0); return k < 0xd800 || k > 0xdfff; }), { long: long.length, cut: Array.from(cut).length }); }
ok('what would turn text into markup, a link or a mention is escaped: * _ ~ | ` < > [ ] and the backslash', escapeMd('a_b *c* ~d~ |e| `f` <@123> [x](y) \\') === 'a\\_b \\*c\\* \\~d\\~ \\|e\\| \\`f\\` \\<@123\\> \\[x\\](y) \\\\');

// ---- the lines of a push
{ const m = buildMessages(push(['first commit line', 'second commit\n\nwith a longer body', 'third commit line']));
  ok('a push of three commits is one message, one line per commit in the order pushed, the first line of each message, the link built from the repository and the commit id',
    m.length === 1 && m[0] === [lineOf(1, 'first commit line'), lineOf(2, 'second commit'), lineOf(3, 'third commit line')].join('\n'), m);
  ok('the payload\'s own url field is never used', !m[0].includes('evil.example')); }
{ const [m] = buildMessages(push(['@everyone <@123> [click](http://evil.example) _under_ `code`']));
  const text = m.slice(m.indexOf('>) ') + 3);
  ok('a commit message cannot make a mention, a link, a channel link or markup: each of them is escaped', !/(^|[^\\])<[@#!&:]/.test(text) && !/(^|[^\\])\[/.test(text) && !/(^|[^\\])[_`]/.test(text), text); }
ok('nothing to post when it is not the default branch, a tag, a deleted branch, no commits, only commits without a proper id, a repository that is not on GitHub, or no repository',
  [push(['x'], { ref: 'refs/heads/some-branch' }), push(['x'], { ref: 'refs/tags/v1' }), push(['x'], { deleted: true }), push([]), { ...push(['x']), commits: [{ id: 'not-a-sha', message: 'x' }] },
    push(['x'], { repository: { html_url: 'https://evil.example/o/r', default_branch: 'main' } }), push(['x'], { repository: undefined }), undefined, null].every((e) => buildMessages(e).length === 0));
ok('the branch is the repository\'s default branch, not a fixed name', buildMessages(push(['x'], { ref: 'refs/heads/trunk', repository: { html_url: REPO, default_branch: 'trunk' } })).length === 1 && buildMessages(push(['x'], { repository: { html_url: REPO, default_branch: 'trunk' } })).length === 0);
{ const l = feedLines(push(Array.from({ length: 13 }, (_, i) => `commit number ${i + 1}`)));
  ok('thirteen commits show the first ten and "+3 more" linking to the compare page', l.length === 11 && l[10] === `[+3 more](<${REPO}/compare/aaaa...bbbb>)` && l[9].endsWith('commit number 10'), l.slice(9));
  const bare = feedLines(push(Array.from({ length: 13 }, () => 'x'), { compare: 'https://evil.example/c' }));
  ok('and a compare address that is not GitHub\'s is left out: just "+3 more"', bare[10] === '+3 more'); }
ok('a forced push says so', feedLines(push(['x'], { forced: true })).at(-1) === '(forced push)' && !feedLines(push(['x'])).includes('(forced push)'));
ok('a commit with an empty message still gets a line', feedLines(push(['']))[0] === lineOf(1, '(no message)'));
{ const heavy = Array.from({ length: 10 }, () => '*'.repeat(300)), m = buildMessages(push(heavy)), one = buildMessages(push(heavy), { maxMessages: 1 });
  ok('even ten lines that each double in size when escaped fit messages of at most 1900 characters, and a push never makes more than three', m.length >= 2 && m.length <= MAX_MESSAGES && m.every((x) => x.length <= MAX_CHARS), m.map((x) => x.length));
  ok('what does not fit is counted: with room for one message the last line says "+N more" and the message still fits', one.length === 1 && /\n\+\d+ more$/.test(one[0]) && one[0].length <= MAX_CHARS, one[0].slice(-40)); }

// ---- posting
const res = (status, body, headers = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('no body'); return body; }, headers: { get: (k) => headers[k.toLowerCase()] ?? null } });
const fakeFetch = (answers) => { const calls = []; const f = async (url, init) => { calls.push({ url, init }); const a = answers[Math.min(calls.length - 1, answers.length - 1)]; if (a instanceof Error) throw a; return a; }; f.calls = calls; return f; };
{ const f = fakeFetch([res(204)]); await post(HOOK, 'hello', { fetchImpl: f, sleep: async () => {} }); const { url, init } = f.calls[0], body = JSON.parse(init.body);
  ok('a post is one POST of JSON to the webhook address, with no mention allowed anywhere, link previews off and no notification (silent)', f.calls.length === 1 && url === HOOK && init.method === 'POST' && init.headers['content-type'] === 'application/json' && body.content === 'hello' && Array.isArray(body.allowed_mentions?.parse) && body.allowed_mentions.parse.length === 0 && body.flags === 4100 && (body.flags & 4) === 4 && (body.flags & 4096) === 4096, body); }
ok('the two flags are Discord\'s own: SUPPRESS_EMBEDS is 1 << 2 and SUPPRESS_NOTIFICATIONS is 1 << 12', SUPPRESS_EMBEDS === 1 << 2 && SUPPRESS_NOTIFICATIONS === 1 << 12);
{ const sleeps = [], f = fakeFetch([res(429, { retry_after: 1.5 }), res(204)]); await post(HOOK, 'x', { fetchImpl: f, sleep: async (ms) => { sleeps.push(ms); } });
  ok('a 429 is waited out for as long as Discord says, then tried again', f.calls.length === 2 && sleeps.join() === '1500', sleeps);
  const s2 = [], f2 = fakeFetch([res(429, { retry_after: 60 }), res(204)]); await post(HOOK, 'x', { fetchImpl: f2, sleep: async (ms) => { s2.push(ms); } });
  ok('but never longer than ten seconds', s2.join() === '10000', s2);
  const f3 = fakeFetch([res(429, { retry_after: 0.5 })]); let err3 = null; await post(HOOK, 'x', { fetchImpl: f3, sleep: async () => {} }).catch((e) => { err3 = e; });
  ok('and after three waits it gives up with the status', f3.calls.length === 4 && /Discord answered 429/.test(err3?.message), { calls: f3.calls.length, err: err3?.message }); }
{ const f = fakeFetch([res(502), res(204)]); await post(HOOK, 'x', { fetchImpl: f, sleep: async () => {} });
  ok('a 5xx is tried once more', f.calls.length === 2);
  const f2 = fakeFetch([res(500)]); let e2 = null; await post(HOOK, 'x', { fetchImpl: f2, sleep: async () => {} }).catch((e) => { e2 = e; });
  ok('and twice in a row is an error naming the status and nothing of the address', f2.calls.length === 2 && e2?.message === 'Discord answered 500' && !e2.message.includes('abcDEF'));
  const f3 = fakeFetch([res(400, { message: 'bad' })]); let e3 = null; await post(HOOK, 'x', { fetchImpl: f3, sleep: async () => {} }).catch((e) => { e3 = e; });
  ok('any other refusal stops at once, without a retry', f3.calls.length === 1 && e3?.message === 'Discord answered 400');
  const f4 = fakeFetch([new Error(`connect failed to ${HOOK}`)]); let e4 = null; await post(HOOK, 'x', { fetchImpl: f4, sleep: async () => {} }).catch((e) => { e4 = e; });
  ok('a network error is tried once more, and then says "could not be reached" without repeating whatever the network error said (it may carry the address)', f4.calls.length === 2 && e4?.message === 'Discord could not be reached' && !e4.message.includes('discord.com'));
  const f5 = fakeFetch([new Error('reset'), res(204)]); await post(HOOK, 'x', { fetchImpl: f5, sleep: async () => {} });
  ok('and one that clears on the second try posts', f5.calls.length === 2); }

// ---- main
const hookEnv = { DISCORD_COMMITS_WEBHOOK: HOOK, GITHUB_EVENT_PATH: '/event.json' };
{ const f = fakeFetch([res(204)]), logs = []; const r = await main({ env: { GITHUB_EVENT_PATH: '/event.json' }, read: () => { throw new Error('should not be read'); }, fetchImpl: f, log: (l) => logs.push(l) });
  ok('without the webhook secret nothing is read and nothing is posted, and the run passes (so this can merge before the channel exists)', r.posted === 0 && r.skipped === 'no webhook' && f.calls.length === 0 && /not set/.test(logs.join())); }
{ let err = null; await main({ env: { DISCORD_COMMITS_WEBHOOK: 'https://evil.example/hook-SECRETVALUE', GITHUB_EVENT_PATH: '/e' }, read: () => '{}', fetchImpl: fakeFetch([res(204)]), log: () => {} }).catch((e) => { err = e; });
  ok('a secret that is not a Discord webhook address is an error, and the value is not repeated', /not a Discord webhook address/.test(err?.message) && !err.message.includes('SECRETVALUE')); }
{ const f = fakeFetch([res(204)]), logs = []; const r = await main({ env: hookEnv, read: (p) => (p === '/event.json' ? JSON.stringify(push(['one', 'two'])) : ''), fetchImpl: f, sleep: async () => {}, log: (l) => logs.push(l) });
  ok('a push of two commits is read from the event file and posted as one message', r.posted === 1 && f.calls.length === 1 && JSON.parse(f.calls[0].init.body).content === [lineOf(1, 'one'), lineOf(2, 'two')].join('\n') && /posted 1 message/.test(logs.join())); }
{ const f = fakeFetch([res(204)]); const r = await main({ env: hookEnv, read: () => JSON.stringify(push(['x'], { ref: 'refs/heads/feature' })), fetchImpl: f, log: () => {} });
  ok('a push to another branch posts nothing', r.posted === 0 && r.skipped === 'nothing to post' && f.calls.length === 0); }
{ let err = null; await main({ env: hookEnv, read: () => '{not json', fetchImpl: fakeFetch([res(204)]), log: () => {} }).catch((e) => { err = e; });
  ok('an event file that cannot be read is an error (the run fails loudly rather than silently posting nothing)', err instanceof Error); }

// ---- the workflow and the CI gate
const wf = readFileSync(join(ROOT, '.github/workflows/commit-feed.yml'), 'utf8'), wfCode = wf.replace(/^\s*#.*$/gm, '');
ok('the workflow runs only on pushes to main, can only read the repository, and its one secret is the webhook', /on:\s*\n\s*push:\s*\n\s*branches: \[main\]/.test(wfCode) && /permissions:\s*\n\s*contents: read/.test(wfCode) && (wfCode.match(/secrets\./g) || []).length === 1 && /secrets\.DISCORD_COMMITS_WEBHOOK/.test(wfCode));
ok('nothing from the push is ever put where a shell could read it: no github.event expression, no ref or branch name expression, no step output, in the workflow', !/github\.event|github\.head_ref|github\.ref|steps\.[\w-]+\.outputs|inputs\./i.test(wfCode));
ok('every action is pinned to a full commit id, and only the feed script is checked out, with no credentials kept', [...wfCode.matchAll(/uses:\s*(\S+)/g)].length >= 1 && [...wfCode.matchAll(/uses:\s*(\S+)/g)].every(([, u]) => /@[0-9a-f]{40}$/.test(u)) && /sparse-checkout: tools\/commit-feed\.mjs/.test(wfCode) && /persist-credentials: false/.test(wfCode));
{ const list = spawnSync(process.execPath, ['tools/run-js-suites.mjs', '--list'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 }), gate = readFileSync(join(ROOT, '.github/workflows/js-suites.yml'), 'utf8');
  ok('the CI gate runs this suite (its scope rule reaches tests of tools/commit-feed), and a change to the script alone triggers the gate (push and pull request)', list.status === 0 && /tests\/commit-feed\.test\.mjs/.test(list.stdout) && (gate.match(/tools\/commit-feed\.mjs/g) || []).length === 2, list.stdout?.slice(0, 200)); }
ok('the script file itself is plain ASCII: no invisible character can hide in it', !/[^\n\t\x20-\x7e]/.test(readFileSync(join(ROOT, 'tools/commit-feed.mjs'), 'utf8')));

console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
