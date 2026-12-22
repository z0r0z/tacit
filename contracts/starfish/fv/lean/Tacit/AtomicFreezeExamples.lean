import Tacit.AtomicFreeze

namespace Tacit.AtomicFreeze.Examples
open EntryPoints SettlementFreezeAssets
open ContractRefinement (unit exodusAfter)

def env : Env := ⟨11, 12, 13, 14, true⟩

def entry : Entry :=
  ⟨42, 99, env, by unfold Valid; decide, 8 * unit, fun _ => 1, fun _ => unit, 2,
    fun _ k => if k = 7 then unit else 0, fun _ _ => 3, fun _ => 17⟩

def start : Store :=
  ⟨entry, ⟨100, 1, 2, fun i => ⟨if i = 1 then 100 else 0, 0⟩, 0, 0, 0, false⟩,
    ⟨1, 2, 3, 4⟩, fun _ => ⟨5, 6⟩, fun _ => 9, fun _ => 10⟩

def snapshot : Image :=
  ⟨⟨21, 22, 23, 24⟩, fun
    | .eth => ⟨7, 31⟩
    | .tac => ⟨3, 32⟩
    | .dai => ⟨5, 33⟩
    | .wsteth => ⟨8, 34⟩⟩

def due := 100 + 600 + exodusAfter

def refuse : Reply := ⟨false, 32, 0⟩
def short : Reply := ⟨true, 31, 1⟩
def zero32 : Reply := ⟨true, 32, 0⟩
def zero33 : Reply := ⟨true, 33, 0⟩

def normal (t : Store) (addr : Nat) : Reply :=
  if addr = 12 then ⟨true, 32, 90000000000⟩
  else if addr = 13 then ⟨true, 33, 30000000000⟩
  else if addr = 14 ∧ t.clocks.frozen = true ∧ t.roots = snapshot.roots ∧
      t.held .eth = 4 * unit ∧ t.held .tac = 3 * unit ∧ t.held .dai = unit ∧
      t.taken .wsteth = 3 ∧ t.held .wsteth = 10 ∧ t.pools .eth = ⟨5, 6⟩ then zero32
  else refuse

def call : Call :=
  ⟨due, 600, 0, ⟨2264, fun _ => 0⟩,
    ⟨fun bs => if h : 0 < bs.size then if bs.get ⟨0, h⟩ = 0 then 99 else 98 else 0, fun _ => snapshot⟩, normal⟩

-- Lower the counted pools so each token read must see its own fresh excess.
-- The current held slot and the next token's taken slot are still untouched.
private def excessStart : Store :=
  { start with pools := fun
      | .tac => ⟨2, 6⟩
      | .dai => ⟨3, 6⟩
      | a => start.pools a }

private def checkRead (t : Store) (addr : Nat) : Reply :=
  if addr = 12 then
    if t.clocks.frozen ∧ t.roots = snapshot.roots ∧ t.pools .tac = ⟨2, 6⟩ ∧
        t.held .eth = 4 * unit ∧ t.taken .tac = 1 ∧ t.held .tac = 10 ∧
        t.taken .dai = 9 then normal t addr else refuse
  else if addr = 13 then
    if t.clocks.frozen ∧ t.roots = snapshot.roots ∧ t.pools .dai = ⟨3, 6⟩ ∧
        t.held .tac = 3 * unit ∧ t.taken .dai = 2 ∧ t.held .dai = 10 ∧
        t.taken .wsteth = 9 then normal t addr else refuse
  else normal t addr

theorem tokenReadOrder :
    let result := freeze excessStart { call with observe := checkRead }
    result.event = some ⟨42, 21, 23⟩ ∧
    result.state.held .tac = 3 * unit ∧ result.state.held .dai = unit := by
  refine ⟨rfl, ?_, ?_⟩ <;> decide +kernel

def inject (addr : Nat) (r : Reply) : Call :=
  { call with observe := fun t k => if k = addr then r else if k = 14 then zero32 else normal t k }

def accepted (c : Call) := (freeze start c).event.isSome

theorem matrix :
    [12, 13, 14].map (fun k => [refuse, short, zero32, zero33].map
      (fun r => accepted (inject k r))) = List.replicate 3 [false, false, true, true] := by
  rfl

theorem boundaries :
    [accepted { call with now := due - 1 }, accepted call,
     accepted { call with index := 2 },
     accepted { call with bytes := ⟨2263, fun _ => 0⟩ },
     accepted { call with bytes := ⟨2265, fun _ => 0⟩ },
     accepted { call with bytes := ⟨2264, fun _ => 1⟩ },
     (freeze { start with clocks := { start.clocks with queued := 1 } } call).event.isSome] =
    [false, true, false, false, false, false, false] := by rfl

def lagged : Clocks :=
  { start.clocks with lastLanded := due - 1, entry := fun _ => ⟨100, 10⟩ }

def eligibleAt (k : Clocks) (n : Nat) :=
  (freeze { start with clocks := k } { call with now := n }).event.isSome

theorem alternatives :
    [eligibleAt lagged (due + 9), eligibleAt lagged (due + 10),
     eligibleAt { lagged with lastLanded := due - ContractRefinement.stuckAfter + 1 } due,
     eligibleAt { lagged with lastLanded := due - ContractRefinement.stuckAfter } due,
     eligibleAt { lagged with skipRun := 1, runFrom := 2, lastSkipped := due - 1 } due,
     eligibleAt { lagged with skipRun := 1, runFrom := 1, lastSkipped := due - 1 } due] =
    [false, true, false, true, false, true] := by rfl

def bad := inject 14 short

theorem prefixWrites :
    (wstPoint start bad).taken .eth = 2 ∧ (wstPoint start bad).taken .wsteth = 3 ∧
    (wstPoint start bad).held .dai = unit ∧ (wstPoint start bad).held .tac = 3 * unit ∧
    (wstPoint start bad).held .eth = 4 * unit ∧ freeze start bad = ⟨start, none⟩ := by
  refine ⟨?_, ?_, ?_, ?_, ?_, rfl⟩ <;> decide +kernel

def retry := freeze (freeze start bad).state call

theorem mixed :
    retry.event = some ⟨42, 21, 23⟩ ∧ retry.state.prior = entry ∧
    retry.state.roots = snapshot.roots ∧ retry.state.pools = snapshot.pools ∧
    retry.state.taken .tac = 9 ∧ retry.state.taken .dai = 9 ∧
    retry.state.held .wsteth = 0 ∧ freeze retry.state call = ⟨retry.state, none⟩ := by
  refine ⟨rfl, rfl, rfl, rfl, ?_, ?_, ?_, rfl⟩ <;> decide +kernel

end Tacit.AtomicFreeze.Examples
