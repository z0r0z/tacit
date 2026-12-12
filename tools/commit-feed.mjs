#!/usr/bin/env node
// The commit feed: on every push to main, a short message in the community's #rizhi channel, posted through a channel webhook (named tacit-bot) so that only the bot speaks there
// (the channel itself is read-only for everyone else). Run by .github/workflows/commit-feed.yml.
//
//   DISCORD_COMMITS_WEBHOOK   the channel webhook's URL, a repo secret. Unset: nothing is posted and the run still passes, so this can merge before the channel exists.
//   GITHUB_EVENT_PATH         set by Actions: the push event as JSON. It is read here, in node, and never put into a shell command.
//
// A message is one line per commit, `[abc1234](<commit url>) first line of the commit message`, in the order they were pushed: the text is the message as written (the repo's
// commit lines are netspek). Only what Discord would act on is neutralised: markdown, links, mentions (allowed_mentions is empty, so nothing pings), link previews (off) and notifications (the message is silent: members see it, nobody is pinged or chirped at); the
// invisible characters that can disguise text (zero-width, bidirectional controls) are dropped. More than 10 commits in one push show the first 10 and "+N more" with the
// compare link. A message never passes 1900 characters and a push never makes more than 3 messages.
//
// One-time setup: create the channel read-only for @everyone (node /Users/z/discord-rizhi.mjs does it), then channel settings > Integrations > Webhooks > New Webhook (name it
// tacit-bot), copy its URL and put it in the secret without pasting it anywhere:   pbpaste | gh secret set DISCORD_COMMITS_WEBHOOK --repo z0r0z/tacit
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const MAX_LINES = 10, MAX_MESSAGES = 3, MAX_CHARS = 1900, MAX_TEXT = 200;
// Discord message flags: no link previews, and SILENT (the message shows in the channel and marks it unread, but sends no push or desktop notification and makes no sound)
export const SUPPRESS_EMBEDS = 4, SUPPRESS_NOTIFICATIONS = 4096;
export const WEBHOOK_RE = /^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{20,100}$/;

// What a commit message may not carry into the feed: control characters and the invisible ones that disguise text (zero-width, bidirectional controls, the byte order mark).
// Built from code points so that this file stays plain ASCII: an invisible character in source code is the very thing this guards against.
const span = (a, b) => `${String.fromCodePoint(a)}-${String.fromCodePoint(b)}`;
export const INVISIBLE = new RegExp(`[${span(0, 0x1f)}${span(0x7f, 0x9f)}${span(0x200b, 0x200f)}${span(0x202a, 0x202e)}${span(0x2060, 0x2069)}${String.fromCodePoint(0xfeff)}]`, 'g');

// The first line of a commit message as plain text: those characters go, whitespace collapses, and the cut is by CODE POINT (no emoji is split).
export const oneLine = (message, max = MAX_TEXT) => {
  const first = String(message ?? '').split(/\r?\n/)[0].replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  const chars = Array.from(first);
  return chars.length > max ? `${chars.slice(0, max - 3).join('')}...` : first;
};
// What would turn plain text into markup, a link, a mention or a channel link: backslash, * _ ~ | ` < > [ ]
export const escapeMd = (text) => String(text).replace(/([\\*_~|`<>[\]])/g, '\\$1');

const SHA = /^[0-9a-f]{40}$/;
const githubUrl = (u) => (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\/[\w.\-/.]*)?$/.test(String(u ?? '')) ? String(u) : null);

// The lines of a push, or [] when there is nothing to post (not the default branch, a deleted branch, no commits). The commit link is built from the repository's own address and the
// commit id, never taken from the payload's `url` field.
export function feedLines(event, { maxLines = MAX_LINES } = {}) {
  const repo = githubUrl(event?.repository?.html_url)?.replace(/\/+$/, '');
  const branch = String(event?.repository?.default_branch || 'main');
  if (!repo || event?.ref !== `refs/heads/${branch}` || event?.deleted) return [];
  const commits = (Array.isArray(event.commits) ? event.commits : []).filter((c) => SHA.test(String(c?.id ?? '')));
  if (!commits.length) return [];
  const line = (c) => `[${c.id.slice(0, 7)}](<${repo}/commit/${c.id}>) ${escapeMd(oneLine(c.message)) || '(no message)'}`;
  const lines = commits.slice(0, maxLines).map(line);
  const more = commits.length - lines.length, compare = githubUrl(event.compare);
  if (more > 0) lines.push(compare ? `[+${more} more](<${compare}>)` : `+${more} more`);
  if (event.forced === true) lines.push('(forced push)');
  return lines;
}

// Lines packed into messages of at most `maxChars`, at most `maxMessages` of them; what does not fit is counted in a last "+N more".
export function buildMessages(event, { maxLines = MAX_LINES, maxMessages = MAX_MESSAGES, maxChars = MAX_CHARS } = {}) {
  const lines = feedLines(event, { maxLines });
  const messages = [];
  let current = '', dropped = 0;
  for (const l of lines) {
    const piece = l.length > maxChars ? `${l.slice(0, maxChars - 3)}...` : l;           // (oneLine caps a line already; this is only the belt to its braces)
    if (current && current.length + 1 + piece.length > maxChars) { messages.push(current); current = ''; }
    if (messages.length >= maxMessages) { dropped++; continue; }
    current = current ? `${current}\n${piece}` : piece;
  }
  if (current && messages.length < maxMessages) messages.push(current);
  if (dropped) {
    const tail = `+${dropped} more`, last = messages.length - 1;
    messages[last] = messages[last].length + 1 + tail.length <= maxChars ? `${messages[last]}\n${tail}` : `${messages[last].slice(0, maxChars - tail.length - 1)}\n${tail}`;
  }
  return messages;
}

// One message to the webhook. 429: wait as long as Discord says (at most 10 s) and go again, three times; a network error or a 5xx: once more after a second; any other refusal: stop.
// The error text carries the status only, never the webhook address (its last part is a credential).
export async function post(webhook, content, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let slow = 0, broke = 0;
  for (;;) {
    let res;
    try {
      res = await fetchImpl(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content, allowed_mentions: { parse: [] }, flags: SUPPRESS_EMBEDS | SUPPRESS_NOTIFICATIONS }), signal: AbortSignal.timeout(15000) });
    } catch { if (broke++ < 1) { await sleep(1000); continue; } throw new Error('Discord could not be reached'); }
    if (res.ok) return;
    if (res.status === 429 && slow++ < 3) {
      let wait = 1; try { const j = await res.json(); wait = Number(j.retry_after) || Number(res.headers?.get?.('retry-after')) || 1; } catch { /* no body */ }
      await sleep(Math.min(10, Math.max(0.2, wait)) * 1000); continue;
    }
    if (res.status >= 500 && broke++ < 1) { await sleep(1000); continue; }
    throw new Error(`Discord answered ${res.status}`);
  }
}

export async function main({ env = process.env, read = (p) => readFileSync(p, 'utf8'), fetchImpl = fetch, sleep, log = console.log } = {}) {
  const webhook = String(env.DISCORD_COMMITS_WEBHOOK ?? '').trim();
  if (!webhook) { log('commit feed: DISCORD_COMMITS_WEBHOOK is not set, nothing posted'); return { posted: 0, skipped: 'no webhook' }; }
  if (!WEBHOOK_RE.test(webhook)) throw new Error('DISCORD_COMMITS_WEBHOOK is not a Discord webhook address');
  const event = JSON.parse(read(String(env.GITHUB_EVENT_PATH ?? '')));
  const messages = buildMessages(event);
  if (!messages.length) { log('commit feed: nothing to post for this push'); return { posted: 0, skipped: 'nothing to post' }; }
  for (const m of messages) await post(webhook, m, { fetchImpl, sleep });
  log(`commit feed: posted ${messages.length} message(s)`);
  return { posted: messages.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`commit feed: ${e.message}`); process.exit(1); });
}
