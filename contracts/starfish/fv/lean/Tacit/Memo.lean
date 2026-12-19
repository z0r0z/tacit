import Std

/-!
# Hybrid memo: encoding, adaptive oracle coupling, and an either-component bound

Hand-written model of wallet/src/memo.rs:63-65,82-87,102-109 at the pinned
Tacit commit. No SHA-256, ML-KEM, elliptic-curve, or quantum security theorem
is asserted here. The counting experiment is uniform over a finite list of
random tapes; arbitrary rational finite distributions can be represented by
repeated tapes. `either_component_bound` exposes the component-query bound
explicitly. Instantiating that bound and the ROM experiment is a separate
cryptographic obligation, recorded in AXIOMS.md.
-/

namespace Tacit.Memo

structure Bytes (n : Nat) where
  data : List UInt8
  size : data.length = n
  deriving DecidableEq

structure Input where
  kem : Bytes 32
  ecdh : Bytes 33
  epk : Bytes 33
  scan : Bytes 33
  ct : Bytes 1088
  deriving DecidableEq

def domain : List UInt8 := "tacit-v2-shared-secret".toUTF8.data.toList

def encode (x : Input) : List UInt8 :=
  domain ++ (x.kem.data ++ (x.ecdh.data ++ (x.epk.data ++
    (x.scan.data ++ x.ct.data))))

theorem domain_length : domain.length = 22 := by decide

theorem encoded_length (x : Input) : (encode x).length = 1241 := by
  simp [encode, List.length_append, domain_length, x.kem.size,
    x.ecdh.size, x.epk.size, x.scan.size, x.ct.size]

theorem bytes_ext {n : Nat} {x y : Bytes n} (h : x.data = y.data) : x = y := by
  cases x
  cases y
  cases h
  rfl

theorem encode_injective {x y : Input} (h : encode x = encode y) : x = y := by
  have h0 := List.append_inj_right h (rfl : domain.length = domain.length)
  have h1 := List.append_inj h0 (x.kem.size.trans y.kem.size.symm)
  have h2 := List.append_inj h1.2 (x.ecdh.size.trans y.ecdh.size.symm)
  have h3 := List.append_inj h2.2 (x.epk.size.trans y.epk.size.symm)
  have h4 := List.append_inj h3.2 (x.scan.size.trans y.scan.size.symm)
  have hk := bytes_ext h1.1
  have he := bytes_ext h2.1
  have hp := bytes_ext h3.1
  have hs := bytes_ext h4.1
  have hc := bytes_ext h4.2
  cases x
  cases y
  simp_all

/-- A terminating classical adversary; each next query may depend on the last answer. -/
inductive OracleProgram (I O R : Type) where
  | done (result : R)
  | query (input : I) (next : O → OracleProgram I O R)

def eval {I O R : Type} (oracle : I → O) : OracleProgram I O R → R
  | .done r => r
  | .query x next => eval oracle (next (oracle x))

def queries {I O R : Type} (oracle : I → O) : OracleProgram I O R → List I
  | .done _ => []
  | .query x next => x :: queries oracle (next (oracle x))

def patch {I O : Type} [DecidableEq I] (oracle : I → O) (target : I)
    (fresh : O) : I → O := fun x => if x = target then fresh else oracle x

/-- Reprogramming an unqueried point cannot change even an adaptive classical run. -/
theorem eval_patch_of_not_queried {I O R : Type} [DecidableEq I]
    (p : OracleProgram I O R) (oracle : I → O) (target : I) (fresh : O)
    (h : target ∉ queries oracle p) :
    eval (patch oracle target fresh) p = eval oracle p := by
  induction p with
  | done r => rfl
  | query x next ih =>
    have hx : x ≠ target := by
      intro heq
      apply h
      simp [queries, heq]
    have ht : target ∉ queries oracle (next (oracle x)) := by
      intro hm
      apply h
      simp [queries, hm]
    simpa only [eval, patch, if_neg hx] using ih (oracle x) ht

def count {α : Type} (xs : List α) (event : α → Bool) : Nat :=
  (xs.filter event).length

theorem count_mono {α : Type} (xs : List α) (p q : α → Bool)
    (h : ∀ x ∈ xs, p x = true → q x = true) : count xs p ≤ count xs q := by
  induction xs with
  | nil => simp [count]
  | cons x xs ih =>
    have hh := h x (by simp)
    have hi := ih (fun y hy => h y (by simp [hy]))
    cases hp : p x <;> cases hq : q x <;>
      simp [count, List.filter_cons, hp, hq] at * <;> omega

/-- A union bound with multiplicities, for uniformly sampled finite random tapes. -/
theorem count_or_le {α : Type} (xs : List α) (p q : α → Bool) :
    count xs (fun x => p x || q x) ≤ count xs p + count xs q := by
  induction xs with
  | nil => simp [count]
  | cons x xs ih =>
    cases hp : p x <;> cases hq : q x <;>
      simp [count, List.filter_cons, hp, hq] at * <;> omega

def anyEvent {α : Type} (events : List (α → Bool)) (x : α) : Bool :=
  events.any (fun event => event x)

theorem count_union_le {α : Type} (xs : List α) (events : List (α → Bool)) :
    count xs (anyEvent events) ≤ (events.map (count xs)).sum := by
  induction events with
  | nil => simp [count, anyEvent]
  | cons event events ih =>
    have h := count_or_le xs event (anyEvent events)
    simpa [anyEvent] using Nat.le_trans h (Nat.add_le_add_left ih _)

/-- Per-query guessing bounds imply the usual q/N bound without independence of queries. -/
theorem union_guess_bound {α : Type} (xs : List α)
    (events : List (α → Bool)) (space budget : Nat)
    (h : ∀ event ∈ events, space * count xs event ≤ budget) :
    space * count xs (anyEvent events) ≤ events.length * budget := by
  induction events with
  | nil =>
    have hz : anyEvent ([] : List (α → Bool)) = (fun _ => false) := by
      funext x
      simp [anyEvent]
    rw [hz]
    have hf : xs.filter (fun _ => false) = [] := by simp
    simp [count, hf]
  | cons event events ih =>
    have hhead := h event (by simp)
    have htail := ih (fun e he => h e (by simp [he]))
    have hor := Nat.mul_le_mul_left space (count_or_le xs event (anyEvent events))
    change space * count xs (fun x => event x || anyEvent events x) ≤
      (events.length + 1) * budget
    simp only [Nat.mul_add] at hor
    simp only [Nat.add_mul, Nat.one_mul]
    omega

/-- A tape fixes all randomness and the adversary program (including its challenge input). -/
structure World (O R : Type) where
  target : Input
  oracle : Input → O
  replacement : O
  adversary : OracleProgram Input O R

def changed {O R : Type} [DecidableEq R] (w : World O R) : Bool :=
  decide (eval (patch w.oracle w.target w.replacement) w.adversary ≠
    eval w.oracle w.adversary)

def kemHit {O R : Type} (w : World O R) : Bool :=
  (queries w.oracle w.adversary).any (fun x => decide (x.kem = w.target.kem))

def ecdhHit {O R : Type} (w : World O R) : Bool :=
  (queries w.oracle w.adversary).any (fun x => decide (x.ecdh = w.target.ecdh))

theorem changed_implies_hit {O R : Type} [DecidableEq R] (w : World O R)
    (h : changed w = true) : w.target ∈ queries w.oracle w.adversary := by
  by_cases hm : w.target ∈ queries w.oracle w.adversary
  · exact hm
  · have he := eval_patch_of_not_queried w.adversary w.oracle w.target w.replacement hm
    simp [changed, he] at h

theorem changed_implies_kemHit {O R : Type} [DecidableEq R] (w : World O R)
    (h : changed w = true) : kemHit w = true := by
  have hm := changed_implies_hit w h
  exact List.any_eq_true.mpr ⟨w.target, hm, by simp⟩

theorem changed_implies_ecdhHit {O R : Type} [DecidableEq R] (w : World O R)
    (h : changed w = true) : ecdhHit w = true := by
  have hm := changed_implies_hit w h
  exact List.any_eq_true.mpr ⟨w.target, hm, by simp⟩

/-- Robustness needs a guessing bound on only one component, conditioned on all side information. -/
theorem either_component_bound {O R : Type} [DecidableEq R]
    (tapes : List (World O R)) (space q : Nat)
    (hidden : space * count tapes kemHit ≤ q * tapes.length ∨
      space * count tapes ecdhHit ≤ q * tapes.length) :
    space * count tapes changed ≤ q * tapes.length := by
  cases hidden with
  | inl hk =>
    exact Nat.le_trans (Nat.mul_le_mul_left space
      (count_mono tapes changed kemHit (fun w _ => changed_implies_kemHit w))) hk
  | inr he =>
    exact Nat.le_trans (Nat.mul_le_mul_left space
      (count_mono tapes changed ecdhHit (fun w _ => changed_implies_ecdhHit w))) he

/-- A Boolean distinguisher's bias is bounded by the disagreement count of a coupling. -/
theorem acceptance_count_bound {α : Type} (xs : List α) (left right : α → Bool) :
    count xs left ≤ count xs right + count xs (fun x => decide (left x ≠ right x)) := by
  induction xs with
  | nil => simp [count]
  | cons x xs ih =>
    cases hl : left x <;> cases hr : right x <;>
      simp [count, List.filter_cons, hl, hr] at * <;> omega

end Tacit.Memo
