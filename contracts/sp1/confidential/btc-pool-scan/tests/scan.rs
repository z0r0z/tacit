//! A2: the pool scan over complete, authenticated blocks. Real data: the A1 fixture and parity fixture (real Halo2-KZG
//! proofs, boundaries, kernels) on the authentic VOA long history. The prover's witnesses are built from public data
//! by `Prover`, which follows the canonical replay's recorded decisions to know which inserts land; the scan must
//! reach exactly those decisions from the blocks alone.

mod harness;

use harness::*;

// ───────────────────────────── the real history ─────────────────────────────

#[test]
fn the_whole_history_from_complete_blocks() {
    let w = named(&MAIN.map(|n| (n, h_of(n))));
    let mut p = Prover::new();
    let steps = main_history(&w, &mut p);
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).expect("the real history scans");
    assert_eq!(r.blocks, 6);
    assert_eq!(accepted(&r), vec![true; 5], "S1, X1, S2, X2, S3: every decision the canonical replay made");
    assert!(r.decisions.iter().filter(|d| d.opcode == 0x6c).all(|d| d.backed == Some(true)));
    assert_eq!((r.credited_exits, r.unbacked_exits), (2, 0));
    assert_eq!(hex::encode(s.tree.root), blk("S3")["rootAfter"].as_str().unwrap(), "note-tree root == the replay's");
    assert_eq!(s.voa, p.voa.state());
    assert_eq!(s.consumed_root, provenance_voa::consumed_root(&Prover::acc(&p.consumed)));
    assert!(s.latched.is_empty());
    assert_eq!(s.next_height, h_of("S3") + 1);
}

// ───────────────────────────── completeness ─────────────────────────────

#[test]
fn an_envelope_cannot_be_left_out_or_a_refused_one_put_in_its_place() {
    // X1alt spends alice's note again; the replay refused it. In complete blocks after X1 it is refused here too, with
    // the nullifier's membership as the forced witness.
    let mut list: Vec<(&str, u32)> = MAIN.map(|n| (n, h_of(n))).to_vec();
    list.push(("X1alt", blk("X1alt")["height"].as_u64().unwrap() as u32));
    let w = named(&list);
    let mut p = Prover::new();
    let mut steps = main_history(&w, &mut p);
    steps.extend(p.steps(&w, h_of("S3") + 1, w.last, &[false]));
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    let last = r.decisions.last().unwrap();
    assert_eq!(last.outcome, Outcome::Rejected("nullifier already spent"));
    assert_eq!(r.credited_exits, 2, "X1alt's exit is not credited");
    // The prover cannot claim the nullifier is fresh instead.
    let mut p2 = Prover::new();
    let mut steps2 = main_history(&w, &mut p2);
    let mut lie = p2.clone();
    lie.nfs.clear();
    steps2.extend(lie.steps(&w, h_of("S3") + 1, w.last, &[true]));
    let mut s = genesis();
    let e = apply(&mut s, &ctx(&w), &steps2).expect_err("a fresh witness for a spent nullifier");
    invalid_with(e, "insert witness invalid");
    // Leaving X1 out of its block: the block is incomplete, whatever else the batch holds.
    let w = named(&MAIN.map(|n| (n, h_of(n))));
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, START, &[true]));
    let x1h = h_of("X1");
    let mut b = w.body[&x1h].clone();
    b.remove(1);
    steps.push(Step::Block(ScanBlock { height: x1h, txs: b, witnesses: vec![] }));
    invalid_with(refused(&genesis(), &w, &steps), "not the complete block");
    // Skipping X1's block: blocks are contiguous.
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, START, &[true]));
    steps.extend(p.steps(&w, h_of("S2"), h_of("S2"), &[true]));
    invalid_with(refused(&genesis(), &w, &steps), "not the next height");
}

#[test]
fn incomplete_or_altered_blocks_are_refused() {
    let w = named(&[("S1", START)]);
    let base = |f: &dyn Fn(&mut Vec<Vec<u8>>)| {
        let mut p = Prover::new();
        let mut steps = p.long_history();
        let mut sb = p.steps(&w, START, START, &[true]);
        if let Step::Block(b) = &mut sb[0] {
            f(&mut b.txs);
        }
        steps.extend(sb);
        refused(&genesis(), &w, &steps)
    };
    invalid_with(base(&|t| t.push(common::build_reveal_tx(&[0x22], &[5; 32], 1))), "not the complete block");
    invalid_with(base(&|t| t.swap(0, 1)), "not the complete block");
    // The carrier's witness changed (the txid ignores it): the coinbase's BIP141 commitment no longer matches.
    invalid_with(base(&|t| { let n = t[1].len(); t[1][n - 60] ^= 1; }), "witness commitment mismatch");
    // A block above the header chain's tip.
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, START, &[true]));
    steps.push(Step::Block(ScanBlock { height: START + 1, txs: w.body[&START].clone(), witnesses: vec![] }));
    invalid_with(refused(&genesis(), &w, &steps), "outside the header chain");
    // One witness too many or too few.
    let mut p = Prover::new();
    let mut steps = p.long_history();
    let mut sb = p.steps(&w, START, START, &[true]);
    if let Step::Block(b) = &mut sb[0] {
        let extra = b.witnesses[0].clone();
        b.witnesses.push(extra);
    }
    steps.extend(sb);
    invalid_with(refused(&genesis(), &w, &steps), "more witnesses than envelopes");
    let mut p = Prover::new();
    let mut steps = p.long_history();
    let mut sb = p.steps(&w, START, START, &[true]);
    if let Step::Block(b) = &mut sb[0] {
        b.witnesses.clear();
    }
    steps.extend(sb);
    invalid_with(refused(&genesis(), &w, &steps), "a shield witness expected");
}

// ───────────────────────────── backing ─────────────────────────────

#[test]
fn a_prover_cannot_forge_a_backing_failure() {
    let w = named(&[("S1", START)]);
    let mut p = Prover::new();
    let _ = p.long_history();
    let key = {
        let tx = parse_tx(&tx_of("S1")).unwrap();
        outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
    };
    let (asset, c) = p.notes[&key];
    let honest = p.input(&key);
    let InputWitness::Voa { member, .. } = honest.clone() else { panic!() };
    // Absent from the VOA (to make the shield undecidable or the input unbacked): the absence does not verify.
    let lies = vec![
        ("unknown", InputWitness::Unknown { voa_absent: fake_absence(&key), exits_absent: Prover::absence(&p.exits, &key) }),
        ("consumed", InputWitness::Voa { member: member.clone(), consumed: Consumed::Yes { next: [0; 32], index: 1, path: vec![[0; 32]; 32] } }),
        ("an unbacked exit", InputWitness::UnbackedExit { voa_absent: fake_absence(&key), member: Member { asset, commitment: c, next: [0; 32], index: 1, path: vec![[0; 32]; 32] } }),
        ("another asset", InputWitness::Voa { member: Member { asset: [0xbb; 32], ..member.clone() }, consumed: Consumed::Fresh(imt_absent_insert(&ImtAccumulator::new(), &key)) }),
    ];
    for (what, lie) in lies {
        let mut steps: Vec<Step> = Prover::new().long_history();
        steps.push(Step::Block(ScanBlock { height: START, txs: w.body[&START].clone(), witnesses: vec![EventWitness::Shield { inputs: vec![lie] }] }));
        let e = refused(&genesis(), &w, &steps);
        assert!(matches!(e, ScanError::Invalid(_)), "{what}: {e:?}");
    }
    // The honest witness decides it: accepted and backed.
    let mut steps: Vec<Step> = Prover::new().long_history();
    steps.push(Step::Block(ScanBlock { height: START, txs: w.body[&START].clone(), witnesses: vec![EventWitness::Shield { inputs: vec![honest] }] }));
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[0].backed, Some(true));
    assert!(s.latched.is_empty());
}
/// An absence of the note from a VOA that lacks it (every long-history entry but the last): valid for that VOA, not
/// for the real one.
fn fake_absence(key: &[u8; 32]) -> Absence {
    let mut v = VoaAccumulator::new();
    let ch = chain();
    for k in 1..=257 {
        v.record(&ch.entry(k));
    }
    Prover::absence(&v, key)
}

#[test]
fn a_fast_lane_consumed_input_latches_its_asset_and_exits_stop_being_credited() {
    // The fast lane retired S1's input before the shield (its Bitcoin output stayed spendable). The pool accepted the
    // shield (its validator does not see Ethereum): an accepted, authenticated, unbacked input. TAC latches.
    let w = named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("S2", h_of("S2"))]);
    let key = {
        let tx = parse_tx(&tx_of("S1")).unwrap();
        outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
    };
    let mut p = Prover::new();
    p.consumed.push(key);
    let mut s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&p.consumed)), 2, None);
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, h_of("S2"), &[true, true, true]));
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(accepted(&r), vec![true, true, true], "protocol acceptance is unchanged");
    assert_eq!(r.decisions[0].backed, Some(false));
    assert_eq!(s.latched, vec![tac()]);
    assert_eq!((r.credited_exits, r.unbacked_exits), (0, 1), "X1's exit is recorded, never credited");
    // S2 reshields that exit: accepted (the pool knows its exits), from the unbacked set, nothing consumed.
    assert_eq!(r.decisions[2].backed, Some(false));
    let x1 = compute_txid(&tx_of("X1")).unwrap();
    assert!(!Prover::in_set(&p.voa, &outpoint_key(&x1, 1)) && Prover::in_set(&p.exits, &outpoint_key(&x1, 1)));
    assert_eq!(s.voa, p.voa.state());
    // The latch is committed and sticky: a resumed state without it is refused.
    let d = s.digest();
    let mut cleared = s.clone();
    cleared.latched.clear();
    assert!(cleared.resume(&d).is_err());
}

#[test]
fn the_successor_rule_refuses_ineligible_inputs_from_its_activation_height() {
    // Same blocks as the latch test: S1's input was retired on the fast lane, X1 exits S1's note, S2 reshields X1's exit.
    let w = named(&[("S1", h_of("S1")), ("X1", h_of("X1")), ("S2", h_of("S2"))]);
    let key = {
        let tx = parse_tx(&tx_of("S1")).unwrap();
        outpoint_key(&tx.inputs[1].0, tx.inputs[1].1)
    };
    let run = |activation: Option<u32>, expect: &[bool]| {
        let mut p = Prover::new();
        p.consumed.push(key);
        let mut s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&p.consumed)), 2, activation);
        let mut steps = p.long_history();
        steps.extend(p.steps(&w, START, h_of("S2"), expect));
        let r = apply(&mut s, &ctx(&w), &steps).unwrap();
        assert_eq!(s.voa, p.voa.state());
        (s, r)
    };
    const INELIGIBLE: Outcome = Outcome::Rejected("input is not reflection-eligible (successor rule)");

    // Historical semantics are preserved below the activation height: all three accepted, TAC latched.
    let (s, r) = run(Some(h_of("S2") + 1), &[true, true, true]);
    assert_eq!(accepted(&r), vec![true, true, true]);
    assert_eq!(s.latched, vec![tac()]);
    let (s_none, _) = run(None, &[true, true, true]);
    assert_eq!((s_none.tree.clone(), s_none.latched.clone(), s_none.consumed_root), (s.tree.clone(), s.latched.clone(), s.consumed_root));

    // Activation at S2: S1 and X1 keep their historical outcome; S2's input is an unbacked exit, refused.
    let (s, r) = run(Some(h_of("S2")), &[true, true, false]);
    assert_eq!(r.decisions[2].outcome, INELIGIBLE);
    assert_eq!(r.decisions[2].backed, None);
    assert_eq!(s.latched, vec![tac()], "the pre-activation latch is sticky");

    // Activation at S1: the fast-lane-consumed note is refused through the shared consumed set. Nothing is appended, so
    // X1's proof (anchored at a root with S1's notes) fails and S2's input is unknown, refused too. No latch trips.
    let (s, r) = run(Some(h_of("S1")), &[false, false, false]);
    assert_eq!(r.decisions[0].outcome, INELIGIBLE);
    assert_eq!(r.decisions[2].outcome, INELIGIBLE);
    assert!(s.latched.is_empty(), "under the successor rule a shield can never trip a latch");
    assert_eq!(s.tree.size, 0);
    assert_eq!(s.consumed_slots, 2, "a refused shield consumes nothing");
}

#[test]
fn a_fresh_witness_cannot_hide_a_fast_lane_consume() {
    // Under the successor rule the consumed set decides eligibility, so the prover would like to present a consumed
    // note as fresh. Take the honest batch (S1's input consumed) and swap in the fresh insert that would be valid if the
    // fast lane had not consumed it: it does not verify against the shared root, and the batch aborts.
    let w = named(&[("S1", h_of("S1"))]);
    let tx = parse_tx(&tx_of("S1")).unwrap();
    let key = outpoint_key(&tx.inputs[1].0, tx.inputs[1].1);
    let mut honest = Prover::new();
    honest.consumed.push(key);
    let mut steps = honest.long_history();
    steps.extend(honest.steps(&w, START, START, &[false]));
    let mut unaware = Prover::new();
    let _ = unaware.long_history();
    let forged = unaware.steps(&w, START, START, &[true]);
    let (Some(Step::Block(f)), Some(Step::Block(h))) = (forged.into_iter().last(), steps.last_mut()) else { panic!() };
    assert!(matches!(&f.witnesses[0], EventWitness::Shield { inputs } if matches!(&inputs[0], InputWitness::Voa { consumed: Consumed::Fresh(_), .. })));
    h.witnesses = f.witnesses;
    let s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&[key])), 2, Some(START));
    // The honest batch is accepted as a refusal; the forged one aborts.
    let mut ok = s.clone();
    let mut honest_steps = Prover::new();
    honest_steps.consumed.push(key);
    let mut hs = honest_steps.long_history();
    hs.extend(honest_steps.steps(&w, START, START, &[false]));
    let r = apply(&mut ok, &ctx(&w), &hs).unwrap();
    assert_eq!(r.decisions[0].outcome, Outcome::Rejected("input is not reflection-eligible (successor rule)"));
    match refused(&s, &w, &steps) {
        ScanError::Invalid(m) => assert!(m.contains("insert witness invalid"), "{m}"),
        e => panic!("{e:?}"),
    }
}

#[test]
fn the_activation_height_is_committed() {
    let a = ScanState::genesis(START, provenance_voa::consumed_root(&ImtAccumulator::new()), 1, Some(START + 10));
    for other in [None, Some(START + 9), Some(START + 11)] {
        let mut b = a.clone();
        b.activation = other;
        assert_ne!(b.digest(), a.digest());
        assert!(b.resume(&a.digest()).is_err(), "a batch cannot resume under another rule");
    }
    let mut none = a.clone();
    none.activation = None;
    let mut zero = a.clone();
    zero.activation = Some(0);
    assert_ne!(none.digest(), zero.digest(), "absent and height 0 are distinct");
}

#[test]
fn latches_are_per_asset() {
    // The fast lane retired T's output before S3 shielded it: TAC latches at S3 (its earlier exits stay credited). Asset
    // B's shield and exit, later, are backed and credited: one asset's failure does not touch another's.
    let (hsb, hxb) = (px()["heights"]["SB"].as_u64().unwrap() as u32, px()["heights"]["XB"].as_u64().unwrap() as u32);
    let mut list: Vec<(&str, u32)> = MAIN.map(|n| (n, h_of(n))).to_vec();
    list.push(("SB", hsb));
    list.push(("XB", hxb));
    let w = named(&list);
    let t_out = outpoint_key(&compute_txid(&tx_of("T")).unwrap(), 0);
    let mut p = Prover::new();
    p.consumed.push(t_out);
    let mut s = ScanState::genesis(START, provenance_voa::consumed_root(&Prover::acc(&p.consumed)), 2, None);
    // B's note is a reflection-tracked note (the scan hook, doc §6.2).
    let ob = outpoint_key(&h32(px()["ob"]["txid"].as_str().unwrap()), 0);
    let b_asset = h32(px()["assetB"].as_str().unwrap());
    let c = h33(px()["ob"]["commitment"].as_str().unwrap());
    let fw = p.record_voa(ob, b_asset, c);
    provenance_voa::fold_scan(&mut s.voa, &VoaEntry { outpoint: ob, asset: b_asset, commitment_hash: commitment_hash_compressed(&c).unwrap() }, 0, &fw).unwrap();
    let mut steps = main_history(&w, &mut p);
    steps.extend(p.steps(&w, h_of("S3") + 1, hxb, &[true, true]));
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(accepted(&r), vec![true; 7]);
    let s3 = r.decisions.iter().find(|d| d.height == h_of("S3")).unwrap();
    assert_eq!(s3.backed, Some(false), "S3's input was consumed on the fast lane");
    assert_eq!(s.latched, vec![tac()]);
    let sb = r.decisions.iter().find(|d| d.height == hsb).unwrap();
    assert_eq!(sb.backed, Some(true));
    assert_eq!((r.credited_exits, r.unbacked_exits), (3, 0), "E1 and E2 (before the latch) and B's exit");
    let xb = compute_txid(&tx_of("XB")).unwrap();
    assert!(Prover::in_set(&p.voa, &outpoint_key(&xb, 0)), "B's exit is credited");
    assert_eq!(s.voa, p.voa.state());
}

#[test]
fn an_unknown_input_halts_unless_the_shield_is_refused_anyway() {
    // No checkpoints: S1's input is outside the reflection's knowledge.
    let w = named(&[("S1", START)]);
    let mut p = Prover::new();
    let steps = p.steps(&w, START, START, &[true]);
    match refused(&genesis(), &w, &steps) {
        ScanError::Halt { height, reason, .. } => {
            assert_eq!(height, START);
            assert!(reason.contains("undecidable"));
        }
        e => panic!("{e:?}"),
    }
    // Under the successor rule the same shield is refused (no leaves), not undecidable.
    let mut s = genesis();
    s.activation = Some(START);
    let r = apply(&mut s, &ctx(&w), &Prover::new().steps(&w, START, START, &[false])).unwrap();
    assert_eq!(r.decisions[0].outcome, Outcome::Rejected("input is not reflection-eligible (successor rule)"));
    assert_eq!(s.tree.size, 0);
    // A proof that does not verify decides it: refused, whatever the input.
    let mut bad = tx_of("S1");
    let sh = parse_shield(&input_envelope(&parse_tx(&bad).unwrap(), 0).unwrap()).unwrap();
    let o = bad.windows(8).position(|x| x == &sh.proof[900..908]).unwrap();
    bad[o] ^= 1;
    let w = world(&[(START, vec![bad])]);
    let mut p = Prover::new();
    let steps = p.steps(&w, START, START, &[false]);
    let mut s = genesis();
    let r = apply(&mut s, &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[0].outcome, Outcome::Rejected("proof does not verify"));
    assert_eq!(s.tree.size, 0);
}

// ───────────────────────────── parity with the canonical replay ─────────────────────────────

#[test]
fn every_parity_world_reaches_the_replays_decisions() {
    for (name, needs_b) in [("bindWant", false), ("wantThenExit", false), ("exitThenWant", false), ("vin0Transparent", false), ("shieldCarrier", false), ("crossAsset", false), ("secondAsset", true)] {
        let wv = &px()["worlds"][name];
        let list: Vec<(String, u32)> = wv["blocks"].as_array().unwrap().iter().map(|b| (b[0].as_str().unwrap().to_string(), b[1].as_u64().unwrap() as u32)).collect();
        let w = world(&list.iter().map(|(n, h)| (*h, vec![tx_of(n)])).collect::<Vec<_>>());
        let want: Vec<bool> = wv["decisions"].as_array().unwrap().iter().map(|d| d["accepted"].as_bool().unwrap()).collect();
        let mut p = Prover::new();
        let mut s = genesis();
        if needs_b {
            let ob = outpoint_key(&h32(px()["ob"]["txid"].as_str().unwrap()), 0);
            let b_asset = h32(px()["assetB"].as_str().unwrap());
            let c = h33(px()["ob"]["commitment"].as_str().unwrap());
            let fw = p.record_voa(ob, b_asset, c);
            provenance_voa::fold_scan(&mut s.voa, &VoaEntry { outpoint: ob, asset: b_asset, commitment_hash: commitment_hash_compressed(&c).unwrap() }, 0, &fw).unwrap();
        }
        let mut steps = p.long_history();
        let t_h = list.iter().find(|(n, _)| n == "T").map(|x| x.1);
        match t_h {
            Some(th) => {
                // the main history's four decisions up to T, then T's checkpoint, then the rest
                steps.extend(p.steps(&w, START, th, &want[..4]));
                steps.push(p.checkpoint_t(&w));
                steps.extend(p.steps(&w, th + 1, w.last, &want[4..]));
            }
            None => steps.extend(p.steps(&w, START, w.last, &want)),
        }
        let r = apply(&mut s, &ctx(&w), &steps).unwrap_or_else(|e| panic!("{name}: {e:?}"));
        assert_eq!(accepted(&r), want, "{name}: decisions differ from the canonical replay");
        assert_eq!(hex::encode(s.tree.root), wv["rootAfter"].as_str().unwrap(), "{name}: note-tree root");
    }
}

// ───────────────────────────── aggregates ─────────────────────────────

/// A carrier like the generators': vin 0 reveals `env0`; each later input may reveal an envelope.

fn covered_run(aggs: &[Vec<u8>], activation: Option<u32>) -> (Result<Report, ScanError>, ScanState, Prover) {
    let w = covered_world(aggs);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, h_of("X1") + 1, &[true, false, true]));
    let mut s = genesis();
    s.activation = activation;
    let r = apply(&mut s, &ctx(&w), &steps);
    (r, s, p)
}

#[test]
fn aggregate_syntax_is_the_replays() {
    assert_eq!(parse_aggregate(&agg_env(1, 1, 1)).map(|a| (a.wrap, a.n, a.proof.len())), Some((1, 1, 1)));
    assert!(parse_aggregate(&agg_env(2, 255, AGG_PROOF_MAX)).is_some());
    let mut trailing = agg_env(1, 1, 8);
    trailing.push(0);
    let mut short = agg_env(1, 1, 8);
    short.pop();
    for (name, e) in [
        ("zero-length proof", agg_env(1, 1, 0)),
        ("wrap 0", agg_env(0, 1, 8)),
        ("wrap 3", agg_env(3, 1, 8)),
        ("n 0", agg_env(1, 0, 8)),
        ("proof longer than AGG_PROOF_MAX", agg_env(1, 1, AGG_PROOF_MAX + 1)),
        ("trailing byte", trailing),
        ("truncated proof", short),
        ("header only", vec![0x6e, 1, 1, 1]),
        ("another opcode", { let mut e = agg_env(1, 1, 8); e[0] = 0x6d; e }),
    ] {
        assert!(parse_aggregate(&e).is_none(), "{name}");
    }
}

#[test]
fn a_malformed_aggregate_is_refused_and_later_blocks_replay() {
    // The finding: a zero-length aggregate halted the scan; the replay does not read it as an aggregate at all.
    for (name, agg) in [("zero-length proof", agg_env(1, 1, 0)), ("wrap 0", agg_env(0, 1, 8)), ("n 0", agg_env(1, 0, 8)), ("too long", agg_env(1, 1, AGG_PROOF_MAX + 1))] {
        let (r, s, p) = covered_run(&[agg], None);
        let r = r.unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let out: Vec<Outcome> = r.decisions.iter().map(|d| d.outcome.clone()).collect();
        assert_eq!(out, vec![Outcome::Accepted, Outcome::Rejected("proofless spend without an aggregate"), Outcome::Rejected("non-canonical envelope"), Outcome::Accepted], "{name}");
        assert_eq!(r.credited_exits, 1, "{name}: only the real X1's exit");
        assert_eq!(s.next_height, h_of("X1") + 2, "{name}");
        assert_eq!(s.voa, p.voa.state(), "{name}");
    }
}

#[test]
fn carrier_level_aggregate_refusals_need_no_verifier() {
    let n2 = covered_run(&[agg_env(1, 2, 8)], None).0.unwrap();
    assert_eq!(n2.decisions[1].outcome, Outcome::Rejected("aggregate n differs from the proofless spends"));
    assert_eq!(n2.decisions[2].outcome, Outcome::Rejected("aggregate n differs from the proofless spends"));
    let two = covered_run(&[agg_env(1, 1, 8), agg_env(2, 1, 8)], None).0.unwrap();
    assert_eq!(two.decisions[1].outcome, Outcome::Rejected("more than one aggregate in the carrier"));
    assert_eq!((&two.decisions[2].outcome, &two.decisions[3].outcome), (&Outcome::Rejected("more than one aggregate in the carrier"), &Outcome::Rejected("more than one aggregate in the carrier")));
    assert_eq!(two.decisions[4].outcome, Outcome::Accepted);
    // A covered spend anchored outside the window: its publics are not derivable, so the aggregate is refused too.
    let (proofless, outs) = proofless_x1();
    let late = h_of("S1") + ANCHOR_WINDOW + 1;
    let covered = carrier(&proofless, &[([0x78; 32], 0, Some(agg_env(1, 1, 8)))], &outs);
    let w = world(&[(h_of("S1"), vec![tx_of("S1")]), (late, vec![covered])]);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, late, &[true, false]));
    let r = apply(&mut genesis(), &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[1].outcome, Outcome::Rejected("h_anchor outside window"));
    assert_eq!(r.decisions[2].outcome, Outcome::Rejected("a covered spend has no derivable public inputs"));
}

#[test]
fn a_potentially_valid_aggregate_halts_the_historical_scan_atomically() {
    // One canonical aggregate whose n and publics fit: the live pool decides it by verifying the wrapped proof, which
    // this scan cannot do. Nothing of the batch is kept, including the blocks before the carrier.
    let (r, s, _) = covered_run(&[agg_env(1, 1, 260)], None);
    match r {
        Err(ScanError::Halt { height, vin, reason, .. }) => {
            assert_eq!((height, vin), (h_of("X1"), 1));
            assert!(reason.contains("aggregate"), "{reason}");
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(s.digest(), genesis().digest(), "the batch is atomic");
}

#[test]
fn from_the_successor_activation_height_an_unresolved_aggregate_is_refused() {
    // Synchronized rule: from the activation height the successor pool refuses aggregate-covered spends, and so does
    // the scan. Its spend creates no exit, credited or not, and later blocks replay.
    let (r, s, p) = covered_run(&[agg_env(1, 1, 260)], Some(h_of("X1")));
    let r = r.unwrap();
    let out: Vec<Outcome> = r.decisions.iter().map(|d| d.outcome.clone()).collect();
    assert_eq!(out, vec![Outcome::Accepted, Outcome::Rejected(AGG_SUCCESSOR_REFUSAL), Outcome::Rejected(AGG_SUCCESSOR_REFUSAL), Outcome::Accepted]);
    assert_eq!((r.credited_exits, r.unbacked_exits), (1, 0));
    assert_eq!(s.voa, p.voa.state());
    // One block below the activation height the historical rule still applies: the same carrier halts.
    assert!(matches!(covered_run(&[agg_env(1, 1, 260)], Some(h_of("X1") + 1)).0, Err(ScanError::Halt { .. })));
}

#[test]
fn a_proofless_spend_without_an_aggregate_is_refused() {
    let (proofless, outs) = proofless_x1();
    let w = world(&[(h_of("S1"), vec![tx_of("S1")]), (h_of("X1"), vec![carrier(&proofless, &[], &outs)])]);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    steps.extend(p.steps(&w, START, h_of("X1"), &[true, false]));
    let r = apply(&mut genesis(), &ctx(&w), &steps).unwrap();
    assert_eq!(r.decisions[1].outcome, Outcome::Rejected("proofless spend without an aggregate"));
}

// ───────────────────────────── state across batches ─────────────────────────────

#[test]
fn state_substitution_across_batches_is_refused() {
    let w = named(&MAIN.map(|n| (n, h_of(n))));
    let mut p = Prover::new();
    let steps = main_history(&w, &mut p);
    let mut s = genesis();
    apply(&mut s, &ctx(&w), &steps[..4]).unwrap(); // checkpoints, S1, X1
    let mid = s.clone();
    let d = s.digest();
    s.resume(&d).unwrap();
    apply(&mut s, &ctx(&w), &steps[4..]).unwrap();
    let d2 = s.digest();
    type M = (&'static str, fn(&mut ScanState, &ScanState));
    let cases: Vec<M> = vec![
        ("nullifiers rolled back", |x, a| { x.nf_root = a.nf_root; x.nf_slots = a.nf_slots; }),
        ("consumed set rolled back", |x, a| { x.consumed_root = a.consumed_root; x.consumed_slots = a.consumed_slots; }),
        ("VOA rolled back", |x, a| x.voa = a.voa),
        ("position rewound", |x, a| x.next_height = a.next_height),
        ("latch added", |x, _| x.latched = vec![[1; 32]]),
        ("unbacked exits changed", |x, _| x.unbacked_exits.count += 1),
        ("start height", |x, _| x.start_height += 1),
        ("tree size", |x, _| x.tree.size += 1),
    ];
    for (what, f) in cases {
        let mut x = s.clone();
        f(&mut x, &mid);
        assert_ne!(x.digest(), d2, "{what}");
        assert!(x.resume(&d2).is_err(), "{what}");
    }
    // A structurally impossible state is refused before any block is read.
    let mut bad = s.clone();
    bad.latched = vec![[2; 32], [1; 32]];
    invalid_with(refused(&bad, &w, &[]), "latch set not strictly sorted");
}

#[test]
fn the_header_chain_is_the_relay_anchored_one() {
    // A block whose transactions are complete for a different (re-mined) header is not this chain's block.
    let w = named(&[("S1", START)]);
    let other = named(&[("X1", START)]);
    let mut p = Prover::new();
    let mut steps = p.long_history();
    let txs = other.body[&START].clone();
    steps.push(Step::Block(ScanBlock { height: START, txs, witnesses: vec![] }));
    invalid_with(refused(&genesis(), &w, &steps), "not the complete block");
}
