import Std

/-!
# HOUSE transfer: propose / cancel / accept / retire

Hand-written model of `TacitSeatsV2.sol`'s house-transfer surface at
`093227ae2` (`retire` lines 204-208, `proposeHouse` lines 210-217,
`cancelHouseProposal` lines 219-225, `acceptHouse` lines 227-236), which is
byte-identical back to `ca79211fc`. Only the house proposes, only the address
it names may accept, nothing else about the seat/epoch/standing-seat layout
changes, a retirement stays once set, and `house` is never the zero address.
No EVM, event, authentication-of-`msg.sender` or seat/leader-selection
refinement is claimed; those are named premises or out of scope entirely.
-/
namespace Tacit.HouseTransfer

structure State where
  house : Nat
  /-- `proposedHouse` (0: none). -/
  proposed : Nat := 0
  /-- `houseGoneFrom` (0: still standing). -/
  retiredFrom : Nat := 0
  deriving Repr, DecidableEq

/-- The real constructor sets a nonzero `house_` (TacitSeatsV2.sol:126) and
nothing else in this surface ever sets `house` to zero. -/
def Live (s : State) : Prop := s.house ≠ 0

inductive Event where
  | retire
  | propose (next : Nat)
  | cancel
  | accept (next : Nat)
  deriving Repr, DecidableEq

/-- Successful calls only; guard failures (`NotYours`, `BadTerms`, `Nothing`)
leave state unchanged, as everywhere else in this package. -/
inductive Step : State → Event → State → Prop
  | retire (s : State) (notGone : s.retiredFrom = 0) (epoch : Nat) :
      Step s .retire { s with retiredFrom := epoch }
  | propose (s : State) (next : Nat) (fresh : next ≠ 0) :
      Step s (.propose next) { s with proposed := next }
  | cancel (s : State) (pending : s.proposed ≠ 0) :
      Step s .cancel { s with proposed := 0 }
  | accept (s : State) (named : s.proposed ≠ 0) :
      Step s (.accept s.proposed) { s with house := s.proposed, proposed := 0 }

theorem retire_keeps_house {s t : State} {e : Event}
    (h : Step s e t) : t.house = s.house ∨ e = .accept t.house := by
  cases h <;> simp_all

theorem house_never_becomes_zero {s t : State} {e : Event}
    (h : Step s e t) (live : Live s) : Live t := by
  unfold Live at *
  cases h <;> simp_all

/-- Only the address a proposal names can ever become `house` through `accept`;
no other event changes `house` at all. -/
theorem only_named_address_can_accept {s t : State} {next : Nat}
    (h : Step s (.accept next) t) : t.house = s.proposed ∧ s.proposed = next := by
  cases h
  simp_all

theorem accept_clears_the_proposal {s t : State} {next : Nat}
    (h : Step s (.accept next) t) : t.proposed = 0 := by
  cases h
  rfl

/-- `propose`/`cancel`/`retire` never touch `house`. Only `accept` can. -/
theorem house_changes_only_on_accept {s t : State} {e : Event}
    (h : Step s e t) (changed : t.house ≠ s.house) :
    ∃ next, e = .accept next := by
  cases h <;> simp_all

theorem propose_does_not_move_house {s t : State} {next : Nat}
    (h : Step s (.propose next) t) : t.house = s.house := by
  cases h
  rfl

theorem cancel_does_not_move_house {s t : State}
    (h : Step s .cancel t) : t.house = s.house := by
  cases h
  rfl

theorem retire_does_not_move_house {s t : State}
    (h : Step s .retire t) : t.house = s.house := by
  cases h
  rfl

/-- A retirement, once set, is never cleared by any step in this surface
(there is no event that sets `retiredFrom` back to 0). -/
theorem retire_is_permanent {s t : State} {e : Event}
    (h : Step s e t) (gone : s.retiredFrom ≠ 0) : t.retiredFrom ≠ 0 := by
  cases h <;> simp_all

/-- `retire` itself cannot be called twice (TacitSeatsV2.sol:205, `NotYours` on
a nonzero `houseGoneFrom`): the guard `notGone` is unsatisfiable once retired. -/
theorem retire_cannot_repeat {s t u : State}
    (_h : Step s .retire t) (gone : t.retiredFrom ≠ 0) :
    ¬ Step t .retire u := by
  intro h2
  cases h2 with
  | retire notGone _ => exact gone notGone

/-- A fresh proposal always replaces whatever was proposed before, regardless
of its prior value (TacitSeatsV2.sol:212-217, "It replaces any proposal before
it"). -/
theorem propose_replaces_any_prior_proposal {s t : State} {next : Nat}
    (h : Step s (.propose next) t) : t.proposed = next := by
  cases h
  rfl

inductive Execution : State → List Event → State → Prop
  | nil (s : State) : Execution s [] s
  | cons {s m t : State} {e : Event} {es : List Event}
      (head : Step s e m) (tail : Execution m es t) : Execution s (e :: es) t

theorem execution_preserves_liveness {s t : State} {es : List Event}
    (h : Execution s es t) (live : Live s) : Live t := by
  induction h with
  | nil => exact live
  | cons head tail ih => exact ih (house_never_becomes_zero head live)

theorem execution_retire_is_permanent {s t : State} {es : List Event}
    (h : Execution s es t) (gone : s.retiredFrom ≠ 0) : t.retiredFrom ≠ 0 := by
  induction h with
  | nil => exact gone
  | cons head tail ih => exact ih (retire_is_permanent head gone)

/-- Across any finite history, if `house` ever differs from where it started,
some event along the way was an `accept`: no other mechanism in this surface
ever sets `house` to anything else. -/
theorem house_history_is_a_chain_of_accepts {s t : State} {es : List Event}
    (h : Execution s es t) (changed : t.house ≠ s.house) :
    ∃ e ∈ es, ∃ next, e = .accept next := by
  induction h with
  | nil => exact absurd rfl changed
  | cons head tail ih =>
    rename_i s m t e es
    by_cases hm : m.house = s.house
    · obtain ⟨e', he', next, hen⟩ := ih (hm ▸ changed)
      exact ⟨e', by simp [he'], next, hen⟩
    · obtain ⟨next, hen⟩ := house_changes_only_on_accept head hm
      exact ⟨e, by simp, next, hen⟩

end Tacit.HouseTransfer
