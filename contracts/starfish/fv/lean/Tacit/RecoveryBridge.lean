import Tacit.JointLanding
import Tacit.AtomicFreeze

namespace Tacit.RecoveryBridge
open JointLanding AtomicFreeze SettlementFreezeAssets PayoutAttribution EntryPoints
open ExodusConservation
open ContractRefinement (unit)
open CurrencySolvency (activeCash)

-- External metadata and initialization witnesses are separate from the modeled World.
structure Boundary where
  w : World
  q : Request
  v : World
  before : Coin → Nat
  roster : Coin → List Nat
  entry : Store
  call : Call
  clocks : Clocks
  landedAt : Nat
  commitment : Word
  image : Image
  exited : List Nat

variable (d : Boundary)

/-- Unchanged settlement fields at the second transaction. The scaled equalities
require exact whole units and the old pool must fit a Count. -/
structure Agreement : Prop where
  height : d.entry.prior.height = d.q.height
  commitment : d.entry.prior.commitment = d.commitment
  decoded : imageOf d.call = d.image
  clocks : d.entry.clocks = d.clocks
  timestamp : d.clocks.lastLanded = d.landedAt % 2^64
  cursor : d.clocks.queueDone = d.v.cursor
  env : d.entry.prior.env = d.v.env
  eth : d.entry.prior.cash = d.v.balance 0
  pending : ∀ a, base (d.entry.prior.pending a) = (d.v.ledger a).pending
  owed : ∀ a, d.entry.prior.owed a = (d.v.ledger a).owed
  escrow : base d.entry.prior.forcedEscrow = (d.v.ledger .eth).escrow
  credit : ∀ a, d.entry.prior.credit a = (d.v.books a).credit
  paid : ∀ a, d.entry.prior.paid a = (d.v.books a).paid
  counted : ∀ a, (d.entry.pools a).pool.val = d.q.count a
  fresh : ∀ a, d.entry.taken a = 0
  empty : d.exited = []
  truthful : ∀ a, a ≠ .eth →
    observed d.entry d.call a = d.v.balance (address d.v.env a)

structure Accepted extends Agreement d where
  source : Source d.w d.q.batch
  landed : attempt d.w d.q = some d.v
  ready : ∀ a, Ready d.w d.q a (d.before a) (d.roster a)
  passed : passes d.entry d.call

def out := (freeze d.entry d.call).state
def pool (a : Coin) := (d.image.pools a).pool.val
def pendingUnits (a : Coin) := remaining a d.q.batch (d.before a)
def snap (a : Coin) :=
  capture (d.v.ledger a) (pool d a) (d.image.pools a).shares.val
    (SettlementFreezeAssets.units a) (d.q.count a) (pendingUnits d a) (d.roster a)

def start (a : Coin) :=
  let l := d.v.ledger a
  initial (snap d a) (activeCash l) l.pending l.escrow l.owed (d.v.books a).credit

def external (a : Coin) := frozenLedger (snap d a) (d.v.ledger a)
def extra (a : Coin) :=
  let l := d.v.ledger a
  activeCash l - (l.pending + l.escrow + l.owed + (snap d a).held)

structure Metadata : Prop where
  published : JointLanding.commit d.w d.q = (d.v, GlobalPayouts.trace d.q.batch d.q.observe)
  prior : (out d).prior = d.entry.prior
  height : (out d).prior.height = d.q.height
  digest : d.call.codec.digest d.call.bytes = d.commitment
  clocks : (out d).clocks = { d.clocks with frozen := true }
  timestamp : (out d).clocks.lastLanded = d.landedAt % 2^64
  cursor : (out d).clocks.queueDone = d.q.batch.done
  roots : (out d).roots = d.image.roots
  pools : (out d).pools = d.image.pools
  event : (freeze d.entry d.call).event =
    some ⟨d.q.height, d.image.roots.note, d.image.roots.nf⟩
  env : (out d).prior.env = d.w.env
  distinct : ∀ a b, a ≠ b → address (out d).prior.env a ≠ address (out d).prior.env b

/-- Relate actual freeze writes to a fixed per-asset snapshot. Matches alone
omits held, the old count, decoded shares and recipient maps. -/
structure Captured (a : Coin) : Prop where
  token : (d.v.ledger a).token = address (out d).prior.env a
  cash : (start d a).cash = d.v.balance (address (out d).prior.env a)
  joint : (sent d.q a).sum + (start d a).cash = d.w.balance (address d.w.env a)
  pending : (out d).prior.pending a = pendingUnits d a
  scaled : (start d a).pending = base ((out d).prior.pending a)
  escrow : (start d a).escrow = if a = .eth then base (out d).prior.forcedEscrow else 0
  owed : (out d).prior.owed a = (start d a).total
  credit : (out d).prior.credit a = (start d a).credit
  paid : (out d).prior.paid a = (d.v.books a).paid
  complete : ∀ r, r ∉ (snap d a).roster → (start d a).credit r = 0
  reserve : kept (out d).prior a ≤ (start d a).cash
  old : (d.v.ledger a).chain = unit * (d.entry.pools a).pool.val
  reportedPair : ((out d).pools a).pool.val = (snap d a).pool ∧
    ((out d).pools a).shares.val = (snap d a).shares
  virtualUnits : (snap d a).virtualUnits = SettlementFreezeAssets.units a
  held : (out d).held a = (snap d a).held
  allocationEq : (out d).held a =
    min ((snap d a).pool * unit) ((start d a).cash - kept (out d).prior a)
  taken : (out d).taken a = (start d a).taken
  excess : (out d).taken a = pool d a - (d.entry.pools a).pool.val
  chain : (external d a).ledger.chain = min (pool d a) (d.q.count a) * unit
  empty : (external d a).exited = d.exited
  matchesLedger : Matches (snap d a) (start d a) (external d a)
  ledger : Ledger (snap d a) (start d a)
  balanced : Balanced (snap d a) (start d a) (extra d a)
  attribution : ∀ r, (d.v.books a).paid r + (start d a).credit r =
    (d.w.books a).paid r + (d.w.books a).credit r + obligation d.q.batch (tag a) r

theorem bridge (h : Accepted d) : Metadata d ∧ ∀ a, Captured d a := by
  obtain ⟨prior, clocks, roots, pools, event, stores⟩ := fields d.entry d.call h.passed
  rw [h.decoded] at roots pools event
  rw [h.height] at event
  rw [h.clocks] at clocks
  obtain ⟨cursor, _, env, _⟩ := shared h.landed
  have same : (out d).prior.env = d.w.env := by rw [out, prior, h.env, env]
  refine ⟨⟨(writes h.landed).2, prior, by rw [out, prior, h.height],
    h.passed.1.2.2.trans h.commitment, clocks, ?_, ?_, roots, pools, event, same,
    separate (out d).prior.valid⟩, ?_⟩
  · rw [out, clocks]; exact h.timestamp
  · rw [out, clocks]; exact h.cursor.trans cursor
  intro a
  obtain ⟨_, sol, _, tok, cash, joint, chain, pend, _, zero, total, outside, _, attr⟩ :=
    settlement h.source h.landed a (h.ready a)
  have funds : (d.v.ledger a).pending + (d.v.ledger a).escrow + (d.v.ledger a).owed ≤
      activeCash (d.v.ledger a) := by
    unfold CurrencySolvency.Solvent CurrencySolvency.liabilities at sol
    omega
  have pu : d.entry.prior.pending a = pendingUnits d a :=
    Nat.eq_of_mul_eq_mul_right (show 0 < unit by decide) ((h.pending a).trans pend)
  have esc : (d.v.ledger a).escrow = if a = .eth then base d.entry.prior.forcedEscrow else 0 := by
    split
    · subst a; exact h.escrow.symm
    · exact zero ‹_›
  have keep : kept d.entry.prior a =
      base (pendingUnits d a) + (d.v.ledger a).owed + (d.v.ledger a).escrow := by
    rw [kept, pu, h.owed, esc]; rfl
  have obs : observed d.entry d.call a = activeCash (d.v.ledger a) := by
    rw [cash, ← env]
    by_cases e : a = .eth
    · subst a; exact h.eth
    · exact h.truthful a e
  have rep : reported d.call a = pool d a := by rw [reported, h.decoded]; rfl
  obtain ⟨taken, held⟩ := stores a
  rw [excessOrOld, rep, h.fresh, h.counted] at taken
  have excess : (out d).taken a = pool d a - d.q.count a := by
    unfold out; rw [taken]; split <;> omega
  rw [amount, rep, obs, keep] at held
  obtain ⟨_, m, l, b⟩ := capture_start (d.v.ledger a) (pool d a)
    (d.image.pools a).shares.val (SettlementFreezeAssets.units a) (d.q.count a)
    (pendingUnits d a) (d.roster a) (d.v.books a).credit chain pend (h.ready a).unique total funds
  rw [← cash] at joint
  refine ⟨by rw [same, tok], ?_, joint, ?_, ?_, ?_, ?_, ?_, ?_, outside,
    ?_, ?_, ?_, rfl, held, ?_, excess, by rw [h.counted, excess], ?_, h.empty.symm, m, l, b, attr⟩
  · rw [same]; exact cash
  · rw [out, prior, pu]
  · rw [out, prior]; exact (h.pending a).symm
  · rw [out, prior]; exact esc
  · rw [out, prior]; exact h.owed a
  · rw [out, prior]; exact h.credit a
  · rw [out, prior]; exact h.paid a
  · rw [out, prior, keep, ← show (d.v.ledger a).pending = base (pendingUnits d a) from pend,
      Nat.add_right_comm]; exact funds
  · rw [h.counted, chain]
  · rw [out, pools]; exact ⟨rfl, rfl⟩
  · rw [out, prior, keep, held, Nat.min_comm]; rfl
  · simp only [external, frozenLedger, ContractRefinement.inChainAtFreeze_eq_min, snap, capture,
      Nat.mul_comm unit]

variable {d} {a : Coin} {t : State} {x : ExitState}

structure Conserved (d : Boundary) (a : Coin) (t : State) : Prop where
  ledger : Ledger (snap d a) t
  balanced : Balanced (snap d a) t (extra d a)
  cap : t.issued ≤ (out d).held a
  coverage : t.cash = t.pending + t.escrow + t.total + ((out d).held a - t.issued) + extra d a
  recipient : ∀ r, t.credit r + t.paid r + (d.v.books a).paid r =
    (d.w.books a).paid r + (d.w.books a).credit r + obligation d.q.batch (tag a) r + t.earned r

/-- Recovery starts with zero earned and paid. Keep earlier payments in the
committed books, including payments made by this landing. -/
theorem recover (c : Captured d a) (h : History (snap d a) (start d a) t) :
    Conserved d a t := by
  obtain ⟨l, b⟩ := conservation c.ledger c.balanced h
  refine ⟨l, b, by rw [c.held]; exact cap b, by rw [c.held]; exact coverage b, ?_⟩
  intro r
  have eq := recipient r h
  change t.credit r + t.paid r + 0 = (start d a).credit r + 0 + t.earned r at eq
  have := c.attribution r
  omega

-- Only modeled calls carry an external ledger forward.
structure Tracked (d : Boundary) (a : Coin) (t : State) (x : ExitState) : Prop where
  history : History (snap d a) (start d a) t
  agrees : Matches (snap d a) t x
  accounts : Conserved d a t

theorem track (c : Captured d a) : Tracked d a (start d a) (external d a) :=
  ⟨.nil, c.matchesLedger, recover c .nil⟩

variable (c : Captured d a) (z : Tracked d a t x)
include c z

theorem exit (ns : List ExitNote) (binding : Bool) {r : Nat} (inside : r ∈ (snap d a).roster)
    (positive : ∀ n ∈ ns, n.basicOK = true → 0 < n.shares) :
    let p := snap d a
    let result := exitCall p.pool p.shares p.virtualUnits p.held x ns binding
    ∃ u, Tracked d a u (atomicExit x result) ∧ CreditsOnly r t u := by
  obtain ⟨u, h, m, pay⟩ := exit_call ns binding z.history z.agrees inside positive
  exact ⟨u, ⟨h, m, recover c h⟩, pay⟩

theorem withdraw {r : Nat} (inside : r ∈ (snap d a).roster) (addr transfer : Bool) :
    let call := withdrawCall x.ledger (t.credit r) addr transfer
    Tracked d a (if addr && transfer then pull t r else t)
      {x with ledger := atomic x.ledger call} := by
  obtain ⟨step, m⟩ := withdrawal_call z.agrees z.accounts.ledger z.accounts.balanced inside addr transfer
  exact ⟨z.history.next step, m, recover c (z.history.next step)⟩

theorem refund {r n : Nat} (inside : r ∈ (snap d a).roster) (fits : n ≤ t.escrow) :
    ∃ book, refundForcedCall x.ledger n true = some book ∧
      Tracked d a {addCredit t r n with escrow := t.escrow - n} {x with ledger := book} := by
  obtain ⟨book, call, step, m⟩ := refund_call z.agrees inside fits
  exact ⟨book, call, z.history.next step, m, recover c (z.history.next step)⟩

theorem reclaim {n : Nat} (fits : n ≤ t.pending) :
    ∃ book, reclaimCall x.ledger n true true = some book ∧
      Tracked d a {t with pending := t.pending - n, cash := t.cash - n} {x with ledger := book} := by
  obtain ⟨book, call, step, m⟩ := reclaim_call z.agrees z.accounts.balanced fits
  exact ⟨book, call, z.history.next step, m, recover c (z.history.next step)⟩

end Tacit.RecoveryBridge
