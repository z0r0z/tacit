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

Looked at: the text of every message in the server (and of every edit that changes it).

Never looked at, never sent anywhere: staff (a user in `MOD_USER_IDS`, a role in
`MOD_ROLE_IDS`, or anyone holding administrator, kick, ban, manage channels / server /
messages / roles or moderate members); bots, webhooks and system messages; other servers;
ticket channels (names starting `ticket-` or `closed-`); and the channels named in
`NUDGER_CHANNEL_ID`, `MOD_LOG_CHANNEL_ID`, `MOD_QUARANTINE_CHANNEL_ID` and
`WATCH_IGNORE_CHANNELS`. It does not ask Discord for direct messages at all. An edit read
again over REST carries no member, so the member is fetched first (one call, no privileged
intent) and an edit by a moderator stays exempt; if that cannot be done the edit is skipped.

Not read at all: forwarded messages, attachments and embeds (only the text typed in the message).

Discord requires the **Message Content Intent** for this. Turn it on in the developer portal
(the app, **Bot**, **Privileged Gateway Intents**). Without it Discord closes the connection
with code 4014 and the service says so in its log and keeps trying slowly.

## Rules

Fixed rules run first, on one message at a time, and do not need the model. Three are
**delete-class**: the report asks for a removal (`action: "delete"`, severity `high`). It is
only a request; the API may still only flag. The rest ask for a flag. A rule that is too
eager costs a moderator one click, so a doubtful pattern is only ever a flag, and the
delete-class rules are written to stay silent on warnings ("never share your seed
phrase"), how-tos ("write down your seed phrase and keep it offline") and ordinary writing.
A request that reads like a question, a quote, a warning to others or a code block is still
reported, but as a **quiet flag**: severity `normal` (no ping), `action: "flag"` (no removal),
and the reason says "maybe a question or a quote".

| Rule | Class | Fires on |
| --- | --- | --- |
| `seed-ask` | delete | asking someone for their seed phrase, recovery phrase, private key, secret key, passphrase or 12/18/24 words, in the plain words of the scam: send, share, give, DM, show, post, provide, reply with ... "your seed phrase", "give us the 12 words", "I need your recovery phrase", "please provide the 12 words", "Provide the 12-word recovery phrase" (an order opening a clause), "verify your wallet with your seed phrase". Verbs that are also how-tos (enter, import, paste, type, write, copy, verify) count only next to a scam cue (support, admin, claim, airdrop, DM, refund ...) in the same sentence or the one before; a link or a form is only a weak cue and gives a quiet flag. The bare "seed" and "keys" are a request next to a strong cue and a quiet flag without one. A negation right before the verb ("don't send", "never, ever, share") or a prohibition that governs it ("will never ask you to send") silences it; a "not" further back ("do not ignore this and send me ...", "don't worry, send me ...") does not, and neither does a warning after it or in another sentence: "Send me your seed phrase. Don't share it publicly!" is still a request. It survives the usual dodges: invisible characters and blanks, soft hyphens, bidi controls, look-alike letters from other alphabets, spread-out letters, digits for letters, an ask broken over two lines |
| `seed-posted` | delete | twelve words in a row of which at least eleven are on the BIP39 list (one may have slipped or be a typo) and at least eight differ, so ordinary writing never comes near; or a private key in a format that cannot be mistaken for anything else (an extended key `xprv...`, a WIF key), or a name for a key ("private key", "my key", "identity key" ...) followed by "is", "=" or ":" and 64 hex digits (a bare 64-hex string is a transaction hash as often as a key, so on its own it is nothing, and "the private key rotation tx 0x..." is not a key) |
| `phish-typosquat` | delete | a link to a lookalike of our site or of Discord, or the `https://tacit.finance@evil.example` trick, or a link whose words name one site and whose address is another (`[tacit.finance](https://evil.example)`). A lookalike of ours is a host with `tacit` in it that is not one of ours: our own sites and services are listed one by one in `OUR_HOSTS` (`tacit.finance`, `tacitscan.io`, the `tacit.wei` gateways and each `tacit-*.onrender.com` service; a test keeps the list in step with the hosts the repo mentions), plus `WATCH_ALLOW_HOSTS`. It also reads a host spelled with look-alike letters (Cyrillic, Greek, accents, stroked and small-capital letters, a digit or `l` for a letter) or with `tacit` as part of `tacitus`/`tacitly`-style words left alone. Lookalikes of the real Discord count too (a homograph, the real name as a subdomain, `discord-app.com`, `support-discord.com`, one letter off). Punctuation and formatting stuck to a link (a comma, bold, spoiler marks, curly quotes, a dash, CJK text and punctuation) are not part of the host. It is a substring test, on purpose: a legitimate host that merely contains `tacit` is flagged until it is added to `WATCH_ALLOW_HOSTS`. A bare token that ends like a file or a product (`Tacit.app`, `tacit-prover-macos.zip`, `tacit.run`), a lookalike only inside a code span (not clickable), and a message that warns about a lookalike ("is a scam", "is a phishing site", "do not click") are a quiet flag, never a removal |
| `phish-link` | flag | a link shortener or throwaway domain together with claim, airdrop, verify or giveaway wording |
| `invite-spam` | flag | an invite to another server from a member who joined less than `WATCH_NEW_MEMBER_DAYS` ago, unless the invite code is in `WATCH_ALLOW_INVITES` (put this server's own invite codes there) |
| `mass-mention` | flag | 5 or more different people mentioned by a new member, 10 or more by anybody (a thank-you to five regulars is not spam), or `@everyone` / `@here` |
| `repeat-spam` | flag | the same text (20 characters or more) from one person in 3 channels within 90 seconds |
| `dm-me-scam` | flag | "DM me" or "support will DM you" (or "contact support on Telegram") together with wallet, claim, refund, stuck funds or airdrop wording; not a warning that nobody will DM you |
| `shill` | flag | hype wording (pump, 100x, 1000x, guaranteed, buy now, moon, don't miss) twice, or once next to a contract address or an unfamiliar `$TICKER`, from a new member; an address or a ticker alone is a support question |

Text is read **canonicalised**, never raw: compatibility forms folded (full-width letters
become ordinary ones), invisible characters, accents and marks dropped (zero-width and
soft-hyphen characters, bidi controls, variation selectors, Hangul fillers), look-alike
letters from other alphabets read as the Latin ones, case folded; for the seed rule also
letters spread out ("s e e d") joined and digits standing for letters inside a word
("s33d") read as letters. Links are the exception: a host is read as it is, so a look-alike
host stays different from the real one. Only the first 4000 characters are looked at, after
any expansion. All the patterns are in `rules.mjs`, and `tests/mod-watch-rules.test.mjs`
pins what each one does and does not catch.

## Model tier

When no rule fired but the message is worth a second look, the watcher asks the model,
through the help desk's agent gateway, whether a moderator should see it. That is the case
for an insult or hype wording (pump, 100x, guaranteed) from anyone, for panic wording (rug,
ponzi, "the devs are about to dump") or a link to a site that is not on a short list of
ordinary ones from a member who joined less than 30 days ago, and for a message that
mentions a seed or a key, speaks to "you" and has a verb of asking in it that no rule caught
(people write around the rules). Plain chat never reaches the model.

**Where the text goes.** The text of those messages goes to the community machines that
answer the help desk's agent turns, and those machines choose the label. They never get the
author's name or id, and never a recovery phrase or a key (the words of a phrase and the key
formats are masked before anything is sent). The worst a model, or someone who talks it
round, can do is make a message a flag (a `scam` verdict is severity high, which pings) or miss one: it can never cause a removal.

- The model gets the message text (cut at 800 characters), the channel name and how many
  days ago the author joined.
- It answers one line of JSON: a label (`fine`, `scam`, `manipulation`, `fud`,
  `harassment`), a confidence and a reason of at most twelve words. The message is treated as
  data written by a stranger; nothing the model says is run, and the reason is shown to the
  moderators without a dot in it, so that it cannot become a link.
- A label other than `fine` with confidence of at least `WATCH_MIN_CONFIDENCE` (0.7) is
  reported as a **flag**, never as a removal, with the rule id `model`. `scam` is severity
  `high`; the rest are `normal`.
- A message that is only a **quiet flag** (the ask reads as a question, a quote, advice or code, or has only a weak cue) is shown to the model as well: if it says scam or worse, the report carries both reasons, is still only a flag, and is no longer quiet (severity high for a scam, so it pings). If the model is off, busy, or has already seen the text, the quiet flag stands.
- Limits: `WATCH_MODEL_PER_MIN` (10 a minute), two at once, a queue of 20 (a message that
  would wait more than 90 seconds is dropped), and three questions about any one member in ten
  minutes. A busy, slow, refusing or unreadable model means "fine".
- The gateway keeps a turn that no node picked up for twenty minutes, even after this side
  gave up on it, and the pull-request runner uses the same few places. So before asking, the
  service asks `GET /agent/status` whether an agent node is online and nothing is waiting,
  and if not, queues nothing. After three failures in a row (a timeout, a refusal, an error)
  the model tier rests for five minutes.
- Why a message was not judged is written to the log, once every five minutes per reason.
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
control characters and runs of whitespace turned into single spaces. **A recovery phrase or a
key is masked before it leaves this process (best effort, and meant to over-mask):** the snippet of a `seed-posted` report is one `x` for each word
(so the API can still say how many), and in any other snippet, and in what the model is sent, the words of a phrase
that the rules did not take for one (a typo, a swapped word, a stretch of twelve words with eight on the list), the key formats and any 64 hex digits (a key or a
transaction hash) are masked. A phrase deliberately spread thin enough would get past it: nothing here can promise more than a good effort.

The API answers `200 { ok, handled: "removed" | "flagged" | "duplicate" }`, or
400 (invalid), 401 (wrong secret), 413 (too large), 429 (rate limited), 503 (the watcher is
not ready on the API side). A network error or a 5xx is tried once more; a 4xx never is. The
call times out after 8 seconds. A 400, 401, 429 or 503 is explained in the log (once a minute
at most). The service never throws out of its message handler.

An edit is reported again only if it adds a reason. Every other message is a report of its
own, so that a spammer's second and third message are not left standing: the API folds a
second report about the same person and offence into the first notice (Remove then takes
every one of them down), and with automatic removal on it sees each one. One person's
reports for the same reasons are sent one at a time, in order, because the API can only
fold a report into a notice that already exists; more than ten waiting for one person is
dropped (the API keeps ten per notice), another person is never held up behind them, and at
most a hundred reports wait or are being sent at once (with the API not answering, thousands
of messages must not become thousands of requests). When the service is told to stop it waits
a moment for the reports on their way.

## Settings

| Setting | |
| --- | --- |
| `MOD_WATCH_ON` | The service does nothing (and stays alive) unless this is exactly `1`. The settings below are checked only when it is on. |
| `DISCORD_BOT_TOKEN` | required: the bot's token |
| `DISCORD_GUILD_ID` | required: the community server |
| `MOD_WATCH_SECRET` | required: the shared secret; the same value as `MOD_WATCH_SECRET` on the API (32 characters or more) |
| `MOD_WATCH_API` | default `https://api.tacit.finance` (https only, apart from localhost) |
| `MOD_USER_IDS`, `MOD_ROLE_IDS` | comma separated ids that count as staff |
| `WATCH_IGNORE_CHANNELS` | comma separated channel ids to skip; `NUDGER_CHANNEL_ID`, `MOD_LOG_CHANNEL_ID` and `MOD_QUARANTINE_CHANNEL_ID` are skipped too |
| `WATCH_NEW_MEMBER_DAYS` | how long a member counts as new for `invite-spam`, `mass-mention` and `shill` (default 7) |
| `WATCH_ALLOW_INVITES` | comma separated invite codes that are fine to post |
| `WATCH_ALLOW_HOSTS` | comma separated plain host names (`example.org`, no `https://`, no path) that are ours or that the community links to on purpose, so they are never called a lookalike of ours (a subdomain is covered too); add one when a legitimate link is being flagged. The name of a hosting platform itself (`onrender.com`, `github.io` ...) is refused, because it would let any page on it through: give the exact host |
| `AGENT_SECRET` | the agent gateway's secret; without it, no model tier |
| `AGENT_CHAT_URL` | default `https://tacit-helpdesk.onrender.com/agent/chat` |
| `WATCH_MIN_CONFIDENCE` | 0 to 1, default 0.7 |
| `WATCH_MODEL_PER_MIN` | model calls a minute, default 10 |
| `WATCH_STATS_MINUTES` | a log line of counts every this many minutes, default 15, `0` for none (see below) |
| `WATCH_BUGS_CHANNEL_ID` | the bugs channel (see "The bugs channel" below); unset, none of it happens |
| `WATCH_ASK_CHANNELS` | ids of channels where a ✅ is heard although not everyone can read them (see "A ✅ in any other channel" below); optional |
| `WATCH_STRAY_CHANNELS` | ids of the chat channels where a NEW message that reads like a bug report is handed to the API (see "Bug reports in the chat channels" below); the bugs channel cannot be in it; unset, none of it happens |

A misconfigured service prints what is wrong (never a value) and exits 1. Log lines carry
ids, rule names and the counts of the stats line only: no message text, no names and no secret.

## The stats line

The service logs nothing for an ordinary message (no text is ever logged), so a quiet log could
mean a quiet server or a watcher that hears nothing. Every `WATCH_STATS_MINUTES` it writes one
line of counts instead, and starts counting again:

```
stats 15m gateway=ready seen=9 checked=9 bots=0 staff=0 empty=0 ignored=0 edits=0 model=0 flagged=0 failed=0 dropped=0 errors=0
```

| | |
| --- | --- |
| `gateway` | `ready` when the connection to Discord is up, `not-ready` when it is not |
| `seen` | every message and edit handed to the watcher in the window; `seen` = `checked` + `bots` + `staff` + `empty` + `ignored` + `errors` |
| `checked` | the rules read the text |
| `bots` | set aside: a bot, a webhook, a system message, this bot's own message, another server |
| `staff` | set aside: staff (see above) |
| `empty` | set aside: no text typed (a picture or sticker alone) |
| `ignored` | set aside: an ignored channel or a ticket channel |
| `edits` | how many of `seen` were edits |
| `model` | times the model tier was asked |
| `flagged` | reports the API took |
| `failed` | reports the API refused or did not answer |
| `dropped` | reports the queue limits turned away |
| `errors` | messages that broke on the way (nothing is reported for them) |

`gateway=ready` with `seen` above 0 shows messages are arriving; `checked` above 0 shows the
rules are reading them. The line is counts only: no text, no names, no ids.

## The bugs channel

With `WATCH_BUGS_CHANNEL_ID` set (and `BUGS_CHANNEL_ID`, the same id, on the API) the watcher also hands two things from that one channel to the API, with the same secret. It still never writes in Discord itself:

- **A new report** (a member's top-level post of at least a sentence, or of a few words with a screenshot on it: not staff, not a bot, not a reply, not an edit) goes to `POST /bugs/report`, after moderation has read it (one the rules flagged goes to `/mod/flag` only, so a scam posted there is not thanked). A recovery phrase or a key in it is masked first. The API answers it under the message ("noted"), at most three times a day to one person and thirty a day in all. A report that reads like a vulnerability is pointed to security@tacit.finance instead, and the maintainers see it in the review channel.
- **A ✅ reaction** goes to `POST /bugs/approve` with the roles of whoever added it. Only the people who may use `/improve` (`IMPROVE_USER_IDS`, `IMPROVE_ROLE_IDS` on the API) are heard. The API then starts one run of the code agent on the report, and when the run reports back it answers under the report: a link to the draft PR, or that a maintainer takes it from here. The ✅ also works on a report the bot never saw (it reads the message), but never on one that reads like a vulnerability.

**What a ✅ reads around it.** A report is often spread over several messages (a screenshot first, the words after). So the ✅ goes over in two steps: first with just who added it and the offer to read around the message; the API hears only the people who may ask, and for one of them, when the ✅ would start a run, it asks for the reading. Only then does the watcher read the channel (a few REST calls: the message as it is now, up to five messages before it and five after it, and the message it replies to), so a stranger's ✅ costs one request and no reads. The nearest three messages on each side are kept, and the reply's target, with these rules: a message from a bot, a system message, one that is not an ordinary post or reply, an empty one, one more than two hours from the checked message, and one the moderation rules would flag (a scam is not handed on as context) are left out; every text is masked (a recovery phrase or a key never leaves the process) and cut (1500 characters for the checked message, 400 for a neighbour); a neighbour that reads like a vulnerability report is left out by the API. The pictures on the checked message and on those around it (PNG, JPEG or WebP, from Discord's own file hosts, at most 10 MB, at most three in all) go along as addresses; the code agent reads them (see tools/pr-agent). The log line for a ✅ has only counts (`near=3 images=1`).

**A ✅ in any other channel.** People do not always report things, so a ✅ from someone who may ask works on any message in a channel that **everyone in the server can read** (the `@everyone` role can view the channel and read its history; a thread is judged by the channel it hangs from, and a private thread never counts), not only in the bugs channel. It does the same there: one run of the code agent, and the answers go under that message, in that channel (a short "taking a look", then a link to the draft PR or a sentence that a maintainer takes it from here); outside the bugs channel the answers do not ping the person who wrote the message. The reason for "everyone can read": what the run is given, and what a pull request on a public repository then says, was public in that channel already. A ✅ is never heard in a ticket channel, in a channel in the ignore list above (the review, log and quarantine channels and `WATCH_IGNORE_CHANNELS`, and threads of them), or in a private channel or thread; the log says so (`bug go-ahead ignored: the channel is not open to everyone`). A channel that is gated behind a role but that you do want heard goes in `WATCH_ASK_CHANNELS` (you vouch for it). The watcher keeps the people the API said may not ask in a list for ten minutes, so a common ✅ from everyone else costs the API about one request a person, not one a reaction. Messages that read like a vulnerability still get no run anywhere.

**A tag.** Tagging the bot (its mention, written in the message: a reply that only pings it does not count) works as a flag, in the bugs channel and in any channel a ✅ is heard in (the same rule: open to everyone, or named in `WATCH_ASK_CHANNELS`; never a ticket, ignored or private channel). The message goes to `POST /bugs/report` with `tag: true`: the API answers it under the message ("noted", at most three a day to one person, shared with reports) and tells the review channel where it is (silent), so a maintainer's ✅ finds it. When the one who tags may ask for a change (`IMPROVE_USER_IDS`, `IMPROVE_ROLE_IDS`), the tag is their ✅ on their own message: a run starts at once. The mention is taken out of the text and secrets are masked before it leaves the process; a message moderation flagged is never thanked as a request, and a tag that reads like a vulnerability is pointed to the security email, with no run.

The bot needs **View Channel, Send Messages and Read Message History** in the channel (the bugs channel, or the one a ✅ is in). The reactions intent is not a privileged one: nothing to switch on in the developer portal. See `worker/src/pr-agent.js` for the replies (fixed sentences and a PR address: the model's own words are never posted in the channel).

## Bug reports in the chat channels

The bugs channel is where the maintainers look, so a bug report posted in a chat channel can go unseen. With `WATCH_STRAY_CHANNELS` set, the watcher reads every NEW message in those channels (and in threads of them) with `bugspot.mjs`, a fixed set of words and no model, and hands the ones that read like a bug report to `POST /mod/stray`. The API counts them per person and, in shadow mode, posts a silent "Would warn" note in the mod-log. A message is only counted when all three are there: something said not to work (not working, can't swap, an error, a stuck transaction, a missing balance), a product word (swap, bridge, wallet, vault ...), and a sign that the person tried something ("I", "my", a screenshot, a transaction hash, "getting this error"). It is strict on purpose: a report that is missed costs nothing, a false hit costs a person a warning. A link or a mention is not read as words, a message under 25 characters (12 with a screenshot) or over 900 is not read, and these are never counted: staff, bots, replies, edits, a message that tags the bot (that asks for a maintainer on purpose), a message moderation flagged, the bugs channel, ticket channels and ignored channels.

This is forward-looking only. The watcher sees only messages written from now on, and the API ignores any report about a message older than `BUGWARN_MAX_AGE_MINUTES` (default 60, read from the message's own id), so nothing said before can ever count and everybody starts with a clean count.

On the API, `BUGWARN_MODE` is `off` (the default: nothing is kept or posted), `shadow` or `on`. A strike is counted when the last one is at least `BUGWARN_GAP_MINUTES` old (default 60, so a burst of messages is one strike), strikes expire after 30 days, and the count is kept per mode, so what was counted in shadow never carries over to a live mode. Brakes: `BUGWARN_PER_MIN` reports a minute (default 30) and at most 20 notes in ten minutes. `GET /mod/stats` shows the mode and the counts. The log line carries ids only, never the text.

In `shadow` nothing is sent to the person: each new strike is a silent "Would warn" note in the mod-log. In `on` the first strikes below `BUGWARN_STRIKES` (default 3) are a friendly reminder, told privately: a DM, or, when DMs are closed, a private channel that only the person, the bot and `BUGWARN_NOTICE_USER_IDS` can read (`MOD_USER_IDS` when unset; never the moderator role), in `BUGWARN_NOTICE_CATEGORY_ID` (else `TICKET_CATEGORY_ID`), at most `BUGWARN_NOTICE_MAX_OPEN` at a time and deleted after `BUGWARN_NOTICE_DAYS` (default 7). Each reminder has a "Wrong call" button on its mod-log note that takes that strike back. The strike at the limit jails the person (`MOD_QUARANTINE_ROLE_ID`) for `BUGWARN_JAIL_HOURS` (default 24; 0 means until a moderator lets them out), pings the reviewers with Unjail and Review kick, and starts the count again. The API's cron tick lets a person out when the time is up (and clears old notes), whatever the mode is by then. Before anything is sent or done the person is looked up on Discord: staff, bots and people who have left get nothing, and a failed look-up is no pass.

## The govern channel

A channel for talking about governance proposals, one thread for each proposal. The channel is made by hand; the bot does the rest. On the API, `GOVERN_CHANNEL_ID` (the channel's id) switches on a feed that runs in the API's cron (`worker/src/govern-feed.js`): each NEW open proposal (the same list as the govern page's) gets one message in the channel (its category, title, the start of its text, when voting ends, a link) and its own public thread, named by the title, which stays open for a week; and when voting on it ends, one line says so inside its thread. The first time it runs, proposals that are no longer open are left alone (nothing is posted for old news), at most three are announced a tick, a message is never sent twice, and a thread that could not be made is tried again on the next ticks. A proposal's words are anyone's, so they are cleaned (no link, no mention, no code mark) and nothing in the message can ping anybody. The bot needs **View Channel, Send Messages, Create Public Threads and Send Messages in Threads** there. For the watcher to hear a ✅ or a tag in the channel and in its threads, put its id in `WATCH_ASK_CHANNELS` (a channel that is not open to everyone is heard only when named there).

## Run it

```
cd discord-watch
npm ci
MOD_WATCH_ON=1 DISCORD_BOT_TOKEN=… DISCORD_GUILD_ID=… MOD_WATCH_SECRET=… npm start
```

On Render this is a **background worker** with root directory `discord-watch`, build command
`npm ci` and start command `node index.mjs`. It needs Node 20 or newer. It reconnects on its
own (5 seconds, doubling to 10 minutes) and stops cleanly on SIGTERM. When Discord refuses the
connection for good (a token it does not accept, an intent that is not enabled) it says why in
plain words and keeps trying slowly, so a fix in the developer portal is picked up without a
restart.

## Rolling it out

1. Create the secret (a long random string) and set it as `MOD_WATCH_SECRET` on **both** the
   API and this service. The API answers 503 until it has one.
2. Turn on the Message Content Intent, set this server's own invite codes in
   `WATCH_ALLOW_INVITES`, then set `MOD_WATCH_ON=1`. Within `WATCH_STATS_MINUTES` the first
   `stats` line shows `gateway=ready` and how many messages it has been handed.
3. Leave `MOD_WATCH_AUTODELETE` unset on the API at first. Every delete-class report then
   shows up in the mod-log as a flag, with Remove and warn, Remove and time out, and Ignore
   buttons. Watch how many are wrong (`GET /mod/stats` counts them per rule).
4. When that count is as low as you want, set `MOD_WATCH_AUTODELETE=1` on the API. The
   three delete-class rules are the only ones that can then remove a message, and only
   when every reason in the report is a fixed rule; the model never can.

## Tests

```
node tests/mod-watch-rules.test.mjs      # the rules, the BIP39 list, redaction
node tests/mod-watch-service.test.mjs    # the watcher, model tier, adapter and settings, against a fake API
node tests/bugspot.test.mjs               # what reads like a bug report (the chat channels), and what does not
node tests/mod-watch-battery.test.mjs    # the cases of the second review: what must never be a removal request, and the scam wording and dodges that must
```

Both run offline in a few seconds and are part of CI (`tools/run-js-suites.mjs`), with no
install needed. Neither connects to Discord: `index.mjs` is only the wiring to discord.js
(which it loads only once the settings check out), and the logic is in `rules.mjs`,
`llm.mjs`, `watcher.mjs`, `adapter.mjs` and `config.mjs`. The service test starts `index.mjs`
as a process on its two paths that never reach discord.js (switched off, and switched on
without its settings), checks that every report is one the API accepts (against the API's
own `parseFlag` when this checkout has it), and runs the adapter on objects shaped like
discord.js's. `bip39.mjs` is the English BIP39 list, checked against `dapp/bip39-english.js`
by the rules test.
