> Retained round-two derivation notes. Current source pins and proof scope are in the round-three README and reports. Historical Ziren arithmetic in these notes is not current DKT26 certification.

# N4 / N5 handoff notes

Pinned source: `c04d14c19557d446b238364cfff8e128645e3aea`.

## N4: checked handwritten encoding bridge

`Tacit/Statement.lean` gives the exact 18-word layout and a fixed-width big-endian byte encoding. Digest fields are unsigned 256-bit values; queue length, time, pool, share, and cap lanes are u64; skipped is u32; fee recipient is a 160-bit address. Proofs establish:

- All words fit 256 bits and serialization occupies exactly 576 bytes.
- Equality of serialized bytes implies equality of every field.
- Word 12 decodes as skip/address/time and its byte encoding is exactly 4+20+8 bytes.
- Pool words 13/14 and caps word 17 are exactly four u64 lanes, with proved shift/mask recovery and 8+8+8+8 byte concatenation.
- The seven list digests are at words 4, 5, 6, 7, 8, 15, 16, in tag order. Their fixed record widths are 64, 32, 32, 128, 96, 52, 96 bytes. The preimage `tacit-v2-list || tag || count_u64_BE || records` is injective for fixed-width records and canonical counts.

These last properties concern hash **inputs and digest fields**. They do not prove that equality of SHA-256 outputs implies equality of lists. SHA-256 binding and the output-list memo-hash construction remain cryptographic/source interfaces.

`statement_differential.py` compiles the verbatim pinned Rust `word`, `word_value`, `time_word`, `caps_word`, `pools_word`, `BlockOut` definition and methods with a small driver, then compares the complete bytes to the Lean model. It also checks Rust decode roundtrip and rejection of too short, too long, and noncanonical queue-length encodings. A handwritten Solidity numeric cast/shift adapter compares all input fields, guarded by exact source snippets. This adapter is not EVM execution. Run:

```sh
python3 scripts/statement_differential.py
```

Status: the mathematical encoding layer is closed for the stated field types, with implementation conformance evidence. The correspondence of Rust arrays, u64 big-endian intrinsics, Solidity ABI decoding/bit operations, and compiler execution to the handwritten semantics remains a small explicit semantic boundary. There is no extracted Rust/EVM refinement theorem.

## N5: substantive partial L2 arithmetic/record bridge

`Tacit/ContractRefinement.lean` proves:

- A finite enumeration of unique storage slots maintains `pendingIn = sum(pending record amounts)` and `totalOwed = sum(address credits)` through deposit, land/reclaim consumption, exit/migration credit, and withdrawal.
- Those concrete record updates refine the existing base-unit `Contract.Step` accounting primitives under explicit projection, successful transfer, and live-state premises.
- The exact freeze formula is `min(max(balance - (pendingIn*UNIT + totalOwed),0), pool*UNIT)`. Both upper bounds are proved. Reserving the pending/owed funds is conditional on the observed balance already covering them; the model does not conjure cash when the token was already insolvent.
- `_exit`'s actual rounded formula, including the pool=0 branch, implies each payment is at most its base-unit reserve. Hence the old `Contract.Step.exodus` paid/reserved condition is derived for this arithmetic, removing that local assumption.
- An arbitrary finite accepted sequence of source-style checked inChain subtractions consumes at most the initial pool. Combining this with a general floor-sum inequality proves aggregate payments never exceed `exodusHeld`.
- The commit zero sentinel preserves every nonzero first timestamp; the checked bind control flow refines earliest eligible binding when hashes/owner association and uint40 non-truncation are supplied.
- `stuck` implies demand and skip age; the capped waits are 7/14/28/56 days; the fourth is later than the 30-day exodus threshold.
- Successful TAC switching preserves all three liabilities, uses exactly their computed supply, and cannot run twice given the fresh created address differs from original TAC.

### Explicit premises and remaining work

1. Finite record indices faithfully represent distinct authenticated storage keys/addresses. The Solidity Pending struct stores metadata, not its amount: the amount is reconstructed from the deposit key. Injectivity/binding of that key and authentic source-to-key decoding are required to connect the scalar caller amount to the recorded amount. No collision resistance is silently assumed as a Lean axiom.
2. State projection converts value units to base units by `UNIT = 10^10`. Pending record lists contain source value units; owed credit lists and `credit_record_refines` contain base token units (instantiate its amount as source `out * UNIT`). Arithmetic theorems model successful checked operations; no Solidity overflow/revert semantics is extracted.
3. Exact transfer behavior supplies each cash equation. External tokens, SafeTransferLib, reentrancy, calldata parsing, EVM storage, and revert atomicity are not verified.
4. Aggregate exodus starts with inChain equal to the frozen state's pool. Actual landing pool checks and authenticated frozen-state bytes must establish that relation. Note-membership, nullifier nonmembership, owner binding, and HASHER correctness remain named authentication boundaries. The share-to-units quotient at `_exit`:1136 is not connected to note/share semantics here; the payout/aggregate proofs start from the resulting accepted units.
5. Freeze reserve is fixed; subsequent token balance losses are not excluded by arithmetic. The reserve proof is about the observed freeze balance and accepted source updates.
6. Timestamp narrowing must be faithful: commitment/binding timestamps are below `2^40`, queue/landing timestamps below `2^64`. The source casts themselves are not proved here. `None`/`Some` must correspond to Solidity's zero/nonzero binding destination sentinel, and the valid-destination flag to the dead-end exclusion. The commit sentinel also needs positive first time for first-commit persistence.
7. `switchTac` assumes successful fresh CREATE2 deployment and exactly the source constructor's mint to the chain. The mathematical one-time result exposes address freshness; a full EVM proof must derive it from the original TAC's code and successful CREATE2 rules.
8. Full force/land branching, every guard, cap scheduling/retirement/verifier-drop governance, and whole-contract simulation remain open. These partial theorems do not establish complete L2.

## Model-scope finding: active currency across switchTac

**Location:** `src/TacitBlocksV2.sol:643-650`; round-1 `Tacit/Contract.lean` cash/ghost accounting and generic `Step.other`.

**Property that does not follow:** interpreting a TAC switch as `Step.other` while projecting `book.cash` to the balance of the currently active token.

**Concrete arithmetic example:** if current TAC liabilities total 100 base units and active old-token cash is 110 because of a 10-unit donation, the source switch creates 100 new tokens for the chain. The old 110 tokens remain at the contract. The projected active-token cash becomes 100; an `other` step would retain 110. The original deposit/donation cash identity cannot span the currency change unchanged.

**Suggested model fix:** use currency-indexed physical balances or a separately specified rebase at the one-time switch. Keep liability conservation and exact new-token backing as the independent theorems supplied here. This is a model-coverage mismatch, not a claim of a production funds-loss vulnerability. Do not claim all governance operations refine a financial no-op.

## Integration

Both modules are imported by `Tacit.lean`; all 66 theorem entries are merged
into the main theorem map and README index; `statement_differential.py` is in
the common validation command and CI. The boundaries above are also recorded
in `AXIOMS.md` and `REMAINING.md`. The project uses Lean 4.19.0 with Std and no
additional proof dependencies or proof shortcuts.
