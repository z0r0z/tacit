import Tacit.RecoveryBridge

namespace Tacit.RecoveryBridge.Examples
open JointLanding AtomicFreeze SettlementFreezeAssets PayoutAttribution EntryPoints
open ExodusConservation
open ContractRefinement (unit exodusAfter)

private def env : Env := ⟨11, 12, 13, 14, true⟩
private def depositsAt (k : Nat) : Option Pending :=
  if k < 4 then some ⟨if k = 0 then .eth else .token (k + 1), 1, 7⟩ else none

private def batch : Landing :=
  ⟨[⟨.token 3, 2, 7⟩, ⟨.token 3, 1, 7⟩], depositsAt, [], by decide,
    [], fun _ => 0, 0, 0, 0, by decide, 0, 7⟩

private def cash (k : Nat) := if k = 11 then base 99 else base 10
private def world : World where
  env := env
  ledger := fun a =>
    { token := address env a
      books := fun k => { cash := cash k, donated := cash k }
      chain := if a = .dai then base 6 else base 3
      pending := base 1, owed := base 1, escrow := if a = .eth then base 2 else 0 }
  books := fun _ => ⟨base 10, base 1, fun r => if r = 7 then base 1 else 0,
    fun r => if r = 8 then base 1 else 0⟩
  balance := cash
  pending := batch.pending
  migrated := fun _ _ _ => 0
  cursor := 0
  fee := batch.fee

private def req : Request :=
  ⟨batch, 42, true, fun _ => 6, fun _ => 3, fun i => ⟨false, i == 0⟩⟩
private def post := (JointLanding.commit world req).1
private def clocks : Clocks := ⟨100, 0, 1, fun _ => ⟨100, 0⟩, 0, 0, 0, false⟩
private def entry : Store :=
  ⟨⟨42, 99, env, by unfold Valid; decide, base 10, fun _ => 1,
    fun a => (post.ledger a).owed, 2, fun a => (post.books a).credit,
    fun a => (post.books a).paid, fun _ => 0⟩, clocks, ⟨1,2,3,4⟩,
    fun _ => ⟨3, 19⟩, fun _ => 0, fun _ => 55⟩
private def image : Image :=
  ⟨⟨21,22,23,24⟩, fun
    | .eth => ⟨9, 11⟩
    | .tac => ⟨12, 13⟩
    | .dai => ⟨7, 7⟩
    | .wsteth => ⟨0, 0⟩⟩
private def call : Call :=
  ⟨100 + 600 + exodusAfter, 600, 0, ⟨2264, fun _ => 0⟩,
    ⟨fun _ => 99, fun _ => image⟩,
    fun _ k => if k = 13 then ⟨true, 32, 80000000000⟩ else ⟨true, 32, 100000000000⟩⟩
private def d : Boundary :=
  ⟨world, req, post, fun _ => 1, fun _ => [0,7,8], entry, call, clocks, 100, 99, image, []⟩

private theorem ready (a : Coin) : Ready world req a 1 [0,7,8] := by
  refine ⟨by unfold Valid; decide, rfl, rfl, fun ne => if_neg ne,
    by unfold CurrencySolvency.Solvent; cases a <;> decide,
    ⟨by cases a <;> rfl, rfl⟩, rfl, by decide, ?_, ?_, by cases a <;> decide⟩
  · have all : (slots batch (tag a) (GlobalPayouts.outcomes batch req.observe a)).all
        (fun p => [0,7,8].contains p.to) = true := by cases a <;> decide
    simpa only [List.contains_iff_mem] using List.all_eq_true.mp all
  · intro r miss
    exact if_neg (fun eq => miss (by simp [eq]))

private theorem accepted : Accepted d := by
  refine ⟨?_, ⟨rfl,rfl,rfl⟩, rfl, ready, (success entry call).mp rfl⟩
  refine ⟨rfl,rfl,rfl,rfl,rfl,rfl,rfl,rfl,?_,fun _ => rfl,rfl,fun _ => rfl,
    fun _ => rfl,fun _ => rfl,fun _ => rfl,rfl,?_⟩
  · intro a; cases a <;> rfl
  · intro a _; cases a <;> rfl

theorem virtualUnits :
    (snap d .eth).virtualUnits = 100000 ∧ (snap d .wsteth).virtualUnits = 100000 ∧
    (snap d .tac).virtualUnits = 100000000 ∧ (snap d .dai).virtualUnits = 100000000 :=
  ⟨rfl, rfl, rfl, rfl⟩

theorem four : Metadata d ∧ (∀ a, Captured d a) ∧
    post.balance 11 = base 99 ∧ (out d).held .tac = base 8 ∧
    (out d).held .eth = base 6 ∧ (out d).held .wsteth = 0 ∧
    (out d).taken .wsteth = 0 ∧ (out d).held .dai = base 5 := by
  exact ⟨(bridge d accepted).1, (bridge d accepted).2, by decide⟩

private def p := snap d .dai
private def s := start d .dai
private def x := external d .dai
private def note : ExitNote := ⟨1, 3, true, true⟩
private def issued := issue p s 1 7 3
private def y := atomicExit x (exitCall p.pool p.shares p.virtualUnits p.held x [note] true)
private def paid := pull issued 7
private def z := {y with ledger := atomic y.ledger (withdrawCall y.ledger (issued.credit 7) true true)}

theorem dai :
    Tracked d .dai paid z ∧
    s.credit 7 = base 2 ∧ s.paid 7 = 0 ∧ (post.books .dai).paid 7 = base 2 ∧
    (post.books .dai).paid 8 = base 1 ∧ p.virtualUnits = 100000000 ∧
    s.taken = 4 ∧ y.exited = [1] ∧ issued.issued = 21428571428 ∧ issued.dust = 4 ∧
    issued.credit 7 = 41428571428 ∧ paid.credit 7 = 0 ∧ paid.paid 7 = 41428571428 ∧
    paid.cash = 38571428572 ∧ paid.paid 7 + (post.books .dai).paid 7 = 61428571428 := by
  have c := four.2.1 .dai
  have h : History p s issued :=
    .next .nil (.fresh s 1 7 3 (by decide) (by unfold canIssue; decide))
  have m : Matches p issued y := issue_matches c.matchesLedger note 7
  have t : Tracked d .dai issued y := ⟨h, m, recover c h⟩
  exact ⟨withdraw c t (r := 7) (by decide) true true, by decide⟩

private def stale := {entry with taken := fun _ => 1}
private def dishonest := {call with observe := fun _ _ => ⟨true, 32, 0⟩}
private def poor := {entry with prior := {entry.prior with cash := 0}}

theorem controls :
    passes stale call ∧ (freeze stale call).state.taken .wsteth ≠ (start d .wsteth).taken ∧
    passes entry dishonest ∧ observed entry dishonest .dai ≠ post.balance 13 ∧
    (freeze entry dishonest).state.held .dai ≠ p.held ∧
    passes poor call ∧ poor.prior.cash < kept poor.prior .eth ∧
    (freeze poor call).state.held .eth = 0 := by
  exact ⟨(success _ _).mp rfl, by decide, (success _ _).mp rfl, by decide, by decide,
    (success _ _).mp rfl, by decide, by decide⟩

end Tacit.RecoveryBridge.Examples
