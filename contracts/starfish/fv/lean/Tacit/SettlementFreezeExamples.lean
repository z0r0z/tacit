import Tacit.SettlementFreeze

namespace Tacit.SettlementFreeze.Example
open CurrencySolvency EntryPoints RecipientPayouts PayoutAttribution
open ExodusConservation (capture initial frozenLedger Matches Ledger)


private def batch : Landing where
  exits := [⟨.eth, 1, 7⟩]
  pending := fun _ => some ⟨.eth, 2, 7⟩
  deposits := [
    ⟨1, ⟨.eth, 2, 7⟩, 7, 1, rfl, rfl, by decide, by decide⟩,
    ⟨2, ⟨.eth, 2, 7⟩, 7, 2, rfl, rfl, by decide, by decide⟩]
  distinct := by decide
  migrations := [⟨7, .eth, 1⟩]
  fee := fun _ => 1
  queueDone := 0
  skip := 1
  done := 2
  ordered := by decide
  payee := 0
  lander := 7

private def outcomes (i : Nat) : Outcome := ⟨i == 3, i != 1⟩
private def ps := slots batch .eth outcomes
private def start : State :=
  { token := 0, books := fun _ => { cash := base 10, received := base 10 },
    chain := base 2, pending := base 5, owed := base 1, escrow := base 2 }
private def old : Books := ⟨base 10, base 1, fun r => if r = 7 then base 1 else 0, fun _ => 0⟩
private def updated := run old (ps.map Slot.push)
private def call (expected : Nat) :=
  landPushedCall start (base 5) (base expected) (inputs batch .eth) (outputs batch .eth)
    (totals batch .eth) (fees batch .eth) (pushed ps) true
private def afterPush := atomic start (call 3)
private def snapshot (reported : Nat) := capture afterPush reported 3 1 3 1 [0, 7]

-- Instantiate the general bridge, including its successful-call premise.
theorem initialized (reported : Nat) :
    let p := snapshot reported
    let f := initial p (activeCash afterPush) afterPush.pending afterPush.escrow
      afterPush.owed updated.credit
    call 3 = some afterPush ∧ Matches p f (frozenLedger p afterPush) ∧ Ledger p f ∧
      ExodusConservation.Balanced p f
        (activeCash afterPush - (afterPush.pending + afterPush.escrow + afterPush.owed + p.held)) := by
  let paid := landPaidCall start (base 5) (base 3) (inputs batch .eth)
    (outputs batch .eth) (totals batch .eth) (fees batch .eth) true
  have ok : paid.isSome = true := by decide +revert
  obtain ⟨_, ha⟩ := Option.isSome_iff_exists.mp ok
  have inside : ∀ p ∈ ps, p.to ∈ [0, 7] := by
    intro p hp
    change p ∈ [⟨7, false, true, base 1⟩, ⟨7, false, false, base 1⟩,
      ⟨0, false, true, 0⟩, ⟨7, true, true, base 1⟩, ⟨7, false, true, base 1⟩] at hp
    simp only [List.mem_cons, List.not_mem_nil, or_false] at hp
    rcases hp with rfl | rfl | rfl | rfl | rfl <;> decide
  obtain ⟨_, v, hv, _, _, _, _, _, _, _, result⟩ :=
    landing_capture batch outcomes old [0, 7] 5 reported 3 1
      (by unfold Solvent; decide) ⟨rfl, rfl⟩ rfl (by decide) inside rfl ha
  have eq : afterPush = v := by
    change call 3 = some v at hv
    rw [afterPush, hv, atomic]
  subst v
  exact ⟨hv, result⟩

theorem mixed :
    pushed ps = [base 1, base 1] ∧ updated.paid 7 = base 2 ∧ updated.credit 7 = base 3 ∧
    activeCash afterPush = base 8 ∧ afterPush.pending = base 1 ∧ afterPush.escrow = base 1 ∧
    afterPush.owed = base 3 ∧ afterPush.chain = base 3 := by decide

private def amounts (reported : Nat) :=
  ((snapshot reported).held, (frozenLedger (snapshot reported) afterPush).ledger.chain)

theorem reports :
    amounts 2 = (base 2, base 2) ∧ amounts 3 = (base 3, base 3) ∧
    amounts 4 = (base 3, base 3) := by decide

-- Wrong expected chain, with all other inputs unchanged.
theorem rejected : call 4 = none ∧ atomic start (call 4) = start := ⟨rfl, rfl⟩

end Tacit.SettlementFreeze.Example
