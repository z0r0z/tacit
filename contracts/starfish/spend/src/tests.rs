use super::*;
use p3_air::check_constraints;

const ETH: u32 = 1;
const TAC: u32 = 2;

fn digest(seed: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1))
}

fn rho(n: u32) -> [F; RHO] {
    core::array::from_fn(|k| F::from_u32(n + k as u32))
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
    let notes = [leaf(&test_owner(&alice), &rho(11), eth, 70), leaf(&test_owner(&alice), &rho(14), eth, 30), leaf(&test_owner(&bob), &rho(17), eth, 5)];
    let (p, root) = paths(&notes);
    let inputs = [
        Some(Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(11), value: 70, index: 0, path: p[0] }),
        Some(Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(14), value: 30, index: 1, path: p[1] }),
    ];
    let outputs = [Some(Output { owner: test_owner(&bob), rho: rho(21), value: 60 }), Some(Output { owner: test_owner(&alice), rho: rho(24), value: 30 })];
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
    let outputs = [Some(Output { owner: test_owner(&digest(3)), rho: rho(31), value: 999_997 }), None];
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

/// What an exodus reveals of alice's key, her bind key and her nullifier key, spends nothing: every slot of the AIR that names her
/// owner key wants a preimage of the nullifier key, and the bind key alone names none of her nullifiers.
#[test]
fn a_revealed_bind_key_spends_nothing() {
    let alice = digest(1);
    let (bk, nk) = (test_bind(&alice), nullifier_key(&alice));
    let c = honest();
    // with the bind key, the nullifier key and every other part of the witness, but the nullifier key (or the bind key, or its
    // hash) where the spend key goes: the slot's owner key is not hers, so its leaf is not in the tree
    for guess in [nk, bk, bind_hash(&bk)] {
        let mut d = honest();
        for i in d.inputs.iter_mut().flatten() {
            i.spend = guess;
        }
        assert!(check(&d.inputs, &d.outputs, &c.s).is_err());
        assert!(!holds_trace(&build(&d.inputs, &d.outputs, &c.s), &c.s));
    }
    // a trace that skips the spend key: the nullifier-key row hashes anything, and its nullifier key column is set to hers
    let mut d = honest();
    for i in d.inputs.iter_mut().flatten() {
        i.spend = bk;
    }
    let mut t = build(&d.inputs, &d.outputs, &c.s);
    for r in 0..2 * IN_ROWS {
        for j in 0..8 {
            t.values[r * MAIN_WIDTH + C_SEC + j] = nk[j];
        }
    }
    assert!(!holds_trace(&t, &c.s));
    // and the bind key, its hash or the owner key in the nullifier's place names none of her nullifiers
    let owner = owner_of(&bk, &alice);
    for k in [bk, bind_hash(&bk), owner] {
        for idx in [0, 1] {
            assert!(!c.s.nf.contains(&nullifier(&k, idx)));
        }
    }
    assert_eq!(c.s.nf, [nullifier(&nk, 0), nullifier(&nk, 1)]);
    assert_eq!(owner, owner_from(&bind_hash(&bk), &nk));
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
    let (_, p) = (0, paths(&[leaf(&test_owner(&alice), &rho(11), F::from_u32(ETH), 70), leaf(&test_owner(&alice), &rho(14), F::from_u32(ETH), 30), leaf(&test_owner(&digest(2)), &rho(17), F::from_u32(ETH), 5)]).0);
    c.inputs[1] = Some(Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(17), value: 5, index: 2, path: p[2] });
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
    c.s.nf[0] = nullifier(&nullifier_key(&alice), 5);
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
    input[..8].copy_from_slice(&salted(&o.owner, &o.rho));
    input[8..11].copy_from_slice(&o.rho[..3]);
    input[11] = c.s.asset;
    input[12] = F::from_u32(60 + (1 << 16));
    input[13] = F::NEG_ONE;
    let cells = permutation_row(input);
    t.values[r * MAIN_WIDTH..r * MAIN_WIDTH + P2_COLS].copy_from_slice(&cells);
    let mut s = c.s.clone();
    s.out[0] = core::array::from_fn(|j| cells[OUT + j] + input[j]);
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

/// One proof has one encoding. postcard reads over-long varints, so `degree_bits` (a usize varint, the byte before the 4-byte
/// out-of-domain witness at the end) written as two bytes, or a list's length written long, reads back as the same proof.
#[test]
fn a_proof_has_one_encoding() {
    let c = honest();
    let proof = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    assert!(verify(&proof, &c.s));
    let n = proof.len();
    let bits = (LOG_ROWS + 1) as u8;
    assert_eq!(proof[n - 5], bits, "degree_bits sits before the 4-byte witness");
    let long = [&proof[..n - 5], &[0x80 | bits, 0x00], &proof[n - 4..]].concat();
    assert_eq!(postcard::from_bytes::<Proof<Config>>(&long).map(|p| p.degree_bits).ok(), Some(LOG_ROWS + 1), "it reads as the same proof");
    assert!(!verify(&long, &c.s), "degree_bits written long");
    // the first list's length (the trace commitment's roots, one) written long
    assert_eq!(proof[0], 1);
    let long = [&[0x81, 0x80, 0x00], &proof[1..]].concat();
    assert!(postcard::from_bytes::<Proof<Config>>(&long).is_ok(), "it reads as the same proof");
    assert!(!verify(&long, &c.s), "a length written long");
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

/// One malformed proof: mutant `i` of the honest proof, two of three changed in their structure (one to three changes through JSON,
/// so every list and option can change and the result still decodes; none when it does not decode), one of three in their bytes
/// (bits flipped, cut, bytes deleted, inserted or repeated). Returns its bytes and what was done.
fn mutant(x: &mut Xs, i: usize, tree: &serde_json::Value, honest: &[u8]) -> Option<(Vec<u8>, String)> {
    if i % 3 != 2 {
        let mut v = tree.clone();
        let what: Vec<String> = (0..1 + x.below(3)).map(|_| mutate(&mut v, x)).collect();
        let p = serde_json::from_value::<Proof<Config>>(v).ok()?;
        return Some((postcard::to_allocvec(&p).ok()?, what.join("; ")));
    }
    let mut b = honest.to_vec();
    let n = b.len();
    let what = match x.below(5) {
        0 => {
            for _ in 0..1 + x.below(8) {
                let i = x.below(n);
                b[i] ^= 1 << x.below(8);
            }
            "flip".to_string()
        }
        1 => {
            let k = x.below(n);
            b.truncate(k);
            format!("truncate {k}")
        }
        2 => {
            let (i, k) = (x.below(n), 1 + x.below(64));
            b.drain(i..(i + k).min(n));
            format!("delete {k} at {i}")
        }
        3 => {
            let (i, k) = (x.below(n), 1 + x.below(64));
            let r: Vec<u8> = (0..k).map(|_| x.next() as u8).collect();
            b.splice(i..i, r);
            format!("insert {k} at {i}")
        }
        _ => {
            let i = x.below(n);
            let k = (1 + x.below(256)).min(n - i);
            let r = b[i..i + k].to_vec();
            b.splice(i..i, r);
            format!("repeat {k} at {i}")
        }
    };
    Some((b, what))
}

/// Whether a proof of any shape that decodes proves `s`, with nothing checked before Plonky3's verifier: what the verifier alone
/// does with a malformed proof.
fn verify_any_shape(bytes: &[u8], s: &Statement) -> bool {
    matches!(postcard::take_from_bytes::<Proof<Config>>(bytes), Ok((p, [])) if verify_proof(verifier_key(), &p, s))
}

/// Malformed proofs are refused and never panic: a zkVM guest cannot catch a panic, so one on a queued proof would stop every block.
/// Mutants of an honest proof (`mutant`) on every core, each through `verify` and through Plonky3's verifier alone
/// (`verify_any_shape`). `FUZZ_ITERS` per thread (default 300); run with `cargo test --release -- --ignored malformed`.
#[test]
#[ignore]
fn malformed_proofs_are_refused_without_panicking() {
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::sync::Mutex;
    let c = honest();
    let honest_bytes = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    assert!(verify(&honest_bytes, &c.s));
    let tree = serde_json::to_value(postcard::from_bytes::<Proof<Config>>(&honest_bytes).unwrap()).unwrap();
    let iters: usize = std::env::var("FUZZ_ITERS").ok().and_then(|v| v.parse().ok()).unwrap_or(300);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    let panics: Mutex<Vec<String>> = Mutex::new(vec![]);
    // every panic, caught or not, is recorded with where it happened
    static SEEN: Mutex<Vec<String>> = Mutex::new(vec![]);
    std::panic::set_hook(Box::new(|info| SEEN.lock().unwrap_or_else(|e| e.into_inner()).push(info.to_string())));
    // structural mutants that decoded, ones that did not, byte mutants, changed proofs accepted, mutants of the one shape
    let totals = Mutex::new([0usize; 5]);
    let joined = std::panic::catch_unwind(AssertUnwindSafe(|| std::thread::scope(|scope| {
        for t in 0..threads {
            let (c, tree, honest_bytes, panics, totals) = (&c, &tree, &honest_bytes, &panics, &totals);
            scope.spawn(move || {
                let mut x = Xs(0x9e37_79b9_7f4a_7c15 ^ (t as u64 + 1).wrapping_mul(0x2545_f491_4f6c_dd1d));
                let mut counts = [0usize; 5];
                for i in 0..iters {
                    let Some((bytes, what)) = mutant(&mut x, i, tree, honest_bytes) else {
                        counts[1] += 1;
                        continue;
                    };
                    counts[if i % 3 != 2 { 0 } else { 2 }] += 1;
                    counts[4] += read(&bytes).is_some() as usize;
                    // a mutant of the one shape is read exactly when it is its one encoding
                    if let Ok((p, [])) = postcard::take_from_bytes::<Proof<Config>>(&bytes) {
                        if shape::holds(&p) {
                            let canonical = postcard::to_allocvec(&p).unwrap();
                            assert_eq!(shape::encoded_len(&p), canonical.len(), "{what}");
                            assert_eq!(read(&bytes).is_some(), canonical == bytes, "{what}");
                        }
                    }
                    for (name, check) in [("verify", verify as fn(&[u8], &Statement) -> bool), ("any shape", verify_any_shape)] {
                        match catch_unwind(AssertUnwindSafe(|| check(&bytes, &c.s))) {
                            Ok(false) => {}
                            Ok(true) => counts[3] += (bytes != *honest_bytes) as usize,
                            Err(e) => {
                                let msg = e.downcast_ref::<&str>().map(|s| s.to_string()).or_else(|| e.downcast_ref::<String>().cloned()).unwrap_or_default();
                                let file = std::env::temp_dir().join(format!("tacit-spend-panic-{t}-{i}.bin"));
                                let _ = std::fs::write(&file, &bytes);
                                panics.lock().unwrap().push(format!("{name}, {what}: {msg} ({})", file.display()));
                            }
                        }
                    }
                }
                let mut tot = totals.lock().unwrap();
                for k in 0..5 {
                    tot[k] += counts[k];
                }
            });
        }
    })));
    let _ = std::panic::take_hook();
    let seen = SEEN.lock().unwrap_or_else(|e| e.into_inner()).clone();
    assert!(joined.is_ok(), "the harness itself panicked:\n{}", seen.join("\n"));
    let tot = totals.into_inner().unwrap();
    println!(
        "{threads} threads: {} structural mutants decoded ({} did not), {} byte mutants, {} of the one shape and encoding, {} changed proofs accepted",
        tot[0], tot[1], tot[2], tot[4], tot[3]
    );
    let panics = panics.into_inner().unwrap();
    assert!(panics.is_empty(), "{} panics:\n{}\n{}", panics.len(), panics.join("\n"), seen.join("\n"));
    assert_eq!(tot[3], 0, "a changed proof was accepted");
}

/// Writes the malformed proofs the zkVM guests check (`../sp1-block/verify`, `../ziren-block/verify`) to `$CORPUS_DIR`: `entries.bin`,
/// each entry the statement's ten public words, the proof's length (u32 BE) and the proof, and `verdicts.bin`, a byte per entry,
/// bit 0 what `verify` says natively and bit 1 what Plonky3's verifier alone says (`verify_any_shape`). The first entries are the
/// honest proof, the same proof against another statement, nothing, and the proof written with a long varint; then `CORPUS_LEN`
/// (default 3000) mutants, as the fuzz test makes them. The honest proof is written beside them (`honest.bin`); given back as
/// `CORPUS_HONEST`, it gives the same corpus on another machine. `cargo test --release -- --ignored write_the_malformed_corpus`.
#[test]
#[ignore]
fn write_the_malformed_corpus() {
    use crate::relation::{statement_of, word_of};
    let dir = std::path::PathBuf::from(std::env::var("CORPUS_DIR").expect("CORPUS_DIR"));
    let len: usize = std::env::var("CORPUS_LEN").ok().and_then(|v| v.parse().ok()).unwrap_or(3000);
    let c = honest();
    let honest_bytes = match std::env::var("CORPUS_HONEST") {
        Ok(f) => std::fs::read(f).unwrap(),
        Err(_) => prove(&c.inputs, &c.outputs, &c.s).unwrap(),
    };
    assert!(verify(&honest_bytes, &c.s), "an honest proof of the honest spend");
    let tree = serde_json::to_value(postcard::from_bytes::<Proof<Config>>(&honest_bytes).unwrap()).unwrap();
    let words = |s: &Statement| -> [[u8; 32]; 10] {
        let v = |x: u64| {
            let mut w = [0u8; 32];
            w[24..].copy_from_slice(&x.to_be_bytes());
            w
        };
        [word_of(&s.root), word_of(&s.body), v(s.asset.as_canonical_u32() as u64), word_of(&s.nf[0]), word_of(&s.nf[1]), word_of(&s.out[0]), word_of(&s.out[1]), v(s.dep), v(s.exit), v(s.fee)]
    };
    let publics = words(&c.s);
    assert_eq!(statement_of(&publics), Some(c.s.clone()));
    let mut other = c.s.clone();
    other.exit += 1;
    let n = honest_bytes.len();
    let long = [&honest_bytes[..n - 5], &[0x88, 0x00], &honest_bytes[n - 4..]].concat();
    let mut entries: Vec<([[u8; 32]; 10], Vec<u8>)> = vec![(publics, honest_bytes.clone()), (words(&other), honest_bytes.clone()), (publics, vec![]), (publics, long)];
    let mut x = Xs(0x7ac1_7b10_c4a5_5e11);
    let mut i = 0;
    while entries.len() < 4 + len {
        match mutant(&mut x, i, &tree, &honest_bytes) {
            Some((b, _)) if b != honest_bytes => entries.push((publics, b)),
            _ => {}
        }
        i += 1;
    }
    let (mut out, mut verdicts) = (vec![], vec![]);
    for (p, b) in &entries {
        let s = statement_of(p).unwrap();
        out.extend(p.concat());
        out.extend((b.len() as u32).to_be_bytes());
        out.extend(b);
        verdicts.push(verify(b, &s) as u8 | (verify_any_shape(b, &s) as u8) << 1);
    }
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("honest.bin"), &honest_bytes).unwrap();
    std::fs::write(dir.join("entries.bin"), &out).unwrap();
    std::fs::write(dir.join("verdicts.bin"), &verdicts).unwrap();
    let shaped = entries.iter().filter(|(_, b)| read(b).is_some()).count();
    println!("{} entries ({} bytes), {shaped} of the one shape and encoding, accepted: {} by verify, {} by Plonky3 alone", entries.len(), out.len(), verdicts.iter().filter(|v| *v & 1 != 0).count(), verdicts.iter().filter(|v| *v & 2 != 0).count());
    assert_eq!(verdicts[..4], [3, 0, 0, 2], "the honest proof, another statement, nothing, a long varint (Plonky3 alone takes it)");
    assert!(verdicts[4..].iter().all(|v| *v & 1 == 0), "no mutant verifies");
}

/// Security bits as Plonky3's own calculator (`p3-security`, through `StarkSecurityParams`) counts them for this AIR: the
/// configuration in use and candidates for 128 proven bits (log blowup, queries, query grinding, the challenge field). The proven
/// figure takes FRI's folding rounds and the opening batch at the 2026 Johnson-regime proximity-gap bound (DKT26, Theorem 5.12);
/// `bciks20` is the same composite with the 2020 bound those terms used before (BCIKS20, Theorem 1.5: an exceptional line count of
/// (m + 1/2)^7 n^2 / (3 rho^(3/2)) in place of 8 n (m + 1/2)^3 / (3 rho)), and `udr` the unique-decoding regime, which neither
/// bound touches. `taller` counts the configuration in use as if every committed matrix were twice its height (2^(LOG_ROWS + 2) rows
/// rather than 2^(LOG_ROWS + 1) with the zero-knowledge rows, `shape::DEGREE_BITS`): what feeding the calculator a height a doubling
/// off would move. `cargo test --release -- --ignored security_bits --nocapture`.
#[test]
#[ignore]
fn security_bits() {
    use p3_field::coset::TwoAdicMultiplicativeCoset;
    use p3_field::extension::QuinticTrinomialExtensionField;
    use p3_field::ExtensionField;
    use p3_security::fri::{query_phase_error, FriRegime};
    use p3_security::proximity::{alpha_ldr_m, compute_upper_m, gamma_ldr_m, list_size_ldr_m, LDR_M_CAP};
    use p3_security::{ErrorBits, InstanceShape, StarkAirParams};
    use p3_uni_stark::{AirLayout, ConjecturedSecurity, GrindingSites, OpeningShape, ProvenSecurity, StarkSecurityParams, SymbolicAirBuilder};

    /// The proven list-decoding composite with BCIKS20's exceptional line count for the folding rounds and the opening batch (or,
    /// `dkt26`, the count p3-security uses, which must give its own figure), best over m.
    fn composite_terms(p: &StarkSecurityParams, degree_bits: usize, dkt26: bool) -> (f64, [f64; 6]) {
        let air = StarkAirParams { num_constraints: p.num_constraints, max_constraint_degree: p.air_max_constraint_degree, num_quotient_chunks: p.num_quotient_chunks, max_combo: p.max_combo };
        let shape = InstanceShape { log_trace_length: degree_bits, modulus_bits: p.num_modulus_bits, collision_resistance: p.collision_resistance, num_batched_functions: p.num_batched_functions };
        let (log_n, rho) = ((degree_bits + p.fri_log_blowup) as f64, (-(p.fri_log_blowup as f64)).exp2());
        let q = p.num_modulus_bits as f64;
        let rho_minus = (((1u64 << degree_bits) - 1) as f64).log2() - log_n;
        let line_count = |m: usize| match dkt26 {
            true => 3.0 + log_n + 3.0 * (m as f64 + 0.5).log2() - 3f64.log2() - rho_minus,
            false => ((m as f64 + 0.5).powi(7) / 3.0).log2() + 2.0 * log_n + 1.5 * p.fri_log_blowup as f64,
        };
        let m_max = compute_upper_m(1 << degree_bits, p.max_combo).min(LDR_M_CAP);
        (3..=m_max)
            .map(|m| {
                let (k, lde) = ((1u64 << degree_bits) as f64, log_n.exp2());
                if alpha_ldr_m(p.fri_log_blowup, m) >= 1.0 || k + p.max_combo as f64 >= (1.0 - gamma_ldr_m(p.fri_log_blowup, m)) * lde {
                    return (0.0, [0.0; 6]);
                }
                let list = list_size_ldr_m(p.fri_log_blowup, m);
                let ali = p3_security::air::composition_error(p.num_constraints, list, p.num_modulus_bits).bits();
                let deep = p3_security::deep::deep_ali_error(&air, &shape, list).bits();
                let query = query_phase_error(alpha_ldr_m(p.fri_log_blowup, m), p.fri_num_queries, p.fri_query_proof_of_work_bits).bits();
                // a folding round of arity a folds a curve of degree a - 1; the weighted-agreement term as p3-security charges it
                let arity = (1usize << p.fri_max_log_arity) as f64;
                let commit_lines = q - line_count(m) - (arity - 1.0).log2() + p.fri_commit_proof_of_work_bits as f64;
                let commit_weighted = q - arity.log2() - log_n - (2.0 * m as f64 + 1.0).log2() + 0.5 * rho.log2() + p.fri_commit_proof_of_work_bits as f64;
                // the opening batch: a curve of degree (functions - 1)
                let batch = q - line_count(m) - (p.num_batched_functions as f64 - 1.0).log2();
                let t = [ali, deep, query, commit_lines.min(commit_weighted), batch, p.collision_resistance as f64];
                (t.into_iter().fold(f64::INFINITY, f64::min), t)
            })
            .fold((0.0, [0.0; 6]), |a, b| if b.0 > a.0 { b } else { a })
    }
    fn composite(p: &StarkSecurityParams, d: usize, dkt: bool) -> f64 {
        composite_terms(p, d, dkt).0
    }

    fn bits<EF: ExtensionField<F>>(field: &str, modulus_bits: usize, log_blowup: usize, queries: usize, pow: usize, log_rows: usize) {
        bits_at::<EF>(field, modulus_bits, log_blowup, queries, pow, log_rows, MAX_LOG_ARITY)
    }
    fn bits_at<EF: ExtensionField<F>>(field: &str, modulus_bits: usize, log_blowup: usize, queries: usize, pow: usize, log_rows: usize, arity: usize)
    where
        SpendAir: Air<SymbolicAirBuilder<F, EF>>,
    {
        let air = SpendAir::default();
        let fri = FriRegime { log_blowup, num_queries: queries, log_final_poly_len: LOG_FINAL_POLY_LEN, max_log_arity: arity, commit_pow_bits: 0, query_pow_bits: pow };
        let params = StarkSecurityParams::from_air::<F, EF, _>(
            fri,
            &air,
            AirLayout::from_air::<F>(&air),
            TwoAdicMultiplicativeCoset::new(F::ONE, log_rows).unwrap(),
            modulus_bits,
            128,
            2,
            OpeningShape::Hiding { num_random_codewords: RANDOM_CODEWORDS },
            GrindingSites::NONE,
        );
        let proven = ProvenSecurity::compute_from_proof(log_rows + 1, &params);
        let conjectured = ConjecturedSecurity::compute_from_params(&params, log_rows + 1);
        let _ = ErrorBits::from_log2(0.0);
        assert_eq!(composite(&params, log_rows + 1, true).floor() as usize, proven.list_decoding_bits, "the composite is p3-security's");
        println!(
            "{field:8} blowup 2^{log_blowup} queries {queries:3} pow {pow:2}: proven {:3} (udr {:3}, ldr {:3}), bciks20 {:5.1}, conjectured {conjectured:?}",
            proven.security_bits(),
            proven.unique_decoding_bits,
            proven.list_decoding_bits,
            composite(&params, log_rows + 1, false)
        );
        let (_, td) = composite_terms(&params, log_rows + 1, true);
        let (_, tb) = composite_terms(&params, log_rows + 1, false);
        println!("    arity 2^{arity} terms [ali deep query commit batch coll] dkt26 {td:.0?} bciks {tb:.0?}");
    }
    bits::<Challenge>("in use", 154, LOG_BLOWUP, NUM_QUERIES, QUERY_POW_BITS, LOG_ROWS);
    bits::<Challenge>("taller", 154, LOG_BLOWUP, NUM_QUERIES, QUERY_POW_BITS, LOG_ROWS + 1);
    bits::<p3_field::extension::BinomialExtensionField<F, 4>>("quartic", 123, 3, 28, 16, LOG_ROWS);
    for (b, q, p) in [(5, 36, 24), (6, 30, 24), (6, 32, 22)] {
        bits::<Challenge>("quintic", 154, b, q, p, LOG_ROWS);
    }
    let _ = QuinticTrinomialExtensionField::<F>::ZERO;
    if std::env::var("SWEEP").is_ok() {
        for (b, q, p) in [(6, 30, 20), (6, 32, 22), (6, 34, 20), (6, 36, 20), (6, 40, 20), (6, 44, 20), (6, 36, 24), (6, 48, 24), (5, 36, 20), (5, 40, 20), (5, 44, 24), (5, 60, 20), (7, 28, 20), (7, 32, 24), (7, 36, 20), (4, 60, 20), (4, 70, 24)] {
            bits::<Challenge>("sweep", 154, b, q, p, LOG_ROWS);
        }
        type Oct = p3_field::extension::BinomialExtensionField<F, 8>;
        for (b, q, p) in [(6, 31, 20), (6, 32, 20), (6, 33, 20), (6, 34, 20), (6, 36, 20), (6, 38, 20), (5, 36, 20), (5, 38, 20), (5, 40, 20), (5, 42, 20), (5, 44, 20), (5, 48, 20), (4, 52, 20), (4, 56, 20), (4, 60, 20), (4, 64, 20), (4, 68, 20), (6, 28, 24), (6, 30, 24), (6, 28, 22)] {
            bits::<Oct>("octic", 247, b, q, p, LOG_ROWS);
        }
        for a in [1, 2, 3, 4] {
            bits_at::<Challenge>("arity", 154, 6, 30, 20, LOG_ROWS, a);
        }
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
        let (_, keys) = blk::plan::<SpendRelation>(state, &[blk::NO_CAP; blk::ASSETS], own, &[], &[], &[])?;
        let mut t = nfs.clone();
        let nfw: Vec<_> = keys.iter().map(|k| t.insert(k)).collect();
        let (next, _, data) = blk::apply::<SpendRelation>(state, own, &[], &[], &[], &nfw, time, [0u8; 20], [blk::NO_CAP; blk::ASSETS])?;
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
        let note = Output { owner: test_owner(&alice), rho: rho(5), value: 100_000 };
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
        let input = Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(5), value: 100_000, index: 0, path };
        let outs = [Output { owner: test_owner(&bob), rho: rho(8), value: 60_000 }, Output { owner: test_owner(&alice), rho: rho(9), value: 29_000 }];
        let leaves = outs.clone().map(|o| leaf(&o.owner, &o.rho, eth, o.value));
        let memos = [vec![1u8; blk::MEMO_LEN], vec![2u8; blk::MEMO_LEN]];
        let d2 = SpendData { memo_hashes: [blk::memo_hash(&memos[0]), blk::memo_hash(&memos[1])], dest: Dest::Address(BOB), amounts: [0, 9_990], salt: [2; 32] };
        let s2 = blk::Spend {
            root: state.notes.root,
            body: Z,
            asset: blk::ETH_ASSET,
            nf: [word_of(&nullifier(&nullifier_key(&alice), 0)), Z],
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
        assert!(lists.nullifiers.contains(&word_of(&nullifier(&nullifier_key(&alice), 0))));
        assert_eq!(state.notes.len, 3);
    }
}

// ──────────────────── the one shape ────────────────────

/// Each constant of the shape, worked out from the AIR and the parameters.
#[test]
fn the_shape_is_the_airs_and_the_parameters() {
    use p3_field::BasedVectorSpace;
    use shape::*;
    let air = SpendAir::default();
    assert_eq!((air.width(), air.preprocessed_width()), (MAIN_WIDTH, PREP_WIDTH));
    assert_eq!(EXT, <Challenge as BasedVectorSpace<F>>::DIMENSION);
    assert_eq!(DEGREE_BITS, verifier_key().degree_bits, "the trace's height with its zero-knowledge rows");
    let sizing = QuotientSizing::of(&public_config(), &air, LOG_ROWS).unwrap();
    assert_eq!(QUOTIENT_CHUNKS, 1 << (sizing.log_num_quotient_chunks + 1), "the quotient's chunks, doubled for zero knowledge");
    // every matrix the verifier opens is committed at the trace's height, blown up: each quotient chunk's domain (the quotient
    // domain split in QUOTIENT_CHUNKS) doubled for zero knowledge is the trace's
    let chunk_domain = DEGREE_BITS + sizing.log_num_quotient_chunks - QUOTIENT_CHUNKS.trailing_zeros() as usize;
    assert_eq!(chunk_domain + 1, DEGREE_BITS);
    assert_eq!(LOG_ARITIES.to_vec(), p3_fri::fold_schedule(&[LOG_LDE], LOG_BLOWUP + LOG_FINAL_POLY_LEN, MAX_LOG_ARITY));
    let mut height = LOG_LDE;
    for (h, a) in ROUND_HEIGHTS.iter().zip(LOG_ARITIES) {
        height -= a;
        assert_eq!(*h, height, "a round's tree holds its codeword folded {a} bits into each leaf");
    }
    assert_eq!(height, LOG_BLOWUP + LOG_FINAL_POLY_LEN);
    // the rounds: the randomizer (an extension polynomial, EXT columns), the trace, the chunks (EXT columns each), each beside the
    // random codewords, and the fixed columns, public and so without them; the AIR reads the next row of the trace and of the fixed
    // columns
    assert!(!air.main_next_row_columns().is_empty() && !air.preprocessed_next_row_columns().is_empty());
    let want = [(1, EXT + RANDOM_CODEWORDS, 1, RANDOM_CODEWORDS), (1, MAIN_WIDTH + RANDOM_CODEWORDS, 2, RANDOM_CODEWORDS), (QUOTIENT_CHUNKS, EXT + RANDOM_CODEWORDS, 1, RANDOM_CODEWORDS), (1, PREP_WIDTH, 2, 0)];
    assert_eq!(ROUNDS.map(|r| (r.matrices, r.width, r.points, r.random)), want);
}

/// An honest proof, measured list by list: every length is the shape's, and each multiproof is within its bound.
#[test]
fn an_honest_proof_has_the_shape() {
    use shape::*;
    let c = honest();
    let bytes = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    let p = postcard::from_bytes::<Proof<Config>>(&bytes).unwrap();
    assert!(shape::holds(&p));
    assert_eq!(shape::encoded_len(&p), bytes.len(), "the one encoding's length, worked out from the shape");
    let o = &p.opened_values;
    let pre = o.preprocessed.as_ref().unwrap();
    assert_eq!((o.trace_local.len(), o.trace_next.as_ref().unwrap().len(), pre.local.len(), pre.next.as_ref().unwrap().len()), (MAIN_WIDTH, MAIN_WIDTH, PREP_WIDTH, PREP_WIDTH));
    assert_eq!((o.quotient_chunks.len(), o.random.as_ref().unwrap().len()), (QUOTIENT_CHUNKS, EXT));
    let (random, fri) = &p.opening_proof;
    let measured: Vec<(usize, usize, usize, usize)> = random
        .iter()
        .zip(&fri.input_openings)
        .map(|(r, b)| (r.len(), b.opened_values[0][0].len(), r[0].len(), r[0][0].len()))
        .collect();
    assert_eq!(measured, ROUNDS.map(|r| (r.matrices, r.width, r.points, r.random)).to_vec());
    for b in &fri.input_openings {
        assert_eq!((b.opened_values.len(), b.opening_proof.0.len(), b.opening_proof.0[0][0].len()), (NUM_QUERIES, NUM_QUERIES, SALT));
        assert!(b.opening_proof.1.sibling_hashes.len() <= NUM_QUERIES * LOG_LDE);
    }
    let arities: Vec<usize> = fri.commit_phase_openings.iter().map(|s| s.sibling_values[0].len() + 1).collect();
    assert_eq!(arities, LOG_ARITIES.map(|a| 1 << a).to_vec());
    for (s, h) in fri.commit_phase_openings.iter().zip(ROUND_HEIGHTS) {
        assert!(s.opening_proof.1.sibling_hashes.len() <= NUM_QUERIES * h);
    }
    assert_eq!((fri.commit_phase_commits.len(), fri.final_poly.len(), p.degree_bits), (LOG_ARITIES.len(), FINAL_POLY_LEN, DEGREE_BITS));
}

/// Every list of a proof one item longer or shorter, emptied or (an option) left out is refused by `shape::holds`, and so by
/// `read` and `verify`: one mutant for each place in the proof's structure. A multiproof may be any length up to its bound (where
/// the queries land decides it, and the verifier checks it), and one past it is refused.
#[test]
fn every_other_shape_is_refused() {
    use serde_json::Value;
    let c = honest();
    let bytes = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    let tree = serde_json::to_value(postcard::from_bytes::<Proof<Config>>(&bytes).unwrap()).unwrap();
    // one concrete path for each place in the structure, every list and option: an index into a list of queries or of values
    // stands for all of them (the first two are walked), one into a short list (rounds, matrices, points) is a place of its own
    fn places(v: &Value, at: String, key: String, seen: &mut Vec<(String, String)>) {
        match v {
            Value::Array(a) => {
                if !seen.iter().any(|(k, _)| *k == key) {
                    seen.push((key.clone(), at.clone()));
                }
                for (i, x) in a.iter().enumerate().take(if a.len() > 8 { 2 } else { a.len() }) {
                    let k = if a.len() > 8 { "*".to_string() } else { i.to_string() };
                    places(x, format!("{at}/{i}"), format!("{key}/{k}"), seen);
                }
            }
            Value::Object(o) => {
                for (k, x) in o {
                    places(x, format!("{at}/{k}"), format!("{key}/{k}"), seen);
                }
            }
            _ => {}
        }
    }
    let mut seen = vec![];
    places(&tree, String::new(), String::new(), &mut seen);
    let (mut refused, mut undecodable, mut multiproofs) = (0, 0, 0);
    for (key, at) in &seen {
        let multiproof = key.ends_with("sibling_hashes");
        for what in ["push", "pop", "clear", "none"] {
            let mut v = tree.clone();
            let node = v.pointer_mut(at).unwrap();
            match what {
                "push" => {
                    let a = node.as_array_mut().unwrap();
                    a.push(a.last().cloned().unwrap_or(Value::from(0)));
                }
                "pop" => drop(node.as_array_mut().unwrap().pop()),
                "clear" => node.as_array_mut().unwrap().clear(),
                _ => *node = Value::Null,
            }
            if v == tree {
                continue;
            }
            let Ok(p) = serde_json::from_value::<Proof<Config>>(v) else {
                undecodable += 1;
                continue;
            };
            let b = postcard::to_allocvec(&p).unwrap();
            if multiproof {
                multiproofs += 1;
                assert!(shape::holds(&p), "{at}: {what} keeps a multiproof within its bound");
                assert_eq!(shape::encoded_len(&p), b.len(), "{at}: {what}: the one encoding's length");
            } else {
                assert!(!shape::holds(&p) && read(&b).is_none(), "{at}: {what}");
                refused += 1;
            }
            assert!(!verify(&b, &c.s), "{at}: {what}");
        }
    }
    // one past each multiproof's bound
    let p = postcard::from_bytes::<Proof<Config>>(&bytes).unwrap();
    let mut q = postcard::from_bytes::<Proof<Config>>(&bytes).unwrap();
    q.opening_proof.1.input_openings[2].opening_proof.1.sibling_hashes.resize(NUM_QUERIES * shape::LOG_LDE + 1, [0; 32]);
    assert!(!shape::holds(&q));
    let mut q = postcard::from_bytes::<Proof<Config>>(&bytes).unwrap();
    q.opening_proof.1.commit_phase_openings[2].opening_proof.1.sibling_hashes.resize(NUM_QUERIES * shape::ROUND_HEIGHTS[2] + 1, [0; 32]);
    assert!(!shape::holds(&q) && shape::holds(&p));
    println!("{} places: {refused} mutants refused by their shape, {multiproofs} multiproofs within their bounds, {undecodable} did not decode", seen.len());
    assert_eq!(multiproofs, 3 * (shape::ROUNDS.len() + shape::LOG_ARITIES.len()), "each multiproof pushed, popped and emptied");
}
