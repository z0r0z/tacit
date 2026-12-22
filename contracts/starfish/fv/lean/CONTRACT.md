# Contract to Lean map

Which Lean definitions model which function of `TacitBlocksV2.sol` and `TacitSeatsV2.sol`, and which theorems state what the function does. The sources are the beta contracts at commit `58afa1ea8fbb4da9a515ae516618a1e7aa56cac9`, pinned with their hashes in [`source-lock.json`](source-lock.json); line numbers below are that commit's. Every theorem has a plain-English entry and a source link in the [README index](README.md).

The Lean files are hand transcriptions, not extractions. The contract's text is held to them by the source hashes, by the differential comparisons of the contract's guards with the Lean guards, and by the symbolic harnesses compiled against the pinned contract, all run by `scripts/validate.py`. None of these is a refinement proof. What no theorem here covers: the EVM, token code, hashing and the proof verifiers (their answers are inputs), gas, and machine-width behaviour beyond the stated guards. [LIMITATIONS.md](LIMITATIONS.md) and [AXIOMS.md](AXIOMS.md) give the boundaries.

## TacitBlocksV2.sol

| Function (lines) | Lean model | Theorems |
|---|---|---|
| `deposit` (784-810) | `EntryPoints.depositCall`, `CurrencySolvency.deposit`, `ContractRefinement.depositRecord` | `depositCall_refines`, `deposit_record_refines`, `depositRecord_coherent`, `rejected_receipt_rolls_back` |
| `reclaim` (816-834), `_pastCaps` (839-842), `stale` (846-850) | `ContractDelta.reclaimEligible`, `pastCaps`, `reclaimAtCall`, `EntryPoints.reclaimCall` | `reclaimAtCall_refines`, `reclaimAtCall_success_timing`, `current_cap_fit_blocks_early_nonstale_reclaim`, `previous_cap_protects_during_window`, `previous_cap_expires_at_window`, `live_queued_deposit_cannot_reclaim`, `frozen_reclaim_bypasses_time_and_queue`, `reclaim_exact_wait_boundary`, `cost_fit_reclaim_rolls_back`, `reclaimCall_refines`, `failed_transfer_rolls_back` |
| `_cost` (919-923) | `ContractDelta.sourceCost` | `sourceCost_uint256_safe`, `sourceCost_eq_ceilDiv`, `sourceCost_genesis_eq_shares`, `rust_cost_agrees_with_source`, `sourceCost_le_funded_iff`, `nonstale_exactly_covers_sourceCost`, `pricedInput_covers`, `pricedInput_refund_unit_exact` |
| `force` (942-971) | `EntryPoints.forceCall`, `CurrencySolvency.force` | `forceCall_refines`, `failed_force_rolls_back`, `escrow_within_mask_fits_field` |
| `_lag` (977-986), the packing of `forcedAt` (277-279, 967) | `EntryPoints.lagAt`, `post`, `QueueEntry`, `packForced` | `lagAt_first_entry`, `lagAt_le_max`, `lagAt_le_unread`, `lagAt_slow_posting_earns_nothing`, `lagAt_read_burst_earns_nothing`, `lagAt_fits_field`, `maxLag_fits_field`, `post_keeps_well_lagged`, `forcedAt_layout`, `forcedAt_roundtrip`, `packForced_is_the_source_or`, `field_masks_read_the_fields` |
| `refundForced` (1016-1027) | `EntryPoints.refundForcedCall`, `ForcedQueue.refundRecordOK`, `CurrencySolvency.refundForced` | `refundForcedCall_refines`, `failed_refund_forced_rolls_back`, `settled_entry_never_refundable`, `refund_clears_only_the_fee`, `ForcedEscrow.no_second_refund`, `ForcedEscrow.refund_available` |
| `openUntil`, `backlogged` (1032-1039) | `Block.openUntil`, `Block.backlogged` | `open_day_is_never_backlogged`, `open_day_fits_third_pass_over_margin` |
| `land`: guards before the verifiers (1056-1078) | `LandAdmission.landGuards`, `verifyFrom` | `too_many_spends_rejected_before_verification`, `within_cap_reaches_verification`, `verifyFrom_never_cap`, `cap_boundary`, `maxSpends_is_45` |
| `_admit`: queue guard (1233-1273, guard at 1268-1271) | `Block.queueAccepts`, `maxForced` | `maxForced_is_four`, `queue_due_progress`, `queue_overdue_head_accepts_iff`, `queue_no_due_left_below_cap`, `queue_open_day_owes_nothing` |
| `land`: the 18 public words and list hashes (1080-1098, `_checkOutputs` 1499-1529, `_listHash` 1531-1533) | `Statement` | the `Tacit.Statement` theorems in the README index |
| `land`: deposits, exits, migrations, caps (1095-1151, `_migrate` 1279-1306) | `EntryPoints.landCall`, `landInputs`, `creditMany`, `ContractDelta.landOne`, `landKeyedInputs` | `landCall_refines`, `landCall_keeps_solvency`, `land_failure_rolls_back`, `landInputs_refines`, `creditMany_refines`, `landOne_refines`, `landOne_refund_exact`, `landOne_cannot_consume_twice`, `over_cap_land_rejects`, `duplicate_deposit_batch_rejects` |
| `land`: the pass-over run (1159-1165) | `EntryPoints.passOver`, `Clocks` | `passOver_starts_a_run`, `passOver_run_at_most_three`, `first_pass_over_marks_run_start`, `later_pass_over_keeps_run_start` |
| `land`: escrow of the entries taken (1166-1185) | `EntryPoints.pushMany`, `landPaidCall`, `ForcedQueue.takenFees`, `passedFees` | `pushMany_refines`, `landPaidCall_refines`, `landPaidCall_keeps_solvency`, `passed_over_escrow_stays`, `ForcedEscrow.reachable_pass_over`, `takenFees_ignores_passed_over`, `pure_pass_over_pays_nothing` |
| `land` payout construction and `_migrate` (1099–1185, 1294–1305) | `PayoutAttribution.payments`, `obligation` | `PayoutAttribution.ordered_amounts`, `attributed`, `history`, `landing` |
| `_stash`, `_payOrCredit`, the payout loop (1186-1229) | `RecipientPayouts.schedule`, `EntryPoints.pushPayouts`, `landPushedCall` | `RecipientPayouts.scheduled_landing`, `RecipientPayouts.roster_landing`, `pushPayouts_refines`, `pushPayouts_keeps_solvency`, `pushPayouts_payable`, `push_keeps_backing_gap`, `landPushedCall_refines`, `landPushedCall_keeps_solvency`, `landPushedCall_failure_rolls_back` |
| `withdraw` (1310-1318) | `EntryPoints.withdrawCall`, `CurrencySolvency.withdraw` | `RecipientPayouts.withdrawal_bridge`, `RecipientPayouts.no_replay`, `withdrawCall_refines`, `solvent_withdraw_needs_no_extra_cash_guard`, `failed_transfer_rolls_back` |
| `stuck`, `skipWait`, `_skipRun` (669-690) | `ContractRefinement.stuck`, `skipWait`, `effectiveRun`, `stuckAfter`, `exodusAfter` | `stuck_has_demand_and_skip_age`, `capped_skip_waits`, `fourth_wait_after_exodus`, `stuckAfter_is_first_wait_and_a_day` |
| `_exodusDue` (1391-1400), the gate of `freeze` | `EntryPoints.exodusDue`, `freezeEligible`, `Clocks` | `empty_queue_shuts_exodus`, `freeze_demands_unserved_queue_age`, `unserved_queue_age_necessary`, `unserved_queue_deadline_suffices`, `landing_preserves_unserved_exodus`, `later_landing_never_hastens_exodus`, `stuck_chain_freezes_at_age`, `pass_over_run_freezes_at_age`, `queued_before_the_run_keep_their_lag`, `exodus_due_within_max_lag`, `exodus_due_within_max_lag_of_well_lagged`, `recent_landing_can_remain_freezable`, `fourth_skip_wait_exceeds_exodus`, `landing_clock_exact` |
| `freeze` (1359-1385), `inChain` (289-291) | `ContractRefinement.freezeHeld`, `takenAtFreeze`, `inChainAtFreeze` | `freezeHeld_bounds`, `freezeHeld_preserves_kept`, `freezeHeld_zero_escrow_is_unchanged`, `inChainAtFreeze_eq_min`, `inChainAtFreeze_le_pool`, `nothing_taken_when_pool_is_counted` |
| `exit`, `_exit` (1451-1494) | `EntryPoints.exitOne`, `exitNotes`, `exitCall`, `ContractRefinement.takeUnits`, `payout` | `scaled_exit_refines_exodus`, `payout_le_reserved`, `takeUnits_conservation`, `payouts_weighted_bound`, `aggregate_exodus_le_held`, `aggregate_exodus_le_held_from_freeze`, `exodus_credits_keep_pending_and_owed`, `scaled_note_refines`, `exitOne_financial_step`, `exitOne_cannot_credit_same_nullifier_twice`, `exitNotes_refines`, `exitCall_preserves_solvency`, `all_duplicate_exit_batch_reverts`, `failed_exit_batch_rolls_back_nullifiers_and_books` |
| `commit`, `bind` (1416-1443) | `ContractRefinement.commitTime`, `bindCall`, `ContractDelta.bindWords`, `domainBindCall` | `commit_keeps_first_nonzero`, `bindCall_success_guards`, `bindCall_refines_earliest`, `bindCall_replacement_is_earlier`, `bindWords_injective`, `different_chain_ids_have_distinct_bind_inputs`, `domainBindCall_requires_current_domain_commitment`, `different_chain_commitments_under_noncollision` |
| `switchTac` (744-759) | `EntryPoints.switchCall`, `ContractRefinement.switchTac`, `CurrencySolvency.switch` | `switchCall_refines`, `switchCall_refused_when_frozen`, `switchCall_bad_token_rolls_back`, `not_switched_iff_initial`, `switchTac_once`, `switchTac_preserves_liabilities`, `switched_supply_exact_backing`, `no_switchTac_after_freeze` |
| `setCaps` (700-708), `capsAt` (711-713), `capOf` (716-719), `_capIn` (903-905), `_packCaps` (908-910), `_units` (913-915); the caps `_admit` ties a block to (1261-1263); the cap clauses of `deposit` (795-796) and of the deposit loop of `land` (1122-1125) | `GovernanceCaps.setCaps`, `capsAt`, `capOf`, `packCaps`, `capIn`, `unitsOf`, `depositFits`, `Reach`, `Tracks`, `JointStep` | `setCaps_needs_governance`, `setCaps_timing_rule`, `setCaps_window_boundary`, `setCaps_spacing`, `setCaps_writes`, `refused_setCaps_is_a_noop`, `reach_tracks`, `block_finds_the_caps_in_force`, `admitted_block_names_the_caps_in_force`, `genesis_caps_apply_at_every_time`, `unitsOf_exact_in_range`, `unitsOf_clamps`, `capIn_packCaps`, `packCaps_eq_iff`, `capOf_packCaps`, `depositFits_iff`, `land_refuses_past_the_packed_cap`, `past_caps_refuses_every_landable_block`, `not_past_caps_fits_a_landable_block`, `cap_change_leaves_the_books_alone`, `solvent_across_cap_changes`, `non_inflow_survives_every_cap_change` |
| `verifierAt` (613-616), `_enabledCount` (618-622), `scheduleDrop` (625-632), `cancelDrop` (635-637), `_cancelDrop` (639-645), `drop` (650-661), the verifier list the constructor fixes (541-564), the cancel and the clock of `land` (1152-1153, 1174) | `VerifierDrop.verifierAt`, `enabledCount`, `scheduleDrop`, `cancelDrop`, `drop`, `landed`, `Step`, `Run`, `Inv` | `verifierGuard_iff`, `verifiers_are_distinct`, `scheduleDrop_needs_governance`, `cancelDrop_needs_governance`, `scheduleDrop_refuses_the_last_verifier`, `scheduleDrop_effect`, `scheduleDrop_forgets_the_prior_drop`, `drop_after_cancel_is_refused`, `drop_success_guards`, `drop_before_its_time_is_refused`, `drop_after_the_grace_is_refused`, `first_verifier_needs_a_stuck_retired_chain`, `landing_cancels_a_pending_first_verifier_drop`, `reachable_satisfies_the_invariant`, `one_verifier_always_stays`, `drop_waits_the_delay_and_expires`, `first_verifier_drop_follows_the_last_landing`, `run_never_re_enables_a_verifier`, `scheduled_verifier_is_the_one_dropped`, `scheduled_drop_is_made_inside_its_window` |
| `retire` (726-733), `_deadEnd` (878-880), `_delegated` (883-886), `tokenOf` (894-900), the first guards of `deposit` (785-787) | `GovernanceHelpers.retire`, `deadEnd`, `delegated`, `tokenOf`, `depositGate` | `retire_needs_governance`, `retire_is_once`, `retire_success_guards`, `retire_names_a_live_successor`, `retired_chain_takes_no_deposit`, `deposit_gate_success`, `deadEnd_ignores_the_switch`, `delegation_designator_is_caught`, `tokenOf_answers_exactly_on_the_assets`, `tokenOf_is_one_to_one`, `switch_keeps_the_tokens_distinct` |
| `_tryTransfer` (1321-1332), the decision of `_payOrCredit` (1215-1229), `_heldOf` (1404-1408) as `freeze` reads it (1368-1380) | `GovernanceHelpers.tryTransfer`, `payOrCredit`, `pushedAmounts`, `heldOf`, `freezeReads` | `tryTransfer_iff`, `failed_call_is_never_paid`, `empty_answer_needs_code`, `odd_answers_are_not_paid`, `dead_end_payout_is_credited`, `failed_push_is_credited`, `pushed_and_credited_cover_every_payout`, `selected_pushes_are_payable`, `selected_pushes_keep_solvency`, `unread_balance_never_reads_as_zero`, `freeze_reverts_if_a_balance_is_unread` |

## From settlement to recovery

### One payment list and one landing

1. [SettlementFreeze](Tacit/SettlementFreeze.lean) proves the ledger calculation once for an arbitrary asset. Its ETH specialization allows any cap in base units and any virtual unit count. Given a solvent starting ledger, matching recipient books, whole pending units, a duplicate-free roster covering all slots and the correct credit sum, success of the paid call suffices. The proof derives success of the subsequent pushes for the supplied outcomes.
2. [SettlementFreezeAssets](Tacit/SettlementFreezeAssets.lean) relates each one-based contract asset ID to its zero-based pricing index and active address (894–929). It adds canonical tags, complete credits, distinct addresses, ETH-only escrow and exact balance effects for a single projected call. The original TAC balance stays untouched after a switch. The pricing lemma requires a matching cost result.
3. [GlobalPayouts](Tacit/GlobalPayouts.lean) follows exits, deposit refunds, migrations and the ETH fee in contract order (1099–1229). Even an exact-cost refund occupies a position. Outcomes attach before filtering. Token projections add a zero fee placeholder solely to match the per-asset schedule. In the 17-slot control, restarting observation indices at zero changes the DAI result.
4. [JointLanding](Tacit/JointLanding.lean) commits one world (1056–1229). `Source` ties pending records, cursor and fees to it. The guards, canonical tags and all four projected settlements must pass. Failure publishes neither writes nor payments. Success consumes the listed keys and updates migrations, cursor, credits and balances together. `Ready` also requires valid addresses, matching token and cash, zero token escrow, solvency, consistent books and pending units, and a complete roster with the correct total, including zero slot destinations. The global cash equations then follow from execution.

### What a token can see during freeze

[AtomicFreeze](Tacit/AtomicFreeze.lean) models the guards, writes and reads in lines 1359–1408.
The frozen flag and roots change first. The loop processes ETH, TAC, DAI and wstETH in order.
It writes a positive excess before observing that asset’s balance, then writes its reserve.
The old pool words remain visible until the loop finishes. In
[`tokenReadOrder`](Tacit/AtomicFreezeExamples.lean), TAC and DAI refuse unless they see the expected
intermediate fields, including earlier reserves and their own old reserve. A failed call or
short reply rolls back every provisional write and suppresses the event. A readable reply
uses its first word, even zero. The examples also test a late failure and retry.

### Connecting two transactions

[`RecoveryBridge.bridge`](Tacit/RecoveryBridge.lean) uses `JointLanding.settlement`,
`AtomicFreeze.fields` and `ExodusConservation.capture_start`. The bridge uses
`PayoutAttribution` and `RecipientPayouts` for settlement and `ExodusConservation` for recovery.
The indexed fee history in `ForcedEscrow` and the independent ETH bounds in `EthSolvency`
complement this argument. Neither theorem family is a premise. The payment model uses `ForcedQueue`.

`Accepted` requires source agreement, a successful landing, readiness for each asset,
a passing freeze and `Agreement`. The latter supplies the height, commitment, decoded image,
clocks, truncated landing time and cursor. The address selection, ETH cash, pending amounts,
escrow, owed totals, credits, payments and old pool counts must match the committed world.
Pending and escrow must convert exactly to whole units and the counts must fit the old pool
fields. Taken counts start at zero and the external exited list starts empty. Each active
token must answer truthfully at its actual read point. The controls show that stale counts,
a false DAI answer and too little ETH can all pass the freeze checks alone.

With U = 10^10, reported and counted in pool units and protected amounts in base units,
the proof derives coverage of pending, owed and escrow. Only ETH has escrow.

```
held = min(reported × U, cash − pending − owed − escrow)
taken = max(reported − counted, 0)
frozen chain = min(reported, counted) × U
```

`Captured` connects the stored reserves and counts to the recovery ledger, decoded pool
and shares, and fixes virtual units at 100000 for ETH and wstETH and 100000000 for TAC and DAI.
For every per-asset history, `recover` bounds issued exit credits by held and proves

```
cash = pending + escrow + outstanding credits + (held − issued) + fixed surplus
recipient credit + recovery payments + committed payments
  = pre-landing payments + pre-landing credit + landing obligation + recovery earnings
```

Recovery payments and earnings start at zero. Exits (1451–1494) and forced refunds
(1016–1027) earn credit. Withdrawals (1310–1318) pay it. For zero credit, `_pay` (1334)
returns before calling the token, so `transfer` means no transfer was needed or it succeeded.
The accounting theorem covers either Boolean. Reclaims (816 onward) reduce pending and cash.
To preserve agreement with the external ledger, start with `track` and apply the four call
lemmas with their guards and bounds. An abstract history alone gives no such agreement.

In the [DAI example](Tacit/RecoveryBridgeExamples.lean), recipient 7 starts with one unit of
credit. Landing pays two units and leaves another unit unpaid. With eight units of cash,
one pending and two owed, a reported pool of seven leaves five held (50,000,000,000 base units).
The frozen pool has seven shares and the exit note holds three. Since the pool and share
counts are equal, the note converts to three units. The exit issues
`(3 × 50,000,000,000) ÷ 7` = 21,428,571,428 base units with remainder 4.
Withdrawing the combined credit pays
41,428,571,428 and leaves 38,571,428,572 in cash.

## TacitSeatsV2.sol

| Function (lines) | Lean model | Theorems |
|---|---|---|
| `claim` (182-200) | `SeatsStakes.claim` | `deleted_record_pays_nothing`, `claim_pays_exactly_the_due_stakes` |
| `retire`, `proposeHouse`, `cancelHouseProposal`, `acceptHouse` (204-236) | `HouseTransfer.Step` | `house_never_becomes_zero`, `only_named_address_can_accept`, `house_changes_only_on_accept`, `retire_is_permanent`, `retire_cannot_repeat`, `propose_replaces_any_prior_proposal`, `execution_preserves_liveness` |
| constructor (117-127) | `SeatsTerms.Terms`, `Terms.reverts`, `Terms.config`, `SeatsContract.State.init` | `constructor_reverts_iff`, `uint192_headroom`, `constructed_terms_are_in_range`, `epoch_length_in_range`, `stake_fits_the_exit_record`, `init_house_leads_every_slot` |
| `stakeToken` (130-136) | `SeatsTerms.stakeToken`, `ChainAnswer` | `stakeToken_without_a_chain`, `stakeToken_follows_the_chain`, `stakeToken_reverts_on_a_bad_answer`, `stakeToken_is_an_address` |
| `join` (139-151) | `SeatsContract.State.join`, `joinEffect`, `SeatsTerms.receivedExactly` | `join_requires_an_exact_stake`, `join_succeeds_iff`, `join_appends_the_next_seat`, `join_books_the_stake_in`, `join_keeps_the_current_draw` |
| `leave` (155-178) | `SeatsContract.State.leave`, `leaveEffect`, `leaveRecord` | `leave_succeeds_iff`, `leave_moves_the_last_seat_into_the_gap`, `leave_restarts_the_wait`, `leave_keeps_the_current_draw` |
| `claim` (182-200), guards and effect only | `SeatsContract.State.claim`, `claimEffect` (not yet related to `SeatsStakes.claim`) | `claim_succeeds_iff` |
| `retire`, `proposeHouse`, `cancelHouseProposal`, `acceptHouse` (204-236), election side | `SeatsContract.State.retire` and the three house calls, `houseView`; `SeatsElection.houseAt` | `house_calls_are_house_transfer_steps`, `retire_keeps_the_current_draw_of_the_house`, `retire_keeps_the_current_draw`, `retire_takes_the_house_out_from_next`, `houseAt_le`, `houseAt_standing`, `houseAt_gone`, `houseAt_stays_out` |
| `announce` (239-242) | `SeatsContract.State.announce` | `announce_succeeds_iff` |
| `turn` (245-256) | `SeatsElection.Board.turn`, `keepSeed`, `turnResult`, `SeatsContract.State.turn` | `turn_never_reverts`, `turn_ignores_the_caller`, `keepSeed_ne_zero`, `turn_keeps_other_epochs_seeds`, `turn_seed_write_once`, `turn_keeps_the_seed_in_the_window`, `turn_leaves_a_seed_in_the_window`, `turn_changes_a_seed_only_in_the_window`, `turn_in_the_first_block_keeps_nothing`, `turn_after_the_window_keeps_nothing`, `turn_with_an_empty_draw_keeps_nothing`, `first_caller_fixes_the_seed`, `turn_writes_only_a_seed`, `turn_leaves_every_draw_alone`, `turn_has_no_revert_condition`, `offset_eq_mod`, `epoch_start_le_block`, `offset_lt` |
| `leader`, `leaderAt` (259-274) | `SeatsElection.leader`, `leaderAt`, `leaderOf`, `roleOf`, `Role` | `leaderAt_eq_leaderOf`, `leaderOf_eq_name_of_roleOf`, `leaderAt_four_outcomes`, `roleOf_seat_in_range`, `draw_index_in_range`, `leaderOf_is_house_nobody_or_a_seat`, `leaderAt_is_house_nobody_or_a_seat`, `leaderOf_unseeded`, `leaderOf_empty_draw`, `house_leads_every_slot_without_tac_seats`, `leaderOf_zero_iff`, `leaderAt_same_slot`, `leaderOf_reads_only_the_epoch_view`, `roleOf_ignores_the_house_address`, `leaderOf_after_a_handover`, `drawn_leader_count`, `house_index_count`, `house_cannot_be_every_outcome` |
| `seedAt`, `epoch` (276-283) | `SeatsElection.Board.seedAt`, `Config.epochOf`, `slotOf`, `offset` | `slot_epoch`, `same_slot_same_epoch`, `sixteen_slots_per_epoch`, `epochOf_mono` |
| `seats`, `draw`, `seatAt` (286-298) | `SeatsElection.Config.seats`, `Config.draw`, `Config.seatAt` | `draw_eq_house_plus_seats`, `seatAt_current`, `seatAt_next`, `next_view_is_the_next_epochs_view`, `seats_next_view` |
| `_holderAt`, `_countAt`, `_setSeat`, `_setCount` (300-332) | `SeatsTable.Cell`, `Cell.read`, `Cell.set`, `setSeat`, `holderAt` | `zero_read`, `set_read_next`, `set_read_current`, `set_set_same_epoch`, `set_bounded`, `bounded_mono`, `set_latest`, `read_eq_latest_after`, `read_next_eq_read_later`, `read_before_start`, `read_from_start`, `set_can_rewrite_a_past_epoch`, `holderAt_setSeat_other`, `holderAt_setSeat_next`, `holderAt_setSeat_current`, `setSeat_bounded` |
| `_houseAt`, `_drawAt` (305-311) | `SeatsElection.houseAt`, `Board.drawAt` | `drawAt_le` (and the `houseAt_*` theorems above) |
| `_call` (334-337) | `SeatsTerms.callAccepted`, `Returned` | `call_accepts_nothing`, `call_accepts_true`, `call_rejects_a_failed_call`, `call_rejects_false_and_malformed_answers` |
| every state-changing call (139-256) | `SeatsContract.Call.run`, `SameDraw` | `every_call_keeps_the_current_draw`, `SameDraw.refl`, `SameDraw.trans` |

## block/src/lib.rs (the Rust block program): words, records and list digests

The Rust functions that build the bytes the contract reads and hashes (commit `091dac9e1ca8a2eb2bbef6849ad0e607c0c25245`). The Lean is hand-transcribed; no differential check against the Rust exists yet for these rows (`LIMITATIONS.md`).

| Function (lines) | Lean model | Theorems |
|---|---|---|
| `word`, `word_value`, `address_word`, `asset_word`, `asset_index` (126-161) | `BlockWords.word`, `wordValue`, `addressWord`, `assetWord`, `assetIndex` | `word_eq_be32`, `wordValue_word`, `wordValue_be32`, `wordValue_canonical`, `addressWord_eq_be32`, `assetIndex_assetWord`, `assetIndex_be32` |
| `body_hash` mask, `is_body_hash` (529-539) | `BlockWords.bodyMask`, `isBodyHash`, `bodyHash` | `bodyMask_isBodyHash`, `bodyMask_fixes`, `bodyHash_isBodyHash` |
| the eight domain strings (116-123) | `BlockWords.domains` | `domain_lengths`, `domains_prefix_free`, `tagged_preimages_differ`, `tagged_digest_collision` |
| `h64`, `nf_record` (242-258) | `BlockWords.h64`, `nfRecord`, `h64Nat` | `h64Block_injective`, `nfRecord_eq_h64`, `h64_eq_or_collision`, `h64Nat_collision` |
| `Reader::take`, `count`, `sized` and the fixed-width reads (1410-1423) | `BlockReader.take`, `count`, `sized`, `rep`, `takeWord` | `take_append`, `take_some`, `count_bytes`, `count_some`, `sized_bytes`, `sized_some`, `rep_flatMap`, `rep_some` |
| `deposit_record`, `exit_record`, `migration_total`, the output record (553-577, 1341); read by `land`, `_checkOutputs`, `_migrate` | `BlockRecords.depositRecord`, `exitRecord`, `migrationTotal`, `outputRecord` | `depositRecord_length`, `exitRecord_length`, `migrationTotal_length`, `outputRecord_length`, `depositRecord_injective`, `exitRecord_injective`, `migrationTotal_injective`, `outputRecord_injective`, `depositRecord_words`, `exitRecord_words`, `migrationTotal_words`, `exit_total_records_coincide` |
| `deposit_nullifier`, `chain_binding`, `memo_hash`, `migration_item`, `migration_record`, `queue_step`, `payload_hash` (428-430, 543-572, 885-892) | `BlockRecords.depositNullifier`, `chainBinding`, `memoHash`, `migrationItem`, `migrationRecord`, `queueStep`, `payloadHash` | `depositNullifier_eq_or_collision`, `chainBinding_eq_or_collision`, `memoHash_eq_or_collision`, `migrationItem_eq_or_collision`, `migrationRecord_eq_or_collision`, `queueStep_eq_or_collision`, `payloadHash_eq_or_collision`, `migrationRecord_length` |
| `list_hash` and the seven digest slots of `BlockOut` (748-757, 1367-1380); `_listHash` (TacitBlocksV2.sol:1531-1533) | `BlockRecords.listHash`, `Lists`, `Commits`, `Statement.listDigestFields` | `commits_iff`, `listHash_eq_or_collision`, `commits_binds`, `exits_totals_preimages_differ`, `exits_totals_digest_collision`, `listPreimage_tag_differs` |

## What the statements say about the beta

- **ETH backing across calls.** `EthSolvency.settlement_matches` compares the sums of validated lists with ledger operations in wei. At freeze, `snapshotLedger` sets the flag and resets the remaining count to the lesser of reported and counted units. The aggregate freeze flag alone does not do this. `snapshot_fixed` keeps the original pool and held ETH unchanged. `exit_call` uses those arguments in the canonical exit loop and carries the result to the next call, including rollback.
- **Two coverage bounds.** Cash covers pending deposits, forced escrow and owed credits plus the face value of remaining counted units. It also covers those same three claims plus the original reserve less all exit credits issued, including credits already withdrawn. These are alternative bounds on the same ETH.
- **After freeze.** `ExodusConservation.capture_start` initializes the ledger from scaled pending and counted amounts. Cash must cover pending deposits, escrow and existing credits. The remaining cash may be less than the face value of the notes. The original reserve and the initial excess stay fixed throughout the history.
- **Rounding and payouts.** `exit_conservation` extends that history through canonical exit batches and rollback. `CreditsOnly` assigns the entire increase in owed to the supplied destination. Every other credit and every cumulative payment stays unchanged. The caller supplies the authenticated binding. Issued credit times the pool plus accumulated remainders equals the newly taken units times the original reserve. Remainders are numerators with a common denominator, not spendable funds. Cash equals pending deposits plus escrow, outstanding credits, unused reserve and initial excess. `recipient` counts new credits, including forced refunds, against payments and credit still owed. `withdrawal_call`, `reclaim_call` and `refund_call` connect these updates to the ledger.
- **The freeze.** `freeze(s, i)` is allowed once the judged entry (`i`, or the oldest unreached entry if `i` is behind it) was posted FORCE_DELAY + EXODUS_AFTER ago (30 days) and one of three clauses holds: the entry has also waited its own lag (the time the entries it was posted behind take at one every SERVICE_TIME, 450 s, at most MAX_LAG, 335 days); nothing has landed for STUCK_AFTER (8 days); or a pass-over run is on, every entry queued before the run has been reached, and the entry fell overdue within EXODUS_AFTER of the last pass-over. The last landing therefore enters only the STUCK_AFTER clause, and a later landing can only delay the freeze (`later_landing_never_hastens_exodus`). The deadline statements carry the lag (`unserved_queue_deadline_suffices`, `landing_preserves_unserved_exodus`, `exodus_due_within_max_lag`), and the age-only cases are `stuck_chain_freezes_at_age` and `pass_over_run_freezes_at_age`.
- **The queue guard.** A landing must read at least MAX_FORCED (4) entries beyond its explicit skips whenever the next unreached entry is overdue, except inside the open day, the day after the last block that passed entries over landed (`openUntil`). Inside the open day the guard asks only that its counters are consistent (`queue_open_day_owes_nothing`) and nothing is `backlogged` (`open_day_is_never_backlogged`). The open day and the third pass-over's wait fit inside EXODUS_AFTER (`open_day_fits_third_pass_over_margin`).
- **The exodus start.** The exits of an asset start from the lesser of the frozen state's pool and the chain's own count (`exodusTaken`, `inChain()`), so the bounds on what the exits pay (`aggregate_exodus_le_held`, `exodus_credits_keep_pending_and_owed`) are stated from any starting balance at most the frozen pool.
- **Payouts.** `land` pays each exit, deposit refund, migration total and escrow by `_payOrCredit`: pushed with at most PUSH_GAS (10,000) of gas, or credited to `owed` for `withdraw` when the receiver cannot take it. The Lean accounting takes a push as the credit followed at once by its withdrawal (`landPushedCall_refines`) and keeps solvency for every mix of pushed and credited payouts.
- **The forced escrow.** `ForcedEscrow.from_genesis` tracks each fee from posting through landing and refund. The ledger escrow always equals retained fees plus the sum of waiting fees. A refund reads and clears its slot, so a later refund of the same position fails even when another fee could cover it. `reserve_covered` includes both parts of escrow in the freeze calculation. The escrow of an entry a block passed over stays in the chain, counted in `forcedEscrow` and paid to no one (`passed_over_escrow_stays`); `refundForced` only reaches entries at or after `queueDone` (`settled_entry_never_refundable`).
