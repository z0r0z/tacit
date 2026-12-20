import Tacit.SettlementFreezeAssets

namespace Tacit.GlobalPayouts
open SettlementFreezeAssets PayoutAttribution RecipientPayouts

-- The asset is provenance, even when Solidity leaves the entire triple unwritten.
structure Entry where
  asset : Asset
  payment : Payment

def buffer (l : Landing) : List Entry :=
  l.exits.map (fun e => ⟨e.asset, ⟨e.to, base e.out⟩⟩) ++
  l.deposits.map (fun d => ⟨d.record.asset, stash d.namedRefund (d.record.funded - d.taken)⟩) ++
  l.migrations.map (fun m => ⟨m.asset, ⟨m.successor, base m.out⟩⟩) ++
  [⟨.eth, stash (if l.payee = 0 then l.lander else l.payee) (escrow l .eth)⟩]

theorem provenance (l : Landing) :
    (buffer l).map Entry.asset = tags l ++ [.eth] := by
  simp [buffer, tags, Function.comp_def]

theorem unique_owner {l : Landing} (h : Canonical l) {e : Entry} (he : e ∈ buffer l) :
    ∃ a, e.asset = tag a ∧ ∀ b, e.asset = tag b → b = a := by
  have mem := List.mem_map_of_mem (f := Entry.asset) he
  rw [provenance, List.mem_append, List.mem_singleton] at mem
  obtain ⟨a, ha⟩ : ∃ a, e.asset = tag a := mem.elim (h _) (fun eq => ⟨.eth, eq⟩)
  exact ⟨a, ha, fun b hb => Classical.byContradiction fun ne =>
    (disjoint b a ne).1 (hb.symm.trans ha)⟩

theorem exit_at (l : Landing) (i : Nat) (h : i < l.exits.length) :
    (buffer l)[i]? = some ⟨l.exits[i].asset, ⟨l.exits[i].to, base l.exits[i].out⟩⟩ := by
  simp only [buffer, List.append_assoc]
  rw [List.getElem?_append_left (by simpa using h), List.getElem?_map, List.getElem?_eq_getElem h]
  rfl

theorem refund_at (l : Landing) (i : Nat) (h : i < l.deposits.length) :
    let d := l.deposits[i]
    (buffer l)[l.exits.length + i]? =
      some ⟨d.record.asset, stash d.namedRefund (d.record.funded - d.taken)⟩ := by
  unfold buffer
  rw [List.getElem?_append_left (by simp [Nat.add_assoc]; omega),
    List.getElem?_append_left (by simp [Nat.add_assoc]; omega),
    List.getElem?_append_right (by simp [Nat.add_assoc])]
  simp only [List.length_append, List.length_map, Nat.add_sub_cancel_left,
    List.getElem?_map, List.getElem?_eq_getElem h]
  rfl

theorem migration_at (l : Landing) (i : Nat) (h : i < l.migrations.length) :
    let m := l.migrations[i]
    (buffer l)[l.exits.length + l.deposits.length + i]? =
      some ⟨m.asset, ⟨m.successor, base m.out⟩⟩ := by
  unfold buffer
  rw [List.getElem?_append_left (by simp [Nat.add_assoc]; omega),
    List.getElem?_append_right (by simp [Nat.add_assoc])]
  simp only [List.length_append, List.length_map, Nat.add_sub_cancel_left,
    List.getElem?_map, List.getElem?_eq_getElem h]
  rfl

theorem fee_at (l : Landing) :
    (buffer l)[l.exits.length + l.deposits.length + l.migrations.length]? =
      some ⟨.eth, stash (if l.payee = 0 then l.lander else l.payee) (escrow l .eth)⟩ := by
  unfold buffer
  rw [List.getElem?_append_right (by simp [Nat.add_assoc])]
  simp [Nat.add_assoc]

structure Observed where
  entry : Entry
  index : Nat
  result : Outcome

def trace (l : Landing) (o : Nat → Outcome) : List Observed :=
  (buffer l).zipIdx.map fun (e, i) => ⟨e, i, o i⟩

theorem size (l : Landing) (o : Nat → Outcome) :
    (trace l o).length = l.exits.length + l.deposits.length + l.migrations.length + 1 := by
  simp [trace, buffer, Nat.add_assoc]

theorem position (l : Landing) (o : Nat → Outcome) (i : Nat) (h : i < (buffer l).length) :
    (trace l o)[i]'(by simpa [trace] using h) = ⟨(buffer l)[i], i, o i⟩ := by
  simp [trace, List.getElem_zipIdx]

abbrev Row := Payment × Outcome

def row (x : Observed) : Row := (x.entry.payment, x.result)
def keep (a : Coin) (x : Observed) := x.entry.asset == tag a
def pad (a : Coin) : List Row := if a = .eth then [] else [(⟨0, 0⟩, ⟨false, false⟩)]
def project (xs : List Observed) (a : Coin) := (xs.filter (keep a)).map row ++ pad a

private theorem forget (l : Landing) (o : Nat → Outcome) :
    (trace l o).map Observed.entry = buffer l := by
  apply List.ext_getElem
  · simp [trace]
  · intro i hi hj
    rw [List.getElem_map, position l o i hj]

theorem payment_projection (l : Landing) (o : Nat → Outcome) (a : Coin) :
    (project (trace l o) a).map Prod.fst = payments l (tag a) := by
  have eq : (((trace l o).filter (keep a)).map row).map Prod.fst =
      (((buffer l).filter (fun e => e.asset == tag a)).map Entry.payment) := by
    rw [← forget l o, List.filter_map, List.map_map, List.map_map]
    rfl
  unfold project
  rw [List.map_append, eq]
  cases a <;> simp [buffer, List.filter_map, Function.comp_def, payments, exits, deposits,
    migrations, tag, pad, escrow, stash, base]

def slot (r : Row) : Slot := ⟨r.1.to, r.2.dead, r.2.ok, r.1.amount⟩

def reindex (rs : List Row) (i : Nat) : Outcome :=
  (rs[i]?.map Prod.snd).getD ⟨false, false⟩

private theorem attach_rows (rs : List Row) (o : Nat → Outcome) (i : Nat)
    (h : ∀ j, o (i+j) = reindex rs j) :
    attach o i (rs.map Prod.fst) = rs.map slot := by
  induction rs generalizing i with
  | nil => rfl
  | cons r rs ih =>
    have head : o i = r.2 := by simpa [reindex] using h 0
    simp only [List.map_cons, attach, head]
    rw [ih (i+1) (fun j => by
      rw [Nat.add_assoc, Nat.add_comm 1, h]
      simp [reindex])]
    rfl

def outcomes (l : Landing) (o : Nat → Outcome) (a : Coin) :=
  reindex (project (trace l o) a)

theorem slot_projection (l : Landing) (o : Nat → Outcome) (a : Coin) :
    (project (trace l o) a).map slot = slots l (tag a) (outcomes l o a) := by
  unfold slots
  rw [← payment_projection l o a]
  exact (attach_rows _ _ 0 (fun j => by simp [outcomes])).symm

abbrev Accounts := Coin → Books

def applyOne (u : Accounts) (x : Observed) : Accounts :=
  fun a => if keep a x then step (u a) (slot (row x)).push else u a

def execute (u : Accounts) (xs : List Observed) := xs.foldl applyOne u

-- Collect positive successful transfers as they occur, without local numbering.
def transfers (xs : List Observed) (a : Coin) :=
  xs.filterMap fun x =>
    if keep a x then
      if x.entry.payment.amount = 0 then none
      else if !x.result.dead && x.result.ok then some x.entry.payment.amount else none
    else none

private theorem fold_projection (xs : List Observed) (a : Coin) (u : Accounts) :
    execute u xs a = run (u a) (((project xs a).map slot).map Slot.push) := by
  induction xs generalizing u with
  | nil => cases a <;> rfl
  | cons x xs ih =>
    change execute (applyOne u x) xs a = _
    rw [ih]
    cases h : keep a x <;> simp [applyOne, project, List.filter_cons, h, run]

private theorem transfer_projection (xs : List Observed) (a : Coin) :
    transfers xs a = pushed ((project xs a).map slot) := by
  induction xs with
  | nil => cases a <;> rfl
  | cons x xs ih =>
    cases h : keep a x <;>
      simp [transfers, List.filterMap_cons, project, List.filter_cons, h, pushed, slot, row] at *
    · exact ih
    · by_cases z : x.entry.payment.amount = 0 <;> cases hd : x.result.dead <;>
        cases ho : x.result.ok <;> simp [z, hd, ho, ih]

theorem execution (l : Landing) (o : Nat → Outcome) (a : Coin) (u : Accounts) :
    let ps := slots l (tag a) (outcomes l o a)
    execute u (trace l o) a = run (u a) (ps.map Slot.push) ∧
    transfers (trace l o) a = pushed ps := by
  dsimp only
  rw [fold_projection, transfer_projection, slot_projection]
  exact ⟨rfl, rfl⟩

theorem attribution (l : Landing) (o : Nat → Outcome) (a : Coin) (u : Accounts) (r : Recipient) :
    let b := execute u (trace l o) a
    b.paid r + b.credit r = (u a).paid r + (u a).credit r + obligation l (tag a) r := by
  dsimp only
  rw [(execution l o a u).1]
  exact history _ _ _ _ _


end Tacit.GlobalPayouts
