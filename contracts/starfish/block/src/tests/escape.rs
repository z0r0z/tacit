//! Escape from a poisoned queue: a block may pass over the queue's next entries unread, given only their payload hashes, so that an
//! entry that stops the block program (a panic in a guest, which cannot survive one) or that one leg's build of it refuses and the
//! other's takes (two legs committing different words) cannot hold the chain. Under `Sham` no entry does either, so the entries here
//! stop or split relations made for the purpose. When a block may pass entries over is the landing contract's to say (its count is
//! word 12's first four bytes): its tests, and the replay of the engine's runs, whose blocks pass entries over and whose words named
//! a moment too early are refused (`engine.rs`).

use super::*;
use std::panic::{catch_unwind, AssertUnwindSafe};

/// The leaf a poisoned entry's spend makes: canonical under `Sham`, and in no other spend here.
const MARK: [u8; 32] = [1u8; 32];

/// `Sham` as built for a zkVM whose proof verifier panics on one proof: that of a spend whose public values hold `MARK`.
struct Brittle;

impl Relation for Brittle {
    const ID: [u8; 32] = Sham::ID;

    fn canonical(w: &[u8; 32]) -> bool {
        Sham::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        Sham::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        Sham::zeros()
    }

    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        assert!(!publics.contains(&MARK), "the verifier panics on this proof");
        Sham::verify(publics, proof)
    }
}

/// `Sham` as built for a zkVM whose proof verifier refuses that proof, which the other leg's takes.
struct Picky;

impl Relation for Picky {
    const ID: [u8; 32] = Sham::ID;

    fn canonical(w: &[u8; 32]) -> bool {
        Sham::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        Sham::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        Sham::zeros()
    }

    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        !publics.contains(&MARK) && Sham::verify(publics, proof)
    }
}

/// Bytes the landing contract queues (no anchor, a known asset, no flags) that are no spend, `n` long.
fn garbage(n: usize) -> Vec<u8> {
    let mut g = [Z.as_slice(), &ETH_ASSET, &[0u8]].concat();
    g.extend(b"an entry no block should have to read".iter().cycle().take(n.saturating_sub(g.len())));
    g
}

fn holds_bytes(hay: &[u8], needle: &[u8]) -> bool {
    hay.windows(needle.len()).any(|w| w == needle)
}

/// The queue's hash after `entries`, from `from`, as the landing contract chains them.
fn chained(from: [u8; 32], entries: &[Vec<u8>]) -> [u8; 32] {
    entries.iter().fold(from, |q, p| queue_step(&q, &payload_hash(p)))
}

/// A block that passes over the queue's next entries is given their payload hashes and no byte of them: it moves the queue past
/// them exactly where the landing contract chained them (where the block that reads them all moves it), takes none of them (a
/// sound deposit among them is not taken in: on the contract it stays pending), says how many in word 12, and reads the entries
/// after them as ever. What it passes over costs the program's input 32 bytes, however long the entry. A wrong hash moves the queue
/// elsewhere, where the contract's hash is not.
#[test]
fn a_block_passes_over_entries_unread_by_their_hashes() {
    let (base, notes) = chain_with_notes();
    let ch = base.state.chain;
    let r1 = base.state.notes.root;
    let junk = garbage(200);
    let (d, di) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(1), Z], [5_000, 0, 0], Dest::None, [5_000, 0], 1);
    let deposit = post(&d, &di);
    let record = deposit_record(&ETH_ASSET, d.dep, &d.body, 5_000);
    let (s, si) = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(2), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 2);
    let send = post(&s, &si);
    let queue = vec![junk.clone(), deposit.clone(), send.clone()];
    let q = chained(base.state.queue_hash, &queue);

    // read, the deposit and the send are taken
    let read = base.clone().block_to(&[], &queue, T2, LEADER).unwrap();
    assert_eq!((read.taken.clone(), read.out.skipped), (vec![false, true, true], 0));
    assert!(read.data.deposits.contains(&record));

    for k in 1..=2usize {
        let mut c = base.clone();
        let skipped: Vec<[u8; 32]> = queue[..k].iter().map(|p| payload_hash(p)).collect();
        let built = c.block_skipping(&skipped, &[], &queue[k..], T2, LEADER).unwrap();
        assert_eq!(built.taken, read.taken[k..], "the entries after them are read as ever");
        assert_eq!(built.out.skipped as usize, k);
        assert_eq!(&built.out.words()[12][..4], &(k as u32).to_be_bytes(), "word 12 says how many");
        assert_eq!((c.state.queue_len, c.state.queue_hash), (base.state.queue_len + 3, q), "the queue moves past every one");
        assert_eq!((built.out.queue_len, built.out.queue_hash), (read.out.queue_len, read.out.queue_hash));
        assert_eq!(built.data.deposits.contains(&record), k < 2, "a deposit passed over is not taken in");
        for (j, p) in queue.iter().enumerate() {
            assert_eq!(holds_bytes(&built.input, p), j >= k, "the input holds the entries read and none passed over");
            assert_eq!(holds_bytes(&built.input, &payload_hash(p)), j < k);
        }
    }

    // passing over 100 KB of garbage costs the input what passing over 40 bytes does
    let (small, big) = (garbage(40), garbage(100_000));
    let a = base.clone().block_skipping(&[payload_hash(&small)], &[], &[], T2, LEADER).unwrap();
    let b = base.clone().block_skipping(&[payload_hash(&big)], &[], &[], T2, LEADER).unwrap();
    assert_eq!(a.input.len(), b.input.len());
    assert_eq!(b.out.queue_hash, chained(base.state.queue_hash, &[big]), "a block of nothing but an entry passed over is a block");
    assert!(base.clone().block_skipping(&[], &[], &[], T2, LEADER).unwrap_err().contains("an empty block"));

    // a hash that is not the entry's: the program cannot tell, and the queue ends where the contract's hash is not
    let mut wrong = payload_hash(&junk);
    wrong[0] ^= 1;
    let off = base.clone().block_skipping(&[wrong], &[], &queue[1..], T2, LEADER).unwrap();
    assert_eq!(off.out.queue_len, read.out.queue_len);
    assert_ne!(off.out.queue_hash, q);
}

/// An entry that stops the program, as a verifier that panics on its proof would in a guest: every block that reads it fails,
/// whatever else it holds, so once it is overdue no block could land. Passed over by its hash it is never read: the block builds,
/// and the program run on its input commits the words of the same block built under `Sham`, which never panics.
#[test]
fn an_entry_that_stops_the_program_is_passed_over_unread() {
    let (c, notes) = chain_with_notes();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (p, pi) = spend(&ch, ETH_ASSET, Z, [Z; 2], [MARK, Z], [5_000, 0, 0], Dest::None, [5_000, 0], 3);
    let poison = post(&p, &pi);
    let (s, si) = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(4), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 4);
    let send = post(&s, &si);
    let own = spend(&ch, DAI_ASSET, r1, [notes[2][0].1, Z], [leaf(5), Z], [0, 0, 2_000_000], Dest::None, [0, 0], 5).1;
    for queued in [vec![poison.clone()], vec![poison.clone(), send.clone()], vec![send.clone(), poison.clone()]] {
        let members: Vec<_> = queued.iter().map(|q| c.answers(q)).collect();
        let read = catch_unwind(AssertUnwindSafe(|| plan::<Brittle>(&c.state, &c.caps, std::slice::from_ref(&own), &[], &queued, &members)));
        assert!(read.is_err(), "a block that reads it stops");
    }

    let skipped = [payload_hash(&poison)];
    let members = vec![c.answers(&send)];
    let (taken, keys) = plan::<Brittle>(&c.state, &c.caps, std::slice::from_ref(&own), &skipped, std::slice::from_ref(&send), &members).unwrap();
    assert_eq!(taken, vec![true]);
    let mut nfs = c.nfs.clone();
    let nfw: Vec<NfWitness> = keys.iter().map(|k| nfs.insert(k)).collect();
    let input = BlockIn { prev: c.state.clone(), own: vec![own.clone()], skipped: skipped.to_vec(), queued: vec![send.clone()], members, nfw, time: T2, fee_to: LEADER, caps: c.caps };
    let words = run::<Brittle>(&input.to_bytes()).unwrap();
    let built = c.clone().block_skipping(&skipped, &[own], &[send], T2, LEADER).unwrap();
    assert_eq!((words, built.out.skipped), (built.out.encode(), 1));
}

/// An entry one leg's build refuses and the other's takes: run on the same input, the legs do not commit the same words (here the
/// refusing leg commits none: the block it reads takes one spend fewer than its witnesses are for), so a block that reads it never
/// has the proofs a landing needs from both. Passed over by its hash, both commit the block's words.
#[test]
fn an_entry_one_leg_refuses_is_passed_over_unread() {
    let (c, notes) = chain_with_notes();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    let (p, pi) = spend(&ch, ETH_ASSET, Z, [Z; 2], [MARK, Z], [5_000, 0, 0], Dest::None, [5_000, 0], 6);
    let poison = post(&p, &pi);
    let (s, si) = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(7), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 7);
    let send = post(&s, &si);

    let read = c.clone().block_to(&[], &[poison.clone(), send.clone()], T2, LEADER).unwrap();
    assert_eq!(read.taken, vec![true, true], "the leg that takes it");
    let taking = run::<Sham>(&read.input);
    assert_eq!(taking, Ok(read.out.encode()));
    assert_ne!(run::<Picky>(&read.input), taking, "the legs disagree");
    // nor can a builder satisfy both: built as the refusing leg sees it, the other leg disagrees the other way
    let members: Vec<_> = [&poison, &send].iter().map(|q| c.answers(q)).collect();
    let (taken, keys) = plan::<Picky>(&c.state, &c.caps, &[], &[], &[poison.clone(), send.clone()], &members).unwrap();
    assert_eq!(taken, vec![false, true]);
    let mut nfs = c.nfs.clone();
    let nfw: Vec<NfWitness> = keys.iter().map(|k| nfs.insert(k)).collect();
    let refusing = BlockIn { prev: c.state.clone(), own: vec![], skipped: vec![], queued: vec![poison.clone(), send.clone()], members, nfw, time: T2, fee_to: LEADER, caps: c.caps }.to_bytes();
    assert!(run::<Picky>(&refusing).is_ok());
    assert_ne!(run::<Sham>(&refusing), run::<Picky>(&refusing));

    let passed = c.clone().block_skipping(&[payload_hash(&poison)], &[], &[send], T2, LEADER).unwrap();
    let words = passed.out.encode();
    assert_eq!((run::<Sham>(&passed.input), run::<Picky>(&passed.input)), (Ok(words.clone()), Ok(words)));
}
