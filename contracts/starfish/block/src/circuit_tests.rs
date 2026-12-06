//! The spend circuit (`contracts/starfish/circuit`) against this crate: a test spend built here with the Rust Poseidon2, its
//! notes in a note tree that `Notes::append` builds, written as the circuit's `Prover.toml`. `nargo execute` on that file must
//! succeed, which shows the circuit's tree and hashes are the block program's. Set TACIT_V2_WRITE_PROVER=1 to rewrite it.

use crate::poseidon2::{self, permutation, Fe};
use crate::{Notes, Relation, ETH_ASSET, PUBLICS, TAC_ASSET, TREE_DEPTH};

const PROVER_TOML: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../circuit/Prover.toml");

/// The note tree under the circuit's hash, with no proof check: only for building trees here.
struct Tree;

impl Relation for Tree {
    const ID: [u8; 32] = [0u8; 32];
    fn canonical(w: &[u8; 32]) -> bool {
        poseidon2::canonical(w)
    }
    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        poseidon2::node(a, b)
    }
    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        poseidon2::zeros()
    }
    fn verify(_: &[[u8; 32]; PUBLICS], _: &[u8]) -> bool {
        false
    }
}

fn f(v: u128) -> Fe {
    Fe::from_u128(v)
}

fn word(w: &[u8; 32]) -> Fe {
    Fe::from_be(w).unwrap()
}

/// The circuit's note hashes (`main.nr`), one permutation each with a tag in the capacity element.
fn owner_of(secret: Fe) -> Fe {
    permutation([secret, Fe::ZERO, Fe::ZERO, f(1)])[0]
}

fn leaf(asset: Fe, value: u64, owner: Fe, rho: Fe) -> Fe {
    let key = permutation([owner, rho, Fe::ZERO, f(2)])[0];
    permutation([asset, f(value as u128), key, f(3)])[0]
}

fn nullifier(secret: Fe, index: u32) -> Fe {
    permutation([secret, f(index as u128), Fe::ZERO, f(4)])[0]
}

/// Every leaf's path in a tree of `leaves` (empty subtrees are the zero roots), and the root.
fn paths(leaves: &[Fe]) -> (Vec<[Fe; TREE_DEPTH]>, Fe) {
    let z = poseidon2::zeros();
    let mut levels: Vec<Vec<Fe>> = vec![leaves.to_vec()];
    for d in 0..TREE_DEPTH {
        let below = &levels[d];
        let up = below.chunks(2).map(|p| word(&poseidon2::node(&p[0].to_be(), &p.get(1).copied().map(|x| x.to_be()).unwrap_or(z[d])))).collect();
        levels.push(up);
    }
    let path = |i: usize| -> [Fe; TREE_DEPTH] {
        std::array::from_fn(|d| levels[d].get((i >> d) ^ 1).copied().unwrap_or_else(|| word(&z[d])))
    };
    ((0..leaves.len()).map(path).collect(), levels[TREE_DEPTH][0])
}

fn hex(x: &Fe) -> String {
    let b = x.to_be();
    let mut s = String::from("\"0x");
    for v in b {
        s.push_str(&format!("{v:02x}"));
    }
    s.push('"');
    s
}

fn list(xs: &[Fe]) -> String {
    format!("[{}]", xs.iter().map(hex).collect::<Vec<_>>().join(", "))
}

#[test]
fn prover_toml() {
    let (eth, tac) = (word(&ETH_ASSET), word(&TAC_ASSET));
    let (alice, bob) = (f(0xa11ce5ec), f(0xb0b5ec));
    // the tree: alice's ETH note (70 units), her TAC note (1,000,000 shares), and someone else's note
    let notes = [leaf(eth, 70, owner_of(alice), f(11)), leaf(tac, 1_000_000, owner_of(alice), f(12)), leaf(eth, 5, owner_of(bob), f(13))];
    let (path, root) = paths(&notes);
    let mut tree = Notes::empty::<Tree>();
    tree.append::<Tree>(&notes.map(|n| n.to_be())).unwrap();
    assert_eq!(tree.root, root.to_be(), "the block program's tree is the one the paths walk");

    // alice sends 50 ETH units to bob and exits 20, paying a fee of 200,000 TAC shares from her TAC note
    let outs = [leaf(eth, 50, owner_of(bob), f(21)), Fe::ZERO, leaf(tac, 800_000, owner_of(alice), f(23))];
    let nfs = [nullifier(alice, 0), Fe::ZERO, nullifier(alice, 1)];
    let body = f(0xb0d1);
    let zero_path = [Fe::ZERO; TREE_DEPTH];
    let toml = format!(
        "root = {}\nbody = {}\nasset = {}\nnf = {}\nout = {}\ndeposit = \"0\"\nexit = \"20\"\nfee = \"200000\"\n\
         in_value = [\"70\", \"0\", \"1000000\"]\nin_secret = {}\nin_rho = {}\nin_index = [\"0\", \"0\", \"1\"]\nin_path = [{}, {}, {}]\n\
         out_value = [\"50\", \"0\", \"800000\"]\nout_owner = {}\nout_rho = {}\n",
        hex(&root),
        hex(&body),
        hex(&eth),
        list(&nfs),
        list(&outs),
        list(&[alice, Fe::ZERO, alice]),
        list(&[f(11), Fe::ZERO, f(12)]),
        list(&path[0]),
        list(&zero_path),
        list(&path[1]),
        list(&[owner_of(bob), Fe::ZERO, owner_of(alice)]),
        list(&[f(21), Fe::ZERO, f(23)]),
    );
    if std::env::var("TACIT_V2_WRITE_PROVER").as_deref() == Ok("1") {
        std::fs::write(PROVER_TOML, &toml).unwrap();
    }
    assert_eq!(std::fs::read_to_string(PROVER_TOML).expect("Prover.toml (TACIT_V2_WRITE_PROVER=1 writes it)"), toml, "Prover.toml is stale");
}
