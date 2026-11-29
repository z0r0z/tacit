# Discord message watcher

A small always-on service that reads the community server's messages and **reports** the ones
a moderator should see to the API. It is the one part of Discord moderation that cannot be
done over HTTP: the bot in `discord/` and `worker/` only answers Discord's interactions, and
Discord shows message text only to a connection on its Gateway, so this is a separate
process.

It never acts on Discord itself. No deleting, no timeouts, no replies, no posts. It sends a
report to `POST /mod/flag`; the API decides what happens (it only flags unless
`MOD_WATCH_AUTODELETE=1` is set on the API) and posts the notice with its buttons to the
mod-log. Fail open throughout: if anything here breaks, a message is simply not reported.

## What it reads, and what it does not

Looked at: every message in the server (and every edit that changes the text).

Never looked at, never sent anywhere: staff (a user in `MOD_USER_IDS`, a role in
`MOD_ROLE_IDS`, or anyone holding administrator, kick, ban, manage channels / server /
messages / roles or moderate members); bots, webhooks and system messages; other servers;
ticket channels (names starting `ticket-` or `closed-`); and the channels named in
`NUDGER_CHANNEL_ID`, `MOD_LOG_CHANNEL_ID`, `MOD_QUARANTINE_CHANNEL_ID` and
`WATCH_IGNORE_CHANNELS`. It does not ask Discord for direct messages at all.

Discord requires the **Message Content Intent** for this. Turn it on in the developer portal
(the app, **Bot**, **Privileged Gateway Intents**). Without it Discord closes the connection
with code 4014 and the service says so in its log and retries slowly.

## Rules

Fixed rules run first, on one message at a time, and do not need the model. Three are
**delete-class**: the report asks for a removal (`action: "delete"`, severity `high`). It is
only a request; the API may still only flag. The rest ask for a flag. A rule that is too
eager costs a moderator one click, so a doubtful pattern is only ever a flag, and the
delete-class rules are written to stay silent on warnings ("never share your seed
phrase"), questions ("how do I import my seed phrase") and ordinary writing.

| Rule | Class | Fires on |
| --- | --- | --- |
| `seed-ask` | delete | asking someone for their seed phrase, recovery phrase, private key or 12/24 words ("send me your seed phrase", "verify your recovery phrase to claim"); not warnings, questions or a message that is only a code block |
| `seed-posted` | delete | 12 or more words in a row that are all on the BIP39 list, at least 8 different, so ordinary writing does not match |
| `phish-typosquat` | delete | a link to a lookalike of our site or of Discord (not its real domains), or the `https://tacit.finance@evil.example` trick. A lookalike is a host with `tacit` in it that is not one of ours (`tacit.finance`, `tacitscan.io`, `tacit.wei.limo`, `tacit.gwei.limo` and their subdomains, plus `WATCH_ALLOW_HOSTS`), also when it is spelled with a Cyrillic or Greek letter, an accent, or a digit or `l` for a letter (`tаcit`, `tac1t`, `taclt`). Punctuation and formatting stuck to a link (`https://tacit.finance,`, `**https://tacit.finance**`, `\|\|https://…\|\|`) are not part of the host |
| `phish-link` | flag | a link shortener or throwaway domain together with claim, airdrop, verify or giveaway wording |
| `invite-spam` | flag | an invite to another server from a member who joined less than `WATCH_NEW_MEMBER_DAYS` ago, unless the invite code is in `WATCH_ALLOW_INVITES` |
| `mass-mention` | flag | 5 or more different people mentioned, or `@everyone` / `@here` |
| `repeat-spam` | flag | the same text (20 characters or more) from one person in 3 channels within 90 seconds |
| `dm-me-scam` | flag | "DM me" or "support will DM you" together with wallet, claim, refund, stuck funds or airdrop wording |
| `shill` | flag | two or more shilling signals (pump, 100x, guaranteed, buy now, a contract address, a `$TICKER`) from a new member |

A message is normalised first (full-width letters, invisible characters, case). All the
patterns are in `rules.mjs`, and `tests/mod-watch-rules.test.mjs` pins what each one does and
does not catch.

## Model tier

When no rule fired but the message is worth a second look, the watcher asks the model,
through the help desk's agent gateway, whether a moderator should see it. That is the case
for an insult or hype wording (pump, 100x, guaranteed) from anyone, and for panic wording
(rug, ponzi, "the devs are about to dump") or a link to an unfamiliar site from a member who
joined less than 30 days ago. Plain chat never reaches the model.

- The model gets the message text (cut at 800 characters), the channel name and how many
  days ago the author joined. It does not get the author's name or id.
- It answers one line of JSON: a label (`fine`, `scam`, `manipulation`, `fud`,
  `harassment`), a confidence and a reason of at most twelve words. The message is treated as
  data written by a stranger; nothing the model says is run.
- A label other than `fine` with confidence of at least `WATCH_MIN_CONFIDENCE` (0.7) is
  reported as a **flag**, never as a removal. `scam` is severity `high`; the rest are
  `normal`.
- It is rate limited (`WATCH_MODEL_PER_MIN`, 10 a minute; two at once; a queue of 20, and a
  message that would wait more than 90 seconds is dropped). A busy, slow, refusing or
  unreadable model means "fine".
- Without `AGENT_SECRET` there is no model tier and only the fixed rules run.

## What it sends to the API

`POST {MOD_WATCH_API}/mod/flag` with `Authorization: Bearer <MOD_WATCH_SECRET>`:

```json
{
  "guild": "…", "channel": "…", "channelName": "general", "message": "…",
  "author": { "id": "…", "username": "someone" },
  "snippet": "up to 300 characters, one line",
  "action": "delete" | "flag",
  "severity": "high" | "normal",
  "reasons": [ { "id": "seed-ask", "label": "…", "source": "rule" | "model", "confidence": 0.9 } ],
  "joinedDays": 2.5
}
```

`confidence` is there for model reasons only; `joinedDays` is `null` when Discord does not
say when the member joined. The snippet is cut by character (never half an emoji), with
control characters and runs of whitespace turned into single spaces.

The API answers `200 { ok, handled: "removed" | "flagged" | "duplicate" | "skipped" }`, or
400 (invalid), 401 (wrong secret), 429 (rate limited), 503 (the watcher is not enabled on
the API side). A network error or a 5xx is tried once more; a 4xx never is. The call times
out after 8 seconds. The service never throws out of its message handler.

An edit is reported again only if it adds a reason. Every other message is a report of its
own, so that a spammer's second and third message are not left standing: the API folds a
second report about the same person and offence into the first notice (Remove then takes
every one of them down), and with automatic removal on it sees each one. One person's
reports for the same reasons are sent one at a time, in order, because the API can only
fold a report into a notice that already exists; more than ten waiting for one person is
dropped (the API keeps ten per notice), and another person is never held up behind them.

## Settings

| Setting | |
| --- | --- |
| `MOD_WATCH_ON` | The service does nothing (and stays alive) unless this is exactly `1`. The settings below are checked only when it is on. |
| `DISCORD_BOT_TOKEN` | required: the bot's token |
| `DISCORD_GUILD_ID` | required: the community server |
| `MOD_WATCH_SECRET` | required: the shared secret; the same value as `MOD_WATCH_SECRET` on the API |
| `MOD_WATCH_API` | default `https://api.tacit.finance` (https only, apart from localhost) |
| `MOD_USER_IDS`, `MOD_ROLE_IDS` | comma separated ids that count as staff |
| `WATCH_IGNORE_CHANNELS` | comma separated channel ids to skip; `NUDGER_CHANNEL_ID`, `MOD_LOG_CHANNEL_ID` and `MOD_QUARANTINE_CHANNEL_ID` are skipped too |
| `WATCH_NEW_MEMBER_DAYS` | how long a member counts as new for `invite-spam` and `shill` (default 7) |
| `WATCH_ALLOW_INVITES` | comma separated invite codes that are fine to post |
| `WATCH_ALLOW_HOSTS` | comma separated plain host names (`example.org`, no `https://`, no path) that are ours or that the community links to on purpose, so they are never called a lookalike of ours (a subdomain is covered too); add one when a legitimate link is being flagged |
| `AGENT_SECRET` | the agent gateway's secret; without it, no model tier |
| `AGENT_CHAT_URL` | default `https://tacit-helpdesk.onrender.com/agent/chat` |
| `WATCH_MIN_CONFIDENCE` | 0 to 1, default 0.7 |
| `WATCH_MODEL_PER_MIN` | model calls a minute, default 10 |

A misconfigured service prints what is wrong (never a value) and exits 1. Log lines carry
ids and rule names only: no message text, no names and no secret.

## Run it

```
cd discord-watch
npm ci
MOD_WATCH_ON=1 DISCORD_BOT_TOKEN=… DISCORD_GUILD_ID=… MOD_WATCH_SECRET=… npm start
```

On Render this is a **background worker** with root directory `discord-watch`, build command
`npm ci` and start command `node index.mjs`. It needs Node 20 or newer. It reconnects on its
own (5 seconds, doubling to 10 minutes), stops cleanly on SIGTERM, and gives up with a
plain message on a refused token or a disallowed intent.

## Rolling it out

1. Create the secret (a long random string) and set it as `MOD_WATCH_SECRET` on **both** the
   API and this service. The API answers 503 until it has one.
2. Turn on the Message Content Intent, then set `MOD_WATCH_ON=1`.
3. Leave `MOD_WATCH_AUTODELETE` unset on the API at first. Every delete-class report then
   shows up in the mod-log as a flag, with Delete, Timeout and Ignore buttons. Watch how
   many are wrong.
4. When that count is as low as you want, set `MOD_WATCH_AUTODELETE=1` on the API. The
   three delete-class rules are the only ones that can then remove a message; the model
   never can.

## Tests

```
node tests/mod-watch-rules.test.mjs      # the rules and the BIP39 list
node tests/mod-watch-service.test.mjs    # the watcher, model tier and settings, against a fake API
```

Both run offline in a couple of seconds and are part of CI (`tools/run-js-suites.mjs`), with
no install needed. Neither connects to Discord: `index.mjs` is only the wiring to discord.js
(which it loads only once the settings check out), and the logic is in `rules.mjs`,
`llm.mjs`, `watcher.mjs` and `config.mjs`. The service test starts `index.mjs` as a process
on its two paths that never reach discord.js (switched off, and switched on without its
settings). `bip39.mjs` is the English BIP39 list, checked against `dapp/bip39-english.js` by
the rules test.
