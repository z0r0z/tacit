//! Milestone 12.6D: V2 live reflection bound to pinned reflection-ELF executions.
//!
//! Two worlds on the A2 harness history (etch at 900,000, S1..S3), each followed by complete blocks the pinned guest
//! accepts (tx[0] a real coinbase carrying a BIP141 commitment, the header committing the txid root with proof of work
//! against its own bits):
//!
//! - **live-only** (scenario A): three coinbase-only blocks after a V2 state settled at S3; the reflection folds only
//!   the height.
//! - **state-changing** (scenario B): the predecessor holds two live notes N1 and N2. The V2 state is settled live-only
//!   at S1 + 2 with A2 lagging. The next (pinned) cycle folds the Ethereum consume of N1 first, then A2 processes
//!   S1..S3 with X2, T and the S3 shield overlapping the live range (each reflected by the pinned ELF before A2 scans
//!   it, A2 advancing the shared consumed accumulator at S3), then a live block spends N1 and N2 on Bitcoin. Because
//!   the consume was folded first, only N2 is nullified: the block changes the spent root, spent count and live set.
//!
//! Post-states are reconstructed independently here ([`Reconstruct`], `cxfer-core` only), never taken from the
//! assembler. Synthetic receipts test the binding rules; the `#[ignore]` tests are the WSL acceptance path
//! (`pinned-exec/accept.sh`).

use super::*;
use crate::pinned_exec::*;

// ───────────── receipts and the public-values encoding ─────────────

fn u64w(n: u64) -> Hash {
    let mut a = [0u8; 32];
    a[24..].copy_from_slice(&n.to_be_bytes());
    a
}

/// The canonical `abi_encode` of `BitcoinReflectionPublicValues` (what alloy's `abi_encode` of the guest's tuple
/// produces): the offset word, 24 head words, then each dynamic field's length and elements in field order.
fn encode_pv(f: &ReflectionPublicValues) -> Vec<u8> {
    let mut head = vec![[0u8; 32]; HEAD_WORDS];
    head[0] = f.prior_digest;
    head[1] = f.pool_root;
    head[2] = f.spent_root;
    head[3] = f.burn_root;
    head[4] = u64w(f.height);
    head[5] = f.new_digest;
    head[6] = f.prev_hash;
    head[7] = f.tip_hash;
    head[8] = f.eth_pool_reflected;
    head[9] = u64w(f.cbtc_backing_sats);
    head[13] = u64w(f.consumed_count);
    head[14] = u64w(f.cross_out_count);
    head[15] = u64w(f.folded_crossout_count);
    head[18] = f.rebased_from_digest;
    head[19] = f.chain_binding;
    head[22] = u64w(f.overflow_count);
    head[23] = u64w(f.overflow_root_level);
    let pad16 = |t: &[u8; 16]| {
        let mut w = [0u8; 32];
        w[..16].copy_from_slice(t);
        w
    };
    let tails: Vec<Vec<Hash>> = vec![
        f.cbtc_locks_folded.iter().flat_map(|c| [c.outpoint, u64w(c.v_btc), c.commitment]).collect(),
        f.cbtc_locks_spent.clone(),
        f.cbtc_locks_redeemed.clone(),
        f.attested_asset_metas.iter().flat_map(|m| [m.asset_id, pad16(&m.ticker), u64w(m.ticker_len as u64), u64w(m.decimals as u64), m.cid]).collect(),
        f.btc_calls_folded.clone(),
        f.consumed_bound.iter().map(|b| u64w(*b as u64)).collect(),
        f.overflow_roots.clone(),
    ];
    let mut cursor = HEAD_WORDS * 32;
    let mut tail = vec![];
    for (k, (idx, wpe)) in DYNAMIC_FIELDS.iter().enumerate() {
        head[*idx] = u64w(cursor as u64);
        tail.extend_from_slice(&u64w((tails[k].len() / wpe) as u64));
        tails[k].iter().for_each(|w| tail.extend_from_slice(w));
        cursor += 32 * (1 + tails[k].len());
    }
    let mut out = u64w(0x20).to_vec();
    head.iter().for_each(|w| out.extend_from_slice(w));
    out.extend(tail);
    out
}

fn pv_of(prior: &ScanReflection, post: &ScanReflection, prev: Hash, tip: Hash) -> ReflectionPublicValues {
    ReflectionPublicValues {
        prior_digest: prior.digest(),
        pool_root: post.pool_root,
        spent_root: post.spent_root,
        burn_root: post.burn_root,
        height: post.height,
        new_digest: post.digest(),
        prev_hash: prev,
        tip_hash: tip,
        eth_pool_reflected: [0; 32],
        cbtc_backing_sats: post.cbtc_backing_sats,
        cbtc_locks_folded: vec![],
        cbtc_locks_spent: vec![],
        cbtc_locks_redeemed: vec![],
        consumed_count: post.consumed_count,
        cross_out_count: 0,
        folded_crossout_count: post.folded_crossout_count,
        attested_asset_metas: vec![],
        btc_calls_folded: vec![],
        rebased_from_digest: [0; 32],
        chain_binding: CB,
        consumed_bound: vec![],
        overflow_roots: vec![],
        overflow_count: 0,
        overflow_root_level: 0,
    }
}

/// An executed block whose receipt reports `pv` for the given input bytes.
fn executed(pv: &ReflectionPublicValues, input: Vec<u8>, post: ScanReflection) -> ExecutedBlock {
    let receipt = ExecutionReceipt { elf_sha256: PINNED_REFLECTION_ELF_SHA256, input_sha256: cxfer_core::sha256(&input), public_values: encode_pv(pv) };
    ExecutedBlock { receipt, input, post }
}

fn synthetic_input(x: u32) -> Vec<u8> {
    format!("{{\"synthetic\":{x}}}").into_bytes()
}

type PinnedResult = Result<(V2Settlement, Report, ReflectionEvidence), PinnedCycleError>;

fn exec_err(r: PinnedResult) -> Option<ExecError> {
    match r {
        Err(PinnedCycleError::Transition { exec, .. }) => exec,
        Err(PinnedCycleError::Exec(e)) => Some(e),
        Ok(_) => None,
    }
}

/// Re-encodes block `i`'s receipt after editing its public values.
fn edit_pv(blocks: &mut [ExecutedBlock], i: usize, f: impl Fn(&mut ReflectionPublicValues)) {
    let mut pv = ReflectionPublicValues::decode(&blocks[i].receipt.public_values).unwrap();
    f(&mut pv);
    blocks[i].receipt.public_values = encode_pv(&pv);
}

fn full_pv() -> ReflectionPublicValues {
    let mut s = ScanReflection::genesis();
    s.height = 5;
    let mut pv = pv_of(&ScanReflection::genesis(), &s, h(1), h(2));
    pv.eth_pool_reflected = h(3);
    pv.cbtc_locks_folded = vec![CbtcLockFoldedPv { outpoint: h(4), v_btc: 50_000, commitment: h(5) }];
    pv.cbtc_locks_spent = vec![h(6), h(7)];
    pv.cbtc_locks_redeemed = vec![h(8)];
    pv.cross_out_count = 2;
    pv.attested_asset_metas = vec![AssetMetaPv { asset_id: h(9), ticker: *b"TAC\0\0\0\0\0\0\0\0\0\0\0\0\0", ticker_len: 3, decimals: 8, cid: h(10) }];
    pv.btc_calls_folded = vec![h(11), h(12)];
    pv.consumed_bound = vec![1, 0, 1];
    pv.overflow_roots = vec![h(13)];
    pv.overflow_count = 9;
    pv.overflow_root_level = 1;
    pv
}

#[test]
fn the_complete_public_values_encoding_round_trips_and_only_its_canonical_form_decodes() {
    assert_eq!(hex::encode(PINNED_REFLECTION_ELF_SHA256), "55b5ccffd4cd19e10061c4b5e70658e36bc806a365d0f5535918392e7bf12c5b");
    let pv = full_pv();
    let enc = encode_pv(&pv);
    assert_eq!(enc.len(), 32 * (1 + HEAD_WORDS + 7 + 3 + 2 + 1 + 5 + 2 + 3 + 1));
    assert_eq!(ReflectionPublicValues::decode(&enc), Ok(pv.clone()));
    let empty = pv_of(&ScanReflection::genesis(), &ScanReflection::genesis(), h(1), h(2));
    assert_eq!(ReflectionPublicValues::decode(&encode_pv(&empty)), Ok(empty));

    let bad = |f: &dyn Fn(&mut Vec<u8>)| {
        let mut e = enc.clone();
        f(&mut e);
        ReflectionPublicValues::decode(&e)
    };
    let head = |i: usize| 32 + 32 * i; // byte offset of head word i
    let set = |e: &mut Vec<u8>, at: usize, n: u64| e[at..at + 32].copy_from_slice(&u64w(n));
    let off = |e: &Vec<u8>, i: usize| u64::from_be_bytes(e[head(i) + 24..head(i) + 32].try_into().unwrap()) as usize;
    let decode_err = |r: Result<ReflectionPublicValues, ExecError>| matches!(r, Err(ExecError::Decode(_)));
    // Trailing data, a missing tail word, a misaligned length.
    assert!(decode_err(bad(&|e| e.extend_from_slice(&[0u8; 32]))));
    assert!(decode_err(bad(&|e| e.extend_from_slice(&[0u8; 1]))));
    assert!(decode_err(bad(&|e| e.truncate(e.len() - 32))));
    assert!(decode_err(bad(&|e| e.truncate(32 * 20))));
    // The leading offset and every dynamic offset must be canonical.
    assert!(decode_err(bad(&|e| e[31] = 0x40)));
    for (idx, _) in DYNAMIC_FIELDS {
        assert!(decode_err(bad(&|e| { let o = off(e, idx); set(e, head(idx), (o + 32) as u64) })), "offset of head word {idx}");
        assert!(decode_err(bad(&|e| { let o = off(e, idx); set(e, head(idx), (o - 32) as u64) })), "offset of head word {idx}");
    }
    // Lengths: one element too many runs past the end; a huge one is refused without overflow.
    assert!(decode_err(bad(&|e| { let o = off(e, 21); set(e, 32 + o, 2) })));
    assert!(decode_err(bad(&|e| { let o = off(e, 11); e[32 + o..32 + o + 32].copy_from_slice(&[0xff; 32]) })));
    // Element and head integer words must be canonical.
    assert!(decode_err(bad(&|e| e[head(4)] = 1)), "height above u64");
    assert!(decode_err(bad(&|e| e[head(9)] = 1)), "cBTC backing above u64");
    assert!(decode_err(bad(&|e| { let o = off(e, 20); e[32 + o + 32 + 30] = 1 })), "consumedBound element above u8");
    assert!(decode_err(bad(&|e| { let o = off(e, 16); e[32 + o + 32 + 32 + 20] = 1 })), "ticker not right-padded");
    assert!(decode_err(bad(&|e| { let o = off(e, 16); e[32 + o + 32 + 64 + 30] = 1 })), "tickerLen above u8");
    assert!(decode_err(bad(&|e| { let o = off(e, 10); e[32 + o + 32 + 32] = 1 })), "vBtc above u64");
}

// ───────────── scenario A: live-only coinbase blocks after S3 ─────────────

/// Coinbase-only blocks after S3 reflected by the pinned ELF.
const N_PINNED: u32 = 3;
const P1: u32 = S3 + 1;
const PN: u32 = S3 + N_PINNED;

fn pinned_world() -> World {
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = harness::MAIN.iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    for x in P1..=PN {
        list.push((x, vec![])); // coinbase only
    }
    world(&list)
}

/// The trusted V2 state at S3: initialized from a genesis predecessor at S1 - 1, its first (live-only) cycle reflected
/// by the recording model, settled against the assumed relay tip.
fn settled_at_s3(w: &World) -> (V2State, SettledV2) {
    let p0 = pred(S1 - 1);
    let lv = live(w, S1, S3);
    let (s, _) = complete_initialization(pending::<TestGen>(w, &p0, S3, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default()).unwrap();
    let tr = settle_initialization(&view(&p0, hash_at(w, S1 - 1)), &s, &relay(w, S3)).unwrap();
    (s.state().clone(), tr)
}

/// What an honest execution of a coinbase-only block reports: nothing folds, the height advances.
fn honest(w: &World, from: &ScanReflection) -> Vec<ExecutedBlock> {
    let mut cur = from.clone();
    let mut out = vec![];
    for x in P1..=PN {
        let mut post = cur.clone();
        post.height = x as u64;
        out.push(executed(&pv_of(&cur, &post, hash_at(w, x - 1), hash_at(w, x)), synthetic_input(x), post.clone()));
        cur = post;
    }
    out
}

fn run_pinned(w: &World, st: &V2State, tr: &SettledV2, blocks: Vec<ExecutedBlock>) -> PinnedResult {
    let all = chain_to(w, PN);
    let lv = live(w, P1, PN);
    cycle_with_pinned_execution(st, tr, &[&all], N_PINNED, &input(no_eth(), &[], &[], &lv), blocks)
}

#[test]
fn pinned_executions_reflect_the_live_range_and_settle_execution_only() {
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    let blocks = honest(&w, st.scan());
    let want = blocks.last().unwrap().post.digest();
    let (s, rep, ev) = run_pinned(&w, &st, &tr, blocks).unwrap();
    assert_eq!(ev, ReflectionEvidence::PinnedElfExecution { blocks: N_PINNED as usize });
    assert!(!ev.is_proof_authenticated(), "execution validation is not proof authentication");
    assert_eq!((rep.blocks, rep.checkpoints), (0, 0));
    let next = s.state();
    assert_eq!(next.scan().digest(), want, "the reflection is the last executed post-state");
    assert_eq!(next.live_height(), PN as u64);
    assert_eq!(next.processed(), st.processed(), "no historical block in a live-only cycle");
    assert_eq!(
        (next.scan().consumed_outpoints_root, next.scan().consumed_outpoints_count, next.scan().consumed_count),
        (st.scan().consumed_outpoints_root, st.scan().consumed_outpoints_count, st.scan().consumed_count),
        "the shared consumed accumulator is untouched"
    );
    let pv = s.public_values();
    assert_eq!((pv.prior, pv.prev_hash, pv.tip_hash, pv.tip_height), (tr.digest(), hash_at(&w, S3), hash_at(&w, PN), PN));
    let tr2 = settle_cycle(&tr, &s, &relay(&w, PN)).unwrap();
    assert_eq!(tr2.digest(), next.digest());
    assert_eq!(next.authorize_recovery(&tr2.digest()), Err(V2Error::RecoveryDisabled));
}

#[test]
fn substituted_skipped_reordered_missing_and_extra_executions_are_refused() {
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    let good = honest(&w, st.scan());

    // Substituted state: an execution from a different prior (one more spent nullifier), internally consistent.
    let mut forged_prior = st.scan().clone();
    forged_prior.spent_count += 1;
    let mut post = forged_prior.clone();
    post.height = P1 as u64;
    let mut sub = good.clone();
    sub[0] = executed(&pv_of(&forged_prior, &post, hash_at(&w, S3), hash_at(&w, P1)), synthetic_input(P1), post);
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, sub)), Some(ExecError::PriorDigest));

    // Substituted input: the receipt names an input other than the one supplied.
    let mut sub = good.clone();
    sub[1].input = synthetic_input(P1);
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, sub)), Some(ExecError::InputDigest));
    let mut sub = good.clone();
    sub[1].receipt.input_sha256[0] ^= 1;
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, sub)), Some(ExecError::InputDigest));

    // Skipped: the first block's execution is missing, so the second is offered for the first height.
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, good[1..].to_vec())), Some(ExecError::PriorDigest));
    // Reordered.
    let mut swapped = good.clone();
    swapped.swap(0, 1);
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, swapped)), Some(ExecError::PriorDigest));
    // Missing the last, and one too many.
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, good[..2].to_vec())), Some(ExecError::Exhausted));
    let mut extra = good.clone();
    extra.push(good[2].clone());
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, extra)), Some(ExecError::Leftover));
}

#[test]
fn executions_must_carry_the_pin_and_the_verified_chain_position() {
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    let good = honest(&w, st.scan());
    let with = |f: &dyn Fn(&mut Vec<ExecutedBlock>)| {
        let mut b = good.clone();
        f(&mut b);
        exec_err(run_pinned(&w, &st, &tr, b))
    };
    assert_eq!(with(&|b| b[0].receipt.elf_sha256[0] ^= 1), Some(ExecError::ElfPin));
    assert_eq!(with(&|b| edit_pv(b, 1, |p| p.prev_hash[0] ^= 1)), Some(ExecError::PrevHash));
    assert_eq!(with(&|b| edit_pv(b, 1, |p| p.tip_hash[0] ^= 1)), Some(ExecError::TipHash));
    assert_eq!(with(&|b| edit_pv(b, 1, |p| p.height += 1)), Some(ExecError::Height));
    assert_eq!(with(&|b| edit_pv(b, 0, |p| p.rebased_from_digest = h(3))), Some(ExecError::Rebase));
    assert_eq!(with(&|b| edit_pv(b, 0, |p| p.chain_binding = h(8))), Some(ExecError::ChainBinding));
    // Malformed and trailing public values never reach the state checks.
    assert!(matches!(with(&|b| b[0].receipt.public_values.extend_from_slice(&[0u8; 32])), Some(ExecError::Decode(_))));
    assert!(matches!(with(&|b| b[0].receipt.public_values.truncate(32 * 20)), Some(ExecError::Decode(_))));
    assert!(matches!(with(&|b| b[0].receipt.public_values[31] = 0x40), Some(ExecError::Decode(_))));
    assert!(matches!(with(&|b| b[0].receipt.public_values[32 + 4 * 32] = 1), Some(ExecError::Decode(_))));
}

#[test]
fn the_post_state_must_be_what_the_execution_committed_and_leave_the_consumed_set_alone() {
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    let good = honest(&w, st.scan());
    let mut b = good.clone();
    b[0].post.note_count += 1;
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, b)), Some(ExecError::NewDigest));
    let mut b = good.clone();
    edit_pv(&mut b, 0, |p| p.pool_root = h(4));
    assert!(matches!(exec_err(run_pinned(&w, &st, &tr, b)), Some(ExecError::PostState(_))));
    // An internally consistent execution that rewrites the shared consumed accumulator.
    let mut b = good.clone();
    let mut post = st.scan().clone();
    post.height = P1 as u64;
    post.consumed_outpoints_root = h(9);
    b[0] = executed(&pv_of(st.scan(), &post, hash_at(&w, S3), hash_at(&w, P1)), synthetic_input(P1), post);
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, b)), Some(ExecError::ConsumedTouched));
}

#[test]
fn a_refused_cycle_changes_nothing_and_the_retry_is_identical_to_a_fresh_run() {
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    let (d0, t0) = (st.digest(), tr);
    let mut bad = honest(&w, st.scan());
    edit_pv(&mut bad, 2, |p| p.tip_hash = h(5)); // fails on the last block, after two were adopted
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, bad)), Some(ExecError::TipHash));
    assert_eq!((st.digest(), tr), (d0, t0), "the prior and the settled record are untouched");
    let retry = run_pinned(&w, &st, &tr, honest(&w, st.scan())).unwrap().0;
    let (st_fresh, tr_fresh) = settled_at_s3(&w);
    let fresh = run_pinned(&w, &st_fresh, &tr_fresh, honest(&w, st_fresh.scan())).unwrap().0;
    assert_eq!(retry.state().digest(), fresh.state().digest());
    assert_eq!(retry.public_values(), fresh.public_values());
}

// ───────────── scenario B: Ethereum first, overlapping A2, a state-changing live block ─────────────

const N1_TXID: Hash = [0xa1; 32];
const N2_TXID: Hash = [0xa2; 32];
/// N2's opening and key; N1's is fixed by `eth_consume` (0x61, 0x62, auth 0x63).
const N2_CX: Hash = [0x71; 32];
const N2_CY: Hash = [0x72; 32];
const N2_AUTH: Hash = [0x73; 32];
const L0: u32 = S1 + 2;
const B1: u32 = S3 + 1;

/// A legacy transaction spending N1 and N2 (no envelope; one OP_RETURN output).
fn spend_tx() -> Vec<u8> {
    let mut t = vec![2, 0, 0, 0, 2];
    for id in [N1_TXID, N2_TXID] {
        t.extend_from_slice(&id);
        t.extend_from_slice(&[0, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff]);
    }
    t.extend_from_slice(&[1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x6a, 0, 0, 0, 0]);
    t
}

fn sc_world() -> World {
    let mut list: Vec<(u32, Vec<Vec<u8>>)> = harness::MAIN.iter().map(|n| (h_of(n), vec![tx_of(n)])).collect();
    list.push((B1, vec![spend_tx()]));
    world(&list)
}

struct Sc {
    w: World,
    st: V2State,
    tr: SettledV2,
    consume: EthConsume,
    eth: AssumedEthView,
}

/// The predecessor at S1 - 1 holds N1 and N2; the V2 state is settled after a live-only first cycle to S1 + 2.
fn sc_setup() -> Sc {
    let w = sc_world();
    let mut p0 = pred(S1 - 1);
    let (consume, eth) = eth_consume(&mut p0, &[], N1_TXID, 0);
    p0.live.insert(&outpoint_key(&N2_TXID, 0), &commitment_hash(&N2_CX, &N2_CY), &tac(), &N2_AUTH);
    let lv = live(&w, S1, L0);
    let (s, _) = complete_initialization(pending::<TestGen>(&w, &p0, L0, None), &input(no_eth(), &[], &[], &lv), &mut Rec::default()).unwrap();
    let tr = settle_initialization(&view(&p0, hash_at(&w, S1 - 1)), &s, &relay(&w, L0)).unwrap();
    Sc { st: s.state().clone(), w, tr, consume, eth }
}

/// A2's steps for S1..S3 (the prover knows the fast lane retired N1 first), and the consumed keys in insertion order.
fn sc_hist(w: &World, corrupt_s3: bool) -> (Vec<Step>, Vec<Hash>) {
    let mut prover = Prover::new();
    prover.consumed.push(outpoint_key(&N1_TXID, 0));
    let mut steps = harness::main_history(w, &mut prover);
    if corrupt_s3 {
        match steps.last_mut() {
            Some(Step::Block(b)) if b.height == S3 => b.witnesses.clear(),
            _ => panic!("main_history ends with S3's block"),
        }
    }
    (steps, prover.consumed.clone())
}

fn openings() -> Vec<(Hash, (Hash, Hash))> {
    vec![(outpoint_key(&N1_TXID, 0), (h(0x61), h(0x62))), (outpoint_key(&N2_TXID, 0), (N2_CX, N2_CY))]
}

/// Independent reconstruction of the reflection of blocks whose only reflection effect is spending live notes (no
/// Tacit envelope): `cxfer_core::scan_tx_spends` and `ScanReflection::fold_spent`, with insert witnesses from a mirror
/// of the spent set that must equal the carried one. Records `(height, prior, post)` for every block.
struct Reconstruct {
    spent_keys: Vec<Hash>,
    record: Vec<(u32, ScanReflection, ScanReflection)>,
}

impl LiveReflectionModel for Reconstruct {
    fn reflect_block(&mut self, scan: &mut ScanReflection, height: u32, txs: &[Vec<u8>]) -> Result<(), &'static str> {
        let prior = scan.clone();
        let mut acc = Prover::acc(&self.spent_keys);
        if acc.root() != scan.spent_root {
            return Err("reconstruct: spent mirror is not the carried spent set");
        }
        let ops = openings();
        for tx in txs {
            let ins = cxfer_core::bitcoin::extract_inputs(tx).ok_or("reconstruct: unparseable tx")?;
            let mut opens = vec![];
            for (id, v) in &ins {
                let k = outpoint_key(id, *v);
                if scan.live.get(&k).is_some() {
                    opens.push(ops.iter().find(|(kk, _)| *kk == k).map(|(_, o)| *o).ok_or("reconstruct: no opening")?);
                }
            }
            let mut it = opens.into_iter();
            let spends = cxfer_core::scan_tx_spends(tx, &mut scan.live, &CB, || it.next().expect("one opening per live input")).ok_or("reconstruct: spend binding")?;
            for s in spends {
                let w = harness::imt_absent_insert(&acc, &s.nu);
                scan.fold_spent(&s.nu, &w.low_value, &w.low_next, w.low_index, &w.low_path, &w.new_path)?;
                acc.insert(&s.nu);
                self.spent_keys.push(s.nu);
            }
        }
        scan.height = height as u64;
        self.record.push((height, prior, scan.clone()));
        Ok(())
    }
}

fn sc_input<'a>(sc: &'a Sc, hist: &'a [Step], lv: &'a [LiveBlock]) -> CycleInput<'a> {
    input(sc.eth, std::slice::from_ref(&sc.consume), hist, lv)
}

/// The dry run: the same cycle with the independent reconstruction as the reflection.
fn sc_reconstruct(sc: &Sc) -> Reconstruct {
    let (hist, _) = sc_hist(&sc.w, false);
    let mut m = Reconstruct { spent_keys: vec![sc.consume.nu], record: vec![] };
    let all = chain_to(&sc.w, B1);
    let lv = live(&sc.w, B1, B1);
    cycle(&sc.st, &sc.tr, &[&all], B1 - L0, &sc_input(sc, &hist, &lv), &mut m).map_err(|e| format!("{e:?}")).unwrap();
    m
}

fn sc_honest(sc: &Sc, rec: &[(u32, ScanReflection, ScanReflection)]) -> Vec<ExecutedBlock> {
    rec.iter().map(|(x, prior, post)| executed(&pv_of(prior, post, hash_at(&sc.w, x - 1), hash_at(&sc.w, *x)), synthetic_input(*x), post.clone())).collect()
}

fn sc_run(sc: &Sc, hist: &[Step], blocks: Vec<ExecutedBlock>) -> PinnedResult {
    let all = chain_to(&sc.w, B1);
    let lv = live(&sc.w, B1, B1);
    cycle_with_pinned_execution(&sc.st, &sc.tr, &[&all], B1 - L0, &sc_input(sc, hist, &lv), blocks)
}

#[test]
fn ethereum_first_overlapping_a2_and_a_state_changing_block_bind_to_executions() {
    let sc = sc_setup();
    let m = sc_reconstruct(&sc);
    let rec = &m.record;
    let (n1, n2) = (outpoint_key(&N1_TXID, 0), outpoint_key(&N2_TXID, 0));
    assert_eq!(rec.iter().map(|r| r.0).collect::<Vec<_>>(), vec![X2, T_H, S3, B1], "three overlapping blocks, then the live one");

    // Ethereum first: before any block is reflected, N1 is consumed (live set, spent set, consume count, consumed set).
    let first = &rec[0].1;
    assert_eq!(first.consumed_count, 1);
    assert!(first.live.get(&n1).is_none() && first.live.get(&n2).is_some());
    assert_eq!(first.spent_count, 2, "sentinel + N1's nullifier");
    // Overlapping blocks: the reflection preserves the consumed accumulator; A2 advances it between blocks (at S3).
    for (_, prior, post) in rec {
        assert_eq!((post.consumed_outpoints_root, post.consumed_outpoints_count), (prior.consumed_outpoints_root, prior.consumed_outpoints_count));
    }
    let (s3_post, b1_prior) = (&rec[2].2, &rec[3].1);
    assert!(b1_prior.consumed_outpoints_count > s3_post.consumed_outpoints_count, "A2 inserted S3's shield inputs after its reflection");
    let (_, keys) = sc_hist(&sc.w, false);
    let n = (b1_prior.consumed_outpoints_count - 1) as usize;
    assert_eq!(provenance_voa::consumed_root(&Prover::acc(&keys[..n])), b1_prior.consumed_outpoints_root);
    // The state-changing block: the Bitcoin spend of N1 finds nothing live; N2 is nullified.
    let (_, b1_pre, b1_post) = &rec[3];
    assert_eq!(b1_post.spent_count, b1_pre.spent_count + 1);
    assert_ne!(b1_post.spent_root, b1_pre.spent_root);
    assert_eq!((b1_pre.live.len(), b1_post.live.len()), (1, 0));
    assert_ne!(b1_post.live.root(), b1_pre.live.root());

    // Bound to (synthetic) executions, the pinned cycle lands on the reconstructed state and settles.
    let (hist, _) = sc_hist(&sc.w, false);
    let (s, rep, ev) = sc_run(&sc, &hist, sc_honest(&sc, rec)).unwrap();
    assert_eq!(ev, ReflectionEvidence::PinnedElfExecution { blocks: 4 });
    assert_eq!((rep.blocks, rep.checkpoints), (6, 3));
    assert_eq!(s.state().scan().digest(), b1_post.digest());
    assert_eq!((s.state().processed(), s.state().live_height()), (S3, B1 as u64));
    let tr2 = settle_cycle(&sc.tr, &s, &relay(&sc.w, B1)).unwrap();
    assert_eq!(s.state().authorize_recovery(&tr2.digest()), Err(V2Error::RecoveryDisabled));
}

#[test]
fn executions_that_ignore_ethereum_first_or_the_a2_inserts_are_refused() {
    let sc = sc_setup();
    let rec = sc_reconstruct(&sc).record;
    let (hist, _) = sc_hist(&sc.w, false);
    let good = sc_honest(&sc, &rec);
    // An execution assembled before the consume was folded (N1 still live, consume count 0).
    let mut b = good.clone();
    let mut post = sc.st.scan().clone();
    post.height = X2 as u64;
    b[0] = executed(&pv_of(sc.st.scan(), &post, hash_at(&sc.w, X2 - 1), hash_at(&sc.w, X2)), synthetic_input(X2), post);
    assert_eq!(exec_err(sc_run(&sc, &hist, b)), Some(ExecError::PriorDigest));
    // An execution of the live block assembled from S3's reflection without A2's inserts.
    let mut b = good.clone();
    let (s3_post, b1_post) = (&rec[2].2, &rec[3].2);
    let mut post = b1_post.clone();
    post.consumed_outpoints_root = s3_post.consumed_outpoints_root;
    post.consumed_outpoints_count = s3_post.consumed_outpoints_count;
    b[3] = executed(&pv_of(s3_post, &post, hash_at(&sc.w, S3), hash_at(&sc.w, B1)), synthetic_input(B1), post);
    assert_eq!(exec_err(sc_run(&sc, &hist, b)), Some(ExecError::PriorDigest));
    // A live-block execution that nullifies nothing (the post-state the guest would not commit).
    let mut b = good.clone();
    b[3].post = rec[3].1.clone();
    b[3].post.height = B1 as u64;
    assert_eq!(exec_err(sc_run(&sc, &hist, b)), Some(ExecError::NewDigest));
}

#[test]
fn a_failure_after_receipts_were_bound_leaves_no_cursor_and_the_retry_settles() {
    let sc = sc_setup();
    let rec = sc_reconstruct(&sc).record;
    let blocks = sc_honest(&sc, &rec);
    let before = (sc.st.digest(), sc.tr);
    // X2, T and S3 bind and are adopted; then A2 refuses S3 (its witnesses are gone): the transition fails after the
    // reflector's cursor has advanced to the fourth receipt.
    let (bad, _) = sc_hist(&sc.w, true);
    match sc_run(&sc, &bad, blocks.clone()) {
        Err(PinnedCycleError::Transition { error, exec: None }) => {
            assert!(matches!(error, TransitionError::Pool(_) | TransitionError::HistoricalHalt { height: S3, .. }), "{error:?}")
        }
        Err(e) => panic!("unexpected refusal {e:?}"),
        Ok(_) => panic!("A2 must refuse S3 without its witnesses"),
    }
    assert_eq!((sc.st.digest(), sc.tr), before, "nothing escaped the failed transition");
    // The same receipts, from the first, settle on retry, identically to a run that never failed.
    let (hist, _) = sc_hist(&sc.w, false);
    let retry = sc_run(&sc, &hist, blocks.clone()).unwrap().0;
    let fresh_sc = sc_setup();
    let fresh = sc_run(&fresh_sc, &hist, sc_honest(&fresh_sc, &sc_reconstruct(&fresh_sc).record)).unwrap().0;
    assert_eq!(retry.state().digest(), fresh.state().digest());
    assert_eq!(retry.public_values(), fresh.public_values());
    settle_cycle(&sc.tr, &retry, &relay(&sc.w, B1)).unwrap();
}

// ───────────── WSL acceptance: the real pinned ELF ─────────────

fn exec_dir() -> std::path::PathBuf {
    std::path::PathBuf::from(std::env::var("PINNED_EXEC_DIR").expect("set PINNED_EXEC_DIR"))
}

fn h32(s: &str) -> Hash {
    hex::decode(s.trim_start_matches("0x")).unwrap().try_into().unwrap()
}

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

/// The guest's own block-shape predicates (reflect.rs FULL SCAN, same cxfer-core functions).
fn preflight(w: &World, from: u32, to: u32, parent: &Hash) {
    let hs: Vec<&[u8]> = (from..=to).map(|x| hdr(w, x)).collect();
    assert_eq!(cxfer_core::bitcoin::verify_header_chain(&hs), Some(hash_at(w, to)));
    assert_eq!(&hs[0][4..36], &parent[..]);
    for x in from..=to {
        let txs = &w.body[&x];
        let ids: Vec<Hash> = txs.iter().map(|t| cxfer_core::bitcoin::compute_txid(t).unwrap()).collect();
        assert_eq!(cxfer_core::bitcoin::compute_merkle_root_checked(&ids), Some(cxfer_core::bitcoin::extract_merkle_root(hdr(w, x))));
        assert!(cxfer_core::bitcoin::is_coinbase(&txs[0]) && txs.iter().skip(1).all(|t| !cxfer_core::bitcoin::is_coinbase(t)));
        let refs: Vec<&[u8]> = txs.iter().map(|t| t.as_slice()).collect();
        assert_eq!(cxfer_core::bitcoin::verify_witness_commitment(&refs), Some(true), "BIP141 commitment of block {x}");
    }
}

fn block_json(w: &World, x: u32) -> serde_json::Value {
    serde_json::json!({ "height": x, "header": hex::encode(hdr(w, x)), "txs": w.body[&x].iter().map(hex::encode).collect::<Vec<_>>() })
}

/// Scenario A: the trusted state's height and digest, and the coinbase-only blocks above it (format 1, unchanged).
#[test]
#[ignore = "acceptance: writes $PINNED_EXEC_DIR/world.json for pinned-exec/gen-inputs.mjs"]
fn export_pinned_exec_world() {
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    preflight(&w, P1, PN, &tr.tip_hash());
    let doc = serde_json::json!({
        "format": "tacit-v2-pinned-exec-world-1",
        "chainBinding": hx(&st.context().chain_binding),
        "priorHeight": st.live_height(),
        "priorDigest": hx(&st.scan().digest()),
        "parentHash": hex::encode(tr.tip_hash()),
        "blocks": (P1..=PN).map(|x| block_json(&w, x)).collect::<Vec<_>>(),
    });
    std::fs::create_dir_all(exec_dir()).unwrap();
    std::fs::write(exec_dir().join("world.json"), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
}

/// The exact carried V2 state before a block, as the assembler loads it. Every component is checked against the V2
/// scan here; the generator then checks the assembler state's full digest against `digest`.
fn carried_json(prior: &ScanReflection, consumed_keys: &[Hash], spent_keys: &[Hash]) -> serde_json::Value {
    let co = Prover::acc(&consumed_keys[..(prior.consumed_outpoints_count - 1) as usize]);
    assert_eq!(provenance_voa::consumed_root(&co), prior.consumed_outpoints_root, "consumed links are the carried set");
    let sp = Prover::acc(&spent_keys[..(prior.spent_count - 1) as usize]);
    assert_eq!(sp.root(), prior.spent_root, "spent links are the carried set");
    let mut live: Vec<(Hash, Hash, Hash, Hash, u8)> = openings()
        .iter()
        .filter_map(|(k, _)| prior.live.get(k).map(|(v, a, ak)| (*k, v, a, ak, prior.live.bound_tag(k).unwrap_or(0))))
        .collect();
    live.sort();
    let set = cxfer_core::LiveUtxoSet::from_sorted_tagged(live.clone()).unwrap();
    assert_eq!((set.root(), set.len()), (prior.live.root(), prior.live.len()), "live entries are the carried set");
    let links = |a: &cxfer_core::ImtAccumulator| a.links().iter().map(|(v, n)| serde_json::json!([hx(v), hx(n)])).collect::<Vec<_>>();
    serde_json::json!({
        "height": prior.height,
        "digest": hx(&prior.digest()),
        "consumedCount": prior.consumed_count,
        "foldedCrossoutCount": prior.folded_crossout_count,
        "live": live.iter().map(|(k, v, a, ak, b)| serde_json::json!([hx(k), hx(v), hx(a), hx(ak), b])).collect::<Vec<_>>(),
        "spentLinks": links(&sp),
        "consumedOutpointLinks": links(&co),
    })
}

/// Scenario B (format 2): each block with the exact carried V2 state before it and the independently reconstructed
/// post-state digest.
#[test]
#[ignore = "acceptance: writes $PINNED_EXEC_DIR/state-change/world.json for pinned-exec/gen-inputs.mjs"]
fn export_pinned_exec_state_change_world() {
    let sc = sc_setup();
    let m = sc_reconstruct(&sc);
    let (_, consumed_keys) = sc_hist(&sc.w, false);
    preflight(&sc.w, X2, B1, &hash_at(&sc.w, X2 - 1));
    let blocks: Vec<serde_json::Value> = m
        .record
        .iter()
        .map(|(x, prior, post)| {
            let mut b = block_json(&sc.w, *x);
            b["prior"] = carried_json(prior, &consumed_keys, &m.spent_keys);
            b["postDigest"] = serde_json::json!(hx(&post.digest()));
            b
        })
        .collect();
    let doc = serde_json::json!({
        "format": "tacit-v2-pinned-exec-world-2",
        "chainBinding": hx(&sc.st.context().chain_binding),
        "parentHash": hex::encode(hash_at(&sc.w, X2 - 1)),
        "openings": openings().iter().map(|(k, (cx, cy))| serde_json::json!({ "key": hx(k), "cx": hx(cx), "cy": hx(cy) })).collect::<Vec<_>>(),
        "blocks": blocks,
    });
    let dir = exec_dir().join("state-change");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("world.json"), serde_json::to_string_pretty(&doc).unwrap()).unwrap();
}

/// A receipt and the input file it names, from `dir`, checked against the receipt's own report of the JS digest.
fn load_executed(dir: &std::path::Path, x: u32, post: ScanReflection) -> ExecutedBlock {
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("receipt-{x}.json"))).unwrap()).unwrap();
    let receipt = ExecutionReceipt {
        elf_sha256: h32(v["elfSha256"].as_str().unwrap()),
        input_sha256: h32(v["inputSha256"].as_str().unwrap()),
        public_values: hex::decode(v["publicValues"].as_str().unwrap().trim_start_matches("0x")).unwrap(),
    };
    let input = std::fs::read(dir.join(format!("input-{x}.json"))).unwrap();
    let js: serde_json::Value = serde_json::from_slice(&input).unwrap();
    let pv = ReflectionPublicValues::decode(&receipt.public_values).unwrap();
    assert_eq!(hx(&pv.new_digest), js["newDigest"].as_str().unwrap().to_lowercase(), "guest newDigest == JS assembler newDigest ({x})");
    assert_eq!(pv.new_digest, post.digest(), "guest newDigest == independently reconstructed post-state ({x})");
    ExecutedBlock { receipt, input, post }
}

fn assert_pinned_elf() {
    let elf_path = std::env::var("REFLECT_ELF").unwrap_or_else(|_| concat!(env!("CARGO_MANIFEST_DIR"), "/../elf/reflection-prover").to_string());
    assert_eq!(cxfer_core::sha256(&std::fs::read(&elf_path).unwrap()), PINNED_REFLECTION_ELF_SHA256, "REFLECT_ELF is not the pinned ELF");
}

#[test]
#[ignore = "acceptance: needs receipts from reflect-execute-v2 in $PINNED_EXEC_DIR"]
fn pinned_elf_receipts_drive_a_v2_cycle() {
    assert_pinned_elf();
    let w = pinned_world();
    let (st, tr) = settled_at_s3(&w);
    let mut cur = st.scan().clone();
    let mut real = vec![];
    for x in P1..=PN {
        // A coinbase-only block folds nothing: the reconstructed post-state is the prior at the new height.
        let mut post = cur.clone();
        post.height = x as u64;
        real.push(load_executed(&exec_dir(), x, post.clone()));
        cur = post;
    }
    let (s, _, ev) = run_pinned(&w, &st, &tr, real.clone()).unwrap();
    assert!(!ev.is_proof_authenticated());
    let tr2 = settle_cycle(&tr, &s, &relay(&w, PN)).unwrap();
    assert_eq!(s.state().authorize_recovery(&tr2.digest()), Err(V2Error::RecoveryDisabled));
    let mut swapped = real.clone();
    swapped.swap(0, 1);
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, swapped)), Some(ExecError::PriorDigest));
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, real[1..].to_vec())), Some(ExecError::PriorDigest));
    let mut extra = real.clone();
    extra.push(real[0].clone());
    assert!(exec_err(run_pinned(&w, &st, &tr, extra)).is_some());
    let mut sub = real.clone();
    sub[0].input = real[1].input.clone();
    assert_eq!(exec_err(run_pinned(&w, &st, &tr, sub)), Some(ExecError::InputDigest));
}

#[test]
#[ignore = "acceptance: needs receipts from reflect-execute-v2 in $PINNED_EXEC_DIR/state-change"]
fn pinned_elf_receipts_drive_the_state_changing_cycle() {
    assert_pinned_elf();
    let dir = exec_dir().join("state-change");
    let sc = sc_setup();
    let rec = sc_reconstruct(&sc).record;
    let real: Vec<ExecutedBlock> = rec.iter().map(|(x, _, post)| load_executed(&dir, *x, post.clone())).collect();
    let (hist, _) = sc_hist(&sc.w, false);
    let (s, rep, ev) = sc_run(&sc, &hist, real.clone()).unwrap();
    assert!(!ev.is_proof_authenticated());
    assert_eq!((rep.blocks, s.state().scan().digest()), (6, rec[3].2.digest()));
    let tr2 = settle_cycle(&sc.tr, &s, &relay(&sc.w, B1)).unwrap();
    assert_eq!(s.state().authorize_recovery(&tr2.digest()), Err(V2Error::RecoveryDisabled));
    // The guest committed the spend: N2's nullifier in the spent root, one more spent count, no cBTC or other effect.
    let pv = ReflectionPublicValues::decode(&real[3].receipt.public_values).unwrap();
    assert_eq!((pv.spent_root, pv.consumed_count), (rec[3].2.spent_root, 1));
    assert_ne!(pv.spent_root, rec[3].1.spent_root);
    // Real receipts out of order, without A2's inserts, or failing after binding: refused, then the retry settles.
    let mut swapped = real.clone();
    swapped.swap(2, 3);
    assert!(exec_err(sc_run(&sc, &hist, swapped)).is_some());
    let (bad, _) = sc_hist(&sc.w, true);
    assert!(matches!(sc_run(&sc, &bad, real.clone()), Err(PinnedCycleError::Transition { exec: None, .. })));
    assert!(sc_run(&sc, &hist, real).is_ok());
}
