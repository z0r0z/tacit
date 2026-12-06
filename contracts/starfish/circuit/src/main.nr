// TacitBlocks v2's spend relation, as `contracts/starfish/block/src/relation.rs` states it; the block program holds a spend to
// everything else (its body, the deposit and exit records, the anchor, the least fee, that no nullifier was spent before).
//
// Twelve public values, in the order the block program reads them: the note root the inputs are proven against, the spend's
// body hash, its asset, three nullifiers, three output leaves, and the deposit, exit and fee values. Slots 0 and 1 hold notes of
// `asset`; slot 2 is TAC, the fee leg. An empty input slot has nullifier 0 and value 0; an empty output slot has leaf 0 and value
// 0. Value balances per asset, or over all three slots when the asset is TAC. The body is bound by the proof alone: it names
// where the exit goes, the memos, the amounts that cross the chain's edge and the spender's salt, which only the block program
// reads.
//
// Every hash is Poseidon2 over BN254's scalar field (Noir's permutation; no curve is used). A tree node is Noir's standard sponge
// over two inputs, perm([a, b, 0, 2^65])[0], as the block program appends notes. A note's own hashes take one permutation each,
// told apart by a tag in the capacity element.

global TREE_DEPTH: u32 = 32;
// TAC's asset id, the same on every deployment (the block program's `TAC_ASSET`).
global TAC_ASSET: Field = 0x00f3b73226543ef87d7f01154d7f69ffa357b544faa07e84fe30edacc4c2d25a;
// The sponge's capacity for two inputs: 2 * 2^64.
global NODE_IV: Field = 36893488147419103232;
global TAG_OWNER: Field = 1;
global TAG_KEY: Field = 2;
global TAG_LEAF: Field = 3;
global TAG_NULLIFIER: Field = 4;

fn perm(s: [Field; 4]) -> [Field; 4] {
    std::hash::poseidon2_permutation(s)
}

fn node(a: Field, b: Field) -> Field {
    perm([a, b, 0, NODE_IV])[0]
}

// The public key a note names: the hash of its owner's secret.
fn owner_of(secret: Field) -> Field {
    perm([secret, 0, 0, TAG_OWNER])[0]
}

// A note's leaf: its asset, value and owner, hidden by its randomness.
fn leaf(asset: Field, value: u64, owner: Field, rho: Field) -> Field {
    let key = perm([owner, rho, 0, TAG_KEY])[0];
    perm([asset, value as Field, key, TAG_LEAF])[0]
}

// A spent note's nullifier: its owner's secret and its position, so only the owner can make it and each note has one.
fn nullifier(secret: Field, index: u32) -> Field {
    perm([secret, index as Field, 0, TAG_NULLIFIER])[0]
}

fn root_of(leaf: Field, index: u32, path: [Field; TREE_DEPTH]) -> Field {
    let bits: [bool; TREE_DEPTH] = (index as Field).to_le_bits();
    let mut cur = leaf;
    for d in 0..TREE_DEPTH {
        // one permutation a level: the sibling goes left when the bit is set
        let b = bits[d] as Field;
        let sib = path[d];
        cur = node(cur + b * (sib - cur), sib + b * (cur - sib));
    }
    cur
}

fn main(
    root: pub Field,
    body: pub Field,
    asset: pub Field,
    nf: pub [Field; 3],
    out: pub [Field; 3],
    deposit: pub u64,
    exit: pub u64,
    fee: pub u64,
    in_value: [u64; 3],
    in_secret: [Field; 3],
    in_rho: [Field; 3],
    in_index: [u32; 3],
    in_path: [[Field; TREE_DEPTH]; 3],
    out_value: [u64; 3],
    out_owner: [Field; 3],
    out_rho: [Field; 3],
) {
    // the body is a public value the proof binds; nothing here reads it
    let _ = body;
    for i in 0..3 {
        let slot_asset = if i == 2 { TAC_ASSET } else { asset };
        if nf[i] != 0 {
            let note = leaf(slot_asset, in_value[i], owner_of(in_secret[i]), in_rho[i]);
            assert(root_of(note, in_index[i], in_path[i]) == root, "an input is not in the tree");
            assert(nullifier(in_secret[i], in_index[i]) == nf[i], "a nullifier is not its note's");
        } else {
            assert(in_value[i] == 0, "an empty input slot holds value");
        }
    }
    for j in 0..3 {
        let slot_asset = if j == 2 { TAC_ASSET } else { asset };
        if out[j] != 0 {
            assert(leaf(slot_asset, out_value[j], out_owner[j], out_rho[j]) == out[j], "an output is not its note");
        } else {
            assert(out_value[j] == 0, "an empty output slot holds value");
        }
    }
    // u64 values: no sum here comes near the field's size
    let main_in = in_value[0] as Field + in_value[1] as Field + deposit as Field;
    let main_out = out_value[0] as Field + out_value[1] as Field + exit as Field;
    let fee_in = in_value[2] as Field;
    let fee_out = out_value[2] as Field + fee as Field;
    if asset == TAC_ASSET {
        assert(main_in + fee_in == main_out + fee_out, "value does not balance");
    } else {
        assert(main_in == main_out, "the asset does not balance");
        assert(fee_in == fee_out, "the fee leg does not balance");
    }
}
