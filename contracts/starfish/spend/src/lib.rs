//! TacitBlocks v2's spend relation as one Plonky3 AIR over KoalaBear, proven with a hiding FRI commitment so that a proof shows
//! nothing of the notes it spends. The relation is the one `contracts/starfish/block/src/relation.rs` states, in its
//! one-asset form: two inputs and two outputs of the spend's asset, and inputs + deposit = outputs + exit + fee.
//!
//! Every row is one Poseidon2 permutation (Plonky3's own Poseidon2 AIR on the first `P2_COLS` columns). Fixed (preprocessed)
//! columns pin what each row is:
//! - each input slot, 35 rows: the owner key from the secret, the leaf, 32 Merkle steps up to the root, the nullifier;
//! - each output slot, one row: its leaf;
//! - the remaining rows only have to be permutations.
//!
//! Hashes. `compress(a, b)` is the first half of the permutation of a ‖ b (Plonky3's truncated-permutation compression).
//! A tree node is `compress(left, right)`; every path is 32 steps, so a leaf is only ever read at the bottom. A note's owner key
//! is `compress(secret, [1, 0..])`, its leaf `compress(owner, [rho0, rho1, rho2, asset, v0, v1, v2, v3])` with the value as four
//! 16-bit limbs, and its nullifier `compress(secret, [2, pos_lo, pos_hi, 0..])` from its position in the tree.
//!
//! Values are checked over the integers: every limb of a note's value is decomposed into 16 bits, the four running sums
//! (inputs minus outputs) are carried limb by limb with carries in [-3, 4], and no sum comes near the field's size, so the
//! equation that holds in the field holds in the integers.
//!
//! Every row-to-row constraint is gated by a fixed column of the row it writes into, and every such column is zero on row 0
//! (where the last row wraps to), so no constraint needs Plonky3's transition selector and none exceeds degree 3.

use core::borrow::BorrowMut;
use core::mem::MaybeUninit;
use std::sync::OnceLock;

use p3_air::{Air, AirBuilder, BaseAir, WindowAccess};
use p3_challenger::{HashChallenger, SerializingChallenger32};
use p3_commit::ExtensionMmcs;
use p3_field::extension::QuinticTrinomialExtensionField;
use p3_field::{PrimeCharacteristicRing, PrimeField32};
use p3_fri::{FriParameters, HidingFriPcs};
use p3_koala_bear::{
    default_koalabear_poseidon2_16, GenericPoseidon2LinearLayersKoalaBear, KoalaBear, Poseidon2KoalaBear, KOALABEAR_POSEIDON2_HALF_FULL_ROUNDS,
    KOALABEAR_POSEIDON2_PARTIAL_ROUNDS_16, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_FINAL, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL,
    KOALABEAR_POSEIDON2_RC_16_INTERNAL, KOALABEAR_S_BOX_DEGREE,
};
use p3_matrix::dense::RowMajorMatrix;
use p3_merkle_tree::MerkleTreeHidingMmcs;
use p3_symmetric::MerkleCap;
use p3_poseidon2_air::{generate_trace_rows_for_perm, num_cols, Poseidon2Air, Poseidon2Cols, RoundConstants};
use p3_symmetric::{CryptographicHasher, Permutation, PseudoCompressionFunction};
pub use p3_uni_stark::Proof;
use p3_uni_stark::{prove_with_preprocessed, setup_preprocessed, verify_with_preprocessed_cached, QuotientSizing, StarkConfig, SubAirBuilder};
use rand::rngs::StdRng;
use rand::SeedableRng;
use sha2::Digest as _;

pub type F = KoalaBear;
pub type Digest = [F; 8];

const SBOX_DEGREE: u64 = KOALABEAR_S_BOX_DEGREE;
const SBOX_REGISTERS: usize = 0;
const HALF_FULL_ROUNDS: usize = KOALABEAR_POSEIDON2_HALF_FULL_ROUNDS;
const PARTIAL_ROUNDS: usize = KOALABEAR_POSEIDON2_PARTIAL_ROUNDS_16;
type P2Air = Poseidon2Air<F, GenericPoseidon2LinearLayersKoalaBear, 16, SBOX_DEGREE, SBOX_REGISTERS, HALF_FULL_ROUNDS, PARTIAL_ROUNDS>;
type P2Cols<T> = Poseidon2Cols<T, 16, SBOX_DEGREE, SBOX_REGISTERS, HALF_FULL_ROUNDS, PARTIAL_ROUNDS>;
type P2Consts = RoundConstants<F, 16, HALF_FULL_ROUNDS, PARTIAL_ROUNDS>;

/// Levels of the note tree.
pub const DEPTH: usize = 32;
pub const TAG_OWNER: u32 = 1;
pub const TAG_NULLIFIER: u32 = 2;

// ──────────────────── the hash ────────────────────

fn poseidon2() -> &'static Poseidon2KoalaBear<16> {
    static P: OnceLock<Poseidon2KoalaBear<16>> = OnceLock::new();
    P.get_or_init(default_koalabear_poseidon2_16)
}

fn round_constants() -> &'static P2Consts {
    static C: OnceLock<P2Consts> = OnceLock::new();
    C.get_or_init(|| RoundConstants::new(KOALABEAR_POSEIDON2_RC_16_EXTERNAL_INITIAL, KOALABEAR_POSEIDON2_RC_16_INTERNAL, KOALABEAR_POSEIDON2_RC_16_EXTERNAL_FINAL))
}

/// The first half of the permutation of a ‖ b.
pub fn compress(a: &Digest, b: &Digest) -> Digest {
    let mut s = [F::ZERO; 16];
    s[..8].copy_from_slice(a);
    s[8..].copy_from_slice(b);
    poseidon2().permute(s)[..8].try_into().unwrap()
}

pub fn node(left: &Digest, right: &Digest) -> Digest {
    compress(left, right)
}

pub fn owner_of(secret: &Digest) -> Digest {
    compress(secret, &[F::from_u32(TAG_OWNER), F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO])
}

/// A u64 as four 16-bit limbs, least significant first.
pub fn limbs(v: u64) -> [F; 4] {
    [0, 1, 2, 3].map(|k| F::from_u32(((v >> (16 * k)) & 0xffff) as u32))
}

pub fn leaf(owner: &Digest, rho: &[F; 3], asset: F, value: u64) -> Digest {
    let v = limbs(value);
    compress(owner, &[rho[0], rho[1], rho[2], asset, v[0], v[1], v[2], v[3]])
}

pub fn nullifier(secret: &Digest, index: u32) -> Digest {
    compress(secret, &[F::from_u32(TAG_NULLIFIER), F::from_u32(index & 0xffff), F::from_u32(index >> 16), F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO])
}

/// The empty subtree roots, the empty leaf (zero) first.
pub fn zeros() -> &'static [Digest; DEPTH + 1] {
    static Z: OnceLock<[Digest; DEPTH + 1]> = OnceLock::new();
    Z.get_or_init(|| {
        let mut z = [[F::ZERO; 8]; DEPTH + 1];
        for i in 1..=DEPTH {
            z[i] = node(&z[i - 1], &z[i - 1]);
        }
        z
    })
}

// ──────────────────── the layout ────────────────────

/// Rows of an input slot: owner key, leaf, 32 Merkle steps, nullifier.
const IN_ROWS: usize = DEPTH + 3;
/// The first output slot's row.
const OUT_ROW: usize = 2 * IN_ROWS;
pub const ROWS: usize = 128;
pub const LOG_ROWS: usize = 7;

// Preprocessed columns.
const Q_OWNER: usize = 0;
const Q_IN_LEAF: usize = 1;
const Q_PATH: usize = 2;
/// The last Merkle step, whose output is the root.
const Q_ROOT: usize = 3;
const Q_NF: usize = 4;
const Q_OUT_LEAF: usize = 5;
/// The row belongs to slot 1 (which public nullifier or output it binds).
const Q_SLOT1: usize = 6;
/// What a Merkle step's bit adds to the position's low and high halves: 2^level for levels 0-15 and 16-31.
const Q_WLO: usize = 7;
const Q_WHI: usize = 8;
/// The row carries an input slot's secret, liveness and position on from the row before.
const Q_CARRY: usize = 9;
/// +1 on an input leaf, -1 on an output leaf: the sign its value enters the running sums with.
const Q_SIGN: usize = 10;
/// Every row but the first: the running sums move on from the row before.
const Q_NOT_FIRST: usize = 11;
pub const PREP_WIDTH: usize = 12;

pub fn layout() -> RowMajorMatrix<F> {
    let mut m = vec![F::ZERO; ROWS * PREP_WIDTH];
    let mut set = |r: usize, c: usize, v: F| m[r * PREP_WIDTH + c] = v;
    for s in 0..2 {
        let b = s * IN_ROWS;
        set(b, Q_OWNER, F::ONE);
        set(b + 1, Q_IN_LEAF, F::ONE);
        set(b + 1, Q_SIGN, F::ONE);
        for d in 0..DEPTH {
            set(b + 2 + d, Q_PATH, F::ONE);
            set(b + 2 + d, if d < 16 { Q_WLO } else { Q_WHI }, F::from_u32(1 << (d % 16)));
        }
        set(b + 1 + DEPTH, Q_ROOT, F::ONE);
        set(b + 2 + DEPTH, Q_NF, F::ONE);
        for r in b + 1..b + IN_ROWS {
            set(r, Q_CARRY, F::ONE);
        }
        if s == 1 {
            for r in b..b + IN_ROWS {
                set(r, Q_SLOT1, F::ONE);
            }
        }
        let r = OUT_ROW + s;
        set(r, Q_OUT_LEAF, F::ONE);
        set(r, Q_SIGN, F::NEG_ONE);
        if s == 1 {
            set(r, Q_SLOT1, F::ONE);
        }
    }
    for r in 1..ROWS {
        set(r, Q_NOT_FIRST, F::ONE);
    }
    RowMajorMatrix::new(m, PREP_WIDTH)
}

// Main columns after the permutation's.
const P2_COLS: usize = num_cols::<16, SBOX_DEGREE, SBOX_REGISTERS, HALF_FULL_ROUNDS, PARTIAL_ROUNDS>();
/// The permutation's output: the last full round's post-state, the last 16 of its columns.
const OUT: usize = P2_COLS - 16;
const C_BIT: usize = P2_COLS;
const C_SEC: usize = C_BIT + 1;
const C_LIVE: usize = C_SEC + 8;
const C_OLIVE: usize = C_LIVE + 1;
const C_PLO: usize = C_OLIVE + 1;
const C_PHI: usize = C_PLO + 1;
const C_VB: usize = C_PHI + 1;
const C_ACC: usize = C_VB + 64;
const C_CB: usize = C_ACC + 4;
pub const MAIN_WIDTH: usize = C_CB + 9;

// Public values.
pub const PV_ROOT: usize = 0;
/// The body hash enters no constraint: it binds the spend only because the verifier absorbs every public value into the transcript
/// before drawing its challenges (`uni-stark`'s constraint phase), so a proof made for one body fails for any other (a test checks
/// it). That binding is all that ties an exit's address, the memos and the amounts crossing the edge to the spender's proof; a
/// verifier that stopped absorbing public values would let a block builder rewrite them.
pub const PV_BODY: usize = 8;
pub const PV_ASSET: usize = 16;
pub const PV_NF: usize = 17;
pub const PV_OUT: usize = 33;
pub const PV_DEP: usize = 49;
pub const PV_EXIT: usize = 53;
pub const PV_FEE: usize = 57;
pub const NUM_PUBLIC: usize = 61;

// ──────────────────── the AIR ────────────────────

pub struct SpendAir {
    p2: P2Air,
}

impl Default for SpendAir {
    fn default() -> Self {
        SpendAir { p2: P2Air::new(round_constants().clone()) }
    }
}

impl BaseAir<F> for SpendAir {
    fn width(&self) -> usize {
        MAIN_WIDTH
    }

    fn preprocessed_trace(&self) -> Option<RowMajorMatrix<F>> {
        Some(layout())
    }

    fn preprocessed_width(&self) -> usize {
        PREP_WIDTH
    }

    fn num_public_values(&self) -> usize {
        NUM_PUBLIC
    }
}

impl<AB: AirBuilder<F = F>> Air<AB> for SpendAir {
    fn eval(&self, builder: &mut AB) {
        {
            let mut sub = SubAirBuilder::<AB, P2Air, AB::Var>::new(builder, 0..P2_COLS);
            self.p2.eval(&mut sub);
        }
        let main = builder.main();
        let prep = builder.preprocessed().clone();
        let pv: Vec<AB::PublicVar> = builder.public_values().to_vec();
        let (l, n) = (main.current_slice(), main.next_slice());
        let (ql, qn) = (prep.current_slice(), prep.next_slice());
        let x = |i: usize| -> AB::Expr { l[i].into() };
        let y = |i: usize| -> AB::Expr { n[i].into() };
        let q = |i: usize| -> AB::Expr { ql[i].into() };
        let qy = |i: usize| -> AB::Expr { qn[i].into() };
        let p = |i: usize| -> AB::Expr { pv[i].into() };
        let c = |v: u32| -> AB::Expr { AB::Expr::from_u32(v) };
        let one = || AB::Expr::ONE;

        // An owner row hashes the secret with the owner tag; the slot keeps the secret, and its position starts at zero.
        builder.assert_zero(q(Q_OWNER) * (x(8) - c(TAG_OWNER)));
        for j in 9..16 {
            builder.assert_zero(q(Q_OWNER) * x(j));
        }
        for j in 0..8 {
            builder.assert_zero(q(Q_OWNER) * (x(C_SEC + j) - x(j)));
        }
        builder.assert_zero(q(Q_OWNER) * x(C_PLO));
        builder.assert_zero(q(Q_OWNER) * x(C_PHI));

        // A leaf names the spend's asset and its value as four 16-bit limbs.
        let leaf_row = q(Q_IN_LEAF) + q(Q_OUT_LEAF);
        builder.assert_zero(leaf_row.clone() * (x(11) - p(PV_ASSET)));
        for k in 0..4 {
            let mut sum = AB::Expr::ZERO;
            for i in 0..16 {
                let b = x(C_VB + 16 * k + i);
                builder.assert_zero(leaf_row.clone() * b.clone() * (one() - b.clone()));
                sum += b * c(1 << i);
            }
            builder.assert_zero(leaf_row.clone() * (x(12 + k) - sum));
            // an empty input slot holds nothing
            builder.assert_zero(q(Q_IN_LEAF) * (one() - x(C_LIVE)) * x(12 + k));
        }

        // A Merkle step's bit is a bit; the last step's output is the root, for a slot that spends a note.
        builder.assert_zero(q(Q_PATH) * x(C_BIT) * (one() - x(C_BIT)));
        for j in 0..8 {
            builder.assert_zero(q(Q_ROOT) * x(C_LIVE) * (x(OUT + j) - p(PV_ROOT + j)));
        }

        // A nullifier row hashes the slot's secret with the nullifier tag and the position, and is the public nullifier; an
        // empty slot's public nullifier is zero.
        for j in 0..8 {
            builder.assert_zero(q(Q_NF) * (x(j) - x(C_SEC + j)));
        }
        builder.assert_zero(q(Q_NF) * (x(8) - c(TAG_NULLIFIER)));
        builder.assert_zero(q(Q_NF) * (x(9) - x(C_PLO)));
        builder.assert_zero(q(Q_NF) * (x(10) - x(C_PHI)));
        for j in 11..16 {
            builder.assert_zero(q(Q_NF) * x(j));
        }
        for j in 0..8 {
            let nf = (one() - q(Q_SLOT1)) * p(PV_NF + j) + q(Q_SLOT1) * p(PV_NF + 8 + j);
            builder.assert_zero(q(Q_NF) * x(C_LIVE) * (x(OUT + j) - nf.clone()));
            builder.assert_zero(q(Q_NF) * (one() - x(C_LIVE)) * nf);
        }

        // An output leaf is the public output; an empty output's public leaf is zero and it holds nothing.
        for j in 0..8 {
            let o = (one() - q(Q_SLOT1)) * p(PV_OUT + j) + q(Q_SLOT1) * p(PV_OUT + 8 + j);
            builder.assert_zero(q(Q_OUT_LEAF) * x(C_OLIVE) * (x(OUT + j) - o.clone()));
            builder.assert_zero(q(Q_OUT_LEAF) * (one() - x(C_OLIVE)) * o);
        }
        for k in 0..4 {
            builder.assert_zero(q(Q_OUT_LEAF) * (one() - x(C_OLIVE)) * x(12 + k));
        }

        builder.assert_bool(x(C_LIVE));
        builder.assert_bool(x(C_OLIVE));
        for i in 0..9 {
            builder.assert_bool(x(C_CB + i));
        }

        // Row to row, each gated by the row written into (all zero on row 0).
        for j in 0..8 {
            // a leaf's owner key is the owner row's output
            builder.assert_zero(qy(Q_IN_LEAF) * (y(j) - x(OUT + j)));
            // a Merkle step hashes the row before's output with its sibling, on the side its bit says
            builder.assert_zero(qy(Q_PATH) * ((one() - y(C_BIT)) * (y(j) - x(OUT + j)) + y(C_BIT) * (y(8 + j) - x(OUT + j))));
            // an input slot keeps its secret
            builder.assert_zero(qy(Q_CARRY) * (y(C_SEC + j) - x(C_SEC + j)));
        }
        builder.assert_zero(qy(Q_CARRY) * (y(C_LIVE) - x(C_LIVE)));
        builder.assert_zero(qy(Q_CARRY) * (y(C_PLO) - x(C_PLO) - y(C_BIT) * qy(Q_WLO)));
        builder.assert_zero(qy(Q_CARRY) * (y(C_PHI) - x(C_PHI) - y(C_BIT) * qy(Q_WHI)));
        for k in 0..4 {
            builder.assert_zero(qy(Q_NOT_FIRST) * (y(C_ACC + k) - x(C_ACC + k) - qy(Q_SIGN) * y(12 + k)));
            builder.when_first_row().assert_zero(x(C_ACC + k) - q(Q_SIGN) * x(12 + k));
        }

        // Value balances: inputs + deposit = outputs + exit + fee, limb by limb, with carries in [-3, 4].
        let carry = |i: usize| -> AB::Expr { x(C_CB + 3 * i) + x(C_CB + 3 * i + 1) * c(2) + x(C_CB + 3 * i + 2) * c(4) - c(3) };
        let d = |k: usize| -> AB::Expr { x(C_ACC + k) + p(PV_DEP + k) - p(PV_EXIT + k) - p(PV_FEE + k) };
        let mut last = builder.when_last_row();
        last.assert_zero(d(0) - carry(0) * c(1 << 16));
        last.assert_zero(d(1) + carry(0) - carry(1) * c(1 << 16));
        last.assert_zero(d(2) + carry(1) - carry(2) * c(1 << 16));
        last.assert_zero(d(3) + carry(2));
    }
}

// ──────────────────── the witness and the trace ────────────────────

/// A note an input slot spends: its owner's secret, its randomness, its value, its position and its path (siblings from the
/// leaf level up).
#[derive(Clone, Debug)]
pub struct Input {
    pub secret: Digest,
    pub rho: [F; 3],
    pub value: u64,
    pub index: u32,
    pub path: [Digest; DEPTH],
}

/// A note an output slot makes: its owner key, its randomness and its value.
#[derive(Clone, Debug)]
pub struct Output {
    pub owner: Digest,
    pub rho: [F; 3],
    pub value: u64,
}

/// What a spend proves about, in public: the root its inputs are in, its body hash, its asset, its nullifiers and output
/// leaves (zero for an empty slot), and its deposit, exit and fee values.
#[derive(Clone, Debug, PartialEq)]
pub struct Statement {
    pub root: Digest,
    pub body: Digest,
    pub asset: F,
    pub nf: [Digest; 2],
    pub out: [Digest; 2],
    pub dep: u64,
    pub exit: u64,
    pub fee: u64,
}

impl Statement {
    /// The statement a witness proves, given the rest of the spend.
    pub fn of(inputs: &[Option<Input>; 2], outputs: &[Option<Output>; 2], root: Digest, body: Digest, asset: F, dep: u64, exit: u64, fee: u64) -> Statement {
        Statement {
            root,
            body,
            asset,
            nf: [0, 1].map(|s| inputs[s].as_ref().map_or([F::ZERO; 8], |i| nullifier(&i.secret, i.index))),
            out: [0, 1].map(|s| outputs[s].as_ref().map_or([F::ZERO; 8], |o| leaf(&o.owner, &o.rho, asset, o.value))),
            dep,
            exit,
            fee,
        }
    }

    pub fn public_values(&self) -> Vec<F> {
        let mut v = Vec::with_capacity(NUM_PUBLIC);
        v.extend(self.root);
        v.extend(self.body);
        v.push(self.asset);
        v.extend(self.nf.concat());
        v.extend(self.out.concat());
        for x in [self.dep, self.exit, self.fee] {
            v.extend(limbs(x));
        }
        v
    }
}

/// The permutation columns of one row for `input`.
fn permutation_row(input: [F; 16]) -> Vec<F> {
    let mut cells = vec![MaybeUninit::<F>::uninit(); P2_COLS];
    let cols: &mut P2Cols<MaybeUninit<F>> = cells.as_mut_slice().borrow_mut();
    generate_trace_rows_for_perm::<F, GenericPoseidon2LinearLayersKoalaBear, 16, SBOX_DEGREE, SBOX_REGISTERS, HALF_FULL_ROUNDS, PARTIAL_ROUNDS>(
        cols,
        input,
        round_constants(),
    );
    // SAFETY: generate_trace_rows_for_perm writes every column of the row.
    cells.into_iter().map(|c| unsafe { c.assume_init() }).collect()
}

/// The trace of a spend, or why the witness does not prove the statement.
pub fn trace(inputs: &[Option<Input>; 2], outputs: &[Option<Output>; 2], s: &Statement) -> Result<RowMajorMatrix<F>, &'static str> {
    check(inputs, outputs, s)?;
    Ok(build(inputs, outputs, s))
}

/// Whether a witness proves a statement, checked natively.
pub fn check(inputs: &[Option<Input>; 2], outputs: &[Option<Output>; 2], s: &Statement) -> Result<(), &'static str> {
    let z = [F::ZERO; 8];
    for (k, input) in inputs.iter().enumerate() {
        match input {
            Some(i) => {
                let mut cur = leaf(&owner_of(&i.secret), &i.rho, s.asset, i.value);
                for (d, sib) in i.path.iter().enumerate() {
                    cur = if (i.index >> d) & 1 == 0 { node(&cur, sib) } else { node(sib, &cur) };
                }
                if cur != s.root || nullifier(&i.secret, i.index) != s.nf[k] {
                    return Err("an input is not in the tree at the statement's root, or its nullifier is not the statement's");
                }
            }
            None if s.nf[k] != z => return Err("an empty input slot with a nullifier"),
            None => {}
        }
    }
    for (k, output) in outputs.iter().enumerate() {
        let want = output.as_ref().map_or(z, |o| leaf(&o.owner, &o.rho, s.asset, o.value));
        if want != s.out[k] {
            return Err("an output is not the statement's");
        }
    }
    let sum = |v: &mut dyn Iterator<Item = u64>| v.map(|x| x as u128).sum::<u128>();
    let ins = sum(&mut inputs.iter().flatten().map(|i| i.value));
    let outs = sum(&mut outputs.iter().flatten().map(|o| o.value));
    if ins + s.dep as u128 != outs + s.exit as u128 + s.fee as u128 {
        return Err("value does not balance");
    }
    Ok(())
}

/// The trace a witness makes for a statement, whether or not it proves it (the constraints decide).
pub fn build(inputs: &[Option<Input>; 2], outputs: &[Option<Output>; 2], s: &Statement) -> RowMajorMatrix<F> {
    let mut t = vec![F::ZERO; ROWS * MAIN_WIDTH];
    let put = |t: &mut Vec<F>, r: usize, input: [F; 16]| -> Digest {
        let cells = permutation_row(input);
        t[r * MAIN_WIDTH..r * MAIN_WIDTH + P2_COLS].copy_from_slice(&cells);
        cells[OUT..OUT + 8].try_into().unwrap()
    };
    let set = |t: &mut Vec<F>, r: usize, c: usize, v: F| t[r * MAIN_WIDTH + c] = v;
    let bits = |t: &mut Vec<F>, r: usize, value: u64| {
        for i in 0..64 {
            t[r * MAIN_WIDTH + C_VB + i] = F::from_bool((value >> i) & 1 == 1);
        }
    };
    let z = [F::ZERO; 8];
    for s_i in 0..2 {
        let b = s_i * IN_ROWS;
        let (secret, rho, value, index, path, live) = match &inputs[s_i] {
            Some(i) => (i.secret, i.rho, i.value, i.index, i.path, true),
            None => (z, [F::ZERO; 3], 0, 0, [z; DEPTH], false),
        };
        let owner = put(&mut t, b, [secret[0], secret[1], secret[2], secret[3], secret[4], secret[5], secret[6], secret[7], F::from_u32(TAG_OWNER), F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO]);
        let v = limbs(value);
        let mut cur = put(&mut t, b + 1, [owner[0], owner[1], owner[2], owner[3], owner[4], owner[5], owner[6], owner[7], rho[0], rho[1], rho[2], s.asset, v[0], v[1], v[2], v[3]]);
        bits(&mut t, b + 1, value);
        let (mut lo, mut hi) = (0u32, 0u32);
        for (d, sib) in path.iter().enumerate() {
            let bit = (index >> d) & 1;
            let mut input = [F::ZERO; 16];
            let (left, right) = if bit == 0 { (&cur, sib) } else { (sib, &cur) };
            input[..8].copy_from_slice(left);
            input[8..].copy_from_slice(right);
            cur = put(&mut t, b + 2 + d, input);
            set(&mut t, b + 2 + d, C_BIT, F::from_u32(bit));
            if d < 16 {
                lo += bit << d;
            } else {
                hi += bit << (d - 16);
            }
            set(&mut t, b + 2 + d, C_PLO, F::from_u32(lo));
            set(&mut t, b + 2 + d, C_PHI, F::from_u32(hi));
        }
        let _ = cur;
        let _ = put(&mut t, b + 2 + DEPTH, [secret[0], secret[1], secret[2], secret[3], secret[4], secret[5], secret[6], secret[7], F::from_u32(TAG_NULLIFIER), F::from_u32(lo), F::from_u32(hi), F::ZERO, F::ZERO, F::ZERO, F::ZERO, F::ZERO]);
        set(&mut t, b + 2 + DEPTH, C_PLO, F::from_u32(lo));
        set(&mut t, b + 2 + DEPTH, C_PHI, F::from_u32(hi));
        for r in b..b + IN_ROWS {
            for (j, x) in secret.iter().enumerate() {
                set(&mut t, r, C_SEC + j, *x);
            }
            set(&mut t, r, C_LIVE, F::from_bool(live));
        }
    }
    for s_o in 0..2 {
        let r = OUT_ROW + s_o;
        let (owner, rho, value, live) = match &outputs[s_o] {
            Some(o) => (o.owner, o.rho, o.value, true),
            None => (z, [F::ZERO; 3], 0, false),
        };
        let v = limbs(value);
        let _ = put(&mut t, r, [owner[0], owner[1], owner[2], owner[3], owner[4], owner[5], owner[6], owner[7], rho[0], rho[1], rho[2], s.asset, v[0], v[1], v[2], v[3]]);
        bits(&mut t, r, value);
        set(&mut t, r, C_OLIVE, F::from_bool(live));
    }
    for r in OUT_ROW + 2..ROWS {
        let _ = put(&mut t, r, [F::ZERO; 16]);
    }
    // the running sums and the carries (for a witness that does not balance, the nearest carries: the constraints refuse it)
    let prep = layout();
    let mut acc = [F::ZERO; 4];
    let mut acc_int = [0i64; 4];
    for r in 0..ROWS {
        let sign = prep.values[r * PREP_WIDTH + Q_SIGN];
        let sign_int = if sign == F::ONE { 1 } else if sign == F::NEG_ONE { -1 } else { 0 };
        for k in 0..4 {
            let limb = t[r * MAIN_WIDTH + 12 + k];
            acc[k] += sign * limb;
            acc_int[k] += sign_int * limb.as_canonical_u32() as i64;
            set(&mut t, r, C_ACC + k, acc[k]);
        }
    }
    let pl = |x: u64, k: usize| ((x >> (16 * k)) & 0xffff) as i64;
    let mut carry_in = 0i64;
    for k in 0..3 {
        let c = ((acc_int[k] + pl(s.dep, k) - pl(s.exit, k) - pl(s.fee, k) + carry_in) >> 16).clamp(-3, 4);
        for i in 0..3 {
            set(&mut t, ROWS - 1, C_CB + 3 * k + i, F::from_bool(((c + 3) >> i) & 1 == 1));
        }
        carry_in = c;
    }
    RowMajorMatrix::new(t, MAIN_WIDTH)
}

// ──────────────────── proving and verifying ────────────────────

/// KoalaBear's quintic extension (X^5 + X^2 - 1), about 2^155 elements: the quartic caps the proven security near 90 bits whatever
/// the other parameters (`security_bits` in the tests).
type Challenge = QuinticTrinomialExtensionField<F>;

/// SHA-256 over bytes, the hash of the commitments' leaves and of the transcript: the `sha2` crate, which SP1 and Ziren both run as a
/// precompile, so a block program checks a spend proof at about the cost of its arithmetic.
#[derive(Clone, Copy, Debug, Default)]
pub struct Sha256Bytes;

impl CryptographicHasher<u8, [u8; 32]> for Sha256Bytes {
    fn hash_iter<I: IntoIterator<Item = u8>>(&self, input: I) -> [u8; 32] {
        let mut h = sha2::Sha256::new();
        let (mut buf, mut n) = ([0u8; 64], 0);
        for b in input {
            buf[n] = b;
            n += 1;
            if n == 64 {
                h.update(buf);
                n = 0;
            }
        }
        h.update(&buf[..n]);
        h.finalize().into()
    }

    fn hash_iter_slices<'a, I: IntoIterator<Item = &'a [u8]>>(&self, input: I) -> [u8; 32] {
        let mut h = sha2::Sha256::new();
        for s in input {
            h.update(s);
        }
        h.finalize().into()
    }
}

/// SHA-256 over field elements, each as its 4 bytes (`to_unique_u32`, little-endian): the bytes Plonky3's `SerializingHasher` feeds
/// `Sha256Bytes`, taken a word at a time rather than a byte, the commitments' leaf hash.
#[derive(Clone, Copy, Debug, Default)]
pub struct Sha256Fields;

impl CryptographicHasher<F, [u8; 32]> for Sha256Fields {
    fn hash_iter<I: IntoIterator<Item = F>>(&self, input: I) -> [u8; 32] {
        let mut h = sha2::Sha256::new();
        let (mut buf, mut n) = ([0u8; 64], 0);
        for x in input {
            buf[n..n + 4].copy_from_slice(&x.to_unique_u32().to_le_bytes());
            n += 4;
            if n == 64 {
                h.update(buf);
                n = 0;
            }
        }
        h.update(&buf[..n]);
        h.finalize().into()
    }
}

/// A commitment's Merkle node: SHA-256's compression function on its two children (`tacit_block_v2::h64`, the nullifier tree's).
#[derive(Clone, Copy, Debug, Default)]
pub struct Sha256Node;

impl PseudoCompressionFunction<[u8; 32], 2> for Sha256Node {
    fn compress(&self, [l, r]: [[u8; 32]; 2]) -> [u8; 32] {
        tacit_block_v2::h64(&l, &r)
    }
}

type ValMmcs = MerkleTreeHidingMmcs<F, u8, Sha256Fields, Sha256Node, StdRng, 2, 32, 4>;
type ChallengeMmcs = ExtensionMmcs<F, Challenge, ValMmcs>;
type Challenger = SerializingChallenger32<F, HashChallenger<u8, Sha256Bytes, 32>>;
type Dft = p3_dft::Radix2DitParallel<F>;
type Pcs = HidingFriPcs<F, Dft, ValMmcs, ChallengeMmcs, StdRng>;
pub type Config = StarkConfig<Pcs, Challenge, Challenger>;

/// FRI: blowup 64, folding by 8, 30 queries and 20 bits of query grinding: 109 bits proven and 128 conjectured as Plonky3's calculator
/// counts them for this AIR, its proven figure resting on the 2026 proximity-gap bound (DKT26); the 2020 bound (BCIKS20, ethSTARK's)
/// gives 96 proven (`security_bits` in the tests). Proofs are about 115 KB, so a forced spend still fits one ordinary transaction
/// (128 KB). More grinding buys little here (24 bits: 112 proven) and costs a wallet 16 times the hashing.
pub const LOG_BLOWUP: usize = 6;
pub const NUM_QUERIES: usize = 30;
pub const QUERY_POW_BITS: usize = 20;
/// FRI folds by up to 2^3 a round, down to a constant (the final polynomial's log length).
pub const MAX_LOG_ARITY: usize = 3;
pub const LOG_FINAL_POLY_LEN: usize = 0;
/// The hiding commitment's random codewords: at least the challenge field's degree.
pub const RANDOM_CODEWORDS: usize = 5;

/// The proof configuration. Proving must seed both random sources from the operating system: they blind the witness, so a
/// known seed would unmask it. The fixed seeds serve only the preprocessed commitment (public columns, which every verifier
/// recomputes) and verifying, which draws nothing.
fn config(mmcs_rng: StdRng, pcs_rng: StdRng) -> Config {
    let val_mmcs = ValMmcs::new(Sha256Fields, Sha256Node, 0, mmcs_rng);
    let fri = FriParameters {
        log_blowup: LOG_BLOWUP,
        log_final_poly_len: LOG_FINAL_POLY_LEN,
        max_log_arity: MAX_LOG_ARITY,
        num_queries: NUM_QUERIES,
        batch_proof_of_work_bits: 0,
        commit_proof_of_work_bits: 0,
        query_proof_of_work_bits: QUERY_POW_BITS,
        mmcs: ChallengeMmcs::new(val_mmcs.clone()),
    };
    let pcs = Pcs::new(Dft::default(), val_mmcs, fri, RANDOM_CODEWORDS, pcs_rng);
    StarkConfig::new(pcs, Challenger::from_hasher(vec![], Sha256Bytes))
}

fn public_config() -> Config {
    config(StdRng::seed_from_u64(1), StdRng::seed_from_u64(2))
}

/// Proves the spend, the blinding drawn from the operating system.
#[cfg(feature = "prove")]
pub fn prove(inputs: &[Option<Input>; 2], outputs: &[Option<Output>; 2], s: &Statement) -> Result<Vec<u8>, String> {
    let air = SpendAir::default();
    let (prep, _) = setup_preprocessed(&public_config(), &air, LOG_ROWS).map_err(|e| format!("{e:?}"))?.ok_or("no preprocessed columns")?;
    let t = trace(inputs, outputs, s)?;
    let os = || StdRng::from_rng(&mut rand::rng());
    let config = config(os(), os());
    let proof = prove_with_preprocessed(&config, &air, t, &s.public_values(), Some(&prep)).map_err(|e| format!("{e:?}"))?;
    postcard::to_allocvec(&proof).map_err(|e| format!("{e:?}"))
}

/// The verifier's key: the commitment to the fixed columns (their one Merkle root), at the trace's height with its zero-knowledge
/// rows (2^(LOG_ROWS + 1)).
pub type VerifierKey = p3_uni_stark::PreprocessedVerifierKey<Config>;

/// The fixed columns' Merkle root, as `derive_verifier_key` works it out (a test checks it): written down because working it out
/// commits a 2048-row matrix, tens of millions of instructions in a zkVM, once per block.
pub const FIXED_COLUMNS_ROOT: [u8; 32] = [0xfc, 0xd2, 0x15, 0xb0, 0xc1, 0xac, 0xb2, 0xe6, 0xd4, 0x6d, 0x04, 0xdf, 0x70, 0x83, 0xe0, 0x23, 0x71, 0xf2, 0x2b, 0x89, 0xf9, 0x81, 0xa4, 0xe2, 0xc2, 0xf7, 0x57, 0x30, 0xda, 0x3f, 0x39, 0xc4];

pub fn verifier_key() -> &'static VerifierKey {
    static K: OnceLock<VerifierKey> = OnceLock::new();
    K.get_or_init(|| VerifierKey { width: PREP_WIDTH, degree_bits: LOG_ROWS + 1, commitment: MerkleCap::new(vec![FIXED_COLUMNS_ROOT]) })
}

/// The verifier's key worked out from the fixed columns, what `verifier_key` writes down.
pub fn derive_verifier_key() -> VerifierKey {
    setup_preprocessed(&public_config(), &SpendAir::default(), LOG_ROWS).ok().flatten().expect("the fixed columns commit").1
}

/// How the verifier sizes the AIR's quotient at its 2^LOG_ROWS rows: what `QuotientSizing::of` works out (a test checks it), written
/// down because working it out walks every constraint, about 80M instructions in a zkVM, and upstream does it on every verify.
pub const SIZING: QuotientSizing = QuotientSizing { base_degree_bits: LOG_ROWS, log_num_quotient_chunks: 2 };

/// The proof `bytes` are, when they are one proof of the one shape every honest proof has (`shape::holds`) in its one encoding.
/// A zkVM guest cannot catch a panic, so the verifier is handed nothing else: no list of a length the AIR and the parameters do not
/// fix, and no bytes after the proof.
pub fn read(bytes: &[u8]) -> Option<Proof<Config>> {
    let (proof, rest) = postcard::take_from_bytes::<Proof<Config>>(bytes).ok()?;
    // postcard also reads a varint written longer than it needs, so one proof would have many byte strings: the bytes must be as
    // long as the proof's one encoding, which they are only with every varint as short as it can be, and so are that encoding
    // (`postcard::to_allocvec(&proof) == bytes`, without writing it: a quarter of a verify's cost in a zkVM)
    (rest.is_empty() && shape::holds(&proof) && bytes.len() == shape::encoded_len(&proof)).then_some(proof)
}

/// Whether `proof` proves `s`, against a key from `verifier_key`.
pub fn verify_with(vk: &VerifierKey, proof: &[u8], s: &Statement) -> bool {
    read(proof).is_some_and(|p| verify_proof(vk, &p, s))
}

/// Whether a proof `read` gave proves `s`, against a key from `verifier_key`.
pub fn verify_proof(vk: &VerifierKey, proof: &Proof<Config>, s: &Statement) -> bool {
    verify_with_preprocessed_cached(&public_config(), &SpendAir::default(), proof, &s.public_values(), Some(vk), Some(&SIZING)).is_ok()
}

/// Whether `proof` proves `s`.
pub fn verify(proof: &[u8], s: &Statement) -> bool {
    verify_with(verifier_key(), proof, s)
}

pub mod relation;
pub mod shape;
#[cfg(feature = "bench")]
pub mod bench;

#[cfg(test)]
mod tests;
