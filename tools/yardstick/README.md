# The yardstick

How well can a model make a small change to this repository? 223 real changes from the project's own history, each with a test that **fails on the parent commit and passes on the fix** (twice, to rule out flaky tests), so a model's answer is graded by the project's own tests and not by anyone's opinion. The changes are recent, so a model trained before them cannot have memorised the answers.

```
mine.mjs      candidate commits since 2026-08-01: in-scope source + a test changed together   (git log only)
clone.sh      a throwaway sparse checkout that shares your repo's objects (your tree is never touched)
validate.mjs  keeps a candidate only if its tests pass on the fix and fail on the parent, twice (offline, low priority)
split.mjs     data/dev.jsonl (108) and data/sealed.jsonl (115), split by a hash of the commit id: sealed items are only ever scored, never read while tuning
agent.mjs     the model arm: a tool-calling loop (read, search, edit, run a test) against any OpenAI-style server; --oracle applies the real fix instead, to check the grader
report.mjs    per-model results; dev items one by one, sealed items as totals only
agent.test.mjs  the loop against a scripted fake model (compaction, repeated-call guard, transcripts)
```

**Run `agent.mjs` only in a throwaway checkout on a throwaway machine:** the model's edits and the tests it runs execute there.

Three ways to pose an item: `symptom` (the one-line request only; the tests are hidden and grade the result), `tests-given` (the failing tests are on disk and in the prompt: a red CI run), and `--hints` (also shows the source files the failing tests import: where a finding or a touch-up task would already point). 152 of the 223 can be posed as `symptom`; the others need a symbol the fix introduces, which nobody could guess.

`data/oracle-unsolved.txt`: the real fix was applied through the grader on the test machine for the first 76 items, and 73 passed; these 3 did not (they depend on the machine) and are excluded from every score. The other 147 have not had that check yet.

## What building it taught (each of these produced a false zero before it was fixed)

1. **A model must be able to run the failing test.** In `tests-given` the failing tests were in the prompt but the checkout was at the parent commit, where the old, passing test files were on disk. The model ran them, saw them pass, and reported "already passes, no changes needed". Every `tests-given` zero before the fix measured a setup that could not be solved. The commit's tests now go on disk before the model starts.
2. **Prompt reading dominates, not generating.** An agent turn re-reads a growing conversation. For a mixture-of-experts model with its experts in system RAM, `-b 2048 -ub 2048` lets big prompts use the GPU: prompt processing went from ~230 to 630-900 tokens/s (3-4x) for a few hundred MB of VRAM.
3. **The window fills with old tool output**, ending runs for a limit the harness set. Past ~60% full, all but the last four tool results are cut to a line each (the saved transcript keeps everything).
4. **Models read 20 lines at a time** and spend the whole budget reading. A read now returns at least 100 lines. (The turn budget matters: the first solve below came on turn 30 of 30. A launcher script of mine silently overrode the 45 turns I had asked for with its own 30, because the loop reads the first copy of a flag; the launcher now puts the caller's flags first.)
5. A stale keep-alive socket makes Node's `fetch` throw before anything reaches the server (6 of the 4B's first 20 attempts). Connection errors are retried.
6. Concurrent model servers share one CPU: three at once made each run at a quarter of its speed. Measure one at a time.
7. **A repeat guard must know about edits.** A guard that refused "the same call twice" also refused re-running a test after the model had edited the code, so the model could not verify its fix and concluded the tool was caching. After any successful edit a read, a search or a test run can answer differently, so repeating one is allowed again (an edit counter is part of the guard's key).
8. **A model that wrote invalid JSON writes it again from the same seed.** llama-server answers 500 "Failed to parse tool call arguments" and a plain retry is the same draw. A retry now uses another seed and a little more temperature.

## Measured so far (2026-11-28, small samples)

Models run with their experts in system RAM and attention on the GPU (about 3.4 GB of VRAM, the shape of the pool's 6 GB-GPU, 96 GB-RAM nodes), on a 16-core server CPU, so speeds are an upper bound for a laptop.

- **Qwen3.6-35B-A3B**, alone: decode ~39 tokens/s, prompts ~800 tokens/s with big batches.
- **Before the fixes** (items posed so they could not be solved, or with the starved budget): the 4B model the pool runs today 0/34 attempts (6 more were server errors and are not counted), Qwen3.6-35B-A3B 0/21, Qwen3-Coder-Next 0/21, across symptom, tests-given and hints runs. Read these as "the setup was wrong", not as the models' ability.
- **After the fixes** (tests on disk, an edit-aware repeat guard, 45 turns, reads of 100+ lines, the source files the test imports shown): Qwen3.6-35B-A3B solved **4 of the first 14 items** in one attempt each (`results/qwen3.6-35b-a3b-2026-11-28.jsonl`). The other 10: 2 died on llama-server rejecting the model's invalid tool-call JSON (fixed since: a retry is a different draw), 2 hit the context limit, 2 stopped calling tools, 3 used all 45 turns without editing, 1 finished with a wrong change. n=14 is a range, not a rate: about 1 in 4, with a 95% interval of roughly 12% to 55%.
- **The solved items change from run to run.** An earlier 30-turn run (with the broken repeat guard) solved 2 of the first 8 items, a partly different pair. So a few draws per item should beat one; two more draws on each of the 14 are being run to measure that. Qwen3-Coder-Next and the 4B have not been re-run under the fixed setup.

The number to watch is the share of attempts that pass the hidden tests (`pass@1`) and the share that pass in any of several attempts (`pass@k`): because a pass is mechanical, a community running many attempts in idle time turns a modest pass@1 into candidate changes for a person to review (see `tools/pr-agent`).

## Reviews: can the agent find a bug in the commit that introduced it? (2026-11-28)

`review-bench.mjs` takes the validated fixes, finds the commit that introduced each bug (blame the lines the fix changed; the commit owning most of them), and runs the agent's `/review` on that commit. A hit is a finding within 3 lines of a line the fix touched. Finding the introducing commits needs the full history (do it with `--precompute` on a full clone: on a blobless clone `git blame` fetched every old version of one file over the network for more than ten minutes), then the reviews run anywhere with `--intro`.

Qwen3.6-35B-A3B, one draw per commit, commits touching at most 8 files and 400 lines (26 of 53 fixes qualified; 24 were run):

| version | reviews | hit | right file | findings per review | findings that are hits |
|---|---|---|---|---|---|
| inline style (default now), dev + sealed | 24 | 8 (33%) | 20 | 3.8 | 8 of 91 (9%) |
| the same plus a strict second look at each finding | 24 | 4 (17%) | 14 | 2.1 | 2 of 50 (4%); 12 rejected, 1 of them a hit |
| explore style (the first version, whole diff), first 7 | 7 | 0 | – | 0.4 | – |

What it taught: (9) a page of a diff larger than the cap on a tool result was cut without the note on where the next page starts, and the model asked for the same page 21 times; (10) a small model free to read code reads until its turns ran out and records nothing, while with the diff in the prompt, line numbers on it and no way to read, it records findings; (11) a second look by the same model did not separate real findings from false ones (it rejected hits at about the rate it rejected everything); (12) run-to-run differences are large at n = 24, so a change of a few hits is not a result. Rows: `results/review-inline-2026-11-28.jsonl`, `results/review-inline-verified-2026-11-28.jsonl`.
