use super::*;
use p3_air::check_constraints;

const ETH: u32 = 1;
const TAC: u32 = 2;

fn digest(seed: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1))
}

fn rho(n: u32) -> [F; 3] {
    [F::from_u32(n), F::from_u32(n + 1), F::from_u32(n + 2)]
}

/// Every leaf's path in a tree of `leaves`, and the root.
fn paths(leaves: &[Digest]) -> (Vec<[Digest; DEPTH]>, Digest) {
    let z = zeros();
    let mut levels: Vec<Vec<Digest>> = vec![leaves.to_vec()];
    for d in 0..DEPTH {
        let up = levels[d].chunks(2).map(|p| node(&p[0], p.get(1).unwrap_or(&z[d]))).collect();
        levels.push(up);
    }
    let path = |i: usize| -> [Digest; DEPTH] { core::array::from_fn(|d| *levels[d].get((i >> d) ^ 1).unwrap_or(&z[d])) };
    ((0..leaves.len()).map(path).collect(), levels[DEPTH][0])
}

struct Case {
    inputs: [Option<Input>; 2],
    outputs: [Option<Output>; 2],
    s: Statement,
}

impl Case {
    fn restate(&mut self) {
        let s = &self.s;
        self.s = Statement::of(&self.inputs, &self.outputs, s.root, s.body, s.asset, s.dep, s.exit, s.fee);
    }
}

/// Alice spends her two ETH notes (70 and 30): 60 to bob, 30 back to herself, 10 out of the chain.
fn honest() -> Case {
    let (alice, bob) = (digest(1), digest(2));
    let eth = F::from_u32(ETH);
    let notes = [leaf(&owner_of(&alice), &rho(11), eth, 70), leaf(&owner_of(&alice), &rho(14), eth, 30), leaf(&owner_of(&bob), &rho(17), eth, 5)];
    let (p, root) = paths(&notes);
    let inputs = [
        Some(Input { secret: alice, rho: rho(11), value: 70, index: 0, path: p[0] }),
        Some(Input { secret: alice, rho: rho(14), value: 30, index: 1, path: p[1] }),
    ];
    let outputs = [Some(Output { owner: owner_of(&bob), rho: rho(21), value: 60 }), Some(Output { owner: owner_of(&alice), rho: rho(24), value: 30 })];
    let s = Statement::of(&inputs, &outputs, root, digest(9), eth, 0, 10, 0);
    Case { inputs, outputs, s }
}

/// Whether the constraints hold on the trace the case's witness makes for its statement.
fn holds(c: &Case) -> bool {
    holds_trace(&build(&c.inputs, &c.outputs, &c.s), &c.s)
}

fn holds_trace(t: &RowMajorMatrix<F>, s: &Statement) -> bool {
    let pv = s.public_values();
    let air = SpendAir::default();
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check_constraints(&air, t, &pv))).is_ok()
}

#[test]
fn the_air_permutation_is_the_native_one() {
    let input: [F; 16] = core::array::from_fn(|i| F::from_u32(i as u32 * 7 + 3));
    let row = permutation_row(input);
    assert_eq!(&row[OUT..OUT + 16], &poseidon2().permute(input)[..]);
    assert_eq!(layout().width, PREP_WIDTH);
}

#[test]
fn honest_spends_hold() {
    let c = honest();
    check(&c.inputs, &c.outputs, &c.s).unwrap();
    assert!(holds(&c));

    // a deposit of 1,000,000 TAC units into two notes, no inputs, with a fee of 3 shares
    let tac = F::from_u32(TAC);
    let outputs = [Some(Output { owner: owner_of(&digest(3)), rho: rho(31), value: 999_997 }), None];
    let s = Statement::of(&[None, None], &outputs, [F::ZERO; 8], digest(8), tac, 1_000_000, 0, 3);
    let d = Case { inputs: [None, None], outputs, s };
    check(&d.inputs, &d.outputs, &d.s).unwrap();
    assert!(holds(&d));

    // values that carry across every limb
    let big = (1u64 << 48) + (1 << 32) + (1 << 16) + 7;
    let mut c = honest();
    c.inputs[0].as_mut().unwrap().value = 70;
    c.s.dep = big;
    c.outputs[0].as_mut().unwrap().value = big + 60;
    c.restate();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_ok() && holds(&c));
}

#[test]
fn dishonest_spends_are_refused() {
    let alice = digest(1);
    // more out than in
    let mut c = honest();
    c.outputs[0].as_mut().unwrap().value = 61;
    c.restate();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_err() && !holds(&c));
    // an exit beyond the inputs
    let mut c = honest();
    c.s.exit = 11;
    assert!(!holds(&c));
    // bob's note spent with alice's secret: its leaf is not in the tree
    let mut c = honest();
    let (_, p) = (0, paths(&[leaf(&owner_of(&alice), &rho(11), F::from_u32(ETH), 70), leaf(&owner_of(&alice), &rho(14), F::from_u32(ETH), 30), leaf(&owner_of(&digest(2)), &rho(17), F::from_u32(ETH), 5)]).0);
    c.inputs[1] = Some(Input { secret: alice, rho: rho(17), value: 5, index: 2, path: p[2] });
    c.outputs[1].as_mut().unwrap().value = 5;
    c.restate();
    assert!(!holds(&c));
    // a spent note hidden behind a zero nullifier, still counted
    let mut c = honest();
    c.s.nf[1] = [F::ZERO; 8];
    assert!(!holds(&c));
    let mut t = build(&c.inputs, &c.outputs, &c.s);
    for r in IN_ROWS..2 * IN_ROWS {
        t.values[r * MAIN_WIDTH + C_LIVE] = F::ZERO;
    }
    assert!(!holds_trace(&t, &c.s));
    // the nullifier of another position
    let mut c = honest();
    c.s.nf[0] = nullifier(&alice, 5);
    assert!(!holds(&c));
    // ETH notes passed off as TAC
    let mut c = honest();
    c.s.asset = F::from_u32(TAC);
    c.restate();
    assert!(!holds(&c));
    // an output of a value whose limb does not fit 16 bits, with a leaf made for it
    let c = honest();
    let mut t = build(&c.inputs, &c.outputs, &c.s);
    let r = OUT_ROW;
    let o = c.outputs[0].as_ref().unwrap();
    let mut input = [F::ZERO; 16];
    input[..8].copy_from_slice(&o.owner);
    input[8..11].copy_from_slice(&o.rho);
    input[11] = c.s.asset;
    input[12] = F::from_u32(60 + (1 << 16));
    input[13] = F::NEG_ONE;
    let cells = permutation_row(input);
    t.values[r * MAIN_WIDTH..r * MAIN_WIDTH + P2_COLS].copy_from_slice(&cells);
    let mut s = c.s.clone();
    s.out[0] = cells[OUT..OUT + 8].try_into().unwrap();
    assert!(!holds_trace(&t, &s));
}

#[test]
fn a_proof_verifies_and_binds_its_statement() {
    let c = honest();
    let t0 = std::time::Instant::now();
    let proof = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    let prove_ms = t0.elapsed().as_millis();
    let t1 = std::time::Instant::now();
    assert!(verify(&proof, &c.s));
    println!("spend proof: {} bytes, proved in {prove_ms} ms, verified in {} ms", proof.len(), t1.elapsed().as_millis());
    let mut other = c.s.clone();
    other.body[0] += F::ONE;
    assert!(!verify(&proof, &other), "the body is bound");
    let mut other = c.s.clone();
    other.exit = 11;
    assert!(!verify(&proof, &other));
    let mut other = c.s.clone();
    other.out.swap(0, 1);
    assert!(!verify(&proof, &other));
    // two proofs of one spend differ (the blinding is fresh)
    assert_ne!(proof, prove(&c.inputs, &c.outputs, &c.s).unwrap());
}

#[test]
fn the_leaf_hash_is_serialized_sha256() {
    use p3_symmetric::{CryptographicHasher, SerializingHasher};
    for n in [0usize, 1, 15, 16, 17, 450, 1000] {
        let xs: Vec<F> = (0..n as u32).map(|i| F::from_u32(i.wrapping_mul(0x9e37_79b9) % 0x7f00_0001)).collect();
        assert_eq!(Sha256Fields.hash_iter(xs.clone()), SerializingHasher::new(Sha256Bytes).hash_iter(xs), "{n} elements");
    }
}

#[test]
fn the_written_key_is_the_fixed_columns() {
    let (k, d) = (verifier_key(), derive_verifier_key());
    assert_eq!((k.width, k.degree_bits), (d.width, d.degree_bits));
    assert_eq!(k.commitment.roots(), d.commitment.roots());
}

#[test]
fn the_sizing_is_the_airs() {
    assert_eq!(QuotientSizing::of(&public_config(), &SpendAir::default(), LOG_ROWS).ok(), Some(SIZING));
}

#[test]
fn a_proof_is_read_whole() {
    let c = honest();
    let mut proof = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    assert!(verify(&proof, &c.s));
    proof.push(0);
    assert!(!verify(&proof, &c.s), "a byte after the proof");
}

/// A small fixed-seed generator for the fuzz test below.
struct Xs(u64);

impl Xs {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

/// One change somewhere in a proof's structure: a list grown, shrunk, emptied, cut, one item dropped or repeated, a list or option
/// set to none, or a number set to an edge value. Returns what it did.
fn mutate(v: &mut serde_json::Value, x: &mut Xs) -> String {
    use serde_json::Value;
    let mut ptr = String::new();
    let mut at: &Value = v;
    loop {
        let stop = x.below(10) < 3;
        match at {
            Value::Array(a) if !(stop || a.is_empty()) => {
                let i = x.below(a.len());
                ptr += &format!("/{i}");
                at = &a[i];
            }
            Value::Object(o) if !o.is_empty() => {
                let (k, next) = o.iter().nth(x.below(o.len())).unwrap();
                ptr += &format!("/{}", k.replace('~', "~0").replace('/', "~1"));
                at = next;
            }
            _ => break,
        }
    }
    let node = v.pointer_mut(&ptr).unwrap();
    let k = x.below(8);
    if node.is_array() && k == 6 {
        *node = Value::Null;
        return format!("{ptr}: none");
    }
    match node {
        Value::Array(a) => {
            let n = a.len();
            let what = match k {
                0 if n > 0 => { a.pop(); "pop" }
                1 if n > 0 => { let i = x.below(n); a.push(a[i].clone()); "push" }
                2 if n > 0 => { a.remove(x.below(n)); "remove" }
                3 if n > 0 => { let i = x.below(n); a.insert(i, a[i].clone()); "repeat" }
                4 => { a.clear(); "clear" }
                5 if n > 1 => { a.truncate(x.below(n)); "cut" }
                _ => { a.push(Value::from(x.next() % 0x7f00_0001)); "push number" }
            };
            format!("{ptr}: {what} (of {n})")
        }
        Value::Number(_) => {
            let n: u64 = match x.below(7) {
                0 => 0,
                1 => 1,
                2 => 0x7f00_0000,
                3 => 1 << 31,
                4 => u32::MAX as u64,
                5 => u64::MAX,
                _ => x.next() % 64,
            };
            *node = Value::from(n);
            format!("{ptr}: = {n}")
        }
        _ => format!("{ptr}: unchanged"),
    }
}

/// Malformed proofs are refused and never panic: a zkVM guest cannot catch a panic, so one on a queued proof would stop every block.
/// Mutates an honest proof's structure (through JSON, so every list and option can change and the result still decodes) and its
/// bytes, on every core. `FUZZ_ITERS` per thread (default 300); run with `cargo test --release -- --ignored malformed`.
#[test]
#[ignore]
fn malformed_proofs_are_refused_without_panicking() {
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::Mutex;
    let c = honest();
    let honest_bytes = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    assert!(verify(&honest_bytes, &c.s));
    let honest_proof = postcard::from_bytes::<Proof<Config>>(&honest_bytes).unwrap();
    let tree = serde_json::to_value(&honest_proof).unwrap();
    let iters: usize = std::env::var("FUZZ_ITERS").ok().and_then(|v| v.parse().ok()).unwrap_or(300);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let panics: Mutex<Vec<String>> = Mutex::new(vec![]);
    // every panic, caught or not, is recorded with where it happened
    static SEEN: Mutex<Vec<String>> = Mutex::new(vec![]);
    std::panic::set_hook(Box::new(|info| SEEN.lock().unwrap_or_else(|e| e.into_inner()).push(info.to_string())));
    let totals = Mutex::new([0usize; 4]); // decoded structural mutants, undecodable ones, byte mutants, accepted changes
    let joined = std::panic::catch_unwind(AssertUnwindSafe(|| std::thread::scope(|scope| {
        for t in 0..threads {
            let (c, tree, honest_bytes, panics, totals) = (&c, &tree, &honest_bytes, &panics, &totals);
            scope.spawn(move || {
                let mut x = Xs(0x9e37_79b9_7f4a_7c15 ^ (t as u64 + 1).wrapping_mul(0x2545_f491_4f6c_dd1d));
                let mut counts = [0usize; 4];
                for i in 0..iters {
                    let (bytes, what) = if i % 3 != 2 {
                        let mut v = tree.clone();
                        let what: Vec<String> = (0..1 + x.below(3)).map(|_| mutate(&mut v, &mut x)).collect();
                        match serde_json::from_value::<Proof<Config>>(v).ok().and_then(|p| postcard::to_allocvec(&p).ok()) {
                            Some(b) => (b, what.join("; ")),
                            None => {
                                counts[1] += 1;
                                continue;
                            }
                        }
                    } else {
                        let mut b = honest_bytes.clone();
                        let n = b.len();
                        let what = match x.below(5) {
                            0 => { for _ in 0..1 + x.below(8) { let i = x.below(n); b[i] ^= 1 << x.below(8); } "flip".to_string() }
                            1 => { let k = x.below(n); b.truncate(k); format!("truncate {k}") }
                            2 => { let i = x.below(n); let k = 1 + x.below(64); b.drain(i..(i + k).min(n)); format!("delete {k} at {i}") }
                            3 => { let i = x.below(n); let k = 1 + x.below(64); let r: Vec<u8> = (0..k).map(|_| x.next() as u8).collect(); b.splice(i..i, r); format!("insert {k} at {i}") }
                            _ => { let i = x.below(n); let k = (1 + x.below(256)).min(n - i); let r = b[i..i + k].to_vec(); b.splice(i..i, r); format!("repeat {k} at {i}") }
                        };
                        (b, what)
                    };
                    counts[if i % 3 != 2 { 0 } else { 2 }] += 1;
                    match catch_unwind(AssertUnwindSafe(|| verify(&bytes, &c.s))) {
                        Ok(false) => {}
                        Ok(true) => {
                            if bytes != *honest_bytes {
                                counts[3] += 1;
                            }
                        }
                        Err(e) => {
                            let msg = e.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| e.downcast_ref::<String>().cloned()).unwrap_or_default();
                            let file = std::env::temp_dir().join(format!("tacit-spend-panic-{t}-{i}.bin"));
                            let _ = std::fs::write(&file, &bytes);
                            panics.lock().unwrap().push(format!("{what}: {msg} ({})", file.display()));
                        }
                    }
                }
                let mut tot = totals.lock().unwrap();
                for k in 0..4 {
                    tot[k] += counts[k];
                }
            });
        }
    })));
    let _ = std::panic::take_hook();
    let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner()).clone();
    assert!(joined.is_ok(), "the harness itself panicked:\n{}", seen.join("\n"));
    let tot = totals.into_inner().unwrap();
    println!("{threads} threads: {} structural mutants decoded ({} did not), {} byte mutants, {} changed proofs accepted", tot[0], tot[1], tot[2], tot[3]);
    let panics = panics.into_inner().unwrap();
    assert!(panics.is_empty(), "{} panics:\n{}\n{}", panics.len(), panics.join("\n"), seen.join("\n"));
    assert_eq!(tot[3], 0, "a changed proof was accepted");
}

/// Security bits as Plonky3's own calculator (`p3-security`, through `StarkSecurityParams`) counts them for this AIR: the
/// configuration in use and candidates for 128 proven bits (log blowup, queries, query grinding, the challenge field).
/// `cargo test --release -- --ignored security_bits --nocapture`.
#[test]
#[ignore]
fn security_bits() {
    use p3_field::coset::TwoAdicMultiplicativeCoset;
    use p3_field::extension::QuinticTrinomialExtensionField;
    use p3_field::ExtensionField;
    use p3_security::fri::FriRegime;
    use p3_uni_stark::{AirLayout, ConjecturedSecurity, GrindingSites, OpeningShape, ProvenSecurity, StarkSecurityParams, SymbolicAirBuilder};

    fn bits<EF: ExtensionField<F>>(field: &str, modulus_bits: usize, log_blowup: usize, queries: usize, pow: usize)
    where
        SpendAir: Air<SymbolicAirBuilder<F, EF>>,
    {
        let air = SpendAir::default();
        let fri = FriRegime { log_blowup, num_queries: queries, log_final_poly_len: 0, max_log_arity: 3, commit_pow_bits: 0, query_pow_bits: pow };
        let params = StarkSecurityParams::from_air::<F, EF, _>(
            fri,
            &air,
            AirLayout::from_air::<F>(&air),
            TwoAdicMultiplicativeCoset::new(F::ONE, LOG_ROWS).unwrap(),
            modulus_bits,
            128,
            2,
            OpeningShape::Hiding { num_random_codewords: RANDOM_CODEWORDS },
            GrindingSites::NONE,
        );
        let proven = ProvenSecurity::compute_from_proof(LOG_ROWS + 1, &params);
        let conjectured = ConjecturedSecurity::compute_from_params(&params, LOG_ROWS + 1);
        println!(
            "{field:8} blowup 2^{log_blowup} queries {queries:3} pow {pow:2}: proven {:3} (udr {:3}, ldr {:3}), conjectured {conjectured:?}",
            proven.security_bits(),
            proven.unique_decoding_bits,
            proven.list_decoding_bits
        );
    }
    bits::<Challenge>("in use", 154, LOG_BLOWUP, NUM_QUERIES, QUERY_POW_BITS);
    bits::<p3_field::extension::BinomialExtensionField<F, 4>>("quartic", 123, 3, 28, 16);
    for (b, q, p) in [(5, 36, 24), (6, 30, 24), (6, 32, 22)] {
        bits::<Challenge>("quintic", 154, b, q, p);
    }
}

mod with_the_block_program {
    use super::*;
    use crate::relation::{digest_of, word_of, SpendRelation, ID_DESCRIPTION};
    use sha2::Sha256;
    use tacit_block_v2::testing::NfTree;
    use tacit_block_v2::{self as blk, Dest, Relation, SpendData, SpendIn};

    const Z: [u8; 32] = [0u8; 32];
    const BOB: [u8; 20] = [0xb0; 20];

    #[test]
    fn the_relation_id_is_its_description() {
        assert_eq!(<SpendRelation as Relation>::ID, <[u8; 32]>::from(Sha256::digest(ID_DESCRIPTION.as_bytes())));
    }

    /// A spend for the block program: its public words with the body hash filled in, its data, and the statement the AIR proves.
    fn spend(chain: &[u8; 32], s: blk::Spend, d: &SpendData) -> (blk::Spend, Statement) {
        let mut s = s;
        s.body = blk::body_hash(&blk::body_bytes(chain, &s, d));
        let st = Statement {
            root: digest_of(&s.root).unwrap(),
            body: digest_of(&s.body).unwrap(),
            asset: F::from_u32(s.asset[31] as u32),
            nf: [digest_of(&s.nf[0]).unwrap(), digest_of(&s.nf[1]).unwrap()],
            out: [digest_of(&s.out[0]).unwrap(), digest_of(&s.out[1]).unwrap()],
            dep: s.dep,
            exit: s.exit,
            fee: s.fee,
        };
        (s, st)
    }

    /// Runs one block of own spends on the chain and its full nullifier tree.
    fn land(state: &mut blk::State, nfs: &mut NfTree, own: &[SpendIn], time: u64) -> Result<blk::BlockData, String> {
        let (_, keys) = blk::plan::<SpendRelation>(state, own, &[], &[])?;
        let mut t = nfs.clone();
        let nfw: Vec<_> = keys.iter().map(|k| t.insert(k)).collect();
        let (next, _, data) = blk::apply::<SpendRelation>(state, own, &[], &[], &nfw, time, [0u8; 20])?;
        *state = next;
        *nfs = t;
        Ok(data)
    }

    #[test]
    fn the_block_program_takes_real_spend_proofs() {
        let chain = blk::chain_binding(31337, &[0x11; 20]);
        let mut state = blk::State::genesis::<SpendRelation>(chain);
        let mut nfs = NfTree::default();
        let eth = F::from_u32(1);
        let (alice, bob) = (digest(1), digest(2));

        // block 1: alice deposits 100,000 ETH units into one note, buying as many shares (the first rate is one)
        let note = Output { owner: owner_of(&alice), rho: rho(5), value: 100_000 };
        let leaf0 = leaf(&note.owner, &note.rho, eth, 100_000);
        let memo = vec![7u8; blk::MEMO_LEN];
        let d1 = SpendData { memo_hashes: [blk::memo_hash(&memo), Z], dest: Dest::None, amounts: [100_000, 0], salt: [1; 32] };
        let s1 = blk::Spend { root: Z, body: Z, asset: blk::ETH_ASSET, nf: [Z, Z], out: [word_of(&leaf0), Z], dep: 100_000, exit: 0, fee: 0 };
        let (s1, st1) = spend(&chain, s1, &d1);
        let p1 = prove(&[None, None], &[Some(note), None], &st1).unwrap();
        let lists = land(&mut state, &mut nfs, &[SpendIn { publics: s1.publics(), proof: p1, data: d1 }], 1).unwrap();
        assert_eq!(lists.deposits, vec![blk::deposit_record(&blk::ETH_ASSET, 100_000, &s1.body, 100_000)]);

        // block 2: she spends it against the tree the block program built: 60,000 to bob, 29,000 back, 10,000 shares out to an
        // address (9,990 units, less the exit fee) and ETH's least fee of 1,000 shares
        let path: [Digest; DEPTH] = core::array::from_fn(|d| zeros()[d]);
        let input = Input { secret: alice, rho: rho(5), value: 100_000, index: 0, path };
        let outs = [Output { owner: owner_of(&bob), rho: rho(8), value: 60_000 }, Output { owner: owner_of(&alice), rho: rho(9), value: 29_000 }];
        let leaves = outs.clone().map(|o| leaf(&o.owner, &o.rho, eth, o.value));
        let memos = [vec![1u8; blk::MEMO_LEN], vec![2u8; blk::MEMO_LEN]];
        let d2 = SpendData { memo_hashes: [blk::memo_hash(&memos[0]), blk::memo_hash(&memos[1])], dest: Dest::Address(BOB), amounts: [0, 9_990], salt: [2; 32] };
        let s2 = blk::Spend {
            root: state.notes.root,
            body: Z,
            asset: blk::ETH_ASSET,
            nf: [word_of(&nullifier(&alice, 0)), Z],
            out: [word_of(&leaves[0]), word_of(&leaves[1])],
            dep: 0,
            exit: 10_000,
            fee: 1_000,
        };
        let (s2, st2) = spend(&chain, s2, &d2);
        let [o0, o1] = outs;
        let inputs = [Some(input), None];
        let outputs = [Some(o0), Some(o1)];
        check(&inputs, &outputs, &st2).expect("the block program's tree is the one the circuit proves against");
        let p2 = prove(&inputs, &outputs, &st2).unwrap();

        // a proof with one byte changed is refused by the block, the real one taken
        let mut bad = p2.clone();
        let mid = bad.len() / 2;
        bad[mid] ^= 1;
        let refused = land(&mut state.clone(), &mut nfs.clone(), &[SpendIn { publics: s2.publics(), proof: bad, data: d2.clone() }], 2);
        assert!(refused.unwrap_err().contains("the proof does not verify"));
        let lists = land(&mut state, &mut nfs, &[SpendIn { publics: s2.publics(), proof: p2, data: d2 }], 2).unwrap();
        assert_eq!(lists.exits, vec![blk::exit_record(&blk::ETH_ASSET, 9_990, &BOB)]);
        assert_eq!(lists.outputs.len(), 2);
        assert!(lists.nullifiers.contains(&word_of(&nullifier(&alice, 0))));
        assert_eq!(state.notes.len, 3);
    }
}
