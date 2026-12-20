import Tacit.SettlementFreezeAssets

namespace Tacit.SettlementFreezeAssets.Example
open CurrencySolvency EntryPoints RecipientPayouts PayoutAttribution
open ExodusConservation (capture initial frozenLedger Matches Ledger)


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

private def env (sw : Bool) : Env := ⟨11, 12, 13, 14, sw⟩
private def pre (sw : Bool) (k : Nat) :=
  if k = 0 then base 12 else if sw && k == 11 then base 99 else base 10

private def start (sw : Bool) (a : Coin) : State :=
  { token := address (env sw) a
    books := fun k => { cash := pre sw k, donated := pre sw k }
    chain := base 2, pending := base 5, owed := base 1, escrow := if a = .eth then base 3 else 0 }

private def old (a : Coin) : Books :=
  ⟨if a = .eth then base 12 else base 10, base 1, fun r => if r = 7 then base 1 else 0, fun _ => 0⟩

private def outcomes (a : Coin) (i : Nat) : Outcome :=
  ⟨false, i == 0 || i == 4 || (a == .dai && i == 3)⟩

private def ps (a : Coin) := slots batch (tag a) (outcomes a)
private def updated (a : Coin) := run (old a) ((ps a).map Slot.push)
private def post (sw : Bool) (a : Coin) (k : Nat) :=
  if k = address (env sw) a then pre sw k - (pushed (ps a)).sum else pre sw k

private def paid (sw : Bool) (a : Coin) (cap : Nat) :=
  landPaidCall (start sw a) (base cap) (base 3) (inputs batch (tag a))
    (outputs batch (tag a)) (totals batch (tag a)) (fees batch (tag a)) true

private def call (sw : Bool) (a : Coin) :=
  landPushedCall (start sw a) (base 5) (base 3) (inputs batch (tag a))
    (outputs batch (tag a)) (totals batch (tag a)) (fees batch (tag a)) (pushed (ps a)) true
private def afterPush (sw : Bool) (a : Coin) := atomic (start sw a) (call sw a)
private def snapshot (sw : Bool) (a : Coin) (reported : Nat) :=
  capture (afterPush sw a) reported 3 (units a) 3 1 [0, 7]

private theorem succeeds (sw : Bool) (a : Coin) : (paid sw a 5).isSome = true := by
  cases a <;> cases sw <;> decide

private theorem roster (a : Coin) : ∀ p ∈ slots batch (tag a) (outcomes a), p.to ∈ [0, 7] := by
  have all : (ps a).all (fun p => [0, 7].contains p.to) = true := by cases a <;> decide
  simpa only [ps, List.contains_iff_mem] using List.all_eq_true.mp all

private theorem funding (sw : Bool) (a : Coin) : Solvent (start sw a) := by
  unfold Solvent; cases a <;> cases sw <;> decide

private theorem matching (sw : Bool) (a : Coin) : Agrees (start sw a) (old a) :=
  ⟨by cases a <;> cases sw <;> rfl, rfl⟩

private theorem creditSum (a : Coin) : (old a).total = RecipientPayouts.sumAt (old a).credit [0, 7] := by
  cases a <;> decide

theorem initialized (sw : Bool) (a : Coin) (reported : Nat) :
    ∃ v, call sw a = some v ∧
    let p := capture v reported 3 (units a) 3 (remaining a batch 5) [0, 7]
    let f := initial p (activeCash v) v.pending v.escrow v.owed (updated a).credit
    Matches p f (frozenLedger p v) ∧ Ledger p f ∧
      ExodusConservation.Balanced p f (activeCash v - (v.pending + v.escrow + v.owed + p.held)) := by
  obtain ⟨_, ha⟩ := Option.isSome_iff_exists.mp (succeeds sw a)
  have exactEffects : Exact (pre sw) (post sw a) (address (env sw) a) (ps a) :=
    ⟨by simp [post], fun _ ne => if_neg ne⟩
  have outsideOld : ∀ r, r ∉ [0, 7] → (old a).credit r = 0 := by
    intro r h
    exact if_neg (fun eq => h (by simp [eq]))
  obtain ⟨_, _, _, _, _, v, hv, _, _, _, _, _, _, _, _, _, _, _, _, _, result⟩ :=
    landing_capture (s := start sw a) (cap := 5) (counted := 3) (guards := true)
      a (env sw) (pre sw) (post sw a) batch (outcomes a) old [0, 7] 5 reported 3
      (by unfold Valid; cases sw <;> decide) canonical rfl rfl exactEffects
      (fun ne => if_neg ne) (funding sw a) (matching sw a) rfl (by decide)
      (roster a) outsideOld (creditSum a) ha
  exact ⟨v, hv, result⟩

private def observed (a : Coin) :=
  let v := afterPush true a
  ((updated a).paid 7, (updated a).credit 7, activeCash v, v.escrow, v.owed)

theorem mixed :
    observed .eth = (base 2, base 3, base 10, base 2, base 3) ∧
    observed .tac = (base 1, base 3, base 9, 0, base 3) ∧
    observed .dai = (base 2, base 2, base 8, 0, base 2) ∧
    observed .wsteth = (base 1, base 3, base 9, 0, base 3) ∧
    ((afterPush true .tac).books 11).cash = base 99 ∧
    (afterPush false .tac).token = 11 ∧ (afterPush true .tac).token = 12 ∧
    fees batch .eth = [base 1] ∧
    (payments {batch with payee := 8} .eth).getLast? = some ⟨8, base 1⟩ := by decide

private def amounts (a : Coin) (reported : Nat) :=
  let p := snapshot true a reported
  (p.held, (frozenLedger p (afterPush true a)).ledger.chain)

theorem reports :
    amounts .eth 0 = (0, 0) ∧ amounts .dai 2 = (base 2, base 2) ∧
    amounts .tac 3 = (base 3, base 3) ∧ amounts .wsteth 6 = (base 5, base 3) := by decide

theorem rejected (a : Coin) :
    (paid true a 4).isSome = false ∧ decode (.token 1) = none ∧ decode (.token 5) = none ∧
    ¬Valid ⟨11, 13, 13, 14, true⟩ ∧
    ¬EscrowOK .tac {start true .tac with escrow := 1} := by
  unfold Valid EscrowOK
  cases a <;> decide

theorem invalidRecord :
    ¬ Canonical {batch with exits := [⟨.token 5, 1, 7⟩]} := by
  intro h
  obtain ⟨a, eq⟩ := h (.token 5) (by simp [tags])
  cases a <;> contradiction

-- Using the Solidity ID as a pricing index changes this ceiling.
theorem rounding :
    ContractDelta.sourceCost ⟨100001, 0⟩ (index .eth) 1 = 3 ∧
    ContractDelta.sourceCost ⟨100001, 0⟩ (assetId .eth) 1 = 2 ∧
    Conformance.cost ⟨100001, 0⟩ (index .wsteth) 1 = some 3 := by decide

end Tacit.SettlementFreezeAssets.Example
