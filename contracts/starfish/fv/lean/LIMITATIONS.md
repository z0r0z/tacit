# Limitations

What the Lean development (`contracts/starfish/fv/lean`, 1455 theorems, Lean 4.19.0) does not prove. Read with `AXIOMS.md` (premises per theorem family), `CONTRACT.md` (contract functions to Lean) and `README.md` (theorem index).

## What is formalized

An accounting and refinement specification of TacitBlocks v2, hand-transcribed from the Rust block guest (`block/src/lib.rs`), the Solidity contracts (`TacitBlocksV2.sol`, `TacitSeatsV2.sol`) at the beta commit `58afa1ea8fbb4da9a515ae516618a1e7aa56cac9`, and the spend program:

- Deposits with the round-up pool cost (`Pool::cost`) and the refund credit: intake plus refund equals what was paid, each refund is credited once to its named address (`BlockRefinement`, `Conformance`, `Contract`).
- Pricing, fee, tip, cover and pay arithmetic, with u64/u128 overflow guards (`Pricing`, `Conformance`).
- Caps, masks, queue order, the queue guard with its open day, conflict rejection, settlement and per-currency solvency, payouts pushed or credited, and the exodus: its clock (lag, `STUCK_AFTER`, the pass-over run), its starting balance and its scaling (`BlockControlFlow`, `Settlement`, `CurrencySolvency`, `Contract`, `ContractRefinement`, `EntryPoints`, `RecipientPayouts`).
- The seats contract's stake claim and house transfer (`SeatsStakes`, `HouseTransfer`).
- The seats contract's constructor, `stakeToken`, `_call`, `join`, `leave`, `announce`, `turn` and its leader election over the epoch-versioned seat table (`SeatsTable`, `SeatsElection`, `SeatsTerms`, `SeatsContract`): hand transcriptions of `TacitSeatsV2.sol` lines 117-337 at the pinned commit, with the hashes abstract. Shown, as statements about those models: when each call succeeds and what it then leaves; that the draw index is in range and `leaderAt` is HOUSE, no one or the holder of a seat of the epoch; that a slot has one leader and the leader reads only the epoch's view; what `turn` can write (one nonzero seed, once, in blocks 1 to 4 of an epoch with a nonempty draw); that no successful call changes the draw of the epoch it runs in; and that the four house calls are `HouseTransfer` steps.
- Byte codecs and the spend relation's arithmetic, and conditional security-parameter calculations (`ByteCodec`, `SpendAir`, `StripeBounds`, `DKT26`, ...).
- The block program's words, hash domain strings, fixed-width records (deposit, exit, output, migration total and move), tagged hash inputs (deposit nullifier, chain binding, memo hash, move item, queue step) and list digests, with the statement's binding of its seven lists, and the front-to-back readers (`BlockWords`, `BlockReader`, `BlockRecords`). SHA-256 is a parameter; injectivity statements carry an explicit collision alternative.

These are theorems about Lean models of the rules. A theorem applies to the real system only through the correspondences listed below.

## What is not formalized

- The Rust guest and the Solidity contracts themselves. There is no machine-checked refinement from either to the Lean. Compilers, the EVM, and u64/u128 machine behaviour are assumed to match the arithmetic projection.
- Soundness or zero-knowledge of the hash-based proof systems (Plonky3 / DKT26-style folding, FRI-like queries). Only finite parameter arithmetic and deterministic reductions are checked; the batching premise, grinding credit and curve envelope are external (`AXIOMS.md` M14, M15, M19, M21).
- The Ziren and SP1 verifiers, and accepted-proof-to-trace soundness.
- Poseidon2 and SHA-256: abstract. Hash collisions appear as explicit alternatives in deterministic disjunctions, with no probability bound.
- Networking, inclusion fairness, censorship resistance, gas and liveness beyond the conditional theorems in `SettlementLiveness`. A push to a receiver is modeled as succeeding or as a credit; what a receiver can do with its `PUSH_GAS` allowance is not modeled.
- Economic assumptions: token behaviour (no unrecorded negative rebases), price or incentive models, governance multisig honesty.
- Privacy. No theorem states that the protocol is private.
- The seats contract's randomness and whole-run behaviour. The seed's hash and `prevrandao` are parameters of the model, so nothing says the leader is unpredictable or fair: `drawn_leader_count` counts outcomes over a uniform draw index and is not a statement about the real hash or about the bias of its reduction modulo `n`. `uint64` and `uint192` casts are naturals in the model, which is faithful while epoch numbers and timestamps stay below 2^64. There is no invariant over whole runs of calls (that the number of seats an address holds equals its appearances in the next epoch's table, that no holder is the zero address, that the ghost stake totals balance), `claim` is not yet related to `SeatsStakes.claim`, and there is no differential check of these models against the Solidity: the package's differentials and the Halmos harness cover `TacitBlocksV2` only, and the seats contract's Foundry tests were not replayed against the Lean models. Two facts the models make visible: no history is kept, so `leaderAt` of a past block is "as the seats stand now" (`set_can_rewrite_a_past_epoch`), and `seatAt(i, next)` has no range check, so past the end of the table it reads the cell as it stands.
- Quantum security. All reductions are classical.
- Deployment identity. The entry-code check proves file equality to an observed pin only.

Nothing here establishes that the protocol, its privacy or its deployment is "formally verified".

## Trust base

- The Lean 4.19.0 kernel and correct hardware.
- Exactly three standard axioms: `propext`, `Classical.choice`, `Quot.sound`. No project-defined axiom, no `sorry`/`sorryAx`, no `native_decide`, no `unsafe`. Closed certificates use kernel `decide`. `scripts/audit_axioms.py` asks Lean for the transitive axioms of every declaration; its output, `validation/axioms.txt`, has 1455 theorem lines, each listing only those three or none.
- The premises M1-M21 in `AXIOMS.md` are theorem parameters, not axioms. The statements assume them; they are not proved here.

## Matched by hand versus extracted

The Lean is not extracted from the Rust or Solidity. Each Lean definition (`Conformance.cost`, `rate`, `covers`, `pays`, the effects guards, the statement encoding, the exodus clock) is a hand transcription, with a source reference per theorem in the README index and a function-by-function map in `CONTRACT.md`. Correspondence is checked only by evidence:

- `scripts/differential.py` extracts the pinned Rust `Pool` methods verbatim into a temporary harness and compares seven functions (`covers`, `pays`, `bought`, `paid_out`, `tip`, `least_fee`, `cost`) against the Lean mirror (`validation/pricing-differential.json` records the corpus and the zero mismatches). It is a finite test of the arithmetic, not a refinement proof, and it excludes `run`, `apply`, proof verification, hashing and Solidity.
- Further differentials exist for statements, nullifiers, the codec, spend layout and block selection (`validation/*-differential.json`), plus source hashes (`scripts/check_sources.py`, `check_entry_pin.py`).
- `BlockWords`, `BlockReader` and `BlockRecords` are hand transcriptions with line references and have no differential check against the real Rust yet (`word`, `word_value`, `address_word`, `deposit_record`, `exit_record`, `migration_total` need no hash and could be compared with a rustc-only harness; the hashed functions need a SHA-256 on the Lean side of the vectors script, which is not written). The Rust reads some layouts through slice offsets; the model reads the same fields front to back, and the equivalence is neither proved nor compared. Not modelled at all: `Dest`, `SpendData`, `Spend::from_publics`/`publics`, `body_bytes`, `State` (`remember`, `knows`, `to_bytes`/`from_bytes`, `digest`), `NfWitness`/`NfMember` codecs, `BlockOut::decode`, `forced_parts`/`forced_payload`, `BlockIn` and the migration-totals loop of `apply`.

## Known deviations and approximations

- Natural numbers model u64/u128; overflow is handled by explicit guards in `cost`, `covers` and `pays`, not by machine semantics.
- Block flows are successful-transition projections; the full note frontier, migration lists and complete `run`/`apply` state are not modeled.
- `ForcedEscrow.History` tracks indexed ETH fees in wei. It assumes valid non-accounting guards, natural-number arithmetic and a faithful projection of the packed fee. Other ledger steps preserve the escrow field. Only this tracked history connects refund eligibility to the previous write. The aggregate `refundForcedCall` still takes a record check as input.
- `RecipientPayouts` projects a validated list to one asset in base units. It assumes the slot addresses, dead-end tests and transfer outcomes. The amount order must match the landing inputs. The aggregate API alone still accepts an independent push list. Roster accounting requires a duplicate-free list covering initial credit and every destination. Mixed histories assume prefunding, exact transfers and a fixed token. They exclude unrelated credit writers, including forced refunds and exodus, and do not imply that pulls can interleave inside a landing.
- `PayoutAttribution` derives those slots per asset from typed records in source order. It scales value units by 10^10, retains zero amounts for exact-cost refunds and reserves a final slot even when escrow is zero. Only ETH carries taken fees. A zero payee selects the lander. Outcomes are indexed within each projection.
- The input type requires distinct pending keys, successful lookups, matching nonzero refund addresses, covered costs and ordered queue bounds. Refund attribution uses the address match. The proofs do not establish those input conditions, decoding, hash binding, storage updates, rounding, address validity, overflow safety, or correspondence with the mixed-asset EVM buffer. Transfer outcomes remain inputs. Initial agreement covers cash and aggregate credit only.
- `EthSolvency` assumes decoded ETH totals, valid queue slices, representable arithmetic and exact net payments. It omits entry identity, recipient selection, callbacks and authorization. Aggregate refunds and pulls are bounded by the corresponding balances. The snapshot resets the counted chain amount before exit. The reported pool may exceed counted units, but the pre-freeze ledger must already cover its counted obligations. The exit result applies when callers reuse the snapshot pool and reserve. Share and virtual-unit parameters, note authentication and binding remain external inputs.
- [Settlement through recovery](CONTRACT.md#from-settlement-to-recovery) assumes admitted records, correct pricing, destinations, fees and guards, authenticated bytes and decoding, representable arithmetic, sufficient resources and observations at the modeled positions. Successful transfers debit exactly their amount and refusals debit nothing. Callbacks, unrelated cash changes and donations after capture are outside this model. The address environment reserves distinct nonzero original and replacement TAC, DAI and wstETH addresses even before a switch.
- The two transactions must agree on the stated fields. No reachability proof supplies this agreement. Recovery is per asset with a fixed surplus. Refunds are bounded by aggregate escrow and require separate entry eligibility, which passed-over entries can lack. The results do not establish cross-asset nullifier history, mixed-asset exit rollback, full redemption, liveness or EVM correspondence.
- `ExodusConservation` starts at freeze for a single asset with covered pending deposits, forced escrow and credits. It assumes a duplicate-free roster covering the initial credit balance and all recipients, a fixed pool, share supply and virtual units, authenticated notes with computed nullifiers, the correct bound destination, exact transfers and representable arithmetic. Eligibility checks for reclaims and forced refunds are inputs. It excludes donations after freeze, cross-asset replay, token changes, callbacks and deployment equivalence. A credited recipient may be unable to receive payment.
- A payout the contract pushes as a block lands is modeled as its credit followed at once by its withdrawal (`EntryPoints.landPushedCall_refines`); the passed-over escrow stays in the chain (`ForcedQueue.passed_over_escrow_stays`). Whether a given receiver accepts a push is an input.
- The exodus clock reads the queue's posting times and lags as given; how a prover reads the queue, and so what lags arise, is outside the model. `EntryPoints.exodus_due_within_max_lag_of_well_lagged` bounds every deadline by `FORCE_DELAY + EXODUS_AFTER + MAX_LAG` for entries posted through `force`.
- Several security figures are conservative or credited calculator results, not whole-protocol theorems. `README.md` lists the certified floors.
- The parameter accounting covers the deployed profiles at stacking height 21 with the DKT26 and BCHKS25 bounds at Ziren `9dad0989`. The tables follow that tree's code and its tests (for the batching term, `the_batching_term_is_sized_for_the_stripe_cap`); two doc comments in the tree, in `whir/zk.rs` near `ZK_MAX_STRIPES` and in `whir/jagged.rs` on the batching term, describe a different batching bound than the code charges.
- For q6 and private, the charged batching floor is the finite interpolation certificate (114.21 and 115.21 raw bits); the Remark 6.1 curve bound alone gives 110.51 and 111.57 raw bits; the code charges the better of the two, and both are checked in `Tacit/CurveCertificates.lean`.

## How to check

From `contracts/starfish/fv/lean`:

```sh
lake build                              # every theorem is kernel-checked
python3 scripts/audit_axioms.py         # axioms per declaration; fails on anything but the three
python3 scripts/check_documentation.py  # every theorem has a plain-English entry and source link
rg -c "depends on|does not depend" validation/axioms.txt   # 1455
rg -n "sorry|native_decide|^axiom" Tacit            # no proof shortcut
python3 scripts/differential.py         # re-runs the pricing differential (needs rustc)
python3 scripts/validate.py --clean --fetch-external ...   # full source/Rust/solc/pin checks (Linux x86-64)
```

`validation/verification.log` keeps the recorded exit statuses.

## Governance and helper functions (`GovernanceCaps`, `VerifierDrop`, `GovernanceHelpers`)

These three modules (127 theorems) model `setCaps`, `capsAt`, `capOf`, the cap packing, the verifier drop path, `retire`, `_deadEnd`, `_delegated`, `tokenOf`, `_tryTransfer`, the decision of `_payOrCredit` and `_heldOf`, hand-transcribed from `TacitBlocksV2.sol` at `58afa1ea8` with line references in each module header. What they do not do:

- No differential or harness check against the compiled contract has been run for them. The package's symbolic specifications (Halmos, run on Linux; not installed on the machine this was written on) include `check_governance_only`, `check_governance_moves_nothing`, `check_retire_refuses_*` and `check_caps_are_u64`; none was run for this work, and no forge replay of `setCaps`, `scheduleDrop`, `drop` or `retire` against the pinned runtime was made. The transcriptions are held to the source by hand reading and the source hash only.
- The ops multisig is not modelled: only `msg.sender == GOVERNANCE != address(0)`.
- Gas is not modelled. `_tryTransfer` forwards all the gas it has, while an ETH push is limited to PUSH_GAS (10,000); the truth table says what counts as paid, not what a token may spend. Token and receiver behaviour are inputs (success, answer size, first word).
- Clock premises: `capsFrom = uint40(block.timestamp)` and `dropAt = uint64(block.timestamp + DROP_DELAY)` are modelled with their casts; the history theorems assume block time is below 2^40 seconds and never goes back (`lastLanded ≤ now`).
- `VerifierDrop` does not model the queue: the fields `stuck()` reads are an input of every `drop`, so its theorems hold for any queue state but say nothing about which queue states occur.
- `SWITCHED_TAC` differing from DAI and wstETH is a premise (`switch_keeps_the_tokens_distinct`), not a constructor check: the constructor only requires `SWITCHED_TAC != TAC`.
- That `retire` is the only writer of `successor`, that a cap change writes only `caps`, `capsBefore` and `capsFrom`, and which events read a cap, are hand inventories of the source, not checked by a script.
