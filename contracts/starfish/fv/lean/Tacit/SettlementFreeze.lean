import Tacit.PayoutAttribution
import Tacit.ExodusConservation

namespace Tacit.SettlementFreeze
open CurrencySolvency EntryPoints RecipientPayouts PayoutAttribution

theorem sumAt_eq (f : Nat → Nat) (rs : List Nat) :
    ExodusConservation.sumAt f rs = RecipientPayouts.sumAt f rs := by
  induction rs with
  | nil => rfl
  | cons r rs ih => simp only [ExodusConservation.sumAt, RecipientPayouts.sumAt, ih]

private def Frame (s t : State) :=
  t.token = s.token ∧ ∀ k, k ≠ s.token → t.books k = s.books k

variable {s t : State} {cap counted : Nat} {guards : Bool}
private theorem consume (ds : List LandInput) (h : landInputs cap s ds = some t) :
    t.pending = s.pending - (ds.map LandInput.funded).sum ∧ t.escrow = s.escrow ∧
    t.token = s.token ∧ t.books = s.books := by
  induction ds generalizing s with
  | nil => simp [landInputs] at h; subst t; simp
  | cons d ds ih =>
    rw [landInputs] at h
    split at h
    · simpa [landRefund, Nat.sub_sub] using ih h
    · contradiction

private theorem credits (ns : List Nat) (h : creditMany s ns = some t) :
    t.pending = s.pending ∧ t.escrow = s.escrow ∧
    t.token = s.token ∧ t.books = s.books := by
  induction ns generalizing s with
  | nil => simp [creditMany] at h; subst t; exact ⟨rfl, rfl, rfl, rfl⟩
  | cons n ns ih =>
    rw [creditMany] at h
    split at h
    · exact ih (s := credit s n) h
    · contradiction

private theorem fee_step (ns : List Nat) (h : pushMany s ns = some t) :
    t.chain = s.chain ∧ t.pending = s.pending ∧ t.escrow = s.escrow - ns.sum ∧
    t.token = s.token ∧ t.books = s.books := by
  induction ns generalizing s with
  | nil => simp [pushMany] at h; subst t; simp
  | cons n ns ih =>
    rw [pushMany] at h
    split at h
    · simpa [escrowPay, Nat.sub_sub] using ih h
    · contradiction

private theorem payouts (ns : List Nat) (h : pushPayouts s ns = some t) :
    t.chain = s.chain ∧ t.pending = s.pending ∧ t.escrow = s.escrow ∧ Frame s t ∧ activeCash t = activeCash s - ns.sum := by
  induction ns generalizing s with
  | nil => simp [pushPayouts] at h; subst t; simp [Frame]
  | cons n ns ih =>
    rw [pushPayouts] at h
    split at h
    · obtain ⟨c, p, f, ⟨tok, same⟩, cash⟩ := ih (s := withdraw s n) h
      refine ⟨c, p, f, ⟨tok, fun k ne => (same k ne).trans ?_⟩, ?_⟩
      simp [withdraw, put, ne]
      simpa [withdraw, activeCash, put, Nat.sub_sub] using cash
    · contradiction

def pendingAfter (a : Asset) (l : Landing) (before : Nat) :=
  before - ((deposits l a).map fun d => d.record.funded).sum

private theorem scaled (a : Asset) (l : Landing) (before : Nat) (start : s.pending = base before)
    (h : landPaidCall s cap (base counted) (inputs l a) (outputs l a)
      (totals l a) (fees l a) guards = some t) :
    t.chain = ContractRefinement.unit * counted ∧ t.pending = base (pendingAfter a l before) ∧
    t.escrow = s.escrow - (fees l a).sum ∧
    t.token = s.token ∧ t.books = s.books := by
  obtain ⟨m, hm, hf⟩ := Option.bind_eq_some.mp h
  obtain ⟨hc, hp, fee, tok, same⟩ := fee_step _ hf
  refine ⟨hc.trans ((landCall_refines (original := 0) (replacement := 1) hm).2.1.trans
    (Nat.mul_comm _ _)), ?_⟩
  unfold landCall at hm
  split at hm
  · obtain ⟨d, hd, hx⟩ := Option.bind_eq_some.mp hm
    obtain ⟨x, hx, hy⟩ := Option.bind_eq_some.mp hx
    obtain ⟨y, hy, last⟩ := Option.bind_eq_some.mp hy
    split at last
    · cases last
      obtain ⟨pd, ed, td, bd⟩ := consume _ hd
      obtain ⟨px, ex, tx, bx⟩ := credits _ hx
      obtain ⟨py, ey, ty, byy⟩ := credits _ hy
      refine ⟨?_, by rw [fee, ey, ex, ed], by rw [tok, ty, tx, td], by rw [same, byy, bx, bd]⟩
      rw [hp, py, px, pd, start]
      simp only [pendingAfter, inputs, List.map_map, Function.comp_def, base,
        Nat.mul_sub_right_distrib]
      congr 1
      induction deposits l a with
      | nil => simp
      | cons a as ih => simp only [List.map_cons, List.sum_cons, Nat.add_mul, ih]
    · contradiction
  · contradiction

open ExodusConservation (capture initial frozenLedger Matches Ledger)

theorem project (a : Asset) (l : Landing) (o : Nat → Outcome) (u : Books)
    (rs : List Recipient) (before reported shares virtualUnits : Nat)
    (sol : Solvent s) (start : Agrees s u) (pending : s.pending = base before)
    (unique : rs.Nodup) (inside : ∀ p ∈ slots l a o, p.to ∈ rs)
    (total : u.total = RecipientPayouts.sumAt u.credit rs)
    (h : landPaidCall s cap (base counted) (inputs l a) (outputs l a)
      (totals l a) (fees l a) guards = some t) :
    let ps := slots l a o
    let b := run u (ps.map Slot.push)
    (∀ r, b.paid r + b.credit r = u.paid r + u.credit r + obligation l a r) ∧
    ∃ v, landPushedCall s cap (base counted) (inputs l a) (outputs l a)
        (totals l a) (fees l a) (pushed ps) guards = some v ∧
      v.escrow = s.escrow - (fees l a).sum ∧ v.token = s.token ∧
      (∀ k, k ≠ s.token → v.books k = s.books k) ∧
      activeCash v = activeCash s - (pushed ps).sum ∧
      Solvent v ∧ Agrees v b ∧ v.chain = ContractRefinement.unit * counted ∧
      v.pending = base (pendingAfter a l before) ∧ ExodusConservation.sumAt b.credit rs = v.owed ∧
      v.pending + v.escrow + v.owed ≤ activeCash v ∧
      let p := capture v reported shares virtualUnits counted (pendingAfter a l before) rs
      let f := initial p (activeCash v) v.pending v.escrow v.owed b.credit
      let x := frozenLedger p v
      x.ledger.chain = min (base reported) v.chain ∧ Matches p f x ∧ Ledger p f ∧
      ExodusConservation.Balanced p f (activeCash v - (v.pending + v.escrow + v.owed + p.held)) := by
  obtain ⟨_, attr, v, hv, solvent, agree⟩ := landing l a o h sol u start
  have backed := (roster_landing h sol _ (ordered_amounts l a o) u start rs unique inside total).1
  have books := (sumAt_eq _ rs).trans (backed.1.symm.trans agree.2.symm)
  have funds : v.pending + v.escrow + v.owed ≤ activeCash v := by
    unfold Solvent liabilities at solvent
    omega
  have push : pushPayouts t (pushed (slots l a o)) = some v := by
    simpa [landPushedCall, h] using hv
  obtain ⟨chain, pend, fee, tok, same⟩ := scaled a l before pending h
  obtain ⟨vc, vp, ve, ⟨vt, frame⟩, debit⟩ := payouts _ push
  refine ⟨attr, v, hv, ve.trans fee, vt.trans tok,
    fun k ne => by rw [frame k (by rwa [tok]), same],
    by simpa only [activeCash, tok, same] using debit, solvent, agree, vc.trans chain, vp.trans pend, books, funds, ?_⟩
  simpa only [base, Nat.mul_comm reported] using
    ExodusConservation.capture_start v reported shares virtualUnits counted (pendingAfter a l before)
      rs _ (vc.trans chain) (vp.trans pend) unique books funds

def remaining := pendingAfter .eth

/-- A successful ETH landing supplies all financial premises for immediate capture. -/
theorem landing_capture (l : Landing) (o : Nat → Outcome) (u : Books)
    (rs : List Recipient) (before reported shares virtualUnits : Nat)
    (sol : Solvent s) (start : Agrees s u) (pending : s.pending = base before)
    (unique : rs.Nodup) (inside : ∀ p ∈ slots l .eth o, p.to ∈ rs)
    (total : u.total = RecipientPayouts.sumAt u.credit rs)
    (h : landPaidCall s cap (base counted) (inputs l .eth) (outputs l .eth)
      (totals l .eth) (fees l .eth) guards = some t) :
    let ps := slots l .eth o
    let b := run u (ps.map Slot.push)
    (∀ r, b.paid r + b.credit r = u.paid r + u.credit r + obligation l .eth r) ∧
    ∃ v, landPushedCall s cap (base counted) (inputs l .eth) (outputs l .eth)
        (totals l .eth) (fees l .eth) (pushed ps) guards = some v ∧
      Solvent v ∧ Agrees v b ∧ v.chain = ContractRefinement.unit * counted ∧
      v.pending = base (remaining l before) ∧ ExodusConservation.sumAt b.credit rs = v.owed ∧
      v.pending + v.escrow + v.owed ≤ activeCash v ∧
      let p := capture v reported shares virtualUnits counted (remaining l before) rs
      let f := initial p (activeCash v) v.pending v.escrow v.owed b.credit
      let x := frozenLedger p v
      x.ledger.chain = min (base reported) v.chain ∧ Matches p f x ∧ Ledger p f ∧
      ExodusConservation.Balanced p f (activeCash v - (v.pending + v.escrow + v.owed + p.held)) := by
  obtain ⟨attr, v, hv, _, _, _, _, rest⟩ :=
    project .eth l o u rs before reported shares virtualUnits sol start pending unique inside total h
  exact ⟨attr, v, hv, rest⟩

end Tacit.SettlementFreeze
