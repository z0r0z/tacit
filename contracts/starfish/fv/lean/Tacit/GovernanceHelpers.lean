import Tacit.GovernanceCaps
import Tacit.VerifierDrop
import Tacit.EntryPoints

/-!
# Governance helpers: `retire`, dead ends, assets and tokens, `_tryTransfer`, `_heldOf`

Hand transcription of the helpers of `contracts/starfish/src/TacitBlocksV2.sol` at the commit
pinned in `source-lock.json` (`58afa1ea8fbb4da9a515ae516618a1e7aa56cac9`) that no other module
maps: `retire` (726-733), `_deadEnd` (878-880), `_delegated` (883-886), `tokenOf` (894-900) with
`_isAsset` (889-891, in `GovernanceCaps`), the decision of `_payOrCredit` (1215-1229),
`_tryTransfer` (1321-1332), `_heldOf` (1404-1408) as `freeze` uses it (1368-1380), and the first
guards of `deposit` (785-787).

What is modelled, and what is not:
* Addresses are natural numbers; an account's code is the list of its bytes (`code a`), so
  `a.code.length` and `code[0]` of the source are read off it. The zero address having no code is
  a premise where a theorem needs it (`zeroHasNoCode`).
* Every external call (a token's `transfer`, a receiver's fallback, `balanceOf`) is an input:
  its success, the size and first word of its answer. Their behaviour is not modelled.
* Gas is not modelled. `_tryTransfer` forwards all the gas it has (`call(gas(), ...)`), while the
  ETH push is limited to PUSH_GAS (10,000): the Lean truth table says what counts as paid, not what
  a token may spend.
* The ops multisig is not modelled: only `msg.sender == GOVERNANCE != address(0)`.
* The only writer of `successor` is `retire` (line 731). That is an inventory of the source made by
  hand (a search for the assignments), not checked by a script and not a theorem about the bytecode.

Every theorem is about these Lean definitions, not about the deployed bytecode.
-/
namespace Tacit.GovernanceHelpers

/-! ### Dead ends and delegated accounts -/

/-- The addresses `_deadEnd` compares with (:878-880): this contract, TAC (immutable), the live TAC
token (`tacToken`: TAC until `switchTac`, SWITCHED_TAC after it), SWITCHED_TAC, DAI and wstETH. -/
structure Addrs where
  self : Nat
  tac : Nat
  tacToken : Nat
  switched : Nat
  dai : Nat
  wsteth : Nat

/-- `_deadEnd(to)` (:878-880): where nothing paid out could be passed on. -/
def deadEnd (a : Addrs) (to : Nat) : Bool :=
  to == a.self || to == a.tac || to == a.tacToken || to == a.switched || to == a.dai ||
    to == a.wsteth

theorem deadEnd_iff (a : Addrs) (to : Nat) :
    deadEnd a to = true ↔
      to = a.self ∨ to = a.tac ∨ to = a.tacToken ∨ to = a.switched ∨ to = a.dai ∨ to = a.wsteth := by
  simp only [deadEnd, Bool.or_eq_true, beq_iff_eq]
  constructor
  · rintro (((((h | h) | h) | h) | h) | h)
    · exact Or.inl h
    · exact Or.inr (Or.inl h)
    · exact Or.inr (Or.inr (Or.inl h))
    · exact Or.inr (Or.inr (Or.inr (Or.inl h)))
    · exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inl h))))
    · exact Or.inr (Or.inr (Or.inr (Or.inr (Or.inr h))))
  · rintro (h | h | h | h | h | h)
    · exact Or.inl (Or.inl (Or.inl (Or.inl (Or.inl h))))
    · exact Or.inl (Or.inl (Or.inl (Or.inl (Or.inr h))))
    · exact Or.inl (Or.inl (Or.inl (Or.inr h)))
    · exact Or.inl (Or.inl (Or.inr h))
    · exact Or.inl (Or.inr h)
    · exact Or.inr h

/-- The set of dead ends is the same before and after `switchTac`: `tacToken` is TAC before it and
SWITCHED_TAC after it, and both are on the list either way. So an address `retire`, `deposit` or
`withdraw` accepts today is not made a dead end by the switch, and one refused is not freed. -/
theorem deadEnd_ignores_the_switch (a : Addrs)
    (live : a.tacToken = a.tac ∨ a.tacToken = a.switched) (to : Nat) :
    deadEnd a to = deadEnd { a with tacToken := a.tac } to ∧
      deadEnd a to = deadEnd { a with tacToken := a.switched } to := by
  constructor <;>
  · rw [Bool.eq_iff_iff, deadEnd_iff, deadEnd_iff]
    simp only []
    omega

/-- `_delegated(a)` (:883-886): the account's code is an EIP-7702 delegation designator, 23 bytes
that begin 0xef 0x01 0x00. -/
def delegated (code : List Nat) : Bool :=
  code.length == 23 && code.getD 0 0 == 0xef && code.getD 1 0 == 0x01 && code.getD 2 0 == 0x00

theorem delegated_iff (code : List Nat) :
    delegated code = true ↔
      code.length = 23 ∧ code.getD 0 0 = 0xef ∧ code.getD 1 0 = 0x01 ∧ code.getD 2 0 = 0x00 := by
  simp only [delegated, Bool.and_eq_true, beq_iff_eq]
  constructor
  · rintro ⟨⟨⟨a, b⟩, c⟩, d⟩
    exact ⟨a, b, c, d⟩
  · rintro ⟨a, b, c, d⟩
    exact ⟨⟨⟨a, b⟩, c⟩, d⟩

/-- A delegation designator, 0xef 0x01 0x00 followed by a 20-byte address, is always caught. -/
theorem delegation_designator_is_caught (target : List Nat) (twenty : target.length = 20) :
    delegated ([0xef, 0x01, 0x00] ++ target) = true := by
  rw [delegated_iff]
  refine ⟨by simp [twenty], rfl, rfl, rfl⟩

/-- Code of any other length is never taken for a delegation. -/
theorem other_lengths_are_not_delegated (code : List Nat) (other : code.length ≠ 23) :
    delegated code = false := by
  cases h : delegated code
  · rfl
  · exact absurd ((delegated_iff code).mp h).1 other

/-! ### `retire` -/

/-- The errors of `retire` and of the guards of `deposit`, by the contract's names. -/
inductive Refusal where
  | notGovernance
  | retired
  | badAddress
  | frozen
  deriving Repr, DecidableEq

/-- `retire(next)` (:726-733), given `code`, each account's bytes, and `successor`, the stored
successor (0 while deposits are open). -/
def retire (governance sender next successor : Nat) (code : Nat → List Nat) (a : Addrs) :
    Except Refusal Nat :=
  if ¬ VerifierDrop.onlyGovernance governance sender then .error .notGovernance
  else if successor ≠ 0 then .error .retired
  else if (code next).length = 0 ∨ deadEnd a next = true ∨ delegated (code next) = true then
    .error .badAddress
  else .ok next

theorem retire_needs_governance (governance sender next successor : Nat) (code : Nat → List Nat)
    (a : Addrs) (n : Nat) (ok : retire governance sender next successor code a = .ok n) :
    sender = governance ∧ governance ≠ 0 := by
  unfold retire at ok
  split at ok
  · contradiction
  · rename_i g
    exact Decidable.of_not_not g

/-- Anyone but governance is refused first, whatever the chain's state. -/
theorem other_callers_cannot_retire (governance sender next successor : Nat)
    (code : Nat → List Nat) (a : Addrs) (other : sender ≠ governance) :
    retire governance sender next successor code a = .error .notGovernance := by
  unfold retire
  rw [if_pos (by simp [VerifierDrop.onlyGovernance, other])]

/-- `retire` is made once: with a successor named, the call is refused (`Retired_`). So the
successor, written only here, never changes after it is set. -/
theorem retire_is_once (governance next successor : Nat) (code : Nat → List Nat) (a : Addrs)
    (gov : governance ≠ 0) (named : successor ≠ 0) :
    retire governance governance next successor code a = .error .retired := by
  unfold retire
  rw [if_neg (by simp [VerifierDrop.onlyGovernance, gov]), if_pos named]

/-- What a successful `retire` needed: governance, no successor yet, a successor with code that is
no dead end and no delegation. -/
theorem retire_success_guards (governance sender next successor : Nat) (code : Nat → List Nat)
    (a : Addrs) (n : Nat) (ok : retire governance sender next successor code a = .ok n) :
    n = next ∧ successor = 0 ∧ (code next).length ≠ 0 ∧ deadEnd a next = false ∧
      delegated (code next) = false := by
  unfold retire at ok
  split at ok
  · contradiction
  · split at ok
    · contradiction
    · rename_i _ hs
      split at ok
      · contradiction
      · rename_i bad
        have h1 : (code next).length ≠ 0 := fun h => bad (Or.inl h)
        have h2 : deadEnd a next = false := by
          cases hd : deadEnd a next
          · rfl
          · exact absurd (Or.inr (Or.inl hd)) bad
        have h3 : delegated (code next) = false := by
          cases hd : delegated (code next)
          · rfl
          · exact absurd (Or.inr (Or.inr hd)) bad
        have hn : next = n := Except.ok.inj ok
        subst hn
        exact ⟨rfl, Decidable.of_not_not hs, h1, h2, h3⟩

/-- The successor is a live contract: not the zero address (which has no code), not this contract,
and none of the tokens it holds. -/
theorem retire_names_a_live_successor (governance sender next successor : Nat)
    (code : Nat → List Nat) (a : Addrs) (n : Nat)
    (zeroHasNoCode : code 0 = [])
    (ok : retire governance sender next successor code a = .ok n) :
    n ≠ 0 ∧ n ≠ a.self ∧ n ≠ a.tac ∧ n ≠ a.tacToken ∧ n ≠ a.switched ∧ n ≠ a.dai ∧
      n ≠ a.wsteth := by
  obtain ⟨hn, _, hcode, hdead, _⟩ := retire_success_guards governance sender next successor code a
    n ok
  subst hn
  have notDead : ¬ (n = a.self ∨ n = a.tac ∨ n = a.tacToken ∨ n = a.switched ∨ n = a.dai ∨
      n = a.wsteth) := by
    intro h
    have := (deadEnd_iff a n).mpr h
    rw [hdead] at this
    exact Bool.noConfusion this
  refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro z
    rw [z, zeroHasNoCode] at hcode
    exact hcode rfl
  all_goals (intro h; exact notDead (by omega))

/-- A chain that has retired takes no deposit (`Retired_`), once it is not frozen: the guards
`deposit` runs before it reads anything else (:785-787). -/
def depositGate (a : Addrs) (frozen : Bool) (successor refund : Nat) : Option Refusal :=
  if frozen = true then some .frozen
  else if successor ≠ 0 then some .retired
  else if refund = 0 ∨ deadEnd a refund = true then some .badAddress
  else none

theorem retired_chain_takes_no_deposit (a : Addrs) (successor refund : Nat)
    (named : successor ≠ 0) : depositGate a false successor refund = some .retired := by
  unfold depositGate
  rw [if_neg (by decide), if_pos named]

/-- A deposit that passes these guards is on a chain that is not frozen or retired, and names a
refund address that is neither zero nor a dead end (so a reclaim can always be passed on). -/
theorem deposit_gate_success (a : Addrs) (frozen : Bool) (successor refund : Nat)
    (ok : depositGate a frozen successor refund = none) :
    frozen = false ∧ successor = 0 ∧ refund ≠ 0 ∧ deadEnd a refund = false := by
  unfold depositGate at ok
  split at ok
  · contradiction
  · rename_i hf
    split at ok
    · contradiction
    · rename_i hs
      split at ok
      · contradiction
      · rename_i hr
        refine ⟨by simpa using hf, by omega, fun h => hr (Or.inl h), ?_⟩
        cases hd : deadEnd a refund
        · rfl
        · exact absurd (Or.inr hd) hr

/-! ### The assets and their tokens -/

/-- The tokens of the four assets (:894-900): `tacToken` is TAC, then SWITCHED_TAC after the switch. -/
structure Tokens where
  tacToken : Nat
  dai : Nat
  wsteth : Nat

/-- `tokenOf(asset)` (:894-900): none (the zero address) for ETH, `tacToken`, `DAI` and `WSTETH` for
theirs, and the revert `BadAsset` (here `none`) for anything else. -/
def tokenOf (t : Tokens) (asset : Nat) : Option Nat :=
  if asset = 1 then some 0
  else if asset = 2 then some t.tacToken
  else if asset = 3 then some t.dai
  else if asset = 4 then some t.wsteth
  else none

/-- `tokenOf` answers on exactly the four assets (`_isAsset`, :889-891) and reverts on the rest. -/
theorem tokenOf_answers_exactly_on_the_assets (t : Tokens) (asset : Nat) :
    (tokenOf t asset).isSome = true ↔ GovernanceCaps.isAsset asset := by
  unfold tokenOf GovernanceCaps.isAsset
  split <;> (try split) <;> (try split) <;> (try split) <;> simp <;> omega

/-- ETH moves natively: its token is the zero address. -/
theorem tokenOf_eth_is_native (t : Tokens) : tokenOf t 1 = some 0 := rfl

/-- The tokens of the three ERC-20 assets are the ones `tokenOf` was given. -/
theorem tokenOf_erc20_assets (t : Tokens) :
    tokenOf t 2 = some t.tacToken ∧ tokenOf t 3 = some t.dai ∧ tokenOf t 4 = some t.wsteth :=
  ⟨rfl, rfl, rfl⟩

/-- When the three tokens are different contracts, so are the assets they stand for: `tokenOf`
is one-to-one on the four assets, and no asset's payouts reach what another holds. -/
theorem tokenOf_is_one_to_one (t : Tokens) (tacDai : t.tacToken ≠ t.dai)
    (tacWsteth : t.tacToken ≠ t.wsteth) (daiWsteth : t.dai ≠ t.wsteth)
    (tacCode : t.tacToken ≠ 0) (daiCode : t.dai ≠ 0) (wstethCode : t.wsteth ≠ 0)
    (a b : Nat) (ha : GovernanceCaps.isAsset a) (hb : GovernanceCaps.isAsset b)
    (same : tokenOf t a = tokenOf t b) : a = b := by
  obtain ⟨ha0, ha4⟩ := ha
  obtain ⟨hb0, hb4⟩ := hb
  have ca : a = 1 ∨ a = 2 ∨ a = 3 ∨ a = 4 := by omega
  have cb : b = 1 ∨ b = 2 ∨ b = 3 ∨ b = 4 := by omega
  rcases ca with rfl | rfl | rfl | rfl <;> rcases cb with rfl | rfl | rfl | rfl <;>
    simp [tokenOf] at same <;> first | rfl | omega

/-- The switch keeps the tokens different. The constructor checks that TAC, DAI and wstETH are
three different contracts with code (:553-554) and that SWITCHED_TAC differs from TAC (:578); that
SWITCHED_TAC also differs from DAI and wstETH is not a check of the constructor. It is the premise
`freshAddress` here (the address is a CREATE2 hash of the deployer's salt and the token's code). -/
theorem switch_keeps_the_tokens_distinct (tac dai wsteth switched : Nat)
    (tacDai : tac ≠ dai) (tacWsteth : tac ≠ wsteth) (daiWsteth : dai ≠ wsteth)
    (freshAddress : switched ≠ tac ∧ switched ≠ dai ∧ switched ≠ wsteth) :
    switched ≠ dai ∧ switched ≠ wsteth ∧ dai ≠ wsteth :=
  ⟨freshAddress.2.1, freshAddress.2.2, daiWsteth⟩

/-! ### `_tryTransfer` -/

/-- `_tryTransfer` (:1321-1332): `ok` is true only when the call succeeded and either answered
nothing from an account that has code, or answered one word equal to 1. `size` is
`returndatasize()`, `word` the first word of the answer (`mload(0)`: the call copies at most 32
bytes there) and `codeSize` is `extcodesize(token)`. The gas the call is given is not modelled. -/
def tryTransfer (callOk : Bool) (size word codeSize : Nat) : Bool :=
  callOk && ((size == 0 && decide (0 < codeSize)) || (size == 32 && word == 1))

theorem tryTransfer_iff (callOk : Bool) (size word codeSize : Nat) :
    tryTransfer callOk size word codeSize = true ↔
      callOk = true ∧ ((size = 0 ∧ 0 < codeSize) ∨ (size = 32 ∧ word = 1)) := by
  simp [tryTransfer]

/-- A call that reverted, or ran out of gas, never counts as paid. -/
theorem failed_call_is_never_paid (size word codeSize : Nat) :
    tryTransfer false size word codeSize = false := rfl

/-- A token that answers nothing counts only when it has code: a call to an address with no code
also "succeeds" with an empty answer, and that is not a payment. -/
theorem empty_answer_needs_code (word : Nat) : tryTransfer true 0 word 0 = false := by
  simp [tryTransfer]

/-- A token that answers anything but exactly `true` (one word equal to 1) counts as a failure:
`false`, 2, a short answer, a long one. -/
theorem odd_answers_are_not_paid (size word codeSize : Nat)
    (odd : size ≠ 0 ∧ ¬ (size = 32 ∧ word = 1)) : tryTransfer true size word codeSize = false := by
  cases h : tryTransfer true size word codeSize
  · rfl
  · have := (tryTransfer_iff true size word codeSize).mp h
    omega

/-- The two answers real tokens give count as paid: nothing from a token with code (the older
tokens that do not return a value), and one word `true`. -/
theorem standard_answers_are_paid (word codeSize : Nat) (code : 0 < codeSize) :
    tryTransfer true 0 word codeSize = true ∧ tryTransfer true 32 1 codeSize = true := by
  simp [tryTransfer, code]

/-! ### `_payOrCredit` -/

/-- What `_payOrCredit` does with one payout (:1215-1229). -/
inductive Outcome where
  | nothing
  | pushed
  | credited
  deriving Repr, DecidableEq

/-- `_payOrCredit(asset, to, amount)`: nothing for a zero amount; else, when `to` is no dead end
and the push succeeded (`trySafeTransferETH` with PUSH_GAS for ETH, `_tryTransfer` for a token),
the payout is pushed; otherwise it is credited (`owed` and `totalOwed` rise by `amount`). The push
is attempted only when `to` is no dead end, so `transferOk` is read only then. -/
def payOrCredit (amount : Nat) (isDeadEnd transferOk : Bool) : Outcome :=
  if amount = 0 then .nothing
  else if isDeadEnd = false ∧ transferOk = true then .pushed
  else .credited

theorem zero_payout_is_a_no_op (isDeadEnd transferOk : Bool) :
    payOrCredit 0 isDeadEnd transferOk = .nothing := by
  simp [payOrCredit]

/-- A payout to a dead end is never pushed: it stays credited, as an exit always was. -/
theorem dead_end_payout_is_credited (amount : Nat) (transferOk : Bool) (nonzero : amount ≠ 0) :
    payOrCredit amount true transferOk = .credited := by
  simp [payOrCredit, nonzero]

/-- A push that failed is credited, for `withdraw` to pay later. -/
theorem failed_push_is_credited (amount : Nat) (isDeadEnd : Bool) (nonzero : amount ≠ 0) :
    payOrCredit amount isDeadEnd false = .credited := by
  simp [payOrCredit, nonzero]

/-- A payout is pushed only for a non-zero amount to a receiver that is no dead end and took it. -/
theorem pushed_means_live_receiver_and_success (amount : Nat) (isDeadEnd transferOk : Bool)
    (pushed : payOrCredit amount isDeadEnd transferOk = .pushed) :
    amount ≠ 0 ∧ isDeadEnd = false ∧ transferOk = true := by
  unfold payOrCredit at pushed
  split at pushed
  · contradiction
  · split at pushed
    · rename_i h h2
      exact ⟨h, h2.1, h2.2⟩
    · contradiction

/-- One payout of a landing: its amount, whether the receiver is a dead end, whether the push
(tried only for a live receiver) succeeded. -/
structure Payout where
  amount : Nat
  isDeadEnd : Bool
  transferOk : Bool

def Payout.outcome (p : Payout) : Outcome := payOrCredit p.amount p.isDeadEnd p.transferOk

/-- The amounts of the payouts that went out by push, in payout order: what
`EntryPoints.pushPayouts` takes. -/
def pushedAmounts : List Payout → List Nat
  | [] => []
  | p :: ps => if p.outcome = .pushed then p.amount :: pushedAmounts ps else pushedAmounts ps

/-- The amounts that stayed credited in `owed`. -/
def creditedAmounts : List Payout → List Nat
  | [] => []
  | p :: ps => if p.outcome = .credited then p.amount :: creditedAmounts ps else creditedAmounts ps

/-- Every unit of a landing's payouts is pushed or credited, none lost and none counted twice. -/
theorem pushed_and_credited_cover_every_payout (ps : List Payout) :
    (pushedAmounts ps).sum + (creditedAmounts ps).sum = (ps.map Payout.amount).sum := by
  induction ps with
  | nil => rfl
  | cons p ps ih =>
    have hc : p.outcome = .nothing ∨ p.outcome = .pushed ∨ p.outcome = .credited := by
      unfold Payout.outcome payOrCredit
      split
      · exact Or.inl rfl
      · split
        · exact Or.inr (Or.inl rfl)
        · exact Or.inr (Or.inr rfl)
    have h0 : p.outcome = .nothing → p.amount = 0 := by
      intro h
      unfold Payout.outcome payOrCredit at h
      split at h
      · assumption
      · split at h <;> contradiction
    rcases hc with h | h | h
    · have z := h0 h
      simp only [pushedAmounts, creditedAmounts, List.map_cons, List.sum_cons, h]
      simp [z, ih]
    · simp only [pushedAmounts, creditedAmounts, List.map_cons, List.sum_cons, h]
      simp
      omega
    · simp only [pushedAmounts, creditedAmounts, List.map_cons, List.sum_cons, h]
      simp
      omega

theorem pushed_total_le_the_payouts (ps : List Payout) :
    (pushedAmounts ps).sum ≤ (ps.map Payout.amount).sum := by
  have := pushed_and_credited_cover_every_payout ps
  omega

/-- A landing's pushes can always be paid: from a solvent state whose `owed` already holds every
payout (each is credited before it is pushed), the pushes the decision selects succeed, each from
`owed` and from cash. The existing accounting model (`EntryPoints.pushPayouts`) takes the list of
pushed amounts as given; this is the list `_payOrCredit` makes. -/
theorem selected_pushes_are_payable (ps : List Payout) (s : CurrencySolvency.State)
    (solvent : CurrencySolvency.Solvent s) (within : (ps.map Payout.amount).sum ≤ s.owed) :
    ∃ t, EntryPoints.pushPayouts s (pushedAmounts ps) = some t :=
  EntryPoints.pushPayouts_payable (pushedAmounts ps) solvent
    (Nat.le_trans (pushed_total_le_the_payouts ps) within)

/-- Whatever mix of pushes and credits a landing makes, a solvent chain stays solvent: the pushes
this decision selects, run through the accounting model, keep solvency. -/
theorem selected_pushes_keep_solvency (ps : List Payout) {s t : CurrencySolvency.State}
    (h : EntryPoints.pushPayouts s (pushedAmounts ps) = some t)
    (solvent : CurrencySolvency.Solvent s) : CurrencySolvency.Solvent t :=
  EntryPoints.pushPayouts_keeps_solvency h solvent

/-! ### `_heldOf` and the freeze -/

/-- `_heldOf(token)` (:1404-1408): the staticcall to `balanceOf(this)` must succeed and answer at
least a word, whose first word is the balance; otherwise the call reverts (`BalanceUnread`, here
`none`). `len` is the answer's length in bytes, `word` its first word. -/
def heldOf (callOk : Bool) (len word : Nat) : Option Nat :=
  if callOk = false ∨ len < 32 then none else some word

theorem heldOf_reverts_when_unread (callOk : Bool) (len word : Nat)
    (unread : callOk = false ∨ len < 32) : heldOf callOk len word = none := by
  unfold heldOf
  rw [if_pos unread]

theorem heldOf_answers_the_first_word (len word : Nat) (long : 32 ≤ len) :
    heldOf true len word = some word := by
  unfold heldOf
  rw [if_neg (fun h => h.elim (fun c => Bool.noConfusion c) (fun c => absurd c (Nat.not_lt.mpr long)))]

/-- A zero balance is only ever read from a real answer: a failed call, or one shorter than a word,
reverts and never reads as zero. -/
theorem unread_balance_never_reads_as_zero (callOk : Bool) (len word : Nat)
    (zero : heldOf callOk len word = some 0) : callOk = true ∧ 32 ≤ len ∧ word = 0 := by
  unfold heldOf at zero
  split at zero
  · contradiction
  · rename_i h
    have hz : word = 0 := Option.some.inj zero
    exact ⟨by simpa using (not_or.mp h).1, Nat.not_lt.mp (not_or.mp h).2, hz⟩

/-- `freeze` reads the four balances before it sets anything (:1368-1380): if any token's balance
is unread the whole call reverts, to be sent again, and no asset's payout is fixed on a default. -/
def freezeReads : List (Option Nat) → Option (List Nat)
  | [] => some []
  | none :: _ => none
  | some b :: rest => (freezeReads rest).map (b :: ·)

theorem freeze_reverts_if_a_balance_is_unread (before after : List (Option Nat)) :
    freezeReads (before ++ none :: after) = none := by
  induction before with
  | nil => rfl
  | cons b before ih =>
    cases b
    · rfl
    · simp [freezeReads, ih]

theorem freeze_reads_every_balance (reads : List (Option Nat)) (balances : List Nat)
    (ok : freezeReads reads = some balances) : reads = balances.map some := by
  induction reads generalizing balances with
  | nil =>
    simp only [freezeReads, Option.some.injEq] at ok
    subst ok
    rfl
  | cons r rest ih =>
    cases r with
    | none => simp [freezeReads] at ok
    | some b =>
      cases ht : freezeReads rest with
      | none => simp [freezeReads, ht] at ok
      | some tail =>
        simp only [freezeReads, ht, Option.map_some', Option.some.injEq] at ok
        subst ok
        simp [ih tail ht]

end Tacit.GovernanceHelpers
