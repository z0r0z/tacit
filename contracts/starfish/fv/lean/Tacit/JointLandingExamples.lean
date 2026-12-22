import Tacit.JointLanding

namespace Tacit.JointLanding.Example
open SettlementFreezeAssets PayoutAttribution CurrencySolvency RecipientPayouts GlobalPayouts

private def lookup (k : Nat) : Option Pending :=
  if k ≥ 12 then none else some ⟨match k % 4 with
    | 0 => .eth
    | 1 => .token 2
    | 2 => .token 3
    | _ => .token 4, (if k < 8 then 2 else 1), 7⟩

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

private def env (sw : Bool) : Env := ⟨11, 12, 13, 14, sw⟩
private def pre (sw : Bool) (k : Nat) :=
  if k = 0 then base 12 else if sw && k == 11 then base 99 else base 10

private def start (sw : Bool) (a : Coin) : State :=
  { token := address (env sw) a
    books := fun k => { cash := pre sw k, donated := pre sw k }
    chain := base 2, pending := base 5, owed := base 1, escrow := if a = .eth then base 3 else 0 }

private def old (a : Coin) : Books :=
  ⟨if a = .eth then base 12 else base 10, base 1, fun r => if r = 7 then base 1 else 0, fun _ => 0⟩

private def world (sw : Bool) : World :=
  ⟨env sw, start sw, old, pre sw, lookup, fun _ _ _ => 6, 0, batch.fee⟩

private def good : Request :=
  ⟨batch, 42, true, fun _ => 5, fun _ => 3, fun i => ⟨i == 0, i == 0 || i == 1 || i == 15⟩⟩

private def late := { good with count := fun a => if a = Coin.wsteth then 4 else 3 }
private def capped := { good with cap := fun a => if a = Coin.wsteth then 4 else 5 }
private def unknown := { good with batch :=
  { batch with exits := ⟨.token 1, 1, 7⟩ :: batch.exits } }

theorem ready (sw : Bool) (a : Coin) : Ready (world sw) good a 5 [0,7] := by
  refine ⟨by unfold Valid; cases sw <;> decide, rfl, rfl, fun ne => if_neg ne,
    by unfold Solvent; cases sw <;> cases a <;> decide,
    ⟨by cases sw <;> cases a <;> rfl, rfl⟩, rfl, by decide, ?_, ?_, ?_⟩
  · have all : (slots batch (tag a) (outcomes batch good.observe a)).all
        (fun p => [0,7].contains p.to) = true := by cases a <;> decide
    simpa only [List.contains_iff_mem] using List.all_eq_true.mp all
  · intro r miss
    exact if_neg (fun eq => miss (by simp [eq]))
  · cases sw <;> cases a <;> decide

theorem fourth :
    let w := world true
    let d := tentative w late
    coins.map (fun a => (d.bank a).map State.chain) = List.replicate 4 (some (base 3)) ∧
    (d.pending 0).isNone ∧ d.migrated 42 7 .eth = 7 ∧
    coins.map (fun a => (pools w late a).isSome) = [true,true,true,false] ∧
    attempt w late = none ∧ commit w late = (w, []) := by
  refine ⟨by decide, by decide, by decide, by decide, ?_⟩
  exact reject ⟨rfl,rfl,rfl⟩ (.inr (.inr ⟨.wsteth, Option.isNone_iff_eq_none.mp (by decide)⟩))

theorem early :
    (funded (world true) capped .wsteth).isNone ∧
    (moved (world true) good .wsteth).map State.chain = some (base 3) ∧
    attempt (world true) capped = none ∧ commit (world true) capped = (world true, []) := by
  exact ⟨by decide, by decide, reject ⟨rfl,rfl,rfl⟩ (.inr (.inr ⟨.wsteth, Option.isNone_iff_eq_none.mp (by decide)⟩))⟩

theorem invalid :
    coins.all (fun a => (projected (world true) unknown a).isSome) ∧
    attempt (world true) unknown = none ∧ commit (world true) unknown = (world true, []) := by
  exact ⟨by decide, reject ⟨rfl,rfl,rfl⟩ (.inl (by rw [← canonical_iff]; decide))⟩

theorem mixed :
    let result := commit (world true) good
    let v := result.1
    result.2.length = 17 ∧ v.cursor = 2 ∧ (v.pending 7).isNone ∧ (v.pending 8).isSome ∧
    v.migrated 42 7 (.token 3) = 7 ∧ v.migrated 41 7 (.token 3) = 6 ∧
    (v.ledger .eth).escrow = base 2 ∧ (v.ledger .eth).pending = base 1 ∧
    (v.books .eth).credit 7 = base 5 ∧ (v.books .eth).paid 7 = 0 ∧
    (v.books .dai).credit 7 = base 2 ∧ (v.books .dai).paid 7 = base 2 ∧
    v.balance 13 = base 8 ∧ v.balance 11 = base 99 := by decide

private def accepted := { good with observe := fun _ => ⟨false,true⟩ }

theorem simultaneous :
    let v := (commit (world false) accepted).1
    [0,11,12,13,14].map v.balance = [base 8,base 7,base 10,base 7,base 7] ∧
    (v.books .eth).credit 7 = base 1 ∧ (v.books .tac).paid 7 = base 3 := by decide

theorem failures :
    let w := world true
    let poor := { w with ledger := fun a => { w.ledger a with escrow := 0 } }
    let excess := { good with batch := { batch with migrations :=
      batch.migrations ++ [⟨7,.token 3,4⟩] } }
    (attempt poor good).isNone ∧ (attempt w excess).isNone ∧
    (attempt w { good with guards := false }).isNone := by decide

theorem refused :
    let v := (commit (world true) { good with observe := fun _ => ⟨false,false⟩ }).1
    v.cursor = 2 ∧ v.balance 0 = base 12 ∧ v.balance 13 = base 10 ∧
    (v.books .eth).credit 7 = base 5 ∧ (v.books .dai).credit 7 = base 4 := by decide

theorem empty :
    let q := { good with count := fun _ => 2, batch :=
      { batch with exits := [], deposits := [], distinct := by decide, migrations := [], skip := 0, done := 0, ordered := by decide } }
    let result := commit (world true) q
    result.2.length = 1 ∧ (result.1.pending 0).isSome ∧
    (result.1.ledger .eth).escrow = base 3 ∧ (result.1.books .eth).credit 7 = base 1 := by decide

theorem alias : ¬ Valid { env true with dai := 12 } := by unfold Valid; decide

end Tacit.JointLanding.Example
