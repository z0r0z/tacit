//! Fuzzes what the block program does with posted bytes, natively.
//!
//! Anyone may queue up to 126,976 bytes, and a block must read them. So for any posted bytes, with a builder's honest answers and
//! witnesses, `plan` and `run` must return Ok: a panic is an entry no proof can be made over, and an Err is an entry no block can hold.
//! Only bytes the landing contract's `force` would queue in that state are judged (`queueable`): the program takes a spend against
//! an anchor it does not know and leaves that anchor to the contract, so an entry anchored elsewhere exits from a pool its notes
//! were never in.
//! Cases are honest spends (`bench`) posted as queue entries and mutated: the raw bytes, the framing, the public words, the spend's
//! fields with its body hash put right again (so the case reaches the proof check), proofs of the one shape with other values, and
//! proofs of the one shape with other multiproof lengths (so the case reaches Plonky3's verifier).
//!
//! Build with overflow checks, as the guests are built:
//!   CARGO_PROFILE_RELEASE_OVERFLOW_CHECKS=true cargo run --release --features bench --example fuzz_forced -- <out dir> <seconds> [threads] [seed]
//!
//! <out>/findings/  one `.payloads` + `.in` (when an input was built) + `.txt` per finding. Exit code 1 if there is any.
//! <out>/corpus/    up to CORPUS_MAX inputs with the words the native program commits (`.in`, `.words`), for the guests' executors
//!                  (`guest_gate corpus` in ../ziren-block/host and ../sp1-block/host).

#[cfg(not(feature = "bench"))]
fn main() {
    eprintln!("build with --features bench");
    std::process::exit(2);
}

#[cfg(feature = "bench")]
fn main() {
    real::main()
}

#[cfg(feature = "bench")]
mod real {
    use std::cell::RefCell;
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};
    use tacit_block_v2::testing::NfTree;
    use tacit_block_v2::{self as blk, BlockIn, Dest, Spend, SpendData};
    use tacit_spend_v2::relation::SpendRelation as R;
    use tacit_spend_v2::{bench, read};

    const CORPUS_MAX: usize = 600;
    const MODULUS: u32 = 0x7f00_0001;

    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^ (z >> 31)
        }
        fn below(&mut self, n: usize) -> usize {
            if n == 0 { 0 } else { (self.next() % n as u64) as usize }
        }
        fn edge(&mut self) -> u64 {
            match self.below(10) {
                0 => 0,
                1 => 1,
                2 => u64::MAX,
                3 => u64::MAX - 1,
                4 => u32::MAX as u64,
                5 => 1u64 << 63,
                6 => 999,
                7 => 1000,
                8 => 100_000 + self.below(8) as u64,
                _ => self.next(),
            }
        }
        fn canonical_word(&mut self) -> [u8; 32] {
            let mut w = [0u8; 32];
            for c in w.chunks_mut(4) {
                let v = match self.below(4) {
                    0 => 0,
                    1 => MODULUS - 1,
                    _ => (self.next() as u32) % MODULUS,
                };
                c.copy_from_slice(&v.to_be_bytes());
            }
            w
        }
    }

    /// An honest spend as it could be posted, and the context (state and nullifier tree) it is read in.
    struct Seed {
        ctx: usize,
        spend: Spend,
        proof: Vec<u8>,
        memos: [Vec<u8>; 2],
        data: SpendData,
    }

    impl Seed {
        fn payload(&self) -> Vec<u8> {
            blk::forced_payload(&self.spend, &self.proof, [&self.memos[0], &self.memos[1]], &self.data)
        }
    }

    struct Ctx {
        state: blk::State,
        tree: NfTree,
        /// The note roots the landing contract knows in this state: those its blocks produced (none at genesis).
        known: Vec<[u8; 32]>,
    }

    /// Whether `TacitBlocksV2.force` would queue these bytes in this state, as far as the bytes and the known roots decide it (the
    /// pending deposit a deposit's header must name, the fee and the deployment's least size only refuse more).
    fn queueable(ctx: &Ctx, p: &[u8]) -> bool {
        if p.len() < blk::FORCED_HEADER || p.len() > blk::MAX_FORCED_LEN {
            return false;
        }
        let (anchor, flags) = (&p[..32], p[64]);
        (anchor == [0u8; 32] || ctx.known.iter().any(|r| r[..] == *anchor))
            && flags & !3 == 0
            && (flags & 2 == 0 || blk::asset_index(p[32..64].try_into().unwrap()).is_some())
            && (flags & 1 == 0 || p.len() >= blk::FORCED_HEADER + blk::FORCED_DEPOSIT)
    }

    fn setup() -> (Vec<Ctx>, Vec<Seed>) {
        let n = 2;
        let (deposits, spends) = bench::blocks_for(n, 31337, &[0x11; 20], [1, 2]);
        let t0 = NfTree::default();
        let mut t1 = t0.clone();
        let (_, keys) = blk::plan::<R>(&deposits.prev, &deposits.caps, &deposits.own, &[], &[], &[]).unwrap();
        for k in &keys {
            t1.insert(k);
        }
        assert_eq!(t1.root(), spends.prev.nf_root);
        let ctx = vec![Ctx { state: deposits.prev.clone(), tree: t0, known: vec![] }, Ctx { state: spends.prev.clone(), tree: t1, known: vec![spends.prev.notes.root] }];
        let mut seeds = vec![];
        for (c, b) in [(0, &deposits), (1, &spends)] {
            for (i, s) in b.own.iter().enumerate() {
                let memos = if c == 0 { [vec![i as u8; blk::MEMO_LEN], vec![0u8; blk::MEMO_LEN]] } else { [vec![1u8; blk::MEMO_LEN], vec![2u8; blk::MEMO_LEN]] };
                let seed = Seed { ctx: c, spend: Spend::from_publics::<R>(&s.publics).unwrap(), proof: s.proof.clone(), memos, data: s.data.clone() };
                let p = seed.payload();
                let (parsed, f) = blk::forced_spend::<R>(&p).expect("a seed parses as posted");
                assert_eq!(parsed, seed.spend);
                assert_eq!(f.data, seed.data);
                seeds.push(seed);
            }
        }
        (ctx, seeds)
    }

    /// The same proof with other multiproof lengths, in its one encoding: still of the one shape, so it reaches the verifier.
    fn other_siblings(rng: &mut Rng, bytes: &[u8]) -> Vec<u8> {
        let Some(mut p) = read(bytes) else { return bytes.to_vec() };
        macro_rules! bend {
            ($v:expr) => {{
                let v = &mut $v;
                let n = v.len();
                match rng.below(7) {
                    0 => v.clear(),
                    1 => v.truncate(rng.below(n + 1)),
                    2 => v.truncate(n.saturating_sub(1)),
                    3 => {
                        if n > 0 {
                            let x = v[rng.below(n)].clone();
                            v.push(x);
                        }
                    }
                    4 => {
                        if n > 1 {
                            let (a, b) = (rng.below(n), rng.below(n));
                            v.swap(a, b);
                        }
                    }
                    5 => {
                        if n > 0 {
                            let i = rng.below(n);
                            v.remove(i);
                        }
                    }
                    _ => {
                        if n > 0 {
                            let x = v[rng.below(n)].clone();
                            let to = n + rng.below(96);
                            v.resize(to, x);
                        }
                    }
                }
            }};
        }
        let fri = &mut p.opening_proof.1;
        if rng.below(2) == 0 {
            let i = rng.below(fri.input_openings.len());
            bend!(fri.input_openings[i].opening_proof.1.sibling_hashes);
        } else {
            let i = rng.below(fri.commit_phase_openings.len());
            bend!(fri.commit_phase_openings[i].opening_proof.1.sibling_hashes);
        }
        postcard::to_allocvec(&p).unwrap()
    }

    fn case(rng: &mut Rng, seeds: &[Seed]) -> (usize, Vec<u8>) {
        let s = &seeds[rng.below(seeds.len())];
        let mut m = Seed { ctx: s.ctx, spend: s.spend.clone(), proof: s.proof.clone(), memos: s.memos.clone(), data: s.data.clone() };
        let kind = rng.below(12);
        let mut p;
        match kind {
            // raw bytes
            0 => {
                p = m.payload();
                for _ in 0..1 + rng.below(16) {
                    let i = rng.below(p.len());
                    p[i] = rng.next() as u8;
                }
            }
            // framing: any length, the header alone, the largest
            1 => {
                p = m.payload();
                let n = match rng.below(4) {
                    0 => rng.below(p.len() + 1),
                    1 => blk::FORCED_HEADER + rng.below(512),
                    2 => blk::MAX_FORCED_LEN,
                    _ => p.len() + rng.below(blk::MAX_FORCED_LEN - p.len().min(blk::MAX_FORCED_LEN) + 1),
                };
                p.resize(n, rng.next() as u8);
            }
            // the proof's length field
            2 => {
                p = m.payload();
                let at = blk::FORCED_HEADER + if m.spend.dep > 0 { blk::FORCED_DEPOSIT } else { 0 } + 320;
                let v: u32 = [0, 1, u32::MAX, u32::MAX - 3, p.len() as u32, m.proof.len() as u32 - 1, m.proof.len() as u32 + 1, rng.next() as u32][rng.below(8)];
                p[at..at + 4].copy_from_slice(&v.to_be_bytes());
            }
            // a proof that is noise
            3 => {
                m.proof = (0..rng.below(120_000)).map(|_| rng.next() as u8).collect();
                p = m.payload();
            }
            // a proof of the one shape with other values
            4 | 5 => {
                for _ in 0..1 + rng.below(if kind == 4 { 2 } else { 64 }) {
                    let i = rng.below(m.proof.len().saturating_sub(4));
                    let v: u32 = match rng.below(5) {
                        0 => 0,
                        1 => MODULUS - 1,
                        2 => MODULUS,
                        3 => u32::MAX,
                        _ => (rng.next() as u32) % MODULUS,
                    };
                    m.proof[i..i + 4].copy_from_slice(&v.to_le_bytes());
                }
                p = m.payload();
            }
            // a proof of the one shape with other multiproof lengths
            6 | 7 => {
                for _ in 0..1 + rng.below(4) {
                    m.proof = other_siblings(rng, &m.proof);
                }
                p = m.payload();
            }
            // another spend's proof
            8 => {
                m.proof = seeds[rng.below(seeds.len())].proof.clone();
                m.spend.fee = m.spend.fee.wrapping_add(rng.below(3) as u64);
                p = m.payload();
            }
            // other public words and data, with the body hash put right again
            _ => {
                for _ in 0..1 + rng.below(3) {
                    match rng.below(12) {
                        0 => m.spend.dep = rng.edge(),
                        1 => m.spend.exit = rng.edge(),
                        2 => m.spend.fee = rng.edge(),
                        3 => m.spend.asset[31] = rng.below(7) as u8,
                        4 => m.spend.nf[rng.below(2)] = if rng.below(3) == 0 { [0u8; 32] } else { rng.canonical_word() },
                        5 => m.spend.nf[1] = m.spend.nf[0],
                        6 => m.spend.out[rng.below(2)] = if rng.below(3) == 0 { [0u8; 32] } else { rng.canonical_word() },
                        7 => m.spend.out[1] = m.spend.out[0],
                        8 => m.spend.root = if rng.below(3) == 0 { [0u8; 32] } else { rng.canonical_word() },
                        9 => m.data.amounts = [rng.edge(), rng.edge()],
                        10 => {
                            m.data.dest = match rng.below(4) {
                                0 => Dest::None,
                                1 => Dest::Address([if rng.below(2) == 0 { 0 } else { 0xff }; 20]),
                                2 => Dest::Move { to: [rng.below(2) as u8; 20], note: rng.canonical_word() },
                                _ => Dest::Move { to: [0xff; 20], note: [0xff; 32] },
                            }
                        }
                        _ => m.data.salt = rng.canonical_word(),
                    }
                }
                for i in 0..2 {
                    m.data.memo_hashes[i] = if m.spend.out[i] == [0u8; 32] { [0u8; 32] } else { blk::memo_hash(&m.memos[i]) };
                }
                m.spend.body = blk::body_hash(&blk::body_bytes(&blk::chain_binding(31337, &[0x11; 20]), &m.spend, &m.data));
                p = m.payload();
            }
        }
        p.truncate(blk::MAX_FORCED_LEN);
        (m.ctx, p)
    }

    thread_local! {
        static PANIC: RefCell<String> = const { RefCell::new(String::new()) };
    }

    enum Outcome {
        Ok { input: Vec<u8>, words: Vec<u8> },
        Finding { kind: &'static str, why: String, input: Option<Vec<u8>> },
    }

    fn judge(ctx: &Ctx, queued: &[Vec<u8>], caps: [u64; blk::ASSETS]) -> Outcome {
        let input: RefCell<Option<Vec<u8>>> = RefCell::new(None);
        let r = catch_unwind(AssertUnwindSafe(|| -> Result<(Vec<u8>, Vec<u8>), String> {
            // the builder's honest answers
            let members: Vec<Vec<_>> = queued
                .iter()
                .map(|p| blk::forced_spend::<R>(p).map_or(vec![], |(s, _)| s.spent_keys().iter().map(|k| ctx.tree.member(k)).collect()))
                .collect();
            let mut b = BlockIn { prev: ctx.state.clone(), own: vec![], skipped: vec![], queued: queued.to_vec(), members, nfw: vec![], time: 10, fee_to: [0x22; 20], caps };
            // (kept before the program runs, so a panic in `plan` still leaves bytes to hand a guest)
            *input.borrow_mut() = Some(b.to_bytes());
            let (_, keys) = blk::plan::<R>(&b.prev, &b.caps, &b.own, &b.skipped, &b.queued, &b.members).map_err(|e| format!("plan: {e}"))?;
            let mut tree = ctx.tree.clone();
            b.nfw = keys.iter().map(|k| tree.insert(k)).collect();
            let bytes = b.to_bytes();
            *input.borrow_mut() = Some(bytes.clone());
            let words = blk::run::<R>(&bytes).map_err(|e| format!("run: {e}"))?;
            Ok((bytes, words))
        }));
        match r {
            Ok(Ok((input, words))) => Outcome::Ok { input, words },
            Ok(Err(why)) => Outcome::Finding { kind: "refused", why, input: input.into_inner() },
            Err(_) => Outcome::Finding { kind: "panic", why: PANIC.with(|p| p.borrow().clone()), input: input.into_inner() },
        }
    }

    fn save_finding(dir: &Path, n: usize, kind: &str, why: &str, queued: &[Vec<u8>], input: Option<&[u8]>) {
        let base = dir.join(format!("{kind}-{n:06}"));
        let mut all = vec![];
        for p in queued {
            all.extend_from_slice(&(p.len() as u32).to_be_bytes());
            all.extend_from_slice(p);
        }
        let _ = std::fs::write(base.with_extension("payloads"), all);
        let _ = std::fs::write(base.with_extension("txt"), why);
        if let Some(b) = input {
            let _ = std::fs::write(base.with_extension("in"), b);
        }
        eprintln!("FINDING {kind}-{n:06}: {why}");
    }

    pub fn main() {
        let args: Vec<String> = std::env::args().skip(1).collect();
        if args.len() < 2 {
            eprintln!("usage: fuzz_forced <out dir> <seconds> [threads] [seed]");
            std::process::exit(2);
        }
        let out = PathBuf::from(&args[0]);
        let secs: u64 = args[1].parse().expect("seconds");
        let threads: usize = args.get(2).map_or_else(|| std::thread::available_parallelism().map_or(1, |n| n.get()), |t| t.parse().expect("threads"));
        let seed: u64 = args.get(3).map_or(1, |s| s.parse().expect("seed"));
        let (findings, corpus) = (out.join("findings"), out.join("corpus"));
        std::fs::create_dir_all(&findings).unwrap();
        std::fs::create_dir_all(&corpus).unwrap();
        // a harness without overflow checks would pass what the guests panic on
        let one = std::hint::black_box(1u8);
        if catch_unwind(|| std::hint::black_box(255u8) + one).is_ok() {
            eprintln!("built without overflow checks: set CARGO_PROFILE_RELEASE_OVERFLOW_CHECKS=true");
            std::process::exit(2);
        }
        let (ctx, seeds) = setup();
        for s in &seeds {
            assert!(queueable(&ctx[s.ctx], &s.payload()), "the contract would not queue an honest entry: the harness is wrong");
            match judge(&ctx[s.ctx], &[s.payload()], [blk::NO_CAP; blk::ASSETS]) {
                Outcome::Ok { .. } => {}
                Outcome::Finding { kind, why, .. } => panic!("an honest entry is a finding ({kind}: {why}): the harness is wrong"),
            }
        }
        // what `queueable` is for: an honest exit from the second state, read in the first, whose pool is empty
        {
            let exit = seeds.iter().find(|s| s.ctx == 1 && s.spend.exit > 0).unwrap().payload();
            assert!(!queueable(&ctx[0], &exit), "force refuses an anchor the chain does not know");
            match judge(&ctx[0], &[exit], [blk::NO_CAP; blk::ASSETS]) {
                Outcome::Finding { why, .. } if why.contains("pays out more than the pool holds") => eprintln!("control: an exit anchored in another state is `{why}`, and is not queueable there"),
                _ => panic!("control: expected the program to refuse an exit anchored in another state"),
            }
        }
        std::panic::set_hook(Box::new(|info| {
            let s = format!("{info}");
            PANIC.with(|p| *p.borrow_mut() = s);
        }));
        let (cases, found, kept, shaped, slowest) = (AtomicU64::new(0), AtomicUsize::new(0), AtomicUsize::new(0), AtomicU64::new(0), AtomicU64::new(0));
        let start = Instant::now();
        std::thread::scope(|sc| {
            for t in 0..threads {
                let (ctx, seeds, findings, corpus) = (&ctx, &seeds, &findings, &corpus);
                let (cases, found, kept, shaped, slowest) = (&cases, &found, &kept, &shaped, &slowest);
                sc.spawn(move || {
                    let mut rng = Rng(seed ^ (t as u64 + 1).wrapping_mul(0xd134_2543_de82_ef95));
                    while start.elapsed() < Duration::from_secs(secs) && found.load(Ordering::Relaxed) < 1000 {
                        let (c, first) = case(&mut rng, seeds);
                        if !queueable(&ctx[c], &first) {
                            continue;
                        }
                        let mut queued = vec![first];
                        // a block reads up to four entries that must be read: repeats and company in one block
                        if rng.below(4) == 0 {
                            for _ in 0..1 + rng.below(3) {
                                let next = if rng.below(3) == 0 { queued[0].clone() } else { case(&mut rng, seeds).1 };
                                if queueable(&ctx[c], &next) {
                                    queued.push(next);
                                }
                            }
                        }
                        let caps = if rng.below(5) == 0 { [rng.edge(), rng.edge(), rng.edge(), rng.edge()] } else { [blk::NO_CAP; blk::ASSETS] };
                        let is_shaped = catch_unwind(|| blk::forced_parts(&queued[0]).is_some_and(|f| read(&queued[0][f.proof.0..f.proof.1]).is_some())).unwrap_or(false);
                        shaped.fetch_add(is_shaped as u64, Ordering::Relaxed);
                        let t0 = Instant::now();
                        let o = judge(&ctx[c], &queued, caps);
                        slowest.fetch_max(t0.elapsed().as_millis() as u64, Ordering::Relaxed);
                        match o {
                            Outcome::Ok { input, words } => {
                                if rng.below(if is_shaped { 8 } else { 64 }) == 0 {
                                    let k = kept.fetch_add(1, Ordering::Relaxed);
                                    if k < CORPUS_MAX {
                                        let _ = std::fs::write(corpus.join(format!("{k:06}.in")), &input);
                                        let _ = std::fs::write(corpus.join(format!("{k:06}.words")), &words);
                                    }
                                }
                            }
                            Outcome::Finding { kind, why, input } => {
                                let n = found.fetch_add(1, Ordering::Relaxed);
                                save_finding(findings, n, kind, &why, &queued, input.as_deref());
                            }
                        }
                        let n = cases.fetch_add(1, Ordering::Relaxed) + 1;
                        if n % 5000 == 0 {
                            eprintln!("{n} cases, {} of the one shape, {} findings, {:.0} s", shaped.load(Ordering::Relaxed), found.load(Ordering::Relaxed), start.elapsed().as_secs_f64());
                        }
                    }
                });
            }
        });
        let f = found.load(Ordering::Relaxed);
        println!(
            "{} cases in {:.0} s on {threads} threads (seed {seed}): {} with a first proof of the one shape, {f} findings, slowest case {} ms, {} inputs kept",
            cases.load(Ordering::Relaxed),
            start.elapsed().as_secs_f64(),
            shaped.load(Ordering::Relaxed),
            slowest.load(Ordering::Relaxed),
            kept.load(Ordering::Relaxed).min(CORPUS_MAX)
        );
        std::process::exit(if f > 0 { 1 } else { 0 });
    }
}
