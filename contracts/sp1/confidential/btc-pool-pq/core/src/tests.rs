use super::*;
use cxfer_core::pedersen_commit_xy;

const ASSET: [u8; 32] = [0xa5; 32];

fn hh(tag: &[u8], seed: u8) -> [u8; 32] {
    h(&[b"pq-pool-test", tag, &[seed]])
}

/// A note this test owns, with every secret derived from one seed.
#[derive(Clone)]
struct Note {
    value: u64,
    blinding: [u8; 32],
    sk_seed: [u8; 32],
    pub_seed: [u8; 32],
    nk: [u8; 32],
    /// Some for one side's view of a kind-2 note: the key above is that side's, the rest is shared.
    joint: Option<JointSlot>,
}

impl Note {
    fn new(value: u64, seed: u8) -> Self {
        Note { value, blinding: hh(b"r", seed), sk_seed: hh(b"sk", seed), pub_seed: hh(b"ps", seed), nk: hh(b"nk", seed), joint: None }
    }
    fn key_auth(&self) -> [u8; 32] {
        auth_wots(&self.pub_seed, &wots_keygen(&self.sk_seed, &self.pub_seed))
    }
    fn auth(&self) -> [u8; 32] {
        input_auth(&self.key_auth(), self.joint.as_ref()).unwrap()
    }
    fn vc(&self) -> [u8; 32] {
        value_commitment(self.value, &self.blinding)
    }
    fn leaf(&self) -> [u8; 32] {
        note_leaf(&ASSET, &self.vc(), &self.auth(), &nk_tag(&self.nk))
    }
    fn output(&self, memo: &[u8]) -> (Output, Opening) {
        (
            Output { vc: self.vc(), auth: self.auth(), nk_tag: nk_tag(&self.nk), memo: memo.to_vec() },
            Opening { value: self.value, blinding: self.blinding },
        )
    }
}

/// A sparse tree over `leaves`, with a path for any index.
struct Tree {
    levels: Vec<Vec<[u8; 32]>>,
    zeros: [[u8; 32]; TREE_DEPTH + 1],
}

impl Tree {
    fn new(leaves: &[[u8; 32]]) -> Self {
        let zeros = tree_zeros();
        let mut levels = vec![leaves.to_vec()];
        for d in 0..TREE_DEPTH {
            let cur = &levels[d];
            let next = (0..(cur.len() + 1) / 2)
                .map(|k| h(&[&cur[2 * k], if 2 * k + 1 < cur.len() { &cur[2 * k + 1] } else { &zeros[d] }]))
                .collect();
            levels.push(next);
        }
        Tree { levels, zeros }
    }
    fn root(&self) -> [u8; 32] {
        if self.levels[0].is_empty() { self.zeros[TREE_DEPTH] } else { self.levels[TREE_DEPTH][0] }
    }
    fn path(&self, index: usize) -> Vec<[u8; 32]> {
        (0..TREE_DEPTH)
            .map(|d| {
                let s = (index >> d) ^ 1;
                *self.levels[d].get(s).unwrap_or(&self.zeros[d])
            })
            .collect()
    }
}

struct Built {
    w: SpendWitness,
    spent: Vec<(Note, usize)>,
}

/// A spend of `spend` (indices into `tree_notes`) into `outs`, with an optional exit of `exit_value`.
fn build(tree_notes: &[Note], spend: &[usize], outs: &[Note], exit_value: Option<u64>, want: Option<Want>) -> Built {
    let leaves: Vec<[u8; 32]> = tree_notes.iter().map(|n| n.leaf()).collect();
    let tree = Tree::new(&leaves);
    let (outputs, mut openings): (Vec<Output>, Vec<Opening>) =
        outs.iter().enumerate().map(|(k, n)| n.output(&vec![k as u8; 40 + k])).unzip();
    let exit = exit_value.map(|v| {
        let blinding = hh(b"exit-r", v as u8);
        let (cx, cy) = pedersen_commit_xy(v, &blinding);
        openings.push(Opening { value: v, blinding });
        Exit { exit_vout: 1, cx, cy, dest_spk_hash: hh(b"spk", 1) }
    });
    let body = Body {
        asset: ASSET,
        h_anchor: 924_000,
        bind: [0u8; BIND_LEN],
        nullifiers: spend.iter().map(|&i| nullifier(&leaves[i], &tree_notes[i].nk, i as u64)).collect(),
        outputs,
        exit,
        want,
    };
    let bytes = body.encode();
    let msg = spend_msg(&bytes);
    let inputs = spend
        .iter()
        .map(|&i| {
            let n = &tree_notes[i];
            SpendInput {
                value: n.value,
                blinding: n.blinding,
                pub_seed: n.pub_seed,
                nk: n.nk,
                leaf_index: i as u64,
                path: tree.path(i),
                sig: wots_sign(&n.sk_seed, &n.pub_seed, &msg),
                joint: n.joint.clone(),
            }
        })
        .collect();
    Built {
        w: SpendWitness { body: bytes, root: tree.root(), inputs, outputs: openings },
        spent: spend.iter().map(|&i| (tree_notes[i].clone(), i)).collect(),
    }
}

fn notes() -> Vec<Note> {
    vec![Note::new(70_000, 1), Note::new(400_000, 2), Note::new(125_000, 3), Note::new(5, 4)]
}

// ---------------------------------------------------------------------------------------------- W-OTS

#[test]
fn wots_signs_and_only_for_its_message() {
    let (sk, ps) = (hh(b"sk", 9), hh(b"ps", 9));
    let pk = wots_keygen(&sk, &ps);
    let m = hh(b"m", 1);
    let sig = wots_sign(&sk, &ps, &m);
    assert_eq!(sig.len(), WOTS_LEN);
    assert_eq!(wots_pk_from_sig(&ps, &m, &sig), Some(pk), "a signature implies its key");
    assert_ne!(wots_pk_from_sig(&ps, &hh(b"m", 2), &sig), Some(pk), "not for another message");
    assert_ne!(wots_pk_from_sig(&hh(b"ps", 8), &m, &sig), Some(pk), "not under another public seed");
    for i in [0usize, 31, 63, 64, 66] {
        let mut bad = sig.clone();
        bad[i][7] ^= 1;
        assert_ne!(wots_pk_from_sig(&ps, &m, &bad), Some(pk), "a flipped byte in chain {i}");
    }
    assert_eq!(wots_pk_from_sig(&ps, &m, &sig[..WOTS_LEN - 1]), None, "a short signature");
}

#[test]
fn wots_signing_is_deterministic() {
    let (sk, ps, m) = (hh(b"sk", 3), hh(b"ps", 3), hh(b"m", 3));
    assert_eq!(wots_sign(&sk, &ps, &m), wots_sign(&sk, &ps, &m));
}

#[test]
fn wots_checksum_digits() {
    // all-zero message: every digit 0, checksum 64·15 = 960 = 0x3c0
    let d = wots_digits(&[0u8; 32]);
    assert!(d[..WOTS_LEN1].iter().all(|&x| x == 0));
    assert_eq!(&d[WOTS_LEN1..], &[0x3, 0xc, 0x0]);
    // all-0xff: every digit 15, checksum 0
    let d = wots_digits(&[0xff; 32]);
    assert!(d[..WOTS_LEN1].iter().all(|&x| x == 15));
    assert_eq!(&d[WOTS_LEN1..], &[0, 0, 0]);
    assert!(wots_digits(&hh(b"m", 5)).iter().all(|&x| x < WOTS_W));
}

#[test]
fn tags_are_prefix_free() {
    let tags = [TAG_LEAF, TAG_NF, TAG_VC, TAG_NK, TAG_AUTH, TAG_PK, TAG_SPEND, TAG_SK];
    for a in tags {
        for b in tags {
            if a != b {
                assert!(!b.starts_with(a), "{:?} is a prefix of {:?}", a, b);
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------- spends

#[test]
fn honest_spends_verify() {
    let ns = notes();
    let cases = [
        build(&ns, &[1], &[Note::new(250_000, 20), Note::new(150_000, 21)], None, None),
        build(&ns, &[0, 2], &[Note::new(100_000, 22), Note::new(90_000, 23), Note::new(5_000, 24)], None, None),
        build(&ns, &[1], &[], Some(400_000), None),
        build(&ns, &[0, 3], &[Note::new(5, 25)], Some(70_000), Some(Want { vout: 2, value: 1_000, spk_hash: hh(b"w", 1) })),
    ];
    for (k, c) in cases.iter().enumerate() {
        let st = verify_spend(&c.w).unwrap_or_else(|e| panic!("case {k}: {e}"));
        assert_eq!(st.root, c.w.root);
        let pv = st.abi_encode();
        assert_eq!(&pv[30..32], &[0, 2]);
        assert_eq!(&pv[32..64], &c.w.root);
        assert_eq!(c.spent.len(), c.w.inputs.len());
    }
}

#[test]
fn body_roundtrips() {
    let ns = notes();
    let c = build(&ns, &[0, 3], &[Note::new(5, 25)], Some(70_000), Some(Want { vout: 2, value: 9, spk_hash: [3; 32] }));
    let b = Body::parse(&c.w.body).unwrap();
    assert_eq!(b.encode(), c.w.body);
}

fn rejects(w: &SpendWitness, want: &str) {
    match verify_spend(w) {
        Ok(_) => panic!("accepted, wanted {want}"),
        Err(e) => assert!(e.contains(want), "wanted {want}, got {e}"),
    }
}

#[test]
fn what_the_relation_refuses() {
    let ns = notes();
    let base = build(&ns, &[1], &[Note::new(250_000, 20), Note::new(150_000, 21)], None, None);

    let mut w = base.w.clone();
    w.inputs[0].sig[5][0] ^= 1;
    rejects(&w, "membership or signature");

    // a signature over a different body, with the body swapped in: implies a different key root
    let other = build(&ns, &[1], &[Note::new(399_999, 30), Note::new(1, 31)], None, None);
    let mut w = base.w.clone();
    w.inputs[0].sig = other.w.inputs[0].sig.clone();
    rejects(&w, "membership or signature");

    let mut w = base.w.clone();
    w.root[0] ^= 1;
    rejects(&w, "membership");

    let mut w = base.w.clone();
    w.outputs[0].value += 1;
    rejects(&w, "output opening");

    // an inflated opening that still matches its commitment is impossible: commit to more, conservation fails
    let infl = build(&ns, &[1], &[Note::new(250_001, 20), Note::new(150_000, 21)], None, None);
    rejects(&infl.w, "conservation");

    let mut w = base.w.clone();
    w.inputs[0].value += 1;
    rejects(&w, "membership");

    let mut w = base.w.clone();
    w.inputs[0].nk[0] ^= 1;
    rejects(&w, "membership");

    let mut w = base.w.clone();
    w.inputs[0].leaf_index |= 1 << 32;
    rejects(&w, "membership");

    let mut w = base.w.clone();
    w.inputs[0].path.pop();
    rejects(&w, "membership");

    let mut w = base.w.clone();
    w.outputs.pop();
    rejects(&w, "output count");

    let mut w = base.w.clone();
    w.body.push(0);
    rejects(&w, "trailing");

    let mut w = base.w.clone();
    w.body[0] = 0x6d;
    rejects(&w, "opcode");

    // a wrong nullifier in the body: the signature covers the body, so it is re-signed honestly here and the
    // nullifier check is what refuses it
    let mut b = Body::parse(&base.w.body).unwrap();
    b.nullifiers[0][0] ^= 1;
    let bytes = b.encode();
    let (n, i) = &base.spent[0];
    let mut w = base.w.clone();
    w.inputs[0].sig = wots_sign(&n.sk_seed, &n.pub_seed, &spend_msg(&bytes));
    w.body = bytes;
    assert_eq!(*i, 1);
    rejects(&w, "nullifier mismatch");

    // the same note twice
    let mut b = Body::parse(&base.w.body).unwrap();
    b.nullifiers.push(b.nullifiers[0]);
    let bytes = b.encode();
    let mut w = base.w.clone();
    w.inputs.push(w.inputs[0].clone());
    w.body = bytes;
    rejects(&w, "repeated nullifier");

    // a memo over the cap
    let mut b = Body::parse(&base.w.body).unwrap();
    b.outputs[0].memo = vec![0; MAX_MEMO + 1];
    rejects(&SpendWitness { body: b.encode(), ..base.w.clone() }, "memo too long");
}

#[test]
fn exit_opening_is_checked() {
    let ns = notes();
    let c = build(&ns, &[1], &[], Some(400_000), None);
    let mut w = c.w.clone();
    w.outputs[0].blinding[0] ^= 1;
    rejects(&w, "exit opening");
}

// ---------------------------------------------------------------------------------------------- joint notes

/// One hash-lock swap's joint note, as each side holds it: B's view spends slot 0 (B's key, N's preimage),
/// N's view spends slot 1 (N's key, B's preimage). Value, blinding and nk are shared; each key is its owner's.
struct Swap {
    b: Note,
    n: Note,
    x_n: [u8; 32],
    x_b: [u8; 32],
}

fn swap(value: u64) -> Swap {
    let (kb, kn) = (Note::new(0, 40), Note::new(0, 41));
    let (x_n, x_b) = (hh(b"xN", 1), hh(b"xB", 1));
    let (blinding, nk) = (hh(b"joint-r", 1), hh(b"joint-nk", 1));
    let side = |k: &Note, slot: u8, preimage: [u8; 32], other: &Note, other_lock: [u8; 32]| Note {
        value,
        blinding,
        nk,
        sk_seed: k.sk_seed,
        pub_seed: k.pub_seed,
        joint: Some(JointSlot { slot, preimage, other_auth: other.key_auth(), other_lock }),
    };
    Swap {
        b: side(&kb, 0, x_n, &kn, hash_lock(&x_b)),
        n: side(&kn, 1, x_b, &kb, hash_lock(&x_n)),
        x_n,
        x_b,
    }
}

const JOINT_INDEX: usize = 4;

fn tree_with(joint_view: &Note) -> Vec<Note> {
    let mut t = notes();
    t.push(joint_view.clone());
    assert_eq!(t.len() - 1, JOINT_INDEX);
    t
}

#[test]
fn joint_note_is_one_leaf_from_either_side() {
    let s = swap(300_000);
    let (kb, kn) = (Note::new(0, 40), Note::new(0, 41));
    let want = auth_joint(&kb.key_auth(), &hash_lock(&s.x_n), &kn.key_auth(), &hash_lock(&s.x_b));
    assert_eq!(s.b.auth(), want);
    assert_eq!(s.n.auth(), want);
    assert_eq!(s.b.leaf(), s.n.leaf());
    assert_ne!(want, kb.key_auth(), "kind 2 never equals the kind-1 authority of one of its keys");
}

#[test]
fn joint_note_spends_by_either_slot_and_only_once() {
    let s = swap(300_000);
    let sweep = build(&tree_with(&s.b), &[JOINT_INDEX], &[Note::new(300_000, 50)], None, None);
    let recover = build(&tree_with(&s.n), &[JOINT_INDEX], &[Note::new(300_000, 51)], None, None);
    assert_eq!(sweep.w.root, recover.w.root, "both sides see one tree");
    verify_spend(&sweep.w).expect("B sweeps with x_N");
    verify_spend(&recover.w).expect("N recovers with x_B");
    // one leaf, one nullifier: whichever lands first, the other is a double spend
    assert_eq!(Body::parse(&sweep.w.body).unwrap().nullifiers, Body::parse(&recover.w.body).unwrap().nullifiers);
}

fn slot(w: &mut SpendWitness) -> &mut JointSlot {
    w.inputs[0].joint.as_mut().unwrap()
}

#[test]
fn joint_note_refuses() {
    let s = swap(300_000);
    let base = build(&tree_with(&s.b), &[JOINT_INDEX], &[Note::new(300_000, 50)], None, None);
    let msg = spend_msg(&base.w.body);

    // B's own preimage in B's slot: B always knows x_B, which is exactly why slot 0 wants x_N
    let mut w = base.w.clone();
    slot(&mut w).preimage = s.x_b;
    rejects(&w, "membership");

    let mut w = base.w.clone();
    slot(&mut w).preimage[31] ^= 1;
    rejects(&w, "membership");

    // N always knows x_N: N's key with x_N in B's slot must not spend
    let mut w = base.w.clone();
    w.inputs[0].pub_seed = s.n.pub_seed;
    w.inputs[0].sig = wots_sign(&s.n.sk_seed, &s.n.pub_seed, &msg);
    *slot(&mut w) = JointSlot { slot: 0, preimage: s.x_n, other_auth: s.b.joint.as_ref().unwrap().other_auth, other_lock: hash_lock(&s.x_b) };
    rejects(&w, "membership");

    // B's key moved into N's slot with x_B, which B always knows, and slot 0's true fields as the other slot
    let mut w = base.w.clone();
    *slot(&mut w) = JointSlot { slot: 1, preimage: s.x_b, other_auth: s.n.joint.as_ref().unwrap().other_auth, other_lock: hash_lock(&s.x_n) };
    rejects(&w, "membership");

    let mut w = base.w.clone();
    slot(&mut w).slot = 2;
    rejects(&w, "joint slot");

    // a joint note spent as if it were kind 1
    let mut w = base.w.clone();
    w.inputs[0].joint = None;
    rejects(&w, "membership");

    // a kind-1 note spent as if it were joint
    let k1 = build(&notes(), &[1], &[Note::new(250_000, 20), Note::new(150_000, 21)], None, None);
    let mut w = k1.w.clone();
    w.inputs[0].joint = Some(JointSlot { slot: 0, preimage: s.x_n, other_auth: [0; 32], other_lock: [0; 32] });
    rejects(&w, "membership");
}

// ---------------------------------------------------------------------------------------------- vectors

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn witness_json(w: &SpendWitness) -> serde_json::Value {
    serde_json::json!({
        "body": hx(&w.body),
        "root": hx(&w.root),
        "inputs": w.inputs.iter().map(|i| {
            let mut v = serde_json::json!({
                "value": i.value.to_string(), "blinding": hx(&i.blinding), "pub_seed": hx(&i.pub_seed),
                "nk": hx(&i.nk), "leaf_index": i.leaf_index.to_string(),
                "path": i.path.iter().map(|p| hx(p)).collect::<Vec<_>>(),
                "sig": hx(&i.sig.concat()),
            });
            if let Some(j) = &i.joint {
                v["joint"] = serde_json::json!({ "slot": j.slot, "preimage": hx(&j.preimage), "other_auth": hx(&j.other_auth), "other_lock": hx(&j.other_lock) });
            }
            v
        }).collect::<Vec<_>>(),
        "outputs": w.outputs.iter().map(|o| serde_json::json!({ "value": o.value.to_string(), "blinding": hx(&o.blinding) })).collect::<Vec<_>>(),
    })
}

fn vectors() -> serde_json::Value {
    let ns = notes();
    let sw = swap(300_000);
    let spends = [
        ("pay_1in_2out", build(&ns, &[1], &[Note::new(250_000, 20), Note::new(150_000, 21)], None, None)),
        ("pay_2in_3out", build(&ns, &[0, 2], &[Note::new(100_000, 22), Note::new(90_000, 23), Note::new(5_000, 24)], None, None)),
        ("exit_1in", build(&ns, &[1], &[], Some(400_000), None)),
        ("exit_want_2in", build(&ns, &[0, 3], &[Note::new(5, 25)], Some(70_000), Some(Want { vout: 2, value: 1_000, spk_hash: hh(b"w", 1) }))),
        ("joint_sweep_slot0", build(&tree_with(&sw.b), &[JOINT_INDEX], &[Note::new(300_000, 50)], None, None)),
        ("joint_recover_slot1", build(&tree_with(&sw.n), &[JOINT_INDEX], &[Note::new(300_000, 51)], None, None)),
    ];
    let (kb, kn) = (Note::new(0, 40), Note::new(0, 41));
    let (sk, ps, m) = (hh(b"sk", 9), hh(b"ps", 9), hh(b"m", 1));
    serde_json::json!({
        "description": "btc-pool-pq (DESIGN-btc-pool-pq.md) vectors from btc-pool-pq-core. Hex is big-endian bytes as they appear in a hash preimage or on the wire; on-wire integers inside `body` are little-endian. witness.outputs holds one opening per pool output in body order, then the exit's. `secrets` holds what a wallet would know, so a re-implementation can re-sign and compare bytes.",
        "params": { "opcode": OPCODE, "pv_version": PV_VERSION, "max_in": MAX_IN, "max_out": MAX_OUT, "max_memo": MAX_MEMO, "tree_depth": TREE_DEPTH, "wots_n": WOTS_N, "wots_w": WOTS_W, "wots_len": WOTS_LEN },
        "tags": { "leaf": String::from_utf8_lossy(TAG_LEAF), "nf": String::from_utf8_lossy(TAG_NF), "vc": String::from_utf8_lossy(TAG_VC), "nk": String::from_utf8_lossy(TAG_NK), "auth": String::from_utf8_lossy(TAG_AUTH), "pk": String::from_utf8_lossy(TAG_PK), "spend": String::from_utf8_lossy(TAG_SPEND), "sk": String::from_utf8_lossy(TAG_SK) },
        "empty_root": hx(&tree_zeros()[TREE_DEPTH]),
        "wots": { "sk_seed": hx(&sk), "pub_seed": hx(&ps), "msg": hx(&m), "pk_root": hx(&wots_keygen(&sk, &ps)), "auth": hx(&auth_wots(&ps, &wots_keygen(&sk, &ps))), "sig": hx(&wots_sign(&sk, &ps, &m).concat()) },
        "notes": ns.iter().enumerate().map(|(i, n)| serde_json::json!({
            "index": i, "value": n.value.to_string(), "blinding": hx(&n.blinding), "sk_seed": hx(&n.sk_seed), "pub_seed": hx(&n.pub_seed), "nk": hx(&n.nk),
            "vc": hx(&n.vc()), "auth": hx(&n.auth()), "nk_tag": hx(&nk_tag(&n.nk)), "leaf": hx(&n.leaf()), "nullifier": hx(&nullifier(&n.leaf(), &n.nk, i as u64)),
        })).collect::<Vec<_>>(),
        "joint": {
            "value": "300000", "blinding": hx(&sw.b.blinding), "nk": hx(&sw.b.nk), "leaf_index": JOINT_INDEX,
            "key_b": { "sk_seed": hx(&kb.sk_seed), "pub_seed": hx(&kb.pub_seed), "auth": hx(&kb.key_auth()) },
            "key_n": { "sk_seed": hx(&kn.sk_seed), "pub_seed": hx(&kn.pub_seed), "auth": hx(&kn.key_auth()) },
            "x_n": hx(&sw.x_n), "x_b": hx(&sw.x_b), "lock_n": hx(&hash_lock(&sw.x_n)), "lock_b": hx(&hash_lock(&sw.x_b)),
            "auth": hx(&sw.b.auth()), "leaf": hx(&sw.b.leaf()),
        },
        "spends": spends.iter().map(|(name, c)| serde_json::json!({
            "name": name,
            "witness": witness_json(&c.w),
            "secrets": c.spent.iter().map(|(n, i)| serde_json::json!({ "index": i, "sk_seed": hx(&n.sk_seed) })).collect::<Vec<_>>(),
            "public_values": hx(&verify_spend(&c.w).unwrap().abi_encode()),
        })).collect::<Vec<_>>(),
    })
}

const VECTORS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../../../tests/vectors/btc-pool-pq-vectors.json");

/// PQ_POOL_WRITE_VECTORS=1 regenerates the committed file; otherwise the committed file must match.
#[test]
fn vectors_file() {
    let got = serde_json::to_string_pretty(&vectors()).unwrap() + "\n";
    if std::env::var("PQ_POOL_WRITE_VECTORS").is_ok() {
        std::fs::write(VECTORS, &got).unwrap();
        return;
    }
    let have = std::fs::read_to_string(VECTORS).expect("tests/vectors/btc-pool-pq-vectors.json missing: run with PQ_POOL_WRITE_VECTORS=1");
    assert!(have == got, "committed vectors differ from the relation: regenerate with PQ_POOL_WRITE_VECTORS=1");
}
