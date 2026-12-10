# Round-five findings

Reviewed Tacit input: [`8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`](https://github.com/z0r0z/tacit/tree/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45). The mathematical Ziren input remains 6a9a8f2; the observed host/artifact input is df22272. This report concerns source/model alignment and arithmetic, with no claim of full production verification.

## R5-1 — the deposit has three distinct amounts

A deposit record commits the full funded amount. Its pool intake is the rounded-up cost of the specified shares, and its refund is funding minus that cost. Early reclaim and landing accumulation caps use cost. Initial deposit admission still checks funded amount against its cap. On accepted landing, pending decreases by full funding, in-chain increases by cost, and the difference is credited to the named refund recipient in base units. The source's overfunding behavior therefore needs more than a pool-only conservation statement.

The inherited 17 cost/refund theorems are preserved and reviewed. New block and contract results connect the funded record, arithmetic effects, cap accumulation, pending removal and currency-aware refund liability. Duplicate/unavailable-record, underfunding and rollback boundaries are explicit. The source differentials provide finite correspondence evidence; the full Rust and EVM machines remain outside the Lean model. See [ROUND5_BLOCK.md](ROUND5_BLOCK.md) and [ROUND5_CONTRACT.md](ROUND5_CONTRACT.md).

## R5-2 — recent landing is no longer the freeze clock

The reviewed freeze predicate requires a queued head old enough for `FORCE_DELAY + EXODUS_AFTER`. It no longer checks `lastLanded + EXODUS_AFTER`. An unrelated recent landing cannot postpone the same old head's deadline. Advancing the queue to a younger head can delay eligibility because the head itself changed. `stuck()` and skip timing still use `lastLanded`; their rules are unchanged.

The old last-landed blocking statements and skip-only symbolic specification are retired or replaced. New queue-age statements and concrete compiled harness cases reflect both situations. Lean verifies the transcribed predicates; compiler evidence does not establish symbolic execution success. See [ROUND5_CONTRACT.md](ROUND5_CONTRACT.md) and [ROUND5_SYMBOLIC.md](ROUND5_SYMBOLIC.md).

## R5-3 — the bind commitment domain includes chain ID

The preimage is now ordered as chain ID, contract address, bind key, nullifier key and destination. The model records chain ID explicitly. A chain change changes the modeled preimage, while any conclusion about differing hash outputs retains the required collision boundary. This does not assume Keccak is globally injective or prove a chain-to-chain operational property from hashing alone.

## R5-4 —32 queries change both numeric accounting and relation identity

The security model and codec derive their query count from `SpendShape`. The actual description hashes to `43f9d81777712d01fb2f81e718e7633476c3de291f1c563e112e8bd23907519d`, matching source and artifact pins. Deliberate description/literal/query/pin mismatches are rejected by the binding check.

With 20 query-grinding credit bits, the DKT26 minimum-of-terms optimum has m9 and floor 113. Removing that credit at fixed m9 yields floor 93. Reoptimizing with zero credit yields m128 and floor 95. This explains the source's approximately 93 without silently conflating the two optimization problems. The BCIKS20 comparison remains floor 96 at m3. The round-four30-query 109/89 figures remain historical.

The finite curve certificates and real AIR probe verify inputs and arithmetic, not the DKT paper's applicability, grinding-cost assumption, whole-protocol event sum or quantum security. See [ROUND5_SPEND_SECURITY.md](ROUND5_SPEND_SECURITY.md).

## R5-5 — wallet code is unchanged; the caller contract is clearer

Only the signature-root documentation changes. All non-doc-comment lines match the previous pinned file byte for byte. The comment requires the v2 wallet's own signed message; Rust still receives only the signature and uses the same PRF label. The caller's choice of message and its signature security remain external assumptions. No new key-derivation theorem follows from the doc clarification.

## R5-6 — source repinning and release identity are separate

The 81-input lock now names the reviewed Tacit snapshot for all 35 local files. Exactly10 hashes changed; 25 are unchanged. The entry-code checker compares the current fixture with its current observed pin. The mathematical Ziren certificates retain 6a9a8f2; the host/artifact revision df22272 is recorded separately. It has not been independently substituted into those certificates.

The source repin is complete. No separate final-release designation, complete independent rebuild/key-map/plan correspondence, deployed code evidence, actual shape registry or symbolic runner results were established in this pass. These do not block the requested model review and source repin, and they remain explicit limitations. See [ROUND5_SOURCE_STATUS.md](ROUND5_SOURCE_STATUS.md).

## Earlier results

[ROUND4_FINDINGS.md](ROUND4_FINDINGS.md) preserves the earlier findings at their original source revisions. The private row-geometry reconciliation, K59/K58 conservatism, narrow query margin, conditional stripe bounds, continuation liveness and codec composition boundaries remain as stated for those inputs. Round five supersedes the changed spend figures and financial predicates only after the source review described above.
