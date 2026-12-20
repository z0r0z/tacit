import Tacit.SettlementFreeze
import Tacit.ContractDelta
import Tacit.GovernanceHelpers

namespace Tacit.SettlementFreezeAssets
open CurrencySolvency EntryPoints RecipientPayouts PayoutAttribution

inductive Coin where
  | eth | tac | dai | wsteth
  deriving DecidableEq

def index : Coin → Nat
  | .eth => 0
  | .tac => 1
  | .dai => 2
  | .wsteth => 3

def assetId (a : Coin) := index a + 1

def tag : Coin → Asset
  | .eth => .eth
  | a => .token (assetId a)

def decode : Asset → Option Coin
  | .eth => some .eth
  | .token 2 => some .tac
  | .token 3 => some .dai
  | .token 4 => some .wsteth
  | _ => none

def units : Coin → Nat
  | .eth | .wsteth => 100000
  | _ => 100000000

theorem encoding (a : Coin) :
    decode (tag a) = some a ∧ index a < 4 ∧ assetId a - 1 = index a ∧
    Conformance.virtual (index a) = units a ∧ ContractRefinement.unit = 10^10 := by
  cases a <;> decide

theorem disjoint (a b : Coin) (h : a ≠ b) :
    tag a ≠ tag b ∧ assetId a ≠ assetId b ∧ index a ≠ index b := by
  cases a <;> cases b <;> revert h <;> decide

-- Includes every consumed pending record, even exact-cost deposits.
def tags (l : Landing) :=
  l.exits.map Exit.asset ++ l.deposits.map (·.record.asset) ++ l.migrations.map Migration.asset

def Canonical (l : Landing) := ∀ t ∈ tags l, ∃ a, t = tag a

theorem coverage {l : Landing} (h : Canonical l) {t : Asset} (ht : t ∈ tags l) :
    ∃ a, decode t = some a ∧ ∀ b, t = tag b ↔ b = a := by
  obtain ⟨a, rfl⟩ := h t ht
  refine ⟨a, (encoding a).1, fun b => ⟨fun e => ?_, fun e => e ▸ rfl⟩⟩
  exact Option.some.inj ((encoding b).1.symm.trans ((congrArg decode e.symm).trans (encoding a).1))

-- Optional pricing link. Landing itself authenticates neither shares nor pre-block words.
theorem priced {l : Landing} (a : Coin) (p : Block.Pool) (shares : Nat)
    (d : Deposit l.pending) (member : d ∈ deposits l (tag a))
    (cost : Conformance.cost p (index a) shares = some d.taken) :
    (⟨base d.record.funded, base (ContractDelta.sourceCost p (index a) shares)⟩ : LandInput)
      ∈ inputs l (tag a) := by
  rw [ContractDelta.rust_cost_agrees_with_source _ _ _ _ cost]
  exact List.mem_map.mpr ⟨d, member, rfl⟩

structure Env where
  original : Nat
  replacement : Nat
  dai : Nat
  wsteth : Nat
  switched : Bool

def Valid (e : Env) := [0, e.original, e.replacement, e.dai, e.wsteth].Nodup

def tokens (e : Env) : GovernanceHelpers.Tokens :=
  ⟨if e.switched then e.replacement else e.original, e.dai, e.wsteth⟩

def address (e : Env) : Coin → Nat
  | .eth => 0
  | .tac => (tokens e).tacToken
  | .dai => e.dai
  | .wsteth => e.wsteth

theorem identity (e : Env) (a : Coin) :
    GovernanceHelpers.tokenOf (tokens e) (assetId a) = some (address e a) := by
  cases a <;> rfl

theorem separate {e : Env} (valid : Valid e) (a b : Coin) (ne : a ≠ b) :
    address e a ≠ address e b := by
  simp [Valid] at valid
  cases sw : e.switched <;> cases a <;> cases b <;> simp_all [address, tokens] <;> omega

theorem legacy {e : Env} (valid : Valid e) (sw : e.switched = true) :
    e.original ≠ address e .tac := by
  simp [Valid] at valid
  simp [address, tokens, sw, valid]

theorem tokenFees (l : Landing) (a : Coin) (h : a ≠ .eth) :
    fees l (tag a) = [] ∧ escrow l (tag a) = 0 := by
  simp [fees, escrow, show tag a ≠ .eth from (disjoint _ _ h).1]

variable {s t : State} {cap counted : Nat} {guards : Bool}

def remaining (a : Coin) := SettlementFreeze.pendingAfter (tag a)

open ExodusConservation (capture initial frozenLedger Matches Ledger)

private theorem outside (u : Books) (ps : List Slot) (r : Nat)
    (miss : ∀ p ∈ ps, r ≠ p.to) :
    (run u (ps.map Slot.push)).credit r = u.credit r := by
  induction ps generalizing u with
  | nil => rfl
  | cons p ps ih =>
    rw [List.map_cons, run, ih _ (fun q h => miss q (List.mem_cons_of_mem _ h))]
    exact (other_recipient u p.push r (miss p (by simp))).1

def update (book : Coin → Books) (a : Coin) (b : Books) (i : Coin) :=
  if i = a then b else book i

def EscrowOK (a : Coin) (s : State) := a ≠ .eth → s.escrow = 0

/-- Two observations of one projected call. Exact transfer effects are premises. -/
def Exact (pre post : Nat → Nat) (k : Nat) (ps : List Slot) :=
  post k = pre k - (pushed ps).sum ∧ ∀ j, j ≠ k → post j = pre j

/-- All ledger quantities in base units. Cap, counted, pending input, reported and
shares are source words. The same environment applies through capture. -/
theorem landing_capture (a : Coin) (e : Env) (pre post : Nat → Nat)
    (l : Landing) (o : Nat → Outcome) (book : Coin → Books)
    (rs : List Recipient) (before reported shares : Nat)
    (valid : Valid e) (canonical : Canonical l)
    (token : s.token = address e a) (cash : activeCash s = pre (address e a))
    (effects : Exact pre post (address e a) (slots l (tag a) o))
    (zero : EscrowOK a s)
    (sol : Solvent s) (start : Agrees s (book a)) (pending : s.pending = base before)
    (unique : rs.Nodup) (inside : ∀ p ∈ slots l (tag a) o, p.to ∈ rs)
    (complete : ∀ r, r ∉ rs → (book a).credit r = 0)
    (total : (book a).total = RecipientPayouts.sumAt (book a).credit rs)
    (h : landPaidCall s (base cap) (base counted) (inputs l (tag a)) (outputs l (tag a))
      (totals l (tag a)) (fees l (tag a)) guards = some t) :
    let ps := slots l (tag a) o
    let u := book a
    let b := run u (ps.map Slot.push)
    let next := update book a b
    (∀ z ∈ tags l, ∃ i, decode z = some i ∧ ∀ j, z = tag j ↔ j = i) ∧
    (∀ i, i ≠ a → next i = book i ∧ post (address e i) = pre (address e i)) ∧
    (∀ r, (next a).paid r + (next a).credit r = u.paid r + u.credit r + obligation l (tag a) r) ∧
    (∀ r, u.credit r ≤ b.credit r) ∧ (∀ r, r ∉ rs → b.credit r = 0) ∧
    ∃ v, landPushedCall s (base cap) (base counted) (inputs l (tag a)) (outputs l (tag a))
        (totals l (tag a)) (fees l (tag a)) (pushed ps) guards = some v ∧
      GovernanceHelpers.tokenOf (tokens e) (assetId a) = some v.token ∧
      activeCash v = post (address e a) ∧
      (∀ k, k ≠ address e a → v.books k = s.books k) ∧
      (e.switched = true → a = .tac → v.books e.original = s.books e.original ∧
        post e.original = pre e.original) ∧
      v.escrow = s.escrow - (fees l (tag a)).sum ∧ EscrowOK a v ∧
      Solvent v ∧ Agrees v b ∧ v.chain = ContractRefinement.unit * counted ∧
      v.pending = base (remaining a l before) ∧ ExodusConservation.sumAt b.credit rs = v.owed ∧
      v.pending + v.escrow + v.owed ≤ activeCash v ∧
      let p := capture v reported shares (units a) counted (remaining a l before) rs
      let f := initial p (activeCash v) v.pending v.escrow v.owed b.credit
      let x := frozenLedger p v
      x.ledger.chain = min (base reported) v.chain ∧ Matches p f x ∧ Ledger p f ∧
      ExodusConservation.Balanced p f (activeCash v - (v.pending + v.escrow + v.owed + p.held)) := by
  let u := book a
  obtain ⟨attr, v, hv, fee, tok, frame, debit, rest⟩ :=
    SettlementFreeze.project (tag a) l o u rs before reported shares (units a)
      sol start pending unique inside total h
  have unchanged : ∀ k, k ≠ address e a → v.books k = s.books k :=
    fun k ne => frame k (by rwa [token])
  refine ⟨fun _ hz => coverage canonical hz,
    fun i ne => ⟨if_neg ne, effects.2 _ (separate valid i a ne)⟩,
    by simpa only [update, ↓reduceIte] using attr,
    pushes_preserve_old_credit _ _, fun r miss => ?_,
    v, hv, by rw [tok, token, identity], by rw [debit, cash, effects.1], unchanged, ?_,
    fee, ?_, rest⟩
  · exact (outside _ _ r (fun p hp eq => miss (eq.symm ▸ inside p hp))).trans (complete r miss)
  · intro sw ha
    have ne : e.original ≠ address e a := ha.symm ▸ legacy valid sw
    exact ⟨unchanged _ ne, effects.2 _ ne⟩
  · intro ne
    rw [fee, (tokenFees l a ne).1, zero ne]
    rfl

end Tacit.SettlementFreezeAssets
