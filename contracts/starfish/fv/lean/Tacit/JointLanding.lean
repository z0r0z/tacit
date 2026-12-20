import Tacit.GlobalPayouts

namespace Tacit.JointLanding
open SettlementFreezeAssets PayoutAttribution CurrencySolvency EntryPoints RecipientPayouts GlobalPayouts

abbrev Migrated := Nat → Nat → Asset → Nat

structure World where
  env : Env
  ledger : Coin → State
  books : Accounts
  balance : Nat → Nat
  pending : Nat → Option Pending
  migrated : Migrated
  cursor : Nat
  fee : Nat → Nat

structure Request where
  batch : Landing
  height : Nat
  guards : Bool
  cap : Coin → Nat
  count : Coin → Nat
  observe : Nat → Outcome

structure Source (w : World) (l : Landing) : Prop where
  keys : l.pending = w.pending
  cursor : l.queueDone = w.cursor
  table : l.fee = w.fee

def canonical (l : Landing) :=
  (tags l).all fun t => [tag .eth, tag .tac, tag .dai, tag .wsteth].contains t

theorem canonical_iff (l : Landing) : canonical l = true ↔ Canonical l := by
  simp [canonical, Canonical]
  constructor
  · intro h t ht
    rcases h t ht with e | e | e | e
    · exact ⟨.eth, e⟩
    · exact ⟨.tac, e⟩
    · exact ⟨.dai, e⟩
    · exact ⟨.wsteth, e⟩
  · intro h t ht
    obtain ⟨a, rfl⟩ := h t ht
    cases a <;> simp

-- Each failure sticks through the remaining speculative writes.
abbrev Bank := Coin → Option State

def touch (b : Bank) (t : Asset) (f : Coin → State → Option State) : Bank :=
  fun a => if t == tag a then (b a).bind (f a) else b a

def depositWith (scale : Nat → Nat) (q : Request) (b : Bank) (d : Deposit q.batch.pending) :=
  touch b d.record.asset fun a s =>
    let n := scale d.record.funded
    let k := scale d.taken
    if n ≤ s.pending ∧ k ≤ n ∧ s.chain + k ≤ scale (q.cap a)
    then some (landRefund s n k) else none

def debitWith (scale : Nat → Nat) (b : Bank) (t : Asset) (n : Nat) :=
  touch b t fun _ s => if scale n ≤ s.chain then some (credit s (scale n)) else none

abbrev deposit := depositWith base
abbrev debit := debitWith base

def start (w : World) (q : Request) : Bank :=
  fun a => if (w.ledger a).frozen = false ∧ q.guards = true then some (w.ledger a) else none

def funded (w : World) (q : Request) :=
  q.batch.deposits.foldl (deposit q) (start w q)

def exited (w : World) (q : Request) :=
  q.batch.exits.foldl (fun b e => debit b e.asset e.out) (funded w q)

def moved (w : World) (q : Request) :=
  q.batch.migrations.foldl (fun b m => debit b m.asset m.out) (exited w q)

def eraseKeys (w : World) (q : Request) :=
  q.batch.deposits.foldl (fun p d k => if k = d.key then none else p k) w.pending

def recordMoves (w : World) (q : Request) :=
  q.batch.migrations.foldl (fun f m h r t =>
    f h r t + if h = q.height ∧ r = m.successor ∧ t = m.asset then m.out else 0) w.migrated

structure Draft where
  bank : Bank
  pending : Nat → Option Pending
  migrated : Migrated

def tentative (w : World) (q : Request) : Draft :=
  ⟨moved w q, eraseKeys w q, recordMoves w q⟩

def pools (w : World) (q : Request) : Bank :=
  fun a => ((tentative w q).bank a).bind fun s => if s.chain = base (q.count a) then some s else none

def charge (b : Bank) (n : Nat) :=
  touch b .eth fun _ s => if n ≤ s.escrow then some (escrowPay s n) else none

def settled (w : World) (q : Request) :=
  (ForcedQueue.takenFees (fun i => base (w.fee i)) w.cursor q.batch.skip q.batch.done).foldl
    charge (pools w q)

def projected (w : World) (q : Request) (a : Coin) :=
  let l := q.batch
  landPaidCall (w.ledger a) (base (q.cap a)) (base (q.count a)) (inputs l (tag a))
    (outputs l (tag a)) (totals l (tag a)) (fees l (tag a)) q.guards

private theorem branch {p : Prop} [Decidable p] (v : State) (f : State → Option State) :
    (if p then some v else none).bind f = if p then f v else none := by split <;> rfl

private theorem deposits_phase (scale : Nat → Nat) (q : Request) (a : Coin) (b : Bank)
    (ds : List (Deposit q.batch.pending)) :
    ds.foldl (depositWith scale q) b a = (b a).bind fun s =>
      landInputs (scale (q.cap a)) s ((ds.filter (·.record.asset == tag a)).map
        fun d => ⟨scale d.record.funded, scale d.taken⟩) := by
  induction ds generalizing b with
  | nil => simp [landInputs, creditMany]
  | cons d ds ih =>
    rw [List.foldl_cons, ih]
    cases h : b a <;> cases e : (d.record.asset == tag a) <;>
      simp only [depositWith, touch, h, List.filter_cons, e, Bool.false_eq_true,
        ↓reduceIte, List.map_cons, Option.some_bind, Option.none_bind, landInputs, branch]

private theorem debit_phase (scale : Nat → Nat) {α : Type} (t : α → Asset) (n : α → Nat)
    (a : Coin) (b : Bank) (xs : List α) :
    xs.foldl (fun z x => debitWith scale z (t x) (n x)) b a = (b a).bind fun s =>
      creditMany s ((xs.filter (fun x => t x == tag a)).map fun x => scale (n x)) := by
  induction xs generalizing b with
  | nil => simp [landInputs, creditMany]
  | cons x xs ih =>
    rw [List.foldl_cons, ih]
    cases h : b a <;> cases e : (t x == tag a) <;>
      simp only [debitWith, touch, h, List.filter_cons, e, Bool.false_eq_true,
        ↓reduceIte, List.map_cons, Option.some_bind, Option.none_bind, creditMany, branch]

theorem pool_phase (w : World) (q : Request) (a : Coin) :
    pools w q a = landCall (w.ledger a) (base (q.cap a)) (base (q.count a))
      (inputs q.batch (tag a)) (outputs q.batch (tag a)) (totals q.batch (tag a)) q.guards := by
  unfold pools tentative
  dsimp only
  unfold moved exited funded
  rw [debit_phase base Migration.asset Migration.out, debit_phase base Exit.asset Exit.out, deposits_phase base]
  unfold start landCall
  split <;> simp only [Option.bind_assoc, Option.some_bind, Option.none_bind] <;> rfl

private theorem fee_phase (a : Coin) (b : Bank) (xs : List Nat) :
    xs.foldl charge b a = (b a).bind fun s => pushMany s (if tag a = .eth then xs else []) := by
  induction xs generalizing b with
  | nil => rw [List.foldl_nil]; cases b a <;> simp [pushMany]
  | cons x xs ih =>
    rw [List.foldl_cons, ih]
    cases h : b a <;> by_cases e : tag a = .eth <;>
      simp [charge, touch, h, e, Ne.symm, pushMany, eq_comm (a := Asset.eth)] <;> split <;> simp

theorem projection {w : World} {q : Request} (src : Source w q.batch) (a : Coin) :
    settled w q a = projected w q a := by
  unfold settled projected landPaidCall fees
  rw [fee_phase, pool_phase, ← src.cursor, ← src.table]
  rfl

def coins := [Coin.eth, .tac, .dai, .wsteth]

def sent (q : Request) := transfers (trace q.batch q.observe)

def physical (w : World) (q : Request) (k : Nat) :=
  match coins.find? (fun a => address w.env a == k) with
  | none => w.balance k
  | some a => w.balance k - (sent q a).sum

def publish (w : World) (q : Request) (b : Bank) : World :=
  { w with
    pending := (tentative w q).pending
    migrated := (tentative w q).migrated
    cursor := q.batch.done
    books := execute w.books (trace q.batch q.observe)
    balance := physical w q
    ledger := fun a =>
      (sent q a).foldl withdraw ((b a).getD (w.ledger a)) }

def attempt (w : World) (q : Request) : Option World :=
  if canonical q.batch && q.guards then
    let b := settled w q
    if coins.all (fun a => (b a).isSome) then some (publish w q b) else none
  else none

def commit (w : World) (q : Request) : World × List Observed :=
  match attempt w q with
  | none => (w, [])
  | some v => (v, trace q.batch q.observe)

variable {w v : World} {q : Request}

theorem success (src : Source w q.batch) :
    (attempt w q).isSome = true ↔ (Canonical q.batch ∧ q.guards = true) ∧ ∀ a, ∃ t, projected w q a = some t := by
  have all : ∀ a, a ∈ coins := by intro a; cases a <;> simp [coins]
  simp [attempt, canonical_iff, List.all_eq_true, all, projection src, Option.isSome_iff_exists]

theorem reject (src : Source w q.batch)
    (bad : ¬ Canonical q.batch ∨ q.guards = false ∨ ∃ a, projected w q a = none) :
    attempt w q = none ∧ commit w q = (w, []) := by
  have no : attempt w q = none := by
    apply Classical.byContradiction; intro h
    obtain ⟨can, ok⟩ := (success src).mp (Option.isSome_iff_ne_none.mpr h)
    rcases bad with fail | guard | ⟨a, fail⟩
    · exact fail can.1
    · simp [guard] at can
    · obtain ⟨_, eq⟩ := ok a
      simp [fail] at eq
  exact ⟨no, by simp [commit, no]⟩

theorem writes (ok : attempt w q = some v) :
    v = publish w q (settled w q) ∧ commit w q = (v, trace q.batch q.observe) := by
  refine ⟨?_, by simp [commit, ok]⟩
  unfold attempt at ok
  split at ok
  · dsimp only at ok; split at ok <;> simp_all
  · contradiction

theorem shared (ok : attempt w q = some v) :
    v.cursor = q.batch.done ∧ v.fee = w.fee ∧ v.env = w.env ∧
    (∀ k, v.pending k = if k ∈ q.batch.deposits.map Deposit.key then none else w.pending k) ∧
    ∀ h r t, v.migrated h r t = w.migrated h r t +
      (q.batch.migrations.map fun m =>
        if h = q.height ∧ r = m.successor ∧ t = m.asset then m.out else 0).sum := by
  rw [(writes ok).1]
  refine ⟨rfl, rfl, rfl, ?_, ?_⟩
  · intro k
    simp only [publish, tentative, eraseKeys]
    generalize w.pending = p
    induction q.batch.deposits generalizing p with
    | nil => simp
    | cons d ds ih =>
      rw [List.foldl_cons, ih]
      by_cases e : k = d.key <;> simp [e]
  · intro h r t
    simp only [publish, tentative, recordMoves]
    generalize w.migrated = f
    induction q.batch.migrations generalizing f with
    | nil => simp
    | cons m ms ih => rw [List.foldl_cons, ih]; simp [Nat.add_assoc]

theorem inactive (ok : attempt w q = some v) (k : Nat)
    (miss : ∀ a, address w.env a ≠ k) : v.balance k = w.balance k := by
  rw [(writes ok).1]
  have e : (fun a => address w.env a == k) = fun _ => false := by funext a; simp [miss]
  simp [publish, physical, e, coins]

theorem legacy_fixed (ok : attempt w q = some v) (valid : Valid w.env)
    (sw : w.env.switched = true) : v.balance w.env.original = w.balance w.env.original := by
  apply inactive ok
  simp [Valid] at valid
  intro a
  cases a <;> simp [address, tokens, sw] <;> omega

theorem active (ok : attempt w q = some v) (valid : Valid w.env) (a : Coin) :
    v.balance (address w.env a) = w.balance (address w.env a) - (sent q a).sum := by
  rw [(writes ok).1]
  have eq : ∀ i, address w.env i = address w.env a ↔ i = a := by
    intro i
    exact ⟨fun h => Classical.byContradiction fun ne => separate valid i a ne h, by intro h; rw [h]⟩
  have e : (fun i => address w.env i == address w.env a) = fun i => decide (i = a) := by
    funext i; apply Bool.eq_iff_iff.mpr; simp [eq]
  simp only [publish, physical, e]
  cases a <;> rfl


structure Ready (w : World) (q : Request) (a : Coin) (before : Nat)
    (roster : List Recipient) : Prop where
  valid : Valid w.env
  token : (w.ledger a).token = address w.env a
  cash : activeCash (w.ledger a) = w.balance (address w.env a)
  zero : EscrowOK a (w.ledger a)
  solvent : Solvent (w.ledger a)
  agree : Agrees (w.ledger a) (w.books a)
  pending : (w.ledger a).pending = base before
  unique : roster.Nodup
  inside : ∀ p ∈ slots q.batch (tag a) (outcomes q.batch q.observe a), p.to ∈ roster
  complete : ∀ r, r ∉ roster → (w.books a).credit r = 0
  total : (w.books a).total = RecipientPayouts.sumAt (w.books a).credit roster

private theorem withdrawals {s t : State} (xs : List Nat) (h : pushPayouts s xs = some t) :
    xs.foldl withdraw s = t ∧ xs.sum ≤ activeCash s := by
  induction xs generalizing s with
  | nil => simp [pushPayouts] at h; simp [h]
  | cons n ns ih =>
    rw [pushPayouts] at h
    split at h
    · rename_i hn
      obtain ⟨eq, le⟩ := ih h
      refine ⟨eq, ?_⟩
      have cash : activeCash (withdraw s n) = activeCash s - n := by
        simp [activeCash, withdraw, put]
      rw [cash] at le
      rw [List.sum_cons]
      omega
    · contradiction

def pushedCall (w : World) (q : Request) (a : Coin) :=
  let l := q.batch
  landPushedCall (w.ledger a) (base (q.cap a)) (base (q.count a)) (inputs l (tag a))
    (outputs l (tag a)) (totals l (tag a)) (fees l (tag a)) (sent q a) q.guards

theorem settlement (src : Source w q.batch) (ok : attempt w q = some v)
    (a : Coin) {before : Nat} {rs : List Recipient} (ready : Ready w q a before rs) :
    pushedCall w q a = some (v.ledger a) ∧
    Solvent (v.ledger a) ∧ Agrees (v.ledger a) (v.books a) ∧
    (v.ledger a).token = address w.env a ∧
    activeCash (v.ledger a) = v.balance (address w.env a) ∧
    (sent q a).sum + v.balance (address w.env a) = w.balance (address w.env a) ∧
    (v.ledger a).chain = ContractRefinement.unit * q.count a ∧
    (v.ledger a).pending = base (remaining a q.batch before) ∧
    (v.ledger a).escrow = (w.ledger a).escrow - (fees q.batch (tag a)).sum ∧
    EscrowOK a (v.ledger a) ∧
    ExodusConservation.sumAt (v.books a).credit rs = (v.ledger a).owed ∧
    (∀ r, r ∉ rs → (v.books a).credit r = 0) ∧
    (∀ r, (w.books a).credit r ≤ (v.books a).credit r) ∧
    ∀ r, (v.books a).paid r + (v.books a).credit r =
      (w.books a).paid r + (w.books a).credit r + obligation q.batch (tag a) r := by
  obtain ⟨can, calls⟩ := (success src).mp (by rw [ok]; rfl)
  obtain ⟨t, ht⟩ := calls a
  let k := address w.env a
  let isolated := fun j => if j = k then w.balance j - (sent q a).sum else w.balance j
  obtain ⟨books, amounts⟩ := execution q.batch q.observe a w.books
  have exactOne : Exact w.balance isolated k (slots q.batch (tag a) (outcomes q.batch q.observe a)) :=
    ⟨by simp [isolated, sent, amounts], fun j ne => if_neg ne⟩
  unfold projected at ht
  dsimp only at ht
  obtain ⟨_, _, _, debt, outside, u, hu, tok, cash, _, _, fee, zero, sol, agree,
      chain, pend, total, _⟩ :=
    landing_capture a w.env w.balance isolated q.batch (outcomes q.batch q.observe a)
      w.books rs before 0 0 ready.valid can.1 ready.token ready.cash exactOne ready.zero
      ready.solvent ready.agree ready.pending ready.unique ready.inside ready.complete ready.total ht
  rw [identity] at tok
  have pushedEq : pushedCall w q a = some u := by
    unfold pushedCall sent
    rw [amounts]
    exact hu
  have hp : pushPayouts t (sent q a) = some u := by
    simpa only [pushedCall, landPushedCall, ht, Option.bind_eq_bind, Option.some_bind] using pushedEq
  obtain ⟨fold, bound⟩ := withdrawals _ hp
  rw [(landing_budget ht).1, ready.cash] at bound
  have ledger : v.ledger a = u := by
    rw [(writes ok).1]
    simp only [publish, projection src, projected, ht, Option.getD_some, fold]
  have book : v.books a = execute w.books (trace q.batch q.observe) a := by rw [(writes ok).1]; rfl
  have attr := attribution q.batch q.observe a w.books
  rw [ledger, book, books, active ok ready.valid]
  rw [books] at attr
  exact ⟨pushedEq, sol, agree, (Option.some.inj tok).symm, by simpa [isolated, k] using cash,
    Nat.add_sub_of_le bound, chain, pend, fee, zero, total, outside, debt, attr⟩

theorem consumed (src : Source w q.batch) (ok : attempt w q = some v)
    (d : Deposit q.batch.pending) (mem : d ∈ q.batch.deposits) :
    w.pending d.key = some d.record ∧ v.pending d.key = none := by
  rw [← src.keys, (shared ok).2.2.2.1, if_pos (List.mem_map.mpr ⟨d, mem, rfl⟩)]
  exact ⟨d.found, rfl⟩

end Tacit.JointLanding
