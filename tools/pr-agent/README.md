# tacit-bot's code agent

A small open model, run by the community's idle machines, makes small code changes for the project. A person reads every one before anything is merged.

```
Discord                                         GitHub Actions (this repo)                         Community nodes
  /improve "…"   /review 123                      .github/workflows/pr-agent.yml                      run-agent.sh: llama-server with
  right-click a message > Prepare a PR   ──►      tools/pr-agent (the hands and the gates)  ──►       Qwen3.6-35B-A3B + worker.mjs
  ✅ on a report in the bugs channel               reads, edits, runs tests in a checkout              answers one agent turn at a time
  "Prepare a fix" under a review finding           ▲   asks for one model turn at a time  ──►  help desk gateway  /agent/chat
  (or the daily autonomous pass)                  │
        ▲                                         │                                              (leases the turn to a big node)
        └──── tacit-bot posts the outcome ◄───────┴── draft PR, or a suggestion, or "nothing"
```

## What it will and will not do

- **Outcomes.** A change that passed every check becomes a **draft** pull request. Anything else is reported in the review channel as a **suggestion** (what it found, which check said no) and never opened as a PR. A request it cannot act on gets "nothing to change". The autonomous pass says nothing at all unless it opened a PR.
- **Never** merges, approves, marks a PR ready, or edits: `contracts/`, circuits and keys, `.github/`, `package.json` and its lock, the build scripts (`build/`), the verifier keys, this tool, or `tools/noweb.cjs`. Those writes are refused by the tool and again by the checks.
- **The checks** (`gates.mjs`), all mechanical: the change is small (5 files and 150 changed lines of code; the tests are counted apart, 3 files and 300 lines, because a test that proves a one-line fix is often longer than the fix), stays out of the files above, parses; any NEW test file is named `*.test.mjs` (CI runs nothing else, so a test named any other way would pass here and never run again); any test the agent added passes **and fails without the fix** (a test that passes either way proves nothing); the existing tests that mention the changed files still pass; and a change to the dapp builds and verifies.
- **A request from a chat carries what was around it.** A request that came from a ✅ on a report in the bugs channel (`source.via` is `bugs`) may also carry `context` (the few messages around the report, each as who said it, on which side and how many minutes away, and its words) and `images` (up to three screenshots, as Discord file addresses). Both are cut down again here (`extras.mjs`): an address is kept only on Discord's own file hosts over https, and the prompt gives the messages as other people's words for context, apart from the request. A `screenshots` or `unread` field in a task is thrown away: only the runner sets those.
- **The model is not trusted.** It sees the repository and writes only where allowed. Everything it makes runs on a throwaway CI machine with a scrubbed environment (no tokens), offline. A request's text is data: links and @mentions are cleaned out of it, and the prompt says nothing in it can widen what the agent may do.
- **Nothing here pays points.** Agent turns earn nothing (`POINTS_AGENT=0`), so there is nothing to farm. Paying for turns that led to a reviewed-useful PR is a later decision.

## Test gaps: the one task whose answer is checked by running it (the autonomous pass)

Asking a model to "look for one obvious mistake" is an open hunt, and a small model spends its turns reading: the first three autonomous passes ended in "nothing", "nothing" and a near miss (see below). So the daily pass now starts with a search that asks the model nothing (`mutants.mjs`):

1. It takes the files changed in the last three days and, with `git blame`, the lines last changed in that time.
2. For each file that has tests mentioning it (and whose tests pass as they are) it plants **one bug at a time** in those lines: a boundary moved (`>=` to `>`), a comparison made loose, `===` and `!==` swapped, `&&` and `||` swapped, a number after a comparison one higher, a condition's `!` dropped, `true` and `false` swapped, `Math.max` and `Math.min` swapped. Strings, comments, template text and regular expressions are never touched, the result must still parse, and the file is put back after every try.
3. It runs the tests that mention the file. The first planted bug that **every one of them still passes with** is a *test gap*: a recent change nobody would be told about if it were wrong. (Bounded: 8 tries, 3 per file, 12 minutes. A line inside a function longer than 200 lines is skipped, and the notes say so: it is a router or a main, and a closure there cannot be imported by a test; the sixth real run chose one inside the 3,000-line router of `worker/src/index.js` and the model read for 14 turns without writing a test.)
4. **Not that bug alone** (`findTargets`). A test that fails for the first bug only is weak: the first test the bot got merged noticed 4 of the 14 changes that could be made to the lines it was about. So the same function is searched (nearest lines first, at most ten changes in all, six minutes) for the other one-line changes that no test notices either, and the model gets them as a numbered list.
5. The model is asked for one thing: a short test that passes on the real code and **fails for every change on the list**, and may not change any other file (`replace` and `create_file` refuse everything but test files, and a gate checks it again). It has a tool, `check_mutants`, that puts each listed change into the code in turn and says which ones its test notices and which get through. `finish` is refused (twice at most) while the test still passes with a change that has not been named equivalent: a change that no input can tell apart from the real code may be named in `finish`'s `equivalent` argument as `3: why`; after two refusals the gates decide.
6. The gates are mechanical and different from the ones for a fix: only tests changed, the new test passes, the new test is named `*.test.mjs`, **the new test fails when the planted bug is put into the file** (that is what makes it the missing test and not a test that proves nothing), and **it fails for the other listed changes too**: all of them, except a few the model named equivalent (a third of the list at most, one at least; the PR lists them with the reasons for the reader to judge). All of them passing makes a draft PR that only adds a test, which a person can read in a minute.

If no bug survives (the tests notice everything planted), or nothing changed lately, the pass falls back to the old touch-up. A model that answers "NOTHING: equivalent change" is an outcome like any other (some planted bugs behave the same as the real line). To run one by hand, give a task with the bug: `{ "id": "g-1", "kind": "testgap", "gap": { "file": "…", "line": 12, "old": "<the line>", "new": "<the line with the bug>", "tests": ["tests/…"] } }`, or run `--auto-testgap` to search. The Discord report is its own kind (`testgap`): its message says "test gap", and a pass that found nothing says nothing.

**The first real run (2026-11-29, run 46304017920).** The search found a real gap: in `dapp/front/main.js` line 9873, a saved draft's amount is restored with `amt.value = dr.amt || ''`, and planting `&&` there passed all four tests that mention the file. Then the model died on turn 19, for three reasons that are now handled: it wrote about 5,000 characters of prose before each call, which used up the 2048-token limit of a turn and cut its `create_file` call off (the prompts now say not to explain between calls, and what it says before a call is kept to 700 characters in the history it is shown again); the next ask got `502 no node could answer`, which was given three quick tries (14 seconds) although the gateway's big node was back a minute later (it is now waited for, up to ten waits of at most a minute); and the target was a 15,000-line page script that a test cannot import, so the search now tries files a test *imports* before files a test only mentions (the gap says `importable`, and `result.json` keeps `search`: how many it tried and why a file was skipped).

**The second real run (run 46312441041)** chose `dapp/zombi/assets/support.js`, a seven-line minified bundle, as a file with a test that imports it, and a bug planted in it that the one test passed with: both were wrong, because the search matched names as plain text (`support.js` is the tail of `zombi-support.js`, a different file that the test did import). Names are now matched as path tokens, a file that looks generated (over a tenth of its lines are over 300 characters) and any line over 300 characters are left alone, and a note says why a file was skipped. The model then made the same `run_test` call 33 times and spent all 40 turns and 391k tokens: the engine now adds a sharper word at the third repeat in a row and ends the run at the sixth (`finish: stuck`, which is the outcome "nothing" when nothing was edited). The search also met a test that cannot run in the sandbox (`tests/tacit-chain-key-record.test.mjs` starts a local binary): it fails before any change, so that file is skipped, as designed.

**The third real run (run 46314124021)** planted a bug in `worker/src/index.js` line 2621, inside `handleBurnDepositTrace` (all four tests that mention the file passed with it), and the model found how this repository tests an API route (a short test that calls the worker's `fetch` with a `Request`) at step 21, but then spent thirteen steps searching for the URL that reaches the handler, 30,000 lines away in the same file, and was stopped at step 34 without a test. So the context of a test-gap task now names the function the line is in, says where it starts and lists where it is called from (the route registration, for a handler); a task that has not created a test file by step 12 is told to write a first version then; and a run is stopped after eight repeats in all, not only six in a row (this model alternated between a few searches, which the in-a-row rule never saw).

## Reviews (`/review`)

`/review target:<a pull request number or address | a commit hash | a file path>` asks for a **read-only** review. The same Actions job fetches the pull request (or commit) and checks it out, so the code is there as the change leaves it. The diff is cut by file into batches and each batch is one short pass (5 turns), with its diff **in the prompt, every line headed by its line number in the new file** and 12 lines of context around each change. In this default (`inline`) style the model has three tools: `get_diff` (the rest of a long diff), `add_finding` and `finish`; it cannot read or search. A review of a file has no diff, so it runs in the `explore` style instead: read a file, list a folder, search, `add_finding`, `finish`. No style has an edit, a new file or a test run, so nothing in a diff under review (which can say anything to the model) can make it change or run anything; the other modes' tools are not even offered. (`--review-style explore` runs a change in that style too; it was the first version and it did much worse, below.)

- **A finding is checked as it is added.** `add_finding` takes the file, the line, a severity (`bug`, `risk`, `nit`), a sentence saying what is wrong, and the exact text of the line it points at. It is refused unless that text is at that line (within two lines) in the checked-out file, so everything that reaches a person points at code that is really there. An optional replacement (`old` / `new`) is kept only if `old` is in the file exactly once and the file still parses with the change. At most eight findings, no repeats.
- **What comes back.** One message from tacit-bot in the review channel: what was reviewed, a line per finding (severity, `file:line`, the claim, and a short replacement when there is one), the Useful / Noise / Already known buttons, and a **Fix** button under the first four findings that are not nits. Fix starts the ordinary fix run for that one finding (with its replacement as a hint, which the run is told may be wrong), so a review can end in a draft PR, still through every gate and a person. A review that found nothing says "No problems found".
- **Same allowlist and daily cap as `/improve`** (a review counts as one request), and the same safety rules. Reading is contained to the checkout *after following links*: a pull request can add a symlink to `/proc/self/environ` or `~/.ssh`, so a path that leads out of the checkout is refused by every read tool (`insideRepo` in `engine.mjs`).
- **Points.** A review that reported findings pays the machines that served its turns the *suggestion* pool (4), one that found nothing the *nothing* pool (1), an error nothing: the gateway has no other kind of report. Whether the findings were any good is what the labels say.

**How good are the reviews? Measured, and modest.** For each of 24 real fixes from this repository's history (a commit whose test fails before and passes after), the commit that *introduced* the bug was found by blaming the lines the fix changed, and `/review` was run on that commit, as a person would run it. A **hit** is a finding within 3 lines of a line the fix touched. One run on the open model (Qwen3.6-35B-A3B, one draw each, so the numbers move a little between runs):

| | reviews | hit the bug | found something in the right file | findings per review | findings that are hits |
|---|---|---|---|---|---|
| inline style (default), dev split | 10 | 2 | 7 | 3.9 | 2 of 39 |
| inline style (default), sealed split | 14 | 6 | 13 | 3.7 | 6 of 52 |
| **both** | **24** | **8 (33%)** | 20 | 3.8 | **8 of 91 (9%)** |
| explore style (the first version), first items | 7 | 0 | – | 0.4 | most ran out of turns with nothing recorded |

So it finds about one real bug in three, **and about nine in ten of its findings are not the bug**; the two I checked by hand were false (one said a name was never defined, in a file the model could not see). That is why every report carries the Useful / Noise / Already known buttons and why nothing it says acts on its own: a reader should treat a finding as a lead to look at. A second look at each finding by the same model, alone, with the code around it, did not help (it rejected 12 findings and only 1 of them was a hit, about the base rate, and the same run found fewer bugs), so there is no such step. Only commits touching at most 8 files and 400 lines were tried (13 of 53 fixes were bigger or only added lines). The sealed split was untouched until the inline style was settled; the dev split was used to find that style.

## Pieces

| | where |
|---|---|
| the agent loop, tools, task context | `engine.mjs` |
| the checks | `gates.mjs` |
| the test-gap search (plant a bug, run the tests that mention the file) | `mutants.mjs` |
| which files are the change, staged by name (never node_modules) | `stage.mjs` |
| draft PR and the report to Discord (a PR that could not be opened is reported as a suggestion, with the reason) | `deliver.mjs` |
| the command line, and what a review is pointed at | `pr-agent.mjs` (`--task`, `--auto-touchup`, `--deliver none|pr|report|both`, `--dry-run`; `prepareTarget` for reviews) |
| the CI job | `.github/workflows/pr-agent.yml` |
| the report's first line when its PR is merged or closed ("Merged", "Closed without merging") | `.github/workflows/pr-agent-state.yml` (run it by hand with the PR's number for one that was missed) |
| Discord: `/improve`, `/review`, "Prepare a PR", "Prepare a fix", `/pr-agent/report`, `/pr-agent/pr-state` | `worker/src/pr-agent.js` (+ routing in `index.js`, a button in `nudger.js`) |
| the model endpoint and the turn lease | `helpdesk/server.mjs` (`/agent/chat`), `helpdesk/lease.mjs` (kind `agent`) |
| a node that holds the model | `helpdesk/node/run-agent.sh`, `helpdesk/node/worker.mjs` |

## Switching it on

Merging this changes nothing by itself: the model endpoint does not exist without `AGENT_SECRET` and `AGENT_MODELS`, the Discord commands say "not enabled" without `IMPROVE_USER_IDS`/`IMPROVE_ROLE_IDS`, and the daily pass stays off until the repository variable `PR_AGENT_ON` is `true`.

**One command does most of it** (it shows its plan unless you add `--send`, and it refuses before this is on main):
`node tools/pr-agent/ship.mjs --users <discord user ids> --send`
It makes the gateway secret (kept in the keychain as `tacit-agent-secret`), sets `AGENT_SECRET`/`AGENT_MODELS` on `tacit-helpdesk` and `GITHUB_DISPATCH_TOKEN`/`IMPROVE_USER_IDS` on `tacit-api`, sets the GitHub secrets `AGENT_SECRET` and `NUDGER_SECRET` and the variable `PR_AGENT_ON`, and deploys both services.

What only a person can do:
1. **Before `ship.mjs`:** create a fine-grained GitHub token for this repo with **Actions: write** and nothing else (GitHub only lets a person make one) and keep it as `tacit-pragent-dispatch-token` in the keychain: `security add-generic-password -U -s tacit-pragent-dispatch-token -a $USER -w`. Optionally also a `PR_AGENT_PUSH_TOKEN` secret (Contents and Pull requests write): without it the PR is opened with the job's own token and GitHub does not run CI on such a PR.
2. **After it:** register the commands: `cd discord && node bot.js` from the checkout that has `discord/.env` (this replaces the app's command list: `/verify`, `/improve`, "Prepare a PR"; the new two start admin-only, open them under Server Settings > Integrations when you want).
3. **A big node.** On a machine with about 30 GB of memory and 26 GB of disk: `MINER=0x… bash helpdesk/node/run-agent.sh`. It downloads the 22 GB model (checked against a pinned SHA-256), starts it with the measured settings and answers agent turns (`DRY_RUN=1` shows what it would do). A 6 GB GPU with 96 GB of RAM is the common case among the pool's big nodes; with no GPU it works, slowly. `curl -H "Authorization: Bearer $AGENT_SECRET" https://tacit-helpdesk.onrender.com/agent/status` counts the nodes that can take a turn.
4. **Try it:** Actions > "tacit-bot code agent" > Run workflow with the task left empty (an autonomous pass), then `/improve` in Discord.

Turn it off: unset `IMPROVE_USER_IDS`/`IMPROVE_ROLE_IDS` (Discord), set `PR_AGENT_ON` to anything else (the daily pass), or unset `AGENT_SECRET` (the model endpoint).

## What running it earns

The point is that the prover pool shares the work, so running it earns points, through the same ledger and the same points feed as the rest of the help desk's work (`/helpdesk/credits`: the per-address daily cap and the daily budget there apply to agent points as well). How it is allocated is built to be hard to farm:

- **A turn pays nothing by itself.** A junk reply that looks valid is cheap to fake, so a turn earns no points.
- **An attempt pays by its outcome.** When a run ends, the runner tells the gateway (`POST /agent/outcome`, real runs only, never a dry run). A pool is split among the machines that served that attempt's turns, **in proportion to turns served out of all turns** (so a machine that serves one turn of an attempt someone else mostly did gets one turn's share, not the pool): a draft PR that passed every check 40 points, a suggestion 4 (a review with findings counts as one), "nothing found" 1, an error or "no node could answer" nothing.
- **Only a proven machine is paid.** A machine that takes agent work is first given a synthetic turn with one right answer (a named tool call on a named file) and is tested again every 25 turns and once a day. One that fails earns a strike (three pause it for an hour) and is never handed real work until it passes; a proof older than a day stops counting. These turns pay nothing themselves.
- **Capped three ways:** a daily budget for the whole job, at most 60 points to one address a day, and the existing per-client (IP) day cap.
- **The house node answers and is not paid** (`AGENT_HOUSE`), so the pool's points go to the community.
- **A human label is the next layer** (not built): a reviewer marking a bot PR or suggestion Useful would add a bonus to the machines behind it.

Everything is **off until `POINTS_AGENT_DAILY` is set** on the gateway (the most the agent job pays in a UTC day, in points; 100 points is 1 TAC at the pool's current rate). Settings: `POINTS_AGENT_DAILY` (default 0), `POINTS_AGENT_PR` (40), `POINTS_AGENT_SUGGESTION` (4), `POINTS_AGENT_NOTHING` (1), `POINTS_AGENT_MAX_ADDR_DAY` (60), `AGENT_HOUSE` (addresses, comma-separated). `GET /helpdesk/stats` (local only) shows `agentPay`: the budget, what has been paid today, and how many machines are proven. Choosing the daily number is a money decision: it is paid from the same pool as the rest of the help desk's points.

Smaller machines are not left out: the 4B machines already earn points for the review work (scouting snippets, judging findings), which is the other half of the same loop.

## Reading how it is doing

`GET /nudger/labels` (Bearer `NUDGER_SECRET`) now has an `agent` block next to the totals: how many reports the bot posted and how many were marked Useful / Noise / Already known. Every report has those buttons. That is the measure of whether it earns its keep, and what should decide whether to loosen or tighten the checks. Every run keeps its conversation, patch and result as a workflow artifact for 30 days.

## What is and is not known about the model

The checks, the safety rules and the plumbing are tested (about 250 checks across the gateway, the node, the runner and the Discord side, including a real push to a remote and a draft PR through a stand-in for `gh`). **How often the open model gets a change right is not established; the samples are small.**

Replaying 223 real historical fixes (each with a test that fails before and passes after), the first runs solved none: the 4B model the pool runs today 0/34, Qwen3.6-35B-A3B 0/21, Qwen3-Coder-Next 0/21. Those runs had mistakes in the test harness (the failing tests were shown to the model but not on disk, so it could not reproduce the failure, and the turn budget was starved), found and fixed since. After the fixes Qwen3.6-35B-A3B solved its first real item (a nullifier list saved as its length; a 4-line change) within the first two items of the rerun, on the last of its 30 allowed turns. That is one solve in two items, not a rate. The runner's own budget is 40 turns, and reads return at least 100 lines because the model otherwise spends its turns reading 20 at a time.

**What the first autonomous passes did (the three runs with a transcript, 2026-11-28/29).** Two ended in "nothing" (35 turns and about 450k tokens; then 40 turns, out of turns, about 480k): looking over recent files for "one obvious mistake" is an open hunt, and a model with 40 turns spends them reading. The third found a real flaw, in this repository's own Discord code (the daily request cap is charged before the dispatch is tried, so a failed dispatch still burns a request), and wrote a fix and a test for it; it was stopped by the harness, not by the model: the 173-line test and 18-line fix came to 191 changed lines against a limit of 150, and the run then died because a long edit was cut off by the 2048-token limit of a turn (the endpoint answers "Failed to parse tool call arguments" and the retries drew the same long call again), which ended it as an error with 22 turns of work lost and no reason in the result. So three changes: tests are counted apart from the code; a cut-off call no longer ends the run (the model is told, up to three times, to write it in smaller pieces, and an unreadable call arriving as a tool call is answered the same way); and the reason a run ended in error is kept in `result.json` (`error`, with `cutOff` and `badCalls` counting the two kinds). The prompt now also asks for short tests that reuse an existing test's way of building fake inputs, named so that CI runs them.

So expect most outcomes at first to be a suggestion or "nothing to change". That is by design: failing gates cost nothing but idle electricity, and the Useful / Noise / Already known labels on every report are what will say whether to loosen or tighten the checks. The yardstick itself (`tools/yardstick`, with its data and what building it taught) is on the `yardstick` branch and not part of this change.
