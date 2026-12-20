import Tacit.GlobalPayouts

namespace Tacit.GlobalPayouts.Example
open SettlementFreezeAssets PayoutAttribution RecipientPayouts

-- Use the same mixed landing as the single-asset projections.
private def lookup (k : Nat) : Option Pending :=
  some ⟨match k % 4 with
    | 0 => .eth
    | 1 => .token 2
    | 2 => .token 3
    | _ => .token 4, 2, 7⟩

private def batch : Landing where
  exits := [⟨.eth, 1, 7⟩, ⟨.token 3, 1, 7⟩, ⟨.token 2, 1, 7⟩, ⟨.token 4, 1, 7⟩]
  pending := lookup
  deposits := [
    ⟨0, ⟨.eth, 2, 7⟩, 7, 1, rfl, rfl, by decide, by decide⟩,
    ⟨1, ⟨.token 2, 2, 7⟩, 7, 1, rfl, rfl, by decide, by decide⟩,
    ⟨2, ⟨.token 3, 2, 7⟩, 7, 1, rfl, rfl, by decide, by decide⟩,
    ⟨3, ⟨.token 4, 2, 7⟩, 7, 1, rfl, rfl, by decide, by decide⟩,
    ⟨4, ⟨.eth, 2, 7⟩, 7, 2, rfl, rfl, by decide, by decide⟩,
    ⟨5, ⟨.token 2, 2, 7⟩, 7, 2, rfl, rfl, by decide, by decide⟩,
    ⟨6, ⟨.token 3, 2, 7⟩, 7, 2, rfl, rfl, by decide, by decide⟩,
    ⟨7, ⟨.token 4, 2, 7⟩, 7, 2, rfl, rfl, by decide, by decide⟩]
  distinct := by decide
  migrations := [⟨7, .token 4, 1⟩, ⟨7, .token 2, 1⟩, ⟨7, .eth, 1⟩, ⟨7, .token 3, 1⟩]
  fee := fun i => if i = 0 then 2 else 1
  queueDone := 0
  skip := 1
  done := 2
  ordered := by decide
  payee := 0
  lander := 7

private theorem canonical : Canonical batch := by
  have all : (tags batch).all (fun t => [tag .eth, tag .tac, tag .dai, tag .wsteth].contains t)
      = true := by decide
  intro t ht
  have mem := List.all_eq_true.mp all t ht
  simp at mem
  rcases mem with h | h | h | h
  · exact ⟨.eth, h⟩
  · exact ⟨.tac, h⟩
  · exact ⟨.dai, h⟩
  · exact ⟨.wsteth, h⟩

private def initial (a : Coin) : Books :=
  ⟨if a = .eth then base 12 else base 10, base 1, fun r => if r = 7 then base 1 else 0, fun _ => 0⟩

private def observed (i : Nat) : Outcome := ⟨false, i == 1 || i == 15⟩
private def amounts7 (b : Books) := (b.paid 7, b.credit 7, b.cash)

theorem mixed (a : Coin) :
    let ps := slots batch (tag a) (outcomes batch observed a)
    execute initial (trace batch observed) a = run (initial a) (ps.map Slot.push) ∧
    transfers (trace batch observed) a = pushed ps :=
  execution _ _ _ _

theorem control :
    let xs := trace batch observed
    let correct := execute initial xs .dai
    let naive := run (initial .dai) ((slots batch (tag .dai) observed).map Slot.push)
    xs.length = 17 ∧ (xs.filter (keep .dai)).map Observed.index = [1,6,10,15] ∧
    (project xs .dai).map (fun r => r.1.amount) = [base 1, base 1, 0, base 1, 0] ∧
    amounts7 correct = (base 2, base 2, base 8) ∧
    amounts7 naive = (base 1, base 3, base 9) ∧
    correct.paid 7 + correct.credit 7 = naive.paid 7 + naive.credit 7 ∧
    obligation batch (tag .dai) 7 = base 3 := by decide

theorem refusal :
    let xs := trace batch observed
    amounts7 (execute initial xs .eth) = (0, base 5, base 12) ∧
    amounts7 (execute initial xs .tac) = (0, base 4, base 10) ∧
    amounts7 (execute initial xs .wsteth) = (0, base 4, base 10) ∧
    (xs.map (fun x => x.entry.payment))[16]? = some ⟨7, base 1⟩ := by decide

private def small : Landing :=
  { batch with
    exits := [⟨.eth, 0, 8⟩, ⟨.eth, 2, 7⟩, ⟨.eth, 3, 7⟩], deposits := [],
    distinct := by decide, migrations := [⟨9, .eth, 0⟩, ⟨7, .eth, 1⟩], done := 1, ordered := by decide }

theorem zeros :
    let xs := trace small (fun i => ⟨i == 2, true⟩)
    xs.map (fun x => x.entry.payment) =
      [⟨8,0⟩, ⟨7,base 2⟩, ⟨7,base 3⟩, ⟨9,0⟩, ⟨7,base 1⟩, ⟨0,0⟩] ∧
    transfers xs .eth = [base 2, base 1] ∧
    amounts7 (execute initial xs .eth) = (base 3, base 4, base 9) := by decide

end Tacit.GlobalPayouts.Example
