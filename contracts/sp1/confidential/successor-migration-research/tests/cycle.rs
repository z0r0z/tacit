//! Successor cycles through the integrated entry point (`cycle`): a legacy migration, then A2 over complete,
//! authenticated blocks of a header chain that continues the committed tip. Real data: the A1 and parity fixtures on
//! the authentic VOA long history, through the A2 harness (witnesses built from public data by `Prover`).

#[path = "../../btc-pool-scan/tests/harness/mod.rs"]
mod harness;

use cxfer_core::ScanReflection;
use harness::*;
use successor_migration_research as tb;
use tb::{AnchorRecord, Error, Generation, PoolBatch, Predecessor, PredecessorView, SuccessorState, TrustedPrior, MAINNET_MAGIC};

struct Gen1;
impl Generation for Gen1 {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: tb::Hash = [1; 32];
}
/// Gen1's identity with the successor rule active from START.
struct Gen1Active;
impl Generation for Gen1Active {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: tb::Hash = [1; 32];
    const ACTIVATION: Option<u32> = Some(START);
}
/// The successor rule from X1's height (900_260).
struct Gen1ActiveAtX1;
impl Generation for Gen1ActiveAtX1 {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: tb::Hash = [1; 32];
    const ACTIVATION: Option<u32> = Some(900_260);
}
struct Gen2Late;
impl Generation for Gen2Late {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: tb::Hash = [2; 32];
    const ACTIVATION: Option<u32> = Some(900_400);
}
struct Gen2Retro;
impl Generation for Gen2Retro {
    const BITCOIN_NETWORK: [u8; 4] = MAINNET_MAGIC;
    const ID: tb::Hash = [2; 32];
    const ACTIVATION: Option<u32> = Some(START);
}

const CB: tb::Hash = [7; 32];
const BASE: u32 = 900_000;

fn header(w: &World, h: u32) -> &[u8] {
    &w.headers[(h - BASE) as usize]
}
fn headers(w: &World, from: u32, to: u32) -> Vec<&[u8]> {
    (from..=to).map(|h| header(w, h)).collect()
}
fn batch<'a>(w: &'a World, hs: &'a [&'a [u8]], steps: &'a [Step]) -> PoolBatch<'a> {
    PoolBatch { headers: hs, steps, verifier: verifier(), checkpoint_asset: tac(), base: &w.base, roots: &w.roots, budget: BatchBudget::default() }
}
/// A legacy predecessor whose tip is the block before START.
fn legacy() -> ScanReflection {
    let mut s = ScanReflection::genesis();
    s.height = (START - 1) as u64;
    s
}
/// Migrate on the live path; the predecessor's tip is `tip` (the real block START-1 unless a test says otherwise).
fn start_at<G: Generation>(pred: &ScanReflection, tip: tb::Hash) -> (SuccessorState, TrustedPrior) {
    let m = tb::migrate::<G>(Predecessor::Legacy(pred), pred.consumed_count, pred.folded_crossout_count, CB, START, tip).unwrap();
    let none = AnchorRecord { digest: [0; 32], consumed: 0, crossout: 0, tip: [0; 32] };
    let live = AnchorRecord { digest: pred.digest(), consumed: pred.consumed_count, crossout: pred.folded_crossout_count, tip };
    let t = tb::settle(&PredecessorView { handoff: none, live }, &m).unwrap();
    (m.successor, t)
}
fn start<G: Generation>(w: &World, pred: &ScanReflection) -> (SuccessorState, TrustedPrior) {
    start_at::<G>(pred, double_sha256(header(w, START - 1)))
}
fn s1_input() -> [u8; 32] {
    let tx = parse_tx(&tx_of("S1")).unwrap();
    outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
}
fn three() -> World {
    named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("S2", h_of("S2"))])
}
/// Cycle 1 of the honest history: the long history's checkpoints, then S1 and X1.
fn first(p: &mut Prover, w: &World, accept: &[bool]) -> Vec<Step> {
    let mut st = p.long_history();
    st.extend(p.steps(w, START, h_of("X1"), accept));
    st
}

#[test]
fn legacy_migration_then_two_authenticated_cycles() {
    let w = three();
    let (s0, t0) = start::<Gen1>(&w, &legacy());
    let mut p = Prover::new();
    let st1 = first(&mut p, &w, &[true, true]);
    let h1 = headers(&w, START, h_of("X1"));
    let (s1, o1, r1) = tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &st1)).unwrap();
    // Longer-history recovery (checkpoints) and an authenticated, credited pool exit.
    assert!(r1.checkpoints > 0);
    assert_eq!((accepted(&r1), r1.credited_exits, r1.unbacked_exits), (vec![true, true], 1, 0));
    // The tip is the chain's last header, derived; nothing else was supplied.
    assert_eq!(o1.new_tip, double_sha256(header(&w, h_of("X1"))));
    let t1 = tb::advance(&t0, &o1, &s1);
    let st2 = p.steps(&w, h_of("S2"), h_of("S2"), &[true]);
    let h2 = headers(&w, h_of("S2"), h_of("S2"));
    let (s2, o2, r2) = tb::cycle::<Gen1>(&s1, &t1, &batch(&w, &h2, &st2)).unwrap();
    assert_eq!(accepted(&r2), vec![true], "S2 reshields X1's credited exit");
    assert_eq!(s2.pool().voa, p.voa.state());
    // One consumed set: the pool's inserts are the scan's double-mint gate.
    assert_eq!(s2.scan().consumed_outpoints_root, provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
    assert_eq!((s2.pool().consumed_root, s2.pool().consumed_slots), (s2.scan().consumed_outpoints_root, s2.scan().consumed_outpoints_count));
    let t2 = tb::advance(&t1, &o2, &s2);
    assert_eq!((t2.header_tip, s2.header_tip()), (double_sha256(header(&w, h_of("S2"))), t2.header_tip));
    assert_eq!(tb::authenticate_prior::<Gen1>(&s2, &t2, &t2.header_tip), Ok(()));
}

#[test]
fn substituted_prior_state_and_disconnected_or_substituted_tips_are_refused() {
    let w = three();
    let (s0, t0) = start::<Gen1>(&w, &legacy());
    let mut p = Prover::new();
    let st1 = first(&mut p, &w, &[true, true]);
    let h1 = headers(&w, START, h_of("X1"));
    let (s1, o1, _) = tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &st1)).unwrap();
    let t1 = tb::advance(&t0, &o1, &s1);
    let st2 = || p.clone().steps(&w, h_of("S2"), h_of("S2"), &[true]);
    let h2 = headers(&w, h_of("S2"), h_of("S2"));
    // The pre-cycle state handed to cycle 2.
    assert_eq!(tb::cycle::<Gen1>(&s0, &t1, &batch(&w, &h2, &st2())).err(), Some(Error::PriorDigest));
    // A trusted prior naming another tip.
    let wrong = TrustedPrior { header_tip: [9; 32], ..t1 };
    assert_eq!(tb::cycle::<Gen1>(&s1, &wrong, &batch(&w, &h2, &st2())).err(), Some(Error::HeaderTip));
    // A chain that does not continue the committed tip: it starts one block late (S2's block is skipped).
    let w4 = named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("S2", h_of("S2")), ("X2", h_of("X2"))]);
    let skip = headers(&w4, h_of("X2"), h_of("X2"));
    assert_eq!(tb::cycle::<Gen1>(&s1, &t1, &batch(&w4, &skip, &[])).err(), Some(Error::HeaderTip));
    // A sibling of the real next block: it continues the tip but commits to another transaction root.
    let fork = mine(Some(header(&w, h_of("X1"))), &[0x55; 32], 1);
    assert!(matches!(tb::cycle::<Gen1>(&s1, &t1, &batch(&w, &[fork.as_slice()], &st2())), Err(Error::PoolState(_))));
    // A first cycle whose chain does not pass through the predecessor's tip.
    let (sx, tx) = start_at::<Gen1>(&legacy(), [5; 32]);
    let mut q = Prover::new();
    assert_eq!(tb::cycle::<Gen1>(&sx, &tx, &batch(&w, &h1, &first(&mut q, &w, &[true, true]))).err(), Some(Error::ContinuationTip));
}

#[test]
fn incomplete_blocks_partial_batches_and_omitted_envelopes_are_refused_atomically() {
    let w = three();
    let (s0, t0) = start::<Gen1>(&w, &legacy());
    let h1 = headers(&w, START, h_of("X1"));
    let honest = || first(&mut Prover::new(), &w, &[true, true]);
    // The header chain reaches S2 but the steps stop at X1: the tip would claim a block A2 never processed.
    let longer = headers(&w, START, h_of("S2"));
    assert_eq!(tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &longer, &honest())).err(), Some(Error::IncompleteBatch));
    // X1's block without X1's carrier.
    let mut cut = honest();
    if let Some(Step::Block(b)) = cut.iter_mut().rev().find(|s| matches!(s, Step::Block(b) if b.height == h_of("X1"))) {
        b.txs.pop();
    }
    assert!(matches!(tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &cut)), Err(Error::PoolState(_))));
    // X1's block skipped while the header chain covers it: blocks are contiguous.
    let mut q = Prover::new();
    let mut skipped = q.long_history();
    skipped.extend(q.steps(&w, START, START, &[true]));
    skipped.extend(q.steps(&w, h_of("S2"), h_of("S2"), &[true]));
    assert!(matches!(tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &headers(&w, START, h_of("S2")), &skipped)), Err(Error::PoolState(m)) if m.contains("next height")));
    // X1's carrier swapped for the conflicting X1alt the replay refused: not the block the header commits to.
    let alt = named(&[("S1", h_of("S1")), ("X1alt", h_of("X1"))]);
    let mut q = Prover::new();
    let mut swapped = q.long_history();
    swapped.extend(q.steps(&alt, START, h_of("X1"), &[true, true]));
    assert!(matches!(tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &swapped)), Err(Error::PoolState(_))));
    // A prover's claim cannot change a decision: X1 presented as refused is still accepted, and its exit credited.
    let (_, _, r) = tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &first(&mut Prover::new(), &w, &[true, false]))).unwrap();
    assert_eq!((accepted(&r), r.credited_exits), (vec![true, true], 1));
    // X1alt after X1 is refused through the nullifier's membership; a "fresh" witness for it does not verify.
    let wa = named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("X1alt", h_of("S2"))]);
    let mut q = Prover::new();
    let mut lie = first(&mut q, &wa, &[true, true]);
    let mut liar = q.clone();
    liar.nfs.clear();
    lie.extend(liar.steps(&wa, h_of("S2"), h_of("S2"), &[true]));
    assert!(matches!(tb::cycle::<Gen1>(&s0, &t0, &batch(&wa, &headers(&wa, START, h_of("S2")), &lie)), Err(Error::PoolState(m)) if m.contains("insert witness invalid")));
    // Every refusal left the prior as it was: the honest batch still commits from it.
    let (s1, o1, _) = tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &honest())).unwrap();
    assert_eq!(o1.prior_digest, s0.digest());
    assert_eq!(s1.header_tip(), double_sha256(header(&w, h_of("X1"))));
}

#[test]
fn consumption_is_shared_between_the_fast_lane_and_the_pool() {
    let w = three();
    let key = s1_input();
    // The predecessor's fast lane retired S1's input: the migrated pool scan sees it in the shared set.
    let mut pred = legacy();
    pred.consumed_outpoints_root = provenance_voa::consumed_root(&Prover::acc(&[key]));
    pred.consumed_outpoints_count = 2;
    let h1 = headers(&w, START, h_of("X1"));
    let fast = || {
        let mut p = Prover::new();
        p.consumed.push(key);
        p
    };
    // Historical rule: the live pool accepts S1, so the scan does too, but its asset's backing latches.
    let (s0, t0) = start::<Gen1>(&w, &pred);
    let (s1, _, r) = tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &h1, &first(&mut fast(), &w, &[true, true]))).unwrap();
    assert_eq!((r.credited_exits, r.unbacked_exits, s1.pool().latched.clone()), (0, 1, vec![tac()]));
    // Successor rule: the consumed note is refused outright.
    let (a0, ta) = start::<Gen1Active>(&w, &pred);
    let (a1, _, ra) = tb::cycle::<Gen1Active>(&a0, &ta, &batch(&w, &h1, &first(&mut fast(), &w, &[false, false]))).unwrap();
    assert_eq!((accepted(&ra), ra.credited_exits, a1.pool().latched.len()), (vec![false, false], 0, 0));
    // And the other way: a shield's consume lands in the scan's gate, where the fast lane checks it.
    let (g0, tg) = start::<Gen1>(&w, &legacy());
    let mut p = Prover::new();
    let (g1, _, _) = tb::cycle::<Gen1>(&g0, &tg, &batch(&w, &h1, &first(&mut p, &w, &[true, true]))).unwrap();
    assert!(p.consumed.contains(&key));
    assert_eq!(g1.scan().consumed_outpoints_root, provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
}

#[test]
fn an_unresolved_aggregate_halts_atomically_and_the_successor_rule_refuses_it() {
    let w = covered_world(&[agg_env(1, 1, 260)]);
    let to = h_of("X1") + 1;
    let hs = headers(&w, START, to);
    let steps = |p: &mut Prover| {
        let mut st = p.long_history();
        st.extend(p.steps(&w, START, to, &[true, false, true]));
        st
    };
    let (s0, t0) = start::<Gen1>(&w, &legacy());
    assert!(matches!(tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &hs, &steps(&mut Prover::new()))), Err(Error::PoolHalt(h, _)) if h == h_of("X1")));
    // Nothing of the halted batch was kept: a batch that stops before the carrier commits from the same prior.
    let mut p = Prover::new();
    let mut ok = p.long_history();
    ok.extend(p.steps(&w, START, START, &[true]));
    assert!(tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &headers(&w, START, START), &ok)).is_ok());
    // From a synchronized activation height the aggregate and its spend are refused; replay continues.
    let (a0, ta) = start::<Gen1ActiveAtX1>(&w, &legacy());
    let (_, _, r) = tb::cycle::<Gen1ActiveAtX1>(&a0, &ta, &batch(&w, &hs, &steps(&mut Prover::new()))).unwrap();
    let out: Vec<Outcome> = r.decisions.iter().map(|d| d.outcome.clone()).collect();
    assert_eq!(out, vec![Outcome::Accepted, Outcome::Rejected(AGG_SUCCESSOR_REFUSAL), Outcome::Rejected(AGG_SUCCESSOR_REFUSAL), Outcome::Accepted]);
    assert_eq!(r.credited_exits, 1);
}

#[test]
fn the_activation_policy_is_committed_and_only_moves_forward() {
    let w = three();
    let (a0, ta) = start::<Gen1Active>(&w, &legacy());
    let (n0, _) = start::<Gen1>(&w, &legacy());
    assert_ne!(a0.digest(), n0.digest());
    // Same network and generation id, other policy: a guest pinned to no activation refuses the state.
    assert_eq!(tb::authenticate_prior::<Gen1>(&a0, &ta, &ta.header_tip), Err(Error::Activation));
    // A later generation may schedule an activation, but not for blocks already processed.
    let (s0, t0) = start::<Gen1>(&w, &legacy());
    let (s1, _, _) = tb::cycle::<Gen1>(&s0, &t0, &batch(&w, &headers(&w, START, h_of("X1")), &first(&mut Prover::new(), &w, &[true, true]))).unwrap();
    let carry = |pred: &SuccessorState| (pred.scan().consumed_count, pred.scan().folded_crossout_count, pred.header_tip());
    let (c, x, tip) = carry(&s1);
    assert_eq!(tb::migrate::<Gen2Retro>(Predecessor::VoaV1(&s1), c, x, CB, START, tip).err(), Some(Error::Activation));
    let next = tb::migrate::<Gen2Late>(Predecessor::VoaV1(&s1), c, x, CB, START, tip).unwrap();
    assert_eq!(next.successor.pool().activation, Some(900_400));
    assert_eq!(next.successor.header_tip(), s1.header_tip(), "the successor continues the committed tip");
    assert_eq!(tb::migrate::<Gen2Late>(Predecessor::VoaV1(&s1), c, x, CB, START, [4; 32]).err(), Some(Error::ContinuationTip));
}
