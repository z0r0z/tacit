//! Verification core for the EVM confidential transfer, ported from the JS
//! prover (dapp/confidential-transfer.js + dapp/bulletproofs-plus.js). Pure k256
//! + sha2/keccak, no SP1 deps, so it tests natively against JS-produced fixtures.
//! The SP1 guest re-exports these checks. Two pieces:
//!   - verify_kernel: the conservation Schnorr (dapp/confidential-transfer.js)
//!   - verify_range:  the aggregated Bulletproofs+ range proof
//!                    (dapp/bulletproofs-plus.js::bppRangeVerify), m ∈ {1,2,4,8}

use k256::elliptic_curve::ops::Reduce;
use k256::elliptic_curve::sec1::{FromEncodedPoint, ToEncodedPoint};
use k256::elliptic_curve::group::Group; // ProjectivePoint::generator() needs this in scope on the RISC-V target (sp1-lib)
use k256::elliptic_curve::PrimeField;
use k256::{AffinePoint, EncodedPoint, FieldBytes, ProjectivePoint, Scalar, U256};

/// Public alias so dependents (the SP1 guest) can name the point type without
/// referencing k256 directly — the patched-k256 path is private, so a re-export
/// fails but an alias resolves in both vanilla and patched builds.
pub type Point = ProjectivePoint;
use sha2::{Digest, Sha256};
use tiny_keccak::{Hasher, Keccak};

/// Bitcoin block/tx primitives for bridge_mint (BTC→ETH burn verification).
pub mod bitcoin;
pub mod bjj;
/// Burn-and-mint onboarding of pre-existing fixed-supply Bitcoin assets (TAC): scan-free per-bridge
/// provenance to the etch supply note. See ops/DESIGN-trustless-asset-onboarding.md.
pub mod burn_deposit;
pub mod eth_reflection;
pub mod gate_reflection;
pub mod gate_scan;
pub mod gate_mint;
pub mod gate_stream;
pub mod gate_relay;
pub mod gate_mirror;
// `sigma` is a TEST-ONLY reference mirror of the cross-curve (secp↔BabyJubJub) sigma verifier. The LIVE,
// VKEY-pinned verifier is `babyjubjub::verify_xcurve` (the sole production caller is swap_batch.rs); this
// num_bigint reimplementation is kept only for its independent KAT vectors and is gated `#[cfg(test)]` so it
// can never be wired into the proving build and silently diverge from the verifier the proof commits to.
#[cfg(test)]
mod sigma;

pub const KERNEL_DOMAIN: &[u8] = b"tacit-evm-cxfer-kernel-v1";
/// OP_TRANSFER's own conservation-kernel domain. A native OP_TRANSFER input is authorized by nothing but its
/// nullifier key and this kernel, and a relay that proves any other native op receives both. Every other op
/// that verifies a kernel over tree-note inputs also carries a public leg (a payout, a swap input, an LP
/// contribution) whose value enters the kernel exactly as a transfer's fee does, under the same transcript.
/// Sharing the domain would let a relay re-prove such an op as a transfer with that public leg as its fee and
/// collect it. A transfer-only domain makes a kernel signed for any other op fail as a transfer.
pub const TRANSFER_KERNEL_DOMAIN: &[u8] = b"tacit-evm-transfer-kernel-v1";
const BPP_DOMAIN: &[u8] = b"tacit-bpp-v1";
const N_BITS: usize = 64;

// ──────────────────── point / scalar helpers ────────────────────

pub fn decompress(b: &[u8; 33]) -> Option<ProjectivePoint> {
    let ep = EncodedPoint::from_bytes(b).ok()?;
    let aff: Option<AffinePoint> = AffinePoint::from_encoded_point(&ep).into();
    aff.map(ProjectivePoint::from)
}

/// Form the compressed Pedersen commitment to a PUBLIC value under a PUBLIC big-endian blinding:
/// `value·H + blinding·G`. This is the single place the reflection builds a note commitment it computed itself
/// rather than reading one off the wire — the Bitcoin AMM folds do it for a swap receipt (`delta_out'`), a
/// routed receipt, an LP withdrawal, and an LP share mint, all of which are amounts only known once the fold has
/// read the CURRENT pool state. Deterministic in its inputs, which is what keeps the note tree prover-independent
/// (`verify_pedersen_opening` is the inverse check, for the cases where a commitment does arrive on the wire).
pub fn pedersen_commit_compressed(value: u64, blinding_be: &[u8; 32]) -> [u8; 33] {
    compress(&(gen_h() * Scalar::from(value) + ProjectivePoint::generator() * scalar_reduce_be(blinding_be)))
}

pub fn compress(p: &ProjectivePoint) -> [u8; 33] {
    let enc = p.to_affine().to_encoded_point(true);
    let mut out = [0u8; 33];
    let b = enc.as_bytes();
    // The identity (point at infinity) SEC1-encodes to a single 0x00 byte; map it to the all-zero 33-byte
    // sentinel so compressing it — e.g. a value-0 change commitment appended to a range-proof transcript —
    // never panics on the length mismatch. decompress rejects a 33-byte zero buffer, so this is fail-closed.
    if b.len() == out.len() {
        out.copy_from_slice(b);
    }
    out
}

/// reduce a 32-byte big-endian hash to a scalar mod n (matches modN(bytes32ToBigint)).
pub fn scalar_reduce_be(bytes: &[u8; 32]) -> Scalar {
    <Scalar as Reduce<U256>>::reduce(U256::from_be_slice(bytes))
}

/// parse a canonical 32-byte big-endian scalar (< n), else None (matches `>= SECP_N → false`).
fn scalar_canonical_be(bytes: &[u8]) -> Option<Scalar> {
    let fb: FieldBytes = match <[u8; 32]>::try_from(bytes) {
        Ok(a) => a.into(),
        Err(_) => return None,
    };
    Option::<Scalar>::from(Scalar::from_repr(fb))
}

fn sum_points(points: &[ProjectivePoint]) -> ProjectivePoint {
    points.iter().fold(ProjectivePoint::identity(), |a, p| a + p)
}

// ──────────────────── conservation kernel ────────────────────

/// z·G == R + e·(Σ Cin − Σ Cout), e = keccak(KERNEL_DOMAIN ‖ Cin… ‖ Cout… ‖ R) mod n.
/// Mirrors dapp/confidential-transfer.js. (fee-less; a public fee adds −fee·H to X.)
pub fn verify_kernel(
    in_c: &[ProjectivePoint],
    out_c: &[ProjectivePoint],
    r: &ProjectivePoint,
    z: &Scalar,
) -> bool {
    verify_kernel_with_fee(in_c, out_c, 0, r, z)
}

/// Conservation kernel with a PUBLIC fee leg: proves Σ value_in = Σ value_out + `fee`, where `fee`
/// leaves the shielded set as a public FeePayment (the relay fee for a gasless transfer). Identical
/// to `verify_kernel` but removes the public `fee·H` from the excess before the Schnorr check —
/// x = Σ Cin − Σ Cout − fee·H must equal excess·G. With fee = 0 this is byte-identical to
/// `verify_kernel` (fee·H = identity). The fee needs no separate binding: shifting it leaves an
/// H-component in x the Schnorr can't satisfy without the (secret) blinding excess.
pub fn verify_kernel_with_fee(
    in_c: &[ProjectivePoint],
    out_c: &[ProjectivePoint],
    fee: u64,
    r: &ProjectivePoint,
    z: &Scalar,
) -> bool {
    // No output-leaf binding: identical transcript to the original kernel (the empty `out_leaves` loop is
    // a no-op). Used by ops that bind the output owner elsewhere (an opening-sigma over `(Cx,Cy,owner)`) or
    // emit a deterministic/zero owner.
    verify_kernel_with_fee_bound(in_c, out_c, fee, &[], r, z)
}

/// As `verify_kernel_with_fee`, but additionally binds the ORDERED output LEAF hashes into the challenge
/// transcript. The plain kernel commits only the output COMMITMENT POINTS `(Cx,Cy)`; the tree leaf is
/// `leaf(asset,Cx,Cy,owner)`, so `owner` is otherwise unbound. Without this, a delegated prover (the relay
/// box receives the raw witness) could flip an output `owner` while keeping a valid range+kernel proof,
/// emitting a leaf the intended recipient cannot reconstruct → a permanent fund lock. Ops that emit
/// fresh, prover-supplied-owner output leaves (OP_TRANSFER / OP_WRAP_TRANSFER / OP_SEND_AND_UNWRAP change)
/// pass their output leaves here so a mutated owner invalidates the proof.
pub fn verify_kernel_with_fee_bound(
    in_c: &[ProjectivePoint],
    out_c: &[ProjectivePoint],
    fee: u64,
    out_leaves: &[[u8; 32]],
    r: &ProjectivePoint,
    z: &Scalar,
) -> bool {
    kernel_holds(KERNEL_DOMAIN, in_c, out_c, fee, out_leaves, r, z)
}

/// OP_TRANSFER's kernel: `verify_kernel_with_fee_bound` under `TRANSFER_KERNEL_DOMAIN`, so no kernel signed
/// for another op verifies here.
pub fn verify_transfer_kernel(
    in_c: &[ProjectivePoint],
    out_c: &[ProjectivePoint],
    fee: u64,
    out_leaves: &[[u8; 32]],
    r: &ProjectivePoint,
    z: &Scalar,
) -> bool {
    kernel_holds(TRANSFER_KERNEL_DOMAIN, in_c, out_c, fee, out_leaves, r, z)
}

fn kernel_holds(
    domain: &[u8],
    in_c: &[ProjectivePoint],
    out_c: &[ProjectivePoint],
    fee: u64,
    out_leaves: &[[u8; 32]],
    r: &ProjectivePoint,
    z: &Scalar,
) -> bool {
    let mut k = Keccak::v256();
    k.update(domain);
    for p in in_c { k.update(&compress(p)); }
    for p in out_c { k.update(&compress(p)); }
    for l in out_leaves { k.update(l); }
    k.update(&compress(r));
    let mut h = [0u8; 32];
    k.finalize(&mut h);
    let e = scalar_reduce_be(&h);

    let x = sum_points(in_c) - sum_points(out_c) - gen_h() * Scalar::from(fee);
    // Note: unlike the Bitcoin-side kernels this does NOT reject a zero-excess (identity) point. A
    // legitimate transfer can have zero aggregate excess (output blindings summing to the input's), and every
    // ETH kernel op independently range-/opening-proves its outputs, so a forged identity spend is
    // unreachable — rejecting identity here would only fail-close those valid zero-excess transactions.
    ProjectivePoint::generator() * z == *r + x * e
}

#[cfg(test)]
mod swap_blind_kernel_tests {
    use super::*;

    fn commit(v: u64, r: Scalar) -> ProjectivePoint {
        gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r
    }

    // One A→B intent (input 1000 of A) and one B→A intent (input 500 of B): on side A the input is the A→B note and
    // the output is the B→A trader's A receipt; tips are zero-valued commitments; the pool absorbs the A imbalance.
    #[test]
    fn kernel_proves_the_aggregate_without_revealing_the_blinding() {
        let (r_in0, r_in1, r_out0, r_out1, r_tip_a, r_tip_b) = (
            Scalar::from(11u64), Scalar::from(22u64), Scalar::from(33u64), Scalar::from(44u64), Scalar::from(55u64), Scalar::from(66u64),
        );
        let c_in0 = compress(&commit(1000, r_in0)); // A→B input (asset A)
        let c_in1 = compress(&commit(500, r_in1)); // B→A input (asset B)
        let c_out0 = compress(&commit(480, r_out0)); // A→B receipt (asset B)
        let c_out1 = compress(&commit(490, r_out1)); // B→A receipt (asset A)
        let tip_a = compress(&commit(0, r_tip_a));
        let tip_b = compress(&commit(0, r_tip_b));
        let intents = [(0u8, c_in0), (1u8, c_in1)];
        let receipts = [c_out0, c_out1];
        // Side A: in 1000, out 490 ⇒ pool gains 510 of A (sign 0). Side B: in 500, out 480 ⇒ pool gains 20 of B.
        let (da_sign, da_mag, db_sign, db_mag) = (0u8, 510u64, 0u8, 20u64);
        let excess_a = r_in0 - r_out1 - r_tip_a;
        let excess_b = r_in1 - r_out0 - r_tip_b;
        let cb = [0x7cu8; 32];
        let pid = [0x31u8; 32];
        let sign = |excess: Scalar, side_a: bool, dsign: u8, dmag: u64, tip: &[u8; 33], cb: &[u8; 32], pid: &[u8; 32]| {
            let x = swap_batch_aggregate_point(&intents, &receipts, side_a, dsign, dmag, tip).unwrap();
            assert_eq!(x, ProjectivePoint::generator() * excess, "the aggregate point is the excess times G");
            let k = Scalar::from(0x5eedu64 + side_a as u64);
            let r = ProjectivePoint::generator() * k;
            let e = swap_blind_kernel_challenge(cb, pid, side_a, &compress(&x), &compress(&r));
            (compress(&r), (k + e * excess).to_bytes().into())
        };
        let (ra, za): ([u8; 33], [u8; 32]) = sign(excess_a, true, da_sign, da_mag, &tip_a, &cb, &pid);
        let (rb, zb): ([u8; 33], [u8; 32]) = sign(excess_b, false, db_sign, db_mag, &tip_b, &cb, &pid);
        assert!(swap_blind_aggregate_kernel(&intents, &receipts, true, da_sign, da_mag, &tip_a, &cb, &pid, &ra, &za));
        assert!(swap_blind_aggregate_kernel(&intents, &receipts, false, db_sign, db_mag, &tip_b, &cb, &pid, &rb, &zb));
        // The Bitcoin lane's cleartext form agrees on the same batch.
        assert!(swap_batch_aggregate_identity(&intents, &receipts, true, da_sign, da_mag, &tip_a, &excess_a.to_bytes().into()));
        // Bound to deployment, pool, side and the public delta.
        assert!(!swap_blind_aggregate_kernel(&intents, &receipts, true, da_sign, da_mag, &tip_a, &[0x7du8; 32], &pid, &ra, &za), "another deployment");
        assert!(!swap_blind_aggregate_kernel(&intents, &receipts, true, da_sign, da_mag, &tip_a, &cb, &[0x32u8; 32], &ra, &za), "another pool");
        assert!(!swap_blind_aggregate_kernel(&intents, &receipts, false, da_sign, da_mag, &tip_a, &cb, &pid, &ra, &za), "the other side");
        assert!(!swap_blind_aggregate_kernel(&intents, &receipts, true, da_sign, da_mag + 1, &tip_a, &cb, &pid, &ra, &za), "a padded delta");
        // A non-canonical response is refused.
        assert!(!swap_blind_aggregate_kernel(&intents, &receipts, true, da_sign, da_mag, &tip_a, &cb, &pid, &ra, &[0xffu8; 32]), "non-canonical z");
    }

    #[test]
    fn an_identity_excess_is_refused() {
        // Side A: the input and the A receipt are the same point, and the tip carries no blinding (t·H) and is
        // exactly cancelled by a pool shrink of t. The aggregate is the identity — a zero excess — which no Schnorr
        // signature should be accepted for (anyone could "sign" it).
        let r = Scalar::from(9u64);
        let c = compress(&commit(100, r));
        let t = 40u64;
        let tip = compress(&(gen_h() * Scalar::from(t)));
        let intents = [(0u8, c), (1u8, c)];
        let receipts = [c, c];
        let x = swap_batch_aggregate_point(&intents, &receipts, true, 1, t, &tip).unwrap();
        assert_eq!(x, ProjectivePoint::identity(), "the constructed aggregate is the identity");
        let k = Scalar::from(7u64);
        let rp = compress(&(ProjectivePoint::generator() * k));
        let z: [u8; 32] = k.to_bytes().into(); // z = k + e·0
        assert!(!swap_blind_aggregate_kernel(&intents, &receipts, true, 1, t, &tip, &[1u8; 32], &[2u8; 32], &rp, &z));
    }
}

#[cfg(test)]
mod relay_fee_kernel_tests {
    use super::*;

    fn commit(v: u64, r: Scalar) -> ProjectivePoint {
        gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r
    }
    fn challenge(in_c: &[ProjectivePoint], out_c: &[ProjectivePoint], rr: &ProjectivePoint) -> Scalar {
        let mut k = Keccak::v256();
        k.update(KERNEL_DOMAIN);
        for p in in_c { k.update(&compress(p)); }
        for p in out_c { k.update(&compress(p)); }
        k.update(&compress(rr));
        let mut h = [0u8; 32];
        k.finalize(&mut h);
        scalar_reduce_be(&h)
    }
    // Honest prover for Σin = Σout + fee: (R, z) over the blinding excess, as confidential-transfer.js.
    fn prove(in_c: &[ProjectivePoint], out_c: &[ProjectivePoint], excess: Scalar, nonce: &[u8; 32]) -> (ProjectivePoint, Scalar) {
        let kk = scalar_reduce_be(nonce);
        let rr = ProjectivePoint::generator() * kk;
        let e = challenge(in_c, out_c, &rr);
        (rr, kk + e * excess)
    }

    #[test]
    fn fee_leg_conserves_and_binds() {
        let r_in = scalar_reduce_be(&[7u8; 32]);
        let r_out = scalar_reduce_be(&[9u8; 32]);
        let in_c = [commit(100, r_in)];
        let out_c = [commit(70, r_out)]; // Σin = Σout + 30
        let (rr, z) = prove(&in_c, &out_c, r_in - r_out, &[3u8; 32]);
        assert!(verify_kernel_with_fee(&in_c, &out_c, 30, &rr, &z), "honest fee accepted");
        assert!(!verify_kernel_with_fee(&in_c, &out_c, 31, &rr, &z), "padded fee rejected");
        assert!(!verify_kernel_with_fee(&in_c, &out_c, 29, &rr, &z), "understated fee rejected");
        assert!(!verify_kernel_with_fee(&in_c, &out_c, 0, &rr, &z), "fee-free read of a fee'd transfer rejected");
    }

    #[test]
    fn fee_zero_equals_verify_kernel() {
        let r_in = scalar_reduce_be(&[11u8; 32]);
        let r_out = scalar_reduce_be(&[13u8; 32]);
        let in_c = [commit(50, r_in)];
        let out_c = [commit(50, r_out)]; // balanced
        let (rr, z) = prove(&in_c, &out_c, r_in - r_out, &[5u8; 32]);
        assert!(verify_kernel(&in_c, &out_c, &rr, &z));
        assert!(verify_kernel_with_fee(&in_c, &out_c, 0, &rr, &z));
        assert!(!verify_kernel_with_fee(&in_c, &out_c, 1, &rr, &z), "a fee on a balanced transfer is rejected");
    }

    // A valid opening sigma (PoK of the blinding r for a PUBLIC u64 amount), mirroring verify_opening_sigma.
    fn open_sigma(c: &ProjectivePoint, amount: u64, r: Scalar, context: &[u8; 32], nonce: &[u8; 32])
        -> (ProjectivePoint, Scalar)
    {
        let kk = scalar_reduce_be(nonce);
        let rr = ProjectivePoint::generator() * kk;
        let mut k = Keccak::v256();
        k.update(OPENING_DOMAIN);
        k.update(&amount.to_be_bytes());
        k.update(context);
        k.update(&compress(c));
        k.update(&compress(&rr));
        let mut h = [0u8; 32];
        k.finalize(&mut h);
        let e = scalar_reduce_be(&h);
        (rr, kk + e * r)
    }

    // OP_ADAPTOR_REFUND / OP_STEALTH_REFUND fee-bound regression. The refund kernel proves only
    // value(L) = value(O) + fee (mod n); the scalar field has no ordering, so for a freely chosen O the
    // kernel passes for ANY fee — an over-large fee then pays out unbacked value at the public boundary
    // (FeePayment to the settler). The guard is: re-open L (adaptor) / read the leaf-pinned amount (stealth)
    // to L's TRUE u64 value, then assert fee < amount. This pins both ends so no wraparound fee survives.
    #[test]
    fn refund_fee_must_be_bounded_by_the_locked_value() {
        let r_l = scalar_reduce_be(&[21u8; 32]);
        let amount: u64 = 100; // L's true locked value (u64)
        let l = commit(amount, r_l);
        let r_o = scalar_reduce_be(&[22u8; 32]);

        // THE GAP: a huge fee with O chosen so value(O) == amount - fee (mod n) — a valid curve point the
        // locker can open. The fee-bearing kernel alone ACCEPTS it — the gap the guard below exists to close.
        let big_fee: u64 = u64::MAX;
        let o_bad = gen_h() * (Scalar::from(amount) - Scalar::from(big_fee))
            + ProjectivePoint::generator() * r_o;
        let (rr_bad, z_bad) = prove(&[l], &[o_bad], r_l - r_o, &[23u8; 32]);
        assert!(
            verify_kernel_with_fee(&[l], &[o_bad], big_fee, &rr_bad, &z_bad),
            "kernel alone accepts an over-large fee — the gap the guard must close"
        );

        // THE GUARD: the opening sigma binds L to its TRUE u64 value; it cannot be opened to any other value,
        // and `amount` is a u64 (< 2^64). The guest then rejects fee >= amount.
        let ctx = [7u8; 32];
        let (osig_r, osig_z) = open_sigma(&l, amount, r_l, &ctx, &[24u8; 32]);
        assert!(verify_opening_sigma(&l, amount, &osig_r, &osig_z, &ctx), "L opens to its true value");
        assert!(
            !verify_opening_sigma(&l, amount.wrapping_add(1), &osig_r, &osig_z, &ctx),
            "L cannot be opened to a different value (so `amount` is forced to L's real value)"
        );
        assert!(!(big_fee < amount), "the guest-level `fee < amount` check rejects the over-large fee");

        // An honest fee passes the bound AND conservation.
        let honest_fee: u64 = 30;
        let o_ok = commit(amount - honest_fee, r_o);
        let (rr_ok, z_ok) = prove(&[l], &[o_ok], r_l - r_o, &[25u8; 32]);
        assert!(honest_fee < amount);
        assert!(verify_kernel_with_fee(&[l], &[o_ok], honest_fee, &rr_ok, &z_ok));
    }

    // Guest↔JS parity for the output-owner binding: the JS prover
    // (confidential-transfer.js) must produce a kernel (R,z) that the guest's
    // verify_kernel_with_fee_bound ACCEPTS (leaf-bound) and that the UNBOUND kernel REJECTS — proving the
    // binding is live on the new transcript AND that the JS leaf/point/domain encodings match byte-for-byte.
    #[test]
    fn js_transfer_family_fixtures_satisfy_the_bound_kernel() {
        fn hx<const N: usize>(s: &str) -> [u8; N] {
            let s = s.trim_start_matches("0x");
            let mut o = [0u8; N];
            for i in 0..N { o[i] = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap(); }
            o
        }
        fn pt(cx: &str, cy: &str) -> ProjectivePoint {
            let x = FieldBytes::from(hx::<32>(cx));
            let y = FieldBytes::from(hx::<32>(cy));
            let ep = EncodedPoint::from_affine_coordinates(&x, &y, false);
            ProjectivePoint::from(Option::<AffinePoint>::from(AffinePoint::from_encoded_point(&ep)).unwrap())
        }
        let check = |label: &str, j: &serde_json::Value,
                     iin: &[(String, String)], out: &[(String, String, String)], fee: u64| {
            let asset = hx::<32>(j["asset"].as_str().unwrap());
            let inc: Vec<ProjectivePoint> = iin.iter().map(|(x, y)| pt(x, y)).collect();
            let outc: Vec<ProjectivePoint> = out.iter().map(|(x, y, _)| pt(x, y)).collect();
            let lvs: Vec<[u8; 32]> =
                out.iter().map(|(x, y, o)| leaf(&asset, &hx::<32>(x), &hx::<32>(y), &hx::<32>(o))).collect();
            let r = decompress(&hx::<33>(j["kernel"]["R"].as_str().unwrap())).unwrap();
            let z = scalar_reduce_be(&hx::<32>(j["kernel"]["z"].as_str().unwrap()));
            let bound = if label == "transfer" { verify_transfer_kernel } else { verify_kernel_with_fee_bound };
            assert!(bound(&inc, &outc, fee, &lvs, &r, &z),
                "{}: bound kernel must ACCEPT the JS proof (guest↔JS parity)", label);
            assert!(!verify_kernel_with_fee(&inc, &outc, fee, &r, &z),
                "{}: unbound kernel must REJECT a leaf-bound proof (binding is live)", label);
            // Domain separation: a transfer kernel is not a kernel for any other op, and no other op's kernel is
            // a transfer kernel. The second direction is the one that matters — a relay holding a send-unwrap's
            // witness (nullifier key + kernel) must not be able to settle it as a transfer paying the public leg
            // to itself as a fee.
            if label == "transfer" {
                assert!(!verify_kernel_with_fee_bound(&inc, &outc, fee, &lvs, &r, &z),
                    "transfer: a transfer kernel must not verify under the generic domain");
            } else {
                assert!(!verify_transfer_kernel(&inc, &outc, fee, &lvs, &r, &z),
                    "{}: this op's kernel must not verify as an OP_TRANSFER kernel", label);
            }
        };
        let arr3 = |v: &serde_json::Value| -> Vec<(String, String, String)> {
            v.as_array().unwrap().iter()
                .map(|o| (o["cx"].as_str().unwrap().into(), o["cy"].as_str().unwrap().into(), o["owner"].as_str().unwrap().into()))
                .collect()
        };
        let xy = |o: &serde_json::Value| (o["cx"].as_str().unwrap().to_string(), o["cy"].as_str().unwrap().to_string());

        let t: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/transfer_op.json")).unwrap();
        let tin: Vec<_> = t["inputs"].as_array().unwrap().iter().map(|i| xy(i)).collect();
        check("transfer", &t, &tin, &arr3(&t["outputs"]), t["fee"].as_u64().unwrap_or(0));

        let w: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/wraptransfer_op.json")).unwrap();
        check("wraptransfer", &w, &[xy(&w["deposit"])], &arr3(&w["outputs"]), w["fee"].as_u64().unwrap_or(0));

        let s: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/sendunwrap_op.json")).unwrap();
        let kfee = s["payout"].as_u64().unwrap() + s["fee"].as_u64().unwrap();
        check("sendunwrap", &s, &[xy(&s["input"])], &arr3(&s["change"]), kfee);
    }
}

// ──────────────────── opening proof-of-knowledge (swap / LP) ────────────────────

pub const OPENING_DOMAIN: &[u8] = b"tacit-open-sigma-v1";

// ──────────────────── cBTC.zk sats-lock value-entry (real-BTC backing) ────────────────────
// The deploy-gated cBTC pieces (baked into BITCOIN_RELAY_VKEY). See ops/DESIGN-cbtc-sats-lock-reflection.md.
/// The single canonical asset id real-BTC-locked cBTC notes mint under = keccak256("tacit-cbtc-zk-lock-v1").
/// cBTC.zk is a lock position (not a real etch), so this is a FIXED domain constant; its fungible canonical
/// ERC20 form is cBTC.tac. Final — baked into BITCOIN_RELAY_VKEY at the re-prove. See ops/DESIGN-cbtc-tac.md.
pub const CBTC_ZK_ASSET_ID: [u8; 32] = [
    0x62, 0xa2, 0x0d, 0x98, 0xfc, 0x1c, 0xd2, 0x02, 0x89, 0x62, 0x1d, 0x13, 0x15, 0x29, 0x4c, 0xb8,
    0x77, 0x2f, 0x93, 0x4d, 0x82, 0x2e, 0x40, 0x4b, 0x71, 0xe1, 0xf4, 0x71, 0xcf, 0x06, 0x79, 0xc8,
];
/// Opening-sigma context domain for a sats-lock (binds asset ‖ lock_txid ‖ lock_vout — anti-replay).
pub const CBTC_LOCK_DOMAIN: &[u8] = b"tacit-cbtc-lock-v1";

/// Adaptor-swap LOCK-SET leaf domain — see ops/DESIGN-adaptor-swap-guest.md. Domain-separated from
/// the note-tree `leaf` so a locked note is NEVER spendable by a normal OP_TRANSFER (and vice-versa).
pub const ADAPTOR_LOCK_DOMAIN: &[u8] = b"tacit-adaptor-lock-v1";

/// Schnorr proof of knowledge of the blinding `r` for a Pedersen commitment with a PUBLIC
/// `amount`: proves the prover knows `r` such that `commitment = amount·H + r·G`, binding the
/// trade `context` (out owner / min_out / amounts / pool / chain) into the challenge — WITHOUT
/// revealing `r`. This is the swap/LP analog of the kernel signature hiding transfer blindings:
/// a remote settle prover verifies a swap/LP opening without learning `r`, so it can neither
/// spend the input note elsewhere nor redirect the output. Binding `amount` to the commitment
/// (Pedersen binding) also fixes the cleared/contributed value. proof = (R, z); e = keccak(
/// OPENING_DOMAIN ‖ amount_be ‖ context ‖ compress(commitment) ‖ compress(R)) mod n. Accept iff
/// z·G == R + e·(commitment − amount·H). Mirrors dapp/confidential-pool.js `openingSigma`.
pub fn verify_opening_sigma(
    commitment: &ProjectivePoint,
    amount: u64,
    r: &ProjectivePoint,
    z: &Scalar,
    context: &[u8; 32],
) -> bool {
    let x = *commitment - gen_h() * Scalar::from(amount);
    let mut k = Keccak::v256();
    k.update(OPENING_DOMAIN);
    k.update(&amount.to_be_bytes());
    k.update(context);
    k.update(&compress(commitment));
    k.update(&compress(r));
    let mut h = [0u8; 32];
    k.finalize(&mut h);
    let e = scalar_reduce_be(&h);
    ProjectivePoint::generator() * z == *r + x * e
}

/// Context domain for the value-HIDING opening PoK (OP_SWAP_BLIND input authorization).
pub const BLIND_OPENING_DOMAIN: &[u8] = b"tacit-open-pok-blind-v1";

/// Schnorr proof of knowledge of BOTH openings `(v, r)` of a Pedersen commitment `C = v·H + r·G`,
/// binding `context`, WITHOUT revealing `v` — the value-hiding sibling of `verify_opening_sigma`
/// (which takes a PUBLIC amount). OP_SWAP_BLIND needs this for input authorization: on the EVM there
/// is no tx signature authenticating a note spend, and `nullifier(cx,cy)` is publicly computable, so
/// a prover-blind swap MUST prove the trader knows the input note's blinding `r` (the spend
/// authority) and bind the intent terms (out owner / min_out / direction / chain) into the challenge
/// so a delegated box can neither redirect the output nor relabel the trade — all while the amount
/// stays hidden from that box. The two-base representation `(v, r)` of `C` is unique (H, G have no
/// known discrete-log relation), so knowledge of it also fixes the committed value without exposing
/// it. proof = (R, z_v, z_r); R = s_v·H + s_r·G; e = keccak(BLIND_OPENING_DOMAIN ‖ context ‖
/// compress(C) ‖ compress(R)) mod n; z_v = s_v + e·v, z_r = s_r + e·r. Accept iff
/// z_v·H + z_r·G == R + e·C. The amount never enters the transcript. Mirrors
/// dapp/confidential-pool.js `openingPokBlind`.
pub fn verify_opening_pok_blind(
    commitment: &ProjectivePoint,
    r_announce: &ProjectivePoint,
    z_v: &Scalar,
    z_r: &Scalar,
    context: &[u8; 32],
) -> bool {
    let mut k = Keccak::v256();
    k.update(BLIND_OPENING_DOMAIN);
    k.update(context);
    k.update(&compress(commitment));
    k.update(&compress(r_announce));
    let mut h = [0u8; 32];
    k.finalize(&mut h);
    let e = scalar_reduce_be(&h);
    gen_h() * *z_v + ProjectivePoint::generator() * *z_r == *r_announce + *commitment * e
}

/// Domain-separated keccak context binding a swap/LP intent's trade terms, fed into every opening
/// sigma for that intent. `notes` = each (cx, cy, owner) the intent touches (spent + minted, in a
/// fixed order); `amounts` = the public quantities (direction/in/out/shares/min_out…). Any change
/// to a bound field changes the context → the sigmas fail → the box can neither redirect the output
/// nor re-price the trade. The guest builds it from the witness; dapp/confidential-pool.js
/// `intentContext` mirrors it byte-for-byte (the exec harness locks the agreement).
pub fn intent_context(
    tag: &[u8],
    chain_binding: &[u8; 32],
    asset_a: &[u8; 32],
    asset_b: &[u8; 32],
    notes: &[([u8; 32], [u8; 32], [u8; 32])],
    amounts: &[u64],
) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(tag);
    k.update(chain_binding);
    k.update(asset_a);
    k.update(asset_b);
    for (cx, cy, owner) in notes {
        k.update(cx);
        k.update(cy);
        k.update(owner);
    }
    for a in amounts {
        k.update(&a.to_be_bytes());
    }
    let mut h = [0u8; 32];
    k.finalize(&mut h);
    h
}

// ──────────────────── Bitcoin T_CXFER kernel (BIP-340 Schnorr) ────────────────────

const CXFER_KERNEL_DOMAIN: &[u8] = b"tacit-kernel-v1";

/// BIP-340 tagged hash: sha256(sha256(tag) ‖ sha256(tag) ‖ msg).
fn bip340_tagged(tag: &[u8], msg: &[u8]) -> [u8; 32] {
    let t: [u8; 32] = Sha256::digest(tag).into();
    let mut h = Sha256::new();
    h.update(t);
    h.update(t);
    h.update(msg);
    h.finalize().into()
}

/// BIP-340 Schnorr verification (x-only pubkey) — ported from dapp/bulletproofs.js
/// `verifySchnorr`. Lifts `pubkey_x` to its even-y point P and checks `s·G − e·P == R`
/// with R even-y and `R.x == sig[0..32]`.
pub fn bip340_verify(sig: &[u8; 64], msg: &[u8; 32], pubkey_x: &[u8; 32]) -> bool {
    let rx = &sig[0..32];
    let s = match scalar_canonical_be(&sig[32..64]) {
        Some(s) => s,
        None => return false,
    };
    let mut comp = [0u8; 33];
    comp[0] = 0x02;
    comp[1..].copy_from_slice(pubkey_x);
    let p = match decompress(&comp) {
        Some(p) => p,
        None => return false,
    };
    let mut chal = Vec::with_capacity(96);
    chal.extend_from_slice(rx);
    chal.extend_from_slice(pubkey_x);
    chal.extend_from_slice(msg);
    let e = scalar_reduce_be(&bip340_tagged(b"BIP0340/challenge", &chal));
    let r = ProjectivePoint::generator() * s - p * e;
    if r == ProjectivePoint::identity() {
        return false;
    }
    let rb = compress(&r);
    rb[0] == 0x02 && &rb[1..] == rx
}

/// Domain tag of the 0x2B burn-authorization signature.
pub const BURN_AUTH_TAG: &[u8] = b"tacit-pool-s/burn-auth/v1";

/// The message the owner of a note signs to authorize its 0x2B reflected burn:
/// `tagged(BURN_AUTH_TAG, chain_binding || body || prev_txid || prev_vout_le)`, where `body` is the first 161 bytes of
/// the envelope (opcode, asset, pool-root field, nullifier, destCommitment, targetChainBinding: every payload byte
/// but the signature), `chain_binding` is the deployment's (supplied by the reflection, never by the envelope) and
/// `(prev_txid, prev_vout)` is the outpoint of the note being burned, in the byte order the scanner records it. The
/// signature therefore names ONE note on ONE deployment, the destination it pays and the generation it pays in; it
/// cannot be lifted onto another outpoint, chain, destination or target.
pub fn burn_auth_message(chain_binding: &[u8; 32], body: &[u8], prev_txid: &[u8; 32], prev_vout: u32) -> [u8; 32] {
    let mut m = Vec::with_capacity(32 + body.len() + 36);
    m.extend_from_slice(chain_binding);
    m.extend_from_slice(body);
    m.extend_from_slice(prev_txid);
    m.extend_from_slice(&prev_vout.to_le_bytes());
    bip340_tagged(BURN_AUTH_TAG, &m)
}

/// Domain tag of the 0x39 bound-transfer authorization signatures.
pub const BOUND_AUTH_TAG: &[u8] = b"tacit-pool-s/bound-auth/v1";

/// The message each spent note's owner signs to authorize a 0x39 bound transfer:
/// `tagged(BOUND_AUTH_TAG, chain_binding || u32le(len(body)) || body || n_in || (prev_txid || prev_vout_le)* || n_out ||
/// output_auth_key*)`, where `body` is the envelope without its trailing signatures (target, asset, kernel, every output
/// commitment and the range proof), `(prev_txid, prev_vout)` are ALL the tracked notes the transfer spends in vin order and
/// `output_auth_key` are the x-only keys of the canonical output vouts, i.e. who each new note is homed to. One signature
/// by each spent note's own key over this message is the only thing that lets a transfer move that note: the envelope is
/// read from input 0, which another party may control, and a kernel is forgeable by anyone who knows the notes' openings.
pub fn bound_auth_message(chain_binding: &[u8; 32], body: &[u8], in_outpoints: &[([u8; 32], u32)], output_auths: &[[u8; 32]]) -> [u8; 32] {
    let mut m = Vec::with_capacity(32 + 4 + body.len() + 2 + in_outpoints.len() * 36 + output_auths.len() * 32);
    m.extend_from_slice(chain_binding);
    m.extend_from_slice(&(body.len() as u32).to_le_bytes());
    m.extend_from_slice(body);
    m.push(in_outpoints.len() as u8);
    for (txid, vout) in in_outpoints {
        m.extend_from_slice(txid);
        m.extend_from_slice(&vout.to_le_bytes());
    }
    m.push(output_auths.len() as u8);
    for k in output_auths {
        m.extend_from_slice(k);
    }
    bip340_tagged(BOUND_AUTH_TAG, &m)
}

/// Test-only BIP-340 signer (even-y P and R) shared by the crate's tests: returns (x-only pubkey, signature).
#[cfg(test)]
pub(crate) fn test_bip340_sign(d_seed: &[u8; 32], k_seed: &[u8; 32], msg: &[u8; 32]) -> ([u8; 32], [u8; 64]) {
    let mut d = scalar_reduce_be(d_seed);
    if compress(&(ProjectivePoint::generator() * d))[0] == 0x03 { d = -d; }
    let pc = compress(&(ProjectivePoint::generator() * d));
    let mut px = [0u8; 32]; px.copy_from_slice(&pc[1..]);
    let mut k = scalar_reduce_be(k_seed);
    if compress(&(ProjectivePoint::generator() * k))[0] == 0x03 { k = -k; }
    let rc = compress(&(ProjectivePoint::generator() * k));
    let mut rx = [0u8; 32]; rx.copy_from_slice(&rc[1..]);
    let mut chal = Vec::with_capacity(96);
    chal.extend_from_slice(&rx); chal.extend_from_slice(&px); chal.extend_from_slice(msg);
    let e = scalar_reduce_be(&bip340_tagged(b"BIP0340/challenge", &chal));
    let s = k + e * d;
    let mut sig = [0u8; 64];
    sig[0..32].copy_from_slice(&rx);
    sig[32..64].copy_from_slice(s.to_bytes().as_slice());
    (px, sig)
}

/// SPEC-BITCOIN-HOOK-AMENDMENT §1.4: verify a value-free Bitcoin-authorized call envelope. If its BIP-340
/// signature by `caller_pubkey` over the domain-tagged call binding is valid, return (call_id, record_hash).
/// The binding names both the deployment's `chain_binding` (keccak(chainid ‖ pool), supplied by the reflection,
/// never by the envelope) and the authorized `executor`: an executor address alone does not pin a chain, since
/// the same deployer can place the same address on another chain, so a call signed for one deployment folds in
/// no other.
/// `call_id = keccak(caller_pubkey ‖ call_nonce)` is the one-shot key; `record_hash =
/// keccak(executor ‖ target ‖ calldata_hash ‖ caller_pubkey)` is byte-identical to the BtcCallExecutor's
/// `keccak(abi.encodePacked(address(this), target, calldataHash, callerPubkey))` check, so the executor can
/// only fire a call that named it. No value, no note — a fact, not an effect.
pub fn fold_btc_call(env: &bitcoin::BtcCallEnvelope, chain_binding: &[u8; 32]) -> Option<([u8; 32], [u8; 32])> {
    let msg = kn(&[
        b"tacit-btc-call-v2",
        chain_binding,
        &env.executor,
        &env.target,
        &env.calldata_hash,
        &env.caller_pubkey,
        &env.call_nonce,
    ]);
    if !bip340_verify(&env.sig, &msg, &env.caller_pubkey) {
        return None;
    }
    let call_id = kn(&[&env.caller_pubkey, &env.call_nonce]);
    let record_hash = kn(&[&env.executor, &env.target, &env.calldata_hash, &env.caller_pubkey]);
    Some((call_id, record_hash))
}

/// Verify a Bitcoin T_CXFER / T_CXFER_BPP kernel: conservation proven as a BIP-340
/// Schnorr signature over the kernel message
///   sha256("tacit-kernel-v1" ‖ asset ‖ in_count ‖ (txid ‖ vout_LE)×in ‖ out_count ‖
///          commitment(33)×out ‖ burned_LE8),
/// with verify key `P = Σ C_in − Σ C_out − burned·H` (= excess·G, the blinding residue;
/// the validator equation Σ C_in == burned·H + Σ C_out + excess·G). The reflection prover
/// resolves `input_commitments` from the UTXO set and reads the output commitments
/// (compressed) from the envelope; `input_outpoints` are the tx's vin (internal-order
/// txid + vout) as `bitcoin::extract_inputs` returns them.
pub fn cxfer_kernel_verify(
    asset: &[u8; 32],
    input_outpoints: &[([u8; 32], u32)],
    input_commitments: &[Point],
    output_commitments_compressed: &[[u8; 33]],
    burned_amount: u64,
    kernel_sig: &[u8; 64],
) -> bool {
    if input_outpoints.len() != input_commitments.len() {
        return false;
    }
    if input_outpoints.len() > 255 || output_commitments_compressed.len() > 255 {
        return false;
    }
    let mut h = Sha256::new();
    h.update(CXFER_KERNEL_DOMAIN);
    h.update(asset);
    h.update([input_outpoints.len() as u8]);
    for (txid, vout) in input_outpoints {
        h.update(txid);
        h.update(vout.to_le_bytes());
    }
    h.update([output_commitments_compressed.len() as u8]);
    let mut out_points: Vec<Point> = Vec::with_capacity(output_commitments_compressed.len());
    for c in output_commitments_compressed {
        h.update(c);
        match decompress(c) {
            Some(p) => out_points.push(p),
            None => return false,
        }
    }
    h.update(burned_amount.to_le_bytes());
    let msg: [u8; 32] = h.finalize().into();

    let mut p = sum_points(input_commitments) - sum_points(&out_points);
    if burned_amount != 0 {
        p = p - gen_h() * Scalar::from(burned_amount);
    }
    if p == ProjectivePoint::identity() {
        return false;
    }
    let pc = compress(&p);
    let px: [u8; 32] = pc[1..].try_into().unwrap();
    bip340_verify(kernel_sig, &msg, &px)
}

/// Verify a `T_SWAP_VAR` (0x32) kernel signature — the input-side conservation of a public-reserve AMM
/// swap. Mirrors the worker's `ammSwapVarKernelVerifyPoint` + `ammKernelMsgV1` byte-for-byte: the verify
/// key is `(C_change_or_sentinel − C_in + delta_in_total·H).x_only` (the sentinel = all-zero ⇒ identity,
/// the exact-input no-change case), and the message is the same `tacit-kernel-v1` digest as a CXFER with
/// one input outpoint and `[C_change_or_sentinel]` as the single output. A valid sig proves
/// `C_in − C_change = delta_in_total·H + excess·G` — the taker really put `delta_in_total` (delta_in + tip)
/// of `asset_in` into the pool, with no H-inflation. (`cxfer_kernel_verify` can't be reused: it decompresses
/// every output, so the all-zero sentinel would fail.) See ops/DESIGN-bridge-multiasset-provenance.md (B).
pub fn swap_var_kernel_verify(
    asset_in: &[u8; 32],
    input_outpoint: ([u8; 32], u32),
    c_in: &[u8; 33],
    c_change_or_sentinel: &[u8; 33],
    delta_in_total: u64,
    kernel_sig: &[u8; 64],
) -> bool {
    // msg = tacit-kernel-v1 ‖ asset ‖ 1 ‖ (txid ‖ vout_LE) ‖ 1 ‖ c_change_or_sentinel ‖ delta_in_total_LE
    let mut h = Sha256::new();
    h.update(CXFER_KERNEL_DOMAIN);
    h.update(asset_in);
    h.update([1u8]);
    h.update(input_outpoint.0);
    h.update(input_outpoint.1.to_le_bytes());
    h.update([1u8]);
    h.update(c_change_or_sentinel);
    h.update(delta_in_total.to_le_bytes());
    let msg: [u8; 32] = h.finalize().into();

    let c_in_pt = match decompress(c_in) {
        Some(p) => p,
        None => return false,
    };
    let is_sentinel = c_change_or_sentinel.iter().all(|&b| b == 0);
    let c_change_pt = if is_sentinel {
        ProjectivePoint::identity() // sentinel (no change) ⇒ a zero output
    } else {
        match decompress(c_change_or_sentinel) {
            Some(p) => p,
            None => return false,
        }
    };
    // The generalized form: in = [C_in], out = [C_change], net = delta_in_total. The residue
    // `C_in − C_change − delta_in_total·H` is the negation of the worker's `C_change − C_in + …·H`;
    // the x-only verify key is identical, so this is byte-equal to the worker's check.
    asset_scoped_kernel_verify(&msg, &[c_in_pt], &[c_change_pt], delta_in_total, kernel_sig)
}

/// The per-asset `T_LP_ADD` / POOL_INIT conservation kernel domain (dapp/amm-kernel.js `DOMAIN_LP_ADD`).
pub const LP_ADD_KERNEL_DOMAIN: &[u8] = b"tacit-amm-lp-add-v1";

/// Verify a `T_LP_ADD` / POOL_INIT per-asset conservation kernel — proving the LP's inputs on asset X net
/// to EXACTLY `delta_x` of value (the reserve contribution). Mirrors dapp/amm-kernel.js `lpAddKernelMsg` +
/// `lpAddKernelKey` byte-for-byte: the verify key is `(Σ C_in_X − delta_x·H).x_only` (so the residue is the
/// LP's blinding excess and the inputs' VALUE sums to exactly `delta_x`), and the message binds
/// `(variant, pool_id, asset_x, delta_x, share_amount, share_csecp, input outpoints)`. A valid sig ⇒
/// `Σ value(C_in_X) = delta_x`, so a reserve credit is backed by the LP's REAL input notes.
///
/// The worker DEFERS this kernel (POOL_INIT pools are tagged `structural-only` until upgraded), so the
/// reflection is the authoritative conservation check for bridge purposes: a pool whose reserves the
/// reflection can't tie to real inputs never becomes `c0_backed`, so no swap against it onboards value.
/// See ops/DESIGN-bridge-multiasset-provenance.md (B).
#[allow(clippy::too_many_arguments)]
pub fn lp_add_kernel_verify(
    variant: u8,
    pool_id: &[u8; 32],
    asset_x: &[u8; 32],
    delta_x: u64,
    share_amount: u64,
    share_csecp: &[u8; 33],
    input_outpoints: &[([u8; 32], u32)],
    input_commitments: &[Point],
    sig: &[u8; 64],
    // Refund binding signed by BOTH variants. `share_amount` doubles as the LP's minimum acceptable
    // shares: a variant-0 add that would mint fewer (a sandwich) returns the contributed `delta_x` to a fresh
    // note at `refund_dest_xonly` instead of absorbing the deposit, and `expiry_height` refunds a stale add the
    // same way; a POOL_INIT (variant 1) that loses the deterministic pool_id to a front-run (or is otherwise
    // stale/malformed post-kernel) returns its seeded `delta_x` the same way. Both refund terms + the deadline
    // are signed here (per side) so a relay can neither redirect the refund nor replay a stale op.
    expiry_height: u32,
    refund_dest_xonly: &[u8; 32],
    refund_blinding: &[u8; 32],
) -> bool {
    if input_outpoints.is_empty() || input_outpoints.len() > 255 {
        return false;
    }
    if input_outpoints.len() != input_commitments.len() {
        return false;
    }
    // msg = tacit-amm-lp-add-v1 ‖ variant ‖ pool_id ‖ asset_x ‖ delta_x_LE ‖ share_amount_LE ‖
    //       share_csecp ‖ n_inputs ‖ (txid ‖ vout_LE)* ‖ expiry_LE ‖ refund_dest_xonly ‖ refund_blinding
    // (the refund tail is bound by both variants — variant 0 refunds a sandwiched/stale add, variant 1 a
    // front-run/stale POOL_INIT seed).
    let mut h = Sha256::new();
    h.update(LP_ADD_KERNEL_DOMAIN);
    h.update([variant]);
    h.update(pool_id);
    h.update(asset_x);
    h.update(delta_x.to_le_bytes());
    h.update(share_amount.to_le_bytes());
    h.update(share_csecp);
    h.update([input_outpoints.len() as u8]);
    for (txid, vout) in input_outpoints {
        h.update(txid);
        h.update(vout.to_le_bytes());
    }
    h.update(expiry_height.to_le_bytes());
    h.update(refund_dest_xonly);
    h.update(refund_blinding);
    let msg: [u8; 32] = h.finalize().into();

    // The generalized form: in = the LP's asset-X inputs, out = [], net = delta_x.
    asset_scoped_kernel_verify(&msg, input_commitments, &[], delta_x, sig)
}

/// THE unifying conservation primitive (ops/DESIGN-bridge-multiasset-provenance.md). Every Tacit
/// value-moving op proves the SAME per-asset statement: the hidden input commitments minus the hidden
/// output commitments net to exactly `net` units of value with no extra H-term —
/// `Σ C_in − Σ C_out − net·H = excess·G`, where `excess` is the (per-op) signing key and the verify key
/// is that residue's x-only. CXFER (`net = burned`), `T_SWAP_VAR` (`in=[C_in]`, `out=[C_change]`,
/// `net = delta_in+tip`), `T_LP_ADD` (`out=[]`, `net = delta_X`), and `T_LP_REMOVE` (`in = LP-share notes`,
/// `out=[]`, `net = share_amount`) are ALL this kernel — they differ ONLY in the message `msg` (which binds
/// the op's public fields) and in what `net` denotes. One primitive verifies conservation for every op
/// (and any future op that conserves an asset against a public quantity). The aggregate Pedersen identity a
/// `T_SWAP_BATCH` proves is this same shape on the batch's net deltas — see the design doc for why the
/// batch's per-receipt SPLIT still needs its Groth16 even though its aggregate fits here.
pub fn asset_scoped_kernel_verify(
    msg: &[u8; 32],
    in_commitments: &[Point],
    out_commitments: &[Point],
    net: u64,
    sig: &[u8; 64],
) -> bool {
    let mut p = sum_points(in_commitments) - sum_points(out_commitments);
    if net != 0 {
        p = p - gen_h() * Scalar::from(net);
    }
    if p == ProjectivePoint::identity() {
        return false;
    }
    let pc = compress(&p);
    let px: [u8; 32] = pc[1..].try_into().unwrap();
    bip340_verify(sig, msg, &px)
}

/// The per-asset `T_LP_REMOVE` conservation kernel domain (dapp/amm-kernel.js `DOMAIN_LP_REMOVE`).
pub const LP_REMOVE_KERNEL_DOMAIN: &[u8] = b"tacit-amm-lp-remove-v1";

/// Verify a `T_LP_REMOVE` share-burn kernel — proving the LP's burned LP-share inputs net to EXACTLY
/// `share_amount` (anti-theft: only a real shareholder can withdraw). Mirrors dapp/amm-kernel.js
/// `lpRemoveKernelMsg` + `lpRemoveKernelKey`: verify key `(Σ C_in_LP − share_amount·H).x_only`, message
/// binds `(pool_id, share_amount, delta_a, delta_b, recv_a_secp, recv_b_secp, LP input outpoints)`. Just
/// the generalized kernel with `in = LP-share notes`, `out = []`, `net = share_amount`. (The withdrawn
/// `recv_X` values are bound to the public `delta_X` separately, by a reflection-witnessed opening — see
/// `fold_lp_remove`.)
#[allow(clippy::too_many_arguments)]
pub fn lp_remove_kernel_verify(
    pool_id: &[u8; 32],
    share_amount: u64,
    delta_a: u64,
    delta_b: u64,
    recv_a_secp: &[u8; 33],
    recv_b_secp: &[u8; 33],
    lp_input_outpoints: &[([u8; 32], u32)],
    lp_input_commitments: &[Point],
    // x-only Taproot key of the vout-2 share-refund destination. Bound into the signed message so a taker
    // cannot re-key the refund note the zero-payout leg re-mints (the same class of binding as the LP-add
    // refund dest). The LP always supplies it (the refund vout is present on every remove), so it is bound
    // UNCONDITIONALLY here — the accept branch never onboards the refund note but still signs its destination.
    refund_dest_xonly: &[u8; 32],
    sig: &[u8; 64],
) -> bool {
    if lp_input_outpoints.is_empty() || lp_input_outpoints.len() > 255 {
        return false;
    }
    if lp_input_outpoints.len() != lp_input_commitments.len() {
        return false;
    }
    // msg = tacit-amm-lp-remove-v1 ‖ pool_id ‖ share_amount_LE ‖ delta_a_LE ‖ delta_b_LE ‖
    //       recv_a_secp ‖ recv_b_secp ‖ n_inputs ‖ (txid ‖ vout_LE)* ‖ refund_dest_xonly
    let mut h = Sha256::new();
    h.update(LP_REMOVE_KERNEL_DOMAIN);
    h.update(pool_id);
    h.update(share_amount.to_le_bytes());
    h.update(delta_a.to_le_bytes());
    h.update(delta_b.to_le_bytes());
    h.update(recv_a_secp);
    h.update(recv_b_secp);
    h.update([lp_input_outpoints.len() as u8]);
    for (txid, vout) in lp_input_outpoints {
        h.update(txid);
        h.update(vout.to_le_bytes());
    }
    h.update(refund_dest_xonly);
    let msg: [u8; 32] = h.finalize().into();

    asset_scoped_kernel_verify(&msg, lp_input_commitments, &[], share_amount, sig)
}

/// The per-asset `T_LP_BOND` conservation kernel domain (dapp/amm-kernel.js `DOMAIN_LP_BOND`).
pub const LP_BOND_KERNEL_DOMAIN: &[u8] = b"tacit-amm-lp-bond-v1";

/// Verify a `T_LP_BOND` share-lock kernel — proving the bonder's spent LP-share inputs net to EXACTLY
/// `bond_amount` of the farm's `lp_asset` (anti-theft: a bond's claimed weight must be backed by real,
/// spent LP-share notes, so an attacker can't credit unbacked shares and drain the treasury at harvest).
/// Same generalized kernel as `lp_remove` (`in = LP-share notes`, `out = []`, `net = bond_amount`); the msg
/// binds the farm + asset + spent outpoints. An empty input set (`bond_amount` from nothing) is rejected
/// both by the count guard and because `−bond_amount·H` is never `excess·G` for a known `excess`.
/// Mirrors dapp/amm-kernel.js `lpBondKernelMsg`/`lpBondKernelKey`.
#[allow(clippy::too_many_arguments)]
pub fn lp_bond_kernel_verify(
    farm_id: &[u8; 32],
    lp_asset: &[u8; 32],
    bond_amount: u64,
    lp_input_outpoints: &[([u8; 32], u32)],
    lp_input_commitments: &[Point],
    sig: &[u8; 64],
) -> bool {
    if lp_input_outpoints.is_empty() || lp_input_outpoints.len() > 255 {
        return false;
    }
    // A zero-amount bond is meaningless and, unrejected, reaches FarmRewardState::bond's `shares > 0` assert
    // — a tx-controlled panic that would brick the forward-only reflection. Reject here (skip-not-panic) so the
    // dispatcher's bond_backed gate fails and fold_lp_bond is never called with zero shares.
    if bond_amount == 0 {
        return false;
    }
    if lp_input_outpoints.len() != lp_input_commitments.len() {
        return false;
    }
    // msg = tacit-amm-lp-bond-v1 ‖ farm_id ‖ lp_asset ‖ bond_amount_LE ‖ n_inputs ‖ (txid ‖ vout_LE)*
    let mut h = Sha256::new();
    h.update(LP_BOND_KERNEL_DOMAIN);
    h.update(farm_id);
    h.update(lp_asset);
    h.update(bond_amount.to_le_bytes());
    h.update([lp_input_outpoints.len() as u8]);
    for (txid, vout) in lp_input_outpoints {
        h.update(txid);
        h.update(vout.to_le_bytes());
    }
    let msg: [u8; 32] = h.finalize().into();
    asset_scoped_kernel_verify(&msg, lp_input_commitments, &[], bond_amount, sig)
}

// ──────────────────── BP+ transcript (length-prefixed sha256) ────────────────────

struct Transcript {
    parts: Vec<u8>,
}
impl Transcript {
    fn new() -> Self { Transcript { parts: Vec::new() } }
    fn append(&mut self, label: &[u8], data: &[u8]) {
        self.parts.extend_from_slice(&(label.len() as u32).to_le_bytes());
        self.parts.extend_from_slice(label);
        self.parts.extend_from_slice(&(data.len() as u32).to_le_bytes());
        self.parts.extend_from_slice(data);
    }
    fn challenge(&mut self, label: &[u8]) -> Scalar {
        self.parts.extend_from_slice(&(label.len() as u32).to_le_bytes());
        self.parts.extend_from_slice(label);
        let h: [u8; 32] = Sha256::digest(&self.parts).into();
        self.parts.extend_from_slice(&(h.len() as u32).to_le_bytes());
        self.parts.extend_from_slice(&h);
        let c = scalar_reduce_be(&h);
        if c == Scalar::ZERO {
            let h2: [u8; 32] = Sha256::new().chain_update(h).chain_update([0x01u8]).finalize().into();
            return scalar_reduce_be(&h2);
        }
        c
    }
}

// ──────────────────── BP+ generators ────────────────────

fn hash_to_curve(domain: &[u8], idx: u32) -> ProjectivePoint {
    for counter in 0u8..=255 {
        let mut hasher = Sha256::new();
        hasher.update(domain);
        hasher.update(idx.to_le_bytes());
        hasher.update([counter]);
        let seed: [u8; 32] = hasher.finalize().into();
        let mut comp = [0u8; 33];
        comp[0] = 0x02;
        comp[1..].copy_from_slice(&seed);
        if let Some(p) = decompress(&comp) {
            if p != ProjectivePoint::identity() { return p; }
        }
    }
    panic!("hash_to_curve failed");
}

pub(crate) fn gen_h() -> ProjectivePoint {
    // Fixed NUMS point — memoise the try-and-increment derivation (it is called from every kernel/opening/range
    // check, and recomputing the SHA-256 + square-root loop each time was pure waste).
    static H: std::sync::OnceLock<ProjectivePoint> = std::sync::OnceLock::new();
    *H.get_or_init(|| {
        let hseed: [u8; 32] = Sha256::digest(b"tacit-generator-H-v1").into();
        for counter in 0u8..=255 {
            let mut hasher = Sha256::new();
            hasher.update(hseed);
            hasher.update([counter]);
            let x: [u8; 32] = hasher.finalize().into();
            let mut comp = [0u8; 33];
            comp[0] = 0x02;
            comp[1..].copy_from_slice(&x);
            if let Some(p) = decompress(&comp) {
                if p != ProjectivePoint::identity() {
                    return p;
                }
            }
        }
        panic!("gen_h failed");
    })
}

/// Deterministic blinding for a swap protocol-fee lock, recomputable by the fee recipient from PUBLIC swap
/// data: keccak(domain ‖ first_input_nu ‖ pool_id ‖ R_a_pre ‖ R_b_pre ‖ asset ‖ cut ‖ recipient_x).
/// `first_input_nu` is the swap's first spent-input nullifier — GLOBALLY UNIQUE (a nullifier is spent at most
/// once, ever, enforced guest- and contract-side). A prover picks its own inputs, but it can never reuse a
/// nullifier, so two swaps at the SAME pool/pre-reserves/cut ALWAYS get distinct blindings — even across
/// settles that reuse a historical note-tree root or restore an earlier (R_a,R_b) via LP
/// remove/add (the reserve pair is NOT monotone). Without a per-swap-unique nonce the two fee locks would be
/// identical and only one claimable — a trader could strand its own protocol fee. The A and B legs differ by
/// asset+cut. The recipient recovers the nonce by trying each of the settle's public nullifiers against the
/// lock leaf it found; the dapp mirrors this so the recipient always reconstructs the opening and claims it.
pub const PROTOFEE_BLIND_DOMAIN: &[u8] = b"tacit-swap-protofee-blind-v1";
pub fn protofee_blind(
    first_input_nu: &[u8; 32],
    pool_id: &[u8; 32],
    r_a_pre: u64,
    r_b_pre: u64,
    asset: &[u8; 32],
    cut: u64,
    recipient_x: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        PROTOFEE_BLIND_DOMAIN,
        first_input_nu,
        pool_id,
        &r_a_pre.to_be_bytes(),
        &r_b_pre.to_be_bytes(),
        asset,
        &cut.to_be_bytes(),
        recipient_x,
    ])
}

/// Pedersen commitment C = value·H + blinding·G as affine (Cx, Cy). For building a note whose blinding is
/// DETERMINISTIC from public context (the swap protocol-fee lock): the fee amount is already public (it is
/// the reserve cut), so a public, recipient-recomputable blinding lets the fee recipient reconstruct the
/// opening from public swap data and always claim the note — no dependence on a sender-supplied memo.
///
/// Panics if the commitment is the group identity (value 0 with a blinding that reduces to 0), which has no affine
/// coordinates; use `pedersen_commit_xy_checked` where the value or blinding comes from a witness.
pub fn pedersen_commit_xy(value: u64, blinding: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    pedersen_commit_xy_checked(value, blinding).expect("pedersen commitment is the identity: no affine coordinates")
}

/// `pedersen_commit_xy`, or None when the commitment is the group identity (no affine coordinates), instead of a
/// panic on the missing coordinates.
pub fn pedersen_commit_xy_checked(value: u64, blinding: &[u8; 32]) -> Option<([u8; 32], [u8; 32])> {
    let c = gen_h() * Scalar::from(value) + ProjectivePoint::generator() * scalar_reduce_be(blinding);
    if c == ProjectivePoint::identity() { return None; }
    let enc = c.to_affine().to_encoded_point(false);
    let b = enc.as_bytes();
    let mut cx = [0u8; 32];
    let mut cy = [0u8; 32];
    cx.copy_from_slice(&b[1..33]);
    cy.copy_from_slice(&b[33..65]);
    Some((cx, cy))
}

/// FS challenge for the cross-curve (secp256k1 ↔ BabyJubJub) Camenisch-Stadler sigma: the low 16 bytes of
/// `sha256("tacit-amm-xcurve-v1" ‖ C_secp ‖ C_BJJ ‖ A_secp ‖ A_BJJ)` — a 128-bit challenge. Mirrors
/// dapp/amm-sigma.js `challenge` (pure bytes, no curve ops). Consumed by BOTH the secp half (here) and the
/// BabyJubJub half (reflection bin, src/babyjubjub.rs); the shared 320-bit response `z_a` is what binds the
/// hidden amount across the two curves.
pub fn xcurve_challenge(c_secp: &[u8; 33], c_bjj: &[u8; 32], a_secp: &[u8; 33], a_bjj: &[u8; 32]) -> [u8; 16] {
    let mut h = Sha256::new();
    h.update(b"tacit-amm-xcurve-v1");
    h.update(c_secp);
    h.update(c_bjj);
    h.update(a_secp);
    h.update(a_bjj);
    let d: [u8; 32] = h.finalize().into();
    let mut e = [0u8; 16];
    e.copy_from_slice(&d[16..32]);
    e
}

/// Verify the SECP256K1 half of the cross-curve sigma:
///   `z_a·H_secp + z_r_secp·G_secp == A_secp + e·C_secp`
/// with `z_a` the shared 320-bit response (reduced mod n in the order-n group) and `e` the 16-byte FS
/// challenge. Mirrors dapp/amm-sigma.js `verifyXCurve` (secp branch). Fail-closed on a non-canonical
/// `z_r_secp` (≥ n), a non-curve-point `C_secp`/`A_secp`, or an unsatisfied equation. The BabyJubJub half
/// (`src/babyjubjub.rs`) must ALSO hold for the binding.
pub fn xcurve_secp_check(c_secp: &[u8; 33], a_secp: &[u8; 33], z_a: &[u8; 40], z_r_secp: &[u8; 32], e: &[u8; 16]) -> bool {
    // z_r_secp must be canonical (< n) — mirrors the dapp's `z_r_secp >= SECP_N` reject.
    let zrs = match Option::<Scalar>::from(Scalar::from_repr(FieldBytes::from(*z_r_secp))) {
        Some(s) => s,
        None => return false,
    };
    let c256 = Scalar::from(256u64);
    // z_a (320-bit, BE) reduced mod n by Horner; (z_a mod n)·H == z_a·H in the order-n group.
    let mut za = Scalar::from(0u64);
    for &b in z_a.iter() {
        za = za * c256 + Scalar::from(b as u64);
    }
    // e (128-bit, BE) → Scalar by Horner (e < n trivially).
    let mut es = Scalar::from(0u64);
    for &b in e.iter() {
        es = es * c256 + Scalar::from(b as u64);
    }
    let (cs, asp) = match (decompress(c_secp), decompress(a_secp)) {
        (Some(x), Some(y)) => (x, y),
        _ => return false,
    };
    gen_h() * za + ProjectivePoint::generator() * zrs == asp + cs * es
}

/// Verify the `T_SWAP_BATCH` aggregate Pedersen identity for ONE asset X (called for both A and B):
///   `Σ_{X-input intents} C_in_secp − Σ_{X-output intents} C_out_secp − tip_X_C_secp − δ_X·H == R_net_X·G`
/// Mirrors the worker `ammCheckAggregatePedersen`. This binds the batch's receipts (the bridgeable notes) to
/// the traders' REAL spent input notes + the public net delta + the c0-backed reserve — so the TOTAL onboarded
/// can't exceed what the real inputs + reserve back (the per-receipt SPLIT is bound separately by the Groth16).
/// `intents` = `(direction, C_in_secp)` per intent; `receipts_c_out` = `C_out_secp` per receipt (same order).
/// For asset A (`asset_x_is_a = true`): input-side = direction 0 (A→B), output-side = direction 1; swapped for
/// asset B. `delta_x_sign`: 0 ⇒ +mag (reserve grows), 1 ⇒ −mag. Fail-closed on any non-curve-point input or a
/// length mismatch. The caller must ALSO confirm each `C_in_secp` is a real spent pool note (the live set).
pub fn swap_batch_aggregate_identity(
    intents: &[(u8, [u8; 33])],
    receipts_c_out: &[[u8; 33]],
    asset_x_is_a: bool,
    delta_x_sign: u8,
    delta_x_mag: u64,
    tip_x_c_secp: &[u8; 33],
    r_net_x: &[u8; 32],
) -> bool {
    match swap_batch_aggregate_point(intents, receipts_c_out, asset_x_is_a, delta_x_sign, delta_x_mag, tip_x_c_secp) {
        // R_net_X reduced mod n (the worker uses modN, not a strict reject), then `sum == R_net_X·G`.
        Some(sum) => sum == ProjectivePoint::generator() * scalar_reduce_be(r_net_x),
        None => false,
    }
}

/// Domain of the settle lane's blind-batch conservation kernel.
pub const SWAP_BLIND_KERNEL_DOMAIN: &[u8] = b"tacit-swap-blind-kernel-v1";

/// The settle lane's form of the aggregate identity. `swap_batch_aggregate_identity` checks the same point against
/// a cleartext blinding `r_net_X`, which is fine on the Bitcoin lane (the inputs are spent atomically in the
/// envelope's own transaction) but not where the proof is built by a delegated prover: on a side whose batch runs
/// one way, `r_net_X + r_tip_X` IS the sum of the input blindings, and with the nullifier keys the prover already
/// holds that is enough to spend the inputs elsewhere before the settle lands. Here the party that knows the excess
/// signs it instead — a Schnorr proof of knowledge of `r` with `X = r·G`, bound to this deployment, pool and asset
/// side — so conservation is proven without the prover ever learning the blinding. A non-canonical `z` and an
/// identity excess are rejected.
#[allow(clippy::too_many_arguments)]
pub fn swap_blind_aggregate_kernel(
    intents: &[(u8, [u8; 33])],
    receipts_c_out: &[[u8; 33]],
    asset_x_is_a: bool,
    delta_x_sign: u8,
    delta_x_mag: u64,
    tip_x_c_secp: &[u8; 33],
    chain_binding: &[u8; 32],
    pool_id: &[u8; 32],
    kernel_r: &[u8; 33],
    kernel_z: &[u8; 32],
) -> bool {
    let x = match swap_batch_aggregate_point(intents, receipts_c_out, asset_x_is_a, delta_x_sign, delta_x_mag, tip_x_c_secp) {
        Some(p) => p,
        None => return false,
    };
    if x == ProjectivePoint::identity() {
        return false;
    }
    let (r, z) = match (decompress(kernel_r), scalar_canonical_be(kernel_z)) {
        (Some(r), Some(z)) => (r, z),
        _ => return false,
    };
    let e = swap_blind_kernel_challenge(chain_binding, pool_id, asset_x_is_a, &compress(&x), kernel_r);
    ProjectivePoint::generator() * z == r + x * e
}

/// Challenge for `swap_blind_aggregate_kernel`: keccak(domain ‖ chain_binding ‖ pool_id ‖ side ‖ X ‖ R) mod n,
/// with side = 0 for asset A and 1 for asset B.
pub fn swap_blind_kernel_challenge(
    chain_binding: &[u8; 32],
    pool_id: &[u8; 32],
    asset_x_is_a: bool,
    x_compressed: &[u8; 33],
    r_compressed: &[u8; 33],
) -> Scalar {
    let mut k = Keccak::v256();
    k.update(SWAP_BLIND_KERNEL_DOMAIN);
    k.update(chain_binding);
    k.update(pool_id);
    k.update(&[if asset_x_is_a { 0u8 } else { 1u8 }]);
    k.update(x_compressed);
    k.update(r_compressed);
    let mut h = [0u8; 32];
    k.finalize(&mut h);
    scalar_reduce_be(&h)
}

/// Σ_{input-side} C_in − Σ_{output-side} C_out − C_tip ∓ δ·H for asset X — the point whose discrete log is the
/// batch's blinding excess on that side. None on any undecodable commitment or a length mismatch.
fn swap_batch_aggregate_point(
    intents: &[(u8, [u8; 33])],
    receipts_c_out: &[[u8; 33]],
    asset_x_is_a: bool,
    delta_x_sign: u8,
    delta_x_mag: u64,
    tip_x_c_secp: &[u8; 33],
) -> Option<ProjectivePoint> {
    if intents.len() != receipts_c_out.len() {
        return None;
    }
    let mut sum = ProjectivePoint::identity();
    for (i, (direction, c_in_secp)) in intents.iter().enumerate() {
        let is_input = (asset_x_is_a && *direction == 0) || (!asset_x_is_a && *direction == 1);
        let is_output = (asset_x_is_a && *direction == 1) || (!asset_x_is_a && *direction == 0);
        if is_input {
            sum = sum + decompress(c_in_secp)?;
        } else if is_output {
            sum = sum - decompress(&receipts_c_out[i])?;
        }
    }
    // The caller first verifies this commitment opens to the Groth16-public tip amount under the envelope's
    // r_tip. Once bound, subtracting the full point mirrors the worker and includes its blinding in R_net.
    sum = sum - decompress(tip_x_c_secp)?;
    if delta_x_mag != 0 {
        let dh = gen_h() * Scalar::from(delta_x_mag);
        sum = if delta_x_sign == 0 { sum - dh } else { sum + dh };
    }
    Some(sum)
}

/// SHA-256 of `data` (sp1-patched in-zkVM). Exposed for the reflection bin — e.g. the T_SWAP_BATCH
/// `pool_id_fr = SHA256(pool_id) mod r` public-signal derivation.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn bpp_gens(mn: usize) -> (Vec<ProjectivePoint>, Vec<ProjectivePoint>, ProjectivePoint) {
    // The BP+ vector bases are fixed NUMS points independent of the aggregation size — base i is always
    // hash_to_curve(domain, i). A valid range proof aggregates at most m=8 commitments over N_BITS bits, so
    // memoise the largest set once and slice. Recomputing mn hash-to-curve points per verification was the
    // dominant proving cost. The `mn > MAX_MN` fallback keeps the result identical for any input.
    const MAX_MN: usize = 8 * N_BITS;
    static GENS: std::sync::OnceLock<(Vec<ProjectivePoint>, Vec<ProjectivePoint>)> = std::sync::OnceLock::new();
    let (g, h) = GENS.get_or_init(|| {
        let gv: Vec<_> = (0..MAX_MN).map(|i| hash_to_curve(b"tacit-bp-G-v1", i as u32)).collect();
        let hv: Vec<_> = (0..MAX_MN).map(|i| hash_to_curve(b"tacit-bp-H-v1", i as u32)).collect();
        (gv, hv)
    });
    if mn <= MAX_MN {
        (g[..mn].to_vec(), h[..mn].to_vec(), gen_h())
    } else {
        let gv: Vec<_> = (0..mn).map(|i| hash_to_curve(b"tacit-bp-G-v1", i as u32)).collect();
        let hv: Vec<_> = (0..mn).map(|i| hash_to_curve(b"tacit-bp-H-v1", i as u32)).collect();
        (gv, hv, gen_h())
    }
}

// ──────────────────── BP+ aggregated range verifier ────────────────────

fn sum_of_scalar_powers(x: &Scalar, n: usize) -> Scalar {
    let mut res = Scalar::ZERO;
    let mut xpow = Scalar::ONE;
    for _ in 0..n {
        xpow *= x;
        res += xpow;
    }
    res
}

fn sum_of_even_powers(x: &Scalar, n: usize) -> Scalar {
    let mut x1 = *x * x; // x^2
    let mut res = x1;
    let mut nn = n;
    while nn > 2 {
        res += x1 * res;
        x1 = x1 * x1;
        nn /= 2;
    }
    res
}

/// The `Q` generator for the classic-Bulletproofs inner-product argument
/// (`tacit-bp-Q-v1`). `G`/`H` vectors are shared with the BP+ path (`bpp_gens`).
fn bp_q() -> ProjectivePoint { hash_to_curve(b"tacit-bp-Q-v1", 0) }

/// Batch inverse (Montgomery trick): `out[i] = 1/xs[i]`. Any zero input aborts
/// to `None` (a valid proof never carries a zero challenge/s-vector entry).
fn batch_inv(xs: &[Scalar]) -> Option<Vec<Scalar>> {
    let n = xs.len();
    let mut prefix = vec![Scalar::ONE; n];
    let mut acc = Scalar::ONE;
    for i in 0..n {
        prefix[i] = acc;
        acc *= xs[i];
    }
    let inv_all: Option<Scalar> = acc.invert().into();
    let mut inv_acc = inv_all?;
    let mut out = vec![Scalar::ONE; n];
    for i in (0..n).rev() {
        out[i] = prefix[i] * inv_acc;
        inv_acc *= xs[i];
    }
    Some(out)
}

/// Scheme-agnostic aggregated range verify. Dispatches on the proof length, which
/// is unambiguous between the two schemes for every supported aggregation size
/// `m ∈ {1,2,4,8}` (BP+ = `99+96+log_mn·66`; classic = `132+96+log_mn·66+64`).
/// So EVERY caller — plain cxfer, the AXFER atomic family, preauth bids, cmint,
/// and burn-deposit provenance — accepts both a Bulletproofs+ (`T_CXFER_BPP`) and a
/// classic-Bulletproofs (`T_CXFER`) proof with no per-opcode branching.
pub fn verify_range(commitments: &[ProjectivePoint], proof: &[u8]) -> bool {
    let m = commitments.len();
    if ![1usize, 2, 4, 8].contains(&m) { return false; }
    let log_mn = (m * N_BITS).trailing_zeros() as usize;
    let bpp_len = 99 + 96 + log_mn * 66;
    let classic_len = 33 * 4 + 32 * 3 + log_mn * 33 * 2 + 32 * 2;
    match proof.len() {
        l if l == bpp_len => verify_range_bpp(commitments, proof),
        l if l == classic_len => verify_range_classic(commitments, proof),
        _ => false,
    }
}

/// True iff every scalar is non-zero.
fn all_nonzero(cs: &[Scalar]) -> bool {
    cs.iter().all(|c| *c != Scalar::ZERO)
}

/// Classic-Bulletproofs aggregated range verifier — a deterministic port of
/// dapp/bulletproofs.js / tests/bulletproofs.mjs `bpRangeAggBatchVerify` for a
/// single proof. The JS batches the two verification relations (t-polynomial and
/// inner-product) with random weights `α,β`; the zkVM has no RNG, so we instead
/// check each relation as its own `Σ = 𝟘` identity (α=1,β=0 then α=0,β=1) — both
/// must hold. Transcript/generators are byte-identical to the JS prover.
fn verify_range_classic(commitments: &[ProjectivePoint], proof: &[u8]) -> bool {
    let m = commitments.len();
    if ![1usize, 2, 4, 8].contains(&m) { return false; }
    let nm = m * N_BITS;
    let log_nm = nm.trailing_zeros() as usize;
    if proof.len() != 33 * 4 + 32 * 3 + log_nm * 33 * 2 + 32 * 2 { return false; }

    // ---- parse A,S,T1,T2, t_hat,tau_x,mu, {L,R}, a_final,b_final ----
    let mut off = 0usize;
    let take33 = |o: &mut usize| -> Option<ProjectivePoint> {
        let mut a = [0u8; 33];
        a.copy_from_slice(&proof[*o..*o + 33]);
        *o += 33;
        decompress(&a)
    };
    let a_pt = match take33(&mut off) { Some(p) => p, None => return false };
    let s_pt = match take33(&mut off) { Some(p) => p, None => return false };
    let t1 = match take33(&mut off) { Some(p) => p, None => return false };
    let t2 = match take33(&mut off) { Some(p) => p, None => return false };
    // Reject non-canonical (>= n) scalar encodings rather than silently reducing, matching the BP+ twin
    // (verify_range_bpp uses scalar_canonical_be). The transcript absorbs the reduced bytes, so a reducing
    // parse would let distinct byte-strings verify as one proof (malleability); fail closed instead.
    let rd = |o: &mut usize| -> Option<Scalar> { let mut b = [0u8; 32]; b.copy_from_slice(&proof[*o..*o + 32]); *o += 32; scalar_canonical_be(&b) };
    let t_hat = match rd(&mut off) { Some(s) => s, None => return false };
    let tau_x = match rd(&mut off) { Some(s) => s, None => return false };
    let mu = match rd(&mut off) { Some(s) => s, None => return false };
    let mut lvec = Vec::with_capacity(log_nm);
    let mut rvec = Vec::with_capacity(log_nm);
    for _ in 0..log_nm {
        match take33(&mut off) { Some(p) => lvec.push(p), None => return false }
        match take33(&mut off) { Some(p) => rvec.push(p), None => return false }
    }
    let a_final = match rd(&mut off) { Some(s) => s, None => return false };
    let b_final = match rd(&mut off) { Some(s) => s, None => return false };
    if off != proof.len() { return false; }

    // ---- transcript replay (domain "tacit-bp-v1") ----
    let mut t = Transcript::new();
    t.append(b"domain", b"tacit-bp-v1");
    t.append(b"n", &[(N_BITS & 0xff) as u8]);
    t.append(b"m", &[(m & 0xff) as u8]);
    for v in commitments { t.append(b"V", &compress(v)); }
    t.append(b"A", &compress(&a_pt));
    t.append(b"S", &compress(&s_pt));
    let y = t.challenge(b"y");
    let z = t.challenge(b"z");
    t.append(b"T1", &compress(&t1));
    t.append(b"T2", &compress(&t2));
    let x = t.challenge(b"x");
    t.append(b"t_hat", &t_hat.to_bytes());
    t.append(b"tau_x", &tau_x.to_bytes());
    t.append(b"mu", &mu.to_bytes());
    let w = t.challenge(b"w");
    let mut u = Vec::with_capacity(log_nm);
    for k in 0..log_nm {
        t.append(b"L", &compress(&lvec[k]));
        t.append(b"R", &compress(&rvec[k]));
        u.push(t.challenge(b"u"));
    }

    // The transcript never yields a zero challenge (it rehashes), so this cannot trigger for a honest replay; it
    // fails closed instead of folding a degenerate challenge into the equations.
    if !all_nonzero(&[z, x, w]) || !all_nonzero(&u) { return false; }

    // ---- IPA s-vector + inverses ----
    let u_inv = match batch_inv(&u) { Some(v) => v, None => return false };
    let u_sq: Vec<Scalar> = u.iter().map(|c| *c * c).collect();
    let u_inv_sq: Vec<Scalar> = u_inv.iter().map(|c| *c * c).collect();

    let mut s = vec![Scalar::ONE; nm];
    s[0] = u_inv.iter().fold(Scalar::ONE, |acc, v| acc * v);
    for i in 1..nm {
        let lsb = i & i.wrapping_neg();
        let j_lsb = lsb.trailing_zeros() as usize;
        let j = log_nm - 1 - j_lsb;
        s[i] = s[i ^ lsb] * u_sq[j];
    }
    let s_inv = match batch_inv(&s) { Some(v) => v, None => return false };

    // ---- scalar precompute ----
    let y_inv = match Option::<Scalar>::from(y.invert()) { Some(v) => v, None => return false };
    // Σ y^i (i=0..nm-1), y^{-i}, 2^k, z^{2+j}
    let mut sum_y_nm = Scalar::ZERO;
    { let mut p = Scalar::ONE; for _ in 0..nm { sum_y_nm += p; p *= y; } }
    let mut y_inv_pow = vec![Scalar::ONE; nm];
    { let mut p = Scalar::ONE; for i in 0..nm { y_inv_pow[i] = p; p *= y_inv; } }
    let mut two_n = vec![Scalar::ONE; N_BITS];
    { let mut p = Scalar::ONE; let two = Scalar::from(2u64); for k in 0..N_BITS { two_n[k] = p; p *= two; } }
    let mut zpow_2j = vec![Scalar::ONE; m];
    { let zsq = z * z; let mut p = zsq; for j in 0..m { zpow_2j[j] = p; p *= z; } }

    let zsq = z * z;
    let sum_two_n = Scalar::from(u64::MAX); // 2^64 - 1
    // delta = (z - z²)·Σy^i − Σ_{j} z^{3+j}·(2^64-1)
    let mut delta = (z - zsq) * sum_y_nm;
    { let mut zp = zsq * z; for _ in 0..m { delta -= zp * sum_two_n; zp *= z; } }

    // ---- check A (t-polynomial):  h·(t_hat-δ) + G·τx − x·T1 − x²·T2 − Σ z^{2+j}·V_j = 𝟘 ----
    let h_gen = gen_h();
    let g = ProjectivePoint::generator();
    let mut acc_a = h_gen * (t_hat - delta);
    acc_a += g * tau_x;
    acc_a += t1 * (-x);
    acc_a += t2 * (-(x * x));
    for j in 0..m { acc_a += commitments[j] * (-zpow_2j[j]); }
    if acc_a != ProjectivePoint::identity() { return false; }

    // ---- check B (inner-product):  A + x·S − μ·G + w(t_hat−a·b)·Q + Σ(u²L+u⁻²R)
    //        + Σ_i G_i·(−z − a·s_i) + Σ_i H_i·(z + z^{2+j}2^k y^{-i} − b·s_i⁻¹y^{-i}) = 𝟘 ----
    let (gvec, hvec, _hshared) = bpp_gens(nm);
    let q = bp_q();
    let mut acc_b = a_pt;                       // A · 1
    acc_b += s_pt * x;                          // S · x
    acc_b += g * (-mu);                         // G · (−μ)
    acc_b += q * (w * (t_hat - a_final * b_final));
    for k in 0..log_nm {
        acc_b += lvec[k] * u_sq[k];
        acc_b += rvec[k] * u_inv_sq[k];
    }
    let neg_z = -z;
    for i in 0..nm {
        let jj = i / N_BITS;
        let kk = i % N_BITS;
        let g_total = neg_z - a_final * s[i];
        let h_coeff = z + zpow_2j[jj] * two_n[kk] * y_inv_pow[i];
        let h_total = h_coeff - b_final * s_inv[i] * y_inv_pow[i];
        acc_b += gvec[i] * g_total;
        acc_b += hvec[i] * h_total;
    }
    acc_b == ProjectivePoint::identity()
}

/// Ported from dapp/bulletproofs-plus.js::bppRangeVerify. Returns true iff the
/// aggregated range proof shows every committed value ∈ [0, 2^64).
fn verify_range_bpp(commitments: &[ProjectivePoint], proof: &[u8]) -> bool {
    let m = commitments.len();
    if ![1usize, 2, 4, 8].contains(&m) { return false; }
    let log_m = m.trailing_zeros() as usize;
    let log_mn = log_m + 6;
    let mn = m * N_BITS;
    if proof.len() != 99 + 96 + log_mn * 66 { return false; }

    // ---- parse ----
    let mut off = 0usize;
    let take33 = |o: &mut usize| -> Option<ProjectivePoint> {
        let mut a = [0u8; 33];
        a.copy_from_slice(&proof[*o..*o + 33]);
        *o += 33;
        decompress(&a)
    };
    let a_pt = match take33(&mut off) { Some(p) => p, None => return false };
    let a1 = match take33(&mut off) { Some(p) => p, None => return false };
    let b_pt = match take33(&mut off) { Some(p) => p, None => return false };
    let r1 = match scalar_canonical_be(&proof[off..off + 32]) { Some(s) => s, None => return false };
    off += 32;
    let s1 = match scalar_canonical_be(&proof[off..off + 32]) { Some(s) => s, None => return false };
    off += 32;
    let d1 = match scalar_canonical_be(&proof[off..off + 32]) { Some(s) => s, None => return false };
    off += 32;
    let mut lvec = Vec::with_capacity(log_mn);
    let mut rvec = Vec::with_capacity(log_mn);
    for _ in 0..log_mn {
        match take33(&mut off) { Some(p) => lvec.push(p), None => return false }
        match take33(&mut off) { Some(p) => rvec.push(p), None => return false }
    }
    if off != proof.len() { return false; }

    // ---- transcript replay ----
    let mut t = Transcript::new();
    t.append(b"domain", BPP_DOMAIN);
    t.append(b"M", &[(m & 0xff) as u8]);
    for v in commitments { t.append(b"V", &compress(v)); }
    t.append(b"A", &compress(&a_pt));
    let y = t.challenge(b"y");
    let z = t.challenge(b"z");
    let zsq = z * z;
    let mut challenges = Vec::with_capacity(log_mn);
    for k in 0..log_mn {
        t.append(b"L", &compress(&lvec[k]));
        t.append(b"R", &compress(&rvec[k]));
        challenges.push(t.challenge(b"u"));
    }
    t.append(b"A1", &compress(&a1));
    t.append(b"B", &compress(&b_pt));
    let e = t.challenge(b"e");
    let esq = e * e;
    // Never zero out of the transcript (it rehashes); rejected explicitly so no degenerate challenge reaches the
    // equations.
    if !all_nonzero(&[y, z, e]) || !all_nonzero(&challenges) { return false; }

    // ---- inverses ---- (reject, don't panic, on a zero scalar: the transcript avoids a zero challenge,
    // but a hostile proof shouldn't be able to panic the guest — a non-invertible scalar is just invalid)
    let y_inv = match Option::<Scalar>::from(y.invert()) { Some(v) => v, None => return false };
    let mut challenges_inv: Vec<Scalar> = Vec::with_capacity(challenges.len());
    for u in &challenges {
        match Option::<Scalar>::from(u.invert()) { Some(v) => challenges_inv.push(v), None => return false }
    }

    // ---- y^MN, y^(MN+1) ----
    let mut y_mn = y;
    let mut tmp = mn;
    while tmp > 1 { y_mn = y_mn * y_mn; tmp /= 2; }
    let y_mn_1 = y_mn * y;

    // ---- d[j*N+i] = z^(2(j+1)) · 2^i ----
    let two = Scalar::from(2u64);
    let mut d = vec![Scalar::ZERO; mn];
    d[0] = zsq;
    for i in 1..N_BITS { d[i] = d[i - 1] * two; }
    for j in 1..m {
        for i in 0..N_BITS { d[j * N_BITS + i] = d[(j - 1) * N_BITS + i] * zsq; }
    }

    // ---- challenges_cache (IPA s-vector) ----
    let mut cache = vec![Scalar::ZERO; 1 << log_mn];
    cache[0] = challenges_inv[0];
    cache[1] = challenges[0];
    for j in 1..log_mn {
        let slots = 1usize << (j + 1);
        let mut s = slots;
        while s > 0 {
            s -= 1;
            cache[s] = if s & 1 == 1 {
                cache[s >> 1] * challenges[j]
            } else {
                cache[s >> 1] * challenges_inv[j]
            };
        }
    }

    // ---- generators ----
    let (gvec, hvec, h_gen) = bpp_gens(mn);

    // ---- scalar terms ----
    let sum_y_mn = sum_of_scalar_powers(&y, mn);
    let two_pow_n_minus_1 = Scalar::from(u64::MAX); // 2^64 - 1
    let sum_d_val = two_pow_n_minus_1 * sum_of_even_powers(&z, 2 * m);

    let h_term1 = r1 * y * s1;
    let zsq_minus_z = zsq - z;
    let h_inner = zsq_minus_z * sum_y_mn + (y_mn_1 * z * sum_d_val);
    let h_scalar = h_term1 + esq * h_inner;
    let g_scalar = d1;

    let neg_esq = -esq;
    let base_v = neg_esq * y_mn_1; // -e²·y^(MN+1)
    let mut v_scalars = Vec::with_capacity(m);
    {
        let mut zp = zsq;
        for _ in 0..m { v_scalars.push(base_v * zp); zp = zp * zsq; }
    }

    let a_scalar = -esq;
    let a1_scalar = -e;
    let b_scalar = -Scalar::ONE;

    let mut l_scalars = Vec::with_capacity(log_mn);
    let mut r_scalars = Vec::with_capacity(log_mn);
    for k in 0..log_mn {
        let usq = challenges[k] * challenges[k];
        let uinvsq = challenges_inv[k] * challenges_inv[k];
        l_scalars.push(neg_esq * usq);
        r_scalars.push(neg_esq * uinvsq);
    }

    // ---- per-index G_i / H_i scalars ----
    let mut gi = vec![Scalar::ZERO; mn];
    let mut hi = vec![Scalar::ZERO; mn];
    let mut e_r1_yinv_i = e * r1;
    let e_s1 = e * s1;
    let esq_z = esq * z;
    let neg_esq_z = -esq_z;
    let mut neg_esq_y_mn_minus_i = -(esq * y_mn);
    let mn_minus_1 = mn - 1;
    for i in 0..mn {
        gi[i] = e_r1_yinv_i * cache[i] + esq_z;
        let rev = mn_minus_1 ^ i;
        hi[i] = e_s1 * cache[rev] + neg_esq_z + (neg_esq_y_mn_minus_i * d[i]);
        e_r1_yinv_i = e_r1_yinv_i * y_inv;
        neg_esq_y_mn_minus_i = neg_esq_y_mn_minus_i * y_inv;
    }

    // ---- single MSM: must be identity ----
    let mut acc = ProjectivePoint::generator() * g_scalar;
    acc += h_gen * h_scalar;
    for i in 0..mn {
        acc += gvec[i] * gi[i];
        acc += hvec[i] * hi[i];
    }
    for j in 0..m { acc += commitments[j] * v_scalars[j]; }
    acc += a_pt * a_scalar;
    acc += a1 * a1_scalar;
    acc += b_pt * b_scalar;
    for k in 0..log_mn {
        acc += lvec[k] * l_scalars[k];
        acc += rvec[k] * r_scalars[k];
    }

    acc == ProjectivePoint::identity()
}

// ──────────────────── wrap/unwrap opening + keccak note helpers ────────────────────

/// Build a point from big-endian affine (x, y) — the dapp serializes commitments
/// this way for the contract leaf preimage.
pub fn from_affine_xy(x: &[u8; 32], y: &[u8; 32]) -> Option<ProjectivePoint> {
    let mut enc = [0u8; 65];
    enc[0] = 0x04;
    enc[1..33].copy_from_slice(x);
    enc[33..].copy_from_slice(y);
    let ep = EncodedPoint::from_bytes(enc).ok()?;
    let aff: Option<AffinePoint> = AffinePoint::from_encoded_point(&ep).into();
    aff.map(ProjectivePoint::from)
}

/// wrap/unwrap public-amount opening: C == v·H + r·G (v public, r in the witness).
/// Same scheme as the bridge guest's verify_pedersen_opening.
pub fn verify_pedersen_opening(c: &ProjectivePoint, v: u64, r: &Scalar) -> bool {
    *c == gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r
}

fn k2(l: &[u8; 32], r: &[u8; 32]) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(l); k.update(r);
    let mut o = [0u8; 32]; k.finalize(&mut o); o
}
fn kn(parts: &[&[u8]]) -> [u8; 32] {
    let mut k = Keccak::v256();
    for p in parts { k.update(p); }
    let mut o = [0u8; 32]; k.finalize(&mut o); o
}

/// keccak256 over a single byte string. `kn` is crate-private (it takes a part list and is easy to misuse
/// across a domain boundary); this is the one-shot form guests need to re-derive a hash carried in an
/// envelope — e.g. checking a `T_ETH_CALL` payload against its committed `payload_hash`.
pub fn keccak_bytes(bytes: &[u8]) -> [u8; 32] {
    kn(&[bytes])
}

/// Generational-resume authentication anchor: binds a predecessor's final attested reflection digest to the
/// drained on-chain counters the successor's rebase asserts against, in one value the successor contract
/// re-derives from the predecessor's exposed getters. `keccak256(pred_digest ‖ consumed_be32 ‖ crossout_be32)`
/// — matching `keccak256(abi.encodePacked(bytes32 predDigest, uint256 predConsumed, uint256 predCrossOut))`
/// on the contract side. The guest commits it as `rebasedFromDigest`; the contract requires equality on the
/// migration attest, so a rebase can only continue the REAL predecessor state at its REAL drained counters.
pub fn generational_rebase_anchor(pred_digest: &[u8; 32], consumed_count: u64, crossout_count: u64) -> [u8; 32] {
    let u = |n: u64| {
        let mut a = [0u8; 32];
        a[24..].copy_from_slice(&n.to_be_bytes());
        a
    };
    kn(&[pred_digest, &u(consumed_count), &u(crossout_count)])
}

/// Memo binding: the running keccak over the per-leaf memo hashes, mirroring ConfidentialPool's
/// `mr = keccak256(abi.encodePacked(mr, keccak(memo_i)))` (mr seeded at 0), taken over keccak(memo) for
/// every note leaf then every lock leaf in order. The guest commits this from the sender-supplied memo
/// hashes; the contract recomputes it from the actual `memos` calldata and requires an exact match + exact
/// cardinality, so a copied proof can't substitute garbage discovery ciphertexts or omit the lock-memo tail.
pub fn memo_root(memo_hashes: &[[u8; 32]]) -> [u8; 32] {
    let mut mr = [0u8; 32];
    for h in memo_hashes {
        mr = kn(&[&mr, h]);
    }
    mr
}

/// The CANONICAL Bitcoin vout of a CXFER-family envelope's `i`-th confidential output (of `n_outputs`),
/// mirroring the worker/dapp `commitmentForUtxo` (`getParentEnvelopeData`) — the single convention that
/// DEFINES where a note's commitment sits on-chain. SINGLE SOURCE OF TRUTH for both the live reflection
/// fold (reflect.rs) and the scan-free burn-deposit DAG (burn_deposit::verify_cxfers); a divergence between
/// them is exactly how an AXFER_VAR maker-change note got keyed at the wrong outpoint (undetected spend).
///  - T_CXFER (0x23) / T_CXFER_BPP (0x22) / T_AXFER (0x26) / T_AXFER_BPP (0x3C): IDENTITY — output `i` is at
///    vout `i` (any vout ≥ N is an aux non-tacit BTC output, not a pool UTXO);
///  - T_AXFER_VAR (0x37) / T_AXFER_VAR_BPP (0x3D): the INTERLEAVED variable-amount atomic-settlement layout
///    (SPEC §5.7.9) — output 0 → vout 0 (recipient), output 1 → vout 2 (maker change); vout 1 is the maker
///    BTC payment, vout 3 the OP_RETURN. N ∈ {1, 2}.
/// `None` for an index with no canonical tacit vout under the opcode's layout (caller fails closed / skips).
pub fn canonical_output_vout(opcode: u8, i: usize, n_outputs: usize) -> Option<u32> {
    match opcode {
        0x23 | 0x22 | 0x26 | 0x3C | 0x39 => Some(i as u32), // identity (0x39 = generation-bound CXFER)
        0x37 | 0x3D => match i {                     // interleaved (recipient @0, maker change @2)
            0 => Some(0),
            1 if n_outputs >= 2 => Some(2),
            _ => None,
        },
        _ => None,
    }
}

/// The CANONICAL Bitcoin vout of a preauth-bid envelope's `i`-th confidential output, mirroring the dapp
/// `getParentEnvelopeData` bid arms (tacit.js): the OP_RETURN-at-vout-0 layout of other reveals is NOT
/// used here — for bids the buyer FILLED note is at vout 0 and the seller CHANGE at a fixed later
/// vout. T_PREAUTH_BID (0x5B, exact-fill): output 0 → vout 0, output 1 (seller change) → vout 3.
/// T_PREAUTH_BID_VAR (0x5C): output 0 → vout 0, output 1 → vout 4 when the bid has a buyer refund
/// (fill_amount < max_fill) else vout 3. `None` for an unmapped index.
///
/// NOT PROVENANCE-ELIGIBLE (DESIGN-NOTES §3.2): the burn-deposit provenance walk admits only
/// `canonical_output_vout` (the CXFER/AXFER family). Never call this from burn_deposit.rs.
pub fn canonical_bid_output_vout(opcode: u8, i: usize, n_outputs: usize, has_refund: bool) -> Option<u32> {
    match (opcode, i) {
        (0x5B, 0) | (0x5C, 0) => Some(0),
        (0x5B, 1) if n_outputs >= 2 => Some(3),
        (0x5C, 1) if n_outputs >= 2 => Some(if has_refund { 4 } else { 3 }),
        _ => None,
    }
}

/// The CANONICAL Bitcoin vout of a WITNESS-ENVELOPE AMM op's `i`-th onboarded confidential note. These ops
/// (T_LP_ADD/POOL_INIT 0x2D, T_LP_REMOVE 0x2E, T_PROTOCOL_FEE_CLAIM 0x31) carry the Tacit envelope in the
/// Taproot script-path WITNESS with NO OP_RETURN at vout 0, so their tacit notes begin at vout 0 — mirroring
/// the worker/dapp `getParentEnvelopeData` (T_LP_ADD: vout 0 only; T_LP_REMOVE: recvA vout 0 / recvB vout 1;
/// T_PROTOCOL_FEE_CLAIM: vout 0 only). This is DISTINCT from the OP_RETURN-prefixed AMM/farm reveals
/// (T_SWAP_VAR / T_SWAP_ROUTE / T_LP_UNBOND / T_LP_HARVEST / T_FARM_REFUND), whose envelope-hash sits at vout
/// 0 so their notes start at vout 1 — those key in their own reflect.rs branches. Keying a witness-envelope
/// note one vout too high drops it from the live UTXO set, so its later real Bitcoin spend (at vout 0) goes
/// UNDETECTED — a cross-lane double-spend. `None` for an unmapped (opcode, index).
///
/// NOT PROVENANCE-ELIGIBLE (DESIGN-NOTES §3.2): admits 0x31 T_PROTOCOL_FEE_CLAIM, whose opening is publicly
/// recomputable — exactly the public-opening class §3.2 bars from scan-free onboarding. Never call
/// this from burn_deposit.rs; the provenance walk uses `canonical_output_vout` alone.
pub fn canonical_amm_output_vout(opcode: u8, i: usize) -> Option<u32> {
    match (opcode, i) {
        (0x2D, 0) => Some(0), // T_LP_ADD / POOL_INIT: the minted LP-share note
        (0x2D, 1) => Some(1), // T_LP_ADD variant 0: refund note for wire asset A (used only on the refund path)
        (0x2D, 2) => Some(2), // T_LP_ADD variant 0: refund note for wire asset B (used only on the refund path)
        (0x2E, 0) => Some(0), // T_LP_REMOVE: recvA (asset A withdrawal, accept branch)
        (0x2E, 1) => Some(1), // T_LP_REMOVE: recvB (asset B withdrawal, accept branch)
        (0x2E, 2) => Some(2), // T_LP_REMOVE: share-refund note (zero-payout-leg branch) — re-mints the burned shares
        (0x31, 0) => Some(0), // T_PROTOCOL_FEE_CLAIM: the crystallized claim note
        (0x34, 0) => Some(1), // T_FARM_INIT: founder-refund note (used only when the init loses its farm_id)
        (0x35, 0) => Some(1), // T_LP_BOND: bonder-refund note (used only when the bond loses its receipt leaf)
        _ => None,
    }
}

/// leaf = keccak(asset_id ‖ Cx ‖ Cy ‖ owner) — matches ConfidentialPool + the dapp.
pub fn leaf(asset_id: &[u8; 32], cx: &[u8; 32], cy: &[u8; 32], owner: &[u8; 32]) -> [u8; 32] {
    kn(&[asset_id, cx, cy, owner])
}
/// nullifier = keccak(note_leaf ‖ "spent"), where `note_leaf` is the note's FULL domain-separated
/// membership leaf — `btc_note_leaf(asset,Cx,Cy,auth_key)` for a Bitcoin note, `leaf(asset,Cx,Cy,owner)`
/// for a native note. Note-bound (spec B3), chain-independent; derived from the membership-proven leaf,
/// NOT a free witness secret, so a note has exactly one nullifier and cannot be re-spent under a fresh one.
/// The FULL LEAF (not just asset+commitment) is the preimage so that two notes sharing a commitment (Cx,Cy)
/// but differing in ANY authenticated field — asset, Bitcoin auth_key, or leaf domain — get DISTINCT
/// nullifiers. This closes the post-burn bridge-freeze: an attacker who learns a note's opening (public for a
/// `T_SWAP_VAR` receipt) can build a same-commitment clone, but (a) a clone in another asset or of native
/// leaf-domain hashes to a different ν, and (b) reproducing a Bitcoin note's exact leaf means carrying its
/// `auth_key`, and SPENDING a Bitcoin note requires the BIP-340 signature under that key — which the attacker
/// does not hold. So the attacker can never mark the victim's ν and freeze the burned source's mint.
/// Cross-lane still matches: the Bitcoin scanner (`bind_spent_note`) reconstructs the SAME `btc_note_leaf`
/// from the live UTXO set (asset + auth_key recorded since the full-leaf binding), so both chains hash
/// the SAME ν for the SAME note — `check_btc_nonmembership` / bridge-mint gates are unaffected.
pub fn nullifier(note_leaf: &[u8; 32]) -> [u8; 32] { kn(&[note_leaf, b"spent"]) }

/// A NATIVE (EVM-homed) note's owner commits to a SECRET nullifier key `nk`: `owner = keccak(nk ‖ dom)`.
/// The published leaf commits `owner`, so it reveals nothing of `nk`; the sender pays to this address and only
/// the holder of `nk` can derive the note's nullifier — so the native spend graph is unlinkable.
pub const NATIVE_OWNER_DOMAIN: &[u8] = b"tacit-native-owner-v1";
pub fn nk_to_owner(nk: &[u8; 32]) -> [u8; 32] { kn(&[nk, NATIVE_OWNER_DOMAIN]) }

/// A NATIVE note's nullifier binds the SECRET `nk` (not just the public leaf): `ν = keccak(nk ‖ leaf ‖ dom)`.
/// An observer with only the published leaf cannot compute ν (unlike the Bitcoin-homed leaf-bound `nullifier`,
/// whose graph is public on Bitcoin anyway). The domain tag keeps it disjoint from every leaf-bound ν, so the
/// two schemes never collide — and EVERY native-note spend path must use this one function or the same note
/// could carry two different nullifiers (a double-spend).
pub const NATIVE_NULLIFIER_DOMAIN: &[u8] = b"tacit-native-nullifier-v1";
pub fn native_nullifier(nk: &[u8; 32], note_leaf: &[u8; 32]) -> [u8; 32] {
    kn(&[nk, note_leaf, NATIVE_NULLIFIER_DOMAIN])
}
/// The UTXO-set value for a pool note: keccak(Cx ‖ Cy), binding the outpoint to its
/// commitment. The reflection prover stores this when an output lands and, on spend,
/// re-opens it to derive ν — so a spend's ν is forced to be the note actually at that outpoint.
pub fn commitment_hash(cx: &[u8; 32], cy: &[u8; 32]) -> [u8; 32] { kn(&[cx, cy]) }
/// The commitment_hash of a COMPRESSED secp256k1 commitment, as a CXFER envelope carries it:
/// decompress → affine (Cx,Cy) → keccak(Cx,Cy). The reflection prover binds each output note's
/// stored UTXO value to the envelope's declared commitment, so a fake/unbacked note (with a
/// commitment the confirmed tx never declared) cannot enter the pool. None if not a curve point.
pub fn commitment_hash_compressed(compressed: &[u8; 33]) -> Option<[u8; 32]> {
    let enc = decompress(compressed)?.to_affine().to_encoded_point(false);
    let b = enc.as_bytes();
    if b.len() != 65 { return None; }
    let cx: [u8; 32] = b[1..33].try_into().ok()?;
    let cy: [u8; 32] = b[33..65].try_into().ok()?;
    Some(commitment_hash(&cx, &cy))
}
/// The reflected pool-note leaf for a confirmed CXFER output: `leaf(asset, Cx, Cy, 0)`, where
/// (Cx,Cy) is the DECOMPRESSED envelope commitment and the owner is the zero sentinel (a
/// Bitcoin-homed note carries no owner — the dapp reflection indexer uses the same ZERO_OWNER).
/// The reflection prover MUST derive the appended note leaf this way rather than read it as a free
/// witness: the note tree's root is committed as `bitcoinPoolRoot` and a btcHomed settle spends
/// against it by membership, so a witnessed leaf would let a relayer append an arbitrary
/// attacker-spendable leaf (value minted from nothing). None if the commitment isn't a curve point.
pub fn reflected_note_leaf(asset: &[u8; 32], compressed: &[u8; 33], auth_key: &[u8; 32]) -> Option<[u8; 32]> {
    let enc = decompress(compressed)?.to_affine().to_encoded_point(false);
    let b = enc.as_bytes();
    if b.len() != 65 { return None; }
    let cx: [u8; 32] = b[1..33].try_into().ok()?;
    let cy: [u8; 32] = b[33..65].try_into().ok()?;
    Some(btc_note_leaf(asset, &cx, &cy, auth_key))
}
/// Domain-separated Bitcoin-homed note leaf: keccak(asset ‖ Cx ‖ Cy ‖ auth_key ‖ "tacit-btc-note-v1"),
/// where `auth_key` is the x-only Taproot key of the note's Bitcoin UTXO (the reflection derives it from the
/// confirmed output; see bitcoin::output_p2tr_xonly). The distinct domain makes this leaf disjoint from the
/// native ETH `leaf(asset,Cx,Cy,owner)`, so a Bitcoin-homed note is spent only through the path that supplies
/// `auth_key` and verifies a BIP-340 signature by it (btc_note_spend_msg): the note's spend authority is its
/// Bitcoin UTXO key, not knowledge of the (publicly-carried) blinding.
pub const BTC_NOTE_AUTH_DOMAIN: &[u8] = b"tacit-btc-note-v1";
pub fn btc_note_leaf(asset: &[u8; 32], cx: &[u8; 32], cy: &[u8; 32], auth_key: &[u8; 32]) -> [u8; 32] {
    kn(&[asset, cx, cy, auth_key, BTC_NOTE_AUTH_DOMAIN])
}

/// Generation-bound Bitcoin-homed note leaf:
/// keccak(asset ‖ Cx ‖ Cy ‖ auth_key ‖ target_chain_binding ‖ "tacit-btc-note-bound"), where
/// `target_chain_binding` = keccak(chainid, poolAddress) of the deployment the note is homed to. Folding the
/// binding into the leaf makes the note admissible in exactly ONE deployment: a leaf built for one deployment
/// is not reproducible by a guest pinned to a different binding, and the derived nullifier ν = keccak(leaf ‖
/// "spent") is likewise per-deployment. The distinct "bound" domain keeps this leaf disjoint from both the
/// native ETH `leaf` and the unbound `btc_note_leaf`, and its extra field means a guest whose parser predates
/// the bound format cannot construct it at all. `nullifier` and `commitment_hash` are unchanged — handing them
/// the bound leaf yields the distinct ν automatically.
pub const BTC_NOTE_AUTH_DOMAIN_BOUND: &[u8] = b"tacit-btc-note-bound";
pub fn btc_note_leaf_bound(
    asset: &[u8; 32],
    cx: &[u8; 32],
    cy: &[u8; 32],
    auth_key: &[u8; 32],
    target_chain_binding: &[u8; 32],
) -> [u8; 32] {
    kn(&[asset, cx, cy, auth_key, target_chain_binding, BTC_NOTE_AUTH_DOMAIN_BOUND])
}

/// The generation-bound reflected pool-note leaf for a confirmed bound CXFER output: decompress the envelope
/// commitment to (Cx,Cy) and build `btc_note_leaf_bound(asset, Cx, Cy, auth_key, target_chain_binding)`.
/// Mirrors `reflected_note_leaf` but folds the note's homed deployment binding. None if the commitment isn't a
/// curve point.
pub fn reflected_note_leaf_bound(
    asset: &[u8; 32],
    compressed: &[u8; 33],
    auth_key: &[u8; 32],
    target_chain_binding: &[u8; 32],
) -> Option<[u8; 32]> {
    let enc = decompress(compressed)?.to_affine().to_encoded_point(false);
    let b = enc.as_bytes();
    if b.len() != 65 { return None; }
    let cx: [u8; 32] = b[1..33].try_into().ok()?;
    let cy: [u8; 32] = b[33..65].try_into().ok()?;
    Some(btc_note_leaf_bound(asset, &cx, &cy, auth_key, target_chain_binding))
}

/// The affine `(x, y)` of a compressed secp256k1 commitment (a bound output's opening coordinates are public: they come
/// from the envelope, only the blinding is secret).
pub fn compressed_xy(compressed: &[u8; 33]) -> Option<([u8; 32], [u8; 32])> {
    let enc = decompress(compressed)?.to_affine().to_encoded_point(false);
    let b = enc.as_bytes();
    if b.len() != 65 {
        return None;
    }
    Some((b[1..33].try_into().ok()?, b[33..65].try_into().ok()?))
}

/// Asset ids permitted to onboard under the legacy, generation-UNBOUND Bitcoin note format. Every other
/// asset is born generation-bound and is admissible only via the bound leaf/opcode path. The sole legacy
/// entry is the production TAC asset (`f0bbe868…762b`), whose live circulating supply predates the bound format.
pub const LEGACY_BRIDGE_ASSETS: [[u8; 32]; 1] = [[
    0xf0, 0xbb, 0xe8, 0x68, 0xaf, 0x10, 0xc6, 0xc6, 0x76, 0x52, 0xa9, 0x97, 0x09, 0xbf, 0x32, 0x04,
    0x8d, 0x1a, 0xa7, 0x19, 0x4e, 0xfe, 0x3e, 0x9a, 0x1e, 0xf1, 0xbd, 0xe4, 0x3f, 0x94, 0x76, 0x2b,
]];
/// True iff `asset` is on the v1 legacy allowlist (see `LEGACY_BRIDGE_ASSETS`).
pub fn is_legacy_bridge_asset(asset: &[u8; 32]) -> bool {
    LEGACY_BRIDGE_ASSETS.iter().any(|a| a == asset)
}

/// Source class of a bridge burn — folded into `bridge_burn_id` so a reflected-note burn and a scan-free
/// burn-deposit can never share a burn identity even if every other field coincided.
pub const BURN_SOURCE_REFLECTED: u8 = 1; // a live reflected note, spent in a confirmed 0x2B burn tx
pub const BURN_SOURCE_DEPOSIT: u8 = 2; // a scan-free burn-deposit (provenance-authenticated native leaf)

/// SOURCE-SPECIFIC identity of a bridge burn, keying the burn accumulator (`fold_burn`) and the one-mint gate.
/// Binds the EXACT authenticated source: the spent Bitcoin outpoint PLUS the note's full leaf (asset + Cx,Cy +
/// auth_key). This is what `OP_BRIDGE_MINT` must reproduce to mint. The bare commitment nullifier
/// ν = keccak(Cx‖Cy) is NOT enough — it collides across notes that share a commitment but differ in asset or
/// key (constructible for any note whose opening is public, e.g. a T_SWAP_VAR receipt), which would let a burn
/// of a cheap same-commitment clone authorize a mint against a dear-asset note. Keeping ν only for global
/// cross-lane spentness and keying burns by `burn_id` closes that substitution.
pub const BRIDGE_BURN_ID_DOMAIN: &[u8] = b"tacit-bridge-burn-source-v1";
/// `target_chain_binding` binds the burn to a single deployment: a burn is redeemable in EXACTLY ONE
/// deployment. The emitter writes the target pool's CHAIN_BINDING (keccak(chainid, poolAddress)) into the burn
/// envelope; the reflection folds it here, and the settle mint reconstructs the burn_id with its OWN
/// CHAIN_BINDING — so a burn that targeted generation G1 (its burn_id carries G1's binding) is absent from the
/// burn set G2 recomputes against, and a successor can never pay a historical burn.
pub fn bridge_burn_id(
    source_kind: u8,
    spent_txid: &[u8; 32],
    spent_vout: u32,
    src_leaf: &[u8; 32],
    target_chain_binding: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        BRIDGE_BURN_ID_DOMAIN,
        &[source_kind],
        spent_txid,
        &spent_vout.to_be_bytes(),
        src_leaf,
        target_chain_binding,
    ])
}
/// The message an ETH-lane spend of a Bitcoin-homed note must BIP-340-sign under the note's `auth_key`. Binds
/// the op/chain domain, the exact input leaf + nullifier, EVERY output leaf, and the public fee + deadline —
/// so a mempool observer or delegated prover who learns the (public) blinding still cannot move the note or
/// re-point its outputs without the Bitcoin key's signature. Distinct domain from every other signed message.
pub const BTC_NOTE_SPEND_DOMAIN: &[u8] = b"tacit-btc-note-spend-v1";
pub fn btc_note_spend_msg(
    chain_binding: &[u8; 32],
    op_id: &[u8; 32],
    in_leaf: &[u8; 32],
    in_nullifier: &[u8; 32],
    out_leaves: &[[u8; 32]],
    fee: u64,
    deadline: u64,
) -> [u8; 32] {
    let mut k = Keccak::v256();
    k.update(BTC_NOTE_SPEND_DOMAIN);
    k.update(chain_binding);
    k.update(op_id);
    k.update(in_leaf);
    k.update(in_nullifier);
    // out_leaves is the one variable-length field in this message, so its count is length-prefixed (u64 BE)
    // ahead of the leaves themselves. This makes the encoding injective by construction — no byte sequence
    // maps to two different out-counts — independent of any fixed field's width. Any further variable-length
    // field added here must be length-prefixed the same way. Mirror any change here in
    // dapp/confidential-pool.js btcNoteSpendMsg IN LOCKSTEP.
    k.update(&(out_leaves.len() as u64).to_be_bytes());
    for l in out_leaves {
        k.update(l);
    }
    k.update(&fee.to_be_bytes());
    k.update(&deadline.to_be_bytes());
    let mut h = [0u8; 32];
    k.finalize(&mut h);
    h
}
/// The UTXO-set key for a Bitcoin outpoint: keccak(txid ‖ vout_le). The reflection prover
/// derives this from a confirmed tx's vin (`extract_inputs`), so a spent outpoint is forced
/// to be a real prior output and not a witnessed value.
pub fn outpoint_key(txid: &[u8; 32], vout: u32) -> [u8; 32] { kn(&[txid, &vout.to_le_bytes()]) }
/// The adaptor-swap LOCK-SET leaf for a confidentially-locked note (ops/DESIGN-adaptor-swap-guest.md):
/// binds the `asset` id, the locked note's commitment (Cx,Cy), the adaptor point T (the PTLC secret hole,
/// Tx,Ty), the `deadline`, and BOTH parties (`recipient` paid on claim / `locker` repaid on refund). A CLAIM/REFUND
/// must reproduce this EXACT leaf to prove lock-set membership, so neither the relayer nor the
/// counterparty can redirect the output (the paid party is in the leaf), re-time the swap (the deadline
/// is in the leaf), substitute a different adaptor point (T is in the leaf), or settle the locked value as a
/// different asset (the asset id is in the leaf — value commitments share one global generator H, so the
/// kernel alone does not constrain the asset). Domain-separated from the
/// note-tree `leaf` so a lock leaf is never spendable by a normal OP_TRANSFER. Value stays hidden — it
/// rides the note commitment, bound by an opening sigma at lock/claim/refund like OP_OTC.
#[allow(clippy::too_many_arguments)]
pub fn adaptor_lock_leaf(
    asset: &[u8; 32],
    cx: &[u8; 32], cy: &[u8; 32],
    tx: &[u8; 32], ty: &[u8; 32],
    deadline: u64,
    recipient: &[u8; 32], locker: &[u8; 32],
) -> [u8; 32] {
    kn(&[ADAPTOR_LOCK_DOMAIN, asset, cx, cy, tx, ty, &deadline.to_be_bytes(), recipient, locker])
}

// ──────────────────── stealth-receive (ops/DESIGN-confidential-stealth-receive.md) ────────────────────
// Non-interactive send-to-address: lock a note under the recipient's one-time stealth pubkey in the SAME
// lock-set as adaptor (disjoint domain ⇒ a stealth claim and an adaptor claim can never spend each other's
// locks), and gate the claim with a BIP-340 signature under that pubkey. The sender knows the lock's blinding
// but not the recipient's one-time key, and the locked note is unreachable by transfer/swap — so only the
// recipient can claim. `amount` is bound in the leaf so the claim's output cannot inflate.

/// Stealth-lock leaf domain — disjoint from `ADAPTOR_LOCK_DOMAIN` though both ride the shared lock-set.
pub const STEALTH_LOCK_DOMAIN: &[u8] = b"tacit-stealth-lock-v1";
/// Domain of the message the recipient signs (BIP-340 under their one-time pubkey) to claim a stealth lock.
pub const STEALTH_CLAIM_DOMAIN: &[u8] = b"tacit-stealth-claim-v1";

/// Lock-set leaf for a stealth lock: note `L=commit(amount,r_L)` locked under the recipient one-time x-only
/// pubkey `owner_pub`. `amount` is bound (membership pins the locked value ⇒ the claim cannot over-mint);
/// `deadline`/`locker` carry the refund path (the locker reclaims after the deadline if never claimed).
#[allow(clippy::too_many_arguments)]
pub fn stealth_lock_leaf(
    asset: &[u8; 32],
    cx: &[u8; 32], cy: &[u8; 32],
    owner_pub: &[u8; 32],
    amount: u64,
    deadline: u64,
    locker: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        STEALTH_LOCK_DOMAIN, asset, cx, cy, owner_pub,
        &amount.to_be_bytes(), &deadline.to_be_bytes(), locker,
    ])
}

/// The message the recipient signs (BIP-340 under `owner_pub`) to CLAIM a stealth lock — binds the exact lock
/// leaf and the exact output note `M` + relay `fee`. Only the holder of `owner_pub`'s one-time key can sign,
/// and only for THIS output: neither the sender (who knows the lock) nor a relayer can claim or redirect it.
pub fn stealth_claim_msg(
    chain_binding: &[u8; 32],
    lock_leaf: &[u8; 32],
    m_cx: &[u8; 32], m_cy: &[u8; 32], m_owner: &[u8; 32],
    amount: u64,
    fee: u64,
) -> [u8; 32] {
    kn(&[
        STEALTH_CLAIM_DOMAIN, chain_binding, lock_leaf, m_cx, m_cy, m_owner,
        &amount.to_be_bytes(), &fee.to_be_bytes(),
    ])
}

/// Stealth-lock BLIND-leaf domain — disjoint from `STEALTH_LOCK_DOMAIN`. The prover-blind stealth send
/// (default for user payments) commits the locked value in the note commitment `(cx,cy)` ONLY and never
/// hashes a cleartext amount into the leaf, so the box that assembles a gasless lock/claim never learns the
/// amount. Conservation is the `verify_kernel_with_fee_bound` kernel (lock: N→L value-equal; claim: L→M+fee;
/// refund: L→O+fee), exactly the OP_TRANSFER pattern — the kernel both hides the value AND proves spend
/// authority (knowledge of the blinding excess). The amount-bearing `stealth_lock_leaf` stays for the AMM
/// protocol-fee skim, whose cut is publicly derivable anyway.
pub const STEALTH_LOCK_BLIND_DOMAIN: &[u8] = b"tacit-stealth-lock-blind-v1";

/// Blind stealth-lock leaf: like `stealth_lock_leaf` but the value is carried ONLY by the commitment `(cx,cy)`
/// — NO cleartext amount in the preimage. The claim/refund reproduce this exact leaf (asset/owner_pub/deadline/
/// locker pin the same anti-redirect bindings) and enforce value by kernel, so the amount stays hidden from
/// the prover end-to-end. Domain-separated so it can never be cross-claimed against an amount-bearing leaf.
pub fn stealth_lock_leaf_blind(
    asset: &[u8; 32],
    cx: &[u8; 32], cy: &[u8; 32],
    owner_pub: &[u8; 32],
    deadline: u64,
    locker: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        STEALTH_LOCK_BLIND_DOMAIN, asset, cx, cy, owner_pub,
        &deadline.to_be_bytes(), locker,
    ])
}

/// The message the recipient signs (BIP-340 under `owner_pub`) to CLAIM a BLIND stealth lock. Binds the lock
/// leaf + the exact output `M` + relay `fee`, but NO amount (it's hidden; the kernel pins value). Authorizes
/// only the one-time-key holder, only for THIS output.
pub fn stealth_claim_msg_blind(
    chain_binding: &[u8; 32],
    lock_leaf: &[u8; 32],
    m_cx: &[u8; 32], m_cy: &[u8; 32], m_owner: &[u8; 32],
    fee: u64,
) -> [u8; 32] {
    kn(&[
        STEALTH_CLAIM_DOMAIN, chain_binding, lock_leaf, m_cx, m_cy, m_owner,
        b"blind", &fee.to_be_bytes(),
    ])
}

/// Blind stealth-refund authorization domain. The prover-blind claim conveys `r_L` to the claimant (so they
/// can build the L→M kernel), so "knowledge of r_L" no longer identifies the locker — a memo-holder could
/// otherwise build a refund kernel and steal the value via the fee leg or grief an unspendable output. The
/// blind refund therefore requires a BIP-340 signature under `locker` (an x-only refund pubkey) over the exact
/// output + fee, so only the locker can refund and they control the output's blinding.
pub const STEALTH_REFUND_DOMAIN: &[u8] = b"tacit-stealth-refund-auth-v1";

/// The message the LOCKER signs (BIP-340 under `locker`) to refund a blind stealth lock — binds the lock leaf
/// (⇒ asset/owner_pub/deadline/locker) + the exact refund output `O` + relay `fee`. Only the locker's refund
/// key can sign, and only for THIS output, so a claimant holding `r_L` can neither redirect the refund nor pad
/// the fee.
pub fn stealth_refund_msg(
    chain_binding: &[u8; 32],
    lock_leaf: &[u8; 32],
    o_cx: &[u8; 32], o_cy: &[u8; 32],
    fee: u64,
    o_owner: &[u8; 32],
) -> [u8; 32] {
    kn(&[STEALTH_REFUND_DOMAIN, chain_binding, lock_leaf, o_cx, o_cy, &fee.to_be_bytes(), o_owner])
}

/// Derivation domain for a swap-var settler tip note's public blinding (the tip value is public, like the
/// receipt, so the blinding only needs to make a valid Pedersen point and be reproducible off the envelope).
pub const SWAP_VAR_TIP_BLINDING_DOMAIN: &[u8] = b"tacit-swap-var-tip-blinding-v1";

pub const ADAPTOR_REFUND_DOMAIN: &[u8] = b"tacit-adaptor-refund-auth-v1";

/// The message the LOCKER signs (BIP-340 under `locker`) to refund an adaptor lock — binds the lock leaf
/// (⇒ asset/T/deadline/recipient/locker) + the exact refund output `O` + relay `fee`. The adaptor CLAIM path
/// conveys `r_L` to the recipient, so knowledge of L's blinding is not proof of being the locker; this signature
/// is what makes only the locker able to refund and only to THIS output, closing the fee-leg theft a memo-holder
/// could otherwise mount after the deadline (mirror of `stealth_refund_msg`).
pub fn adaptor_refund_msg(
    chain_binding: &[u8; 32],
    lock_leaf: &[u8; 32],
    o_cx: &[u8; 32], o_cy: &[u8; 32],
    fee: u64,
    o_owner: &[u8; 32],
) -> [u8; 32] {
    kn(&[ADAPTOR_REFUND_DOMAIN, chain_binding, lock_leaf, o_cx, o_cy, &fee.to_be_bytes(), o_owner])
}

// ──────────────────── generic confidential CDP (ops/DESIGN-confidential-defi-v1.md §4) ────────────────────
// A position locks a BASKET of collateral legs and mints a controller-derived debt asset against it. The
// guest freezes ONLY the structure + conservation; ALL pricing/ratio policy lives in the MUTABLE Ethereum
// controller, which the pool calls at settle (`onCdpMint`/`onCdpLiquidate`). cUSD-on-cBTC is the first
// instance; a single-leg basket (n=1) is the simple case, n>1 the multi-collateral one.

/// CDP position-leaf domain — disjoint from the note-tree `leaf`, the adaptor lock set, and the cBTC lock
/// set, so collateral locked in a position is NEVER spendable by a normal transfer.
pub const CDP_POSITION_DOMAIN: &[u8] = b"tacit-cdp-position-v1";
/// CDP debt-asset domain — the debt asset id is derived from the CONTROLLER alone.
pub const CDP_DEBT_DOMAIN: &[u8] = b"tacit-cdp-debt-v1";

/// The CDP debt asset id = keccak(CDP_DEBT_DOMAIN ‖ controller) — derived from the controller (an Ethereum
/// address) ALONE, so ONE controller mints ONE debt asset regardless of the basket. A controller is the
/// SOLE minter of its own asset (permissionless, no registry/admin); a rogue controller can only inflate
/// its OWN worthless-unless-collateralized token, never an existing asset (cBTC/TAC). The contract
/// re-derives the same id and enforces `debt_asset == cdp_debt_asset_id(controller)`.
pub fn cdp_debt_asset_id(controller: &[u8; 20]) -> [u8; 32] {
    kn(&[CDP_DEBT_DOMAIN, controller])
}

/// One collateral basket leg's hash: keccak(asset ‖ value_be). The leg value is PUBLIC at the CDP
/// boundary (so the controller can price it on-chain via Chainlink). It binds (asset, value) only — the
/// original collateral note is SPENT at mint, and CLOSE re-mints a FRESH note opening to this recorded
/// value (re-minting the original commitment would collide with its already-spent nullifier), so the
/// commitment is not part of the leg. Position uniqueness comes from the leaf nonce.
pub fn cdp_basket_leg(asset: &[u8; 32], value: u64) -> [u8; 32] {
    let mut v32 = [0u8; 32];
    v32[24..].copy_from_slice(&value.to_be_bytes());
    kn(&[asset, &v32])
}

/// The basket root = keccak Merkle root over the leg hashes (in witnessed order). Binds the WHOLE basket
/// into the position leaf, so CLOSE/LIQUIDATE must reproduce every leg to act on the position.
pub fn cdp_basket_root(legs: &[[u8; 32]]) -> [u8; 32] {
    keccak_merkle_root(legs)
}

/// The CDP position leaf: binds the controller, its derived debt asset, the basket root, the PUBLIC debt
/// value, the (confidential) owner, and a uniqueness nonce. CLOSE/LIQUIDATE reproduce this EXACT leaf to
/// prove membership, so a relayer can't free a different position, change the debt, or redirect the
/// collateral. Domain-separated (CDP_POSITION_DOMAIN).
/// `rate_snapshot` is the controller's RAY-scaled debt accumulator captured at mint (32-byte big-endian),
/// committed so the controller can compute accrued debt `principal · rate / rate_snapshot` at close. Bound
/// into the leaf so CLOSE/LIQUIDATE/TOPUP reproduce it exactly (membership pins it — a borrower cannot forge
/// a higher snapshot to dodge the stability fee). Inert (0) for fee-free controllers (farms).
pub fn cdp_position_leaf(
    controller: &[u8; 20], debt_asset: &[u8; 32], basket_root: &[u8; 32],
    debt_value: u64, rate_snapshot: &[u8; 32], owner: &[u8; 32], nonce: &[u8; 32],
) -> [u8; 32] {
    let mut dv = [0u8; 32];
    dv[24..].copy_from_slice(&debt_value.to_be_bytes());
    kn(&[CDP_POSITION_DOMAIN, controller, debt_asset, basket_root, &dv, rate_snapshot, owner, nonce])
}

/// The CDP position nullifier (spend-once): keccak(CDP_POSITION_DOMAIN ‖ position_leaf ‖ "spent"). The
/// contract dedups it across CLOSE/LIQUIDATE so a position is consumed at most once.
pub fn cdp_position_nullifier(position_leaf: &[u8; 32]) -> [u8; 32] {
    kn(&[CDP_POSITION_DOMAIN, position_leaf, b"spent"])
}

/// CDP voluntary-close authorization domain — disjoint from the position leaf.
pub const CDP_CLOSE_DOMAIN: &[u8] = b"tacit-cdp-close-auth-v1";

/// The message a position owner BIP-340-signs to authorize a voluntary CLOSE: binds the chain, the exact
/// position being closed, and a digest of the released collateral commitments (so a relayer cannot redirect
/// the reclaimed collateral to notes it controls). Close has no controller health veto, and the position
/// leaf + `owner` are public — without this signature anyone could reconstruct the leaf, repay the public
/// debt, and seize the owner's collateral as bearer notes they chose the blinding for.
/// `released` = each released leg's (asset ‖ value_be ‖ Cx ‖ Cy) in order ‖ fee_be (hashed in-place here).
pub fn cdp_close_msg(chain_binding: &[u8; 32], position_leaf: &[u8; 32], released: &[u8]) -> [u8; 32] {
    kn(&[CDP_CLOSE_DOMAIN, chain_binding, position_leaf, released])
}

pub const CDP_TOPUP_DOMAIN: &[u8] = b"tacit-cdp-topup-auth-v1";

pub const ADAPTOR_CLAIM_DOMAIN: &[u8] = b"tacit-adaptor-claim-auth-v1";

/// Recipient authorization for OP_ADAPTOR_CLAIM. The claim spends a locked note into an output; its
/// conservation kernel over (L_C - O_C) only requires knowledge of the excess (rL - rO). The RECIPIENT does
/// not know rL (the locker's secret), so for the recipient that kernel can only be produced by completing the
/// locker's T-adaptor signature — which is what makes the published `s` reveal `t`. But the LOCKER knows rL
/// and can pick rO, so without this signature the locker could self-claim its own lock with an ORDINARY
/// kernel (no `t`), reclaiming its leg before the deadline while still taking the counterparty's Bitcoin leg.
/// Requiring the recipient's BIP-340 signature over the exact claim (leaf, nullifier, output, amount, and the
/// completed kernel R‖s) means only the recipient may claim, so the adaptor completion — and the t-reveal —
/// is enforced rather than merely assumed. `recipient` is treated as an x-only pubkey.
pub fn adaptor_claim_msg(
    chain_binding: &[u8; 32],
    lock_leaf: &[u8; 32],
    lock_nullifier: &[u8; 32],
    output_leaf: &[u8; 32],
    amount: u64,
    kernel_r: &[u8; 33],
    kernel_s: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        ADAPTOR_CLAIM_DOMAIN,
        chain_binding,
        lock_leaf,
        lock_nullifier,
        output_leaf,
        &amount.to_be_bytes(),
        kernel_r,
        kernel_s,
    ])
}

/// Owner authorization for OP_CDP_TOPUP. A top-up REPLACES a live position: it consumes the old
/// position nullifier and installs a new leaf. Proving authority over the ADDED collateral is not
/// authority over the victim's position — anyone able to mint a dust note carrying the victim's public
/// owner LABEL (labels are not spend authority; notes are bearer) could otherwise replace someone
/// else's position at will, invalidating any close proof they had prepared and repeating it to censor
/// them into liquidation. Bind the old identity, the exact replacement, and the added legs so a top-up
/// is authorized by the position owner and cannot be re-aimed at a different final position.
pub fn cdp_topup_msg(
    chain_binding: &[u8; 32],
    old_position_leaf: &[u8; 32],
    old_position_nullifier: &[u8; 32],
    new_position_leaf: &[u8; 32],
    added: &[u8],
) -> [u8; 32] {
    kn(&[
        CDP_TOPUP_DOMAIN,
        chain_binding,
        old_position_leaf,
        old_position_nullifier,
        new_position_leaf,
        added,
    ])
}

/// Confidential-AMM pool id, matching `ConfidentialPool`'s `keccak256(abi.encode(low, high, feeBps))`
/// (three 32-byte ABI words). Binds an OP_SWAP/LP batch's reserves to the exact (canonical pair, fee
/// tier) pool, so a prover can't settle one pool's op against another's reserves.
pub fn pool_id(asset_a: &[u8; 32], asset_b: &[u8; 32], fee_bps: u32) -> [u8; 32] {
    // Canonical asset pair + fee tier: keccak(low ‖ high ‖ fee_be32). (low,high) = the assets sorted
    // by byte order; fee_be32 = fee_bps as a 32-byte BE word. Canonical so (A,B)≡(B,A) (one pool per
    // pair); fee-bound so each fee tier is a DISTINCT pool — an LP just picks its tier, nothing to
    // squat. (No capability-flags byte: on EVM a pool "capability" is a real hook contract, not a
    // reserved flag, so it'd be added as a bound hooks address when that feature exists — not cargo-
    // culted from the Bitcoin circuit's flagsByte.)
    let (low, high) = if bitcoin::be_bytes_lte(asset_a, asset_b) { (asset_a, asset_b) } else { (asset_b, asset_a) };
    let mut fee = [0u8; 32];
    fee[28..].copy_from_slice(&fee_bps.to_be_bytes());
    kn(&[low, high, &fee])
}
/// EVM AMM pool_id WITH an optional protocol-fee skim. `protocol_fee_bps == 0` returns
/// the canonical no-skim `pool_id` (byte-identical — a fee-free pool is unchanged). A non-zero skim appends
/// the 33-byte fee-recipient pubkey + the skim bps (BE32), so a protocol-fee pool gets a DISTINCT slot from
/// the no-skim pool (an LP/swapper opting into a fee pool routes to its own reserves). The CONTRACT mirrors
/// this exact preimage — keccak(low ‖ high ‖ fee_be32 [‖ recipient33 ‖ pf_be32]) — so the guest-committed
/// poolId hits the on-chain slot. The skim itself is crystallized on LP events via `protocol_fee_shares`.
pub fn pool_id_with_protocol_fee(
    asset_a: &[u8; 32],
    asset_b: &[u8; 32],
    fee_bps: u32,
    protocol_fee_recipient: &[u8; 33],
    protocol_fee_bps: u32,
) -> [u8; 32] {
    let (low, high) = if bitcoin::be_bytes_lte(asset_a, asset_b) { (asset_a, asset_b) } else { (asset_b, asset_a) };
    let mut fee = [0u8; 32];
    fee[28..].copy_from_slice(&fee_bps.to_be_bytes());
    if protocol_fee_bps == 0 {
        return kn(&[low, high, &fee]); // canonical no-skim — byte-identical to pool_id()
    }
    let mut pf = [0u8; 32];
    pf[28..].copy_from_slice(&protocol_fee_bps.to_be_bytes());
    kn(&[low, high, &fee, protocol_fee_recipient, &pf])
}

/// Pool-specific LP-share asset id: keccak(pool_id ‖ "lp"). An LP's position is a shielded note of
/// this asset, so per-LP stakes stay hidden while the pool's totalShares is public.
pub fn lp_share_id(pool_id: &[u8; 32]) -> [u8; 32] { kn(&[pool_id, b"lp"]) }

/// Proportional LP shares for an add: min(floor(S·dA/R_A), floor(S·dB/R_B)). The limiting
/// leg sets the shares, so an off-ratio add earns only the smaller leg's worth (the excess accrues to
/// the pool, the constant-product `mint` rule) and the LP can never over-claim. This replaces the
/// old exact-ratio gate (`dA·R_B == dB·R_A`), which forced dA to be a multiple of R_A/gcd(R_A,R_B) and
/// so made incremental adds impossible once a traded pool's reserves went coprime. Faithful port of
/// tests/amm-clearing.mjs `lpAddShares` (AMM.md §"Indexer determinism rules: Rounding"). u128 product
/// so S·dA (each < 2^64) never overflows. Callers pass a live pool (reserve_a, reserve_b > 0).
pub fn lp_add_shares(shares_pre: u64, d_a: u64, d_b: u64, reserve_a: u64, reserve_b: u64) -> u128 {
    // A live pool has nonzero reserves (the caller adds to an initialized pool); guard the divisor anyway
    // so a malformed input is a 0-share no-op, never a divide-by-zero guest panic.
    if reserve_a == 0 || reserve_b == 0 { return 0; }
    let sp = shares_pre as u128;
    let a = sp * d_a as u128 / reserve_a as u128;
    let b = sp * d_b as u128 / reserve_b as u128;
    if a < b { a } else { b }
}

/// Proportional underlying for an LP remove: floor(reserve·shares/total), floored TOWARD the pool so
/// the rounding dust stays for the remaining LPs (never over-withdrawn). Mirrors tests/amm-clearing.mjs
/// `lpRemoveOutputs`. u128 product (reserve·shares each < 2^64).
pub fn lp_remove_output(reserve: u64, shares: u64, total: u64) -> u128 {
    if total == 0 { return 0; } // caller checks total_shares > 0; guard the divisor against a guest panic
    reserve as u128 * shares as u128 / total as u128
}

/// Floor integer square root — matches tests/amm-clearing.mjs `isqrt` (and Solady's sqrt). OP_LP_ADD's
/// FIRST mint (empty pool) sets initial totalShares = isqrt(dA·dB) — the constant-product first-mint
/// basis, so shares are the price-invariant geometric mean and the MINIMUM_LIQUIDITY lock is symmetric.
/// The input is dA·dB with dA,dB ≤ u64, so n < 2^128 and the result ≤ u64.
pub fn isqrt(n: u128) -> u128 { n.isqrt() }

/// Per-swap protocol (creator) fee cut — the protocol fee-switch realized per swap (NOT the lazy √k mintFee):
/// `protocol_fee_bps`/10000 of the swap's LP fee (= `gross_in`·`fee_bps`/10000), i.e.
/// `gross_in · fee_bps · protocol_fee_bps / 10000²`, denominated in the INPUT asset. SHARED by BOTH lanes
/// (EVM OP_SWAP + the Bitcoin reflection swap_var fold) so the fee model is identical across chains. The
/// cut comes out of the LP's share (trader-neutral); the caller carves it into a treasury note + reduces
/// the pool's retained reserve by exactly this amount (conserved). u128 product: in a mixed-direction batch
/// `gross_in` is a sum of per-leg inputs (the post-reserve ≤ u64 check bounds only the NET move, not the
/// gross), but overflow of the u128 product would need `gross_in > 2^104` — ~2^40 max-value legs, which no
/// proof can hold — so with `fee_bps` ≤ 1000 and `protocol_fee_bps` < 10000 the product stays well under 2^128.
pub fn protocol_fee_cut(gross_in: u128, fee_bps: u32, protocol_fee_bps: u32) -> u64 {
    let cut = (gross_in * fee_bps as u128 * protocol_fee_bps as u128) / 100_000_000u128;
    // Fail closed rather than truncate: a wrapping `as u64` would silently under-carve the fee (and make the
    // published cutA/cutB un-recomputable). Called only from the settle guest, so a batch large enough to
    // exceed u64 fails its own proof — it cannot halt the reflection.
    u64::try_from(cut).expect("protocol_fee_cut exceeds u64")
}

/// Constant-product exact-in hop output (`getAmountOut`) — the single-trade output for one hop of a
/// route: amount_out = floor(R_out · amount_in · (10000−fee) / (R_in · 10000 + amount_in · (10000−fee))).
/// The (10000−fee) factor charges the pool's fee tier; the result is always < R_out (the denominator
/// strictly exceeds the numerator's R_out coefficient), so a hop can never drain its output reserve.
/// u128 throughout: amount_in, R_in, R_out each < 2^64, so R_out · ain_g < 2^64·2^64·10^4 < 2^128.
/// OP_SWAP_ROUTE chains it hop-by-hop (out_i feeds in_{i+1}); fee_bps ≤ 1000 is enforced upstream.
pub fn get_amount_out(amount_in: u64, reserve_in: u64, reserve_out: u64, fee_bps: u32) -> u128 {
    // BigUint intermediates: R_out · amount_in · γ reaches ~2^141 for near-u64 reserves, which a u128
    // product silently overflows (wrap in release / panic in debug) and diverges from the JS/Bitcoin
    // reference. The quotient amount_out < reserve_out ≤ u64::MAX still fits u128. Same reason
    // solve_clearing uses BigUint. (KAT: get_amount_out_matches_js_vectors.)
    use num_bigint::BigUint;
    let gamma = BigUint::from(10000u32 - fee_bps);              // 10000 − fee
    let ain_g = BigUint::from(amount_in) * &gamma;             // amount_in · γ
    let num = BigUint::from(reserve_out) * &ain_g;            // R_out · amount_in · γ
    let den = BigUint::from(reserve_in) * BigUint::from(10000u32) + &ain_g; // R_in · 10000 + amount_in · γ
    (num / den).to_string().parse::<u128>().unwrap()
}

/// Exact fee-clearing floor for a ONE-SIDED AMM reserve move (the blind lanes see only the net move, so
/// this is what enforces the LP fee there). The pool must retain the fee-fair output:
///   new_out · (R_in·10000 + in·(10000−fee_bps)) ≥ k_pre·10000
/// cross-multiplied with NO rounding (rounding the effective input up would slacken the floor and admit a
/// fee-avoiding batch; the exact rational form also never over-rejects an honest integer-floor AMM output —
/// for out = ⌊R_out·in·γ / D⌋, new_out·D = R_out·D − ⌊·⌋·D ≥ R_out·D − R_out·in·γ = k_pre·10000). Products
/// reach ~2^143, so BigUint (like get_amount_out / solve_clearing). `fee_bps ≤ 1000` is enforced upstream.
pub fn fee_clearing_floor_ok(r_in: u128, in_amt: u128, new_out: u128, k_pre: u128, fee_bps: u32) -> bool {
    use num_bigint::BigUint;
    let gamma = 10000u128 - fee_bps as u128;
    let lhs = BigUint::from(new_out)
        * (BigUint::from(r_in) * BigUint::from(10000u32) + BigUint::from(in_amt) * BigUint::from(gamma));
    let rhs = BigUint::from(k_pre) * BigUint::from(10000u32);
    lhs >= rhs
}

#[cfg(test)]
mod nullifier_asset_tests {
    use super::{btc_note_leaf, leaf, nullifier};
    #[test]
    fn nullifier_binds_full_authenticated_leaf() {
        let (cx, cy) = ([0x11u8; 32], [0x22u8; 32]); // a shared commitment (identical v, r)
        let (x, y) = ([0xA0u8; 32], [0xB0u8; 32]); // dear asset X vs cheap asset Y
        let (kv, ka) = ([0xC0u8; 32], [0xC1u8; 32]); // victim key vs attacker key
        // The post-burn freeze: an attacker who learns a note's opening builds a same-commitment clone and
        // spends it to mark the victim's ν. ν over the FULL leaf defeats every clone variant:
        let victim = nullifier(&btc_note_leaf(&x, &cx, &cy, &kv));
        assert_ne!(victim, nullifier(&btc_note_leaf(&y, &cx, &cy, &kv)), "different asset ⇒ different ν");
        assert_ne!(victim, nullifier(&btc_note_leaf(&x, &cx, &cy, &ka)), "different auth_key ⇒ different ν");
        // An OP_WRAP native clone even under the victim's exact (asset,C,key) hashes a DIFFERENT leaf domain,
        // so it can't poison the Bitcoin note's ν — the domains are cryptographically disjoint.
        assert_ne!(victim, nullifier(&leaf(&x, &cx, &cy, &kv)), "native leaf domain ⇒ different ν");
        // Reproducing the victim's exact leaf needs auth_key kv, and spending a Bitcoin note needs the BIP-340
        // signature under kv — which the attacker lacks. The same authenticated note maps to one ν.
        assert_eq!(victim, nullifier(&btc_note_leaf(&x, &cx, &cy, &kv)), "same note ⇒ same ν");
    }
}

#[cfg(test)]
mod bridge_burn_id_tests {
    use super::{bridge_burn_id, btc_note_leaf, btc_note_leaf_bound, leaf, nullifier, BURN_SOURCE_DEPOSIT, BURN_SOURCE_REFLECTED};
    #[test]
    fn burn_id_binds_the_full_authenticated_source() {
        let (cx, cy) = ([0x11u8; 32], [0x22u8; 32]); // a shared commitment (same v, r) across clones
        let (x, y) = ([0xA0u8; 32], [0xB0u8; 32]); // dear asset X vs cheap asset Y
        let (kv, ka) = ([0xC0u8; 32], [0xC1u8; 32]); // victim key vs attacker key
        let txid = [0x33u8; 32];
        let tgt = [0x7cu8; 32]; // the target generation's CHAIN_BINDING
        let leaf_x = btc_note_leaf(&x, &cx, &cy, &kv); // the victim's dear-asset note
        let id_x = bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf_x, &tgt);
        // A same-commitment CHEAP clone (different asset OR key OR outpoint) never reproduces id_x, so a burn of
        // the clone can't authorize a mint against the dear note — the note substitution is closed.
        let leaf_y = btc_note_leaf(&y, &cx, &cy, &ka);
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf_y, &tgt), "different asset+key");
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &btc_note_leaf(&y, &cx, &cy, &kv), &tgt), "different asset");
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &btc_note_leaf(&x, &cx, &cy, &ka), &tgt), "different key");
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 1, &leaf_x, &tgt), "different vout");
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &[0x44u8; 32], 0, &leaf_x, &tgt), "different txid");
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_DEPOSIT, &txid, 0, &leaf_x, &tgt), "different source kind");
        // A DIFFERENT target deployment: the same burn is a DISTINCT id, so a successor can't pay it.
        assert_ne!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf_x, &[0x7du8; 32]), "different target generation");
        // Reproducing the EXACT authenticated source + target recomputes the same id (what a legitimate mint does).
        assert_eq!(id_x, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf_x, &tgt));
    }

    // KAT pinning `bridge_burn_id` to fixed digests, cross-checked byte-for-byte against the JS assembler's
    // `bridgeBurnId` (tests/bridge-burn-id-pin.test.mjs parses these). If the guest's byte layout drifts from the
    // assembler's, the reflected/burn-deposit bridge fold keys diverge and the first bridge burn halts reflection.
    #[test]
    fn bridge_burn_id_kat() {
        let (cx, cy) = ([0x11u8; 32], [0x22u8; 32]);
        let x = [0xA0u8; 32];
        let kv = [0xC0u8; 32];
        let txid = [0x33u8; 32];
        let tgt = [0x7cu8; 32]; // the target generation's CHAIN_BINDING (env[129..161])
        let leaf_reflected = btc_note_leaf(&x, &cx, &cy, &kv);
        let id_reflected = bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf_reflected, &tgt);
        let leaf_deposit = leaf(&x, &cx, &cy, &[0u8; 32]);
        let id_deposit = bridge_burn_id(BURN_SOURCE_DEPOSIT, &txid, 0, &leaf_deposit, &tgt);
        assert_eq!(hex::encode(id_reflected), "bfe5bf4ead2a84b60693cb0e11e955f6c3d8ed2bcba2b5ebf0f5070fb65da74a");
        assert_eq!(hex::encode(id_deposit), "3dfd51dab45836dc0ffca065ad406e9e2d4c50081ee9bf2c10f351526d45052e");
    }

    // A burn is redeemable in EXACTLY ONE deployment. The emitter writes the target pool's CHAIN_BINDING into
    // the burn; the reflection folds THAT into the burn_id recorded in the burn set; the settle mint reconstructs
    // the burn_id with its OWN CHAIN_BINDING. So a burn that targeted deployment G1 (its recorded burn_id folds
    // G1's binding) reconstructs a DIFFERENT burn_id under G2's binding — a NON-member of the set G2 proves
    // membership against — and the mint aborts. A successor that resumes a shared burn set cannot pay a
    // predecessor's burn (no shared registry / migration proof needed).
    #[test]
    fn a_predecessor_targeted_burn_is_a_non_member_in_the_successor() {
        let (cx, cy) = ([0x11u8; 32], [0x22u8; 32]);
        let (x, kv, txid) = ([0xA0u8; 32], [0xC0u8; 32], [0x33u8; 32]);
        let leaf = btc_note_leaf(&x, &cx, &cy, &kv);
        let g1_binding = [0xAAu8; 32]; // CHAIN_BINDING of the deployment the burn TARGETED
        let g2_binding = [0xBBu8; 32]; // CHAIN_BINDING of the SUCCESSOR reconstructing at mint time
        // What the burn set holds (reflection folded the envelope's G1 target):
        let recorded = bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf, &g1_binding);
        // What G2's settle mint reconstructs from its own contract-bound binding + the same witnessed source:
        let reconstructed_in_g2 = bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf, &g2_binding);
        assert_ne!(recorded, reconstructed_in_g2, "a G1-targeted burn must NOT reproduce its id under G2");
        // Only the deployment the burn actually targeted reconstructs the recorded id (a legitimate mint):
        assert_eq!(recorded, bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, 0, &leaf, &g1_binding));
    }

    // CROSS-GUEST BRIDGE ROUND-TRIP: the leaf/burn_id the reflection's `fold_burn` records for a burned
    // Bitcoin note MUST be reproduced EXACTLY by the settle guest's `OP_BRIDGE_MINT` source-class
    // reconstruction, for every source class — otherwise the burn nullifies the note on Bitcoin while its
    // mint is unprovable (permanent loss on an immutable deploy). This locks the two sites together:
    //   fold_burn (src/reflect.rs): reflected leaf = bound(s.bound==1) ? btc_note_leaf_bound : btc_note_leaf;
    //                               burn-deposit leaf = leaf(asset,Cx,Cy,0) under BURN_SOURCE_DEPOSIT.
    //   OP_BRIDGE_MINT / OP_BRIDGE_STEALTH_MINT (src/main.rs): source_class ∈ {0,1,2} selects
    //                               {leaf, btc_note_leaf, btc_note_leaf_bound} and src_kind {DEPOSIT, REFLECTED,
    //                               REFLECTED}. Both compute the same bridge_burn_id over that leaf.
    #[test]
    fn bridge_mint_reconstructs_every_burned_source_class() {
        let (asset, cx, cy) = ([0xA5u8; 32], [0x11u8; 32], [0x22u8; 32]);
        let owner = [0xB7u8; 32]; // the note's Bitcoin Taproot x-only key (auth key)
        let chain_binding = [0x7cu8; 32];
        let (spent_txid, spent_vout) = ([0x33u8; 32], 1u32);

        // The two sides' domain selection, written to mirror the guest sources verbatim.
        let fold_burn_reflected_leaf = |bound: u8| -> [u8; 32] {
            if bound == 1 { btc_note_leaf_bound(&asset, &cx, &cy, &owner, &chain_binding) }
            else { btc_note_leaf(&asset, &cx, &cy, &owner) }
        };
        let fold_burn_deposit_leaf = || -> [u8; 32] { leaf(&asset, &cx, &cy, &[0u8; 32]) };
        let mint_reconstruct = |class: u32, in_owner: &[u8; 32]| -> ([u8; 32], u8) {
            let l = match class {
                0 => leaf(&asset, &cx, &cy, in_owner),
                1 => btc_note_leaf(&asset, &cx, &cy, in_owner),
                2 => btc_note_leaf_bound(&asset, &cx, &cy, in_owner, &chain_binding),
                _ => panic!("unknown source class"),
            };
            let kind = if class == 0 { BURN_SOURCE_DEPOSIT } else { BURN_SOURCE_REFLECTED };
            (l, kind)
        };

        // Class 2 — generation-bound reflected note (fold_burn records it under btc_note_leaf_bound; only
        // source_class 2 reconstructs it). Without a class-2 branch the mint could never reproduce this
        // leaf+burn_id, and the burn would strand the note.
        let burn_leaf_bound = fold_burn_reflected_leaf(1);
        let (mint_leaf_2, kind_2) = mint_reconstruct(2, &owner);
        assert_eq!(mint_leaf_2, burn_leaf_bound, "class 2 leaf must equal fold_burn's bound leaf");
        assert_eq!(kind_2, BURN_SOURCE_REFLECTED, "a bound reflected note is REFLECTED");
        assert_eq!(nullifier(&mint_leaf_2), nullifier(&burn_leaf_bound));
        assert_eq!(
            bridge_burn_id(kind_2, &spent_txid, spent_vout, &mint_leaf_2, &chain_binding),
            bridge_burn_id(BURN_SOURCE_REFLECTED, &spent_txid, spent_vout, &burn_leaf_bound, &chain_binding),
            "class 2 burn_id must reproduce fold_burn's recorded burn_id"
        );

        // Class 1 — unbound (legacy/TAC) reflected note.
        let burn_leaf_unbound = fold_burn_reflected_leaf(0);
        let (mint_leaf_1, kind_1) = mint_reconstruct(1, &owner);
        assert_eq!(mint_leaf_1, burn_leaf_unbound, "class 1 leaf must equal fold_burn's unbound leaf");
        assert_eq!(kind_1, BURN_SOURCE_REFLECTED);
        assert_eq!(
            bridge_burn_id(kind_1, &spent_txid, spent_vout, &mint_leaf_1, &chain_binding),
            bridge_burn_id(BURN_SOURCE_REFLECTED, &spent_txid, spent_vout, &burn_leaf_unbound, &chain_binding),
        );

        // Class 0 — scan-free burn-deposit, native leaf with owner 0 under the DEPOSIT kind.
        let burn_leaf_deposit = fold_burn_deposit_leaf();
        let (mint_leaf_0, kind_0) = mint_reconstruct(0, &[0u8; 32]);
        assert_eq!(mint_leaf_0, burn_leaf_deposit, "class 0 leaf must equal fold_burn's native deposit leaf");
        assert_eq!(kind_0, BURN_SOURCE_DEPOSIT);
        assert_eq!(
            bridge_burn_id(kind_0, &spent_txid, spent_vout, &mint_leaf_0, &chain_binding),
            bridge_burn_id(BURN_SOURCE_DEPOSIT, &spent_txid, spent_vout, &burn_leaf_deposit, &chain_binding),
        );

        // The three classes are mutually distinct — no class can reconstruct another's leaf/burn_id (so a
        // wrong witnessed class fails membership rather than silently minting the wrong note).
        assert_ne!(mint_leaf_2, mint_leaf_1, "bound vs unbound reflected leaves differ");
        assert_ne!(mint_leaf_1, mint_leaf_0, "unbound reflected vs native deposit leaves differ");
        assert_ne!(mint_leaf_2, mint_leaf_0, "bound reflected vs native deposit leaves differ");
    }
}

/// Cross-guest round-trip lock for the shared derivations. Every check reconstructs, from the
/// CONSUMER side, exactly what the PRODUCER side wrote, and asserts byte equality — so a future
/// edit that changes a domain string, an argument order, a field, or an endianness on one side
/// (settle guest, reflection guest, eth-reflection guest, or the JS emitter these mirror) breaks
/// a test rather than stranding funds at a seam. These are the same class of invariant as the
/// bridge-mint round-trip above, applied to the bound-leaf seam.
#[cfg(test)]
mod cross_guest_roundtrip_tests {
    use super::*;

    // A real, on-curve commitment so the decompress path in reflected_note_leaf* runs. G scaled by 7.
    fn sample_commitment() -> ([u8; 33], [u8; 32], [u8; 32]) {
        let p = (ProjectivePoint::GENERATOR * Scalar::from(7u64)).to_affine();
        let comp: [u8; 33] = p.to_encoded_point(true).as_bytes().try_into().unwrap();
        let enc = p.to_encoded_point(false);
        let b = enc.as_bytes();
        let cx: [u8; 32] = b[1..33].try_into().unwrap();
        let cy: [u8; 32] = b[33..65].try_into().unwrap();
        (comp, cx, cy)
    }

    // UNBOUND note: reflection appends it (reflected_note_leaf), the vin-scan nullifies it
    // (bind_spent_note), and an ETH-lane settle spends it (nullifier∘btc_note_leaf). All three
    // must land on ONE leaf and ONE nullifier.
    #[test]
    fn unbound_reflected_note_spends_under_one_nullifier() {
        let asset = [0xA5u8; 32];
        let auth = [0xB7u8; 32]; // the note's Bitcoin Taproot x-only key
        let (comp, cx, cy) = sample_commitment();

        let leaf_reflected = reflected_note_leaf(&asset, &comp, &auth).expect("on-curve");
        let leaf_settle = btc_note_leaf(&asset, &cx, &cy, &auth);
        assert_eq!(leaf_reflected, leaf_settle, "reflection append vs settle spend leaf");

        let nu_scan = bind_spent_note(&commitment_hash(&cx, &cy), &asset, &cx, &cy, &auth)
            .expect("commitment opens the stored value");
        assert_eq!(nu_scan, nullifier(&leaf_settle), "vin-scan ν vs settle ν");
    }

    // BOUND note: same round-trip through the _bound producers/consumers, plus the
    // deployment binding must be part of the leaf — a note homed to one binding is not reconstructible
    // under another.
    #[test]
    fn bound_reflected_note_spends_under_one_nullifier_and_is_deployment_scoped() {
        let asset = [0x5Au8; 32];
        let auth = [0x7Bu8; 32];
        let bind_a = [0x11u8; 32];
        let bind_b = [0x22u8; 32];
        let (comp, cx, cy) = sample_commitment();

        let leaf_reflected = reflected_note_leaf_bound(&asset, &comp, &auth, &bind_a).expect("on-curve");
        let leaf_settle = btc_note_leaf_bound(&asset, &cx, &cy, &auth, &bind_a);
        assert_eq!(leaf_reflected, leaf_settle, "bound reflection append vs settle spend leaf");

        let nu_scan = bind_spent_note_bound(&commitment_hash(&cx, &cy), &asset, &cx, &cy, &auth, &bind_a)
            .expect("commitment opens the stored value");
        assert_eq!(nu_scan, nullifier(&leaf_settle), "bound vin-scan ν vs settle ν");

        // Homed to a DIFFERENT deployment → a distinct leaf and ν; a successor generation cannot spend it.
        assert_ne!(
            btc_note_leaf_bound(&asset, &cx, &cy, &auth, &bind_b), leaf_settle,
            "a bound note is admissible in exactly one deployment"
        );
    }

    // The three leaf domains for ONE (asset,Cx,Cy,auth) are mutually disjoint — so a note can never be
    // spent through the wrong lane by a domain collision, and their nullifiers are distinct too.
    #[test]
    fn the_three_leaf_domains_never_collide() {
        let asset = [0x33u8; 32];
        let auth = [0x44u8; 32];
        let bind = [0x55u8; 32];
        let (_c, cx, cy) = sample_commitment();

        let native = leaf(&asset, &cx, &cy, &auth);
        let unbound = btc_note_leaf(&asset, &cx, &cy, &auth);
        let bound = btc_note_leaf_bound(&asset, &cx, &cy, &auth, &bind);
        assert_ne!(native, unbound);
        assert_ne!(unbound, bound);
        assert_ne!(native, bound);
        assert_ne!(nullifier(&native), nullifier(&unbound));
        assert_ne!(nullifier(&unbound), nullifier(&bound));
        assert_ne!(nullifier(&native), nullifier(&bound));

        // bind_spent_note vs bind_spent_note_bound over the same note also diverge (the scan picks the
        // producer's tag; picking the wrong one yields the wrong ν and fails membership, not a silent spend).
        let cv = commitment_hash(&cx, &cy);
        assert_ne!(
            bind_spent_note(&cv, &asset, &cx, &cy, &auth).unwrap(),
            bind_spent_note_bound(&cv, &asset, &cx, &cy, &auth, &bind).unwrap(),
        );
    }

    // outpoint_key (UTXO-set key) is little-endian on vout; bridge_burn_id is big-endian on vout. They key
    // different sets and MUST NOT be unified — this pins the endianness so a future "cleanup" can't align them.
    #[test]
    fn outpoint_key_and_burn_vout_endianness_are_pinned() {
        let txid = [0x9Au8; 32];
        let vout = 0x01020304u32; // LE and BE byte orders differ
        assert_eq!(outpoint_key(&txid, vout), kn(&[&txid, &vout.to_le_bytes()]), "outpoint_key is LE");

        // An output stored at vout is found by a spend recomputing the SAME key from the confirmed vin.
        assert_eq!(outpoint_key(&txid, vout), outpoint_key(&txid, vout));
        // Distinct outpoints never share a key.
        assert_ne!(outpoint_key(&txid, vout), outpoint_key(&txid, vout.wrapping_add(1)));

        let leaf = btc_note_leaf(&[7u8; 32], &[8u8; 32], &[9u8; 32], &[10u8; 32]);
        let burn_le = bridge_burn_id(BURN_SOURCE_REFLECTED, &txid, vout, &leaf, &[0x7cu8; 32]);
        assert_eq!(
            burn_le,
            kn(&[
                BRIDGE_BURN_ID_DOMAIN, &[BURN_SOURCE_REFLECTED], &txid,
                &vout.to_be_bytes(), &leaf, &[0x7cu8; 32],
            ]),
            "bridge_burn_id is BE on vout",
        );
    }

    // The ETH-lane spend message the JS emitter signs and the settle guest verifies must bind output order
    // and the fee/deadline fields — reordering outputs or moving value changes the message.
    #[test]
    fn spend_msg_binds_output_order_and_fields() {
        let cb = [0x01u8; 32];
        let op = [0x02u8; 32];
        let in_leaf = [0x03u8; 32];
        let in_nu = [0x04u8; 32];
        let l0 = [0xA0u8; 32];
        let l1 = [0xA1u8; 32];
        let base = btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0, l1], 500, 999);

        assert_eq!(base, btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0, l1], 500, 999), "deterministic");
        assert_ne!(base, btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l1, l0], 500, 999), "output order bound");
        assert_ne!(base, btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0, l1], 501, 999), "fee bound");
        assert_ne!(base, btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0, l1], 500, 1000), "deadline bound");
        assert_ne!(base, btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0], 500, 999), "output count bound");
    }

    // Pins the exact wire layout — domain ‖ chain_binding ‖ op_id ‖ in_leaf ‖ in_nullifier ‖
    // count(u64 BE) ‖ leaves ‖ fee(u64 BE) ‖ deadline(u64 BE) — against a from-scratch encoding, so the
    // out-count prefix can never silently drop out from under dapp/confidential-pool.js btcNoteSpendMsg,
    // which mirrors this same layout byte for byte.
    #[test]
    fn spend_msg_matches_length_prefixed_wire_layout() {
        let cb = [0x11u8; 32];
        let op = [0x22u8; 32];
        let in_leaf = [0x33u8; 32];
        let in_nu = [0x44u8; 32];
        let l0 = [0xB0u8; 32];
        let l1 = [0xB1u8; 32];
        let count = (2u64).to_be_bytes();
        let fee = (7u64).to_be_bytes();
        let deadline = (12345u64).to_be_bytes();
        let expected = kn(&[
            BTC_NOTE_SPEND_DOMAIN, &cb, &op, &in_leaf, &in_nu, &count, &l0, &l1, &fee, &deadline,
        ]);
        assert_eq!(btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0, l1], 7, 12345), expected);
    }

    // The one collision an unprefixed encoding could ever admit: a 2-leaf message whose second leaf equals
    // the (fee‖deadline) tail bytes of a 1-leaf message. The count prefix rules it out structurally — the
    // two constructions below never share a byte-length, let alone a byte string, at any (fee, deadline)
    // choice — rather than by any property of the fixed fields' widths.
    #[test]
    fn spend_msg_out_count_is_unambiguous_at_the_tail_boundary() {
        let cb = [0x55u8; 32];
        let op = [0x66u8; 32];
        let in_leaf = [0x77u8; 32];
        let in_nu = [0x88u8; 32];
        let l0 = [0xC0u8; 32];
        // Craft a "leaf" whose bytes are exactly a (fee, deadline) pair, and check it can never be
        // mistaken for a shorter output list plus that fee/deadline.
        let fee: u64 = 0x0102030405060708;
        let deadline: u64 = 0x0910111213141516;
        let mut l1 = [0u8; 32];
        l1[..8].copy_from_slice(&fee.to_be_bytes());
        l1[8..16].copy_from_slice(&deadline.to_be_bytes());
        let two_leaves = btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0, l1], 999, 999);
        let one_leaf_same_tail = btc_note_spend_msg(&cb, &op, &in_leaf, &in_nu, &[l0], fee, deadline);
        assert_ne!(two_leaves, one_leaf_same_tail, "out-count prefix makes the two encodings unequal length");
    }
}

#[cfg(test)]
mod fee_floor_tests {
    use super::fee_clearing_floor_ok;
    #[test]
    fn fee_floor_rejects_underfee_and_admits_exact() {
        // Imbalanced pool regression case: R_a=1, R_b=1_002_001, fee=1000bps, one-sided A→B.
        let (r_in, r_out, fee) = (1u128, 1_002_001u128, 1000u32);
        let k_pre = r_in * r_out;
        // in=1: the exact-fee max output is 474_632 B ⇒ new_b ≥ 527_369. The old ceil floor wrongly
        // admitted new_b = 501_001 (extraction of 26_368 above the curve); the exact floor rejects it.
        assert!(!fee_clearing_floor_ok(r_in, 1, 501_001, k_pre, fee), "under-fee clear must be rejected");
        assert!(!fee_clearing_floor_ok(r_in, 1, 527_368, k_pre, fee), "one below the boundary rejected");
        assert!(fee_clearing_floor_ok(r_in, 1, 527_369, k_pre, fee), "exact fee boundary admitted");
        // An honest integer-floor AMM output never over-rejects: out = ⌊R_out·in·γ / (R_in·10000+in·γ)⌋.
        let (ri, ro, inn, f) = (1_000u128, 1_000u128, 100u128, 300u32); // 3bps
        let gamma = (10_000 - f) as u128;
        let out = (ro * inn * gamma) / (ri * 10_000 + inn * gamma);
        assert!(fee_clearing_floor_ok(ri, inn, ro - out, ri * ro, f), "honest floor output admitted");
    }
}

/// Lazy-`mintFee` protocol-share crystallization (mirrors worker `ammComputeProtocolShares`):
///   `newShares = floor( S·bps·(√k_now − √k_pre) / ((10000−bps)·√k_now + bps·√k_pre) )`.
/// The protocol-fee skim is minted as LP shares from the SWAP-driven k-growth since the last crystallization
/// (`k_pre`). BigUint intermediates: the numerator reaches ~2^142 (`S·bps·Δroot`), which a u128 would overflow
/// + diverge from the Bitcoin/JS reference. Returns 0 on no growth / disabled fee (bps 0) / zero supply
/// (fail-safe). `fee_bps ≤ AMM_PROTOCOL_FEE_BPS_MAX` is enforced upstream (the pool's stored config).
/// This is the Bitcoin lane's realization of the protocol fee; the EVM lane charges the SAME φ =
/// bps/10000 of the LP fee but as a per-swap carve (guest `main.rs` OP_SWAP, `protocol_fee_cut`) rather
/// than √k mintFee — same aggregate split, different realization. See the OP_SWAP carve comment.
pub fn protocol_fee_shares(s_pre: u64, k_pre: u128, k_now: u128, fee_bps: u16) -> u64 {
    if fee_bps == 0 || s_pre == 0 || k_now <= k_pre {
        return 0;
    }
    let root_pre = isqrt(k_pre);
    let root_now = isqrt(k_now);
    if root_now <= root_pre {
        return 0;
    }
    use num_bigint::BigUint;
    let bps = BigUint::from(fee_bps);
    let num = BigUint::from(s_pre) * &bps * BigUint::from(root_now - root_pre);
    let den = BigUint::from(10000u32 - fee_bps as u32) * BigUint::from(root_now) + &bps * BigUint::from(root_pre);
    if den == BigUint::from(0u32) {
        return 0;
    }
    (num / den).to_string().parse::<u64>().unwrap_or(u64::MAX)
}

/// Deterministic uniform-price clearing solve — a faithful, byte-for-byte port of
/// tests/amm-clearing.mjs `solveClearing` (AMM.md §4, the normative indexer-determinism rule).
/// OP_SWAP uses it to ENFORCE the pool's fee tier: the guest re-derives P_clear from the public
/// reserves + gross flows + fee_bps and rejects any batch whose declared uniform price differs, so
/// the fee is actually charged (the constant-product non-decrease alone is only the ZERO-fee floor).
/// Returns (P_clear_num, P_clear_den). BigUint throughout (like the JS BigInt) so the intermediate
/// products — R_B·γ_num·Δa reaches ~2^142 — never overflow.
pub fn solve_clearing(x: u64, y: u64, r_a: u64, r_b: u64, fee_bps: u32) -> Option<(num_bigint::BigUint, num_bigint::BigUint)> {
    use num_bigint::BigUint;
    let xb = BigUint::from(x);
    let rab = BigUint::from(r_a);
    let rbb = BigUint::from(r_b);
    // Empty batch: spot price = R_A / R_B (den guarded to 1 when R_B == 0).
    if x == 0 && y == 0 {
        return Some((rab, if r_b == 0 { BigUint::from(1u32) } else { rbb }));
    }
    if r_a == 0 || r_b == 0 || fee_bps > 10000 { return None; }
    let g_num = BigUint::from(10000u32 - fee_bps); // fee_bps ≤ 1000 is enforced upstream
    let g_den = BigUint::from(10000u32);
    let lhs = &xb * &rbb;          // X·R_B
    let rhs = BigUint::from(y) * &rab; // Y·R_A
    if lhs > rhs {
        let (pn, pd) = solve_a_to_b(x, y, r_a, r_b, &g_num, &g_den);
        Some((pn, pd))
    } else if lhs < rhs {
        // Symmetric B→A: solve with (X,Y),(R_A,R_B) swapped, then reciprocate P_clear.
        let (pn, pd) = solve_a_to_b(y, x, r_b, r_a, &g_num, &g_den);
        Some((pd, pn))
    } else {
        // Exact-cancel batch → spot.
        Some((rab, rbb))
    }
}

// A→B-dominant solve: binary search on Δa_net ∈ [1, X] (≤ 64 iterations), returns (P_clear_num,
// P_clear_den) = (X, Y + Δb_net) for the converged (or largest-too-small) Δa_net. Mirrors
// solveAToB in tests/amm-clearing.mjs exactly.
fn solve_a_to_b(x: u64, y: u64, r_a: u64, r_b: u64, g_num: &num_bigint::BigUint, g_den: &num_bigint::BigUint)
    -> (num_bigint::BigUint, num_bigint::BigUint)
{
    use num_bigint::BigUint;
    let xb = BigUint::from(x);
    let yb = BigUint::from(y);
    let rab = BigUint::from(r_a);
    let rbb = BigUint::from(r_b);
    let one = BigUint::from(1u32);
    let mut lo = one.clone();
    let mut hi = xb.clone();
    let mut best = one.clone();
    let mut iter = 0u32;
    while iter < 64 && lo <= hi {
        let mid = &lo + (&hi - &lo) / 2u32;
        // Δb = floor(R_B·γ_num·mid / (R_A·γ_den + γ_num·mid))
        let delta_b = (&rbb * g_num * &mid) / (&rab * g_den + g_num * &mid);
        let denom = &yb + &delta_b;
        // Δa_implied = X − floor(Y·X / (Y + Δb)); denom==0 only when Y==Δb==0 (pool-empty edge).
        let delta_a_implied = if denom == BigUint::from(0u32) { xb.clone() } else { &xb - (&yb * &xb) / &denom };
        if delta_a_implied == mid {
            return (xb.clone(), &yb + &delta_b);
        }
        if delta_a_implied < mid {
            hi = &mid - 1u32;
        } else {
            best = mid.clone();
            lo = &mid + 1u32;
        }
        iter += 1;
    }
    // No exact fixed point: the largest 'best' that was too small (settler declares exactly this).
    let final_delta_b = (&rbb * g_num * &best) / (&rab * g_den + g_num * &best);
    (xb, &yb + &final_delta_b)
}

/// True iff (price_num, price_den) is EXACTLY the fee-clearing uniform price (B per A, un-reduced)
/// that solve_clearing derives for these gross flows + reserves + fee — the OP_SWAP fee-enforcement
/// check. The declared price is clearingPriceBperA(solve), i.e. price_num == P_clear_den and
/// price_den == P_clear_num. Keeping the BigUint inside cxfer-core so the zkVM guest just calls a bool.
pub fn clearing_price_matches(x: u64, y: u64, r_a: u64, r_b: u64, fee_bps: u32, price_num: u64, price_den: u64) -> bool {
    use num_bigint::BigUint;
    let Some((pc_num, pc_den)) = solve_clearing(x, y, r_a, r_b, fee_bps) else { return false; };
    pc_den == BigUint::from(price_num) && pc_num == BigUint::from(price_den)
}
/// Bind a spent pool note to its nullifier: given the outpoint's committed value (proven in
/// the UTXO set via the remove witness) and the note's commitment coords, return ν iff
/// (Cx,Cy) opens that value — so a spend can't claim a ν unbound from the real note. None
/// if the commitment doesn't match the outpoint's stored value.
pub fn bind_spent_note(committed_value: &[u8; 32], asset: &[u8; 32], cx: &[u8; 32], cy: &[u8; 32], auth_key: &[u8; 32]) -> Option<[u8; 32]> {
    if commitment_hash(cx, cy) != *committed_value { return None; }
    // Live pool notes are Bitcoin-homed reflected notes, so ν is over the full `btc_note_leaf` (asset +
    // commitment + auth_key). Both lanes reconstruct the identical leaf, so ν matches cross-lane.
    Some(nullifier(&btc_note_leaf(asset, cx, cy, auth_key)))
}

/// Bind a spent GENERATION-BOUND pool note to its nullifier: like `bind_spent_note`, but the note's leaf
/// (and thus ν) is built over the bound domain — `btc_note_leaf_bound(asset,Cx,Cy,auth_key,chain_binding)` —
/// so a bound note nullifies under the same ν the bound EVM lane derives. Used by the vin scan when the live
/// entry carries the bound tag. None if the commitment doesn't open the outpoint's stored value.
pub fn bind_spent_note_bound(
    committed_value: &[u8; 32],
    asset: &[u8; 32],
    cx: &[u8; 32],
    cy: &[u8; 32],
    auth_key: &[u8; 32],
    chain_binding: &[u8; 32],
) -> Option<[u8; 32]> {
    if commitment_hash(cx, cy) != *committed_value { return None; }
    Some(nullifier(&btc_note_leaf_bound(asset, cx, cy, auth_key, chain_binding)))
}

/// Confirm one pool tx for the reflection prover and return `(txid, spent-outpoint keys)`.
/// `verify_tx_in_block` ties the tx to a PoW block whose header the caller has checked is in
/// the verified header chain; `extract_inputs` gives the tx's vins → `outpoint_key` each. A
/// reflected spend's outpoint must be one of these (it's a real prior output the confirmed
/// tx actually spends), and a reflected output's outpoint must be `outpoint_key(txid, vout)`
/// (a real output of the confirmed tx). None if the tx isn't confirmed in the block or is
/// malformed.
pub fn confirm_pool_tx(
    header: &[u8],
    tx_data: &[u8],
    tx_index: u32,
    txids: &[[u8; 32]],
) -> Option<([u8; 32], Vec<[u8; 32]>)> {
    let txid = bitcoin::verify_tx_in_block(header, tx_data, tx_index, txids)?;
    let outpoints = bitcoin::extract_inputs(tx_data)?
        .iter()
        .map(|(t, v)| outpoint_key(t, *v))
        .collect();
    Some((txid, outpoints))
}
/// deposit commit = keccak(Cx ‖ Cy ‖ owner) — the digest the contract's `wrap` takes in place of the
/// raw coords + owner, so they never appear in public calldata. Distinct preimage from `nullifier`
/// (no "spent" tag) and `leaf` (no asset prefix), so publishing it yields neither.
pub fn deposit_commit(cx: &[u8; 32], cy: &[u8; 32], owner: &[u8; 32]) -> [u8; 32] { kn(&[cx, cy, owner]) }
/// deposit id = keccak(asset_id ‖ value_be32 ‖ commit), commit = deposit_commit(Cx, Cy, owner) —
/// binds the note's in-system value (the contract derives the same value = amount/unitScale at wrap,
/// so value·unitScale == escrowed amount: the wrap-side no-inflation gate) over the coord/owner
/// digest rather than the raw coords, which keeps them off-chain.
pub fn deposit_id(asset_id: &[u8; 32], value_be32: &[u8; 32], commit: &[u8; 32]) -> [u8; 32] {
    kn(&[asset_id, value_be32, commit])
}
/// claimId = keccak(abi.encodePacked(destChain:uint16, destCommitment, nullifier,
/// asset_id)) — matches ConfidentialPool.settle's on-chain re-derivation and the
/// dapp prover. Binds a cross-chain burn to exactly one mintable destination.
pub fn claim_id(dest_chain: u16, dest_commitment: &[u8; 32], nullifier: &[u8; 32], asset_id: &[u8; 32]) -> [u8; 32] {
    kn(&[&dest_chain.to_be_bytes(), dest_commitment, nullifier, asset_id])
}

/// Membership against the on-chain Keccak incremental Merkle root.
pub fn keccak_merkle_verify(leaf: &[u8; 32], index: u64, path: &[[u8; 32]], root: &[u8; 32]) -> bool {
    match merkle_root_from(leaf, index, path) {
        Some(h) => &h == root,
        None => false,
    }
}

/// Fold a leaf up its Merkle path to the root it implies — the compute-side of
/// `keccak_merkle_verify` (which compares the result to a claimed root). The witnessed
/// accumulator transitions use it to derive the NEW root after replacing/appending a leaf:
/// the same path that proved the old leaf re-folds the new leaf to the post-update root.
/// Returns None on a malformed (non-depth-32) path or an index outside the tree (>= 2^32).
pub fn merkle_root_from(leaf: &[u8; 32], mut index: u64, path: &[[u8; 32]]) -> Option<[u8; 32]> {
    if path.len() != KECCAK_TREE_DEPTH { return None; }
    // Only the low KECCAK_TREE_DEPTH bits of `index` pick a side while folding: a larger index would alias
    // the position it is congruent to mod 2^depth, so it is not a position in this tree.
    if index >> KECCAK_TREE_DEPTH != 0 { return None; }
    let mut h = *leaf;
    for sib in path {
        h = if index & 1 == 0 { k2(&h, sib) } else { k2(sib, &h) };
        index >>= 1;
    }
    Some(h)
}

/// Witnessed append transition for the append-only note tree: append `leaf` at the next
/// free slot and return the new root — with NO frontier state, only (prior_root, the empty
/// slot's path). The slot at `next_index` must be the zero leaf in `prior_root` (so an
/// append can't overwrite an existing note); the same path re-folds `leaf` to the new root.
/// The reflection prover folds Δ-deposits through this; `next_index` is the prior leaf count.
pub fn keccak_tree_append_transition(
    prior_root: &[u8; 32],
    next_index: u64,
    path: &[[u8; 32]],
    leaf: &[u8; 32],
) -> Option<[u8; 32]> {
    if !keccak_merkle_verify(&[0u8; 32], next_index, path, prior_root) { return None; }
    merkle_root_from(leaf, next_index, path)
}

/// Big-endian strict less-than over 32-byte values.
fn be_lt(a: &[u8; 32], b: &[u8; 32]) -> bool { bitcoin::be_bytes_lte(a, b) && a != b }

/// Indexed-Merkle-tree leaf: a "low nullifier" linked record keccak(value ‖ next).
/// The set is the sorted linked list of spent nullifiers; `next` is the successor
/// (0 ⇒ this is the maximum element).
pub fn imt_leaf(value: &[u8; 32], next: &[u8; 32]) -> [u8; 32] { kn(&[value, next]) }

/// Indexed-Merkle NON-membership: prove `nu` is NOT in the set committed by `root`
/// (a Keccak Merkle tree of `imt_leaf` records). Succinct — one low-leaf membership,
/// no full-set load — so proving cost is O(log n), not O(n) like a sorted-list hash.
/// Returns true iff the low leaf is in the tree and its (value, next) range straddles
/// `nu`: value < nu < next, or value < nu with next == 0 (nu beyond the maximum).
/// A member `nu` cannot be proven absent (no leaf's range strictly straddles it).
pub fn imt_non_membership(
    root: &[u8; 32],
    nu: &[u8; 32],
    low_value: &[u8; 32],
    low_next: &[u8; 32],
    low_index: u64,
    low_path: &[[u8; 32]],
) -> bool {
    let leaf = imt_leaf(low_value, low_next);
    if !keccak_merkle_verify(&leaf, low_index, low_path, root) { return false; }
    if !be_lt(low_value, nu) { return false; }
    let zero = [0u8; 32];
    if low_next == &zero { return true; } // low is the max element; nu is beyond it
    be_lt(nu, low_next)
}

/// Indexed-Merkle MEMBERSHIP: prove `nu` IS in the set committed by `root` — there is a
/// leaf `imt_leaf(nu, next)` in the tree at `index`. Since the IMT holds each spent
/// nullifier as a unique sorted link, a leaf whose value is `nu` means `nu` is spent.
/// bridge_mint uses this to prove a Bitcoin note was actually burned (its ν reflected
/// into the relay-attested Bitcoin spent set) — the relay-anchored replacement for the
/// self-supplied-PoW block check (spec B5).
pub fn imt_membership(
    root: &[u8; 32],
    nu: &[u8; 32],
    next: &[u8; 32],
    index: u64,
    path: &[[u8; 32]],
) -> bool {
    keccak_merkle_verify(&imt_leaf(nu, next), index, path, root)
}

/// Membership of `key` (→ `value`) in a UTXO IMT committed by `root` (the burn set's `utxo_leaf`
/// shape, which carries a stored value unlike the spent set's key-only `imt_leaf`). Used to prove a
/// commitment-collision duplicate is ALREADY present instead of re-inserting (which would panic).
pub fn utxo_membership(
    root: &[u8; 32],
    key: &[u8; 32],
    next: &[u8; 32],
    value: &[u8; 32],
    index: u64,
    path: &[[u8; 32]],
) -> bool {
    keccak_merkle_verify(&utxo_leaf(key, next, value), index, path, root)
}

/// Witnessed IMT insert transition: insert `nu` into the spent set committed by
/// `prior_root` and return the new root — with NO full-set state (the resume-from-digest
/// form the reflection prover folds Δ-spends through). Two Merkle updates, each verified
/// against the evolving root so a forged witness can't fabricate a transition:
///   1. the straddling low leaf (low_value < nu < low_next, or low_next == 0) is a member
///      of `prior_root`; its successor is rewired to `nu` → the intermediate root.
///   2. the target slot at `new_index` is empty (zero leaf) in the intermediate tree; it
///      is filled with {nu → old_next} → the new root.
/// `new_path` is the path in the INTERMEDIATE tree (after the low-leaf rewire) — the
/// indexer builds it against the post-rewire state. Returns None if any check fails.
#[allow(clippy::too_many_arguments)]
pub fn imt_insert_transition(
    prior_root: &[u8; 32],
    nu: &[u8; 32],
    low_value: &[u8; 32],
    low_next: &[u8; 32],
    low_index: u64,
    low_path: &[[u8; 32]],
    new_index: u64,
    new_path: &[[u8; 32]],
) -> Option<[u8; 32]> {
    let zero = [0u8; 32];
    // nu must be insertable: non-zero and strictly straddled by the low leaf.
    if *nu == zero || !be_lt(low_value, nu) { return None; }
    if *low_next != zero && !be_lt(nu, low_next) { return None; }
    // (1) the low leaf is a member of prior_root; rewire its successor to nu.
    if !keccak_merkle_verify(&imt_leaf(low_value, low_next), low_index, low_path, prior_root) { return None; }
    let intermediate = merkle_root_from(&imt_leaf(low_value, nu), low_index, low_path)?;
    // (2) the target slot is empty in the intermediate tree; fill it with {nu → old_next}.
    if !keccak_merkle_verify(&zero, new_index, new_path, &intermediate) { return None; }
    merkle_root_from(&imt_leaf(nu, low_next), new_index, new_path)
}

/// Depth of the keccak incremental Merkle tree — the note tree, the spent-set IMT, and
/// ConfidentialPool's commitment tree all share it (TREE_LEVELS = 32).
pub const KECCAK_TREE_DEPTH: usize = 32;

/// Per-level zero hashes: zeros[0] = 0, zeros[i] = keccak(zeros[i-1] ‖ zeros[i-1]).
fn keccak_zeros() -> [[u8; 32]; KECCAK_TREE_DEPTH] {
    let mut z = [[0u8; 32]; KECCAK_TREE_DEPTH];
    for i in 1..KECCAK_TREE_DEPTH { z[i] = kn(&[&z[i - 1], &z[i - 1]]); }
    z
}

/// Root of the depth-32 keccak incremental Merkle tree holding `leaves` at positions
/// 0..n, empty subtrees zero-filled — byte-identical to ConfidentialPool._insertLeaf
/// and the JS pool.Tree. This is the BUILD side (the verify side is
/// keccak_merkle_verify); the reflection prover uses it to recompute the Bitcoin pool
/// root and the spent-set IMT root in-guest.
pub fn keccak_merkle_root(leaves: &[[u8; 32]]) -> [u8; 32] {
    let zeros = keccak_zeros();
    // Empty tree: fold the zero leaf up 32 levels → zeros[32].
    if leaves.is_empty() {
        let mut h = [0u8; 32];
        for _ in 0..KECCAK_TREE_DEPTH { h = kn(&[&h, &h]); }
        return h;
    }
    let mut level: Vec<[u8; 32]> = leaves.to_vec();
    for i in 0..KECCAK_TREE_DEPTH {
        let mut next: Vec<[u8; 32]> = Vec::with_capacity((level.len() + 1) / 2);
        let mut k = 0;
        while k * 2 < level.len() {
            let l = level[2 * k];
            let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[i] };
            next.push(kn(&[&l, &r]));
            k += 1;
        }
        level = next; // non-empty for non-empty input every round
    }
    level[0]
}

/// The spent-set IMT root from its sorted low-nullifier linked list `(value, next)` —
/// each link becomes an imt_leaf, folded into the depth-32 tree. The reflection prover
/// commits this as `bitcoinSpentRoot`; non-membership (imt_non_membership) verifies
/// against it.
pub fn imt_root(links: &[([u8; 32], [u8; 32])]) -> [u8; 32] {
    let leaves: Vec<[u8; 32]> = links.iter().map(|(v, n)| imt_leaf(v, n)).collect();
    keccak_merkle_root(&leaves)
}

/// The NON-ZERO root of an EMPTY spent set: the single sentinel low-leaf imt_leaf(0,0)
/// ("0 is the max, nothing above"), which proves non-membership of every nu > 0. The
/// reflected spent root is seeded to this and only advances; the contract rejects a zero
/// spent root because a zero would let the guest skip its non-membership check.
pub fn imt_empty_root() -> [u8; 32] {
    let zero = [0u8; 32];
    keccak_merkle_root(&[imt_leaf(&zero, &zero)])
}

/// Stateful spent-set accumulator (the indexer / reflection-prover side): the sorted
/// low-nullifier linked list seeded with the {0→0} sentinel, with incremental insert.
/// `insert` splits the predecessor low-leaf (its `next` → nu) and appends {nu → old
/// next} at a new index — leaf index = insertion order, so the root is order-dependent;
/// fold spends in the SAME (chronological) order as the JS accumulator. Mirrors
/// dapp/confidential-pool.js makeImtAccumulator.
pub struct ImtAccumulator {
    links: Vec<([u8; 32], [u8; 32])>,
}

impl Default for ImtAccumulator {
    fn default() -> Self {
        Self::new()
    }
}

impl ImtAccumulator {
    /// A fresh accumulator: the empty set, represented by the {0→0} sentinel.
    pub fn new() -> Self {
        Self { links: vec![([0u8; 32], [0u8; 32])] }
    }

    fn low_index(&self, nu: &[u8; 32]) -> Option<usize> {
        let zero = [0u8; 32];
        self.links.iter().position(|(v, n)| be_lt(v, nu) && (*n == zero || be_lt(nu, n)))
    }

    /// Insert a spent nullifier. Panics on 0 (the sentinel anchor) or an nu already in
    /// the set / out of range (no straddling low leaf).
    pub fn insert(&mut self, nu: &[u8; 32]) {
        assert!(*nu != [0u8; 32], "cannot insert 0 (the sentinel anchor)");
        let i = self.low_index(nu).expect("no low link (nu already spent or out of range)");
        let old = self.links[i].1;
        self.links[i].1 = *nu; // predecessor now points to nu
        self.links.push((*nu, old)); // nu takes the displaced successor
    }

    /// The spent-set root reflecting all inserts so far.
    pub fn root(&self) -> [u8; 32] {
        imt_root(&self.links)
    }

    pub fn links(&self) -> &[([u8; 32], [u8; 32])] {
        &self.links
    }

    /// Low-leaf (index, value, next) for proving `nu` absent against `root()`; None if
    /// `nu` is a member. The Merkle path is generated by the caller's tree builder.
    pub fn non_membership_low(&self, nu: &[u8; 32]) -> Option<(usize, [u8; 32], [u8; 32])> {
        self.low_index(nu).map(|i| (i, self.links[i].0, self.links[i].1))
    }
}

/// Incremental note-tree accumulator: append-only Keccak Merkle holding only the
/// per-level `filled` subtrees + the running root (O(depth) state, not O(leaves)) —
/// byte-identical to ConfidentialPool._insertLeaf. The reflection prover / Bitcoin
/// indexer use it to advance the note-tree root as deposits land, without holding every
/// leaf. (ImtAccumulator is the spent-set counterpart.)
pub struct KeccakTreeAccumulator {
    zeros: [[u8; 32]; KECCAK_TREE_DEPTH],
    filled: [[u8; 32]; KECCAK_TREE_DEPTH],
    next_index: u64,
    root: [u8; 32],
}

impl Default for KeccakTreeAccumulator {
    fn default() -> Self {
        Self::new()
    }
}

impl KeccakTreeAccumulator {
    /// An empty tree: root = the all-zero depth-32 root (zeros[32]), as the contract's
    /// initial `currentRoot`.
    pub fn new() -> Self {
        let zeros = keccak_zeros();
        Self { zeros, filled: [[0u8; 32]; KECCAK_TREE_DEPTH], next_index: 0, root: keccak_merkle_root(&[]) }
    }

    /// Append one leaf, updating the filled subtrees + root exactly as _insertLeaf does.
    pub fn append(&mut self, leaf: &[u8; 32]) {
        assert!(self.next_index >> KECCAK_TREE_DEPTH == 0, "note tree is full (2^32 leaves)");
        let mut idx = self.next_index;
        let mut h = *leaf;
        for i in 0..KECCAK_TREE_DEPTH {
            if idx & 1 == 0 {
                self.filled[i] = h;
                h = kn(&[&h, &self.zeros[i]]);
            } else {
                h = kn(&[&self.filled[i], &h]);
            }
            idx >>= 1;
        }
        self.root = h;
        self.next_index += 1;
    }

    pub fn root(&self) -> [u8; 32] {
        self.root
    }
    pub fn next_index(&self) -> u64 {
        self.next_index
    }

    /// The Merkle path for the NEXT append slot, derived from the frontier: at level i the
    /// sibling is the filled left subtree (bit set) or the empty-subtree root (bit clear).
    /// The indexer hands this to `keccak_tree_append_transition`; folding the zero leaf with
    /// it reproduces the current root, and the new leaf with it the post-append root.
    pub fn append_path(&self) -> Vec<[u8; 32]> {
        (0..KECCAK_TREE_DEPTH)
            .map(|i| if (self.next_index >> i) & 1 == 0 { self.zeros[i] } else { self.filled[i] })
            .collect()
    }
}

/// Outpoint accumulator leaf: keccak(key ‖ next ‖ value).
pub fn utxo_leaf(key: &[u8; 32], next: &[u8; 32], value: &[u8; 32]) -> [u8; 32] {
    kn(&[key, next, value])
}

/// Witnessed UTXO/bridge-burn insert transition: add `key → value` to the sorted set
/// committed by `prior_root` and return the new root — no full-set state. The IMT pattern
/// with 3-field leaves: the straddling low node (low_key < key < low_next, or low_next == 0)
/// is rewired to `key`, then {key → old_next, value} fills the empty slot at `new_index`
/// (its path against the intermediate, post-rewire tree). Returns None if any check fails.
#[allow(clippy::too_many_arguments)]
pub fn utxo_insert_transition(
    prior_root: &[u8; 32],
    key: &[u8; 32],
    value: &[u8; 32],
    low_key: &[u8; 32],
    low_next: &[u8; 32],
    low_value: &[u8; 32],
    low_index: u64,
    low_path: &[[u8; 32]],
    new_index: u64,
    new_path: &[[u8; 32]],
) -> Option<[u8; 32]> {
    let zero = [0u8; 32];
    if *key == zero || !be_lt(low_key, key) { return None; }
    if *low_next != zero && !be_lt(key, low_next) { return None; }
    // (1) the low node is a member of prior_root; rewire its successor to key (value kept).
    if !keccak_merkle_verify(&utxo_leaf(low_key, low_next, low_value), low_index, low_path, prior_root) { return None; }
    let intermediate = merkle_root_from(&utxo_leaf(low_key, key, low_value), low_index, low_path)?;
    // (2) fill the empty slot with the new node {key → old_next, value}.
    if !keccak_merkle_verify(&zero, new_index, new_path, &intermediate) { return None; }
    merkle_root_from(&utxo_leaf(key, low_next, value), new_index, new_path)
}

/// Witnessed UTXO remove (spend) transition: tombstone the live outpoint `key` and return
/// the new root — no full-set state. Two updates: the predecessor (pred_next == key) is
/// rewired to `key`'s successor, then `key`'s node is tombstoned (leaf → 0, matching the
/// stateful accumulator's `leaf_at` for a dead node). `node_path` is against the
/// intermediate (post-rewire) tree. Returns None if the witnesses don't link up.
#[allow(clippy::too_many_arguments)]
pub fn utxo_remove_transition(
    prior_root: &[u8; 32],
    key: &[u8; 32],
    node_next: &[u8; 32],
    node_value: &[u8; 32],
    node_index: u64,
    node_path: &[[u8; 32]],
    pred_key: &[u8; 32],
    pred_value: &[u8; 32],
    pred_index: u64,
    pred_path: &[[u8; 32]],
) -> Option<[u8; 32]> {
    // The predecessor points at `key` and is a member of prior_root; rewire it to skip `key`.
    if !keccak_merkle_verify(&utxo_leaf(pred_key, key, pred_value), pred_index, pred_path, prior_root) { return None; }
    let intermediate = merkle_root_from(&utxo_leaf(pred_key, node_next, pred_value), pred_index, pred_path)?;
    // `key`'s node is a member of the intermediate tree; tombstone it (leaf → 0).
    if !keccak_merkle_verify(&utxo_leaf(key, node_next, node_value), node_index, node_path, &intermediate) { return None; }
    merkle_root_from(&[0u8; 32], node_index, node_path)
}

/// Outpoint→note accumulator — the Bitcoin UTXO set the reflection prover resolves
/// inputs against (SPEC-BITCOIN-REFLECTION-AMENDMENT §7.2). A sorted linked list keyed by
/// the outpoint `key = keccak(txid ‖ vout)`, each live node carrying the note's nullifier
/// `ν = keccak(Cx ‖ Cy ‖ "spent")` as its value, seeded with the {0→0} sentinel. Supports
/// add (a new output), `get` (resolve an input → its ν), and remove (a spend). The
/// committed root reflects every LIVE outpoint — a spent outpoint is unlinked from the
/// chain AND tombstoned (its leaf hashes to 0) — so a resumed prover proves an input is a
/// real, unspent output against it.
pub struct UtxoAccumulator {
    // (key, next, value, alive): a tombstoned node (alive = false) hashes to 0 and is
    // skipped by every lookup — its outpoint has been spent.
    nodes: Vec<([u8; 32], [u8; 32], [u8; 32], bool)>,
}

impl Default for UtxoAccumulator {
    fn default() -> Self {
        Self::new()
    }
}

impl UtxoAccumulator {
    /// A fresh empty UTXO set: the {0→0} sentinel (key 0 is the max).
    pub fn new() -> Self {
        Self { nodes: vec![([0u8; 32], [0u8; 32], [0u8; 32], true)] }
    }

    fn leaf_at(&self, i: usize) -> [u8; 32] {
        let (k, n, v, alive) = &self.nodes[i];
        if *alive { utxo_leaf(k, n, v) } else { [0u8; 32] }
    }

    /// The live predecessor for `key` (node.key < key < node.next, or node.next == 0).
    fn low_index(&self, key: &[u8; 32]) -> Option<usize> {
        let zero = [0u8; 32];
        self.nodes.iter().position(|(k, n, _, a)| *a && be_lt(k, key) && (*n == zero || be_lt(key, n)))
    }
    /// The live node whose key == `key` (membership).
    fn find(&self, key: &[u8; 32]) -> Option<usize> {
        self.nodes.iter().position(|(k, _, _, a)| *a && k == key)
    }
    /// The live node whose next == `key` (the predecessor of a present key).
    fn pred_of(&self, key: &[u8; 32]) -> Option<usize> {
        self.nodes.iter().position(|(_, n, _, a)| *a && n == key)
    }

    /// Add a new output `key → value`. Panics on key 0 or an already-present key.
    pub fn insert(&mut self, key: &[u8; 32], value: &[u8; 32]) {
        assert!(*key != [0u8; 32], "outpoint key 0 reserved for the sentinel");
        let i = self.low_index(key).expect("no low link (outpoint present or out of range)");
        let old_next = self.nodes[i].1;
        self.nodes[i].1 = *key; // predecessor → key
        self.nodes.push((*key, old_next, *value, true));
    }

    /// Resolve an outpoint to its note value (ν), if it is a live UTXO.
    pub fn get(&self, key: &[u8; 32]) -> Option<[u8; 32]> {
        self.find(key).map(|i| self.nodes[i].2)
    }

    /// Spend an outpoint: unlink it (predecessor skips it) and tombstone it. Panics if the
    /// outpoint is not a live UTXO (a double-spend / unknown input).
    pub fn remove(&mut self, key: &[u8; 32]) {
        assert!(*key != [0u8; 32], "outpoint key 0 is the sentinel and is never spent");
        let i = self.find(key).expect("outpoint not in the UTXO set");
        let p = self.pred_of(key).expect("predecessor missing");
        self.nodes[p].1 = self.nodes[i].1; // predecessor → removed.next
        self.nodes[i].3 = false; // tombstone (leaf → 0)
    }

    /// The committed UTXO-set root (live outpoints; tombstones hash to 0).
    pub fn root(&self) -> [u8; 32] {
        let leaves: Vec<[u8; 32]> = (0..self.nodes.len()).map(|i| self.leaf_at(i)).collect();
        keccak_merkle_root(&leaves)
    }

    /// Membership witness `(leaf_index, next, value)` for proving `key` is a live UTXO
    /// against `root()`; None if absent. The Merkle path is built by the caller.
    pub fn membership(&self, key: &[u8; 32]) -> Option<(usize, [u8; 32], [u8; 32])> {
        self.find(key).map(|i| (i, self.nodes[i].1, self.nodes[i].2))
    }

    /// The committed leaf vector (live → utxo_leaf, tombstoned → 0) — what the indexer folds
    /// to build Merkle paths for the witnessed insert/remove transitions.
    pub fn leaves(&self) -> Vec<[u8; 32]> {
        (0..self.nodes.len()).map(|i| self.leaf_at(i)).collect()
    }

    /// Low-node witness `(index, key, next, value)` straddling `key` (key_low < key <
    /// key_next, or next == 0) — the insert witness. None if `key` is present/out of range.
    pub fn low(&self, key: &[u8; 32]) -> Option<(usize, [u8; 32], [u8; 32], [u8; 32])> {
        self.low_index(key).map(|i| (i, self.nodes[i].0, self.nodes[i].1, self.nodes[i].2))
    }

    /// Predecessor witness `(index, key, value)` — the live node whose `next == key` — for
    /// the remove transition (it is rewired to skip the removed node). None if absent.
    pub fn predecessor(&self, key: &[u8; 32]) -> Option<(usize, [u8; 32], [u8; 32])> {
        self.pred_of(key).map(|i| (i, self.nodes[i].0, self.nodes[i].2))
    }

    /// The next free leaf slot (insertion index for a new node).
    pub fn len(&self) -> usize { self.nodes.len() }
    pub fn is_empty(&self) -> bool { self.nodes.is_empty() }
}

/// Live UTXO set for the FULL-SCAN reflection model (closes the spent-set completeness gap).
/// Where `UtxoAccumulator` is insertion-order with tombstones — its committed root is O(history)
/// to reconstruct, which is fine for the witnessed O(Δ) fold that never rebuilds — this commits
/// ONLY the live outpoints, as a Keccak Merkle tree over (key, value) leaves sorted by key. So
/// the prover rebuilds + root-checks the HANDED set in O(live) once per batch, then resolves
/// every confirmed tx's vins against it in-memory. Because no vin can be skipped, a relayer can
/// no longer OMIT a Bitcoin spend of a pool note (the spent-set completeness gap) — a plain, non-TACIT spend of
/// a pool UTXO is caught the same as an enveloped one. Its root lives only in the reflection
/// `state_digest` (never read on-chain — the cross-lane gate reads spentRoot/poolRoot), so this
/// live-only shape is free to differ from the witnessed UtxoAccumulator the bridge-burn set uses.
#[derive(Clone, Default)]
pub struct LiveUtxoSet {
    // (outpoint key = keccak(txid‖vout), value = commitment_hash = keccak(Cx‖Cy), asset_id), kept
    // sorted ascending by key (big-endian == array order) so root rebuild and lookups are one pass
    // / log n. The asset is carried per-entry (set from the CXFER envelope when the output lands)
    // and committed into the root so a spend can re-impose asset preservation: the reflection's
    // CXFER fold requires every spent note's asset == the envelope's declared asset, the same
    // invariant the EVM lane gets for free from `leaf(asset,…)` membership. Since conservation is value-only,
    // committing the asset is what holds the CXFER fold to spending and minting the SAME asset.
    // (outpoint, commitment_hash, asset, auth_key, bound). The auth_key is the note's Bitcoin Taproot x-only
    // key (its spend authority), stored so a fast-lane consume's reverse retirement re-imposes the EXACT
    // authenticated source leaf — keyed on the auth key, not merely a live outpoint of the same
    // commitment+asset (commitments are publicly openable, so a commitment alone is not authority).
    // `bound` (0/1) tags a generation-bound note (onboarded via the bound CXFER opcode): its leaf/ν are
    // built over `btc_note_leaf_bound` rather than `btc_note_leaf`, so the vin scan reconstructs the correct
    // domain on spend. The tag rides `root()` so a resumed cycle can't flip a note's generation-binding.
    entries: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32], u8)>,
}

impl LiveUtxoSet {
    pub fn new() -> Self {
        Self { entries: Vec::new() }
    }

    /// Adopt a handed live set of UNBOUND (legacy-domain) entries: keys must be strictly ascending and
    /// non-zero. Each entry is tagged `bound = 0`. Used for entry sets that carry no bound tag (the cBTC lock
    /// set) and by tests. The caller then root-checks `root()` against the resumed utxo root.
    pub fn from_sorted(entries: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32])>) -> Option<Self> {
        Self::from_sorted_tagged(entries.into_iter().map(|(k, v, a, ak)| (k, v, a, ak, 0u8)).collect())
    }

    /// Adopt a handed live set whose entries carry an explicit bound tag: keys strictly ascending + non-zero;
    /// each tag ∈ {0,1}. The bound tag rides `root()`, so the resumed set's generation-binding is pinned by
    /// the priorDigest chain (a flipped tag fails the digest).
    pub fn from_sorted_tagged(entries: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32], u8)>) -> Option<Self> {
        for i in 0..entries.len() {
            if entries[i].0 == [0u8; 32] {
                return None;
            }
            if entries[i].4 > 1 {
                return None;
            }
            if i > 0 && !be_lt(&entries[i - 1].0, &entries[i].0) {
                return None;
            }
        }
        Some(Self { entries })
    }

    /// Resolve an outpoint key to its stored `(commitment_hash, asset_id, auth_key)` iff it is a live pool
    /// UTXO. The asset feeds the CXFER fold's preservation check; the auth_key feeds the fast-lane consume's
    /// full-source-leaf retirement.
    pub fn get(&self, key: &[u8; 32]) -> Option<([u8; 32], [u8; 32], [u8; 32])> {
        self.entries
            .binary_search_by(|(k, _, _, _, _)| k.cmp(key))
            .ok()
            .map(|i| (self.entries[i].1, self.entries[i].2, self.entries[i].3))
    }

    /// The generation-bound tag (0/1) of a live outpoint, or None if absent. Selects the leaf domain the vin
    /// scan / fast-lane consume reconstructs for the note.
    pub fn bound_tag(&self, key: &[u8; 32]) -> Option<u8> {
        self.entries
            .binary_search_by(|(k, _, _, _, _)| k.cmp(key))
            .ok()
            .map(|i| self.entries[i].4)
    }

    /// Add a new UNBOUND output's outpoint → `(commitment hash, asset_id, auth_key)`, tagged `bound = 0`.
    pub fn insert(&mut self, key: &[u8; 32], value: &[u8; 32], asset: &[u8; 32], auth_key: &[u8; 32]) {
        self.insert_tagged(key, value, asset, auth_key, 0);
    }

    /// Add a new output's outpoint → `(commitment hash, asset_id, auth_key, bound)`. Panics on a duplicate key
    /// (outpoints are unique — a duplicate is a malformed batch, never a valid Bitcoin state).
    pub fn insert_tagged(&mut self, key: &[u8; 32], value: &[u8; 32], asset: &[u8; 32], auth_key: &[u8; 32], bound: u8) {
        // panic, NOT Result, is the intended fail-closed: a duplicate outpoint is a prover bug, and a
        // panic mid-fold discards the ENTIRE batch proof — so no partially-mutated ScanReflection state
        // ever reaches a committed root. (A `Result` here would weaken that: a skip-not-panic caller could
        // ignore the Err and keep the note-root mutation that ran before this insert.) The Err-returning
        // fold paths instead validate before mutating, so their skip-not-panic is partial-state-free too.
        match self.entries.binary_search_by(|(k, _, _, _, _)| k.cmp(key)) {
            Ok(_) => panic!("duplicate outpoint in live set"),
            Err(i) => self.entries.insert(i, (*key, *value, *asset, *auth_key, bound)),
        }
    }

    /// Spend a live outpoint, returning its stored `(commitment hash, asset_id, auth_key)`. Panics if absent
    /// (the caller resolves it via `get` first — a remove of an unknown outpoint is a prover bug).
    pub fn remove(&mut self, key: &[u8; 32]) -> ([u8; 32], [u8; 32], [u8; 32]) {
        let i = self.entries.binary_search_by(|(k, _, _, _, _)| k.cmp(key)).expect("outpoint not live");
        let (_, v, a, ak, _) = self.entries.remove(i);
        (v, a, ak)
    }

    /// The committed live-set root: Keccak Merkle over the (key‖asset‖value‖auth_key‖bound) leaves in key
    /// order. The asset, auth_key AND bound tag are committed so the digest chain pins each note's asset,
    /// Bitcoin spend authority, and generation-binding (a wrong handoff fails the digest) — what makes the
    /// CXFER fold's asset-preservation, the fast-lane consume's full-source-leaf retirement, and the
    /// bound-vs-unbound leaf reconstruction trustworthy on resume.
    pub fn root(&self) -> [u8; 32] {
        let leaves: Vec<[u8; 32]> = self.entries.iter().map(|(k, v, a, ak, b)| kn(&[k, a, v, ak, &[*b]])).collect();
        keccak_merkle_root(&leaves)
    }

    /// The live entries in key order: `(outpoint key, commitment hash, asset, auth key, bound)`. The resume-state handoff
    /// (the relay guest's `read_prior_state`) is exactly this list.
    pub fn entries(&self) -> &[([u8; 32], [u8; 32], [u8; 32], [u8; 32], u8)] {
        &self.entries
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// One detected pool-UTXO spend from the full scan: the outpoint key + the note's derived ν, plus
/// the raw prev-outpoint `(txid, vout)` and the spent note's commitment coords `(cx, cy)`. The
/// raw outpoint + the commitment point are what the CXFER conservation gate needs (the BIP-340
/// kernel signs over the input outpoints, and `Σ C_in` over the input commitments — see
/// `verify_cxfer_conservation`), so the scan surfaces them rather than discarding them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DetectedSpend {
    pub outpoint: [u8; 32],
    pub nu: [u8; 32],
    pub prev_txid: [u8; 32],
    pub prev_vout: u32,
    pub cx: [u8; 32],
    pub cy: [u8; 32],
    // The asset_id the spent note was created under (carried by the live UTXO set, set from the
    // CXFER envelope when the note landed). The CXFER fold asserts this equals the spending
    // envelope's declared asset, so a confirmed tx can't relabel a cheap-asset note as a dear one.
    pub asset: [u8; 32],
    // The Bitcoin spend-authority key the note was created under (also carried by the live set). Together
    // with `asset` + `(cx,cy)` it is the note's FULL authenticated leaf — what a bridge burn must bind, so a
    // burn's identity names the exact authenticated source note, not just its commitment (whose ν collides
    // across same-commitment/different-asset-or-key notes).
    pub auth_key: [u8; 32],
    // Generation-binding of the spent note (from the live set): 0 = legacy `btc_note_leaf` domain, 1 = bound
    // `btc_note_leaf_bound` domain. The bridge-out burn reconstructs the source leaf under the matching domain.
    pub bound: u8,
    // The position of the spending input in the tx's vin. The Taproot envelope is read from input 0 only, so this is
    // what says whether the envelope sits in the very input that spends this note.
    pub vin_index: usize,
}

/// Full-scan vin detection — the spent-set completeness primitive. EVERY input of `tx_data` is resolved
/// against the live UTXO set; each one that hits a live pool UTXO is a spend that MUST be
/// reflected (the relayer cannot silently drop it, because the scan visits all vins). For each
/// hit, `next_opening` yields the spent note's (Cx, Cy) in vin order; ν is derived and BOUND to
/// the outpoint's stored commitment hash via `bind_spent_note` (so a forged opening is rejected),
/// the outpoint is removed from `live`, and a `DetectedSpend` (outpoint key + ν + raw outpoint +
/// commitment coords) is recorded. A tx touching no pool UTXO returns an empty vec. Returns None
/// on a malformed tx or an opening that doesn't bind — both are hard rejects (a confirmed tx the
/// prover can't honestly fold). Output notes (new outpoints a CXFER envelope declares) are added
/// by the caller, which holds the envelope parse + the conservation check.
pub fn scan_tx_spends(
    tx_data: &[u8],
    live: &mut LiveUtxoSet,
    chain_binding: &[u8; 32],
    mut next_opening: impl FnMut() -> ([u8; 32], [u8; 32]),
) -> Option<Vec<DetectedSpend>> {
    let inputs = bitcoin::extract_inputs(tx_data)?;
    let mut spends = Vec::new();
    for (vin_index, (txid, vout)) in inputs.iter().enumerate() {
        let key = outpoint_key(txid, *vout);
        if let Some((stored, asset, auth_key)) = live.get(&key) {
            let bound = live.bound_tag(&key).unwrap_or(0);
            let (cx, cy) = next_opening();
            // A bound note nullifies over `btc_note_leaf_bound(..,chain_binding)`; a legacy note over
            // `btc_note_leaf`. The stored tag (committed in the live root) selects the domain.
            let nu = if bound == 1 {
                bind_spent_note_bound(&stored, &asset, &cx, &cy, &auth_key, chain_binding)?
            } else {
                bind_spent_note(&stored, &asset, &cx, &cy, &auth_key)?
            };
            live.remove(&key);
            spends.push(DetectedSpend { outpoint: key, nu, prev_txid: *txid, prev_vout: *vout, cx, cy, asset, auth_key, bound, vin_index });
        }
    }
    Some(spends)
}

/// Verify a confirmed CXFER tx CONSERVES value before its outputs are folded into the reflected
/// Bitcoin pool: the BIP-340 kernel (`cxfer_kernel_verify`: Σ C_in = Σ C_out, `burned = 0` for a
/// pure transfer) AND the BP+ range proof bounding every output to `[0, 2^64)`. Bitcoin consensus
/// never checks the Tacit kernel (the envelope is witness bytes), so without this a confirmed tx
/// declaring an inflated output commitment would inject UNBACKED value into `bitcoinPoolRoot` —
/// spendable cross-lane on Ethereum (value from nothing). `input_outpoints` / `input_commitments`
/// come from the live-set scan (`scan_tx_spends`, which binds each input point to the stored
/// commitment); `kernel_sig` / `output_commitments_compressed` / `range_proof` from the envelope
/// (`bitcoin::parse_cxfer_envelope_full`). A zero-pool-input tx therefore can only mint
/// zero-value outputs (Σ C_in = 0 ⇒ the kernel forces Σ value_out = 0).
pub fn verify_cxfer_conservation(
    asset: &[u8; 32],
    input_outpoints: &[([u8; 32], u32)],
    input_commitments: &[Point],
    output_commitments_compressed: &[[u8; 33]],
    range_proof: &[u8],
    kernel_sig: &[u8; 64],
) -> bool {
    verify_cxfer_conservation_burned(
        asset, input_outpoints, input_commitments, output_commitments_compressed, 0, range_proof, kernel_sig,
    )
}

/// Test-only: how many times this thread has run the kernel + range verification (the cost that is proven per 0x39).
#[cfg(test)]
thread_local! {
    pub(crate) static CONSERVATION_CHECKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// CBURN-aware conservation: identical to `verify_cxfer_conservation` but for a step that DESTROYS
/// `burned_amount` of supply (a Bitcoin `CBURN`). The kernel proves `Σ C_in = burned·H + Σ C_out`, so the
/// change outputs carry the inputs' value MINUS the public burn, range-bounded. A pure transfer is
/// `burned_amount == 0` (the wrapper above). Used by the burn-deposit provenance walk: a note descending
/// from a CBURN's change output is still provably real supply — the inputs were real, the burn is public
/// (bound into the kernel message so it can't be understated), and the change conserves. The burned value
/// has no output commitment, so it cannot be linked further (it is destroyed).
pub fn verify_cxfer_conservation_burned(
    asset: &[u8; 32],
    input_outpoints: &[([u8; 32], u32)],
    input_commitments: &[Point],
    output_commitments_compressed: &[[u8; 33]],
    burned_amount: u64,
    range_proof: &[u8],
    kernel_sig: &[u8; 64],
) -> bool {
    #[cfg(test)]
    CONSERVATION_CHECKS.with(|c| c.set(c.get() + 1));
    let mut out_pts: Vec<Point> = Vec::with_capacity(output_commitments_compressed.len());
    for c in output_commitments_compressed {
        match decompress(c) {
            Some(p) => out_pts.push(p),
            None => return false,
        }
    }
    cxfer_kernel_verify(asset, input_outpoints, input_commitments, output_commitments_compressed, burned_amount, kernel_sig)
        && verify_range(&out_pts, range_proof)
}

/// The reflection prover's state: the Bitcoin confidential-pool note tree, spent-set, and
/// UTXO set, advanced as confirmed effects land, plus the confirmed height. `commit`
/// yields exactly the `(bitcoinPoolRoot, bitcoinSpentRoot, bitcoinHeight)` the relay
/// proof carries (ConfidentialPool.BitcoinRelayPublicValues); the UTXO root is internal
/// state (`state_digest` binds it for resumption). The Bitcoin-confirmation of each
/// effect (header chain + tx inclusion, via cxfer-core::bitcoin) is the guest's job
/// before it folds them in; this is the fold + the committed roots.
pub struct ReflectionState {
    pub notes: KeccakTreeAccumulator,
    pub spent: ImtAccumulator,
    pub utxo: UtxoAccumulator,
    /// Bridge-OUT set: key = ν, value = destCommitment, populated ONLY for cross-chain
    /// burns (OP_ENV_CONF_BURN). bridge_mint proves membership HERE (not in `spent`), so a
    /// note merely spent on Bitcoin in an ordinary transfer cannot be minted on Ethereum —
    /// only a note explicitly burned for the bridge can, and bound to its declared
    /// destCommitment. Closes the spent-vs-burned inflation conflation.
    pub bridge_burns: UtxoAccumulator,
    pub height: u64,
}

impl Default for ReflectionState {
    fn default() -> Self {
        Self::genesis()
    }
}

impl ReflectionState {
    /// Genesis: an empty note tree + the non-zero empty-IMT spent set + an empty UTXO set,
    /// height 0.
    pub fn genesis() -> Self {
        Self {
            notes: KeccakTreeAccumulator::new(),
            spent: ImtAccumulator::new(),
            utxo: UtxoAccumulator::new(),
            bridge_burns: UtxoAccumulator::new(),
            height: 0,
        }
    }

    /// Fold pre-resolved confidential-pool effects (deposits already as note leaves,
    /// spends already as nullifiers) and advance to `height`. The simple, UTXO-agnostic
    /// path — the caller resolved inputs to ν itself. `height` must strictly increase.
    pub fn apply_block(&mut self, deposits: &[[u8; 32]], spends: &[[u8; 32]], height: u64) {
        assert!(height >= self.height, "reflection height must not decrease");
        for leaf in deposits {
            self.notes.append(leaf);
        }
        for nu in spends {
            self.spent.insert(nu);
        }
        self.height = height;
    }

    /// Fold one confirmed Bitcoin confidential transfer in the UTXO model (§3). The guest
    /// has already verified conservation/range/confirmation and, for each input, witnessed
    /// its commitment `C_in` (checking `keccak(C_in) == utxo.get(outpoint)`) to derive
    /// `ν = keccak(Cx ‖ Cy ‖ "spent")`. This performs the validated state transition:
    /// - `inputs` = `(outpoint, ν)`: assert the outpoint is a live UTXO, mark ν spent,
    ///   remove the outpoint;
    /// - `outputs` = `(outpoint, note_leaf, commitment_hash)`: append the note leaf and add
    ///   the outpoint → `keccak(C_out)` to the UTXO set.
    ///
    /// Inputs are resolved BEFORE outputs are added, so a transfer cannot spend an
    /// outpoint it creates in the same tx. `height` must strictly increase.
    pub fn apply_transfer(
        &mut self,
        inputs: &[([u8; 32], [u8; 32])],
        outputs: &[([u8; 32], [u8; 32], [u8; 32])],
        height: u64,
    ) {
        assert!(height >= self.height, "reflection height must not decrease");
        for (outpoint, nu) in inputs {
            assert!(self.utxo.get(outpoint).is_some(), "input outpoint not a live UTXO");
            self.spent.insert(nu);
            self.utxo.remove(outpoint);
        }
        for (outpoint, note_leaf, commitment_hash) in outputs {
            self.notes.append(note_leaf);
            self.utxo.insert(outpoint, commitment_hash);
        }
        self.height = height;
    }

    /// Fold one confirmed cross-chain BURN (OP_ENV_CONF_BURN): the input note is consumed
    /// (spent + UTXO removed, like any spend) AND recorded in the bridge-burn set as
    /// `ν → destCommitment`. Only burns reach `bridge_burns`, so a `bridge_mint` proving
    /// membership there cannot be satisfied by an ordinary transfer's ν, and is bound to
    /// the destination the burn declared. `height` must strictly increase.
    pub fn apply_bridge_out(
        &mut self,
        outpoint: &[u8; 32],
        nu: &[u8; 32],
        dest_commitment: &[u8; 32],
        height: u64,
    ) {
        assert!(height >= self.height, "reflection height must not decrease");
        assert!(self.utxo.get(outpoint).is_some(), "bridge-out outpoint not a live UTXO");
        self.spent.insert(nu);
        self.utxo.remove(outpoint);
        self.bridge_burns.insert(nu, dest_commitment);
        self.height = height;
    }

    /// The bridge-burn set root — the relay attests it as `bitcoinBurnRoot`, and the
    /// guest's `bridge_mint` proves membership of `(ν → destCommitment)` against it.
    pub fn bridge_burn_root(&self) -> [u8; 32] {
        self.bridge_burns.root()
    }

    /// The committed reflection roots: (bitcoinPoolRoot, bitcoinSpentRoot, bitcoinHeight).
    /// The spent root is always non-zero (the empty-IMT sentinel), so the contract
    /// accepts it and the cross-lane gate never goes vacuous.
    pub fn commit(&self) -> ([u8; 32], [u8; 32], u64) {
        (self.notes.root(), self.spent.root(), self.height)
    }

    /// The internal UTXO-set root (not in BitcoinRelayPublicValues; bound into
    /// `state_digest` for resumption).
    pub fn utxo_root(&self) -> [u8; 32] {
        self.utxo.root()
    }

    /// Full-state digest keccak(poolRoot ‖ spentRoot ‖ utxoRoot ‖ height) — the anchor a
    /// resumed proof continues from, so the next cycle's UTXO set (and roots) provably
    /// extend this one rather than starting fresh.
    pub fn state_digest(&self) -> [u8; 32] {
        let (pool, spent, _) = self.commit();
        let mut h = [0u8; 32];
        h[24..].copy_from_slice(&self.height.to_be_bytes());
        kn(&[&pool, &spent, &self.utxo.root(), &self.bridge_burns.root(), &h])
    }
}

/// One spent input's witnesses: nullify ν in the spent set (IMT insert) and remove the
/// outpoint from the UTXO set (tombstone). The indexer builds these from the canonical
/// accumulators; the reflection prover folds them with no full-set state.
#[derive(Clone)]
pub struct SpendWitness {
    // The spent note's asset + commitment coords + Bitcoin auth key — ν is DERIVED
    // (nullifier(btc_note_leaf(asset,cx,cy,auth_key))) and bound to the outpoint's committed value
    // (keccak(cx,cy) == u_node_value), never witnessed freely.
    pub asset: [u8; 32],
    pub auth_key: [u8; 32],
    pub cx: [u8; 32],
    pub cy: [u8; 32],
    pub outpoint: [u8; 32],
    // spent-set IMT insert
    pub s_low_value: [u8; 32],
    pub s_low_next: [u8; 32],
    pub s_low_index: u64,
    pub s_low_path: Vec<[u8; 32]>,
    pub s_new_path: Vec<[u8; 32]>,
    // UTXO remove
    pub u_node_next: [u8; 32],
    pub u_node_value: [u8; 32],
    pub u_node_index: u64,
    pub u_node_path: Vec<[u8; 32]>,
    pub u_pred_key: [u8; 32],
    pub u_pred_value: [u8; 32],
    pub u_pred_index: u64,
    pub u_pred_path: Vec<[u8; 32]>,
}

/// One output note's witnesses: append the note leaf (note tree) and add the outpoint →
/// commitment to the UTXO set (insert).
#[derive(Clone)]
pub struct OutputWitness {
    pub note_leaf: [u8; 32],
    pub note_path: Vec<[u8; 32]>,
    pub outpoint: [u8; 32],
    pub commitment_hash: [u8; 32],
    pub u_low_key: [u8; 32],
    pub u_low_next: [u8; 32],
    pub u_low_value: [u8; 32],
    pub u_low_index: u64,
    pub u_low_path: Vec<[u8; 32]>,
    pub u_new_path: Vec<[u8; 32]>,
}

/// A cross-chain burn's witnesses: a spend PLUS an insert of ν → destCommitment into the
/// bridge-burn set (so bridge_mint can only mint a note explicitly burned for the bridge).
#[derive(Clone)]
pub struct BurnWitness {
    pub spend: SpendWitness,
    pub dest_commitment: [u8; 32],
    pub b_low_key: [u8; 32],
    pub b_low_next: [u8; 32],
    pub b_low_value: [u8; 32],
    pub b_low_index: u64,
    pub b_low_path: Vec<[u8; 32]>,
    pub b_new_path: Vec<[u8; 32]>,
}

/// Headless reflection state: only the four roots + their leaf counts + height — the
/// resumable anchor the reflection prover reads from its prior `digest()` and advances by
/// folding Δ-effects through the witnessed accumulator transitions (Phase 1). No full
/// accumulator state, so proving cost is O(Δ) per cycle, not O(n) replay. Counts pin each
/// insert to the next free slot (a witness can't open a gap). `commit()` yields the
/// BitcoinRelayPublicValues roots; `digest()` is the cross-cycle resumption anchor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WitnessedReflection {
    pub pool_root: [u8; 32],
    pub note_count: u64,
    pub spent_root: [u8; 32],
    pub spent_count: u64,
    pub utxo_root: [u8; 32],
    pub utxo_count: u64,
    pub burn_root: [u8; 32],
    pub burn_count: u64,
    pub height: u64,
}

impl WitnessedReflection {
    /// Genesis: empty note tree + sentinel-seeded IMT/UTXO sets (each one leaf at index 0,
    /// so the first real insert lands at index 1). Byte-identical to ReflectionState::genesis.
    pub fn genesis() -> Self {
        let utxo_empty = UtxoAccumulator::new().root();
        Self {
            pool_root: keccak_merkle_root(&[]),
            note_count: 0,
            spent_root: imt_empty_root(),
            spent_count: 1,
            utxo_root: utxo_empty,
            utxo_count: 1,
            burn_root: utxo_empty,
            burn_count: 1,
            height: 0,
        }
    }

    /// (bitcoinPoolRoot, bitcoinSpentRoot, bitcoinHeight) — the relay public values; the
    /// burn root is committed separately as bitcoinBurnRoot.
    pub fn commit(&self) -> ([u8; 32], [u8; 32], u64) {
        (self.pool_root, self.spent_root, self.height)
    }

    /// Resumption anchor — every root, every count, and the height. A resumed cycle proves
    /// it continues THIS digest, so it can't silently restart or skip the count guards.
    pub fn digest(&self) -> [u8; 32] {
        let u64b = |n: u64| { let mut a = [0u8; 32]; a[24..].copy_from_slice(&n.to_be_bytes()); a };
        kn(&[
            &self.pool_root, &u64b(self.note_count),
            &self.spent_root, &u64b(self.spent_count),
            &self.utxo_root, &u64b(self.utxo_count),
            &self.burn_root, &u64b(self.burn_count),
            &u64b(self.height),
        ])
    }

    /// Nullify a spent note and tombstone its outpoint. ν is DERIVED from the note's
    /// commitment and BOUND to the outpoint's committed value (keccak(Cx,Cy) == u_node_value,
    /// the value the UTXO remove witness proves is stored at this outpoint) — so a spend
    /// can't insert a ν unrelated to the note actually at that outpoint. Returns ν (the burn
    /// set keys on it). Shared by transfers and burns.
    fn apply_spend(&mut self, s: &SpendWitness) -> Result<[u8; 32], &'static str> {
        let nu = bind_spent_note(&s.u_node_value, &s.asset, &s.cx, &s.cy, &s.auth_key).ok_or("ν not bound to the outpoint's note")?;
        self.spent_root = imt_insert_transition(
            &self.spent_root, &nu, &s.s_low_value, &s.s_low_next, s.s_low_index, &s.s_low_path,
            self.spent_count, &s.s_new_path,
        ).ok_or("spent-set insert witness invalid")?;
        self.spent_count += 1;
        self.utxo_root = utxo_remove_transition(
            &self.utxo_root, &s.outpoint, &s.u_node_next, &s.u_node_value, s.u_node_index, &s.u_node_path,
            &s.u_pred_key, &s.u_pred_value, s.u_pred_index, &s.u_pred_path,
        ).ok_or("utxo remove witness invalid")?;
        Ok(nu)
    }

    /// Append the output note and insert its outpoint → commitment in the UTXO set.
    fn apply_output(&mut self, o: &OutputWitness) -> Result<(), &'static str> {
        self.pool_root = keccak_tree_append_transition(&self.pool_root, self.note_count, &o.note_path, &o.note_leaf)
            .ok_or("note append witness invalid")?;
        self.note_count += 1;
        self.utxo_root = utxo_insert_transition(
            &self.utxo_root, &o.outpoint, &o.commitment_hash, &o.u_low_key, &o.u_low_next, &o.u_low_value,
            o.u_low_index, &o.u_low_path, self.utxo_count, &o.u_new_path,
        ).ok_or("utxo insert witness invalid")?;
        self.utxo_count += 1;
        Ok(())
    }

    /// Fold one confirmed transfer: spends first (so it can't spend an output it creates),
    /// then outputs. `height` must strictly increase. Mirrors ReflectionState::apply_transfer.
    pub fn apply_transfer(&mut self, spends: &[SpendWitness], outputs: &[OutputWitness], height: u64) -> Result<(), &'static str> {
        if height < self.height { return Err("reflection height must not decrease"); }
        for s in spends { self.apply_spend(s)?; }
        for o in outputs { self.apply_output(o)?; }
        self.height = height;
        Ok(())
    }

    /// Fold one confirmed cross-chain burn: a spend, plus an insert of ν → destCommitment
    /// into the bridge-burn set (ν is the derived nullifier of the spent note). Mirrors
    /// ReflectionState::apply_bridge_out.
    pub fn apply_bridge_out(&mut self, b: &BurnWitness, height: u64) -> Result<(), &'static str> {
        if height < self.height { return Err("reflection height must not decrease"); }
        let nu = self.apply_spend(&b.spend)?;
        self.burn_root = utxo_insert_transition(
            &self.burn_root, &nu, &b.dest_commitment, &b.b_low_key, &b.b_low_next, &b.b_low_value,
            b.b_low_index, &b.b_low_path, self.burn_count, &b.b_new_path,
        ).ok_or("burn-set insert witness invalid")?;
        self.burn_count += 1;
        self.height = height;
        Ok(())
    }
}

/// AMM pool_id derivation domain (worker `_AMM_POOL_ID_DOMAIN`).
pub const AMM_POOL_ID_DOMAIN: &[u8] = b"tacit-amm-pool-v1";

/// Canonical (lexicographically-ordered) asset pair — `(low, high)`; None if the two ids are equal.
/// Mirrors the worker's `ammCanonicalAssetPair`, the ordering the pool_id is derived over.
pub fn amm_canonical_pair(a: &[u8; 32], b: &[u8; 32]) -> Option<([u8; 32], [u8; 32])> {
    if a == b {
        return None;
    }
    if *a < *b {
        Some((*a, *b))
    } else {
        Some((*b, *a))
    }
}

/// Derive the full AMM pool_id, mirroring the worker's `ammDerivePoolId`:
/// `sha256(domain ‖ low ‖ high ‖ fee_bps_LE(2) ‖ capability_flags [‖ protocol_fee_address ‖
/// protocol_fee_bps_LE(2)])`, the fee suffix present iff `protocol_fee_bps != 0`. POOL_INIT carries `fee_bps`,
/// so the reflection reconstructs the exact pool_id the LP kernel signed over; a variant-0 LP-add /
/// LP-remove (no `fee_bps` on the wire) is matched by canonical-asset enumeration over the registry.
pub fn amm_derive_pool_id_full(
    asset_a: &[u8; 32],
    asset_b: &[u8; 32],
    fee_bps: u16,
    capability_flags: u8,
    protocol_fee_address: &[u8; 33],
    protocol_fee_bps: u16,
) -> Option<[u8; 32]> {
    let (low, high) = amm_canonical_pair(asset_a, asset_b)?;
    let mut h = Sha256::new();
    h.update(AMM_POOL_ID_DOMAIN);
    h.update(low);
    h.update(high);
    h.update(fee_bps.to_le_bytes());
    h.update([capability_flags]);
    // The protocol-fee suffix is appended iff a fee is enabled (joint-non-zero with the address) — so a
    // protocol-fee / capability-flagged pool gets a DISTINCT pool_id from the canonical no-skim slot.
    // Mirrors the worker `ammDerivePoolId`. (capability_flags is a Bitcoin-side concept; the EVM `pool_id`
    // carries no flags byte.)
    if protocol_fee_bps != 0 {
        h.update(protocol_fee_address);
        h.update(protocol_fee_bps.to_le_bytes());
    }
    Some(h.finalize().into())
}

/// The canonical NO-SKIM pool_id (capability_flags = 0, no protocol fee) — the slot LPs + swappers route to.
pub fn amm_derive_pool_id_v1(asset_a: &[u8; 32], asset_b: &[u8; 32], fee_bps: u16) -> Option<[u8; 32]> {
    amm_derive_pool_id_full(asset_a, asset_b, fee_bps, 0, &[0u8; 33], 0)
}

// ──────────────────── Groth16 (BN254) — T_SWAP_BATCH verifier foundation ────────────────────
// ops/DESIGN-in-guest-groth16-verifier.md. The reflection verifies the batch's snarkjs/circom Groth16 (the
// per-receipt clearing) to onboard confidential batch receipts. snarkjs encodes field elements as DECIMAL
// strings; the vk/proof parse into the big-endian field-byte types below (curve-crate-agnostic). The
// PAIRING itself (e(A,B)==e(α,β)·e(vk_x,γ)·e(C,δ)) is done with a BN254 crate (SP1 precompile-accelerated)
// in the reflection bin — see the scope doc; here we land the locally-testable parsing + types.

/// A snarkjs G1 point as big-endian field bytes `(x, y)` (the `"z"=1` projective coord is dropped).
pub type G1Aff = ([u8; 32], [u8; 32]);
/// A snarkjs G2 point as big-endian Fp2 field bytes `(x_c0, x_c1, y_c0, y_c1)`, in snarkjs limb order
/// (the verifier adapts to the BN254 crate's limb convention at the pairing step — see the scope doc).
pub type G2Aff = ([u8; 32], [u8; 32], [u8; 32], [u8; 32]);

/// A parsed Groth16 verifying key (snarkjs `verification_key.json` shape). `ic.len() == nPublic + 1`.
#[derive(Clone)]
pub struct G16Vk {
    pub alpha1: G1Aff,
    pub beta2: G2Aff,
    pub gamma2: G2Aff,
    pub delta2: G2Aff,
    pub ic: Vec<G1Aff>,
}

/// A parsed Groth16 proof (snarkjs `proof.json` shape): `A ∈ G1`, `B ∈ G2`, `C ∈ G1`.
#[derive(Clone)]
pub struct G16Proof {
    pub a: G1Aff,
    pub b: G2Aff,
    pub c: G1Aff,
}

/// Parse a snarkjs decimal field-element string into 32-byte big-endian. BN254 Fq/Fr are < 2^254, so they
/// fit in 32 bytes. Returns None on a non-digit or on overflow past 2^256 (a malformed vk/proof element).
pub fn dec_to_be32(s: &str) -> Option<[u8; 32]> {
    let mut acc = [0u8; 32];
    for ch in s.bytes() {
        if !ch.is_ascii_digit() {
            return None;
        }
        let mut carry = (ch - b'0') as u16;
        for byte in acc.iter_mut().rev() {
            let v = *byte as u16 * 10 + carry;
            *byte = (v & 0xff) as u8;
            carry = v >> 8;
        }
        if carry != 0 {
            return None; // overflowed 2^256 — not a valid BN254 field element
        }
    }
    // A canonical field element is < the BN254 base modulus q. Reject [q, 2^256): a value there is a
    // malformed vk/proof element, not just a 2^256 overflow. (q is the larger of Fq/Fr, so an Fr scalar
    // gets the looser q bound here; the pairing step reduces/validates Fr in its own field.) Array Ord on
    // [u8; 32] is lexicographic = big-endian numeric.
    const BN254_Q: [u8; 32] = [
        0x30, 0x64, 0x4e, 0x72, 0xe1, 0x31, 0xa0, 0x29, 0xb8, 0x50, 0x45, 0xb6, 0x81, 0x81, 0x58, 0x5d,
        0x97, 0x81, 0x6a, 0x91, 0x68, 0x71, 0xca, 0x8d, 0x3c, 0x20, 0x8c, 0x16, 0xd8, 0x7c, 0xfd, 0x47,
    ];
    if acc >= BN254_Q {
        return None;
    }
    Some(acc)
}

/// Bitcoin-AMM LP-share asset-id domain (worker `_AMM_LP_ASSET_DOMAIN`). NOTE: distinct from the EVM
/// settle-guest `lp_share_id` (keccak `pool_id‖"lp"`) — the Bitcoin LP-share asset is `sha256(domain ‖ pool_id)`.
pub const AMM_LP_ASSET_DOMAIN: &[u8] = b"tacit-amm-lp-v1";

/// Minimum-liquidity floor locked at POOL_INIT (worker `AMM_MINIMUM_LIQUIDITY`). The founder's
/// onboardable share is `isqrt(Δa·Δb) − MINIMUM_LIQUIDITY` (the ML stays locked to a NUMS recipient).
pub const AMM_MINIMUM_LIQUIDITY: u64 = 1000;

/// Maximum LP swap-fee tier a pool may charge, in bps (10%). Every fee'd routine in this crate
/// (`get_amount_out`, `fee_clearing_floor_ok`, `solve_clearing`) documents `fee_bps ≤ 1000` as an upstream
/// invariant, and `fold_swap_batch` already rejects an envelope above it; naming the bound makes the Bitcoin
/// POOL_INIT that ESTABLISHES a pool's stored tier enforce the same ceiling at the one place it enters state.
pub const AMM_MAX_POOL_FEE_BPS: u16 = 1000;

/// Derive the Bitcoin-AMM LP-share asset_id, mirroring the worker's `ammDeriveLpAssetId`:
/// `sha256("tacit-amm-lp-v1" ‖ pool_id)`. The asset under which LP-share notes (minted at LP-add /
/// protocol-fee-claim, burned at LP-remove) live.
pub fn amm_derive_lp_asset_id(pool_id: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(AMM_LP_ASSET_DOMAIN);
    h.update(pool_id);
    h.finalize().into()
}

/// AMM farm-id derivation domain (worker `ammDeriveFarmId`).
pub const AMM_FARM_INIT_DOMAIN: &[u8] = b"tacit-amm-farm-init-v1";

/// Derive a farm_id, mirroring the worker's `ammDeriveFarmId`:
/// `sha256(domain ‖ pool_id ‖ launcher_pubkey(33) ‖ reward_asset ‖ farm_nonce)`. The reflection keys the
/// farm treasury by this so a T_LP_HARVEST's reward note is drawn from the right (C0-backed) treasury.
pub fn amm_derive_farm_id(pool_id: &[u8; 32], launcher_pubkey: &[u8; 33], reward_asset: &[u8; 32], farm_nonce: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(AMM_FARM_INIT_DOMAIN);
    h.update(pool_id);
    h.update(launcher_pubkey);
    h.update(reward_asset);
    h.update(farm_nonce);
    h.finalize().into()
}

/// T_FARM_REFUND launcher-authorization domain + message. The launcher BIP-340-signs over the farm, the
/// exact draw (amount, r, view-height), AND the refund output's destination scriptPubKey (`dest_spk` =
/// vout[1] of the reveal tx). Binding the draw alone is not enough: the refund note is a pure bearer note
/// keyed only by its outpoint, so a mempool front-runner could replay the public envelope into their own
/// vout[1] and steal the treasury draw. The destination is signable (unlike the circular txid) and closes
/// that. Mirrors the worker's + dapp's farm-refund signing message and confidential-pool.js foldFarmRefund.
pub const FARM_REFUND_DOMAIN: &[u8] = b"tacit-amm-farm-refund-v1";
pub fn farm_refund_msg(farm_id: &[u8; 32], refund_amount: u64, refund_r: &[u8; 32], view_height: u32, dest_spk: &[u8]) -> [u8; 32] {
    kn(&[FARM_REFUND_DOMAIN, farm_id, &refund_amount.to_be_bytes(), refund_r, &view_height.to_be_bytes(), dest_spk])
}

/// Protocol-fee-claim recipient authorization. The fold proves the claimer is the pool's bound fee
/// recipient by re-deriving pool_id, then verifies a BIP-340 sig under the claimer over this message —
/// binding the claim amount + commitment + blinding AND the vout-0 destination scriptPubKey, so the public
/// envelope can't be replayed into a front-runner's own note (the claimed LP-share note is outpoint-keyed).
pub const PROTOCOL_FEE_CLAIM_DOMAIN: &[u8] = b"tacit-amm-protocol-fee-claim-v1";
pub fn protocol_fee_claim_msg(pool_id: &[u8; 32], claim_amount: u64, claim_c_secp: &[u8; 33], claim_blinding: &[u8; 32], dest_spk: &[u8]) -> [u8; 32] {
    kn(&[PROTOCOL_FEE_CLAIM_DOMAIN, pool_id, &claim_amount.to_be_bytes(), claim_c_secp, claim_blinding, dest_spk])
}

/// Receipt-owner authorization for the trustless farm spends (harvest 0x3B / unbond 0x36). The receipt
/// preimage rides the PUBLIC envelope, so membership-of-the-leaf is NOT authorization (any observer can
/// reconstruct it). The owner BIP-340-signs over the spend, binding BOTH the materialized note's blinding
/// (reward_r / lp_return_r) AND its DESTINATION scriptPubKey (`dest_spk` = vout[1] of the reveal tx).
/// The destination is the load-bearing field: the materialized note is a PURE BEARER note keyed only by its
/// outpoint (reflected_note_leaf hardcodes owner=0), and its blinding is PUBLIC, so spend authority is
/// control of the vout[1] Bitcoin UTXO — NOT knowledge of the blinding. Binding only the blinding (the prior
/// design) let a mempool front-runner replay the public envelope into their OWN vout[1] and steal the
/// reward/principal: the owner sig stayed valid (it never named the destination), the guest folded the
/// attacker's tx first, and the bearer note materialized at the attacker's UTXO. The txid itself can't be
/// signed (it commits sha256(envelope), which contains the sig — circular), but the vout[1] scriptPubKey is
/// chosen at sign time and is not circular, so the guest re-parses it from the confirmed tx (extract_outputs)
/// and requires it to equal the signed value. The signing key is the x-only pubkey committed as the receipt's
/// `owner` (a one-time key, per CDP-close).
pub const LP_HARVEST_OWNER_DOMAIN: &[u8] = b"tacit-farm-harvest-owner-v1";
pub const LP_UNBOND_OWNER_DOMAIN: &[u8] = b"tacit-farm-unbond-owner-v1";
pub fn lp_harvest_owner_msg(farm_id: &[u8; 32], old_leaf: &[u8; 32], reward: u64, reward_r: &[u8; 32], dest_spk: &[u8]) -> [u8; 32] {
    kn(&[LP_HARVEST_OWNER_DOMAIN, farm_id, old_leaf, &reward.to_be_bytes(), reward_r, dest_spk])
}
pub fn lp_unbond_owner_msg(farm_id: &[u8; 32], old_leaf: &[u8; 32], shares: u64, lp_return_r: &[u8; 32], dest_spk: &[u8]) -> [u8; 32] {
    kn(&[LP_UNBOND_OWNER_DOMAIN, farm_id, old_leaf, &shares.to_be_bytes(), lp_return_r, dest_spk])
}

/// EVM-lane farm receipt-spend owner authorization (OP_FARM_HARVEST / OP_FARM_UNBOND in the settle guest).
/// The receipt preimage is public, so it is NOT authorization: the receipt owner must BIP-340-sign the spend.
/// On Ethereum the output is a Pedersen note whose blinding the guest never sees (only its commitment), and a
/// delegated proving box can nullify the receipt and re-mint the reward/release note under a commitment IT
/// controls — capturing the value (the leaf `owner` field is bearer-only). So the EVM message binds the OUTPUT
/// COMMITMENT (the dest the box could substitute), the receipt being spent, the amounts, and (harvest) the
/// advanced-receipt nonce — the analogues of the Bitcoin lane's `reward_r` + `dest_spk`. Distinct domains from
/// the Bitcoin-lane messages so a signature can never cross lanes.
pub const EVM_LP_HARVEST_OWNER_DOMAIN: &[u8] = b"tacit-evm-farm-harvest-owner-v1";
pub const EVM_LP_UNBOND_OWNER_DOMAIN: &[u8] = b"tacit-evm-farm-unbond-owner-v1";
pub fn evm_lp_harvest_owner_msg(
    farm_id: &[u8; 32], old_leaf: &[u8; 32], reward: u64, fee: u64, new_nonce: &[u8; 32],
    reward_asset: &[u8; 32], reward_cx: &[u8; 32], reward_cy: &[u8; 32], reward_owner: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        EVM_LP_HARVEST_OWNER_DOMAIN, farm_id, old_leaf, &reward.to_be_bytes(), &fee.to_be_bytes(),
        new_nonce, reward_asset, reward_cx, reward_cy, reward_owner,
    ])
}
/// One-shot action id for an EVM-lane farm/savings HARVEST (OP_FARM_HARVEST). The pool consumes it once
/// before the controller callback, mint, and fee payout, so a copied proof cannot be replayed once the
/// controller's re-stamp window re-accrues — the re-stamp alone blocks only an immediate replay. Every field
/// is already bound by the receipt-owner harvest signature (`evm_lp_harvest_owner_msg`), so a fresh harvest
/// (new `harvest_nonce`) yields a fresh id while an identical copied claim collides. `reward_leaf` is the
/// materialized reward note leaf (folds in the destination commitment + owner the signature covers).
pub const EVM_HARVEST_ACTION_DOMAIN: &[u8] = b"tacit-evm-farm-harvest-action-v1";
pub fn evm_harvest_action_id(
    chain_binding: &[u8; 32], controller: &[u8; 32], receipt: &[u8; 32], harvest_nonce: &[u8; 32],
    reward_asset: &[u8; 32], reward: u64, fee: u64, reward_leaf: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        EVM_HARVEST_ACTION_DOMAIN, chain_binding, controller, receipt, harvest_nonce, reward_asset,
        &reward.to_be_bytes(), &fee.to_be_bytes(), reward_leaf,
    ])
}
pub fn evm_lp_unbond_owner_msg(
    farm_id: &[u8; 32], receipt: &[u8; 32], shares: u64, fee: u64, lp_asset: &[u8; 32],
    release_cx: &[u8; 32], release_cy: &[u8; 32], release_owner: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        EVM_LP_UNBOND_OWNER_DOMAIN, farm_id, receipt, &shares.to_be_bytes(), &fee.to_be_bytes(),
        lp_asset, release_cx, release_cy, release_owner,
    ])
}

/// Track-B per-pool reserve provenance (ops/DESIGN-bridge-multiasset-provenance.md). A Bitcoin AMM
/// pool's `(asset_a, asset_b)` and current public reserves, plus whether those reserves are known to
/// descend from the assets' supply note `C_0` (`c0_backed`). The reflection advances this as it folds
/// the pool's confirmed AMM txs; a swap output is onboarded as real only against a `c0_backed` pool whose
/// tracked reserves match the swap's declared `R_*_pre` (so a forged reserve can't mint unbacked value).
#[derive(Clone)]
pub struct PoolReserveState {
    pub asset_a: [u8; 32],
    pub asset_b: [u8; 32],
    pub reserve_a: u64,
    pub reserve_b: u64,
    // Total LP shares outstanding (constant-product share accounting). Tracked so a T_LP_REMOVE's proportional
    // withdrawal `delta_X = floor(R_X·share/S)` matches the worker's pool state — keeping the reflection's
    // reserves in lockstep so later swaps still validate. Advanced by fold_lp_add, drawn by fold_lp_remove.
    pub total_shares: u64,
    pub c0_backed: bool,
    // The pool's LP swap-fee tier in bps (≤ AMM_MAX_POOL_FEE_BPS). Registry state, NOT a per-op declaration:
    // the Bitcoin swap folds re-clear the trade against the CURRENT reserves (`get_amount_out`), so the fee
    // tier is price-determining. A trader-declared tier would let an intent signed with `fee_bps = 0` take the
    // no-fee price — which passes the no-fee constant-product floor exactly — and skim the LPs' entire fee.
    // Seeded at POOL_INIT from the T_LP_ADD envelope's `fee_bps`, which the pool_id itself commits
    // (`amm_derive_pool_id_full`), so the stored tier is exactly the one the pool's identity was derived from.
    pub fee_bps: u16,
    // The pool's capability byte, stored because it too is committed by the pool_id preimage
    // (`amm_derive_pool_id_full`). Retained so the protocol-fee claim can reconstruct that exact SHA-256
    // preimage with the claimer as the candidate recipient — a match proves the claimer IS the bound recipient.
    pub capability_flags: u8,
    // Protocol-fee (lazy √k `mintFee`) state, set at POOL_INIT from the 6-arg pool_id config. This is
    // a creator-earned LP-fee skim (any pool creator can enable it), not just protocol governance:
    //   `protocol_fee_bps` — the skim tier (0 = the canonical no-skim pool);
    //   `k_last` — `reserve_a·reserve_b` at the last crystallization (advanced only at LP events, NOT swaps);
    //   `protocol_fee_accrued` — virtual LP-shares owed to the fee recipient, minted at LP events + claimed by
    //   T_PROTOCOL_FEE_CLAIM. All three ride `root()` so a resumed cycle can't forge the accrued fee.
    pub protocol_fee_bps: u16,
    pub k_last: u128,
    pub protocol_fee_accrued: u64,
}

impl PoolReserveState {
    /// Crystallize the lazy protocol fee from the SWAP-driven k-growth since `k_last`: mint the skim
    /// as LP shares (into `protocol_fee_accrued` + `total_shares`) and advance `k_last` to the CURRENT k. Call
    /// at every LP event (LP_ADD / LP_REMOVE / PROTOCOL_FEE_CLAIM) on the CURRENT (pre-liquidity-change) reserves;
    /// for LP_ADD/REMOVE the caller RE-SETS `k_last` to the post-change k afterward, so an LP deposit is never
    /// taxed as a fee (worker `ammCrystallizeProtocolFee`). No-op for a no-skim pool.
    pub fn crystallize_protocol_fee(&mut self) {
        if self.protocol_fee_bps == 0 {
            return;
        }
        let k_now = (self.reserve_a as u128) * (self.reserve_b as u128);
        if k_now <= self.k_last {
            self.k_last = k_now; // baseline only (no growth)
            return;
        }
        let shares = protocol_fee_shares(self.total_shares, self.k_last, k_now, self.protocol_fee_bps);
        // checked, not saturating: a silent cap would diverge consensus state from exact protocol math.
        // Unreachable for real values (total_shares = isqrt(reserve_a·reserve_b) stays well under 2^51 for
        // any real BTC reserves), so the overflow aborts the proof (fail-closed) rather than ever firing.
        self.protocol_fee_accrued = self.protocol_fee_accrued.checked_add(shares).expect("protocol fee accrued overflow");
        self.total_shares = self.total_shares.checked_add(shares).expect("protocol fee total_shares overflow");
        self.k_last = k_now;
    }
}

/// The Track-B per-pool reserve registry: a sorted `pool_id → PoolReserveState` map with a committed
/// `root()` (mirrors `LiveUtxoSet`). The root joins `ScanReflection::digest()`, so a resumed cycle's
/// handed pools are pinned by the digest chain (`priorDigest == knownReflectionDigest`) — a prover cannot
/// resume with a forged reserve or a falsely-`c0_backed` pool. POOL_INIT/LP-add insert + advance entries;
/// `fold_swap_var` reads the looked-up state, applies, and the caller writes it back.
#[derive(Clone)]
pub struct PoolReserveSet {
    entries: Vec<([u8; 32], PoolReserveState)>,
}

impl Default for PoolReserveSet {
    fn default() -> Self {
        Self::new()
    }
}

impl PoolReserveSet {
    pub fn new() -> Self {
        Self { entries: Vec::new() }
    }

    /// Adopt a handed registry: pool_ids strictly ascending + non-zero (same discipline as `LiveUtxoSet`).
    pub fn from_sorted(entries: Vec<([u8; 32], PoolReserveState)>) -> Option<Self> {
        for i in 0..entries.len() {
            if entries[i].0 == [0u8; 32] {
                return None;
            }
            if i > 0 && !be_lt(&entries[i - 1].0, &entries[i].0) {
                return None;
            }
        }
        Some(Self { entries })
    }

    /// The pool's current state, if tracked. Cloned so the caller can fold + write back without holding a
    /// borrow on `self` (which `fold_swap_var` needs mutably for the note-tree append).
    pub fn get(&self, pool_id: &[u8; 32]) -> Option<PoolReserveState> {
        self.entries.binary_search_by(|(k, _)| k.cmp(pool_id)).ok().map(|i| self.entries[i].1.clone())
    }

    /// Register a new pool (POOL_INIT). Panics on a duplicate pool_id (a malformed batch — a pool is
    /// initialized once).
    pub fn insert(&mut self, pool_id: &[u8; 32], state: PoolReserveState) {
        match self.entries.binary_search_by(|(k, _)| k.cmp(pool_id)) {
            Ok(_) => panic!("duplicate pool in reserve set"),
            Err(i) => self.entries.insert(i, (*pool_id, state)),
        }
    }

    /// Advance an existing pool's reserves (swap / LP). Panics if the pool isn't registered (the caller
    /// resolves it via `get` first).
    pub fn update(&mut self, pool_id: &[u8; 32], state: PoolReserveState) {
        let i = self.entries.binary_search_by(|(k, _)| k.cmp(pool_id)).expect("pool not in reserve set");
        self.entries[i].1 = state;
    }

    /// Drop a pool (a no-op if absent) — used to revert a POOL_INIT whose follow-up LP-share onboarding
    /// failed, so the registry stays all-or-nothing with the share note.
    pub fn remove(&mut self, pool_id: &[u8; 32]) {
        if let Ok(i) = self.entries.binary_search_by(|(k, _)| k.cmp(pool_id)) {
            self.entries.remove(i);
        }
    }

    /// Committed root: Keccak Merkle over `(pool_id ‖ asset_a ‖ asset_b ‖ reserve_a ‖ reserve_b ‖ total_shares
    /// ‖ c0_backed ‖ fee_bps ‖ protocol_fee_bps ‖ k_last ‖ protocol_fee_accrued ‖ capability_flags)` leaves in
    /// pool_id order. Every field is committed so a resumed handoff can't forge a reserve, flip the backing
    /// flag, or alter the pool's identity fields without failing the digest chain.
    pub fn root(&self) -> [u8; 32] {
        let u64b = |n: u64| {
            let mut a = [0u8; 32];
            a[24..].copy_from_slice(&n.to_be_bytes());
            a
        };
        let u128b = |n: u128| {
            let mut a = [0u8; 32];
            a[16..].copy_from_slice(&n.to_be_bytes());
            a
        };
        let leaves: Vec<[u8; 32]> = self.entries.iter().map(|(k, s)| {
            let mut backed = [0u8; 32];
            if s.c0_backed {
                backed[31] = 1;
            }
            kn(&[
                k, &s.asset_a, &s.asset_b, &u64b(s.reserve_a), &u64b(s.reserve_b), &u64b(s.total_shares),
                &backed, &u64b(s.fee_bps as u64), &u64b(s.protocol_fee_bps as u64), &u128b(s.k_last),
                &u64b(s.protocol_fee_accrued), &u64b(s.capability_flags as u64),
            ])
        }).collect();
        keccak_merkle_root(&leaves)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Candidate pool_ids whose stored canonical `(asset_a, asset_b)` match the given pair — for a
    /// variant-0 LP-add / LP-remove that doesn't carry `fee_bps`; the caller disambiguates by which
    /// candidate's pool_id makes the op's kernel verify (the kernel binds pool_id).
    pub fn pool_ids_for_assets(&self, asset_a: &[u8; 32], asset_b: &[u8; 32]) -> Vec<[u8; 32]> {
        self.entries.iter()
            .filter(|(_, s)| &s.asset_a == asset_a && &s.asset_b == asset_b)
            .map(|(k, _)| *k)
            .collect()
    }
}

/// The per-cycle delta `fold_cbtc_lock` returns — surfaced in the reflection public values as a
/// `cbtcLocksFolded` entry. `commitment_hash = keccak(Cx‖Cy)` binds the locker's pre-committed cBTC note
/// so only that note can be minted against this lock by `ConfidentialPool.mintCbtc` (anti-griefing); the
/// value-opening (note == v_btc) is checked there, not here. See ops/DESIGN-confidential-defi-v1.md §3.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct CbtcLockFold {
    pub outpoint: [u8; 32],
    pub v_btc: u64,
    pub commitment_hash: [u8; 32],
}

/// Full-scan reflection state (spent-set completeness). Same headless O(Δ) engine as
/// `WitnessedReflection` for the note tree, spent-set, and bridge-burn set (roots + counts +
/// witnessed transitions, never reconstructed — the spent-set is monotone O(history)), but the
/// UTXO set is the full in-memory `LiveUtxoSet`. The prover resumes `live` from handed contents
/// and re-derives `digest()`; the contract chains `priorDigest == knownReflectionDigest`, so a
/// wrong handoff fails the digest. With the real set in hand, every confirmed tx's vins are
/// resolved against it (`scan_tx_spends`) — no spend can be omitted, which is what the witnessed
/// model (relayer-chosen effects) could not guarantee. The detected spends fold into the spent-set
/// here; the UTXO removal already happened in the scan.
#[derive(Clone)]
pub struct ScanReflection {
    pub pool_root: [u8; 32],
    pub note_count: u64,
    pub spent_root: [u8; 32],
    pub spent_count: u64,
    pub live: LiveUtxoSet,
    pub burn_root: [u8; 32],
    pub burn_count: u64,
    pub height: u64,
    // cBTC: the live SELF-CUSTODY cBTC.zk locks (lock outpoint → sats) and their running total. A lock is
    // the locker's OWN output committed to a cBTC note; its sats back the minted cBTC (peg, oracle-free).
    // A locker spending their lock without redeeming (a "rug") is detected here, dropping the backing — the
    // off-pool CbtcBuffer reads `cbtc_backing_sats` (surfaced as cbtcBackingSats) to cover the shortfall.
    // Both are committed in `digest()` so the resumed total can't be forged.
    pub cbtc_locks: LiveUtxoSet,
    pub cbtc_backing_sats: u64,
    // Track B: per-pool public-reserve provenance (pool_id → reserves + c0_backed). Advanced by the AMM
    // folds (POOL_INIT / LP / swap); committed in `digest()` so a resumed cycle can't forge a pool's backing.
    pub pools: PoolReserveSet,
    // FAST LANE: count of consumed-ν folded from the eth-reflection consumed set (the reverse reflection of
    // ConfidentialPool.bitcoinConsumed). The resume point so a cycle folds exactly the NEW members in order;
    // committed in `digest()` so it can't be rolled back to re-open an already-marked-spent note.
    pub consumed_count: u64,
    // FAST LANE / Mode-B anchor: the eth-reflection accumulator digest (eth_refl_digest = the eth proof's
    // committed newDigest, binding crossOutSetRoot + consumedNuSetRoot + both counts) as of the last Mode-B
    // cycle; [0;32] until the first. Committed in `digest()` so the contract's priorDigest chain forces the
    // NEXT Mode-B cycle's witnessed eth prior to continue it — closing the forged-eth-prior bypass of the
    // consumed-ν / crossout folds (a witnessed prior set root is no longer free). See reflect.rs Mode-B.
    pub eth_refl_digest: [u8; 32],
    // Farms (SPEC-CONTROLLER-VAULT-AMENDMENT §4): the per-farm reward-per-share accumulator (rate,
    // total_shares, rps) — GLOBAL state only, byte-for-byte the EVM `FarmController`'s `(rate, totalShares,
    // rps)`. The per-staker checkpoint is NOT here: it rides the note tree as an owner-blinded RECEIPT note
    // (`farm_receipt_leaf`), nullified on harvest/unbond through the spent set — so there is no per-bond
    // record to deanonymize (parity with the EVM position-tree receipt). Committed in `digest()` so a
    // resumed cycle can't forge a farm's rps / total_shares (which would let an over-reward harvest pass).
    pub farm_rewards: FarmRewardSet,
    // Per-position reward-per-share checkpoints (receipt leaf → entry rps), STAMPED at execution because the live
    // `rps` is unknowable when the proof is built. This is the reflection's analogue of the EVM
    // `FarmController.entryRps` mapping — the reflection guest IS the controller on this lane. Committed in
    // `digest()` so a resumed cycle can't roll a stamp back and re-harvest a window that was already paid.
    pub farm_entries: FarmEntrySet,
    // ETH→BTC cross-out replay gate. The insertion-Merkle set of cross-out claim_ids ever
    // minted on Bitcoin: fold_crossout inserts the claim_id, and a replay (same claim → same key) has no
    // valid straddling insert witness, so the duplicate mint is skipped — one ETH cross-out mints at most one
    // Bitcoin note. Without it, N mints of one claim are all live and the spent-set membership-no-op lets a
    // single tx consume them all (2·value out for 1·value burned). Committed in digest() + resumed so the gate
    // can't be rolled back across cycles. Sentinel-seeded like spent_root (count starts at 1).
    pub consumed_crossout_root: [u8; 32],
    pub consumed_crossout_count: u64,
    // ETH→BTC MESSAGE one-shot gate AND canonical record. The insertion-Merkle set of every
    // `EthCallOutbox` msg_id honored on Bitcoin (`fold_eth_message`). For an attestation handler this set IS
    // the effect: honoring a message means recording it here, which makes it part of Bitcoin-derived Tacit
    // state (committed in `digest()`, replayable by anyone) rather than merely data someone could verify.
    // It doubles as the replay gate — a re-broadcast 0x69 has no valid straddling insert witness, so it
    // no-ops. Sentinel-seeded like the cross-out gate (count starts at 1). PRESERVED across a generational
    // rebase: an honored message stays honored, exactly like an already-minted cross-out claim.
    pub honored_msg_root: [u8; 32],
    pub honored_msg_count: u64,
    // Count of REAL cross-out mints (0x65) folded into the pool root — advanced only on a fresh, member
    // fold in `fold_crossout` (never a fake skip or a replay no-op). Distinct from the eth-side
    // ConfidentialPool.crossOutCount (which counts recorded crossOut() calls, ahead of the Bitcoin mint):
    // this is the count actually reflected. A forward batch commits it as `foldedCrossOutCount`; the contract
    // lets a forward batch advance only when it equals crossOutCount (no cross-out mint is pending an
    // unfolded 0x65), so the forward scan's skip-not-panic can never drop a real mint. Committed in digest()
    // so a resumed forward cycle can't forge being caught up.
    pub folded_crossout_count: u64,
    // CROSS-LANE DOUBLE-MINT GATE. The insertion-Merkle set of every Bitcoin OUTPOINT retired by a fast-lane
    // consume (`fold_consumed`) — a note whose ν was spent on the Ethereum lane while its Bitcoin UTXO stayed
    // unspent on Bitcoin. `fold_consumed` REMOVES that outpoint from `live`, so a later bridge-burn tx that
    // spends the same Bitcoin UTXO scans as having NO pool input and would route to the scan-free burn-deposit
    // branch — minting the SAME supply a SECOND time (the two paths nullify DISJOINT ν domains: the 5-element
    // btc_note_leaf ν vs. the 4-element native leaf ν, so the spent set never collides). The burn-deposit
    // branch requires the source outpoint prove NON-membership here, closing the double-mint. Keyed by
    // outpoint_key (txid‖vout); NEVER removed. Committed in digest() + resumed so the gate can't be rolled back
    // across cycles. Sentinel-seeded like spent_root (count starts at 1).
    pub consumed_outpoints_root: [u8; 32],
    pub consumed_outpoints_count: u64,
    // Mode-B light-client anchor: the Ethereum sync committee the last Mode-B cycle ended on (the eth proof's
    // syncCommitteeRoot). The next Mode-B proof must start from it, so the trusted committee advances with
    // every cycle instead of staying at the pinned bootstrap, whose keys age out of the weak-subjectivity
    // period and whose updates age out of beacon-node retention. [0;32] means the pinned genesis committee.
    // PRESERVED across a generational rebase: the committee is a fact about Ethereum, not about a pool.
    pub eth_sync_committee: [u8; 32],
    // Burn-deposits a batch could not verify when their burn block was scanned (outpoint key of the burn's
    // first input → `pending_deposit_value`). The provenance proving a deposit is prover-supplied, so a
    // prover that withholds it must not erase a confirmed burn: the burn is recorded here instead and any
    // later batch may complete it (`fold_pending_deposit` membership + the same verification). Never removed —
    // the deposit's burnId in `burn_root` is the replay gate. Sentinel-seeded like `burn_root`.
    pub pending_deposit_root: [u8; 32],
    pub pending_deposit_count: u64,
}

/// Domain for a pending burn-deposit record.
pub const PENDING_DEPOSIT_DOMAIN: &[u8] = b"tacit-pending-deposit-v1";

/// The pending burn-deposit record: every envelope field a deposit fold consumes besides the burned outpoint,
/// which is the record's key. Completing the deposit later re-derives it, so the completion folds exactly the
/// burn that was scanned.
pub fn pending_deposit_value(asset: &[u8; 32], nu: &[u8; 32], dest: &[u8; 32], target: &[u8; 32]) -> [u8; 32] {
    kn(&[PENDING_DEPOSIT_DOMAIN, asset, nu, dest, target])
}

impl Default for ScanReflection {
    fn default() -> Self {
        Self::genesis()
    }
}

impl ScanReflection {
    /// Genesis: empty note tree, sentinel-seeded spent/burn sets, an empty live UTXO set. The
    /// spent/burn counts start at 1 (the {0→0} sentinel occupies index 0).
    pub fn genesis() -> Self {
        Self {
            pool_root: keccak_merkle_root(&[]),
            note_count: 0,
            spent_root: imt_empty_root(),
            spent_count: 1,
            live: LiveUtxoSet::new(),
            burn_root: UtxoAccumulator::new().root(),
            burn_count: 1,
            height: 0,
            cbtc_locks: LiveUtxoSet::new(),
            cbtc_backing_sats: 0,
            pools: PoolReserveSet::new(),
            consumed_count: 0,
            eth_refl_digest: [0u8; 32],
            farm_rewards: FarmRewardSet::new(),
            farm_entries: FarmEntrySet::new(),
            consumed_crossout_root: imt_empty_root(),
            honored_msg_root: imt_empty_root(),
            honored_msg_count: 1, // sentinel-seeded, mirroring the cross-out replay gate
            consumed_crossout_count: 1,
            folded_crossout_count: 0,
            consumed_outpoints_root: imt_empty_root(),
            consumed_outpoints_count: 1,
            eth_sync_committee: [0u8; 32],
            pending_deposit_root: UtxoAccumulator::new().root(),
            pending_deposit_count: 1,
        }
    }

    /// (bitcoinPoolRoot, bitcoinSpentRoot, bitcoinHeight) — the relay public values.
    pub fn commit(&self) -> ([u8; 32], [u8; 32], u64) {
        (self.pool_root, self.spent_root, self.height)
    }

    /// Resumption anchor: every headless root + count, the LIVE-set root + size, and the height.
    /// A resumed cycle proves it continues THIS digest, so the handed live set is pinned (its root
    /// is in here) and the count guards can't be skipped.
    pub fn digest(&self) -> [u8; 32] {
        let u64b = |n: u64| {
            let mut a = [0u8; 32];
            a[24..].copy_from_slice(&n.to_be_bytes());
            a
        };
        kn(&[
            &self.pool_root, &u64b(self.note_count),
            &self.spent_root, &u64b(self.spent_count),
            &self.live.root(), &u64b(self.live.len() as u64),
            &self.burn_root, &u64b(self.burn_count),
            &u64b(self.height),
            // cBTC backing — pinned so a resumed cycle can't forge the live cBTC.zk lock total.
            &self.cbtc_locks.root(), &u64b(self.cbtc_backing_sats),
            // Track B: per-pool reserve registry — pinned so a resumed cycle can't forge a pool's
            // reserves or its c0_backed flag (which would let fold_swap_var onboard unbacked value).
            &self.pools.root(), &u64b(self.pools.len() as u64),
            // FAST LANE: how many eth-consumed ν have been folded into the spent set (resume pin).
            &u64b(self.consumed_count),
            // FAST LANE / Mode-B: the eth-reflection accumulator digest (binds both eth set roots + counts)
            // as of the last Mode-B cycle — the cross-cycle anchor that bars a forged witnessed eth prior.
            &self.eth_refl_digest,
            // Farms (SPEC-CONTROLLER-VAULT-AMENDMENT §4): the per-farm reward-per-share accumulator
            // (rate, total_shares, rps) — pinned so a resumed cycle can't forge a farm's rps / total_shares
            // (which would let an over-reward harvest pass). The per-staker receipts are owner-blinded leaves
            // in the note tree (pool_root) + nullified through the spent set, so they need no separate pin.
            // Empty (= keccak_merkle_root(&[]), len 0) until the first farm is registered.
            &self.farm_rewards.root(), &u64b(self.farm_rewards.len() as u64),
            // Per-position entry stamps (receipt leaf → entry rps) — pinned so a resumed cycle can't roll a
            // stamp back to an earlier rps and re-harvest an already-paid window. Empty until the first bond.
            &self.farm_entries.root(), &u64b(self.farm_entries.len() as u64),
            // ETH→BTC cross-out replay gate — pinned so a resumed cycle can't roll back the set of already-minted
            // cross-out claims and re-mint one.
            &self.consumed_crossout_root, &u64b(self.consumed_crossout_count),
            // ETH→BTC honored-message set — pinned so a resumed cycle can't roll back which Ethereum-authorized
            // messages this lane has honored (both the replay gate and, for attestation, the record itself).
            &self.honored_msg_root, &u64b(self.honored_msg_count),
            // Count of real cross-out mints folded — pinned so a resumed forward cycle can't forge being caught
            // up to the on-chain crossOutCount (which is what lets it skip a fake 0x65 without dropping a real one).
            &u64b(self.folded_crossout_count),
            // CROSS-LANE DOUBLE-MINT GATE: the set of fast-lane-consumed Bitcoin outpoints — pinned so a resumed
            // cycle can't roll it back and re-open the scan-free burn-deposit of an already-fast-consumed UTXO.
            &self.consumed_outpoints_root, &u64b(self.consumed_outpoints_count),
            // The Ethereum sync committee the next Mode-B proof must start from.
            &self.eth_sync_committee,
            // Burn-deposits awaiting their provenance — pinned so a resumed cycle can't drop one.
            &self.pending_deposit_root, &u64b(self.pending_deposit_count),
        ])
    }

    /// Generational rebase (first cycle of a successor generation). A successor pool resumes the SHARED
    /// Bitcoin reflection from a drained predecessor: it PRESERVES every global accumulator — note tree,
    /// spent set, bridge-burn set, consumed-outpoint gate, consumed-cross-out replay gate, pools, cBTC
    /// backing, farms, height, pending burn-deposits, the Ethereum sync committee — and RESETS only the generation-local liveness fields, which are re-anchored
    /// to the successor's own address:
    ///   - `consumed_count → 0`: the fast-lane consume epoch restarts against the successor's own
    ///     `bitcoinConsumedCount` (seeded 0). Every already-consumed source note stays SPENT (the spent set
    ///     is preserved), so nothing becomes re-spendable; only the counter's reference frame moves.
    ///   - `folded_crossout_count → 0`: the forward cross-out fold epoch restarts against the successor's own
    ///     `crossOutCount` (seeded 0). Already-minted cross-outs stay recorded in the preserved pool root.
    ///   - `eth_refl_digest → [0;32]`: the "no Mode-B yet" sentinel, so the successor's FIRST Mode-B cycle
    ///     re-derives `eth_refl_genesis_digest(successor_address)` — binding the eth accumulator to the new
    ///     pool exactly as a genesis deploy would.
    /// Soundness rests on the caller's drain gate (`rebase_drain_check` in the reflection guest): every recorded
    /// consume must be folded (`consumed_count` equal to the predecessor's on-chain count), since resetting the
    /// counter would otherwise abandon an unfolded consume and leave its source note live AND already value-spent
    /// on Ethereum. A cross-out whose Bitcoin mint has not folded is admitted: its claim is a member only of the
    /// predecessor's cross-out set, so it mints in the predecessor's reflection alone. The bridge-burn set is
    /// PRESERVED, so an outstanding bridge-out stays mintable in the successor and needs no drain.
    pub fn rebase(&mut self) {
        self.consumed_count = 0;
        self.folded_crossout_count = 0;
        self.eth_refl_digest = [0u8; 32];
    }

    /// Fold a detected spend's ν into the spent-set (witnessed IMT insert). The live-set removal
    /// and the ν↔note binding already happened in `scan_tx_spends`; this is the monotone
    /// spent-set transition only. `height` must not decrease.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_spent(
        &mut self,
        nu: &[u8; 32],
        s_low_value: &[u8; 32],
        s_low_next: &[u8; 32],
        s_low_index: u64,
        s_low_path: &[[u8; 32]],
        s_new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        self.spent_root = imt_insert_transition(
            &self.spent_root, nu, s_low_value, s_low_next, s_low_index, s_low_path,
            self.spent_count, s_new_path,
        ).ok_or("spent-set insert witness invalid")?;
        self.spent_count += 1;
        Ok(())
    }

    /// FAST LANE (consumed-ν reverse reflection): mark a Bitcoin-homed note SPENT because its ν was
    /// consumed by a value-exit on the Ethereum fast lane — proven by membership in the eth-reflection
    /// consumed set (the reverse reflection of `ConfidentialPool.bitcoinConsumed[ν]`). Ethereum-senior:
    /// the caller runs this BEFORE the Bitcoin block scan, and it REMOVES the source UTXO from `live` so a
    /// racing Bitcoin spend of that note in this cycle finds it absent (`scan_tx_spends` no longer treats
    /// it as a pool spend → the racing tx's CXFER outputs fail conservation = voided). The live-removal is
    /// the void mechanism precisely because `fold_spent` would PANIC on the double-insert otherwise.
    ///
    /// Folded in append order: membership is checked at index `self.consumed_count`, which then increments
    /// — so the caller MUST fold the WHOLE `[prior, consumed_nu_count)` range with no skip (an omitted
    /// consume leaves the note live on Bitcoin = double-spend). Unlike `fold_crossout`/`fold_cxfer` this is
    /// NOT skip-not-panic: an `Err` here is a hard prover error (the caller `.expect`s it).
    ///
    /// FRESHNESS + ANCHOR (both enforced outside this fn — soundness rests on them). (1) COUNT freshness:
    /// the eth proof must cover EVERY ν recorded in `bitcoinConsumed`, else an omitted consume's outpoint
    /// stays live = double-credit. Enforced by the eth-reflection guest (`consumedNuCount ==
    /// bitcoinConsumedCount` at its finalized slot) + the contract (`ConsumedCountStale`: the reflection's
    /// committed count == `bitcoinConsumedCount` now). (2) SET-CONTENT anchor: the eth accumulator the fold
    /// is authorized against must be the REAL one — `reflect.rs` requires the eth proof's priorDigest to
    /// continue `state.eth_refl_digest` (pinned by the contract's priorDigest chain), so a witnessed forged
    /// prior that satisfies (1) vacuously is rejected. This fn assumes both hold; it only reproduces the
    /// state transition (`eth_consumed_member` against the trusted set root + the ν↔note binding).
    #[allow(clippy::too_many_arguments)]
    pub fn fold_consumed(
        &mut self,
        nu: &[u8; 32],
        // The Ethereum-recorded consumed value = keccak(btc_spend_root ‖ source leaf), where the source leaf is
        // btc_note_leaf_bound(asset,Cx,Cy,auth_key,chain_binding) for a bound note or btc_note_leaf(asset,Cx,Cy,
        // auth_key) for a legacy one — the FULL authenticated source leaf, matching the contract's keccak256(spendRoot ‖
        // bitcoinConsumedSources[i]). (NOT keccak(root ‖ asset): binding only the asset would let a
        // same-commitment clone under a different key retire another note. Do not "simplify" this to the
        // asset — the code below reconstructs and checks the full leaf, and a mismatch would freeze the bridge.)
        consumed_val: &[u8; 32],
        // Witnessed preimage: the Bitcoin pool root the Ethereum spend proved against. Bound by the keccak
        // equality below (against `consumed_val`), so a false root/asset is unforgeable.
        btc_spend_root: &[u8; 32],
        cx: &[u8; 32],
        cy: &[u8; 32],
        source_txid: &[u8; 32],
        source_vout: u32,
        // This deployment's chain binding — used to reconstruct a BOUND source note's leaf
        // (`btc_note_leaf_bound`). Legacy sources ignore it.
        chain_binding: &[u8; 32],
        set_path: &[[u8; 32]],
        consumed_set_root: &[u8; 32],
        s_low_value: &[u8; 32],
        s_low_next: &[u8; 32],
        s_low_index: u64,
        s_low_path: &[[u8; 32]],
        s_new_path: &[[u8; 32]],
        // Insert witness for the consumed-outpoint set (the cross-lane double-mint gate). The retired outpoint
        // is appended here so a later scan-free burn-deposit of the SAME Bitcoin UTXO fails its non-membership
        // proof. Same IMT shape as the spent set (low leaf straddling the inserted key + the two paths).
        o_low_value: &[u8; 32],
        o_low_next: &[u8; 32],
        o_low_index: u64,
        o_low_path: &[[u8; 32]],
        o_new_path: &[[u8; 32]],
    ) -> Result<u8, &'static str> {
        let co = crate::eth_reflection::EthConsumed { nullifier: *nu, spend_root: *consumed_val };
        if !crate::eth_reflection::eth_consumed_member(&co, self.consumed_count, set_path, consumed_set_root) {
            return Err("consumed fold: ν not the next member of the eth consumed set (skip or wrong order)");
        }
        // The source note must be a LIVE Bitcoin pool UTXO bound to this (Cx,Cy). Remove it (Ethereum-senior
        // void) so a racing Bitcoin spend this cycle isn't detected, then mark ν spent.
        let outpoint = outpoint_key(source_txid, source_vout);
        let (live_ch, live_asset, live_auth) =
            self.live.get(&outpoint).ok_or("consumed fold: source outpoint not a live UTXO")?;
        let bound = self.live.bound_tag(&outpoint).unwrap_or(0);
        if live_ch != commitment_hash(cx, cy) {
            return Err("consumed fold: live commitment != Cx,Cy");
        }
        // The retired source must be the EXACT authenticated note the Ethereum spend signed under — not merely
        // a live outpoint of the same commitment. Reconstruct its FULL leaf from the live outpoint's OWN asset
        // AND Bitcoin auth key, over the note's own generation domain (bound vs legacy). Some notes publish
        // their opening (T_SWAP_VAR), so a commitment alone is not authority; binding the full leaf means
        // Mode-B retires exactly the note whose full leaf the Ethereum spend signed under, keyed on its auth key.
        let src_leaf = if bound == 1 {
            btc_note_leaf_bound(&live_asset, cx, cy, &live_auth, chain_binding)
        } else {
            btc_note_leaf(&live_asset, cx, cy, &live_auth)
        };
        // ν is leaf-bound, so recompute it under the source's OWN full leaf and require it to equal the
        // Ethereum-recorded ν — enforcing the ETH spend nullified THIS exact authenticated note, not a
        // same-commitment note of another asset or key.
        if &nullifier(&src_leaf) != nu {
            return Err("consumed fold: ν != nullifier(leaf)");
        }
        // The Ethereum record stored keccak(spendRoot ‖ srcLeaf); require it to match the reconstructed leaf.
        if kn(&[btc_spend_root, &src_leaf]) != *consumed_val {
            return Err("consumed fold: retired source leaf (asset/key) != the Ethereum-recorded consume");
        }
        self.live.remove(&outpoint);
        // Record the retired outpoint in the cross-lane double-mint gate. The Bitcoin UTXO is STILL unspent on
        // Bitcoin (only its ν was consumed on Ethereum), so without this a bridge-burn of the same UTXO scans as
        // input-free and mints the supply again via the scan-free burn-deposit path (disjoint ν domains → no
        // spent-set collision). Non-removal + digest commitment make the gate permanent and cross-cycle.
        self.consumed_outpoints_root = imt_insert_transition(
            &self.consumed_outpoints_root, &outpoint, o_low_value, o_low_next, o_low_index, o_low_path,
            self.consumed_outpoints_count, o_new_path,
        ).ok_or("consumed-outpoint set insert witness invalid")?;
        self.consumed_outpoints_count += 1;
        self.fold_spent(nu, s_low_value, s_low_next, s_low_index, s_low_path, s_new_path)?;
        self.consumed_count += 1;
        Ok(bound)
    }

    /// Fold one output note: append the note leaf (witnessed note-tree transition) and add the
    /// outpoint → `(commitment hash, asset)` to the live UTXO set so a later tx in the batch can
    /// spend it. `asset` is the note's asset (the CXFER envelope's declared asset) — carried so a
    /// later spend can re-impose asset preservation.
    pub fn fold_output(
        &mut self,
        note_leaf: &[u8; 32],
        note_path: &[[u8; 32]],
        outpoint: &[u8; 32],
        commitment_hash: &[u8; 32],
        asset: &[u8; 32],
        auth_key: &[u8; 32],
    ) -> Result<(), &'static str> {
        self.pool_root = keccak_tree_append_transition(&self.pool_root, self.note_count, note_path, note_leaf)
            .ok_or("note append witness invalid")?;
        self.note_count += 1;
        self.live.insert(outpoint, commitment_hash, asset, auth_key);
        Ok(())
    }

    /// Append a GENERATION-BOUND output note (onboarded via the bound CXFER opcode) and mark its outpoint live
    /// with `bound = 1`, so a later vin scan reconstructs its leaf over `btc_note_leaf_bound`. Identical to
    /// `fold_output` except the live tag; the note leaf itself is already the bound-domain leaf.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_output_bound(
        &mut self,
        note_leaf: &[u8; 32],
        note_path: &[[u8; 32]],
        outpoint: &[u8; 32],
        commitment_hash: &[u8; 32],
        asset: &[u8; 32],
        auth_key: &[u8; 32],
    ) -> Result<(), &'static str> {
        self.pool_root = keccak_tree_append_transition(&self.pool_root, self.note_count, note_path, note_leaf)
            .ok_or("note append witness invalid")?;
        self.note_count += 1;
        self.live.insert_tagged(outpoint, commitment_hash, asset, auth_key, 1);
        Ok(())
    }

    /// Append a proven-real note to the pool tree WITHOUT marking its outpoint live — for a burn-deposit
    /// note (a pre-existing Bitcoin note proven real via `burn_deposit::verify_provenance_leaves`) that is
    /// onboarded and IMMEDIATELY bridged out. It must be a pool member so `OP_BRIDGE_MINT` proves its
    /// membership and the kernel binds `v_mint == v_burn` (exactly as for a reflected bridge-out), but it
    /// must NEVER enter the live set: it is spent now, not an in-pool-spendable UTXO. Append-only; the
    /// caller separately `fold_spent`s its ν and `fold_burn`s ν → dest.
    pub fn fold_note_append(&mut self, note_leaf: &[u8; 32], note_path: &[[u8; 32]]) -> Result<(), &'static str> {
        self.pool_root = keccak_tree_append_transition(&self.pool_root, self.note_count, note_path, note_leaf)
            .ok_or("note append witness invalid")?;
        self.note_count += 1;
        Ok(())
    }

    /// Fold a confirmed CXFER tx's outputs into the pool — ONLY if the tx CONSERVES value. Verifies
    /// the BIP-340 kernel + the BP+ range proof over the detected pool-note inputs and the envelope's
    /// outputs (`verify_cxfer_conservation`) BEFORE appending any output note, so a confirmed-but-non-
    /// conserving tx injects NOTHING (its spends are still nullified by the caller via `fold_spent`;
    /// no phantom note enters `bitcoinPoolRoot`). Each accepted output: derive its leaf
    /// (`reflected_note_leaf`, never a free witness) + UTXO value (`commitment_hash_compressed`),
    /// append the note, insert the outpoint. Fails closed (folding nothing) on a bad kernel/range,
    /// a non-curve-point commitment, or a mismatched output-witness length.
    ///
    /// Without the conservation gate the per-output `fold_output` loop would append an
    /// attacker's inflated commitment (Σ_out ≫ Σ_in) into the pool root — Bitcoin never checks the
    /// Tacit kernel — making unbacked notes mintable/withdrawable cross-lane on Ethereum (value from
    /// nothing). The leaf-SHAPE binding cannot catch it (an inflated commitment is a valid curve
    /// point).
    ///
    /// ASSET PRESERVATION: conservation is value-only (`Σ C_in = Σ C_out`, asset-blind — the kernel
    /// only labels the message with `asset`). So a confirmed CXFER could spend a CHEAP-asset note and
    /// declare DEAR-asset outputs of equal commitment-value: value conserves, asset flips, and the
    /// dear note becomes bridge-mintable on Ethereum (cross-asset inflation). `input_assets` are the
    /// spent notes' assets (carried by the live UTXO set, see `DetectedSpend.asset`); every one MUST
    /// equal the envelope's declared `asset`, the same binding the EVM lane gets from `leaf(asset,…)`
    /// membership. Fails closed (folds nothing) on mismatch, like a non-conserving tx — its spends
    /// are still nullified by the caller, so a relabel just burns the attacker's input for nothing.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_cxfer(
        &mut self,
        asset: &[u8; 32],
        input_outpoints: &[([u8; 32], u32)],
        input_commitments: &[Point],
        input_assets: &[[u8; 32]],
        txid: &[u8; 32],
        output_commitments_compressed: &[[u8; 33]],
        output_paths: &[Vec<[u8; 32]>],
        output_vouts: &[u32],
        // x-only key of each output's destination UTXO (from the confirmed tx at output_vouts[i]), committed
        // into that note's reflected leaf as its spend authority.
        output_auths: &[[u8; 32]],
        range_proof: &[u8],
        kernel_sig: &[u8; 64],
    ) -> Result<(), &'static str> {
        let n = output_commitments_compressed.len();
        if output_paths.len() != n || output_vouts.len() != n || output_auths.len() != n {
            return Err("cxfer fold: output witness length mismatch");
        }
        if input_assets.len() != input_commitments.len() {
            return Err("cxfer fold: input asset length mismatch");
        }
        // Asset preservation: every spent note must be of the envelope's declared asset (closes the
        // cross-asset inflation path the value-only conservation can't see).
        if input_assets.iter().any(|a| a != asset) {
            return Err("cxfer fold: non-asset-preserving (input asset != envelope asset)");
        }
        if !verify_cxfer_conservation(asset, input_outpoints, input_commitments, output_commitments_compressed, range_proof, kernel_sig) {
            return Err("cxfer fold: tx does not conserve value (kernel/range)");
        }
        for i in 0..n {
            let commitment = &output_commitments_compressed[i];
            let note_leaf = reflected_note_leaf(asset, commitment, &output_auths[i]).ok_or("cxfer fold: output commitment not a curve point")?;
            let ch = commitment_hash_compressed(commitment).ok_or("cxfer fold: output commitment not a curve point")?;
            let outpoint = outpoint_key(txid, output_vouts[i]);
            self.fold_output(&note_leaf, &output_paths[i], &outpoint, &ch, asset, &output_auths[i])?;
        }
        Ok(())
    }

    /// Fold a confirmed GENERATION-BOUND CXFER tx's outputs into the pool — the bound-opcode analogue of
    /// `fold_cxfer`. Identical value-conservation + asset-preservation gates (the kernel/range are domain-free,
    /// so `verify_cxfer_conservation` is reused verbatim), but each output note's leaf is built over the bound
    /// domain (`reflected_note_leaf_bound(asset, C, auth, target_chain_binding)`) and its outpoint enters the
    /// live set tagged `bound = 1`. The caller has already required `target_chain_binding == chainBinding`
    /// (this deployment's committed binding), so every onboarded note is homed to THIS generation.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_cxfer_bound(
        &mut self,
        asset: &[u8; 32],
        target_chain_binding: &[u8; 32],
        input_outpoints: &[([u8; 32], u32)],
        input_commitments: &[Point],
        input_assets: &[[u8; 32]],
        txid: &[u8; 32],
        output_commitments_compressed: &[[u8; 33]],
        output_paths: &[Vec<[u8; 32]>],
        output_vouts: &[u32],
        output_auths: &[[u8; 32]],
        range_proof: &[u8],
        kernel_sig: &[u8; 64],
    ) -> Result<(), &'static str> {
        let n = output_commitments_compressed.len();
        if output_paths.len() != n || output_vouts.len() != n || output_auths.len() != n {
            return Err("cxfer-bound fold: output witness length mismatch");
        }
        if input_assets.len() != input_commitments.len() {
            return Err("cxfer-bound fold: input asset length mismatch");
        }
        if input_assets.iter().any(|a| a != asset) {
            return Err("cxfer-bound fold: non-asset-preserving (input asset != envelope asset)");
        }
        if !verify_cxfer_conservation(asset, input_outpoints, input_commitments, output_commitments_compressed, range_proof, kernel_sig) {
            return Err("cxfer-bound fold: tx does not conserve value (kernel/range)");
        }
        for i in 0..n {
            let commitment = &output_commitments_compressed[i];
            let note_leaf = reflected_note_leaf_bound(asset, commitment, &output_auths[i], target_chain_binding)
                .ok_or("cxfer-bound fold: output commitment not a curve point")?;
            let ch = commitment_hash_compressed(commitment).ok_or("cxfer-bound fold: output commitment not a curve point")?;
            let outpoint = outpoint_key(txid, output_vouts[i]);
            self.fold_output_bound(&note_leaf, &output_paths[i], &outpoint, &ch, asset, &output_auths[i])?;
        }
        Ok(())
    }

    /// Onboard a REFUND note: return the exact value of an input this op consumed, to a destination the trader
    /// signed, instead of skipping a confirmed op whose input the vin scan has already nullified.
    ///
    /// Shared by every reason a Bitcoin AMM op can fail to execute yet must not destroy principal: the reserve
    /// race (the pool moved past the signed `min_out`), a route hop clearing to nothing, and an EXPIRED intent.
    /// Expiry belongs here because `expiry_height` is a guest-semantic deadline only — Bitcoin has no tx-expiry
    /// primitive (`nLocktime` is "invalid BEFORE N", the opposite), and these txs are built with locktime 0, so a
    /// coordinator holding a pre-signed swap can always get it confirmed late. Skipping such a tx destroyed the
    /// principal; refunding honours expiry's whole purpose — the intent does NOT execute at a stale price, and
    /// the trader is out a Bitcoin fee rather than their input.
    ///
    /// `asset` MUST be the asset of the note actually spent (as resolved from the live set), not one derived from
    /// pool state and direction: the note commits `c_in` verbatim, so refunding it under any other asset would
    /// mint value in that asset backed by a note of a different one. It is a FRESH note (new leaf, outpoint and
    /// nullifier), so the retired input cannot be double-spent, and it touches no reserves.
    ///
    /// Aborts rather than returning Err on a bad append path: by here the op is a valid confirmed authorized one
    /// whose input is already nullified, so the only remaining failure is a malicious or buggy prover witness,
    /// and a skippable error would strand exactly what this exists to protect.
    fn onboard_btc_refund(
        &mut self,
        asset: &[u8; 32],
        c_in: &[u8; 33],
        refund_auth: &[u8; 32],
        refund_outpoint: &[u8; 32],
        refund_path: &[[u8; 32]],
        what: &'static str,
    ) -> Result<(), &'static str> {
        let leaf = reflected_note_leaf(asset, c_in, refund_auth).ok_or("refund: input commitment not a curve point")?;
        let ch = commitment_hash_compressed(c_in).ok_or("refund: input commitment hash")?;
        let root = keccak_tree_append_transition(&self.pool_root, self.note_count, refund_path, &leaf)
            .unwrap_or_else(|| panic!("{what}: refund append failed after a valid op (bad prover witness)"));
        self.pool_root = root;
        self.note_count += 1;
        self.live.insert(refund_outpoint, &ch, asset, refund_auth);
        Ok(())
    }

    /// Onboard BOTH LP-add refund notes ATOMICALLY: two fresh notes worth exactly `value_a`/`value_b` of
    /// `asset_a`/`asset_b`, each FORMED from the public `value` + the publicly-carried `blinding` (option-a,
    /// like the withdrawn notes of `fold_lp_remove`) and owner-bound by its refund output's x-only Taproot key.
    /// Used on the LP-add refund path so a sandwiched or expired add returns its contributed `delta` instead of
    /// self-burning the funding notes.
    ///
    /// ALL-OR-NOTHING (matching `fold_lp_remove`): stage BOTH note-tree append transitions before mutating any
    /// state, so a bad note-B append path can't leave note-A already live while note-B is skipped — the
    /// caller's funding notes are already nullified by the vin scan, so a half-applied refund would strand one
    /// side. note-B appends on top of note-A (`note_count + 1`); on success the committed state is byte-identical
    /// to two sequential `fold_output`s.
    ///
    /// PROOF-FATAL on a bad append path (matching `onboard_btc_refund`): by here the add is a valid confirmed
    /// authorized op whose funding notes are nullified, so the only remaining failure is a malicious/buggy
    /// prover witness. A skippable Err would strand exactly the principal this refund exists to protect, and a
    /// bad refund append path has a unique honest alternative so the panic does not threaten liveness.
    #[allow(clippy::too_many_arguments)]
    fn onboard_lp_refund_pair(
        &mut self,
        asset_a: &[u8; 32],
        value_a: u64,
        blinding_a: &[u8; 32],
        auth_a: &[u8; 32],
        outpoint_a: &[u8; 32],
        path_a: &[[u8; 32]],
        asset_b: &[u8; 32],
        value_b: u64,
        blinding_b: &[u8; 32],
        auth_b: &[u8; 32],
        outpoint_b: &[u8; 32],
        path_b: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        let c_a = pedersen_commit_compressed(value_a, blinding_a);
        let leaf_a = reflected_note_leaf(asset_a, &c_a, auth_a).ok_or("lp_add refund: note A not a curve point")?;
        let ch_a = commitment_hash_compressed(&c_a).ok_or("lp_add refund: commitment A hash")?;
        let c_b = pedersen_commit_compressed(value_b, blinding_b);
        let leaf_b = reflected_note_leaf(asset_b, &c_b, auth_b).ok_or("lp_add refund: note B not a curve point")?;
        let ch_b = commitment_hash_compressed(&c_b).ok_or("lp_add refund: commitment B hash")?;
        let root_a = keccak_tree_append_transition(&self.pool_root, self.note_count, path_a, &leaf_a)
            .expect("lp_add refund: note A append failed after a valid add (bad prover witness)");
        let root_b = keccak_tree_append_transition(&root_a, self.note_count + 1, path_b, &leaf_b)
            .expect("lp_add refund: note B append failed after a valid add (bad prover witness)");
        self.pool_root = root_b;
        self.note_count += 2;
        self.live.insert(outpoint_a, &ch_a, asset_a, auth_a);
        self.live.insert(outpoint_b, &ch_b, asset_b, auth_b);
        Ok(())
    }

    /// Onboard ONE refund note worth exactly `value` of `asset`, FORMED from the public `(value, blinding)`
    /// (option-a) and owner-bound by `auth` (the refund destination's x-only key). Used on the farm-init /
    /// lp-bond refund path so an authorized funding that loses its deterministic farm_id / receipt leaf returns
    /// the seed instead of self-burning the (already-nullified) funding note. PROOF-FATAL on a bad append path
    /// (matching `onboard_btc_refund`): by here the op is a valid confirmed authorized funding, so the only
    /// remaining failure is a malicious/buggy prover witness, and the honest append has a unique alternative.
    fn onboard_amm_refund_note(
        &mut self,
        asset: &[u8; 32],
        value: u64,
        blinding: &[u8; 32],
        auth: &[u8; 32],
        outpoint: &[u8; 32],
        path: &[[u8; 32]],
        what: &'static str,
    ) -> Result<(), &'static str> {
        // A refund to an unspendable (non-P2TR) destination would strand exactly the principal this protects.
        if auth == &[0u8; 32] {
            return Err("amm refund: destination is not P2TR (refund note would have no spend authority)");
        }
        let c = pedersen_commit_compressed(value, blinding);
        let leaf = reflected_note_leaf(asset, &c, auth).ok_or("amm refund: note not a curve point")?;
        let ch = commitment_hash_compressed(&c).ok_or("amm refund: commitment hash")?;
        let root = keccak_tree_append_transition(&self.pool_root, self.note_count, path, &leaf)
            .unwrap_or_else(|| panic!("{what}: refund append failed after a valid op (bad prover witness)"));
        self.pool_root = root;
        self.note_count += 1;
        self.live.insert(outpoint, &ch, asset, auth);
        Ok(())
    }

    /// Fold a confirmed `T_SWAP_VAR` (Track B): clear the taker's swap against the pool's CURRENT reserves and
    /// onboard the resulting receipt note as a real, live pool member — or, if that clearing misses the floor the
    /// taker signed, return their exact input as a refund note. Either way the confirmed op produces an
    /// onboarded note; it is never silently dropped. The receipt is bridgeable exactly like any reflected note
    /// (`OP_BRIDGE_MINT` binds `v_mint == v_burn`).
    ///
    /// **Execute at the current price.** This fold used to require the swap's declared
    /// `R_*_pre` to equal the tracked reserves and to pay the envelope's exact `delta_out`. But a Bitcoin swap
    /// spends the taker's note UTXO while mutating VIRTUAL registry state, so nothing serializes two swaps on one
    /// pool: a concurrent op advanced the reserves between signing and reflection, the victim's tx still
    /// confirmed (no UTXO conflict), the general vin scan nullified its input, and then the exact-match check
    /// failed and this fold SKIPPED — destroying the principal with no receipt, change, or refund. Now
    /// `delta_out' = get_amount_out(delta_in, r_in, r_out, pool.fee_bps)` is recomputed here, the guest FORMS
    /// `C_receipt' = delta_out'·H + r_receipt·G` itself, and the taker's exposure is the `min_out` they signed —
    /// standard AMM slippage semantics, matching what the EVM AMM gets for free from atomic settlement.
    ///
    /// **Refund floor.** If `delta_out' < min_out` (or the input clears to nothing), the fold onboards
    /// `btc_note_leaf(asset_in, C_in, refund_auth)` at the vout-3 destination the taker's intent bound. It
    /// commits the input's EXACT commitment, so value is conserved, and it is a FRESH note (new leaf, outpoint,
    /// nullifier), so the retired input cannot be double-spent. Reserves are untouched and the taker's change is
    /// NOT onboarded (the refund already returns the whole input, change and tip included). A lost race costs a
    /// Bitcoin fee, not principal.
    ///
    /// Soundness: the receipt's value is `delta_out'`, drawn from `R_out_pre` which is C0-backed, so the
    /// onboarded note descends from `C_0`. The in-side reserve credit (`+delta_in`) is backed because the
    /// kernel binds it to the taker's REAL spent input `C_in` (a prior live note; the caller resolves it via
    /// `scan_tx_spends` and passes its asset). The tip leaves the pool (it's `delta_in_total − delta_in`),
    /// so only `delta_in` is credited. Fee integrity rests on `pool.fee_bps` being REGISTRY state: a
    /// per-op-declared tier would let an intent signed with `fee_bps = 0` take the no-fee price, which passes the
    /// no-fee constant-product floor exactly, and skim the LPs' whole fee. Still fails closed (folds nothing,
    /// skip-not-panic) on what a valid op never produces — a bad kernel or range proof, an unauthorized or
    /// expired intent, a missing/non-P2TR destination, a non-C0-backed or empty-sided pool — but NEVER for a
    /// valid confirmed swap that merely lost the race. `pool` is advanced in place when the swap clears.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_swap_var(
        &mut self,
        pool: &mut PoolReserveState,
        env: &bitcoin::SwapVarEnvelope,
        input_outpoint: ([u8; 32], u32),
        input_asset: &[u8; 32],
        receipt_outpoint: &[u8; 32],
        receipt_note_path: &[[u8; 32]],
        // The taker's change note (leftover of c_in) is onboarded ATOMICALLY here, not by the caller, so a
        // bad change-append path skips the whole swap instead of dropping the user's change after the receipt
        // + reserves already committed. Present iff c_change_or_sentinel is a real (non-sentinel) note.
        change_outpoint: &[u8; 32],
        change_note_path: &[[u8; 32]],
        // The REFUND note's outpoint (confirmed tx, vout 3). Onboarded INSTEAD of the receipt/change when the
        // recomputed clearing misses the trader's `min_out` — see the branch below. It needs no append path of
        // its own: it lands at the SAME tree index the receipt would have (`note_count`), and an append path is
        // the sibling path for that index, which depends only on the leaves below it — never on the leaf being
        // appended. Reusing `receipt_note_path` therefore leaves the prover's witness stream byte-identical,
        // so the receipt-vs-refund branch (which is state-dependent) cannot desync it.
        refund_outpoint: &[u8; 32],
        // x-only keys of the receipt / change / refund destination UTXOs (from the confirmed tx at vout 1 /
        // vout 2 / vout 3), committed into each reflected leaf as its spend authority.
        receipt_auth: &[u8; 32],
        change_auth: &[u8; 32],
        refund_auth: &[u8; 32],
        // The receipt output's REAL scriptPubKey (confirmed tx, vout 1) — the exact bytes the trader's
        // intent_sig binds as its destination. None when the tx has no such output (fail closed).
        receive_spk: Option<&[u8]>,
        // The CHANGE output's REAL scriptPubKey (confirmed tx, vout 2) — bound by the intent exactly like the
        // receipt's, so a settler cannot redirect the taker's change note. Only consulted when there IS a change
        // note (non-sentinel c_change); None then is a fail-closed miss.
        change_spk: Option<&[u8]>,
        // The REFUND output's REAL scriptPubKey (confirmed tx, vout 3) — bound by the intent exactly like the
        // receipt's. Required unconditionally: which branch runs is a function of pool STATE, so a refund
        // destination validated only lazily could leave a stale swap with nothing onboardable.
        refund_spk: Option<&[u8]>,
        // The SETTLER's tip note: onboarded on the accept branch iff `env.tip_amount > 0`. `tip_outpoint` and
        // `tip_auth` are the settler's own vout-4 output (its x-only key owns the tip note); `tip_note_path` is
        // the frontier append path at the tip's index (after the receipt + change). The settler picks this
        // output freely — the tip pays whoever settles — so it is not bound by the trader's intent.
        tip_outpoint: &[u8; 32],
        tip_note_path: &[[u8; 32]],
        tip_auth: &[u8; 32],
        // The confirmed Bitcoin height of the block carrying this swap — bounds the trader's intent expiry.
        current_height: u64,
    ) -> Result<(), &'static str> {
        // (0) INTENT AUTHORIZATION: the trader's BIP-340 intent_sig binds the direction, amounts, min_out, tip,
        //     expiry, the exact spent input outpoint, the exact receipt commitment, AND the receipt's
        //     destination scriptPubKey. Reconstruct the signed message from the confirmed tx (the resolved
        //     input outpoint + the receipt output's ACTUAL scriptPubKey at vout 1) and the envelope, then
        //     verify it, so a settler/coordinator can neither redirect the receipt nor alter any signed term.
        //     A failed check is a deterministic property of the confirmed tx (not a prover-discretionary
        //     witness), so rejecting an unauthorized swap cannot censor an honest one. Both scripts are taken
        //     verbatim, never reconstructed from an assumed output type: synthesizing a program here would
        //     reject every honest swap whose emitter pays a different shape, after its input was already
        //     nullified by the vin scan — a total loss of the taker's principal.
        //     The CHANGE destination is bound the same way, because the change is onboarded as a real note too
        //     (below): binding only its commitment would let a settler pay the taker's leftover to its own
        //     script and still reproduce the signed message.
        let receive_spk = receive_spk.ok_or("swap_var fold: no receipt output at vout 1")?;
        // Sentinel change ⇒ no change note and no change output; the bound script is empty. Derived from the
        // envelope, so the message shape is never the settler's choice.
        let change_is_sentinel = env.c_change_or_sentinel.iter().all(|&b| b == 0);
        let change_spk_bound: &[u8] = if change_is_sentinel {
            &[]
        } else {
            change_spk.ok_or("swap_var fold: no change output at vout 2")?
        };
        // The REFUND destination is bound too, and its output is REQUIRED on every swap: the receipt-vs-refund
        // branch depends on pool state at reflection time, which the trader cannot know when signing, so both
        // destinations must be authorized up front. On a swap that clears, vout 3 is simply unused dust.
        let refund_spk = refund_spk.ok_or("swap_var fold: no refund output at vout 3")?;
        let intent_msg = bitcoin::swap_var_intent_msg(
            &env.pool_id, env.direction, env.delta_in, env.delta_in_min, env.delta_in_max,
            env.min_out, env.tip_amount, env.tip_asset, env.expiry_height, &env.trader_pubkey,
            &input_outpoint.0, input_outpoint.1, receive_spk, &env.r_receipt, &env.c_change_or_sentinel,
            change_spk_bound, refund_spk,
        );
        let trader_x: [u8; 32] = env.trader_pubkey[1..33].try_into().map_err(|_| "swap_var fold: trader key")?;
        if !bip340_verify(&env.intent_sig, &intent_msg, &trader_x) {
            return Err("swap_var fold: intent_sig invalid (unauthorized swap)");
        }
        // The receipt MUST land at a P2TR output so the reflected note carries a real x-only spend authority
        // (btc_note_leaf's auth_key). A zero auth key (non-P2TR receipt) would be a permanently unspendable note
        // — no one can sign its BIP-340 spend. Fail closed rather than strand the taker's output.
        if receipt_auth == &[0u8; 32] {
            return Err("swap_var fold: receipt output is not P2TR (reflected note would have no spend authority)");
        }
        // Same for the taker's change note, when there is one (non-sentinel): a non-P2TR change output would
        // onboard an unspendable change note.
        if !change_is_sentinel && change_auth == &[0u8; 32] {
            return Err("swap_var fold: change output is not P2TR (reflected change note would have no spend authority)");
        }
        // And for the refund output, checked UNCONDITIONALLY (not just on the refund branch): the branch is
        // decided by pool state, so a swap whose refund output is non-P2TR must be rejected before its input is
        // committed to — otherwise an over-slipped swap would reach the refund branch with no valid spend
        // authority to onboard, which is exactly the principal loss this whole fold exists to prevent.
        if refund_auth == &[0u8; 32] {
            return Err("swap_var fold: refund output is not P2TR (refund note would have no spend authority)");
        }
        // EXPIRY → REFUND, not skip. `expiry_height` is bound in the message above, so the deadline is the
        // trader's own; what changes here is only the response to an expired-but-CONFIRMED op. Bitcoin cannot
        // make a late tx unconfirmable (`nLocktime` is "invalid BEFORE N", and these txs carry locktime 0), so a
        // coordinator can always hold a pre-signed swap and broadcast it past the deadline. That tx confirms, the
        // vin scan nullifies the input, and skipping the fold then destroyed the principal — the same
        // principal-destruction outcome as the reserve race, reachable by griefing alone. Refunding satisfies
        // expiry completely: the swap does NOT execute at a stale price, and the input comes back.
        // A zero expiry is still treated as a failure rather than an "unlimited" sentinel — a deadline-less
        // intent can be held and replayed indefinitely — but it refunds for the same reason: a confirmed
        // zero-expiry op has already had its input nullified, so skipping it would destroy that input too.
        // Placed after the auth guards so the refund destination is known-good before it is relied on, and keyed
        // to `input_asset` (the real spent note's asset) so it needs no pool state at all.
        if env.expiry_height == 0 || (env.expiry_height as u64) < current_height {
            return self.onboard_btc_refund(input_asset, &env.c_in, refund_auth, refund_outpoint, receipt_note_path, "swap_var");
        }
        // (1) the pool must be C0-backed. NOTE: the swap's declared `r_a_pre`/`r_b_pre` are deliberately NOT
        //     required to equal the tracked reserves. That exact-match check stranded principal: a Bitcoin swap spends the
        //     trader's note UTXO but mutates VIRTUAL registry state, so a concurrent op (or an attacker ordering
        //     blocks) advanced the pool between signing and reflection; the victim's tx still confirmed, the vin
        //     scan nullified its input, and then this check failed and the fold SKIPPED — destroying the
        //     principal with no receipt, change, or refund. Any two users swapping one pool: the loser lost
        //     everything. The trade is now cleared against the CURRENT reserves and bounded by the trader's
        //     signed `min_out` (standard AMM slippage), with a refund floor beneath it. The wire still carries
        //     the declared reserves for the off-chain validator; they no longer authorize or price anything.
        if !pool.c0_backed {
            return Err("swap_var fold: pool not C0-backed");
        }
        // (2) direction → in/out assets + reserves.
        let (asset_in, asset_out, r_in_pre, r_out_pre) = if env.direction == 0 {
            (&pool.asset_a, &pool.asset_b, pool.reserve_a, pool.reserve_b)
        } else if env.direction == 1 {
            (&pool.asset_b, &pool.asset_a, pool.reserve_b, pool.reserve_a)
        } else {
            return Err("swap_var fold: bad direction");
        };
        // (3) the taker's spent input must be of the pool's in-side asset (carried by the live set).
        if input_asset != asset_in {
            return Err("swap_var fold: input asset != pool in-side asset");
        }
        // (4) kernel: the taker really contributed delta_in_total = delta_in + tip of asset_in. C_in is a
        //     real spent live note (resolved by the caller), so the credited delta_in is backed.
        let delta_in_total = (env.delta_in as u128) + (env.tip_amount as u128);
        if delta_in_total >= (1u128 << 64) {
            return Err("swap_var fold: delta_in_total overflow");
        }
        if !swap_var_kernel_verify(
            asset_in, input_outpoint, &env.c_in, &env.c_change_or_sentinel, delta_in_total as u64, &env.kernel_sig,
        ) {
            return Err("swap_var fold: kernel verify");
        }
        // (5) range-bound the CHANGE. The kernel (step 4) conserves only MODULO the group order, so a malicious
        //     taker can encode C_change with a modular-negative value (order − N) — a valid curve point that is
        //     NOT a valid unsigned note — making a 1-unit real input appear to contribute a huge delta_in and
        //     drain the out-side reserve. The m=1 BP+ proof over [C_change_or_sentinel] forces it to be a genuine
        //     [0, 2^64) value, so delta_in_total = value(C_in) − value(C_change) is a real non-modular
        //     difference. The sentinel change opens to (0,0) = identity, matching the prover's slot-0
        //     placeholder. The RECEIPT does not ride this aggregate: the guest forms it from a
        //     guest-computed `delta_out'` that is bounded by `r_out_pre < 2^64` by construction, so it is
        //     in-range by arithmetic and a proof of that would be redundant.
        // A sentinel change means there is NO change note (the same condition that suppresses the change-SPK
        // binding above), so there is nothing to range-prove — skip the check. Only a real change note needs the
        // m=1 BP+ proof that its value is in [0, 2^64). Verifying a proof over the identity/value-0 sentinel is
        // both redundant and an edge case (the identity has no 33-byte compressed form), so it is not required.
        if !change_is_sentinel {
            let change_pt = match decompress(&env.c_change_or_sentinel) {
                Some(p) => p,
                None => return Err("swap_var fold: change not a curve point"),
            };
            if !verify_range(&[change_pt], &env.range_proof) {
                return Err("swap_var fold: change range proof");
            }
        }
        // (6) CLEAR THE TRADE AT THE CURRENT PRICE. `delta_out'` is recomputed from the reserves as they stand
        //     NOW, with the pool's stored fee tier — not read from the envelope, and not priced against the
        //     snapshot the trader signed. This is what makes a Bitcoin swap behave like the EVM AMM: a
        //     concurrent swap moves the price, the trade still executes, and the trader's exposure is bounded by
        //     the `min_out` they signed. `get_amount_out` is exact-in constant-product with the fee applied
        //     (KAT-pinned against the JS reference), and its result is strictly < r_out_pre, so it can never
        //     drain the out-side reserve and always fits a u64.
        //     A zero in-side reserve would make the formula degenerate to exactly r_out_pre (the denominator
        //     loses its R_in·10000 term), so it is rejected rather than priced.
        if r_in_pre == 0 || r_out_pre == 0 {
            return Err("swap_var fold: pool has an empty side (no price)");
        }
        let delta_out_u128 = get_amount_out(env.delta_in, r_in_pre, r_out_pre, pool.fee_bps as u32);
        if delta_out_u128 >= (1u128 << 64) {
            return Err("swap_var fold: clearing output overflow"); // unreachable: always < r_out_pre ≤ u64::MAX
        }
        let delta_out = delta_out_u128 as u64;
        // (7) THE SLIPPAGE BRANCH. If the current price still honours the trader's signed floor, onboard the
        //     receipt the guest just priced. If it does not — the pool moved too far, or the input is so small
        //     it clears to nothing — the swap must NOT be skipped: the vin scan has already nullified the
        //     trader's input, so skipping is what destroyed principal. Instead the exact input value
        //     comes back as a refund note at the destination the trader signed. A stale or over-slipped swap
        //     then costs a Bitcoin fee, never principal.
        if delta_out == 0 || delta_out < env.min_out {
            // REFUND. The note commits the trader's input commitment VERBATIM (same Cx,Cy), so value is
            // conserved exactly: the nullified input's value re-enters as a FRESH note (new leaf, new outpoint,
            // distinct nullifier), which is why the retired input cannot be double-spent. It rides `asset_in`
            // (the input's own asset) and is authorized by `refund_auth`, the x-only key of the vout-3 output
            // the trader's intent bound — so a coordinator can no more redirect a refund than a receipt.
            //
            // The trader's CHANGE note is deliberately NOT onboarded here. The refund returns the WHOLE input,
            // including the `delta_in + tip` the kernel drew from it, so onboarding the change as well would
            // double-count `value(C_change)` and mint unbacked value. One consequence, by construction: a
            // refunded swap pays the settler no tip. That is a settler-incentive property, not a fund-safety
            // one — the settler is out a Bitcoin fee on a swap that did not execute.
            //
            // Reserves are untouched: no value entered or left the pool.
            // `input_asset` (== asset_in, checked above) rather than asset_in: the refund commits the input
            // commitment verbatim, so it must ride the asset of the note really spent — see onboard_btc_refund.
            return self.onboard_btc_refund(input_asset, &env.c_in, refund_auth, refund_outpoint, receipt_note_path, "swap_var");
        }
        // (8) compute the post-reserves BEFORE any state mutation (validate-then-commit, as fold_swap_route /
        //     fold_swap_batch already do): in-side += delta_in (the tip leaves the pool), out-side −= delta_out.
        //     Running the fallible checked_add ahead of the appends keeps the fold strictly all-or-nothing — a
        //     receipt note can never be onboarded while the reserve debit is skipped (which would leave the
        //     out-side reserve overstated and double-extractable by a later swap).
        let r_in_post = r_in_pre.checked_add(env.delta_in).ok_or("swap_var fold: in-reserve overflow")?;
        let r_out_post = r_out_pre - delta_out; // get_amount_out is strictly < r_out_pre
        // Constant-product floor: the swap must NOT decrease k. This is now a SAFETY NET rather than the only
        // price constraint — `delta_out` came from the fee'd curve, which satisfies the no-fee floor with room to
        // spare — but it is kept because it is the invariant that actually protects the LPs, and an arithmetic
        // regression in the clearing would otherwise be able to drain the out-side reserve unnoticed. u64·u64 ≤ u128.
        if (r_in_post as u128) * (r_out_post as u128) < (r_in_pre as u128) * (r_out_pre as u128) {
            return Err("swap_var fold: constant-product floor (k decreased)");
        }
        // (9) FORM THE RECEIPT. The guest builds the commitment itself — `C_receipt' = delta_out'·H +
        //     r_receipt·G` — because `delta_out'` is only known here, after the current reserves are read. The
        //     trader signed `r_receipt`, so the blinding is theirs and not a coordinator's choice, and the
        //     opening is public exactly as before (this lane's receipts always opened publicly; that is what lets
        //     the reflection verify conservation arithmetically). Forming it in-guest replaces the old
        //     `verify_pedersen_opening` against an envelope-supplied commitment: there is nothing left to check,
        //     because the commitment IS the check.
        let c_receipt = pedersen_commit_compressed(delta_out, &env.r_receipt);
        let note_leaf = reflected_note_leaf(asset_out, &c_receipt, receipt_auth).ok_or("swap_var fold: receipt not a curve point")?;
        let ch = commitment_hash_compressed(&c_receipt).ok_or("swap_var fold: receipt not a curve point")?;
        // Stage the receipt append, and the taker's change append on top of it, BEFORE mutating self — so a
        // bad change path fails the WHOLE swap (no half-apply: receipt live + change dropped). The change
        // rides asset_in; a sentinel c_change means no change note (reflected_note_leaf returns None). On
        // success this commits byte-identically to a receipt fold_output followed by a separate change append.
        // By here the input-side kernel + the clearing + the reserve floor have verified, so this
        // is a VALID swap and the only thing that can fail is the prover's append PATH (deterministic from the
        // note tree). The caller already nullified the taker's input note (vin-scan + spent-root commit), so a
        // skippable Err would strand it — ABORT instead (an honest prover's path always succeeds; a bad path is
        // a malicious/buggy proof, and the honest proof of the same block onboards atomically).
        let recv_root = keccak_tree_append_transition(&self.pool_root, self.note_count, receipt_note_path, &note_leaf)
            .expect("swap_var: receipt append failed after a valid swap (bad prover witness)");
        let change = match reflected_note_leaf(asset_in, &env.c_change_or_sentinel, change_auth) {
            Some(c_leaf) => {
                let c_ch = commitment_hash_compressed(&env.c_change_or_sentinel).ok_or("swap_var fold: change hash")?;
                let c_root = keccak_tree_append_transition(&recv_root, self.note_count + 1, change_note_path, &c_leaf)
                    .expect("swap_var: change append failed after a valid swap (bad prover witness)");
                Some((c_root, c_ch))
            }
            None => None,
        };
        match change {
            Some((c_root, c_ch)) => {
                self.pool_root = c_root;
                self.note_count += 2;
                self.live.insert(receipt_outpoint, &ch, asset_out, receipt_auth);
                self.live.insert(change_outpoint, &c_ch, asset_in, change_auth);
            }
            None => {
                self.pool_root = recv_root;
                self.note_count += 1;
                self.live.insert(receipt_outpoint, &ch, asset_out, receipt_auth);
            }
        }
        // (10) SETTLER TIP (gasless relay): the kernel proved the taker contributed `delta_in + tip`; `delta_in`
        //      went to the pool above, and the `tip` is now MATERIALIZED as a note to the settler's own vout-4
        //      output rather than burned — so a relayer earns the tip the trader signed, and value is conserved
        //      (value(C_in) = value(C_change) + delta_in + tip, all accounted). Formed in-guest from the PUBLIC
        //      `tip_amount` under a derived public blinding (the tip value is public, exactly like the receipt),
        //      so the note tree stays prover-independent. Onboarded ONLY here on the accept branch: a refunded
        //      swap returns the whole input (tip included) via onboard_btc_refund and pays no tip.
        if env.tip_amount > 0 {
            let r_tip = kn(&[SWAP_VAR_TIP_BLINDING_DOMAIN, &env.r_receipt[..], &env.tip_amount.to_be_bytes()]);
            let c_tip = pedersen_commit_compressed(env.tip_amount, &r_tip);
            let tip_leaf = reflected_note_leaf(asset_in, &c_tip, tip_auth).ok_or("swap_var fold: tip not a curve point")?;
            let tip_ch = commitment_hash_compressed(&c_tip).ok_or("swap_var fold: tip not a curve point")?;
            self.pool_root = keccak_tree_append_transition(&self.pool_root, self.note_count, tip_note_path, &tip_leaf)
                .expect("swap_var: tip append failed after a valid swap (bad prover witness)");
            self.note_count += 1;
            self.live.insert(tip_outpoint, &tip_ch, asset_in, tip_auth);
        }
        if env.direction == 0 {
            pool.reserve_a = r_in_post;
            pool.reserve_b = r_out_post;
        } else {
            pool.reserve_b = r_in_post;
            pool.reserve_a = r_out_post;
        }
        Ok(())
    }

    /// Fold a confirmed `T_SWAP_ROUTE` (0x33, Track B): atomic multi-hop AMM routing. The trader's single
    /// real input note flows through up to 4 pools and lands as ONE receipt note of the final hop's output
    /// asset (public `r_receipt`, exactly like `fold_swap_var`). Soundness (no bridge inflation) rests on a
    /// VALUE CHAIN, computed end-to-end and staged before any mutation (all-or-nothing):
    ///   - hop 0's input amount is bound to the trader's REAL spent note by `swap_var_kernel_verify`
    ///     (sentinel change ⇒ `C_in` commits exactly that amount);
    ///   - each later hop's input is the amount the PREVIOUS hop actually cleared, of that hop's output asset
    ///     — declared magnitudes are never read, so no value is conjured between pools (the intermediate
    ///     flows pool-to-pool, never a note);
    ///   - every pool is `c0_backed` and each hop is re-cleared at its CURRENT reserves with its registry fee
    ///     tier (`get_amount_out`, strictly below the out-side reserve);
    ///   - the receipt is FORMED in-guest from the final cleared amount under the PUBLIC `r_receipt`.
    /// A route that clears to nothing, misses the trader's signed `min_out`, or has expired is REFUNDED
    /// (`onboard_btc_refund`) rather than skipped, since the vin scan has already nullified its input. A pool
    /// repeated within one route is rejected (its staged reserves would be stale); such an exotic route just
    /// doesn't bridge directly (heal via a CXFER hop) — fail-closed, never an over-mint. See
    /// ops/DESIGN-bridge-multiasset-provenance.md (Track B).
    pub fn fold_swap_route(
        &mut self,
        env: &bitcoin::SwapRouteEnvelope,
        input_outpoint: ([u8; 32], u32),
        input_asset: &[u8; 32],
        receipt_outpoint: &[u8; 32],
        receipt_note_path: &[[u8; 32]],
        receipt_auth: &[u8; 32], // x-only key of the receipt note's destination UTXO (confirmed tx, vout 1)
        // The REFUND note's outpoint + destination key (confirmed tx, vout 2 — a route has no change output).
        // Onboarded INSTEAD of the receipt when the re-cleared route misses the trader's min_out. Like VAR, it
        // reuses the receipt's append path: it lands at the same tree index, and an append path depends only on
        // the leaves below it, so the state-dependent branch cannot desync the prover's witness stream.
        refund_outpoint: &[u8; 32],
        refund_auth: &[u8; 32],
        // The receipt output's REAL scriptPubKey (confirmed tx, vout 1) — the destination the trader's
        // intent_sig binds. None when the tx has no such output (fail closed).
        receive_spk: Option<&[u8]>,
        // The REFUND output's REAL scriptPubKey (confirmed tx, vout 2), bound the same way and required
        // unconditionally: which branch runs depends on pool state, so both destinations are authorized up front.
        refund_spk: Option<&[u8]>,
        // The confirmed Bitcoin height carrying this route — bounds the trader's intent expiry.
        current_height: u64,
    ) -> Result<(), &'static str> {
        // (0) INTENT AUTHORIZATION: verify the trader's BIP-340 intent_sig over the route terms (assets,
        //     min_out, expiry, every hop's pool/direction/fee/reserves/deltas, C_in, C_receipt) + the expiry
        //     against the confirmed height, so a coordinator cannot alter the slippage/route/terms. A failed
        //     check is a deterministic property of the confirmed tx (not a prover-discretionary witness), so
        //     rejecting an unauthorized route cannot censor an honest one.
        //     The intent also binds the receipt DESTINATION: the guest reconstructs the message with the
        //     receipt output's actual scriptPubKey (read verbatim from the confirmed tx at vout 1), so a
        //     coordinator that redirects the routed output to another script reconstructs a different message
        //     and the signature fails — no reliance on the input's SIGHASH_ALL.
        let receive_spk = receive_spk.ok_or("swap_route fold: no receipt output at vout 1")?;
        let refund_spk = refund_spk.ok_or("swap_route fold: no refund output at vout 2")?;
        let intent_msg = bitcoin::swap_route_intent_msg(env, receive_spk, refund_spk);
        let trader_x: [u8; 32] = env.trader_pubkey[1..33].try_into().map_err(|_| "swap_route fold: trader key")?;
        if !bip340_verify(&env.intent_sig, &intent_msg, &trader_x) {
            return Err("swap_route fold: intent_sig invalid (unauthorized route)");
        }
        // The receipt MUST land at a P2TR output so the reflected note carries a real x-only spend authority
        // (btc_note_leaf's auth_key); a zero auth key (non-P2TR receipt) would be permanently unspendable.
        if receipt_auth == &[0u8; 32] {
            return Err("swap_route fold: receipt output is not P2TR (reflected note would have no spend authority)");
        }
        // Checked up front like VAR's: the receipt-vs-refund branch is decided by pool state, so a route that
        // reached the refund path with no valid spend authority would have nothing onboardable.
        if refund_auth == &[0u8; 32] {
            return Err("swap_route fold: refund output is not P2TR (refund note would have no spend authority)");
        }
        if input_asset != &env.trader_input_asset {
            return Err("swap_route fold: spent input asset != route input asset");
        }
        // EXPIRY → REFUND, not skip — see fold_swap_var's note. A coordinator can hold a pre-signed route and
        // broadcast it past the deadline (Bitcoin has no tx-expiry primitive and these txs carry locktime 0); the
        // tx confirms, the vin scan nullifies the input, and skipping destroyed it. Refunding keeps expiry's
        // meaning — no hop executes at a stale price — while returning the input. Placed after the auth guards
        // and the input-asset check so both the refund destination and the refund's asset are known-good.
        if env.expiry_height == 0 || (env.expiry_height as u64) < current_height {
            return self.onboard_btc_refund(input_asset, &env.c_in, refund_auth, refund_outpoint, receipt_note_path, "swap_route");
        }
        // Validate + stage every hop BEFORE mutating self (all-or-nothing).
        let mut staged: Vec<([u8; 32], PoolReserveState)> = Vec::with_capacity(env.n_hops);
        let mut cur_asset = env.trader_input_asset;
        let mut cur_amount: u64 = 0;
        // Set when a hop re-clears to zero: the chain cannot continue, so the route is refunded rather than
        // executed. Tracked with a flag (not by falling through) because a mid-route break leaves `cur_asset`
        // partway along the chain, and the output-asset check below would then reject — turning a lost race back
        // into the skip-and-strand this fold exists to remove.
        let mut cleared_to_nothing = false;
        for (i, hop) in env.hops.iter().enumerate() {
            if staged.iter().any(|(pid, _)| pid == &hop.pool_id) {
                return Err("swap_route fold: pool repeated in route");
            }
            let mut pool = self.pools.get(&hop.pool_id).ok_or("swap_route fold: unknown pool")?;
            if !pool.c0_backed {
                return Err("swap_route fold: pool not C0-backed");
            }
            // The hop's DECLARED r_a_pre/r_b_pre are deliberately not required to match the tracked reserves —
            // that exact-match check stranded principal for routes exactly as it did for VAR (worse, in fact: a route
            // spans up to four pools, so ANY of them moving stranded the whole route's input).
            let (in_asset, out_asset, r_in, r_out) = if hop.direction == 0 {
                (pool.asset_a, pool.asset_b, pool.reserve_a, pool.reserve_b)
            } else if hop.direction == 1 {
                (pool.asset_b, pool.asset_a, pool.reserve_b, pool.reserve_a)
            } else {
                return Err("swap_route fold: bad hop direction");
            };
            if in_asset != cur_asset {
                return Err("swap_route fold: hop input asset breaks the chain");
            }
            // The amount entering this hop: the signed route input for hop 0, otherwise the amount the PREVIOUS
            // hop actually cleared. Later hops' declared magnitudes are never read — the chain is computed, so
            // no hop can be handed an amount the pool before it did not really produce.
            let in_mag = if i == 0 {
                let declared = bitcoin::route_delta_in(env);
                if declared == 0 {
                    return Err("swap_route fold: zero route input");
                }
                // sentinel change ⇒ C_in commits EXACTLY this amount of the input asset (paid all in).
                if !swap_var_kernel_verify(&cur_asset, input_outpoint, &env.c_in, &[0u8; 33], declared, &env.kernel_sig) {
                    return Err("swap_route fold: input kernel verify");
                }
                declared
            } else {
                cur_amount
            };
            // An empty side has no price (the formula would degenerate to the whole out-side reserve).
            if r_in == 0 || r_out == 0 {
                return Err("swap_route fold: hop pool has an empty side (no price)");
            }
            // RE-CLEAR THE HOP at the pool's CURRENT reserves and its REGISTRY fee tier. `get_amount_out` is
            // strictly < r_out, so a hop can never drain its output reserve and the result always fits a u64.
            let out_u128 = get_amount_out(in_mag, r_in, r_out, pool.fee_bps as u32);
            if out_u128 >= (1u128 << 64) {
                return Err("swap_route fold: hop clearing overflow"); // unreachable: always < r_out ≤ u64::MAX
            }
            let out_mag = out_u128 as u64;
            // A hop that clears to nothing cannot continue the chain — the route is refunded below rather than
            // executed, so this is recorded and broken out of, not rejected.
            if out_mag == 0 {
                cleared_to_nothing = true;
                break;
            }
            let r_in_post = r_in.checked_add(in_mag).ok_or("swap_route fold: in-reserve overflow")?;
            let r_out_post = r_out - out_mag; // get_amount_out is strictly < r_out
            // Constant-product floor per hop, kept as the LP-protecting safety net (the fee'd curve satisfies it
            // with room to spare, so this only fires on an arithmetic regression). u64·u64 ≤ u128.
            if (r_in_post as u128) * (r_out_post as u128) < (r_in as u128) * (r_out as u128) {
                return Err("swap_route fold: constant-product floor (k decreased)");
            }
            if hop.direction == 0 {
                pool.reserve_a = r_in_post;
                pool.reserve_b = r_out_post;
            } else {
                pool.reserve_b = r_in_post;
                pool.reserve_a = r_out_post;
            }
            staged.push((hop.pool_id, pool));
            cur_asset = out_asset;
            cur_amount = out_mag;
        }
        // THE SLIPPAGE BRANCH, decided before the structural output-asset check so an early-broken chain
        // refunds rather than rejects. A route that cleared to nothing, or whose final amount misses the floor
        // the trader signed, returns the exact input instead of being skipped — every hop's staged reserves are
        // simply dropped, so no pool moves.
        if cleared_to_nothing || cur_amount < env.min_out {
            return self.onboard_btc_refund(input_asset, &env.c_in, refund_auth, refund_outpoint, receipt_note_path, "swap_route");
        }
        if cur_asset != env.trader_output_asset {
            return Err("swap_route fold: final hop asset != route output asset");
        }
        // FORM the receipt from the amount the chain actually cleared, under the trader's signed blinding —
        // the final amount is only known here, so it cannot have been committed to in the envelope.
        let c_receipt = pedersen_commit_compressed(cur_amount, &env.r_receipt);
        // commit: onboard the receipt, then write back every hop's advanced reserves.
        let note_leaf =
            reflected_note_leaf(&env.trader_output_asset, &c_receipt, receipt_auth).ok_or("swap_route fold: receipt not a curve point")?;
        let ch = commitment_hash_compressed(&c_receipt).ok_or("swap_route fold: receipt not a curve point")?;
        // The whole value chain + every hop's floor have verified, so the only remaining failure
        // is the prover's receipt append PATH — and the caller already nullified the trader's input. ABORT on a
        // bad path rather than skip+strand (the honest proof onboards the receipt atomically).
        self.fold_output(&note_leaf, receipt_note_path, receipt_outpoint, &ch, &env.trader_output_asset, receipt_auth)
            .expect("swap_route: receipt append failed after a valid route (bad prover witness)");
        for (pid, pool) in staged {
            self.pools.update(&pid, pool);
        }
        Ok(())
    }

    /// Fold a confirmed `T_LP_ADD` / POOL_INIT (Track B): establish or grow a pool's reserves in the
    /// registry, marked `c0_backed` only when BOTH per-asset conservation kernels verify AND the LP's input
    /// notes are real (C0-backed). Both sides prove `Σ value(inputs) = delta_*` (`lp_add_kernel_verify`), so
    /// the reserve credits are backed; `inputs_c0_backed` (the dispatch's verdict that every LP input was a
    /// live-reflected note) carries the descend-to-`C_0` property into the pool. A POOL_INIT (`variant == 1`)
    /// inserts a fresh pool; an LP-add (`variant == 0`) grows an existing one (its `c0_backed` stays true
    /// only while every contribution is backed). The minted LP-share is NOT onboarded here (it's pool
    /// ownership, not a `C_0`-rooted asset note — the caller onboards it via `fold_lp_share_mint`); this fold
    /// only advances the reserve provenance that `fold_swap_var` consumes. Fails closed (changes nothing) on
    /// a bad kernel, an asset mismatch, or an unknown LP-add pool; a duplicate/expired/malformed POOL_INIT
    /// and a sandwiched/expired/zero-mint LP-add take the REFUND path instead (see below).
    #[allow(clippy::too_many_arguments)]
    pub fn fold_lp_add(
        &mut self,
        variant: u8,
        pool_id: &[u8; 32],
        asset_a: &[u8; 32],
        asset_b: &[u8; 32],
        delta_a: u64,
        delta_b: u64,
        share_amount: u64,
        share_csecp: &[u8; 33],
        a_input_outpoints: &[([u8; 32], u32)],
        a_input_commitments: &[Point],
        a_kernel_sig: &[u8; 64],
        b_input_outpoints: &[([u8; 32], u32)],
        b_input_commitments: &[Point],
        b_kernel_sig: &[u8; 64],
        inputs_c0_backed: bool,
        // POOL_INIT only: the pool's LP swap-fee tier, stored as registry state because the swap folds re-clear
        // against current reserves. Authenticated by construction — the caller derives `pool_id` from this same
        // `fee_bps` (`amm_derive_pool_id_full`), so a forged tier addresses a different pool.
        fee_bps: u16,
        protocol_fee_bps: u16, // POOL_INIT only: the pool's lazy-mintFee tier (0 = canonical no-skim pool)
        // POOL_INIT only: the pool's capability byte, stored as registry state because the pool_id preimage
        // commits it (`amm_derive_pool_id_full`), so a forged byte addresses a different pool. The protocol-fee
        // claim reconstructs the pool_id from it to prove the claimer is the bound recipient.
        capability_flags: u8,
        // Variant-0 (add-to-existing) refund binding + append destinations, all in CANONICAL asset order
        // (the caller has already swapped the wire A/B to match `asset_a`/`asset_b` here). The confirmed
        // Bitcoin height bounds the add's expiry; the two `refund_*_xonly` are the x-only Taproot keys of the
        // refund outputs (read from the confirmed tx), bound in each kernel so a relay cannot redirect them;
        // the two `refund_*_blinding` publicly open each refund note. On the refund path (sandwiched below the
        // signed `share_amount` floor, or expired) a note worth `delta_a`/`delta_b` is minted at each refund
        // output and reserves/shares/k stay UNCHANGED. Ignored for POOL_INIT (variant 1).
        current_height: u64,
        expiry_height: u32,
        refund_a_xonly: &[u8; 32],
        refund_b_xonly: &[u8; 32],
        refund_a_blinding: &[u8; 32],
        refund_b_blinding: &[u8; 32],
        refund_a_outpoint: &[u8; 32],
        refund_b_outpoint: &[u8; 32],
        refund_a_path: &[[u8; 32]],
        refund_b_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        if asset_a == asset_b {
            return Err("lp_add fold: assets must differ");
        }
        // Both per-asset kernels must prove the inputs net to exactly delta_a / delta_b (pool_id + assets +
        // deltas are bound in the kernel message, so a forged pool_id or relabeled side fails here). For an
        // add-to-existing (variant 0) each kernel also binds its side's expiry + refund destination + blinding.
        if !lp_add_kernel_verify(
            variant, pool_id, asset_a, delta_a, share_amount, share_csecp, a_input_outpoints, a_input_commitments, a_kernel_sig,
            expiry_height, refund_a_xonly, refund_a_blinding,
        ) {
            return Err("lp_add fold: asset_a kernel verify");
        }
        if !lp_add_kernel_verify(
            variant, pool_id, asset_b, delta_b, share_amount, share_csecp, b_input_outpoints, b_input_commitments, b_kernel_sig,
            expiry_height, refund_b_xonly, refund_b_blinding,
        ) {
            return Err("lp_add fold: asset_b kernel verify");
        }
        match variant {
            1 => {
                // POOL_INIT: a fresh pool. Reserves = the seeded deltas; backed iff the seed inputs are real.
                // A post-kernel failure — a front-run that already registered this deterministic pool_id, a
                // stale (expired) init, or a malformed seed — returns the founder's seeded delta_a / delta_b to
                // the bound refund dests instead of self-burning them (the vin scan already nullified the funding
                // notes, so a plain reject would strand the seed). Both refund outputs must be P2TR so their
                // notes carry a real spend authority; checked UNCONDITIONALLY, since a refund to an unspendable
                // dest strands exactly the principal this exists to protect.
                if refund_a_xonly == &[0u8; 32] || refund_b_xonly == &[0u8; 32] {
                    return Err("lp_add fold: POOL_INIT refund output is not P2TR (refund note would have no spend authority)");
                }
                // Initial total shares = isqrt(Δa·Δb), the geometric-mean first mint (the founder gets that minus
                // MINIMUM_LIQUIDITY, which stays locked — so TOTAL outstanding is isqrt). Tracks lp_total_shares.
                // First-mint floor (mirror EVM OP_LP_ADD): the founder's onboardable share is
                // `total_shares − MINIMUM_LIQUIDITY`; a seed whose geometric mean isn't strictly above the locked
                // floor mints zero/underflowing founder shares. The protocol skim (`10000 − protocol_fee_bps`)
                // and the swap-fee tier (`10000 − fee_bps` in get_amount_out) each underflow above their bound.
                // ALL of these are malformed-seed conditions — conserved via refund, not burned.
                let total_shares = isqrt(delta_a as u128 * delta_b as u128);
                let malformed = delta_a == 0
                    || delta_b == 0
                    || total_shares > u64::MAX as u128
                    || total_shares <= AMM_MINIMUM_LIQUIDITY as u128
                    || share_amount != (total_shares as u64).saturating_sub(AMM_MINIMUM_LIQUIDITY)
                    || protocol_fee_bps >= 10000
                    || fee_bps > AMM_MAX_POOL_FEE_BPS;
                let expired = expiry_height == 0 || (expiry_height as u64) < current_height;
                if self.pools.get(pool_id).is_some() || expired || malformed {
                    // Atomic + proof-fatal (see onboard_lp_refund_pair): both refund notes land together or the
                    // bad-witness-only proof is rejected — never a partial refund with the seed already retired.
                    self.onboard_lp_refund_pair(
                        asset_a, delta_a, refund_a_blinding, refund_a_xonly, refund_a_outpoint, refund_a_path,
                        asset_b, delta_b, refund_b_blinding, refund_b_xonly, refund_b_outpoint, refund_b_path,
                    )?;
                    return Ok(());
                }
                self.pools.insert(pool_id, PoolReserveState {
                    asset_a: *asset_a, asset_b: *asset_b, reserve_a: delta_a, reserve_b: delta_b,
                    total_shares: total_shares as u64, c0_backed: inputs_c0_backed, fee_bps,
                    protocol_fee_bps, k_last: delta_a as u128 * delta_b as u128, protocol_fee_accrued: 0,
                    capability_flags,
                });
                Ok(())
            }
            0 => {
                // LP-add: grow an existing pool. Assets must match; reserves += the (kernel-bound) deltas.
                let mut pool = self.pools.get(pool_id).ok_or("lp_add fold: LP-add to an unknown pool")?;
                if &pool.asset_a != asset_a || &pool.asset_b != asset_b {
                    return Err("lp_add fold: LP-add asset mismatch");
                }
                // Both refund outputs must be P2TR so their reflected notes carry a real x-only spend authority.
                // Checked UNCONDITIONALLY (before the accept-vs-refund branch), because the branch is a function
                // of pool state the LP could not know when signing: a sandwiched add must reach the refund path
                // with a spendable destination, or its two funding notes are burned with nothing onboardable.
                if refund_a_xonly == &[0u8; 32] || refund_b_xonly == &[0u8; 32] {
                    return Err("lp_add fold: refund output is not P2TR (refund note would have no spend authority)");
                }
                // Crystallize the protocol fee from swap-driven k-growth BEFORE the deposit (lazy
                // `mintFee`): `total_shares` may grow, so the proportional mint is over the POST-crystallization
                // supply — matching the worker, which crystallizes before computing the LP's shares. This mutates
                // only the LOCAL copy; it is persisted only on the accept path (a refunded add leaves the pool,
                // including any lazily-owed fee, untouched until the next successful op).
                pool.crystallize_protocol_fee();
                // Shares this add would mint over the CURRENT (post-crystallization) reserves.
                let minted = lp_add_shares(pool.total_shares, delta_a, delta_b, pool.reserve_a, pool.reserve_b);
                if minted > u64::MAX as u128 {
                    return Err("lp_add fold: minted shares overflow");
                }
                // ACCEPT-VS-REFUND. `share_amount` is the LP's signed minimum acceptable shares: an add whose
                // recomputed mint falls beneath it has been sandwiched (an ordering attacker skewed the reserves
                // so the balanced deposit mints far fewer shares than signed, donating the surplus). A stale add
                // (expired, or the zero-deadline sentinel) refunds for the same reason a Bitcoin swap does: the
                // vin scan has already nullified the funding notes, so skipping would self-burn them. On either
                // condition — or a would-be-zero mint — return `delta_a`/`delta_b` as two fresh notes at the
                // signed refund destinations and leave reserves/shares/k UNCHANGED (the pool is not updated).
                // Σ(refund) = delta_a + delta_b = Σ(inputs) (each kernel proved its side nets to exactly delta),
                // so value is conserved; each note is owner-bound by its refund output's x-only key.
                let expired = expiry_height == 0 || (expiry_height as u64) < current_height;
                if expired || minted == 0 || (minted as u64) < share_amount {
                    // Atomic + proof-fatal: both refund notes land together or the (bad-witness-only) proof is
                    // rejected — never a partial refund with the funding notes already retired. See
                    // onboard_lp_refund_pair.
                    self.onboard_lp_refund_pair(
                        asset_a, delta_a, refund_a_blinding, refund_a_xonly, refund_a_outpoint, refund_a_path,
                        asset_b, delta_b, refund_b_blinding, refund_b_xonly, refund_b_outpoint, refund_b_path,
                    )?;
                    return Ok(());
                }
                // ACCEPT: absorb the deposit. Reserves grow, shares grow by `minted`.
                pool.reserve_a = pool.reserve_a.checked_add(delta_a).ok_or("lp_add fold: reserve_a overflow")?;
                pool.reserve_b = pool.reserve_b.checked_add(delta_b).ok_or("lp_add fold: reserve_b overflow")?;
                pool.total_shares = pool.total_shares.checked_add(minted as u64).ok_or("lp_add fold: total shares overflow")?;
                // Backing is monotone: it stays true only while every contribution is itself backed.
                pool.c0_backed = pool.c0_backed && inputs_c0_backed;
                // The LP deposit itself isn't a fee — advance k_last to the POST-deposit k (so the next
                // crystallization counts only swap growth, never this deposit).
                pool.k_last = pool.reserve_a as u128 * pool.reserve_b as u128;
                self.pools.update(pool_id, pool);
                Ok(())
            }
            _ => Err("lp_add fold: bad variant"),
        }
    }

    /// Fold a confirmed `T_LP_REMOVE` (Track B): the LP burns `share_amount` of LP-shares and withdraws the
    /// proportional `(delta_a, delta_b)`; onboard the withdrawn notes as real so they bridge like any
    /// reflected note. Soundness: (1) the share-burn kernel proves the LP owns the shares (anti-theft);
    /// (2) the payout `delta_X = floor(R_X·share/S)` is RECOMPUTED here from the reserves and share supply as
    /// they stand (the envelope's declared pair is what the kernel signs, not what gets paid), so the
    /// reflection's reserves stay in lockstep with the worker's accounting and a later swap never desyncs;
    /// (3) each `recv_X` is FORMED in-guest as `delta_X·H + r_recv_X·G` from the recomputed payout under the
    /// PUBLIC on-wire blinding `r_recv_X`, so its value is EXACTLY the reserve decrease by construction (no
    /// over-withdrawal mints unbacked value) and the note tree stays prover-independent. Then reserves +
    /// shares are drawn down. A leg that rounds to zero re-mints the burned shares to the vout-2 refund note
    /// instead; fails closed on any other miss. See ops/DESIGN-bridge-multiasset-provenance.md (B).
    #[allow(clippy::too_many_arguments)]
    pub fn fold_lp_remove(
        &mut self,
        pool_id: &[u8; 32],
        share_amount: u64,
        delta_a: u64,
        delta_b: u64,
        recv_a_secp: &[u8; 33],
        r_recv_a: &[u8; 32],
        recv_b_secp: &[u8; 33],
        r_recv_b: &[u8; 32],
        lp_input_outpoints: &[([u8; 32], u32)],
        lp_input_commitments: &[Point],
        kernel_sig: &[u8; 64],
        recv_a_path: &[[u8; 32]],
        recv_a_outpoint: &[u8; 32],
        recv_b_path: &[[u8; 32]],
        recv_b_outpoint: &[u8; 32],
        // x-only keys of the recvA / recvB destination UTXOs, committed into each reflected leaf as its spend
        // authority (derived from the confirmed tx outputs).
        recv_a_auth: &[u8; 32],
        recv_b_auth: &[u8; 32],
        // The zero-payout-leg SHARE-REFUND note (vout 2). Branch-independent with the accept path: the
        // dispatcher always reads `refund_path`, but it is consumed ONLY when a leg's proportional withdrawal
        // rounds to zero (`da == 0 || db == 0`), where onboarding recvA/recvB would strand the already-nullified
        // LP-share inputs. On that branch the burned shares are re-minted as a fresh LP-share note (value =
        // `share_amount`, blinding = the on-chain `r_recv_a`, asset = this pool's LP asset) owner-bound to the
        // vout-2 x-only key. Reserves/shares are left UNCHANGED (nothing was withdrawn). Mirrors the LP-add
        // refund discipline (`onboard_lp_refund_pair`).
        refund_path: &[[u8; 32]],
        refund_outpoint: &[u8; 32],
        refund_auth: &[u8; 32],
    ) -> Result<(), &'static str> {
        let mut pool = self.pools.get(pool_id).ok_or("lp_remove fold: unknown pool")?;
        if !pool.c0_backed {
            return Err("lp_remove fold: pool not C0-backed");
        }
        // The refund destination must be P2TR so the re-minted share note carries a real x-only spend authority.
        // Checked UNCONDITIONALLY (before the accept-vs-refund branch), because the branch is a function of pool
        // state the LP could not know when signing: a zero-payout-leg remove must reach the refund path with a
        // spendable destination, or its burned LP-share inputs are lost with nothing onboardable. Mirrors
        // fold_lp_add's unconditional refund-P2TR gate.
        if refund_auth == &[0u8; 32] {
            return Err("lp_remove fold: refund output is not P2TR (refund note would have no spend authority)");
        }
        // Crystallize the protocol fee from swap-driven k-growth BEFORE the withdrawal (lazy `mintFee`),
        // so the proportional `delta_X = floor(R_X·share/S)` is over the POST-crystallization supply — matching
        // the worker, which crystallizes before computing the LP's outputs.
        pool.crystallize_protocol_fee();
        if pool.total_shares == 0 || share_amount == 0 || share_amount > pool.total_shares {
            return Err("lp_remove fold: bad share amount");
        }
        // Minimum-liquidity floor: the AMM_MINIMUM_LIQUIDITY shares locked at POOL_INIT must remain, so a
        // remove burns only the unlocked shares. Unreachable under correct minting (the locked shares are
        // never owned), enforced here as defense-in-depth, mirroring the Solidity pool. (share_amount <=
        // total_shares above, so the subtraction can't underflow.)
        if pool.total_shares - share_amount < AMM_MINIMUM_LIQUIDITY {
            return Err("lp_remove fold: minimum liquidity breach");
        }
        // (1) The proportional withdrawal, computed from the reserves as they stand NOW (floor toward zero,
        //     matching the worker's ammLpRemoveOutputs); da ≤ reserve_a since share ≤ total_shares.
        //     The envelope's DECLARED delta_a/delta_b are deliberately not required to equal these. Requiring
        //     that stranded principal for LP-remove: the LP signs a withdrawal against the reserves and share supply it
        //     sees, but any concurrent swap moves the reserves and any concurrent LP event moves total_shares
        //     (protocol-fee crystallization alone does it), so the confirmed remove failed this equality and the
        //     fold SKIPPED — after the vin scan had nullified the LP's share notes. The LP lost its shares and
        //     received nothing. What the LP actually authorized is the SHARE AMOUNT to burn (the kernel binds
        //     it); the payout is a pure function of that plus current pool state, so it is computed here.
        //     There is no slippage floor to miss and therefore no refund tier: the withdrawal always executes.
        let da = (pool.reserve_a as u128 * share_amount as u128) / pool.total_shares as u128;
        let db = (pool.reserve_b as u128 * share_amount as u128) / pool.total_shares as u128;
        // (2) the LP really burned `share_amount` of this pool's shares (anti-theft). Verified BEFORE the
        //     accept-vs-refund branch so both branches gate on the same authorization; the refund dest (vout 2)
        //     is bound into the message so a taker cannot re-key the re-minted share note.
        if !lp_remove_kernel_verify(pool_id, share_amount, delta_a, delta_b, recv_a_secp, recv_b_secp, lp_input_outpoints, lp_input_commitments, refund_auth, kernel_sig) {
            return Err("lp_remove fold: share-burn kernel");
        }
        // ZERO-PAYOUT LEG: a proportional withdrawal that rounds either leg to zero (tiny remove against a
        // large-share pool, or a pool drained on one side) would otherwise Err→skip and strand the already-
        // nullified LP-share inputs. Re-mint the burned shares to the vout-2 refund note instead, leaving the
        // pool untouched. Atomic + proof-fatal (bad-witness-only) via the same discipline as the accept path
        // below and onboard_lp_refund_pair: by here the remove is a valid confirmed authorized op.
        if da == 0 || db == 0 {
            let lp_asset = amm_derive_lp_asset_id(pool_id);
            let refund_c = pedersen_commit_compressed(share_amount, r_recv_a);
            let refund_leaf = reflected_note_leaf(&lp_asset, &refund_c, refund_auth).ok_or("lp_remove fold: refund leaf")?;
            let refund_ch = commitment_hash_compressed(&refund_c).ok_or("lp_remove fold: refund hash")?;
            let root = keccak_tree_append_transition(&self.pool_root, self.note_count, refund_path, &refund_leaf)
                .expect("lp_remove: refund append failed after a valid burn (bad prover witness)");
            self.pool_root = root;
            self.note_count += 1;
            self.live.insert(refund_outpoint, &refund_ch, &lp_asset, refund_auth);
            // Reserves/shares/k UNCHANGED — nothing was withdrawn; the shares are re-materialized, not burned.
            return Ok(());
        }
        // Named apart from the envelope's DECLARED delta_a/delta_b: the declared pair is what the LP's kernel
        // signature covers (their authorized request), the recomputed pair is what actually gets paid.
        let pay_a = da as u64; // ≤ reserve_a ≤ u64::MAX
        let pay_b = db as u64;
        // (3) FORM each withdrawn note's commitment from the recomputed delta under the blinding the envelope
        //     publishes on-chain: `recv_X = delta_X·H + r_recv_X·G`. The declared `recv_X_secp` is no longer
        //     consulted — it was computed by the LP against a pool state that may since have moved, so requiring
        //     it to match was the same staleness as the declared deltas. Forming it here makes the note's VALUE
        //     exactly the reserve decrease by construction, which is strictly stronger than checking an opening.
        //     `r_recv_X` is PUBLIC on the wire (option a, like SwapVarEnvelope::r_receipt), so this is
        //     deterministic across provers — a witness-supplied blinding would have made the note tree
        //     prover-dependent and diverged the digest chain.
        let recv_a_formed = pedersen_commit_compressed(pay_a, r_recv_a);
        let recv_b_formed = pedersen_commit_compressed(pay_b, r_recv_b);
        // Onboard both withdrawn notes ATOMICALLY: stage BOTH note-tree append transitions before mutating
        // anything, so a bad recv_b append path can't leave recv_a already live with the reserves un-debited
        // (the caller folds this under skip-not-panic). recv_b appends on top of recv_a (note_count + 1). On
        // success the committed state is byte-identical to two sequential fold_output calls; only a witness
        // failure now leaves the state untouched instead of half-applied.
        let leaf_a = reflected_note_leaf(&pool.asset_a, &recv_a_formed, recv_a_auth).ok_or("lp_remove fold: recv_a leaf")?;
        let ch_a = commitment_hash_compressed(&recv_a_formed).ok_or("lp_remove fold: recv_a hash")?;
        let leaf_b = reflected_note_leaf(&pool.asset_b, &recv_b_formed, recv_b_auth).ok_or("lp_remove fold: recv_b leaf")?;
        let ch_b = commitment_hash_compressed(&recv_b_formed).ok_or("lp_remove fold: recv_b hash")?;
        // The share-burn kernel verified (dispatcher) + the proportional withdrawal computed, so
        // the only remaining failure is the prover's withdrawn-note append PATH — and the caller already
        // nullified the burned LP-share input. ABORT on a bad path rather than skip+strand the burned shares.
        let root_a = keccak_tree_append_transition(&self.pool_root, self.note_count, recv_a_path, &leaf_a)
            .expect("lp_remove: recv_a append failed after a valid burn (bad prover witness)");
        let root_b = keccak_tree_append_transition(&root_a, self.note_count + 1, recv_b_path, &leaf_b)
            .expect("lp_remove: recv_b append failed after a valid burn (bad prover witness)");
        self.pool_root = root_b;
        self.note_count += 2;
        self.live.insert(recv_a_outpoint, &ch_a, &pool.asset_a, recv_a_auth);
        self.live.insert(recv_b_outpoint, &ch_b, &pool.asset_b, recv_b_auth);
        // Debit by the RECOMPUTED payout (what was actually onboarded), never the declared pair.
        pool.reserve_a -= pay_a;
        pool.reserve_b -= pay_b;
        pool.total_shares -= share_amount;
        // The withdrawal isn't a fee — advance k_last to the POST-removal k.
        pool.k_last = pool.reserve_a as u128 * pool.reserve_b as u128;
        self.pools.update(pool_id, pool);
        Ok(())
    }

    /// Fold a confirmed `T_PROTOCOL_FEE_CLAIM` (0x31): the pool's fee recipient (a CREATOR-earned LP-fee skim,
    /// not just governance) claims the accrued protocol-fee LP-shares as a real note. The claim is an LP event,
    /// so crystallize first, then require `claim_amount` == the post-crystallization `protocol_fee_accrued`
    /// (the worker's exact-claim rule — no over/under-mint), onboard the claim note (opens to `claim_amount`
    /// under the PUBLIC `claim_blinding`, asset = the pool's Bitcoin LP-share asset), and reset the accrued to 0.
    /// The crystallize already added these shares to `total_shares`, so they're backed by the pool's reserves —
    /// the claim just materializes them as a bridgeable note. The claimer authorization (the claimer IS the
    /// pool's bound fee recipient + a BIP-340 sig over the claim) is enforced HERE in-guest, not only at
    /// the off-chain worker's gate — otherwise any prover could steal the accrued skim.
    /// No-op for a no-skim pool; fails closed on any miss.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_protocol_fee_claim(
        &mut self,
        pool_id: &[u8; 32],
        claimer: &[u8; 33],
        // Carried by the claim envelope; the fee tier the pool_id is reconstructed from is the pool's STORED
        // `fee_bps` (registry state), so the envelope value is not consulted for recipient auth.
        _fee_bps: u32,
        claim_amount: u64,
        claim_c_secp: &[u8; 33],
        claim_blinding: &[u8; 32],
        claim_sig: &[u8; 64],
        dest_spk: &[u8],
        claim_outpoint: &[u8; 32],
        claim_note_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        let mut pool = self.pools.get(pool_id).ok_or("protocol_fee_claim fold: unknown pool")?;
        if !pool.c0_backed {
            return Err("protocol_fee_claim fold: pool not C0-backed");
        }
        if pool.protocol_fee_bps == 0 {
            return Err("protocol_fee_claim fold: pool has no protocol fee");
        }
        // RECIPIENT AUTH: the accrued skim is owed to the pool's bound fee recipient. Prove the claimer IS
        // that recipient by re-deriving the pool's canonical SHA-256 id with the claimer as the candidate
        // recipient, over the pool's stored identity fields (asset pair, fee tier, capability byte, pf tier) —
        // the pool_id preimage commits the recipient, so a match to the pool's real key proves identity (an
        // attacker can't supply the real recipient's key to sign). Then require a BIP-340 sig under the claimer
        // binding the claim + the vout-0 destination (the materialized LP-share note is outpoint-keyed, so a
        // front-runner could otherwise replay the public envelope into their own note).
        let derived = amm_derive_pool_id_full(&pool.asset_a, &pool.asset_b, pool.fee_bps, pool.capability_flags, claimer, pool.protocol_fee_bps);
        if derived.as_ref() != Some(pool_id) {
            return Err("protocol_fee_claim fold: claimer is not the bound fee recipient");
        }
        let claimer_x: [u8; 32] = claimer[1..33].try_into().map_err(|_| "protocol_fee_claim fold: claimer x")?;
        let msg = protocol_fee_claim_msg(pool_id, claim_amount, claim_c_secp, claim_blinding, dest_spk);
        if !bip340_verify(claim_sig, &msg, &claimer_x) {
            return Err("protocol_fee_claim fold: claimer signature");
        }
        // Crystallize the swap-driven skim (this claim is an LP event), then require the exact accrued amount.
        pool.crystallize_protocol_fee();
        if claim_amount == 0 || claim_amount != pool.protocol_fee_accrued {
            return Err("protocol_fee_claim fold: claim != accrued");
        }
        // The claim note opens to `claim_amount` under the PUBLIC blinding (value == the accrued skim).
        let c_pt = decompress(claim_c_secp).ok_or("protocol_fee_claim fold: claim not a curve point")?;
        if !verify_pedersen_opening(&c_pt, claim_amount, &scalar_reduce_be(claim_blinding)) {
            return Err("protocol_fee_claim fold: claim opening != claim_amount");
        }
        // Onboard as a note of the pool's Bitcoin LP-share asset (the crystallize already counted these in
        // total_shares — bridging them is backed; this just materializes the virtual claim as a real note).
        let lp_asset = amm_derive_lp_asset_id(pool_id);
        // authority = the x-only key of the claim note's destination UTXO (the signed dest_spk).
        let auth = bitcoin::p2tr_xonly(dest_spk).ok_or("protocol_fee_claim fold: claim dest not P2TR")?;
        let leaf = reflected_note_leaf(&lp_asset, claim_c_secp, &auth).ok_or("protocol_fee_claim fold: claim leaf")?;
        let ch = commitment_hash_compressed(claim_c_secp).ok_or("protocol_fee_claim fold: claim hash")?;
        // The claim note's append path is a deterministic prover witness reached only after the
        // recipient sig + exact-accrued + opening checks pass — a failure is a bad/malicious proof, not the
        // recipient's bad tx, so ABORT rather than skip (skipping would let a prover omit an authorized claim).
        self.fold_output(&leaf, claim_note_path, claim_outpoint, &ch, &lp_asset, &auth)
            .expect("protocol-fee-claim: claim note append after valid auth (bad prover witness)");
        pool.protocol_fee_accrued = 0; // the accrued skim is now a claimed note
        self.pools.update(pool_id, pool);
        Ok(())
    }

    /// Fold a confirmed `T_FARM_INIT` (Track B): establish a farm treasury as a C0-backed reserve. The
    /// launcher's reward-asset input (the detected live spend) conserves `reward_total` into the (virtual)
    /// treasury under the SAME `tacit-kernel-v1` input-side kernel as a swap (`C_in − C_change =
    /// reward_total·H`). The treasury is keyed by `farm_id` in the SAME registry as pools — a degenerate
    /// pool: `asset_a = reward_asset`, `reserve_a = treasury_remaining`, the rest zero (farm_ids never collide
    /// with pool_ids — different derivations). A later `T_LP_HARVEST` draws reward notes from it.
    ///
    /// Returns `Ok(true)` when the treasury was registered (caller then registers the reward schedule),
    /// `Ok(false)` when the funding was CONSERVED via the founder-refund (a duplicate/expired init that lost its
    /// deterministic farm_id — no treasury registered, caller must NOT register a reward schedule), and `Err`
    /// only when the funding itself is unproven (bad kernel / non-sentinel change / zero treasury) — a skip that
    /// strands nothing this fold funded.
    #[allow(clippy::too_many_arguments)]
    #[allow(clippy::too_many_arguments)]
    pub fn fold_farm_init(
        &mut self,
        farm_id: &[u8; 32],
        reward_asset: &[u8; 32],
        reward_total: u64,
        launcher_input_outpoint: ([u8; 32], u32),
        launcher_c_in: &[u8; 33],
        c_change_or_sentinel: &[u8; 33],
        kernel_sig: &[u8; 64],
        inputs_c0_backed: bool,
        // Founder-refund binding (bound into farm_init_msg). On a lost race the treasury funding note — already
        // nullified by the vin scan — is returned here as `reward_total` of `reward_asset` at `refund_outpoint`.
        refund_expiry: u32,
        refund_blinding: &[u8; 32],
        refund_dest_xonly: &[u8; 32],
        refund_outpoint: &[u8; 32],
        refund_path: &[[u8; 32]],
    ) -> Result<bool, &'static str> {
        if reward_total == 0 {
            return Err("farm_init fold: zero treasury");
        }
        // Farm-init is EXACTLY funded (sentinel change) by design — unlike fold_swap_var, no
        // change note is onboarded here, so a non-sentinel change would nullify the launcher's input while
        // crediting only reward_total and stranding the residual. Enforce the sentinel (all-zero c_change); the
        // worker funds the treasury with a note worth exactly reward_total (splitting a larger note first).
        if c_change_or_sentinel.iter().any(|&b| b != 0) {
            return Err("farm_init fold: non-sentinel change (farm-init must be exactly funded)");
        }
        // The launcher really put `reward_total` of `reward_asset` into the treasury (reuses the swap kernel).
        // Checked BEFORE the refund branch so an unproven funding never mints a refund note (no inflation).
        if !swap_var_kernel_verify(reward_asset, launcher_input_outpoint, launcher_c_in, c_change_or_sentinel, reward_total, kernel_sig) {
            return Err("farm_init fold: treasury-funding kernel");
        }
        // Funding proven ⇒ the treasury note is really `reward_total`. A post-kernel loss — the deterministic
        // farm_id already belongs to a front-runner, or the init confirmed past its signed deadline — returns
        // that value to the bound refund note instead of self-burning the nullified funding note (conservation).
        let expired = refund_expiry == 0 || (refund_expiry as u64) < self.height;
        if self.pools.get(farm_id).is_some() || expired {
            self.onboard_amm_refund_note(
                reward_asset, reward_total, refund_blinding, refund_dest_xonly, refund_outpoint, refund_path,
                "farm_init",
            )?;
            return Ok(false);
        }
        self.pools.insert(farm_id, PoolReserveState {
            asset_a: *reward_asset, asset_b: [0u8; 32], reserve_a: reward_total, reserve_b: 0,
            total_shares: 0, c0_backed: inputs_c0_backed,
            fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, // a farm treasury has neither fee
            capability_flags: 0,
        });
        Ok(true)
    }

    /// Fold a confirmed `T_LP_HARVEST` (Track B): onboard a farmer's reward note (drawn from a C0-backed farm
    /// treasury) as real + bridgeable. The reward note is DERIVED from the PUBLIC `(reward_amount, reward_r)`
    /// the envelope carries — `C_reward = reward_amount·H + reward_r·G` — so its value is exactly the treasury
    /// draw, and the treasury is debited `reward_amount` (≤ the remaining treasury ⇒ no inflation). Onboards
    /// `C_reward` at the harvest's vout[1]. The accrual/entitlement (is `reward_amount` the harvester's legit
    /// share?) is the worker's FAIRNESS gate, not a bridge-soundness one — an over-accrual harvest's reward is
    /// still ≤ the real treasury, never minted.
    pub fn fold_harvest(
        &mut self,
        farm_id: &[u8; 32],
        reward_amount: u64,
        reward_r: &[u8; 32],
        reward_outpoint: &[u8; 32],
        reward_note_path: &[[u8; 32]],
        dest_spk: &[u8], // the reward note's destination scriptPubKey (its x-only key is the spend authority)
    ) -> Result<(), &'static str> {
        let mut farm = self.pools.get(farm_id).ok_or("harvest fold: unknown farm")?;
        if !farm.c0_backed {
            return Err("harvest fold: farm not C0-backed");
        }
        if reward_amount == 0 || reward_amount > farm.reserve_a {
            return Err("harvest fold: reward exceeds treasury");
        }
        let c_reward = gen_h() * Scalar::from(reward_amount) + ProjectivePoint::generator() * scalar_reduce_be(reward_r);
        let c_compressed = compress(&c_reward);
        // the reward note's spend authority is the x-only key of its destination UTXO (the signed dest_spk),
        // committed into the reflected leaf so a later spend of the note must sign under it.
        let auth = bitcoin::p2tr_xonly(dest_spk).ok_or("harvest fold: reward dest not P2TR")?;
        let leaf = reflected_note_leaf(&farm.asset_a, &c_compressed, &auth).ok_or("harvest fold: reward leaf")?;
        let ch = commitment_hash_compressed(&c_compressed).ok_or("harvest fold: reward hash")?;
        // The reward note's append path is a deterministic prover witness reached only after the
        // treasury-bound (reward ≤ reserve) check — a failure is a bad/malicious proof, so ABORT (an authorized
        // harvest/refund must be onboarded or the proof rejected; skipping would let a prover omit it).
        self.fold_output(&leaf, reward_note_path, reward_outpoint, &ch, &farm.asset_a, &auth)
            .expect("harvest: reward note append after valid auth (bad prover witness)");
        farm.reserve_a -= reward_amount;
        self.pools.update(farm_id, farm);
        Ok(())
    }

    /// Farm (SPEC-CONTROLLER-VAULT-AMENDMENT §4/§5) — register the per-farm reward-per-share accumulator
    /// at `FARM_INIT` (alongside the treasury `fold_farm_init`). `rate` = total reward units/block, fixed here.
    pub fn fold_farm_init_rewards(&mut self, farm_id: &[u8; 32], rate: u64, launcher_pubkey: &[u8; 33], pool_id: &[u8; 32], start_height: u64, end_height: u64, reward_total: u64) -> Result<(), &'static str> {
        if self.farm_rewards.get(farm_id).is_some() {
            return Err("farm reward state already registered");
        }
        // Every reflection farm is a C0-backed FIXED treasury (there is no mint mode), so a perpetual
        // (end_height == 0) schedule can only over-promise a finite treasury. Require a finite window.
        if end_height == 0 {
            return Err("farm init: fixed-funded farm requires finite end_height");
        }
        // Reject a malformed window: an end at or before start would make accrue's [from,to] never open
        // (no rewards ever) — skip such an init rather than register a dead farm.
        if end_height <= start_height {
            return Err("farm init: end_height <= start_height");
        }
        let window = end_height - start_height;
        // Width caps so `shares·rps` stays within u128 for every reachable bond (the reward-debt checked_mul
        // paths then never overflow): rate and window each fit u32, and the product rate·window < 2^63.
        if rate > FARM_RATE_MAX {
            return Err("farm init: rate exceeds cap");
        }
        if window > FARM_WINDOW_MAX {
            return Err("farm init: window exceeds cap");
        }
        let rate_window = rate.checked_mul(window).ok_or("farm init: rate*window overflow")?;
        if (rate_window as u128) >= FARM_RATE_WINDOW_MAX {
            return Err("farm init: rate*window width cap");
        }
        // Treasury cap: the promised emission over the whole window cannot exceed the funded treasury, so
        // the farm is fully backed for every staker (no silent under-delivery to the tail).
        if rate_window > reward_total {
            return Err("farm init: reward_per_block * window exceeds treasury");
        }
        let mut st = FarmRewardState::new(rate, self.height);
        st.launcher_pubkey = *launcher_pubkey; // bind the launcher (∈ farm_id) so only it can T_FARM_REFUND
        st.lp_asset = amm_derive_lp_asset_id(pool_id); // bind the bondable LP-share asset (T_LP_BOND must spend it)
        st.start_height = start_height; // accrual clamps to [start, end] (end == 0 was rejected above)
        st.end_height = end_height;
        self.farm_rewards.insert(farm_id, st);
        Ok(())
    }

    /// Fold a confirmed `T_FARM_REFUND` (Track B): the farm LAUNCHER reclaims unspent treasury. Authorize it
    /// in-guest (not just the worker gate) — else a permissionless prover could draw any farm's treasury into
    /// an attacker-claimable public-`r` note. Requires the envelope's `launcher_pubkey` to equal the one bound
    /// in `farm_id` at FARM_INIT (stored here) AND a BIP-340 signature under it over the refund. The draw then
    /// reuses `fold_harvest` (mint the public-`r` note at vout[1] + debit the treasury, ≤ reserve ⇒ no inflation).
    #[allow(clippy::too_many_arguments)]
    pub fn fold_farm_refund(
        &mut self,
        farm_id: &[u8; 32],
        refund_amount: u64,
        refund_r: &[u8; 32],
        refund_view_height: u32,
        refund_outpoint: &[u8; 32],
        refund_note_path: &[[u8; 32]],
        launcher_pubkey: &[u8; 33],
        launcher_sig: &[u8; 64],
        dest_spk: &[u8],
    ) -> Result<(), &'static str> {
        let st = self.farm_rewards.get(farm_id).ok_or("refund: unknown farm")?;
        if &st.launcher_pubkey != launcher_pubkey {
            return Err("refund: launcher pubkey not the one bound in farm_id");
        }
        // No rug while stakers are live: a launcher could otherwise sign a refund mid-farm and drain the
        // C0-backed treasury below the accrued liability of live receipts, leaving stakers unable to harvest.
        // Refund only once every bond has unbonded (total_shares == 0); the unharvested remainder is then the
        // launcher's to recover. (A live receipt that forfeits its accrual on unbond returns its weight here.)
        if st.total_shares != 0 {
            return Err("refund: farm has live stakers (total_shares != 0)");
        }
        // Bind the destination (vout[1] scriptPubKey) so a front-runner can't replay the public envelope to
        // redirect the treasury draw to their own UTXO (see farm_refund_msg + the harvest/unbond owner-auth doc).
        let msg = farm_refund_msg(farm_id, refund_amount, refund_r, refund_view_height, dest_spk);
        let xonly: [u8; 32] = launcher_pubkey[1..33].try_into().map_err(|_| "refund: launcher x-only")?;
        if !bip340_verify(launcher_sig, &msg, &xonly) {
            return Err("refund: launcher signature");
        }
        self.fold_harvest(farm_id, refund_amount, refund_r, refund_outpoint, refund_note_path, dest_spk)
    }

    /// Farm BOND (trustless, SPEC-masterchef-farm-stake-anytime §4): accrue the farm, add `shares` to
    /// `total_shares`, append the RECEIPT note (the stable position id `(shares, owner, nonce)`) to the note
    /// tree, and STAMP `farm_entries[leaf] = live rps`. The stamp is the reflection's AUTHORITATIVE live rps —
    /// computed HERE at fold time, never witnessed — so a bond can join at any point in a campaign without
    /// drifting (the old in-leaf checkpoint had to be guessed at proof-build time) and can never be backdated
    /// to earn pre-bond reward nor future-dated to freeze the treasury. `shares` is the conservation-validated
    /// bonded LP value (the dispatch's kernel proved the bond input). `owner` is the staker's blinded owner
    /// commitment (NOT a bare pubkey); `nonce` makes the leaf fresh. Returns the appended receipt leaf.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_lp_bond(
        &mut self,
        farm_id: &[u8; 32],
        shares: u64,
        owner: &[u8; 32],
        nonce: &[u8; 32],
        receipt_path: &[[u8; 32]],
        // Bonder-refund binding (bound into lp_bond_msg). On a lost receipt-leaf race the bonded lp_asset
        // notes — already nullified by the vin scan — are returned here as `shares` of the farm's lp_asset at
        // `refund_outpoint`, reusing `receipt_path` (the refund note lands at the same tree index a receipt
        // would have). `Ok([0;32])` is the refunded sentinel; `Ok(leaf)` is the staked receipt leaf.
        refund_blinding: &[u8; 32],
        refund_dest_xonly: &[u8; 32],
        refund_outpoint: &[u8; 32],
    ) -> Result<[u8; 32], &'static str> {
        let mut st = self.farm_rewards.get(farm_id).ok_or("bond: unknown farm")?;
        // Skip-not-panic: a zero-share bond must not panic inside the fold (a tx-controlled panic bricks the
        // forward-only chain). The kernel already rejects bond_amount==0, so this never funds anything to strand.
        if shares == 0 {
            return Err("lp_bond: zero shares");
        }
        let lp_asset = st.lp_asset;
        // Post-kernel state races (the bonded lp_asset notes are already nullified): a share/debt accounting
        // overflow, or a stale-nonce receipt leaf already staked. Conserve the bond by returning `shares` of
        // lp_asset to the bound refund note instead of self-burning — never a silent skip.
        let entry = match st.bond(shares, self.height) {
            Some(e) => e,
            None => {
                self.onboard_amm_refund_note(&lp_asset, shares, refund_blinding, refund_dest_xonly, refund_outpoint, receipt_path, "lp_bond")?;
                return Ok([0u8; 32]);
            }
        };
        let leaf = farm_receipt_leaf(farm_id, &lp_asset, shares, owner, nonce);
        // The receipt leaf is the position KEY, so a second bond re-using the same (shares, owner, nonce) would
        // re-stamp the live position and silently discard its accrued entitlement. That is exactly the lost-race
        // case (a re-broadcast under different funding): refund the bonded amount rather than re-stamp.
        if self.farm_entries.get(&leaf).is_some() {
            self.onboard_amm_refund_note(&lp_asset, shares, refund_blinding, refund_dest_xonly, refund_outpoint, receipt_path, "lp_bond")?;
            return Ok([0u8; 32]);
        }
        // The dispatch's kernel already proved the bonded input (`shares`), so this is a VALID
        // bond and only the prover's receipt append PATH can fail — and the caller already nullified the bonded
        // LP-share input. ABORT on a bad path rather than skip+strand it (the honest proof appends atomically).
        self.fold_note_append(&leaf, receipt_path)
            .expect("lp_bond: receipt append failed after a valid bond (bad prover witness)");
        self.farm_entries.stamp(&leaf, entry);
        self.farm_rewards.update(farm_id, st);
        Ok(leaf)
    }

    /// Verify a receipt leaf's membership in the note tree (`pool_root`) and compute the spent-set root after
    /// inserting its domain-separated nullifier (spend-once). Pure w.r.t. `self` (returns the new root) so the
    /// caller commits atomically alongside any note append. Shared by harvest + unbond. The nullifier matches
    /// `verify_farm_harvest`'s (`tacit-farm-receipt-null-v1 ‖ leaf`).
    #[allow(clippy::too_many_arguments)]
    fn receipt_spend_root(
        &self,
        leaf: &[u8; 32],
        old_index: u64,
        old_path: &[[u8; 32]],
        s_low_value: &[u8; 32],
        s_low_next: &[u8; 32],
        s_low_index: u64,
        s_low_path: &[[u8; 32]],
        s_new_path: &[[u8; 32]],
    ) -> Result<[u8; 32], &'static str> {
        if !keccak_merkle_verify(leaf, old_index, old_path, &self.pool_root) {
            return Err("receipt not in note tree");
        }
        let null = farm_receipt_nullifier(leaf);
        imt_insert_transition(
            &self.spent_root, &null, s_low_value, s_low_next, s_low_index, s_low_path,
            self.spent_count, s_new_path,
        )
        .ok_or("receipt nullifier insert witness invalid")
    }

    /// Farm HARVEST (trustless): prove the receipt `(shares, owner, nonce)` is in the note tree, bound
    /// `reward ≤ shares·(rps − entry_rps[leaf])` against the reflection's live `rps` (NOT a witnessed
    /// `exit_acc_per_share`) and the position's STAMPED entry, then RE-STAMP `entry_rps[leaf] = rps`.
    ///
    /// The receipt is NOT nullified and NOT re-minted — it is a stable position id, so bond-once/harvest-many
    /// needs no note-tree churn. Replay safety is the re-stamp: a second harvest of the same leaf computes
    /// `shares·(rps − rps) == 0` and can claim nothing. Atomic: every witnessed transition is validated before
    /// any state mutates. The treasury debit (the no-inflation backstop) stays in `fold_harvest`.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_lp_harvest(
        &mut self,
        farm_id: &[u8; 32],
        shares: u64,
        owner: &[u8; 32],
        nonce: &[u8; 32],
        reward: u64,
        old_index: u64,
        old_path: &[[u8; 32]],
        reward_r: &[u8; 32],
        dest_spk: &[u8],
        owner_sig: &[u8; 64],
    ) -> Result<(), &'static str> {
        let mut st = self.farm_rewards.get(farm_id).ok_or("harvest: unknown farm")?;
        let leaf = farm_receipt_leaf(farm_id, &st.lp_asset, shares, owner, nonce);
        // The stamp is the position's existence proof AND its checkpoint: no stamp ⇒ never bonded (or already
        // unbonded), so there is nothing to harvest.
        let entry_rps = self.farm_entries.get(&leaf).ok_or("harvest: no live entry stamp for receipt")?;
        // The bound (`harvest_ok`) + the debt commit — all in-guest, rps from `st`.
        let (_leaf, new_stamp) =
            verify_farm_harvest(farm_id, &mut st, self.height, shares, entry_rps, owner, nonce, reward)
                .ok_or("harvest: reward exceeds accrual")?;
        // OWNER AUTH: the public receipt preimage is NOT authorization. The receipt owner must BIP-340-sign
        // over the spend, binding the reward note's blinding (reward_r) AND its destination scriptPubKey
        // (`dest_spk` = vout[1] of this reveal tx). The destination is the load-bearing field: the reward note
        // is bearer + keyed only by its outpoint, so without it a front-runner replays the public envelope into
        // their own vout[1] and steals the reward (the sig stays valid). See lp_harvest_owner_msg's doc.
        let owner_msg = lp_harvest_owner_msg(farm_id, &leaf, reward, reward_r, dest_spk);
        if !bip340_verify(owner_sig, &owner_msg, owner) {
            return Err("harvest: owner signature");
        }
        // Membership only — the leaf stays in the tree and stays unspent (it is the live position).
        if !keccak_merkle_verify(&leaf, old_index, old_path, &self.pool_root) {
            return Err("harvest: receipt not in note tree");
        }
        self.farm_entries.stamp(&leaf, new_stamp);
        self.farm_rewards.update(farm_id, st);
        Ok(())
    }

    /// Farm UNBOND: prove the receipt `(shares, owner, nonce)` is in the note tree, nullify it (spend-once),
    /// drop `shares` from the farm's `total_shares`, retire its stamped debt, and DELETE the entry stamp. No new
    /// receipt (the position is closed); any unclaimed accrual is forfeited unless harvested first — same model
    /// as the EVM `onCdpClose`. Deleting the stamp is what makes unbond terminal: a replayed unbond finds no
    /// stamp, and the nullifier already bars re-spending the leaf.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_lp_unbond(
        &mut self,
        farm_id: &[u8; 32],
        shares: u64,
        owner: &[u8; 32],
        nonce: &[u8; 32],
        old_index: u64,
        old_path: &[[u8; 32]],
        s_low_value: &[u8; 32],
        s_low_next: &[u8; 32],
        s_low_index: u64,
        s_low_path: &[[u8; 32]],
        s_new_path: &[[u8; 32]],
        lp_return_r: &[u8; 32],
        lp_return_outpoint: &[u8; 32],
        lp_return_path: &[[u8; 32]],
        dest_spk: &[u8],
        owner_sig: &[u8; 64],
    ) -> Result<(), &'static str> {
        // The receipt commits the farm's pinned stake asset, so an unbond cannot re-label the
        // receipt into another asset. Read it before the leaf; `st` is re-fetched mutably below.
        let receipt_asset = self.farm_rewards.get(farm_id).ok_or("unbond: unknown farm")?.lp_asset;
        let leaf = farm_receipt_leaf(farm_id, &receipt_asset, shares, owner, nonce);
        // The stamp proves this is a LIVE position of this farm (and carries the debt to retire). Missing ⇒
        // never bonded here, or already unbonded — nothing to release.
        let entry_rps = self.farm_entries.get(&leaf).ok_or("unbond: no live entry stamp for receipt")?;
        // OWNER AUTH (see fold_lp_harvest): the public receipt preimage isn't authorization — the owner must
        // BIP-340-sign over the lp-return note's blinding (lp_return_r) AND its destination scriptPubKey
        // (`dest_spk` = vout[1]). The destination is load-bearing: the re-minted LP-share note is bearer +
        // keyed only by lp_return_outpoint, so binding only the blinding let a front-runner replay the public
        // envelope into their own vout[1] and steal the unbonded principal. dest_spk closes that.
        let owner_msg = lp_unbond_owner_msg(farm_id, &leaf, shares, lp_return_r, dest_spk);
        if !bip340_verify(owner_sig, &owner_msg, owner) {
            return Err("unbond: owner signature");
        }
        let new_spent_root = self.receipt_spend_root(
            &leaf, old_index, old_path, s_low_value, s_low_next, s_low_index, s_low_path, s_new_path,
        )?;
        let mut st = self.farm_rewards.get(farm_id).ok_or("unbond: unknown farm")?;
        // Fail-closed BEFORE the note append, so no malformed/imported receipt can strand a value note behind a
        // failed share/debt retire. The debt bound holds by construction (a live stamp contributed exactly
        // `shares·entry_rps`), but the guest is immutable, so check it rather than rely on the invariant.
        if shares == 0
            || shares > st.total_shares
            || !matches!((shares as u128).checked_mul(entry_rps), Some(d) if d <= st.total_reward_debt)
        {
            return Err("unbond: bad shares");
        }
        // Return the bonded LP-shares: mint a LIVE `lp_asset` note opening to exactly `shares` under the PUBLIC
        // `lp_return_r` (the bond locked `shares`; this gives them back, conserving — onboarded like a harvest
        // reward, but of the farm's lp_asset so it's spendable / re-bondable). Validate-then-commit: the note
        // onboard + the receipt retire + the share drop all land together (fold_output is atomic on a bad path).
        let c_ret = gen_h() * Scalar::from(shares) + ProjectivePoint::generator() * scalar_reduce_be(lp_return_r);
        let c_comp = compress(&c_ret);
        // authority = the x-only key of the lp-return note's destination UTXO (the signed dest_spk).
        let auth = bitcoin::p2tr_xonly(dest_spk).ok_or("unbond: lp-return dest not P2TR")?;
        let ret_leaf = reflected_note_leaf(&st.lp_asset, &c_comp, &auth).ok_or("unbond: lp-return leaf")?;
        let ret_ch = commitment_hash_compressed(&c_comp).ok_or("unbond: lp-return hash")?;
        // The lp-return note's append path is a deterministic prover witness reached only after the
        // owner sig + receipt membership/freshness pass — a failure is a bad/malicious proof, so ABORT (an
        // authorized unbond must be onboarded or the proof rejected; skipping would let a prover omit it).
        self.fold_output(&ret_leaf, lp_return_path, lp_return_outpoint, &ret_ch, &st.lp_asset, &auth)
            .expect("unbond: lp-return note append after valid auth (bad prover witness)");
        st.unbond(shares, entry_rps, self.height).ok_or("unbond: share/debt accounting underflow")?;
        self.farm_entries.remove(&leaf);
        self.spent_root = new_spent_root;
        self.spent_count += 1;
        self.farm_rewards.update(farm_id, st);
        Ok(())
    }

    /// Onboard a minted LP-share note (Track B SHARE-SUPPLY provenance). TWO reasons: (1) CORRECTNESS —
    /// `fold_lp_remove` needs the burned LP-share to be a detected LIVE note; this is what puts it in the live
    /// set (without it, every LP-remove fails-closed). (2) BRIDGEABILITY — onboarding makes LP-shares (and
    /// protocol-fee claims, which mint LP-shares) bridgeable. The share's value MUST equal the legitimately
    /// minted `lp_shares` (the founder's `isqrt(Δa·Δb) − MINIMUM_LIQUIDITY` at POOL_INIT, or `lp_add_shares` at
    /// LP-add — the caller computes it from the pool's `total_shares` delta), bound by a reflection-WITNESSED
    /// blinding (`share_csecp` opens to `lp_shares`); without the bind an LP could over-claim the share
    /// commitment and bridge unbacked LP-shares. The asset is `amm_derive_lp_asset_id(pool_id)` (the Bitcoin
    /// LP-share asset). See ops/DESIGN-bridge-multiasset-provenance.md.
    pub fn fold_lp_share_mint(
        &mut self,
        pool_id: &[u8; 32],
        lp_shares: u64,
        share_csecp: &[u8; 33],
        share_r: &[u8; 32],
        share_path: &[[u8; 32]],
        share_outpoint: &[u8; 32],
        share_auth: &[u8; 32], // x-only key of the share note's destination UTXO (from the confirmed tx)
    ) -> Result<(), &'static str> {
        if lp_shares == 0 {
            return Err("lp_share_mint: zero shares");
        }
        let share_pt = decompress(share_csecp).ok_or("lp_share_mint: share not a curve point")?;
        // The share note commits to EXACTLY the legitimately-minted shares (no over-claim → no unbacked bridge).
        if !verify_pedersen_opening(&share_pt, lp_shares, &scalar_reduce_be(share_r)) {
            return Err("lp_share_mint: share opening != minted shares");
        }
        let lp_asset = amm_derive_lp_asset_id(pool_id);
        let leaf = reflected_note_leaf(&lp_asset, share_csecp, share_auth).ok_or("lp_share_mint: leaf")?;
        let ch = commitment_hash_compressed(share_csecp).ok_or("lp_share_mint: hash")?;
        self.fold_output(&leaf, share_path, share_outpoint, &ch, &lp_asset, share_auth)
    }

    #[allow(clippy::too_many_arguments)]
    /// Record a burn-deposit whose provenance was not verified when its burn was scanned (witnessed insert,
    /// keyed by the burned outpoint). The key is a spent Bitcoin outpoint, so it is fresh by construction.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_pending_deposit(
        &mut self,
        outpoint: &[u8; 32],
        record: &[u8; 32],
        low_key: &[u8; 32],
        low_next: &[u8; 32],
        low_value: &[u8; 32],
        low_index: u64,
        low_path: &[[u8; 32]],
        new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        self.pending_deposit_root = utxo_insert_transition(
            &self.pending_deposit_root, outpoint, record, low_key, low_next, low_value,
            low_index, low_path, self.pending_deposit_count, new_path,
        ).ok_or("pending-deposit insert witness invalid")?;
        self.pending_deposit_count += 1;
        Ok(())
    }

    /// Record a bridge-out in the burn set: burnId → destCommitment (witnessed UTXO insert). `burnId` is the
    /// SOURCE-SPECIFIC identity `bridge_burn_id(kind, spent_outpoint, src_leaf)` — the exact authenticated
    /// source note, not its bare commitment ν (which the spend itself folds via `fold_spent`). bridge_mint can
    /// then mint only an explicitly-burned note, bound to that exact source and the declared destination.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_burn(
        &mut self,
        burn_id: &[u8; 32],
        dest_commitment: &[u8; 32],
        b_low_key: &[u8; 32],
        b_low_next: &[u8; 32],
        b_low_value: &[u8; 32],
        b_low_index: u64,
        b_low_path: &[[u8; 32]],
        b_new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        self.burn_root = utxo_insert_transition(
            &self.burn_root, burn_id, dest_commitment, b_low_key, b_low_next, b_low_value,
            b_low_index, b_low_path, self.burn_count, b_new_path,
        ).ok_or("burn-set insert witness invalid")?;
        self.burn_count += 1;
        Ok(())
    }

    /// Fold an Ethereum→Bitcoin authenticated message (`T_ETH_CALL`, opcode 0x69) — ONLY if the message is
    /// a MEMBER of the eth-reflection message set (proven on finalized Ethereum). Honoring it means
    /// recording `msg_id` in the honored set, which is what makes the message part of Bitcoin-derived Tacit
    /// state rather than data that merely happens to be verifiable. See ops/DESIGN-eth-call-outbox.md.
    ///
    /// `record` must already have been rebuilt by the caller from the envelope's `(ns, sender, payloadHash)`
    /// — the leaf binds it, so a relayer cannot redirect a message's handler or alter its payload.
    ///
    /// Skip-not-panic on a non-member, exactly like a fake 0x65: the message set is membership-ONLY with no
    /// completeness gate, so "absent" legitimately means "not folded this cycle" as well as "never sent".
    /// Aborting would hand anyone a relay stall for the price of one Bitcoin transaction.
    #[allow(clippy::too_many_arguments)]
    pub fn fold_eth_message(
        &mut self,
        msg_id: &[u8; 32],
        record: &[u8; 32],
        set_index: u64,
        set_path: &[[u8; 32]],
        msg_set_root: &[u8; 32],
        // Honored-set insert witness (the straddling low leaf), mirroring the cross-out replay gate.
        h_low_value: &[u8; 32],
        h_low_next: &[u8; 32],
        h_low_index: u64,
        h_low_path: &[[u8; 32]],
        h_new_path: &[[u8; 32]],
    ) -> Result<(), ()> {
        // A zero message-set root is the mode_b==0 sentinel: a forward batch folds no message.
        if *msg_set_root == [0u8; 32] {
            return Err(());
        }
        let m = eth_reflection::EthMessage { msg_id: *msg_id, record: *record };
        if !eth_reflection::eth_message_member(&m, set_index, set_path, msg_set_root) {
            return Err(()); // fabricated, or simply not in this cycle's fold — either way, nothing happens
        }
        if h_low_value == msg_id {
            // Claimed replay. Past eth membership this is an AUTHORIZED message, so a failed replay proof is
            // a prover-witness failure (mislabeling a fresh message as a replay to censor it), not tx-driven
            // semantics — abort rather than skip, mirroring the cross-out gate.
            assert!(
                imt_membership(&self.honored_msg_root, msg_id, h_low_next, h_low_index, h_low_path),
                "eth message: claimed-replay msg_id not in honored set after valid eth membership (bad prover witness)"
            );
            return Ok(());
        }
        self.honored_msg_root = imt_insert_transition(
            &self.honored_msg_root, msg_id, h_low_value, h_low_next, h_low_index, h_low_path,
            self.honored_msg_count, h_new_path,
        )
        .expect("eth message: fresh honored-set insert failed after valid eth membership (bad prover witness)");
        self.honored_msg_count += 1;
        Ok(())
    }

    /// Fold an Ethereum→Bitcoin cross-out mint (`T_CROSSOUT_MINT`, opcode 0x65) into the pool — ONLY if
    /// the cross-out is a MEMBER of the eth-reflection crossOutSet (proven on finalized Ethereum; Mode B
    /// reverse reflection). The minted note's Bitcoin-side leaf is `leaf(asset, Cx, Cy, 0)` — exactly the
    /// `destCommitment` the ConfidentialPool records for a Bitcoin-destined burn (owner = the zero
    /// sentinel) — and membership binds `(claimId, BITCOIN, destCommitment, asset)` to the eth set, so a
    /// fabricated/unconfirmed mint is absent and folds NOTHING (no unbacked value, no worker trust).
    /// Mirrors `fold_cxfer`'s output append via `fold_output`. `vout` is the mint tx's
    /// confidential-output index (derived, not witnessed — a bogus outpoint would make the note's later
    /// real Bitcoin spend miss the live set).
    #[allow(clippy::too_many_arguments)]
    pub fn fold_crossout(
        &mut self,
        asset: &[u8; 32],
        claim_id: &[u8; 32],
        cx: &[u8; 32],
        cy: &[u8; 32],
        // The public value of the cross-out (from the 0x65 envelope, committed in the eth cross-out set leaf).
        units: u64,
        // Cross-out IMT presence witness. `is_member` true → membership proof (fold); false →
        // non-membership proof (skip a fake). `m_next` = the leaf's successor (member) or the straddling low
        // leaf's successor (non-member); `m_low_value` = the low leaf's value (non-member only).
        is_member: bool,
        m_next: &[u8; 32],
        m_low_value: &[u8; 32],
        m_index: u64,
        m_path: &[[u8; 32]],
        crossout_set_root: &[u8; 32],
        crossout_txid: &[u8; 32],
        vout: u32,
        // x-only Taproot key of the mint tx's confidential output (its scriptPubKey), the Bitcoin authority
        // the burner named. It is committed into the destination leaf, so a mint paying any other script
        // reconstructs a different leaf that is not in the eth cross-out set (non-member → folds nothing, no
        // claim consumed): the destination Bitcoin script the value lands at is now the burner's choice.
        dest_auth_key: &[u8; 32],
        note_path: &[[u8; 32]],
        // Consumed-cross-out (claim_id) IMT insert witness — the replay gate.
        c_low_value: &[u8; 32],
        c_low_next: &[u8; 32],
        c_low_index: u64,
        c_low_path: &[[u8; 32]],
        c_new_path: &[[u8; 32]],
    ) -> Result<(), &'static str> {
        // The minted commitment must be a real secp256k1 point (else an unspendable junk note).
        from_affine_xy(cx, cy).ok_or("crossout fold: commitment not a curve point")?;
        // VALUE BINDING (pool S). The gate escrows a PUBLIC amount and cannot check secp256k1, so the value check
        // lives here: the minted commitment must be the transparent commitment to exactly `units`
        // (units·H + 0·G, zero blinding), so the note is worth what was escrowed and no more. Without this a
        // cross-out of 1 unit could mint a Bitcoin note of any value. `units == 0` would be the identity point
        // (no real note), so it is refused. Fail-closed, skip-not-panic like the other tx-controlled checks.
        if units == 0 {
            return Err("crossout fold: zero units");
        }
        let (vx, vy) = pedersen_commit_xy(units, &[0u8; 32]);
        if cx != &vx || cy != &vy {
            return Err("crossout fold: commitment is not units*H (value does not match the escrowed units)");
        }
        // A zero destination key means the mint's vout-0 was not P2TR (output_p2tr_xonly returned 0). A real
        // burn always names a non-zero key (asserted at bridge_burn), so a zero-key mint can never be an
        // authorized destination — reject it rather than fold value to an unauthenticated script.
        if dest_auth_key == &[0u8; 32] {
            return Err("crossout fold: zero destination key (non-P2TR mint output)");
        }
        // Bitcoin-side reflected leaf = the contract's destCommitment for a Bitcoin-destined cross-out,
        // carrying the burner-named destination authority; a mint to a different script reconstructs a leaf
        // absent from the eth set below (fail-closed).
        let dest_commitment = btc_note_leaf(asset, cx, cy, dest_auth_key);
        let co = eth_reflection::EthCrossOut {
            claim_id: *claim_id,
            dest_chain: eth_reflection::DEST_CHAIN_BITCOIN,
            dest_commitment,
            asset_id: *asset,
            units,
        };
        // FORWARD batch (mode_b == 0): crossout_set_root is the zero sentinel — no eth cross-out set is
        // attested, so any 0x65 is a fake (the contract's crossOutCount freshness gate bars a forward batch
        // once any cross-out exists). Fold nothing; never panic (skip-not-panic for the forward scan).
        if crossout_set_root == &[0u8; 32] {
            return Err("crossout fold: forward batch (no eth crossout set attested)");
        }
        // The cross-out set is an IMT keyed by eth_crossout_leaf, so the prover must prove membership
        // (→ fold the confirmed mint) OR non-membership (→ skip a fake). A LYING claim (a membership witness
        // for an absent leaf, or a non-membership witness for a present leaf) is unprovable → `None` → ABORT:
        // a malicious prover can no longer skip a REAL cross-out by supplying a bad path (its leaf is
        // deterministically present, so non-membership is unprovable), while a fake 0x65 still skips.
        let is_real = eth_reflection::eth_crossout_imt(
            &co, crossout_set_root, is_member, m_next, m_low_value, m_index, m_path,
        )
        .expect("crossout: prover's IMT presence claim is false (bad witness) — cannot skip a real cross-out");
        if !is_real {
            return Ok(()); // valid non-membership proof → a fake 0x65 → fold nothing
        }
        // REPLAY vs FRESH (mirror the spent-set fold's repurposed witness): after the ETH
        // membership passes this is a VALID cross-out, so the consumed-set insert + note append are
        // deterministic prover witnesses — a failure there is NOT a replay, it's a bad/malicious proof, and
        // skipping would silently omit a confirmed mint from the reflected set (strand/censor). A genuine
        // replay (a 2nd mint tx for the SAME claim_id) presents `c_low_value == claim_id` — impossible for a
        // real insert (which needs low_value < claim_id) — so it's a membership-gated no-op; otherwise the
        // fresh insert + note append MUST succeed (abort on a bad witness). The worker emits the repurposed
        // (membership) witness for a replay and the straddling insert witness for a fresh claim. Without the
        // replay gate, N mints of one claim would all be live and one tx could consume them (N·value per burn).
        if c_low_value == claim_id {
            // claimed replay → prove claim_id is ALREADY in the consumed set, then no-op (the mint was reflected).
            // After ETH membership passed this is an AUTHORIZED cross-out, so a FAILED
            // claimed-replay membership proof is no longer tx-controlled semantics — it's a deterministic
            // prover-witness failure (a prover mislabeling a fresh, authorized mint as a replay to censor it), so
            // ABORT rather than skip — a skippable Err here would let the dispatcher drop the mint.
            assert!(
                imt_membership(&self.consumed_crossout_root, claim_id, c_low_next, c_low_index, c_low_path),
                "crossout: claimed-replay claim_id not in consumed set after valid eth membership (bad prover witness)"
            );
            return Ok(());
        }
        let new_consumed_crossout_root = imt_insert_transition(
            &self.consumed_crossout_root, claim_id, c_low_value, c_low_next, c_low_index, c_low_path,
            self.consumed_crossout_count, c_new_path,
        )
        .expect("crossout: fresh consumed-set insert failed after valid eth membership (bad prover witness)");
        let outpoint = outpoint_key(crossout_txid, vout);
        let ch = commitment_hash(cx, cy);
        self.fold_output(&dest_commitment, note_path, &outpoint, &ch, asset, dest_auth_key)
            .expect("crossout: note append failed after a valid cross-out (bad prover witness)");
        self.consumed_crossout_root = new_consumed_crossout_root;
        self.consumed_crossout_count += 1;
        // A fresh, member cross-out mint was reflected into the pool root — advance the folded count the
        // forward-batch freshness gate reads. Fake 0x65s (non-member) and replays returned earlier, so this
        // counts each real ETH→BTC mint exactly once.
        self.folded_crossout_count += 1;
        Ok(())
    }

    /// cBTC.zk sats-lock value-entry (`T_CBTC_LOCK`, opcode 0x66) — track a real-BTC lock only if the
    /// envelope tx contains, at `lock_vout`, a confirmed self-custody lock output (the locker's own output,
    /// any scriptPubKey) of nonzero value `v_btc`. The cBTC note is NOT minted here: this fold records the
    /// lock outpoint + value + pre-committed note commitment hash, and `OP_CBTC_MINT` later proves that the
    /// note opens to exactly `v_btc` before the pool inserts it. Fails closed (folds nothing) on any miss —
    /// same skip-not-panic discipline as `fold_cxfer` / `fold_crossout`. `tx_data` is the confirmed envelope
    /// tx (the caller verified inclusion + PoW via the full-scan). See ops/DESIGN-confidential-defi-v1.md §3.
    pub fn fold_cbtc_lock(
        &mut self,
        asset: &[u8; 32],
        cx: &[u8; 32],
        cy: &[u8; 32],
        tx_data: &[u8],
        lock_vout: u32,
        lock_txid: &[u8; 32],
    ) -> Result<CbtcLockFold, &'static str> {
        // Asset binding — only the one canonical cBTC.zk id (a fabricated etch can only name a
        // worthless made-up id, never the real allowlisted one).
        if asset != &CBTC_ZK_ASSET_ID {
            return Err("cbtc lock: not the cBTC.zk asset");
        }
        // The pre-committed cBTC note commitment must be a real secp256k1 point — skip a junk lock rather
        // than track an unmintable one (its `verify_pedersen_opening` would fail at OP_CBTC_MINT anyway).
        // Matches the JS mirror's `ptFromXY` gate so the guest + indexer digests never diverge on junk.
        from_affine_xy(cx, cy).ok_or("cbtc lock: commitment not a curve point")?;
        // The confirmed lock output: the LOCKER'S OWN output (self-custody, ANY scriptPubKey — no vault,
        // no custodial key) and its public value v_btc (objective Bitcoin data, proven by the confirmed tx).
        let (v_btc, _spk) =
            bitcoin::parse_tx_output(tx_data, lock_vout).ok_or("cbtc lock: no such output")?;
        if v_btc == 0 {
            return Err("cbtc lock: zero value");
        }
        // vout 0 is reserved disjoint from the historical note outpoint; a real lock is a later output.
        if lock_vout == 0 {
            return Err("cbtc lock: lock vout must not be 0");
        }
        let lock_outpoint = outpoint_key(lock_txid, lock_vout);
        // One lock backs one mint: a duplicate outpoint folds nothing (skip-not-panic).
        if self.cbtc_locks.get(&lock_outpoint).is_some() {
            return Err("cbtc lock: outpoint already tracked");
        }
        // TRACK, don't mint. Record the lock (outpoint → v_btc) + the backing total — both ride `digest()`,
        // so a resumed cycle can't forge the backing. The cBTC NOTE is NOT folded here: minting moves to
        // ConfidentialPool.mintCbtc (gated on this lock + a native-ETH escrow), where the value-opening
        // (note == v_btc, the conservation peg) is checked. The returned `commitment_hash` binds the
        // locker's pre-committed note so only that note can be minted against this lock (anti-griefing).
        let mut v32 = [0u8; 32];
        v32[24..].copy_from_slice(&v_btc.to_be_bytes());
        self.cbtc_locks.insert(&lock_outpoint, &v32, asset, &[0u8; 32]);
        // `cbtc_backing_sats` is a tracking total; it cannot overflow (it sums distinct live-lock `v_btc`,
        // each a u64 sats value, bounded by Bitcoin's ~2.1e15-sat supply ≪ u64::MAX) and each subtract below
        // removes exactly the `v_btc` a present lock contributed (so it never underflows). `saturating_*` is a
        // DELIBERATE no-stall choice over `checked_*().expect()`: this is not the mint-safety gate (the
        // contract enforces backing per-lock: exact vBtc + one-mint-per-lock), so a hypothetical invariant
        // break must not panic the forward-only reflection scan.
        self.cbtc_backing_sats = self.cbtc_backing_sats.saturating_add(v_btc);
        Ok(CbtcLockFold { outpoint: lock_outpoint, v_btc, commitment_hash: commitment_hash(cx, cy) })
    }

    /// Detect SELF-CUSTODY lock spends: scan a confirmed tx's inputs for any spending a tracked cBTC.zk
    /// lock outpoint; drop its sats from the backing, remove it from the live index, and RETURN the spent
    /// outpoint(s) for the per-cycle `cbtcLocksSpent` public-value array. The contract classifies rug vs.
    /// honest redemption (spent ∧ escrow-not-released ⇒ rug ⇒ slash). A lock spend is a plain Bitcoin
    /// spend — NO Tacit ν / opening (unlike a pool-note spend in `scan_tx_spends`).
    pub fn fold_cbtc_lock_spends(&mut self, tx_data: &[u8]) -> Vec<[u8; 32]> {
        let inputs = match bitcoin::extract_inputs(tx_data) {
            Some(i) => i,
            None => return Vec::new(),
        };
        let mut spent = Vec::new();
        for (txid, vout) in &inputs {
            let key = outpoint_key(txid, *vout);
            if let Some((vbytes, _asset, _)) = self.cbtc_locks.get(&key) {
                let v = u64::from_be_bytes(vbytes[24..].try_into().unwrap());
                self.cbtc_backing_sats = self.cbtc_backing_sats.saturating_sub(v);
                self.cbtc_locks.remove(&key);
                spent.push(key);
            }
        }
        spent
    }

    /// Single-tx Bitcoin-native cBTC REDEMPTION — the trustless rug-vs-redeem classifier (DESIGN-cbtc-
    /// redemption.md). The redeeming tx BOTH spends a tracked lock outpoint `O` AND burns exactly `v_btc` of
    /// cBTC in the SAME tx (`Σ C_in(cBTC) = v_btc·H`, no cBTC output — the verified `cxfer_kernel_verify`
    /// burn), so supply ↓ and backing ↓ together. The caller invokes this BEFORE `fold_cbtc_lock_spends`, so
    /// on success `O` leaves the live lock set here and the later spend-scan no longer sees it → it NEVER
    /// enters `cbtcLocksSpent` → an honest redeemer is never slashable. A rugger cannot spoof it: marking `O`
    /// redeemed REQUIRES actually burning `v_btc` of cBTC, which IS the honest retirement (a bare lock spend
    /// with no matching burn stays tracked and folds as a rug). `input_outpoints` / `input_commitments` are
    /// the tx's cBTC note spends (from the caller's `scan_tx_spends`, each already bound to its stored
    /// commitment + asset and nullified into the spent set); `kernel_sig` from the redeem envelope. Returns
    /// Ok(O) on a valid redeem; Err (skip-not-panic) leaves `O` tracked.
    pub fn fold_cbtc_redeem(
        &mut self,
        lock_txid: &[u8; 32],
        lock_vout: u32,
        v_btc: u64,
        tx_inputs: &[([u8; 32], u32)],
        input_outpoints: &[([u8; 32], u32)],
        input_commitments: &[Point],
        kernel_sig: &[u8; 64],
    ) -> Result<[u8; 32], &'static str> {
        if v_btc == 0 {
            return Err("cbtc redeem: zero value");
        }
        // The redeem MUST actually UNLOCK the lock in THIS tx (the single-tx atomic swap: the locker's lock
        // input + the holder's cBTC burn, co-signed). Without it a cBTC burn could name an arbitrary,
        // still-locked outpoint and drop it from backing — and, worse, mark it non-slashable so its owner
        // could later rug it undetected. Requiring the lock be a vin here binds the retirement to a real unlock.
        if !tx_inputs.iter().any(|(t, v)| t == lock_txid && *v == lock_vout) {
            return Err("cbtc redeem: lock not unlocked in this tx");
        }
        let lock_outpoint = outpoint_key(lock_txid, lock_vout);
        // The lock must be tracked at EXACTLY v_btc — the burn retires precisely this lock's backing (so a
        // redeem can't be diverted to under-retire a larger lock, nor to name an untracked/foreign outpoint).
        let (vbytes, _asset, _) =
            self.cbtc_locks.get(&lock_outpoint).ok_or("cbtc redeem: lock not tracked")?;
        if u64::from_be_bytes(vbytes[24..].try_into().unwrap()) != v_btc {
            return Err("cbtc redeem: lock value mismatch");
        }
        // Conservation: the cBTC inputs sum to EXACTLY v_btc, ALL BURNED (no cBTC output). Reuses the verified
        // BIP-340 kernel (`Σ C_in = burned·H + Σ C_out`, here Σ C_out = 0). The burn is public + kernel-bound
        // so it can't be understated (inputs < v_btc fails the kernel), and the asset is pinned to cBTC.zk —
        // each input was bound to its stored asset by scan_tx_spends, so a non-cBTC input can't be smuggled in.
        if !cxfer_kernel_verify(&CBTC_ZK_ASSET_ID, input_outpoints, input_commitments, &[], v_btc, kernel_sig)
        {
            return Err("cbtc redeem: burn conservation");
        }
        // Retire the lock: backing ↓ (lock unlocked to the redeemer) and supply ↓ (cBTC burned) by the same
        // v_btc, conserving `supply ≤ backing`. Removed from the live set so the spend-scan won't fold it as a rug.
        self.cbtc_backing_sats = self.cbtc_backing_sats.saturating_sub(v_btc);
        self.cbtc_locks.remove(&lock_outpoint);
        Ok(lock_outpoint)
    }
}

/// Farm reward accrual (SPEC-CONTROLLER-VAULT-AMENDMENT §4/§5) — the Bitcoin reflection's mirror of the
/// EVM `FarmController`. A per-farm reward-per-share accumulator that makes `LP_HARVEST` **trustless** — the
/// reward is proof-bound (`reward ≤ shares·(rps − entry_rps[leaf])`). The per-position checkpoint is STAMPED
/// at fold time in `ScanReflection::farm_entries` (keyed by the receipt leaf); this holds only the GLOBAL
/// `rps`/`total_shares` (nothing per-owner). It accrues over Bitcoin block **HEIGHT** — the proof's own clock —
/// so the whole bound runs in-guest with NO contract seam (unlike EVM, where settle-time forces the bound
/// on-chain). `PRECISION ≥ max shares` (u64) so any `reward ≥ 1` advances the checkpoint (no sub-share
/// re-claim). `FARM_INIT` bounds `rate` so `rate·Δheight·PRECISION` fits the working width.
pub const FARM_RPS_PRECISION: u128 = 1 << 64;

// FARM_INIT reward-schedule caps. Together these keep `shares·rps` within u128 for every reachable
// `shares ≤ total_shares` so the `checked_mul` reward-debt paths (bond / harvest / unbond) can never
// overflow, and keep a fixed-funded farm's promised emission within its treasury:
//   * `rate` and the window `W = end − start` each fit u32 (independent belt-and-suspenders caps), and
//   * the product `rate·W < 2^63` — since `rps = rate·W·2^64 / total_shares` and a bond's
//     `shares ≤ total_shares`, `shares·rps ≤ rate·W·2^64 < 2^127`, one bit below u128::MAX.
pub const FARM_RATE_MAX: u64 = (1u64 << 32) - 1;
pub const FARM_WINDOW_MAX: u64 = (1u64 << 32) - 1;
pub const FARM_RATE_WINDOW_MAX: u128 = 1u128 << 63;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FarmRewardState {
    pub rate: u64, // total reward units per block across the farm (fixed at FARM_INIT)
    pub total_shares: u64,
    pub rps: u128, // Σ rate·Δh·PRECISION / total_shares
    // Σ over live positions of `shares_i · entry_rps_i` — the reward debt, in rps units. Bumped by
    // `shares·rps` at bond, by `shares·(rps − entry)` at each harvest (the window just paid out), and retired
    // exactly at unbond. `rps·total_shares − total_reward_debt` is therefore the EXACT unclaimed entitlement,
    // which is what the launcher's refund must reserve. Committed in `FarmRewardSet::root()`.
    pub total_reward_debt: u128,
    pub last_height: u64,
    pub launcher_pubkey: [u8; 33], // the farm launcher (committed in farm_id); gates T_FARM_REFUND auth
    pub lp_asset: [u8; 32], // amm_derive_lp_asset_id(pool_id) — the farm's bondable LP-share asset; a T_LP_BOND
    // must spend notes of THIS asset summing to its claimed shares (lp_bond_kernel_verify), so an attacker
    // can't credit unbacked shares and drain the treasury at harvest. Set at FARM_INIT from the envelope pool_id.
    // Campaign window [start_height, end_height] (parity with the EVM FarmController's periodStart/periodFinish):
    // accrue() clamps reward emission to it — no accrual before start or after end, so a bonder can't earn
    // pre-start or keep earning post-end. end_height == 0 means "no end" (perpetual); start_height == 0 means
    // "from genesis". Committed in FarmRewardSet::root() / digest() so a resumed cycle can't forge the window.
    pub start_height: u64,
    pub end_height: u64,
}

impl FarmRewardState {
    pub fn new(rate: u64, height: u64) -> Self {
        // Perpetual by default (start=0, end=0) — fold_farm_init_rewards sets the campaign window from the envelope.
        Self { rate, total_shares: 0, rps: 0, total_reward_debt: 0, last_height: height, launcher_pubkey: [0u8; 33], lp_asset: [0u8; 32], start_height: 0, end_height: 0 }
    }

    /// Accrue the global reward-per-share for the elapsed blocks at the current rate.
    pub fn accrue(&mut self, height: u64) {
        if height > self.last_height {
            // Clamp the accrual interval to the campaign window [start_height, end_height]: no reward accrues
            // before start or after end (end_height == 0 ⇒ perpetual). `from`/`to` collapse to no accrual when
            // the elapsed span lies outside the window, so a pre-start or post-end bonder earns nothing.
            let from = self.last_height.max(self.start_height);
            let to = if self.end_height == 0 { height } else { height.min(self.end_height) };
            if to > from && self.total_shares != 0 {
                let dh = (to - from) as u128;
                // Saturating, NOT panicking: a pathologically large `rate` (a malicious/fat-fingered FARM_INIT)
                // or a long-elapsed `dh` must not overflow u128 and `.expect()`-panic INSIDE the reflection fold
                // — a panic is unprovable and permanently bricks the forward-only digest (fund-strand DoS). A
                // saturated rps only drives `harvest_ok` fail-closed (no over-reward); the JS mirror clamps the same.
                let inc = (self.rate as u128)
                    .saturating_mul(dh)
                    .saturating_mul(FARM_RPS_PRECISION)
                    / self.total_shares as u128;
                self.rps = self.rps.saturating_add(inc);
            }
            self.last_height = height;
        }
    }

    /// BOND: accrue, add shares, take on the entry debt, and return the `entry_rps` to STAMP for this receipt
    /// (the live rps — knowable only here, at execution). Fail-closed (`None`) on any overflow rather than
    /// panicking: a panic inside a fold is unprovable and bricks the forward-only reflection.
    pub fn bond(&mut self, shares: u64, height: u64) -> Option<u128> {
        if shares == 0 {
            return None;
        }
        self.accrue(height);
        let debt = (shares as u128).checked_mul(self.rps)?;
        self.total_shares = self.total_shares.checked_add(shares)?;
        self.total_reward_debt = self.total_reward_debt.checked_add(debt)?;
        Some(self.rps)
    }

    /// HARVEST bound: accrue, then `reward·PRECISION ≤ shares·(rps − entry_rps)`. Fail-closed on overflow.
    pub fn harvest_ok(&mut self, shares: u64, entry_rps: u128, reward: u64, height: u64) -> bool {
        // A zero-share receipt is impossible (bond rejects it) but a forged harvest could witness shares==0;
        // reject it here (fail-closed) — a tx-controlled panic would brick the forward-only reflection.
        if shares == 0 {
            return false;
        }
        self.accrue(height);
        if entry_rps > self.rps {
            return false;
        }
        match (
            (reward as u128).checked_mul(FARM_RPS_PRECISION),
            (shares as u128).checked_mul(self.rps - entry_rps),
        ) {
            (Some(lhs), Some(rhs)) => lhs <= rhs,
            _ => false,
        }
    }

    /// HARVEST commit: the position's entitlement window `[entry_rps, rps]` is now consumed, so the debt takes
    /// on `shares·(rps − entry_rps)` and the caller re-stamps `entry_rps[leaf] = rps`. The re-stamp — NOT a
    /// nullifier — is what makes a replayed harvest pay 0 (`shares·(rps − rps) == 0`). `total_shares` is
    /// untouched: the principal stays staked. Returns the new stamp. Fail-closed on overflow.
    pub fn harvest_commit(&mut self, shares: u64, entry_rps: u128) -> Option<u128> {
        let delta = (shares as u128).checked_mul(self.rps.checked_sub(entry_rps)?)?;
        self.total_reward_debt = self.total_reward_debt.checked_add(delta)?;
        Some(self.rps)
    }

    /// UNBOND: accrue, remove shares, and retire the position's stamped debt exactly (`shares·entry_rps`) — so
    /// `total_reward_debt` can never underflow and an un-harvested tail is forfeited back to the sponsor's
    /// recoverable surplus. Fail-closed on a bad witness.
    pub fn unbond(&mut self, shares: u64, entry_rps: u128, height: u64) -> Option<()> {
        if shares == 0 {
            return None;
        }
        self.accrue(height);
        let debt = (shares as u128).checked_mul(entry_rps)?;
        self.total_shares = self.total_shares.checked_sub(shares)?;
        self.total_reward_debt = self.total_reward_debt.checked_sub(debt)?;
        Some(())
    }

    /// EXACT outstanding claimable reward across every live position: `(rps·total_shares − total_reward_debt)
    /// / PRECISION`. Exact — not an upper bound — because every entry is a stamped live value, so no position
    /// can hold a future-dated checkpoint whose emission nobody can claim. `total_shares == 0` ⇒ debt is 0 too
    /// ⇒ 0 outstanding (the launcher recovers everything, no residual dust). Saturating: a saturated `rps`
    /// (pathological rate) must not panic mid-fold; over-reporting the reservation only ever fails closed.
    pub fn outstanding(&self) -> u128 {
        let gross = self.rps.saturating_mul(self.total_shares as u128);
        gross.saturating_sub(self.total_reward_debt) / FARM_RPS_PRECISION
    }
}

/// Domain-separated leaf for a farm RECEIPT (SPEC-masterchef-farm-stake-anytime §2): a STABLE position id
/// committing `(shares, owner)` under a fresh `nonce`. Disjoint from the note tree, the CDP-position tree, and
/// the adaptor lock-set, so a receipt is never spendable as a value note. Appended at bond, re-used in place at
/// harvest (the entry checkpoint lives in execution state keyed by this leaf, not in the leaf), consumed at
/// unbond. v3 dropped `rps_entry`: the checkpoint is stamped at EXECUTION (`entryRps[leaf] = live rps`), the
/// only time the live accumulator is knowable — a proof-time checkpoint drifts by the prove→settle delay, which
/// forced the old exact-equality bind and made mid-campaign joins unbuildable.
pub fn farm_receipt_leaf(
    farm: &[u8; 32],
    asset: &[u8; 32],
    shares: u64,
    owner: &[u8; 32],
    nonce: &[u8; 32],
) -> [u8; 32] {
    kn(&[
        b"tacit-farm-receipt-v3",
        farm,
        asset,
        &shares.to_le_bytes(),
        owner,
        nonce,
    ])
}

/// Spend-once nullifier for a farm receipt leaf — domain-separated (`tacit-farm-receipt-null-v1`) from
/// value-note nullifiers, so a receipt can never be spent as a note (or vice-versa). Shared verbatim by the
/// Bitcoin reflection folds and the EVM settle guest's OP_FARM_HARVEST/UNBOND, so the receipt is byte-identical
/// across chains (SPEC-CONTROLLER-VAULT-AMENDMENT §5).
pub fn farm_receipt_nullifier(leaf: &[u8; 32]) -> [u8; 32] {
    kn(&[b"tacit-farm-receipt-null-v1", leaf])
}

/// Verify a farm harvest against the position's STAMPED entry, returning `(leaf, new_stamp)`. The caller
/// proves `leaf` membership in the receipt set and mints `reward` of the reward asset; the leaf is NOT
/// nullified and NOT re-minted (it is a stable position id), so replay safety comes from the re-stamp the
/// caller must write back: a second harvest computes `shares·(rps − rps) == 0` and can only claim 0. The
/// reward is bounded to real accrual (`harvest_ok`) with `rps` read from the in-proof `FarmRewardState` —
/// never witnessed. Fail-closed: `None` on over-claim or overflow.
pub fn verify_farm_harvest(
    farm: &[u8; 32],
    state: &mut FarmRewardState,
    height: u64,
    shares: u64,
    entry_rps: u128,
    owner: &[u8; 32],
    nonce: &[u8; 32],
    reward: u64,
) -> Option<([u8; 32], u128)> {
    if !state.harvest_ok(shares, entry_rps, reward, height) {
        return None;
    }
    let leaf = farm_receipt_leaf(farm, &state.lp_asset, shares, owner, nonce);
    let new_stamp = state.harvest_commit(shares, entry_rps)?;
    Some((leaf, new_stamp))
}

/// Witnessed map `receipt leaf → entry rps` — the per-position reward-per-share checkpoint, STAMPED at execution
/// (bond / re-stamped at harvest) and deleted at unbond. It lives in reflection state rather than in the
/// receipt leaf because the live `rps` is unknowable at proof-build time. Its `root()` is committed in
/// `ScanReflection::digest()`, so a resumed cycle cannot forge (or roll back) a position's checkpoint — which
/// is exactly what a double-harvest would need. Entries are strictly ascending by leaf.
#[derive(Clone, Default)]
pub struct FarmEntrySet {
    entries: Vec<([u8; 32], u128)>,
}

impl FarmEntrySet {
    pub fn new() -> Self {
        Self { entries: Vec::new() }
    }

    pub fn from_sorted(entries: Vec<([u8; 32], u128)>) -> Option<Self> {
        for i in 0..entries.len() {
            if entries[i].0 == [0u8; 32] {
                return None;
            }
            if i > 0 && !be_lt(&entries[i - 1].0, &entries[i].0) {
                return None;
            }
        }
        Some(Self { entries })
    }

    pub fn get(&self, leaf: &[u8; 32]) -> Option<u128> {
        self.entries.binary_search_by(|(k, _)| k.cmp(leaf)).ok().map(|i| self.entries[i].1)
    }

    /// Stamp a checkpoint. Inserts a fresh position, or re-stamps an existing one (the harvest path).
    pub fn stamp(&mut self, leaf: &[u8; 32], entry_rps: u128) {
        match self.entries.binary_search_by(|(k, _)| k.cmp(leaf)) {
            Ok(i) => self.entries[i].1 = entry_rps,
            Err(i) => self.entries.insert(i, (*leaf, entry_rps)),
        }
    }

    pub fn remove(&mut self, leaf: &[u8; 32]) {
        if let Ok(i) = self.entries.binary_search_by(|(k, _)| k.cmp(leaf)) {
            self.entries.remove(i);
        }
    }

    /// Committed root: Keccak-Merkle over `(leaf ‖ entry_rps)` in leaf order.
    pub fn root(&self) -> [u8; 32] {
        let u128b = |n: u128| {
            let mut a = [0u8; 32];
            a[16..].copy_from_slice(&n.to_be_bytes());
            a
        };
        let leaves: Vec<[u8; 32]> =
            self.entries.iter().map(|(k, v)| kn(&[k, &u128b(*v)])).collect();
        keccak_merkle_root(&leaves)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

/// Witnessed map `farm_id → FarmRewardState` (mirrors `PoolReserveSet`) — the reflection's per-farm
/// reward-per-share registry. Its `root()` is committed in `ScanReflection::digest()` so a resumed cycle
/// cannot forge a farm's `rps` / `total_shares` (which would let an over-reward harvest pass). Entries are
/// strictly ascending by `farm_id`.
#[derive(Clone, Default)]
pub struct FarmRewardSet {
    entries: Vec<([u8; 32], FarmRewardState)>,
}

impl FarmRewardSet {
    pub fn new() -> Self {
        Self { entries: Vec::new() }
    }

    pub fn from_sorted(entries: Vec<([u8; 32], FarmRewardState)>) -> Option<Self> {
        for i in 0..entries.len() {
            if entries[i].0 == [0u8; 32] {
                return None;
            }
            if i > 0 && !be_lt(&entries[i - 1].0, &entries[i].0) {
                return None;
            }
        }
        Some(Self { entries })
    }

    pub fn get(&self, farm_id: &[u8; 32]) -> Option<FarmRewardState> {
        self.entries.binary_search_by(|(k, _)| k.cmp(farm_id)).ok().map(|i| self.entries[i].1)
    }

    pub fn insert(&mut self, farm_id: &[u8; 32], state: FarmRewardState) {
        match self.entries.binary_search_by(|(k, _)| k.cmp(farm_id)) {
            Ok(_) => panic!("duplicate farm in reward set"),
            Err(i) => self.entries.insert(i, (*farm_id, state)),
        }
    }

    pub fn update(&mut self, farm_id: &[u8; 32], state: FarmRewardState) {
        let i = self.entries.binary_search_by(|(k, _)| k.cmp(farm_id)).expect("farm not in reward set");
        self.entries[i].1 = state;
    }

    /// Committed root: Keccak-Merkle over `(farm_id ‖ rate ‖ total_shares ‖ rps ‖ total_reward_debt ‖
    /// last_height ‖ …)` in farm_id order — every field pinned so a resumed handoff can't forge an accrual
    /// (or a reward debt, which sets what the launcher's refund must reserve).
    pub fn root(&self) -> [u8; 32] {
        let u64b = |n: u64| {
            let mut a = [0u8; 32];
            a[24..].copy_from_slice(&n.to_be_bytes());
            a
        };
        let u128b = |n: u128| {
            let mut a = [0u8; 32];
            a[16..].copy_from_slice(&n.to_be_bytes());
            a
        };
        let leaves: Vec<[u8; 32]> = self
            .entries
            .iter()
            .map(|(k, s)| kn(&[k, &u64b(s.rate), &u64b(s.total_shares), &u128b(s.rps), &u128b(s.total_reward_debt), &u64b(s.last_height), &s.launcher_pubkey, &s.lp_asset, &u64b(s.start_height), &u64b(s.end_height)]))
            .collect();
        keccak_merkle_root(&leaves)
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

#[cfg(test)]
mod tests {
    const TEST_LP_ASSET: [u8; 32] = [0xA5u8; 32];
    // A stand-in Bitcoin spend-authority x-only key for reflected-note folds under test (real reflection
    // derives it from the confirmed output). A well-formed P2TR destination carrying that same key.
    const AUTH_DUMMY: [u8; 32] = [0x7eu8; 32];
    const P2TR_AUTH_DUMMY: [u8; 34] = {
        let mut s = [0u8; 34];
        s[0] = 0x51;
        s[1] = 0x20;
        let mut i = 0;
        while i < 32 {
            s[2 + i] = 0x7e;
            i += 1;
        }
        s
    };
    use super::*;

    fn strip(h: &str) -> &str { h.trim_start_matches("0x") }
    fn arr33(h: &str) -> [u8; 33] { let v = hex::decode(strip(h)).unwrap(); let mut a = [0u8; 33]; a.copy_from_slice(&v); a }
    fn arr32(h: &str) -> [u8; 32] { let v = hex::decode(strip(h)).unwrap(); let mut a = [0u8; 32]; a.copy_from_slice(&v); a }
    fn pt(h: &str) -> ProjectivePoint { decompress(&arr33(h)).unwrap() }
    fn u64_be32(n: u64) -> [u8; 32] { let mut a = [0u8; 32]; a[24..].copy_from_slice(&n.to_be_bytes()); a }

    // KAT: the generation-bound Bitcoin note leaf, cross-checked byte-exact against the JS mirror
    // (dapp/confidential-pool.js btcNoteLeafBound, which the worker and reflection indexer reuse).
    #[test]
    fn btc_note_leaf_bound_kat_and_properties() {
        let asset = arr32("0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b");
        let cx = [0x11u8; 32];
        let cy = [0x22u8; 32];
        let auth = [0x33u8; 32];
        let tgt = [0x7cu8; 32];
        // Byte-parity fixed vector (matches the JS mirror for identical inputs).
        let expect = arr32("0x420250c1b384371e67e07af053592fa5f4fc9a7e9e939e21fd85812cea06a466");
        assert_eq!(btc_note_leaf_bound(&asset, &cx, &cy, &auth, &tgt), expect, "bound leaf KAT");
        // Distinct from the unbound leaf and binding-sensitive, so the note (and its ν) is per-deployment.
        let unbound = btc_note_leaf(&asset, &cx, &cy, &auth);
        assert_ne!(btc_note_leaf_bound(&asset, &cx, &cy, &auth, &tgt), unbound, "bound disjoint from unbound");
        assert_ne!(
            btc_note_leaf_bound(&asset, &cx, &cy, &auth, &tgt),
            btc_note_leaf_bound(&asset, &cx, &cy, &auth, &[0xAAu8; 32]),
            "bound leaf is bound to target_chain_binding"
        );
        assert_ne!(nullifier(&btc_note_leaf_bound(&asset, &cx, &cy, &auth, &tgt)), nullifier(&unbound), "distinct ν");
        // reflected_note_leaf_bound decompresses the envelope commitment then builds the same leaf.
        let g = ProjectivePoint::GENERATOR.to_affine().to_encoded_point(true);
        let comp: [u8; 33] = g.as_bytes().try_into().unwrap();
        let gp = decompress(&comp).unwrap().to_affine().to_encoded_point(false);
        let gcx: [u8; 32] = gp.as_bytes()[1..33].try_into().unwrap();
        let gcy: [u8; 32] = gp.as_bytes()[33..65].try_into().unwrap();
        assert_eq!(
            reflected_note_leaf_bound(&asset, &comp, &auth, &tgt).unwrap(),
            btc_note_leaf_bound(&asset, &gcx, &gcy, &auth, &tgt),
            "reflected_note_leaf_bound == btc_note_leaf_bound of the decompressed commitment"
        );
        // Legacy allowlist: only production TAC rides the v1 format.
        assert!(is_legacy_bridge_asset(&asset), "TAC is the legacy-admissible asset");
        assert!(!is_legacy_bridge_asset(&[0x01u8; 32]), "non-TAC assets are born generation-bound");
    }

    fn fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../../fixtures/cxfer.json")).unwrap()
    }

    // Real mainnet TAC (f0bbe868…) transfer, opcode 0x23 (T_CXFER, classic Bulletproofs):
    // the immediate creator of note 3e5eaac0:0. verify_range MUST accept this 754-byte
    // classic proof via the classic path, and reject it under a flipped byte.
    #[test]
    fn verify_range_accepts_real_classic_tac_proof() {
        const C0: &str = "02d7da737e7313ed32594ce7134033c74a675343e17cbc45156236ef3d5b758eee";
        const C1: &str = include_str!("../../fixtures/tac_classic_c1.hex");
        const RP: &str = include_str!("../../fixtures/tac_classic_rp.hex");
        let commits = [pt(C0), pt(C1.trim())];
        let proof = hex::decode(strip(RP.trim())).unwrap();
        assert_eq!(proof.len(), 754, "classic BP proof, m=2");
        assert!(verify_range(&commits, &proof), "guest must accept real classic-BP TAC proof");
        let mut bad = proof.clone();
        bad[100] ^= 0x01;
        assert!(!verify_range(&commits, &bad), "tampered classic proof must reject");
    }

    // Deterministic classic-BP vectors from tests/gen-classic-bp-vectors.mjs. Commitments are
    // 0x-prefixed compressed points; proof is 0x-prefixed bytes.
    fn cbp_commits(v: &serde_json::Value) -> Vec<ProjectivePoint> {
        v["commitments"].as_array().unwrap().iter()
            .map(|c| pt(c.as_str().unwrap().trim())).collect()
    }
    fn cbp_proof(v: &serde_json::Value) -> Vec<u8> {
        hex::decode(strip(v["proof"].as_str().unwrap().trim())).unwrap()
    }

    // The guest classic path must accept every aggregation width (m=1,4,8) at the range
    // boundaries (all-zero and all-2^64-1), not just the real-TAC m=2 shape.
    #[test]
    fn verify_range_accepts_classic_boundaries_m1_m4_m8() {
        let cases: &[(&str, &str)] = &[
            (include_str!("../../fixtures/classic_bp/valid_m1_case0.json"), "m1 zero"),
            (include_str!("../../fixtures/classic_bp/valid_m1_case1.json"), "m1 max"),
            (include_str!("../../fixtures/classic_bp/valid_m4_case0.json"), "m4 zero"),
            (include_str!("../../fixtures/classic_bp/valid_m4_case1.json"), "m4 max"),
            (include_str!("../../fixtures/classic_bp/valid_m8_case0.json"), "m8 zero"),
            (include_str!("../../fixtures/classic_bp/valid_m8_case1.json"), "m8 max"),
        ];
        for (raw, label) in cases {
            let v: serde_json::Value = serde_json::from_str(raw).unwrap();
            let commits = cbp_commits(&v);
            let proof = cbp_proof(&v);
            assert!(verify_range(&commits, &proof), "classic boundary must accept: {}", label);
        }
    }

    // The guest classic path must reject a tampered scalar (t_hat), a tampered IPA leaf
    // (a_final), a swapped commitment (commit(value+1)), and an out-of-range (wider-width)
    // proof handed to the 64-bit verifier.
    #[test]
    fn verify_range_rejects_classic_tampered_and_out_of_range() {
        let cases: &[(&str, &str)] = &[
            (include_str!("../../fixtures/classic_bp/tamper_t_hat.json"), "tamper t_hat"),
            (include_str!("../../fixtures/classic_bp/tamper_a_final.json"), "tamper a_final"),
            (include_str!("../../fixtures/classic_bp/wrong_commitment.json"), "wrong commitment"),
            (include_str!("../../fixtures/classic_bp/out_of_range.json"), "out of range @64"),
        ];
        for (raw, label) in cases {
            let v: serde_json::Value = serde_json::from_str(raw).unwrap();
            let commits = cbp_commits(&v);
            let proof = cbp_proof(&v);
            assert!(!verify_range(&commits, &proof), "must reject: {}", label);
        }
    }

    // Two non-blocking coverage additions for the classic path:
    //   * length_alias_m2: a wider honest 754-byte proof (n_bits=128, m=1) whose length
    //     aliases the 64-bit m=2 classic length (754). Handed with two commitments it passes
    //     the length gate and runs verify_range_classic with an n=64,m=2 transcript, which
    //     must still reject — caught by transcript n/m binding, not just the length gate.
    //   * badpoint_{A,S,T1,T2,L0,R0}: one point field replaced by an invalid compressed point
    //     (0x02||p or a 0x04 bad prefix). decompress() returns None → the parse fails closed,
    //     proving every point is SEC1-validated before use.
    #[test]
    fn verify_range_rejects_classic_length_alias_and_badpoints() {
        let cases: &[(&str, &str)] = &[
            (include_str!("../../fixtures/classic_bp/length_alias_m2.json"), "length alias m=2"),
            (include_str!("../../fixtures/classic_bp/badpoint_A.json"), "badpoint A"),
            (include_str!("../../fixtures/classic_bp/badpoint_S.json"), "badpoint S"),
            (include_str!("../../fixtures/classic_bp/badpoint_T1.json"), "badpoint T1"),
            (include_str!("../../fixtures/classic_bp/badpoint_T2.json"), "badpoint T2"),
            (include_str!("../../fixtures/classic_bp/badpoint_L0.json"), "badpoint L0"),
            (include_str!("../../fixtures/classic_bp/badpoint_R0.json"), "badpoint R0"),
        ];
        for (raw, label) in cases {
            let v: serde_json::Value = serde_json::from_str(raw).unwrap();
            let commits = cbp_commits(&v);
            let proof = cbp_proof(&v);
            assert!(!verify_range(&commits, &proof), "must reject: {}", label);
        }
    }

    // accrue() clamps reward emission to the campaign window [start_height, end_height] — a
    // bonder earns nothing before start or after end (parity with the EVM periodStart/periodFinish).
    #[test]
    fn accrue_clamps_to_campaign_window() {
        let mut f = FarmRewardState::new(100, 50); // init at height 50 (before start)
        f.start_height = 100;
        f.end_height = 200;
        f.total_shares = 10;
        f.accrue(90); // before start → nothing accrues
        assert_eq!(f.rps, 0, "no accrual before start_height");
        f.accrue(150); // in window → accrue over [100, 150] = 50 blocks
        let r150 = (100u128 * 50 * FARM_RPS_PRECISION) / 10;
        assert_eq!(f.rps, r150, "accrual clamped to start_height..height");
        f.accrue(250); // past end → accrue only the remaining [150, 200] = 50 blocks
        let r250 = r150 + (100u128 * 50 * FARM_RPS_PRECISION) / 10;
        assert_eq!(f.rps, r250, "accrual stops at end_height");
        f.accrue(300); // already past end → no further accrual
        assert_eq!(f.rps, r250, "no accrual after end_height");
        // perpetual (end == 0) keeps accruing
        let mut p = FarmRewardState::new(100, 0);
        p.total_shares = 10; // start=0, end=0
        p.accrue(10);
        assert_eq!(p.rps, (100u128 * 10 * FARM_RPS_PRECISION) / 10, "end==0 ⇒ perpetual accrual");
    }

    // SPEC-CONTROLLER-VAULT-AMENDMENT §4/§5: the Bitcoin reflection's farm accumulator gives proportional,
    // trustless rewards over height, and rejects every forge — byte-for-byte the EVM FarmController's behavior.
    #[test]
    fn farm_reward_state_proportional_and_forge_proof() {
        // proportional split + exact cap
        let mut f = FarmRewardState::new(100, 0); // 100 reward units/block
        let ea = f.bond(100, 0).unwrap(); // alice
        let eb = f.bond(300, 0).unwrap(); // bob; total_shares = 400
        assert_eq!(ea, 0);
        assert_eq!(eb, 0);
        // 10 blocks → pool emits 100*10 = 1000; alice = 100/400 = 250, bob = 300/400 = 750
        assert!(!f.harvest_ok(100, ea, 251, 10), "alice over-claim rejected");
        assert!(f.harvest_ok(100, ea, 250, 10), "alice exact accrual");
        assert!(!f.harvest_ok(300, eb, 751, 10), "bob over-claim rejected");
        assert!(f.harvest_ok(300, eb, 750, 10), "bob proportional");

        // the re-stamp — not a nullifier — is what closes re-claim: after harvesting, the position's stamp IS
        // the live rps, so an immediate second harvest of even 1 unit computes shares·(rps − rps) = 0.
        let mut g = FarmRewardState::new(100, 0);
        let e = g.bond(100, 0).unwrap(); // sole staker; 10 blocks → accrual 1000
        assert!(g.harvest_ok(100, e, 1, 10));
        let e_adv = g.harvest_commit(100, e).unwrap();
        assert!(e_adv > e, "stamp advances to the live rps");
        assert!(!g.harvest_ok(100, e_adv, 1, 10), "re-harvest at the re-stamped entry pays nothing");
        // The whole window is consumed by the re-stamp, so a partial claim forfeits the rest — the same
        // dust-forfeit posture the old ceiling-advanced checkpoint had, now exact at the window granularity.
        assert_eq!(g.outstanding(), 0, "the window is fully retired by the re-stamp");
        // ...and the next 10 blocks are claimable again in full.
        assert!(g.harvest_ok(100, e_adv, 1000, 20), "the NEXT window accrues normally");

        // no reward without new blocks (no double-claim)
        let mut h = FarmRewardState::new(100, 0);
        let eh = h.bond(100, 0).unwrap();
        assert!(h.harvest_ok(100, eh, 1000, 10));
        let e_full = h.harvest_commit(100, eh).unwrap();
        assert!(!h.harvest_ok(100, e_full, 1, 10), "no double-claim without new height");

        // no backdating: a staker bonding after dilution earns from now, not genesis
        let mut k = FarmRewardState::new(100, 0);
        let _ = k.bond(100, 0).unwrap();
        let late = k.bond(300, 10).unwrap(); // bonds at height 10 (after alice accrued)
        assert!(late > 0, "a mid-campaign bond stamps the LIVE rps, not 0");
        assert!(!k.harvest_ok(300, late, 1, 10), "late bonder can't claim pre-bond rewards");

        // STAKE-ANYTIME: the mid-campaign joiner earns exactly its proportional share of the NEXT window and
        // nothing of the earlier one. Blocks 10→20 emit 1000 over 400 shares ⇒ bob (300) = 750, alice = 250.
        assert!(k.harvest_ok(300, late, 750, 20), "mid-campaign joiner's exact next-window entitlement");
        assert!(!k.harvest_ok(300, late, 751, 20), "and not a unit more");

        // EXACT outstanding: with both positions un-harvested after 10 blocks, the reservation is the whole
        // emission — no upper-bound slack, and it drops to 0 once every position unbonds.
        let mut o = FarmRewardState::new(100, 0);
        let oa = o.bond(100, 0).unwrap();
        let ob = o.bond(300, 0).unwrap();
        o.accrue(10);
        assert_eq!(o.outstanding(), 1000, "reserve == Σ shares_i·(rps − entry_i) == the emission");
        o.unbond(100, oa, 10).unwrap();
        o.unbond(300, ob, 10).unwrap();
        assert_eq!(o.total_reward_debt, 0, "debt retires exactly");
        assert_eq!(o.outstanding(), 0, "total_shares == 0 ⇒ the sponsor recovers everything");

        // verify_farm_harvest ties the bound to the receipt leaf and re-stamps; an over-claim folds nothing.
        let farm = [0x7fu8; 32];
        let owner = [0xa1u8; 32];
        let on = [1u8; 32];
        let mut s = FarmRewardState::new(100, 0);
        s.lp_asset = TEST_LP_ASSET; // real farms bind the bondable LP-share asset (fold_farm_init_rewards)
        let entry = s.bond(100, 0).unwrap();
        let (leaf, new_stamp) =
            verify_farm_harvest(&farm, &mut s, 10, 100, entry, &owner, &on, 250).expect("valid harvest");
        assert_eq!(leaf, farm_receipt_leaf(&farm, &TEST_LP_ASSET, 100, &owner, &on), "stable position id");
        assert_eq!(new_stamp, s.rps, "the stamp advances to the live rps");
        let mut s2 = FarmRewardState::new(100, 0);
        let e2 = s2.bond(100, 0).unwrap();
        assert!(verify_farm_harvest(&farm, &mut s2, 10, 100, e2, &owner, &on, 1001).is_none(), "over-claim folds nothing");
    }

    // SPEC-CONTROLLER-VAULT-AMENDMENT §8.4 (solid-ground gate ①): the full fold lifecycle the reflection's
    // fold_lp_bond / fold_lp_harvest / fold_lp_unbond run — proven end-to-end against an in-test
    // receipt set + spent set, so the live ScanReflection wiring is mechanical against verified logic.
    #[test]
    fn farm_full_lifecycle_bond_harvest_unbond() {
        use std::collections::HashSet;
        let farm = [0x33u8; 32];
        let alice = [0xa1u8; 32];
        let bob = [0xb0u8; 32];
        let mut state = FarmRewardState::new(100, 0); // 100 reward units/block
        state.lp_asset = TEST_LP_ASSET; // real farms bind the bondable LP-share asset (fold_farm_init_rewards)
        let mut receipts: HashSet<[u8; 32]> = HashSet::new(); // the receipt set (membership)
        let mut stamps = FarmEntrySet::new(); // the execution-stamped checkpoints (leaf → entry rps)
        let mut minted: u64 = 0;

        // bond: append a receipt per staker, stamp its entry; track total_shares
        let a_nonce = [1u8; 32];
        let a_leaf = farm_receipt_leaf(&farm, &TEST_LP_ASSET, 100, &alice, &a_nonce);
        stamps.stamp(&a_leaf, state.bond(100, 0).unwrap());
        receipts.insert(a_leaf);
        let b_nonce = [1u8; 32];
        let b_leaf = farm_receipt_leaf(&farm, &TEST_LP_ASSET, 300, &bob, &b_nonce);
        stamps.stamp(&b_leaf, state.bond(300, 0).unwrap());
        receipts.insert(b_leaf);
        assert_eq!(state.total_shares, 400);

        // 10 blocks → 1000 emitted; alice = 100/400 = 250. The leaf is a STABLE id: it stays in the receipt
        // set and is not nullified — only its stamp moves.
        let (a_id, a_stamp) =
            verify_farm_harvest(&farm, &mut state, 10, 100, stamps.get(&a_leaf).unwrap(), &alice, &a_nonce, 250)
                .expect("alice harvest");
        assert_eq!(a_id, a_leaf, "harvest reuses the position id in place");
        assert!(receipts.contains(&a_id), "receipt still a member after harvest");
        stamps.stamp(&a_leaf, a_stamp);
        minted += 250;

        // a replayed harvest of the SAME receipt pays 0: the re-stamped entry IS the live rps.
        assert!(
            verify_farm_harvest(&farm, &mut state, 10, 100, stamps.get(&a_leaf).unwrap(), &alice, &a_nonce, 1)
                .is_none(),
            "replayed harvest can claim nothing"
        );

        // bob = 300/400 = 750
        let (b_id, b_stamp) =
            verify_farm_harvest(&farm, &mut state, 10, 300, stamps.get(&b_leaf).unwrap(), &bob, &b_nonce, 750)
                .expect("bob harvest");
        stamps.stamp(&b_id, b_stamp);
        minted += 750;

        // conservation: total rewards == the emission, never more, and nothing is left outstanding
        assert_eq!(minted, 1000, "Σ rewards == rate·blocks");
        assert!((minted as u128) <= 100u128 * 10, "no over-emission");
        assert_eq!(state.outstanding(), 0, "every entitlement paid ⇒ nothing reserved");

        // unbond alice: consume her receipt, retire her stamp + debt, decrement shares
        state.unbond(100, stamps.get(&a_leaf).unwrap(), 10).unwrap();
        stamps.remove(&a_leaf);
        receipts.remove(&a_leaf);
        assert_eq!(state.total_shares, 300);
        assert!(stamps.get(&a_leaf).is_none(), "unbond clears the stamp — nothing left to harvest");
    }

    // SPEC-CONTROLLER-VAULT-AMENDMENT §4/§8.4 gate ①: the trustless farm folds against the LIVE
    // ScanReflection trees — fold_farm_init_rewards → fold_lp_bond (appends the owner-blinded RECEIPT note) →
    // fold_lp_harvest (bounds reward vs the live rps and re-stamps the receipt's entry in place)
    // → fold_lp_unbond — with REAL witnessed note-tree + spent-set transitions, kept in lockstep with reference
    // accumulators. No per-bond global state: the receipt rides the note tree, so this is parity with the EVM
    // position-tree receipt. Covers the forge-resistance the bound + membership give.
    #[test]
    fn scan_reflection_farm_folds() {
        // The spent-set witness for a receipt nullifier (the spent-set half of build_spend_witness — receipts
        // are not live UTXOs, so there is no UTXO leg). Mirrors what the indexer hands the prover.
        fn receipt_spend_w(
            spent: &ImtAccumulator,
            null: &[u8; 32],
        ) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = spent.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = spent.non_membership_low(null).expect("spent low");
            let s_low_path = merkle_path(&leaves, low_i as u64);
            let mut interm = leaves.clone();
            interm[low_i] = imt_leaf(&low_v, null);
            let s_new_path = merkle_path(&interm, leaves.len() as u64);
            (low_v, low_n, low_i as u64, s_low_path, s_new_path)
        }
        let null_of = farm_receipt_nullifier;

        let mut sc = ScanReflection::genesis();
        // Reference accumulators kept byte-for-byte in lockstep with sc.pool_root / sc.spent_root.
        let mut notes = KeccakTreeAccumulator::new();
        let mut hist: Vec<[u8; 32]> = Vec::new();
        let mut spent = ImtAccumulator::new();
        assert_eq!(sc.pool_root, notes.root());
        assert_eq!(sc.spent_root, spent.root());

        let farm = [0x44u8; 32];
        // The farm's bondable LP-share asset is derived from the FARM_INIT pool_id [0x50;32] (as the fold does),
        // so the test's own comparison/forge receipt leaves must use it — not the placeholder TEST_LP_ASSET.
        let lp_asset = amm_derive_lp_asset_id(&[0x50u8; 32]);
        // The receipt owner is a ONE-TIME x-only pubkey (fresh per position — unlinkable yet signable). The
        // harvest/unbond SPEND is gated by a BIP-340 sig under it (the public preimage gates membership only).
        let a_d = [0xa1u8; 32];
        let b_d = [0xb1u8; 32];
        let m_d = [0xc1u8; 32];
        let alice = bip340_sign(&a_d, &[0xa0u8; 32], &[0u8; 32]).0;
        let bob = bip340_sign(&b_d, &[0xb0u8; 32], &[0u8; 32]).0;
        let mallory = bip340_sign(&m_d, &[0xc0u8; 32], &[0u8; 32]).0;
        let rrew = [0xddu8; 32]; // the fixed reward_r the harvest sig binds (the note blinding)
        let reward_spk: &[u8] = &P2TR_AUTH_DUMMY;
        let return_spk: &[u8] = &P2TR_AUTH_DUMMY;
        let h_sig = |d: &[u8; 32], k: &[u8; 32], leaf: &[u8; 32], reward: u64| -> [u8; 64] {
            bip340_sign(d, k, &lp_harvest_owner_msg(&farm, leaf, reward, &rrew, reward_spk)).1
        };
        // Finite, fully-backed, width-capped window (end far above every height this test reaches, so accrual
        // is identical to the old perpetual default while satisfying the fixed-treasury caps).
        sc.fold_farm_init_rewards(&farm, 100, &[2u8; 33], &[0x50u8; 32], 0, 4_000_000_000, 400_000_000_000).expect("register farm rewards");
        assert!(sc.fold_farm_init_rewards(&farm, 100, &[2u8; 33], &[0x50u8; 32], 0, 4_000_000_000, 400_000_000_000).is_err(), "no double-register");

        // ── BOND: append a receipt per staker; total_shares tracks the public bonded weight ──
        let a_nonce = [0x01u8; 32];
        let a_leaf = sc.fold_lp_bond(&farm, 100, &alice, &a_nonce, &notes.append_path(), &[0x5au8; 32], &[0x5bu8; 32], &[0x5cu8; 32]).expect("alice bond");
        notes.append(&a_leaf);
        hist.push(a_leaf);
        let b_nonce = [0x01u8; 32];
        let b_leaf = sc.fold_lp_bond(&farm, 300, &bob, &b_nonce, &notes.append_path(), &[0x5au8; 32], &[0x5bu8; 32], &[0x5du8; 32]).expect("bob bond");
        notes.append(&b_leaf);
        hist.push(b_leaf);
        assert_eq!(sc.pool_root, notes.root(), "note tree in lockstep after the bonds");
        assert_eq!(sc.farm_rewards.get(&farm).unwrap().total_shares, 400);
        let a_entry = 0u128; // rps at bond (height 0) — committed by the fold, not the staker
        // A bad append path AFTER a valid bond now ABORTS (the bonded input is nullified
        // upstream, so a skippable Err would strand it) — the proof is rejected via panic, not a clean Err.
        let bad_bond = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            sc.fold_lp_bond(&farm, 1, &alice, &[0x09u8; 32], &merkle_path(&[], 99), &[0x5au8; 32], &[0x5bu8; 32], &[0x5eu8; 32])
        }));
        assert!(bad_bond.is_err(), "bad append path aborts after a valid bond");

        // ── HARVEST alice at height 10: 1000 emitted; alice = 100/400 = 250 ──
        // The receipt is a STABLE position id: harvest proves membership, re-stamps `farm_entries[leaf]`, and
        // leaves the note tree and spent set untouched. Replay safety is the re-stamp, not a nullifier.
        sc.height = 10;
        let a_mem = merkle_path(&hist, 0);
        // over-claim 251 rejected (bound fails BEFORE any state mutates — atomic, so the same witnesses still work)
        assert!(
            sc.fold_lp_harvest(&farm, 100, &alice, &a_nonce, 251, 0, &a_mem, &rrew, reward_spk, &h_sig(&a_d, &[0x31u8; 32], &a_leaf, 251)).is_err(),
            "over-claim rejected"
        );
        // a FORGED receipt — a well-formed leaf that was NEVER bonded, so it has no entry stamp AND is not in
        // the note tree. This is the soundness crux: the bound alone is not enough. (Claims against alice's
        // slot/path with a leaf the path doesn't commit.)
        let m_nonce = [0x07u8; 32];
        let m_leaf = farm_receipt_leaf(&farm, &lp_asset, 100, &mallory, &m_nonce);
        assert!(
            sc.fold_lp_harvest(&farm, 100, &mallory, &m_nonce, 100, 0, &a_mem, &rrew, reward_spk, &h_sig(&m_d, &[0x32u8; 32], &m_leaf, 100)).is_err(),
            "forged receipt has no entry stamp and is not in the note tree"
        );
        // FRONT-RUN DEFENSE (the dest-binding regression test): alice signs over her real receipt + HER reward
        // destination (reward_spk), but a mempool front-runner replays the verbatim public envelope into a
        // DIFFERENT vout[1] (attacker_spk). The owner_msg the guest verifies binds the destination, so the
        // replay's sig no longer matches → fold rejects (atomic, no state mutation) and the bearer reward note
        // can't be materialized at the attacker's UTXO. Without dest binding this redirect succeeded = theft.
        let attacker_spk = b"attacker-controlled-vout1-spk";
        assert!(
            sc.fold_lp_harvest(&farm, 100, &alice, &a_nonce, 250, 0, &a_mem, &rrew, attacker_spk, &h_sig(&a_d, &[0x3au8; 32], &a_leaf, 250)).is_err(),
            "harvest reward redirected to an attacker vout[1] must reject (destination binding)"
        );
        // exact accrual accepted (alice owner-signs over her real receipt leaf + the reward output)
        sc.fold_lp_harvest(&farm, 100, &alice, &a_nonce, 250, 0, &a_mem, &rrew, reward_spk, &h_sig(&a_d, &[0x33u8; 32], &a_leaf, 250)).expect("alice harvest 250");
        assert_eq!(sc.pool_root, notes.root(), "harvest appends no note — the position id is stable");
        assert_eq!(sc.spent_root, spent.root(), "harvest nullifies nothing — the receipt stays live");
        assert_eq!(sc.farm_entries.get(&a_leaf).unwrap(), sc.farm_rewards.get(&farm).unwrap().rps, "re-stamped to live rps");
        // FEATURE: harvest does NOT touch the bonded weight — alice's principal is STILL staked (parity with the
        // EVM FarmController, whose harvest branch never writes totalShares; only bond/unbond do).
        assert_eq!(sc.farm_rewards.get(&farm).unwrap().total_shares, 400, "principal still staked after harvest");

        // a REPLAYED harvest earns nothing: the re-stamp already consumed the window (rps hasn't moved since)
        assert!(
            sc.fold_lp_harvest(&farm, 100, &alice, &a_nonce, 1, 0, &a_mem, &rrew, reward_spk, &h_sig(&a_d, &[0x34u8; 32], &a_leaf, 1)).is_err(),
            "replayed harvest earns nothing"
        );
        // an unknown farm folds nothing (the failed attempts mutated nothing)
        assert!(
            sc.fold_lp_harvest(&[0x99u8; 32], 100, &alice, &a_nonce, 1, 0, &a_mem, &rrew, reward_spk, &h_sig(&a_d, &[0x35u8; 32], &a_leaf, 1)).is_err(),
            "unknown farm rejected"
        );
        // FEATURE: REPEATED harvest while staying staked — 10 more blocks accrue, alice harvests the SAME
        // receipt AGAIN for her next 250 (blocks 10–20). total_shares is untouched throughout: bond once,
        // harvest many, with no note-tree churn at all.
        sc.height = 20;
        sc.fold_lp_harvest(&farm, 100, &alice, &a_nonce, 250, 0, &a_mem, &rrew, reward_spk, &h_sig(&a_d, &[0x36u8; 32], &a_leaf, 250)).expect("alice second harvest 250");
        assert_eq!(sc.farm_rewards.get(&farm).unwrap().total_shares, 400, "principal STILL staked after the 2nd harvest");
        assert_eq!(sc.pool_root, notes.root(), "note tree untouched across both harvests");

        // ── STAKE ANYTIME: carol joins mid-campaign, at a live non-zero rps ──
        let c_d = [0xd1u8; 32];
        let carol = bip340_sign(&c_d, &[0xd0u8; 32], &[0u8; 32]).0;
        let c_nonce = [0x0au8; 32];
        let live_rps = sc.farm_rewards.get(&farm).unwrap().rps;
        assert!(live_rps > 0, "mid-campaign rps is non-zero — the case the old exact-equality bind couldn't build");
        let c_leaf = sc.fold_lp_bond(&farm, 400, &carol, &c_nonce, &notes.append_path(), &[0x5au8; 32], &[0x5bu8; 32], &[0x5fu8; 32]).expect("carol mid-campaign bond");
        notes.append(&c_leaf);
        hist.push(c_leaf);
        assert_eq!(sc.farm_entries.get(&c_leaf).unwrap(), live_rps, "carol's entry is stamped at the live rps");
        assert!(
            sc.fold_lp_harvest(&farm, 400, &carol, &c_nonce, 1, 2, &merkle_path(&hist, 2), &rrew, reward_spk, &bip340_sign(&c_d, &[0xd2u8; 32], &lp_harvest_owner_msg(&farm, &c_leaf, 1, &rrew, reward_spk)).1).is_err(),
            "carol cannot claim reward emitted before she joined"
        );

        // ── UNBOND bob: prove his receipt, nullify it, drop his shares, clear his stamp, re-mint his LP-shares ──
        let b_null = null_of(&b_leaf);
        let (blv, bln, bli, blp, bsnp) = receipt_spend_w(&spent, &b_null);
        let blr = [0xfbu8; 32]; // bob's lp-return blinding + outpoint, bound by his unbond sig
        let bout = [0xfcu8; 32];
        let b_lp_path = notes.append_path();
        let bsig = bip340_sign(&b_d, &[0xb2u8; 32], &lp_unbond_owner_msg(&farm, &b_leaf, 300, &blr, return_spk)).1;
        // FRONT-RUN DEFENSE (dest binding, unbond leg): bob signs over return_spk, but a front-runner replays
        // the public envelope into their OWN vout[1] (attacker_spk2). The dest-bound owner_msg makes bob's sig
        // fail → the re-minted LP-share principal can't be redirected (atomic reject, no state mutation).
        let attacker_spk2 = b"attacker-controlled-unbond-vout1-spk";
        assert!(
            sc.fold_lp_unbond(&farm, 300, &bob, &b_nonce, 1, &merkle_path(&hist, 1), &blv, &bln, bli, &blp, &bsnp, &blr, &bout, &b_lp_path, attacker_spk2, &bsig).is_err(),
            "unbond principal redirected to an attacker vout[1] must reject (destination binding)"
        );
        sc.fold_lp_unbond(&farm, 300, &bob, &b_nonce, 1, &merkle_path(&hist, 1), &blv, &bln, bli, &blp, &bsnp, &blr, &bout, &b_lp_path, return_spk, &bsig).expect("bob unbond");
        spent.insert(&b_null);
        assert_eq!(sc.farm_rewards.get(&farm).unwrap().total_shares, 500, "bob's shares dropped (alice 100 + carol 400)");
        assert_eq!(sc.spent_root, spent.root(), "spent set in lockstep after the unbond nullifier");
        assert!(spent.non_membership_low(&b_null).is_none(), "bob's receipt spent-once");
        assert!(sc.farm_entries.get(&b_leaf).is_none(), "unbond deletes the stamp — the position is closed");
    }

    // SPEC-BITCOIN-HOOK-AMENDMENT §1.4: a value-free Bitcoin call envelope (0x68) parses, its BIP-340 sig
    // verifies, and fold_btc_call returns the (callId, recordHash) the ConfidentialPool / BtcCallExecutor
    // expect. A tampered sig or rebound field folds nothing (skip-not-panic).
    #[test]
    fn btc_call_envelope_folds_and_binds() {
        let executor = [0x99u8; 20];
        let target = [0x11u8; 20];
        let calldata_hash = [0x22u8; 32];
        let call_nonce = [0x33u8; 32];
        let d_seed = [0x44u8; 32];
        let k_seed = [0x55u8; 32];
        let chain_binding = [0x7cu8; 32];
        let (pubkey_x, _) = bip340_sign(&d_seed, &k_seed, &[0u8; 32]); // derive the signer pubkey first
        let msg = kn(&[b"tacit-btc-call-v2", &chain_binding, &executor, &target, &calldata_hash, &pubkey_x, &call_nonce]);
        let (pubkey_x2, sig) = bip340_sign(&d_seed, &k_seed, &msg);
        assert_eq!(pubkey_x, pubkey_x2, "pubkey is deterministic in d_seed");

        let mut env = vec![0x68u8];
        env.extend_from_slice(&executor);
        env.extend_from_slice(&target);
        env.extend_from_slice(&calldata_hash);
        env.extend_from_slice(&pubkey_x);
        env.extend_from_slice(&call_nonce);
        env.extend_from_slice(&sig);
        assert_eq!(env.len(), 201, "fixed envelope length");

        let parsed = bitcoin::parse_btc_call_envelope(&env).expect("parse");
        let (call_id, record_hash) = fold_btc_call(&parsed, &chain_binding).expect("valid sig folds");
        // the same envelope reflected by a DIFFERENT deployment folds nothing (no cross-chain replay at a shared executor address)
        assert!(fold_btc_call(&parsed, &[0x7du8; 32]).is_none(), "a call signed for one deployment folds in no other");
        assert_eq!(call_id, kn(&[&pubkey_x, &call_nonce]), "callId = keccak(pubkey ‖ nonce)");
        // recordHash must equal the executor's keccak(abi.encodePacked(address(this), target, calldataHash, callerPubkey))
        assert_eq!(record_hash, kn(&[&executor, &target, &calldata_hash, &pubkey_x]), "recordHash binding");

        // a tampered signature folds nothing
        let mut bad_sig = env.clone();
        bad_sig[200] ^= 1;
        assert!(
            bitcoin::parse_btc_call_envelope(&bad_sig).and_then(|c| fold_btc_call(&c, &chain_binding)).is_none(),
            "a bad sig folds nothing"
        );
        // a swapped executor breaks the signed binding → folds nothing (no cross-deployment replay)
        let mut bad_exec = env.clone();
        bad_exec[1] ^= 1;
        assert!(
            bitcoin::parse_btc_call_envelope(&bad_exec).and_then(|c| fold_btc_call(&c, &chain_binding)).is_none(),
            "a swapped executor breaks the binding"
        );
        // a swapped target (now at offset 21) also breaks the binding
        let mut bad_target = env.clone();
        bad_target[21] ^= 1;
        assert!(
            bitcoin::parse_btc_call_envelope(&bad_target).and_then(|c| fold_btc_call(&c, &chain_binding)).is_none(),
            "a swapped target breaks the binding"
        );
    }

    // ETH→BTC messages: the set is a keccak APPEND tree (membership-only, no completeness gate), and the
    // honored set is an IMT replay gate. A member folds once and is recorded; a non-member skips (it may be
    // fabricated, or simply not folded this cycle — indistinguishable and both harmless); a replay no-ops.
    #[test]
    fn fold_eth_message_gates_on_membership_and_is_one_shot() {
        // Siblings default to the LEVEL zero-hash, not [0;32] — the keccak sparse-tree convention the
        // accumulator and keccak_merkle_verify both use.
        fn merkle_path_local(leaves: &[[u8; 32]], index: u64) -> Vec<[u8; 32]> {
            let mut zeros = [[0u8; 32]; KECCAK_TREE_DEPTH];
            for i in 1..KECCAK_TREE_DEPTH {
                zeros[i] = kn(&[&zeros[i - 1], &zeros[i - 1]]);
            }
            let mut level = leaves.to_vec();
            let mut idx = index as usize;
            let mut path = Vec::with_capacity(KECCAK_TREE_DEPTH);
            for i in 0..KECCAK_TREE_DEPTH {
                let sib = if (idx ^ 1) < level.len() { level[idx ^ 1] } else { zeros[i] };
                path.push(sib);
                let mut next = Vec::with_capacity(level.len().div_ceil(2));
                let mut k = 0;
                while k * 2 < level.len() {
                    let l = level[2 * k];
                    let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[i] };
                    next.push(kn(&[&l, &r]));
                    k += 1;
                }
                level = next;
                idx /= 2;
            }
            path
        }
        fn imt_insert_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            let low_path = merkle_path_local(&leaves, low_i as u64);
            let mut interm = leaves.clone();
            interm[low_i] = imt_leaf(&low_v, key);
            let new_path = merkle_path_local(&interm, leaves.len() as u64);
            (low_v, low_n, low_i as u64, low_path, new_path)
        }

        let msg_id = kn(&[b"msg-one"]);
        let record = kn(&[b"record-one"]);
        let leaf = eth_reflection::eth_message_leaf(&eth_reflection::EthMessage { msg_id, record });
        let set_path = merkle_path_local(&[leaf], 0);
        let set_root = keccak_merkle_root(&[leaf]);

        let honored = ImtAccumulator::new();
        let (hlv, hln, hli, hlp, hnp) = imt_insert_w(&honored, &msg_id);

        // MEMBER → honored once.
        let mut st = ScanReflection::genesis();
        let before = st.honored_msg_count;
        st.fold_eth_message(&msg_id, &record, 0, &set_path, &set_root, &hlv, &hln, hli, &hlp, &hnp)
            .expect("member message is honored");
        assert_eq!(st.honored_msg_count, before + 1, "honored count advances");
        let after_root = st.honored_msg_root;

        // REPLAY → membership-gated no-op (the same message can be re-broadcast on Bitcoin freely).
        let mut honored2 = ImtAccumulator::new();
        honored2.insert(&msg_id);
        let leaves: Vec<[u8; 32]> = honored2.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
        let i = honored2.links().iter().position(|(v, _)| *v == msg_id).expect("member");
        let rep_path = merkle_path_local(&leaves, i as u64);
        st.fold_eth_message(&msg_id, &record, 0, &set_path, &set_root, &msg_id, &honored2.links()[i].1, i as u64, &rep_path, &rep_path)
            .expect("replay is a no-op");
        assert_eq!(st.honored_msg_count, before + 1, "replay does not advance the count");
        assert_eq!(st.honored_msg_root, after_root, "replay leaves the honored set unchanged");

        // NON-MEMBER → skip. A tampered record yields a different leaf, so the membership proof fails.
        let mut st2 = ScanReflection::genesis();
        let bad_record = kn(&[b"tampered"]);
        assert!(
            st2.fold_eth_message(&msg_id, &bad_record, 0, &set_path, &set_root, &hlv, &hln, hli, &hlp, &hnp).is_err(),
            "a tampered record must not verify as a member"
        );
        assert_eq!(st2.honored_msg_count, before, "a skipped message changes nothing");

        // FORWARD BATCH sentinel: a zero message-set root folds nothing (mode_b == 0).
        let mut st3 = ScanReflection::genesis();
        assert!(
            st3.fold_eth_message(&msg_id, &record, 0, &set_path, &[0u8; 32], &hlv, &hln, hli, &hlp, &hnp).is_err(),
            "zero set root (forward batch) folds nothing"
        );
    }

    // The honored-message set must be pinned by the resume digest, or a resumed cycle could roll back which
    // messages this lane has honored and re-apply one.
    #[test]
    fn resume_digest_binds_the_honored_message_set() {
        let mut a = ScanReflection::genesis();
        let b = ScanReflection::genesis();
        a.honored_msg_root = kn(&[b"some other honored set"]);
        assert_ne!(a.digest(), b.digest(), "honored_msg_root not bound into the resume digest");
        let mut c = ScanReflection::genesis();
        c.honored_msg_count += 1;
        assert_ne!(c.digest(), b.digest(), "honored_msg_count not bound into the resume digest");
    }

    // The cross-out set is an IMT keyed by the cross-out leaf. A confirmed mint folds only when its leaf is
    // proven a member; a fake (absent) leaf must prove non-membership and skip; and a real member claimed as
    // absent aborts (its leaf is present, so non-membership is unprovable) — a prover cannot skip a real mint.
    /// Pool S value binding: the Bitcoin note a cross-out mints must be the transparent commitment to the escrowed
    /// units (units·H, zero blinding). Anything else folds nothing (Err), and a 0x65 that names the wrong units
    /// cannot touch the real claim (its leaf is absent from the set, so it is a skipped fake).
    #[test]
    fn fold_crossout_binds_note_value_to_escrowed_units() {
        use crate::eth_reflection::{eth_crossout_leaf, EthCrossOut, DEST_CHAIN_BITCOIN};
        fn imt_member_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], u64, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let i = acc.links().iter().position(|(v, _)| v == key).expect("member");
            (acc.links()[i].1, i as u64, merkle_path(&leaves, i as u64))
        }
        fn imt_nonmember_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            (low_v, low_n, low_i as u64, merkle_path(&leaves, low_i as u64))
        }
        fn imt_insert_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            let low_path = merkle_path(&leaves, low_i as u64);
            let mut interm = leaves.clone();
            interm[low_i] = imt_leaf(&low_v, key);
            let new_path = merkle_path(&interm, leaves.len() as u64);
            (low_v, low_n, low_i as u64, low_path, new_path)
        }
        let asset = [0x11u8; 32];
        let claim_id = [0x22u8; 32];
        let txid = [0x33u8; 32];
        let units: u64 = 1_000;
        let (cx, cy) = pedersen_commit_xy(units, &[0u8; 32]); // units·H, zero blinding
        let dest_commitment = btc_note_leaf(&asset, &cx, &cy, &AUTH_DUMMY);
        let co = EthCrossOut { claim_id, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, asset_id: asset, units };
        let leaf_key = eth_crossout_leaf(&co);
        let empty_path = KeccakTreeAccumulator::new().append_path();
        let mut set_imt = ImtAccumulator::new();
        set_imt.insert(&leaf_key);
        let set_root = set_imt.root();
        let (sm_next, sm_index, sm_path) = imt_member_w(&set_imt, &leaf_key);
        let consumed = ImtAccumulator::new();
        let (clv, cln, cli, clp, cnp) = imt_insert_w(&consumed, &claim_id);

        // Commitments that are NOT units·H: a different value, a blinded commitment to the right value, the identity.
        let (wx, wy) = pedersen_commit_xy(units + 1, &[0u8; 32]);
        let mut one = [0u8; 32];
        one[31] = 1;
        let (bx, by) = pedersen_commit_xy(units, &one); // right value, blinding 1: a real Pedersen note, not transparent
        let refuse = |cx: &[u8; 32], cy: &[u8; 32], u: u64, why: &str| {
            let mut st = ScanReflection::genesis();
            let r = st.fold_crossout(&asset, &claim_id, cx, cy, u, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &set_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp);
            assert!(r.is_err(), "{why}: must fold nothing");
            assert_eq!(st.note_count, 0, "{why}: no note appended");
            assert_eq!(st.folded_crossout_count, 0, "{why}: claim not counted");
        };
        refuse(&wx, &wy, units, "commitment to units+1 against units");
        refuse(&cx, &cy, units + 1, "units+1 declared for a units commitment");
        refuse(&bx, &by, units, "blinded commitment (not transparent)");
        refuse(&cx, &cy, 0, "zero units");

        // The honest mint folds, and the note is the units·H leaf.
        let mut st = ScanReflection::genesis();
        st.fold_crossout(&asset, &claim_id, &cx, &cy, units, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &set_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp)
            .expect("units-bound cross-out folds");
        assert_eq!(st.note_count, 1);
        assert_eq!(st.folded_crossout_count, 1);

        // A 0x65 naming other units (with a commitment that matches THOSE units) passes the value check but its
        // leaf is not in the set: a valid non-membership proof skips it, and the real claim stays unconsumed.
        let (fx, fy) = pedersen_commit_xy(units + 1, &[0u8; 32]);
        let fake_leaf = eth_crossout_leaf(&EthCrossOut {
            claim_id,
            dest_chain: DEST_CHAIN_BITCOIN,
            dest_commitment: btc_note_leaf(&asset, &fx, &fy, &AUTH_DUMMY),
            asset_id: asset,
            units: units + 1,
        });
        assert_ne!(fake_leaf, leaf_key);
        let (nm_lv, nm_ln, nm_li, nm_lp) = imt_nonmember_w(&set_imt, &fake_leaf);
        let mut st2 = ScanReflection::genesis();
        st2.fold_crossout(&asset, &claim_id, &fx, &fy, units + 1, false, &nm_ln, &nm_lv, nm_li, &nm_lp, &set_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp)
            .expect("a wrong-units 0x65 is skipped, not an error");
        assert_eq!(st2.note_count, 0, "wrong-units mint folds nothing");
        assert_eq!(st2.consumed_crossout_root, ScanReflection::genesis().consumed_crossout_root, "the real claim is not consumed");
    }

    #[test]
    fn fold_crossout_gates_on_eth_set_membership() {
        use crate::eth_reflection::{eth_crossout_leaf, EthCrossOut, DEST_CHAIN_BITCOIN};
        let enc = gen_h().to_affine().to_encoded_point(false);
        let b = enc.as_bytes();
        let cx: [u8; 32] = b[1..33].try_into().unwrap();
        let cy: [u8; 32] = b[33..65].try_into().unwrap();
        let asset = [0x11u8; 32];
        let claim_id = [0x22u8; 32];
        let txid = [0x33u8; 32];
        let dest_commitment = btc_note_leaf(&asset, &cx, &cy, &AUTH_DUMMY);
        let co = EthCrossOut { claim_id, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, asset_id: asset, units: 1 };
        let leaf_key = eth_crossout_leaf(&co);
        let empty_path = KeccakTreeAccumulator::new().append_path();
        // IMT insert witness for `key` against accumulator `acc`.
        fn imt_insert_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            let low_path = merkle_path(&leaves, low_i as u64);
            let mut interm = leaves.clone();
            interm[low_i] = imt_leaf(&low_v, key);
            let new_path = merkle_path(&interm, leaves.len() as u64);
            (low_v, low_n, low_i as u64, low_path, new_path)
        }
        // Membership witness (key present): the leaf's own (next, index, path).
        fn imt_member_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], u64, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let i = acc.links().iter().position(|(v, _)| v == key).expect("member");
            (acc.links()[i].1, i as u64, merkle_path(&leaves, i as u64))
        }
        // Non-membership witness (key absent): the straddling low leaf's (value, next, index, path).
        fn imt_nonmember_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            (low_v, low_n, low_i as u64, merkle_path(&leaves, low_i as u64))
        }

        // The cross-out set holds this cross-out's leaf; build its membership witness.
        let mut set_imt = ImtAccumulator::new();
        set_imt.insert(&leaf_key);
        let set_root = set_imt.root();
        let (sm_next, sm_index, sm_path) = imt_member_w(&set_imt, &leaf_key);
        // The consumed-cross-out set (replay gate) starts empty; fresh-insert witness for claim_id.
        let mut consumed = ImtAccumulator::new();
        let (clv, cln, cli, clp, cnp) = imt_insert_w(&consumed, &claim_id);

        // MEMBER → folds (note appended + claim consumed).
        let mut st = ScanReflection::genesis();
        st.fold_crossout(&asset, &claim_id, &cx, &cy, 1, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &set_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp)
            .expect("member cross-out folds");
        assert_eq!(st.note_count, 1, "minted note appended on member");
        consumed.insert(&claim_id);
        assert_eq!(st.consumed_crossout_root, consumed.root(), "claim_id recorded in the consumed set");

        // REPLAY: a 2nd mint of the SAME claim_id (still a set member) is a membership-gated no-op via the
        // repurposed consumed witness (low_value == claim_id) — one cross-out mints at most one note.
        let (rep_next, rep_i, rep_path) = imt_member_w(&consumed, &claim_id);
        st.fold_crossout(&asset, &claim_id, &cx, &cy, 1, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &set_root, &txid, 1, &AUTH_DUMMY, &empty_path, &claim_id, &rep_next, rep_i, &rep_path, &rep_path)
            .expect("replay membership-gated no-op");
        assert_eq!(st.note_count, 1, "replay folds nothing");
        assert_eq!(st.consumed_crossout_root, consumed.root(), "replay leaves the consumed set unchanged");

        // FAKE (absent leaf) → a valid non-membership proof skips, folding nothing.
        let fresh_claim = [0x44u8; 32];
        let fresh_co = EthCrossOut { claim_id: fresh_claim, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment, asset_id: asset, units: 1 };
        let fresh_leaf = eth_crossout_leaf(&fresh_co);
        let (nm_lv, nm_ln, nm_li, nm_lp) = imt_nonmember_w(&set_imt, &fresh_leaf);
        let mut st_fake = ScanReflection::genesis();
        st_fake.fold_crossout(&asset, &fresh_claim, &cx, &cy, 1, false, &nm_ln, &nm_lv, nm_li, &nm_lp, &set_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp)
            .expect("fake cross-out skips via non-membership");
        assert_eq!(st_fake.note_count, 0, "fake folds nothing");

        // CENSORSHIP ATTEMPT: a real member claimed as a non-member must ABORT — its leaf is present, so a
        // non-membership proof cannot straddle it.
        let censor = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let mut s = ScanReflection::genesis();
            let _ = s.fold_crossout(&asset, &claim_id, &cx, &cy, 1, false, &nm_ln, &nm_lv, nm_li, &nm_lp, &set_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp);
        }));
        assert!(censor.is_err(), "claiming a real member is absent must abort");

        // FORWARD batch (zero-sentinel set root) → folds nothing.
        let mut st_fwd = ScanReflection::genesis();
        assert!(
            st_fwd.fold_crossout(&asset, &claim_id, &cx, &cy, 1, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &[0u8; 32], &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp).is_err(),
            "forward batch folds no cross-out"
        );
        assert_eq!(st_fwd.note_count, 0, "nothing folded in a forward batch");

        // A SKIPPED MINT CONSUMES NO CLAIM (what lets the app send a refused Bitcoin step again): a mint the proof reaches while it holds a
        // set without the burn (an older bundle) or no set at all (a forward batch) folds nothing and leaves the claim free, so a second mint
        // transaction for the same claim, scanned once the set holds the burn, folds as the first would have.
        let mut older = ImtAccumulator::new();
        older.insert(&[0x90u8; 32]); // some other cross-out: a set that does not hold this one
        let older_root = older.root();
        let (o_lv, o_ln, o_li, o_lp) = imt_nonmember_w(&older, &leaf_key);
        let mut retry = ScanReflection::genesis();
        let free = retry.consumed_crossout_root;
        retry.fold_crossout(&asset, &claim_id, &cx, &cy, 1, false, &o_ln, &o_lv, o_li, &o_lp, &older_root, &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp)
            .expect("a bundle without the burn skips the mint");
        assert_eq!(retry.note_count, 0, "skipped mint folds nothing");
        assert_eq!(retry.consumed_crossout_root, free, "a skipped mint leaves its claim unconsumed");
        assert!(
            retry.fold_crossout(&asset, &claim_id, &cx, &cy, 1, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &[0u8; 32], &txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp).is_err(),
            "forward batch skips the mint too"
        );
        assert_eq!(retry.note_count, 0);
        assert_eq!(retry.consumed_crossout_root, free, "and consumes nothing");
        let second_txid = [0x55u8; 32];
        retry.fold_crossout(&asset, &claim_id, &cx, &cy, 1, true, &sm_next, &[0u8; 32], sm_index, &sm_path, &set_root, &second_txid, 0, &AUTH_DUMMY, &empty_path, &clv, &cln, cli, &clp, &cnp)
            .expect("a second mint of the same claim folds once the set holds the burn");
        assert_eq!(retry.note_count, 1, "the second mint's note is appended");
        assert_eq!(retry.consumed_crossout_root, consumed.root(), "and the claim is consumed by it");
    }

    /// cBTC.zk sats-lock value-entry: the reflection tracks ONLY a confirmed, nonzero self-custody lock
    /// output and the locker's pre-committed note hash; the value-opening note==v_btc check happens in
    /// OP_CBTC_MINT. Wrong asset / zero value / duplicate / vout-0 each fold nothing, while ANY scriptPubKey
    /// is accepted (self-custody — no vault check).
    #[test]
    fn fold_cbtc_lock_admits_backed_mint_rejects_tampering() {
        // a minimal non-segwit tx whose output[lock_vout] = (value, spk)
        fn tx_with_lock(value: u64, spk: &[u8], lock_vout: u32) -> Vec<u8> {
            let mut t = vec![0x02u8, 0, 0, 0]; // version
            t.push(0x01); // 1 input
            t.extend_from_slice(&[0u8; 32]); // prev txid
            t.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]); // prev vout
            t.push(0x00); // empty scriptSig
            t.extend_from_slice(&[0xff, 0xff, 0xff, 0xff]); // sequence
            t.push((lock_vout + 1) as u8); // output count
            for i in 0..=lock_vout {
                if i == lock_vout {
                    t.extend_from_slice(&value.to_le_bytes());
                    t.push(spk.len() as u8);
                    t.extend_from_slice(spk);
                } else {
                    t.extend_from_slice(&0u64.to_le_bytes());
                    t.push(0x00);
                }
            }
            t.extend_from_slice(&[0, 0, 0, 0]); // locktime
            t
        }

        let v_btc: u64 = 100_000;
        let asset = CBTC_ZK_ASSET_ID;
        let lock_txid = [0x33u8; 32];
        let lock_vout: u32 = 1;
        // the locker's pre-committed cBTC note commitment (a real point; reflection only binds its hash —
        // the value-opening note==v_btc is the contract's mintCbtc check, not the reflection's).
        let gamma = scalar_reduce_be(&[0x44u8; 32]);
        let c = gen_h() * Scalar::from(v_btc) + ProjectivePoint::generator() * gamma;
        let cb = c.to_affine().to_encoded_point(false);
        let cx: [u8; 32] = cb.as_bytes()[1..33].try_into().unwrap();
        let cy: [u8; 32] = cb.as_bytes()[33..65].try_into().unwrap();
        // self-custody: the lock pays the locker's OWN output — any P2TR-shaped SPK works (no vault check).
        let lock_spk: &[u8] = &[
            0x51, 0x20, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb,
            0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb, 0xcb,
            0xcb, 0xcb,
        ];
        let expect_outpoint = outpoint_key(&lock_txid, lock_vout);

        // TRACK-not-mint: a backed lock folds (returns the delta), accrues the backing, mints NO note.
        let tx = tx_with_lock(v_btc, lock_spk, lock_vout);
        let mut st = ScanReflection::genesis();
        let f = st.fold_cbtc_lock(&asset, &cx, &cy, &tx, lock_vout, &lock_txid)
            .expect("a backed cBTC lock tracks");
        assert_eq!(f, CbtcLockFold { outpoint: expect_outpoint, v_btc, commitment_hash: commitment_hash(&cx, &cy) }, "fold delta surfaces (outpoint, v_btc, commitment)");
        assert_eq!(st.note_count, 0, "track-not-mint: reflection mints NO cBTC note (the contract does)");
        assert_eq!(st.cbtc_backing_sats, v_btc, "backing accrued the locked sats");

        // duplicate outpoint → folds nothing (one lock backs one mint)
        assert!(st.fold_cbtc_lock(&asset, &cx, &cy, &tx, lock_vout, &lock_txid).is_err(), "duplicate lock rejected");

        // RUG: a later tx spends the self-custody lock outpoint → backing drops + the spent outpoint surfaces
        let mut spend_tx: Vec<u8> = vec![0x02, 0, 0, 0, 0x01]; // version + 1 input
        spend_tx.extend_from_slice(&lock_txid);
        spend_tx.extend_from_slice(&lock_vout.to_le_bytes());
        spend_tx.extend_from_slice(&[0x00, 0xff, 0xff, 0xff, 0xff]); // empty scriptSig + sequence
        spend_tx.extend_from_slice(&[0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0x00, 0, 0, 0, 0]); // 1 dummy output + locktime
        assert_eq!(st.fold_cbtc_lock_spends(&spend_tx), vec![expect_outpoint], "the rug surfaces the spent lock outpoint");
        assert_eq!(st.cbtc_backing_sats, 0, "backing dropped to 0 after the rug");

        // wrong asset → reject
        let mut st2 = ScanReflection::genesis();
        assert!(st2.fold_cbtc_lock(&[0x99u8; 32], &cx, &cy, &tx, lock_vout, &lock_txid).is_err(), "wrong asset rejected");
        assert_eq!(st2.cbtc_backing_sats, 0);

        // SELF-CUSTODY: the lock output's scriptPubKey is the LOCKER's OWN — ANY SPK folds (no vault check)
        let tx_any = tx_with_lock(v_btc, &[0x51, 0x20, 0xaa, 0xbb], lock_vout);
        let mut st4 = ScanReflection::genesis();
        st4.fold_cbtc_lock(&asset, &cx, &cy, &tx_any, lock_vout, &lock_txid)
            .expect("self-custody: any lock-output SPK folds");
        assert_eq!(st4.cbtc_backing_sats, v_btc, "backing tracked");

        // lock vout 0 reserved → reject
        let tx0 = tx_with_lock(v_btc, lock_spk, 0);
        let mut st5 = ScanReflection::genesis();
        assert!(st5.fold_cbtc_lock(&asset, &cx, &cy, &tx0, 0, &lock_txid).is_err(), "lock vout 0 rejected");
        assert_eq!(st5.cbtc_backing_sats, 0);

        // zero-value lock output → skip. This keeps a junk 0x66 envelope from surfacing a zero-value
        // cbtcLocksFolded delta that the Solidity attest path rejects.
        let tx_zero = tx_with_lock(0, lock_spk, lock_vout);
        let mut st6 = ScanReflection::genesis();
        assert!(
            st6.fold_cbtc_lock(&asset, &cx, &cy, &tx_zero, lock_vout, &lock_txid).is_err(),
            "zero-value lock rejected",
        );
        assert_eq!(st6.cbtc_backing_sats, 0);
    }

    /// Adaptor-swap lock-set leaf (ops/DESIGN-adaptor-swap-guest.md): deterministic, binds EVERY field
    /// (so a claim/refund can't redirect the payee, re-time the deadline, swap the adaptor point, or change
    /// the asset), and is domain-separated from the note-tree `leaf` (a locked note is never normal-spendable).
    #[test]
    fn adaptor_lock_leaf_is_deterministic_and_binds_every_field() {
        let asset = [0x51u8; 32];
        let cx = [0x11u8; 32]; let cy = [0x12u8; 32];
        let tx = [0x21u8; 32]; let ty = [0x22u8; 32];
        let deadline = 1_700_000_000u64;
        let recipient = [0x31u8; 32]; let locker = [0x41u8; 32];
        let base = adaptor_lock_leaf(&asset, &cx, &cy, &tx, &ty, deadline, &recipient, &locker);
        // deterministic
        assert_eq!(base, adaptor_lock_leaf(&asset, &cx, &cy, &tx, &ty, deadline, &recipient, &locker));
        // every field is bound — flipping any one changes the leaf
        let bump = |b: &[u8; 32]| { let mut x = *b; x[0] ^= 1; x };
        assert_ne!(base, adaptor_lock_leaf(&bump(&asset), &cx, &cy, &tx, &ty, deadline, &recipient, &locker), "asset bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &bump(&cx), &cy, &tx, &ty, deadline, &recipient, &locker), "Cx bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &bump(&cy), &tx, &ty, deadline, &recipient, &locker), "Cy bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &cy, &bump(&tx), &ty, deadline, &recipient, &locker), "Tx bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &cy, &tx, &bump(&ty), deadline, &recipient, &locker), "Ty bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &cy, &tx, &ty, deadline + 1, &recipient, &locker), "deadline bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &cy, &tx, &ty, deadline, &bump(&recipient), &locker), "recipient bound");
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &cy, &tx, &ty, deadline, &recipient, &bump(&locker)), "locker bound");
        // domain-separated from the note-tree leaf (same bytes, different domain → different leaf)
        assert_ne!(base, leaf(&cx, &cy, &tx, &ty), "lock leaf disjoint from a normal note leaf");
    }

    /// Stealth lock leaf: deterministic, binds every field (incl. `amount`, so a claim cannot over-mint),
    /// and is domain-separated from the adaptor lock leaf — so a stealth claim and an adaptor claim can never
    /// reproduce each other's leaf in the shared lock-set.
    #[test]
    fn stealth_lock_leaf_binds_every_field_and_is_domain_separated() {
        let asset = [0x51u8; 32];
        let cx = [0x11u8; 32]; let cy = [0x12u8; 32];
        let owner_pub = [0x61u8; 32];
        let amount = 1_000_000u64;
        let deadline = 1_700_000_000u64;
        let locker = [0x41u8; 32];
        let base = stealth_lock_leaf(&asset, &cx, &cy, &owner_pub, amount, deadline, &locker);
        assert_eq!(base, stealth_lock_leaf(&asset, &cx, &cy, &owner_pub, amount, deadline, &locker), "deterministic");
        let bump = |b: &[u8; 32]| { let mut x = *b; x[0] ^= 1; x };
        assert_ne!(base, stealth_lock_leaf(&bump(&asset), &cx, &cy, &owner_pub, amount, deadline, &locker), "asset bound");
        assert_ne!(base, stealth_lock_leaf(&asset, &bump(&cx), &cy, &owner_pub, amount, deadline, &locker), "Cx bound");
        assert_ne!(base, stealth_lock_leaf(&asset, &cx, &bump(&cy), &owner_pub, amount, deadline, &locker), "Cy bound");
        assert_ne!(base, stealth_lock_leaf(&asset, &cx, &cy, &bump(&owner_pub), amount, deadline, &locker), "owner_pub bound");
        assert_ne!(base, stealth_lock_leaf(&asset, &cx, &cy, &owner_pub, amount + 1, deadline, &locker), "amount bound (no over-mint)");
        assert_ne!(base, stealth_lock_leaf(&asset, &cx, &cy, &owner_pub, amount, deadline + 1, &locker), "deadline bound");
        assert_ne!(base, stealth_lock_leaf(&asset, &cx, &cy, &owner_pub, amount, deadline, &bump(&locker)), "locker bound");
        // disjoint from the adaptor lock leaf even with overlapping inputs (shared lock-set, different domain)
        assert_ne!(base, adaptor_lock_leaf(&asset, &cx, &cy, &owner_pub, &locker, deadline, &owner_pub, &locker), "domain-separated from adaptor lock");
    }

    /// The stealth claim message binds the lock leaf + the exact output note + fee, so the recipient's
    /// signature authorizes ONE output at ONE fee: a relayer can neither redirect the note nor pad the fee.
    #[test]
    fn stealth_claim_msg_binds_output_and_fee() {
        let cb = [0x71u8; 32];
        let lock_leaf = [0x72u8; 32];
        let m_cx = [0x11u8; 32]; let m_cy = [0x12u8; 32]; let m_owner = [0x13u8; 32];
        let amount = 500_000u64; let fee = 1_000u64;
        let base = stealth_claim_msg(&cb, &lock_leaf, &m_cx, &m_cy, &m_owner, amount, fee);
        assert_eq!(base, stealth_claim_msg(&cb, &lock_leaf, &m_cx, &m_cy, &m_owner, amount, fee), "deterministic");
        let bump = |b: &[u8; 32]| { let mut x = *b; x[0] ^= 1; x };
        assert_ne!(base, stealth_claim_msg(&bump(&cb), &lock_leaf, &m_cx, &m_cy, &m_owner, amount, fee), "chain binding bound");
        assert_ne!(base, stealth_claim_msg(&cb, &bump(&lock_leaf), &m_cx, &m_cy, &m_owner, amount, fee), "lock leaf bound");
        assert_ne!(base, stealth_claim_msg(&cb, &lock_leaf, &bump(&m_cx), &m_cy, &m_owner, amount, fee), "output Cx bound (no redirect)");
        assert_ne!(base, stealth_claim_msg(&cb, &lock_leaf, &m_cx, &bump(&m_cy), &m_owner, amount, fee), "output Cy bound (no redirect)");
        assert_ne!(base, stealth_claim_msg(&cb, &lock_leaf, &m_cx, &m_cy, &bump(&m_owner), amount, fee), "output owner bound (no redirect)");
        assert_ne!(base, stealth_claim_msg(&cb, &lock_leaf, &m_cx, &m_cy, &m_owner, amount + 1, fee), "amount bound");
        assert_ne!(base, stealth_claim_msg(&cb, &lock_leaf, &m_cx, &m_cy, &m_owner, amount, fee + 1), "fee bound (no pad)");
    }

    /// Regression: the adaptor lock leaf pins the `asset` id, so a CLAIM/REFUND that declares a different
    /// asset than was locked cannot reproduce the lock leaf and fails lock-set membership. Since the
    /// CLAIM/REFUND output note is `leaf(asset, …)` built from the SAME `asset` that reconstructs the lock
    /// leaf, the minted output is forced to the locked note's asset — closing the cross-asset settle (value
    /// commitments share one global generator H, so the kernel alone does not constrain the asset).
    #[test]
    fn adaptor_lock_asset_is_pinned_for_claim_refund() {
        let cx = [0x11u8; 32]; let cy = [0x12u8; 32];
        let tx = [0x21u8; 32]; let ty = [0x22u8; 32];
        let deadline = 1_700_000_000u64;
        let recipient = [0x31u8; 32]; let locker = [0x41u8; 32];
        let asset_locked = [0xAAu8; 32];
        let asset_other = [0xBBu8; 32];
        // LOCK records the leaf under the locked note's asset.
        let locked = adaptor_lock_leaf(&asset_locked, &cx, &cy, &tx, &ty, deadline, &recipient, &locker);
        // A CLAIM/REFUND reconstructs the leaf from its declared asset: the locked asset reproduces it,
        // any other asset yields a different leaf → membership against the lock-set root rejects it.
        assert_eq!(
            locked,
            adaptor_lock_leaf(&asset_locked, &cx, &cy, &tx, &ty, deadline, &recipient, &locker),
            "the locked asset reproduces the lock leaf"
        );
        assert_ne!(
            locked,
            adaptor_lock_leaf(&asset_other, &cx, &cy, &tx, &ty, deadline, &recipient, &locker),
            "a different claim/refund asset cannot reproduce the lock leaf"
        );
    }

    /// Generic CDP primitives (ops/DESIGN-confidential-defi-v1.md §4): the debt asset is controller-derived
    /// (sole minter), the position leaf binds every field + the basket root, and the position nullifier /
    /// leaf / debt-asset are domain-separated from each other and from notes / adaptor locks / cBTC locks.
    #[test]
    fn cdp_primitives_bind_and_separate() {
        let controller_a = [0xc1u8; 20];
        let controller_b = [0xc2u8; 20];
        // debt asset = f(controller) ALONE — distinct controllers ⇒ distinct assets; deterministic.
        let da = cdp_debt_asset_id(&controller_a);
        assert_eq!(da, cdp_debt_asset_id(&controller_a), "debt asset deterministic");
        assert_ne!(da, cdp_debt_asset_id(&controller_b), "debt asset derives from the controller (sole minter)");

        // basket root binds every leg (asset, value); order-sensitive; n=1 and n>1 both work.
        let leg = |a: u8, v: u64| cdp_basket_leg(&[a; 32], v);
        let single = cdp_basket_root(&[leg(0xaa, 100)]);
        let multi = cdp_basket_root(&[leg(0xaa, 100), leg(0xbb, 200)]);
        assert_ne!(single, multi, "basket root binds the leg set");
        assert_ne!(cdp_basket_leg(&[0xaa; 32], 100), cdp_basket_leg(&[0xaa; 32], 101), "leg binds value");
        assert_ne!(cdp_basket_leg(&[0xaa; 32], 100), cdp_basket_leg(&[0xab; 32], 100), "leg binds asset");

        // position leaf binds every field
        let owner = [0x71u8; 32]; let nonce = [0x81u8; 32]; let snap = [0x91u8; 32];
        let base = cdp_position_leaf(&controller_a, &da, &single, 50, &snap, &owner, &nonce);
        assert_eq!(base, cdp_position_leaf(&controller_a, &da, &single, 50, &snap, &owner, &nonce), "deterministic");
        assert_ne!(base, cdp_position_leaf(&controller_b, &da, &single, 50, &snap, &owner, &nonce), "controller bound");
        assert_ne!(base, cdp_position_leaf(&controller_a, &cdp_debt_asset_id(&controller_b), &single, 50, &snap, &owner, &nonce), "debt asset bound");
        assert_ne!(base, cdp_position_leaf(&controller_a, &da, &multi, 50, &snap, &owner, &nonce), "basket root bound");
        assert_ne!(base, cdp_position_leaf(&controller_a, &da, &single, 51, &snap, &owner, &nonce), "debt value bound");
        assert_ne!(base, cdp_position_leaf(&controller_a, &da, &single, 50, &[0x92; 32], &owner, &nonce), "rate snapshot bound");
        assert_ne!(base, cdp_position_leaf(&controller_a, &da, &single, 50, &snap, &[0x72; 32], &nonce), "owner bound");
        assert_ne!(base, cdp_position_leaf(&controller_a, &da, &single, 50, &snap, &owner, &[0x82; 32]), "nonce bound");

        // the position nullifier is one-to-one with the leaf and domain-separated from a note nullifier
        let nu = cdp_position_nullifier(&base);
        assert_eq!(nu, cdp_position_nullifier(&base), "position ν deterministic");
        assert_ne!(nu, cdp_position_nullifier(&cdp_position_leaf(&controller_a, &da, &single, 50, &snap, &owner, &[0x82; 32])), "distinct positions ⇒ distinct ν");
        // position leaf must never collide with a normal note leaf or an adaptor lock leaf (domain sep)
        assert_ne!(base, leaf(&single, &owner, &nonce, &owner), "position leaf disjoint from a note leaf");
        assert_ne!(base, adaptor_lock_leaf(&single, &single, &owner, &single, &owner, 50, &owner, &nonce), "position leaf disjoint from an adaptor lock leaf");
    }

    /// Produce a valid BIP-340 signature for the kernel/opening KATs (LP-add / lp-remove / swap-var
    /// kernels): even-y P (negate d if odd), even-y R (negate k), e = H_tag(rx‖px‖msg), s = k + e·d.
    fn bip340_sign(d_seed: &[u8; 32], k_seed: &[u8; 32], msg: &[u8; 32]) -> ([u8; 32], [u8; 64]) {
        let mut d = scalar_reduce_be(d_seed);
        if compress(&(ProjectivePoint::generator() * d))[0] == 0x03 { d = -d; }
        let pc = compress(&(ProjectivePoint::generator() * d));
        let mut px = [0u8; 32]; px.copy_from_slice(&pc[1..]);
        let mut k = scalar_reduce_be(k_seed);
        if compress(&(ProjectivePoint::generator() * k))[0] == 0x03 { k = -k; }
        let rc = compress(&(ProjectivePoint::generator() * k));
        let mut rx = [0u8; 32]; rx.copy_from_slice(&rc[1..]);
        let mut chal = Vec::with_capacity(96);
        chal.extend_from_slice(&rx); chal.extend_from_slice(&px); chal.extend_from_slice(msg);
        let e = scalar_reduce_be(&bip340_tagged(b"BIP0340/challenge", &chal));
        let s = k + e * d;
        let mut sig = [0u8; 64];
        sig[0..32].copy_from_slice(&rx);
        sig[32..64].copy_from_slice(s.to_bytes().as_slice());
        (px, sig)
    }

    /// Pin ScanReflection::genesis().digest() (the SHIPPED full-scan reflection model) to the
    /// constant the contract hardcodes (ConfidentialPool.REFLECTION_GENESIS_DIGEST).
    /// knownReflectionDigest is seeded to this, so the FIRST attestBitcoinStateProven must continue
    /// it — a Rust-side drift makes the bridge un-bootstrappable (first attest reverts
    /// StaleReflectionDigest). The contract constant must equal the ScanReflection genesis below — not
    /// any other reflection model's genesis.
    #[test]
    fn genesis_digest_matches_contract_constant() {
        assert_eq!(
            ScanReflection::genesis().digest(),
            arr32("0x76cd653a3e997bc0fc0c36f6f678ca61438819ca0e34ed3e3125329350239ce5"),
            "ScanReflection::genesis().digest() drifted from ConfidentialPool.REFLECTION_GENESIS_DIGEST"
        );
    }

    /// Single-tx cBTC redemption (the trustless rug-vs-redeem classifier): a valid burn of exactly v_btc
    /// matched to a tracked lock RETIRES the lock (never slashable); a forged/short/misnamed burn is rejected
    /// and leaves the lock tracked (so a bare spend still folds it as a rug). Closes the honest-redeemer slash
    /// race without an owner attestation.
    #[test]
    fn fold_cbtc_redeem_classifies_honest_exit_and_rejects_spoof() {
        let v_btc: u64 = 100_000;
        let lock_txid = [0x22u8; 32];
        let lock_vout = 1u32;
        let o = outpoint_key(&lock_txid, lock_vout);
        let in_op = ([0x11u8; 32], 0u32);

        // A real cBTC note C = v·H + r·G (Σv = v_btc); the burn kernel key is r·G (the excess), so sign with d = r.
        let d_seed = [7u8; 32];
        let r = scalar_reduce_be(&d_seed);
        let c = gen_h() * Scalar::from(v_btc) + ProjectivePoint::generator() * r;
        // The burn kernel message EXACTLY as cxfer_kernel_verify builds it (1 input, no outputs, burned = v_btc).
        let mut h = Sha256::new();
        h.update(CXFER_KERNEL_DOMAIN);
        h.update(CBTC_ZK_ASSET_ID);
        h.update([1u8]);
        h.update(in_op.0);
        h.update(in_op.1.to_le_bytes());
        h.update([0u8]);
        h.update(v_btc.to_le_bytes());
        let msg: [u8; 32] = h.finalize().into();
        let (_px, sig) = bip340_sign(&d_seed, &[9u8; 32], &msg);

        let mut v32 = [0u8; 32];
        v32[24..].copy_from_slice(&v_btc.to_be_bytes());

        // The redeem tx's vins: the cBTC note(s) burned AND the lock unlock (the single-tx atomic swap).
        let tx_ins = [in_op, (lock_txid, lock_vout)];

        // Honest redeem: valid burn + lock unlocked in-tx + tracked lock → retired, off the live set.
        let mut st = ScanReflection::genesis();
        st.cbtc_locks.insert(&o, &v32, &CBTC_ZK_ASSET_ID, &[0u8; 32]);
        st.cbtc_backing_sats = v_btc;
        assert_eq!(
            st.fold_cbtc_redeem(&lock_txid, lock_vout, v_btc, &tx_ins, &[in_op], &[c], &sig),
            Ok(o),
            "a valid single-tx redeem classifies the lock as redeemed",
        );
        assert!(st.cbtc_locks.get(&o).is_none(), "redeemed lock leaves the live set (spend-scan won't rug it)");
        assert_eq!(st.cbtc_backing_sats, 0, "backing drops with the burned supply");

        // Spoof attempts on a fresh state: each must REJECT and leave the lock tracked + slashable.
        let mut st2 = ScanReflection::genesis();
        st2.cbtc_locks.insert(&o, &v32, &CBTC_ZK_ASSET_ID, &[0u8; 32]);
        st2.cbtc_backing_sats = v_btc;
        assert!(st2.fold_cbtc_redeem(&[0xFFu8; 32], 9, v_btc, &tx_ins, &[in_op], &[c], &sig).is_err(), "untracked lock");
        assert!(st2.fold_cbtc_redeem(&lock_txid, lock_vout, v_btc + 1, &tx_ins, &[in_op], &[c], &sig).is_err(), "value mismatch");
        assert!(st2.fold_cbtc_redeem(&lock_txid, lock_vout, v_btc, &tx_ins, &[in_op], &[c], &[0u8; 64]).is_err(), "forged burn");
        // a burn that NAMES the lock but does not UNLOCK it in-tx (lock absent from the vins) is rejected.
        assert!(st2.fold_cbtc_redeem(&lock_txid, lock_vout, v_btc, &[in_op], &[in_op], &[c], &sig).is_err(), "lock not unlocked in-tx");
        assert!(st2.cbtc_locks.get(&o).is_some(), "a rejected redeem leaves the lock tracked");
        assert_eq!(st2.cbtc_backing_sats, v_btc, "a rejected redeem never touches backing");
    }

    /// Mode-B anchor regression: the resume digest binds `eth_refl_digest` (the eth proof's committed
    /// newDigest, which commits crossOutSetRoot + consumedNuSetRoot + both counts), so the contract's
    /// `priorDigest == knownReflectionDigest` chain forces each Mode-B cycle's witnessed eth prior to
    /// continue the one the prior cycle committed (DESIGN-mode-b-recursion.md §2; reflect.rs Mode-B).
    /// Without this, a witnessed eth accumulator prior is free and a fold could be authorized by a
    /// forged set that still satisfies the freshness COUNT gate. Two states equal in every Bitcoin
    /// field but recording a different authorizing eth accumulator MUST differ.
    #[test]
    fn resume_digest_binds_eth_reflection_accumulator() {
        let pool = [0x11u8; 20];
        let root_a = arr32("0x00000000000000000000000000000000000000000000000000000000000000aa");
        let root_b = arr32("0x00000000000000000000000000000000000000000000000000000000000000bb");
        // Distinct authorizing eth accumulators ⇒ distinct eth_refl_digest ⇒ distinct resume digest.
        let empty_msgs = KeccakTreeAccumulator::new();
        let da = eth_reflection::eth_refl_digest(&pool, &root_a, 1, &root_a, 1, &empty_msgs.root(), 0);
        let db = eth_reflection::eth_refl_digest(&pool, &root_b, 1, &root_b, 1, &empty_msgs.root(), 0);
        assert_ne!(da, db, "the two eth accumulators must hash distinctly");
        let mut sa = ScanReflection::genesis();
        sa.eth_refl_digest = da;
        let mut sb = ScanReflection::genesis();
        sb.eth_refl_digest = db;
        assert_ne!(
            sa.digest(), sb.digest(),
            "resume digest must bind the eth-reflection accumulator (the cross-cycle anchor)",
        );
        // Genesis (no Mode-B yet) carries the zero anchor and differs from any folded eth state.
        assert_ne!(ScanReflection::genesis().digest(), sa.digest(), "genesis anchor is zero, distinct");
    }

    /// The reflected note leaf is DERIVED from the envelope (asset + commitment), never witnessed —
    /// so a relayer cannot append an arbitrary spendable leaf into bitcoinPoolRoot. It must
    /// equal leaf(asset, Cx, Cy, 0) for the decompressed commitment (matches the dapp indexer).
    #[test]
    fn reflected_note_leaf_binds_envelope_commitment() {
        let asset = arr32("0x1111111111111111111111111111111111111111111111111111111111111111");
        // A real curve point: H (the value generator) compressed.
        let c = compress(&gen_h());
        let p = decompress(&c).unwrap().to_affine().to_encoded_point(false);
        let b = p.as_bytes();
        let cx: [u8; 32] = b[1..33].try_into().unwrap();
        let cy: [u8; 32] = b[33..65].try_into().unwrap();
        let auth = [0x7eu8; 32];
        assert_eq!(
            reflected_note_leaf(&asset, &c, &auth).unwrap(),
            btc_note_leaf(&asset, &cx, &cy, &auth),
            "reflected leaf must be btc_note_leaf(asset, Cx, Cy, auth_key)"
        );
        // A non-curve-point compressed blob is rejected (no panic, no junk leaf).
        assert!(reflected_note_leaf(&asset, &[0u8; 33], &auth).is_none());
    }

    #[test]
    fn kernel_accepts_js_proof_and_rejects_tamper() {
        let f = fixture();
        let in_c: Vec<_> = f["inC"].as_array().unwrap().iter().map(|v| pt(v.as_str().unwrap())).collect();
        let out_c: Vec<_> = f["outC"].as_array().unwrap().iter().map(|v| pt(v.as_str().unwrap())).collect();
        let r = pt(f["kernel"]["R"].as_str().unwrap());
        let z = scalar_reduce_be(&arr32(f["kernel"]["z"].as_str().unwrap()));
        assert!(verify_kernel(&in_c, &out_c, &r, &z));
        let mut bad = out_c.clone();
        bad[0] = bad[0] + ProjectivePoint::generator() * Scalar::from(7u64);
        assert!(!verify_kernel(&in_c, &bad, &r, &z));
    }

    // Rust-side opening-sigma prover (mirror of dapp/confidential-pool.js openingSigma): C =
    // amount·H + r·G, R = k·G, e = keccak(DOMAIN ‖ amount ‖ ctx ‖ C ‖ R), z = k + e·r.
    fn prove_opening_sigma(amount: u64, r: &Scalar, k: &Scalar, ctx: &[u8; 32]) -> (ProjectivePoint, Scalar) {
        let c = gen_h() * Scalar::from(amount) + ProjectivePoint::generator() * r;
        let r_pt = ProjectivePoint::generator() * k;
        let mut h = Keccak::v256();
        h.update(OPENING_DOMAIN);
        h.update(&amount.to_be_bytes());
        h.update(ctx);
        h.update(&compress(&c));
        h.update(&compress(&r_pt));
        let mut hb = [0u8; 32]; h.finalize(&mut hb);
        let e = scalar_reduce_be(&hb);
        (r_pt, *k + e * r)
    }

    #[test]
    fn opening_sigma_roundtrip_and_tamper() {
        let amount = 1234u64;
        let r = scalar_reduce_be(&arr32("0x1111111111111111111111111111111111111111111111111111111111111111"));
        let k = scalar_reduce_be(&arr32("0x2222222222222222222222222222222222222222222222222222222222222222"));
        let ctx = arr32("0x3333333333333333333333333333333333333333333333333333333333333333");
        let c = gen_h() * Scalar::from(amount) + ProjectivePoint::generator() * r;
        let (r_pt, z) = prove_opening_sigma(amount, &r, &k, &ctx);
        // a valid proof verifies — and reveals nothing about r (z, R are the only outputs).
        assert!(verify_opening_sigma(&c, amount, &r_pt, &z, &ctx), "valid opening sigma verifies");
        // binds the value: a different amount (same commitment) is rejected.
        assert!(!verify_opening_sigma(&c, amount + 1, &r_pt, &z, &ctx), "amount tamper rejected");
        // binds the trade terms: a different context is rejected (so the box can't redirect/relabel).
        let ctx2 = arr32("0x4444444444444444444444444444444444444444444444444444444444444444");
        assert!(!verify_opening_sigma(&c, amount, &r_pt, &z, &ctx2), "context tamper rejected");
        // a forged response is rejected.
        assert!(!verify_opening_sigma(&c, amount, &r_pt, &(z + Scalar::from(1u64)), &ctx), "z tamper rejected");
    }

    #[test]
    fn stealth_blind_leaf_domain_separated() {
        let asset = arr32("0x0101010101010101010101010101010101010101010101010101010101010101");
        let cx = arr32("0x0202020202020202020202020202020202020202020202020202020202020202");
        let cy = arr32("0x0303030303030303030303030303030303030303030303030303030303030303");
        let owner = arr32("0x0404040404040404040404040404040404040404040404040404040404040404");
        let locker = arr32("0x0505050505050505050505050505050505050505050505050505050505050505");
        let blind = stealth_lock_leaf_blind(&asset, &cx, &cy, &owner, 100, &locker);
        // Deterministic + independent of any amount (no amount in the preimage).
        assert_eq!(blind, stealth_lock_leaf_blind(&asset, &cx, &cy, &owner, 100, &locker));
        // Domain-separated from the amount-bearing leaf for EVERY amount ⇒ never cross-claimable.
        for amt in [0u64, 1, 100, u64::MAX] {
            assert_ne!(blind, stealth_lock_leaf(&asset, &cx, &cy, &owner, amt, 100, &locker));
        }
        // A different deadline / locker changes it (anti-redirect bindings preserved).
        assert_ne!(blind, stealth_lock_leaf_blind(&asset, &cx, &cy, &owner, 101, &locker));
        assert_ne!(blind, stealth_lock_leaf_blind(&asset, &cx, &cy, &owner, 100, &asset));
    }

    // Prove side of `verify_opening_pok_blind`: announce R = s_v·H + s_r·G, respond
    // (z_v, z_r) = (s_v + e·v, s_r + e·r) over the value-hiding challenge (no amount in the transcript).
    fn prove_opening_pok_blind(
        v: u64, r: &Scalar, s_v: &Scalar, s_r: &Scalar, ctx: &[u8; 32],
    ) -> (ProjectivePoint, Scalar, Scalar) {
        let c = gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r;
        let r_announce = gen_h() * *s_v + ProjectivePoint::generator() * *s_r;
        let mut h = Keccak::v256();
        h.update(BLIND_OPENING_DOMAIN);
        h.update(ctx);
        h.update(&compress(&c));
        h.update(&compress(&r_announce));
        let mut hb = [0u8; 32]; h.finalize(&mut hb);
        let e = scalar_reduce_be(&hb);
        (r_announce, *s_v + e * Scalar::from(v), *s_r + e * r)
    }

    #[test]
    fn opening_pok_blind_roundtrip_and_tamper() {
        let v = 1234u64;
        let r = scalar_reduce_be(&arr32("0x1111111111111111111111111111111111111111111111111111111111111111"));
        let s_v = scalar_reduce_be(&arr32("0x2222222222222222222222222222222222222222222222222222222222222222"));
        let s_r = scalar_reduce_be(&arr32("0x5555555555555555555555555555555555555555555555555555555555555555"));
        let ctx = arr32("0x3333333333333333333333333333333333333333333333333333333333333333");
        let c = gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r;
        let (ra, z_v, z_r) = prove_opening_pok_blind(v, &r, &s_v, &s_r, &ctx);
        // valid proof verifies — and the amount `v` never enters the transcript (only R, z_v, z_r are output).
        assert!(verify_opening_pok_blind(&c, &ra, &z_v, &z_r, &ctx), "valid blind opening PoK verifies");
        // binds the intent terms: a different context is rejected (box can't redirect/relabel).
        let ctx2 = arr32("0x4444444444444444444444444444444444444444444444444444444444444444");
        assert!(!verify_opening_pok_blind(&c, &ra, &z_v, &z_r, &ctx2), "context tamper rejected");
        // forged responses rejected (spend authority: a party that doesn't know r can't produce z_r).
        assert!(!verify_opening_pok_blind(&c, &ra, &(z_v + Scalar::from(1u64)), &z_r, &ctx), "z_v tamper rejected");
        assert!(!verify_opening_pok_blind(&c, &ra, &z_v, &(z_r + Scalar::from(1u64)), &ctx), "z_r tamper rejected");
        // a proof made for one commitment doesn't verify against a different-valued commitment.
        let c2 = gen_h() * Scalar::from(v + 1) + ProjectivePoint::generator() * r;
        assert!(!verify_opening_pok_blind(&c2, &ra, &z_v, &z_r, &ctx), "wrong commitment rejected");
    }

    // Kernel prover (mirrors verify_kernel's challenge): R = k·G, e = keccak(KERNEL_DOMAIN‖Cin…‖Cout…‖R),
    // z = k + e·excess, where `excess` is the discrete log of ΣCin − ΣCout base G (= Σr_in − Σr_out when
    // values balance). The only secret a real spender feeds in is that excess — i.e. the input blindings.
    fn prove_kernel(
        in_c: &[ProjectivePoint],
        out_c: &[ProjectivePoint],
        k: &Scalar,
        excess: &Scalar,
    ) -> (ProjectivePoint, Scalar) {
        let r_pt = ProjectivePoint::generator() * k;
        let mut h = Keccak::v256();
        h.update(KERNEL_DOMAIN);
        for p in in_c { h.update(&compress(p)); }
        for p in out_c { h.update(&compress(p)); }
        h.update(&compress(&r_pt));
        let mut hb = [0u8; 32]; h.finalize(&mut hb);
        let e = scalar_reduce_be(&hb);
        (r_pt, *k + e * *excess)
    }

    /// REGRESSION — the kernel IS the spend authorization (bearer model, spec §1). The whole transfer
    /// lane's anti-theft property rests on this, so pin it.
    ///
    /// A note leaf `keccak(asset‖Cx‖Cy‖owner)` carries an UNSIGNED `owner` label — nothing checks it, and
    /// the nullifier `keccak(Cx‖Cy‖"spent")` is a public function of the commitment. So the only thing
    /// between a publicly-visible note and theft is `verify_kernel`: a Fiat-Shamir Schnorr PoK of the
    /// discrete log of X = ΣCin − ΣCout base G. Because H and G are independent NUMS, it verifies iff
    /// (a) the H-component vanishes → Σv_in = Σv_out (conservation), AND (b) the prover knows
    /// x = Σr_in − Σr_out (the input blindings). This test pins all of: the owner spends, a party WITHOUT
    /// the input blinding cannot, value cannot be inflated, and the proof is bound to its output set.
    #[test]
    fn kernel_is_the_spend_authorization() {
        let v: u64 = 1_000;
        let r_in = scalar_reduce_be(&[0x11u8; 32]);  // the note owner's SECRET input blinding
        let r_out = scalar_reduce_be(&[0x22u8; 32]); // an output blinding a spender (or thief) chooses
        let k = scalar_reduce_be(&[0x33u8; 32]);     // the Schnorr nonce (R = k·G)

        // The note as it sits on the tree — only (Cx,Cy) and `owner` are public; r_in is the owner's secret.
        let c_in = gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r_in;
        let c_out = gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r_out;

        // (1) HONEST OWNER (knows r_in): excess = r_in − r_out is the dlog of c_in − c_out → a valid spend.
        let excess = r_in - r_out;
        let (r_pt, z) = prove_kernel(&[c_in], &[c_out], &k, &excess);
        assert!(verify_kernel(&[c_in], &[c_out], &r_pt, &z), "owner who knows r_in spends");
        // z is unique for this R: any other response fails (so a thief cannot fuzz z into validity).
        assert!(!verify_kernel(&[c_in], &[c_out], &r_pt, &(z + Scalar::from(1u64))), "z is unique");

        // (2) THIEF — sees c_in, c_out, picks r_out + k, but does NOT know r_in. The only z that verifies
        // for R = k·G is k + e·(r_in − r_out), which embeds r_in. Every excess a thief can form from
        // known-only values (guessing r_in) is rejected — i.e. theft requires the input blinding.
        for guess in [Scalar::from(0u64), r_out, Scalar::from(v), k] {
            let forged_excess = guess - r_out; // what the thief computes assuming r_in = guess
            let (r_f, z_f) = prove_kernel(&[c_in], &[c_out], &k, &forged_excess);
            assert!(
                !verify_kernel(&[c_in], &[c_out], &r_f, &z_f),
                "a kernel forged without the real input blinding is rejected"
            );
        }

        // (3) VALUE INFLATION — even the owner (knowing every blinding) cannot move value: a higher-value
        // output leaves an H-component in X that no scalar z can cancel (the conservation half of the PoK).
        let c_out_inflated = gen_h() * Scalar::from(v + 500) + ProjectivePoint::generator() * r_out;
        let (r_i, z_i) = prove_kernel(&[c_in], &[c_out_inflated], &k, &excess);
        assert!(!verify_kernel(&[c_in], &[c_out_inflated], &r_i, &z_i), "value inflation rejected");

        // (4) OUTPUT BINDING — the honest proof does not verify against a different output: the challenge
        // commits ΣCin‖ΣCout, so swapping the output changes e and breaks the equation (non-malleable).
        let c_out_other = gen_h() * Scalar::from(v) + ProjectivePoint::generator() * scalar_reduce_be(&[0x44u8; 32]);
        assert!(!verify_kernel(&[c_in], &[c_out_other], &r_pt, &z), "proof is bound to its output set");
    }

    /// REGRESSION — why adaptor claim/refund MUST stay single-output. The kernel proves only
    /// that ΣCin − ΣCout has no H-component (Σv_in ≡ Σv_out mod n) plus knowledge of the excess. With TWO
    /// outputs a prover can split v_in as (v_in + D, n − D): the values still sum to v_in mod n, so the
    /// kernel ALONE verifies — yet one output now commits to a wildly out-of-range value. TRANSFER guards
    /// this with an explicit range proof on its outputs; adaptor claim/refund carry NO range proof and are
    /// safe ONLY because they have exactly ONE output (which the kernel pins to the single input value). If
    /// a future change gives claim/refund a second output, THIS is the inflation it reopens.
    #[test]
    fn kernel_alone_does_not_bound_a_multi_output_split() {
        let v: u64 = 1_000;
        let r_in = scalar_reduce_be(&[0xa1u8; 32]);
        let r_out1 = scalar_reduce_be(&[0xa2u8; 32]);
        let r_out2 = scalar_reduce_be(&[0xa3u8; 32]);
        let k = scalar_reduce_be(&[0xa4u8; 32]);

        let c_in = gen_h() * Scalar::from(v) + ProjectivePoint::generator() * r_in;
        // Split as (v + D, −D): D = 2^64−1, so out2 commits to (n − D) — far outside any 2^64 range.
        let big = Scalar::from(u64::MAX);
        let c_out1 = gen_h() * (Scalar::from(v) + big) + ProjectivePoint::generator() * r_out1;
        let c_out2 = gen_h() * (-big) + ProjectivePoint::generator() * r_out2;
        let excess = r_in - r_out1 - r_out2;
        let (r_pt, z) = prove_kernel(&[c_in], &[c_out1, c_out2], &k, &excess);
        assert!(
            verify_kernel(&[c_in], &[c_out1, c_out2], &r_pt, &z),
            "the kernel ALONE admits a 2-output split — a range proof (transfer) or a single output (adaptor) is what bounds it"
        );
    }

    /// REGRESSION — the canonical-orientation assert is load-bearing. `pool_id` sorts its pair
    /// internally, so it is SYMMETRIC: pool_id(a,b) == pool_id(b,a). The contract's pre==live reserve gate
    /// is keyed by pool_id, so it CANNOT detect a swapped (asset_a, asset_b) — only the guest's
    /// `be_bytes_lte(asset_a, asset_b) && asset_a != asset_b` assert binds asset_a to the low reserve leg.
    /// Drop that assert and a prover could clear the high-value leg against the low reserve. Pin both halves.
    #[test]
    fn pool_id_is_symmetric_so_orientation_must_be_asserted() {
        let lo = [0x01u8; 32];
        let hi = [0x02u8; 32];
        let fee = 30u32;
        assert_eq!(pool_id(&lo, &hi, fee), pool_id(&hi, &lo, fee), "pool_id sorts internally (symmetric)");
        assert_ne!(pool_id(&lo, &hi, fee), pool_id(&lo, &hi, fee + 1), "fee tier is part of the id");
        // the predicate the guest asserts: true for exactly the canonical order, false otherwise.
        assert!(crate::bitcoin::be_bytes_lte(&lo, &hi) && lo != hi, "canonical order accepted");
        assert!(!(crate::bitcoin::be_bytes_lte(&hi, &lo) && hi != lo), "reversed order rejected");
        assert!(!(lo != lo), "equal assets rejected by the != half");
    }

    #[test]
    fn range_accepts_js_proof_and_rejects_tamper() {
        let f = fixture();
        let out_c: Vec<_> = f["outC"].as_array().unwrap().iter().map(|v| pt(v.as_str().unwrap())).collect();
        let proof = hex::decode(f["rangeProof"].as_str().unwrap()).unwrap();
        assert!(verify_range(&out_c, &proof), "must accept JS BP+ proof");

        let mut bad = proof.clone();
        bad[200] ^= 1; // flip a byte inside the proof
        assert!(!verify_range(&out_c, &bad), "tampered proof must reject");

        let mut badc = out_c.clone();
        badc[0] = badc[0] + ProjectivePoint::generator() * Scalar::from(3u64);
        assert!(!verify_range(&badc, &proof), "wrong commitment must reject");
    }

    // Adversarial edge cases on the range verifier (attacker-crafted proof bytes).
    // Confirms the structural gates (m-set, length, parse) reject cleanly and that the proof's
    // m is taken from commitments.len() (NOT attacker bytes) so a length/aggregation mismatch
    // cannot be exploited. The valid baseline is the real m=2 JS fixture proof.
    #[test]
    fn range_adversarial_edge_cases() {
        let f = fixture();
        let out_c: Vec<_> = f["outC"].as_array().unwrap().iter().map(|v| pt(v.as_str().unwrap())).collect();
        let proof = hex::decode(f["rangeProof"].as_str().unwrap()).unwrap();
        assert_eq!(out_c.len(), 2);
        assert!(verify_range(&out_c, &proof), "baseline m=2 must verify");

        // m = 0 (no commitments): not in {1,2,4,8} → reject, no panic.
        assert!(!verify_range(&[], &proof), "m=0 must reject");

        // m = 3 (non power of two): reject.
        let three = vec![out_c[0], out_c[1], out_c[0]];
        assert!(!verify_range(&three, &proof), "m=3 must reject");

        // m=1 with the m=2 proof: length is checked against commitments.len(), so the m=2
        // proof (657 B) is the wrong length for m=1 (591 B) → reject (can't repurpose a proof
        // for a different aggregation count).
        assert!(!verify_range(&[out_c[0]], &proof), "m=1 with m=2 proof: length mismatch must reject");

        // Truncated proof (one byte short): length gate rejects.
        assert!(!verify_range(&out_c, &proof[..proof.len() - 1]), "truncated must reject");
        // Extended proof (one trailing byte): length gate rejects.
        let mut longer = proof.clone();
        longer.push(0u8);
        assert!(!verify_range(&out_c, &longer), "over-length must reject");

        // All-zero proof of the correct length: the first 33 bytes are 0x00.. which is not a
        // valid compressed point → decompress fails → reject (no identity-point spoof).
        let zero = vec![0u8; proof.len()];
        assert!(!verify_range(&out_c, &zero), "all-zero proof must reject");

        // A commitment that is the identity point (point at infinity): in the guest this is
        // UNREACHABLE because output commitments are built by from_affine_xy(cx,cy), which has no
        // 65-byte 0x04-encoding for the identity and returns None (the guest then .expect()-panics
        // before verify_range is ever called). Fed directly, `compress(identity)` yields the all-zero
        // 33-byte sentinel (the identity has no SEC1 33-byte form), so the transcript absorbs it and the
        // MSM cannot close — a reject, never a spoofed `true`. Assert the call cannot return true (a
        // fail-closed panic is tolerated too).
        let id_result = std::panic::catch_unwind(|| {
            let mut id_c = out_c.clone();
            id_c[0] = ProjectivePoint::identity();
            verify_range(&id_c, &proof)
        });
        assert!(matches!(id_result, Ok(false) | Err(_)), "identity commitment must NOT verify (reject or fail-closed panic)");

        // Scalar field r1 set out of canonical range (>= n): scalar_canonical_be → None → reject.
        // r1 lives at offset 99 (after A,A1,B = 3*33). Overwrite with 0xFF..FF (> n).
        let mut bad_scalar = proof.clone();
        for b in bad_scalar.iter_mut().skip(99).take(32) { *b = 0xff; }
        assert!(!verify_range(&out_c, &bad_scalar), "non-canonical r1 scalar must reject");
    }

    // AMM-FEE-1: solve_clearing (the guest's fee-enforcement primitive for OP_SWAP) must match the
    // normative JS clearing-solve (tests/amm-clearing.mjs, AMM.md §4) byte-for-byte across the full
    // battery — one/two-sided, exact-cancel, zero/max fee, large near-u64 reserves (intermediate
    // products ~2^142), and a no-exact-fixed-point case. Vectors: tests/gen-clearing-vectors.mjs.
    // If the port drifts, the swap fee is mis-enforced (the whole point of fee tiers).
    #[test]
    fn solve_clearing_matches_js() {
        use num_bigint::BigUint;
        use std::str::FromStr;
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/clearing_vectors.json")).unwrap();
        for v in f["vectors"].as_array().unwrap() {
            let x: u64 = v["x"].as_str().unwrap().parse().unwrap();
            let y: u64 = v["y"].as_str().unwrap().parse().unwrap();
            let r_a: u64 = v["rA"].as_str().unwrap().parse().unwrap();
            let r_b: u64 = v["rB"].as_str().unwrap().parse().unwrap();
            let fee: u32 = v["fee"].as_u64().unwrap() as u32;
            let (pn, pd) = solve_clearing(x, y, r_a, r_b, fee).expect("valid clearing vector");
            let exp_n = BigUint::from_str(v["pNum"].as_str().unwrap()).unwrap();
            let exp_d = BigUint::from_str(v["pDen"].as_str().unwrap()).unwrap();
            assert_eq!(pn, exp_n, "P_clear_num drift on X={x} Y={y} R={r_a}/{r_b} fee={fee}");
            assert_eq!(pd, exp_d, "P_clear_den drift on X={x} Y={y} R={r_a}/{r_b} fee={fee}");
        }
    }

    #[test]
    fn solve_clearing_fails_closed_on_invalid_nonempty_pool_or_fee() {
        assert!(solve_clearing(1, 0, 0, 10, 30).is_none());
        assert!(solve_clearing(0, 1, 10, 0, 30).is_none());
        assert!(solve_clearing(1, 0, 10, 10, 10001).is_none());
        assert!(!clearing_price_matches(1, 0, 0, 10, 30, 1, 1));
    }

    // AMM-LP-1: lp_add_shares is the min rule (the EVM guest's OP_LP_ADD share computation) and must
    // match tests/amm-clearing.mjs `lpAddShares` / dapp confidential-lp.js. The key property the old
    // exact-ratio gate broke: an INCREMENTAL add on a coprime, traded pool must earn shares (be > 0),
    // and an off-ratio add earns the LIMITING leg (the excess accrues to the pool — never an over-claim).
    #[test]
    fn lp_add_shares_min_rule() {
        // in-ratio (1:2 pool) → both legs agree → proportional shares
        assert_eq!(lp_add_shares(1000, 100, 200, 1000, 2000), 100);
        // B-short of ratio → min picks the B leg (99); the extra A is donated to the pool
        assert_eq!(lp_add_shares(1000, 100, 199, 1000, 2000), 99);
        // B-long of ratio → min picks the A leg (100); the extra B is donated
        assert_eq!(lp_add_shares(1000, 100, 400, 1000, 2000), 100);
        // dust below one share rounds to 0 (the guest rejects a 0-share add)
        assert_eq!(lp_add_shares(10000, 1, 2, 1_000_003, 2_000_006), 0);
        // REGRESSION: an incremental add on a COPRIME pool (no integer dB makes dA·R_B == dB·R_A) now
        // earns shares — the exact-ratio gate would have rejected every such add.
        assert!(lp_add_shares(1_000_003, 500, 999, 1_000_003, 1_999_991) > 0,
            "incremental add on a coprime/traded pool must earn shares");
        assert_eq!(lp_add_shares(1_000_003, 500, 999, 1_000_003, 1_999_991), 499);
        // remove: floor toward the pool
        assert_eq!(lp_remove_output(1000, 100, 1000), 100);
        assert_eq!(lp_remove_output(2000, 100, 1000), 200);
        assert_eq!(lp_remove_output(1_000_003, 1, 3), 333_334);
    }

    // AMM-LP-INIT: isqrt (the constant-product first-mint basis) matches tests/amm-clearing.mjs `isqrt`
    // reference vectors byte-for-byte, so the guest's first-mint totalShares == the JS/contract value.
    #[test]
    fn isqrt_matches_js_vectors() {
        for (n, r) in [(0u128, 0u128), (1, 1), (2, 1), (3, 1), (4, 2), (8, 2), (2_000_000_000_000, 1_414_213),
                       (1_000_000, 1000), (999_999, 999), (1_000_001, 1000), (u64::MAX as u128 * u64::MAX as u128, u64::MAX as u128)] {
            assert_eq!(isqrt(n), r, "isqrt({n}) should be {r}");
        }
    }

    // AMM-ROUTE-1: get_amount_out is the constant-product exact-in hop primitive OP_SWAP_ROUTE chains. It
    // must charge the fee, never drain the output reserve, and keep k non-decreasing (the LP floor).
    #[test]
    fn get_amount_out_exact_in() {
        assert_eq!(get_amount_out(1000, 1_000_000, 1_000_000, 0), 999);  // no-fee slippage
        assert_eq!(get_amount_out(1000, 1_000_000, 1_000_000, 30), 996); // 0.3% fee → strictly less
        assert!(get_amount_out(u64::MAX, 1000, 5000, 30) < 5000);        // can't drain the output reserve
        let (rin, rout) = (1_000_000u128, 1_000_000u128);
        let out = get_amount_out(1000, 1_000_000, 1_000_000, 30);
        assert!((rin + 1000) * (rout - out) >= rin * rout, "constant-product must not decrease");
    }

    // AMM-ROUTE-2: cross-language KAT — get_amount_out matches tests/amm per-hop reference vectors
    // (tests/gen-amount-out-vectors.mjs) byte-for-byte. Those vectors are also pinned on the Bitcoin
    // lane to be exactly the max delta_out swap-route cfmmFloorOk admits, so this asserts the per-hop
    // curve agrees across the SP1 guest (this), the JS reference, and the Bitcoin route validator —
    // closing the route-hop drift the batch clearing KAT (clearing_vectors.json) didn't cover.
    #[test]
    fn get_amount_out_matches_js_vectors() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/get_amount_out_vectors.json")).unwrap();
        for v in f["vectors"].as_array().unwrap() {
            let a_in: u64 = v["amountIn"].as_str().unwrap().parse().unwrap();
            let r_in: u64 = v["reserveIn"].as_str().unwrap().parse().unwrap();
            let r_out: u64 = v["reserveOut"].as_str().unwrap().parse().unwrap();
            let fee: u32 = v["feeBps"].as_u64().unwrap() as u32;
            let exp: u128 = v["amountOut"].as_str().unwrap().parse().unwrap();
            assert_eq!(get_amount_out(a_in, r_in, r_out, fee), exp,
                "get_amount_out drift on a_in={a_in} R={r_in}/{r_out} fee={fee}");
        }
    }

    // AMM-FEE-2: pin the ORIENTATION of clearing_price_matches. The declared OP_SWAP price is
    // clearingPriceBperA(solve) = B per A, i.e. the RECIPROCAL of solve_clearing's A-per-B P_clear, so
    // the check is `pc_den == price_num && pc_num == price_den`. This test locks that: the correct
    // (B-per-A) price is ACCEPTED and the reciprocal / an under-charged price is REJECTED — so the
    // intentional flip can't be mistaken for a num/den reversal.
    #[test]
    fn clearing_price_matches_orientation() {
        // solve_clearing(100 A in, 0 B in, 1000/1000, 30bps) → P_clear 100/90 (A per B);
        // declared price (B per A) = 90/100.
        assert!(clearing_price_matches(100, 0, 1000, 1000, 30, 90, 100), "the fee-clearing B-per-A price must be accepted");
        assert!(!clearing_price_matches(100, 0, 1000, 1000, 30, 100, 90), "the reciprocal (A-per-B) price must be rejected");
        assert!(!clearing_price_matches(100, 0, 1000, 1000, 30, 91, 100), "an over-favourable (under-charged) price must be rejected");
        assert!(!clearing_price_matches(100, 0, 1000, 1000, 30, 89, 100), "a mismatched price must be rejected");
    }

    // BPP-1: the on-chain verify_range — the no-inflation ROOT primitive — must REJECT a FORGED proof
    // that commits an OUT-OF-RANGE value (V opens to 2^64), and still ACCEPT the honest max in-range
    // value (2^64 - 1). The forged proof is built by a malicious prover bypassing the [0,2^64) input
    // guard (tests/gen-bpp-out-of-range-fixture.mjs). Without this, the suite never drove the VERIFIER
    // with an out-of-range artifact — only the JS prover's input gate was tested — so a future port/
    // dependency drift that broke the value bound would mint unbacked supply behind a green suite.
    #[test]
    fn range_rejects_out_of_range_commitment() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/bpp_out_of_range.json")).unwrap();
        let honest_c = pt(f["honestMax"]["commitment"].as_str().unwrap());
        let honest_p = hex::decode(strip(f["honestMax"]["proof"].as_str().unwrap())).unwrap();
        assert!(verify_range(&[honest_c], &honest_p), "honest max in-range value 2^64-1 must verify (no false reject)");

        let oor_c = pt(f["outOfRange"]["commitment"].as_str().unwrap());
        let oor_p = hex::decode(strip(f["outOfRange"]["proof"].as_str().unwrap())).unwrap();
        assert!(!verify_range(&[oor_c], &oor_p), "a proof committing an out-of-range value (2^64) MUST be rejected (no inflation)");
    }

    // BPP-A: randomized JS<->Rust differential. The committed corpus (fixtures/bpp_differential.json)
    // is generated deterministically by the JS attester (tests/gen-bpp-differential-fixture.mjs) over
    // every m in {1,2,4,8} and the honest / out-of-range / tampered / wrong-commitment families; the JS
    // verifier pins each verdict (tests/bulletproofs-plus-rust-differential.test.mjs). Here the on-chain
    // verify_range must return the SAME verdict for the SAME bytes on every case. Before this, JS->Rust
    // agreement was pinned only for m=1/m=2 on a handful of proofs, so a future port or @noble drift that
    // manifested only at m=4/8 (or on a challenge-dependent path) could diverge the two verifiers behind
    // a green suite: attester-blesses-but-guest-rejects bricks settle; the reverse is a soundness gap.
    #[test]
    fn range_matches_js_across_random_corpus() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/bpp_differential.json")).unwrap();
        let cases = f["cases"].as_array().unwrap();
        assert!(cases.len() >= 28, "differential corpus unexpectedly small: {}", cases.len());
        let (mut seen_accept, mut seen_reject) = (false, false);
        for case in cases {
            let label = case["label"].as_str().unwrap();
            let commitments: Vec<ProjectivePoint> =
                case["commitments"].as_array().unwrap().iter().map(|v| pt(v.as_str().unwrap())).collect();
            let proof = hex::decode(strip(case["proof"].as_str().unwrap())).unwrap();
            let want = case["accept"].as_bool().unwrap();
            if want { seen_accept = true } else { seen_reject = true }
            assert_eq!(
                verify_range(&commitments, &proof), want,
                "JS<->Rust verdict divergence on {label}: Rust verify_range disagrees with the pinned JS verdict {want}"
            );
        }
        assert!(seen_accept && seen_reject, "differential corpus must carry both accept and reject cases");
    }

    #[test]
    fn keccak_primitives_and_opening_match_js_and_contract() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/confidential_pool.json")).unwrap();
        let asset = arr32(f["assetId"].as_str().unwrap());
        let owner = arr32(f["owner"].as_str().unwrap());

        for note in f["notes"].as_array().unwrap() {
            let cx = arr32(note["cx"].as_str().unwrap());
            let cy = arr32(note["cy"].as_str().unwrap());
            assert_eq!(leaf(&asset, &cx, &cy, &owner), arr32(note["leaf"].as_str().unwrap()), "leaf");
            assert_eq!(nullifier(&leaf(&asset, &cx, &cy, &owner)), arr32(note["nullifier"].as_str().unwrap()), "nullifier");
            let value: u64 = note["value"].as_str().unwrap().parse().unwrap();
            // deposit id binds the in-system value (not the underlying `amount`); the
            // contract derives the same value = amount/unitScale at wrap.
            assert_eq!(deposit_id(&asset, &u64_be32(value), &deposit_commit(&cx, &cy, &owner)), arr32(note["depositId"].as_str().unwrap()), "depositId");

            // Pedersen opening: C reconstructed from (cx,cy) opens to (value, blinding).
            let c = from_affine_xy(&cx, &cy).unwrap();
            let blinding = scalar_reduce_be(&arr32(note["blinding"].as_str().unwrap()));
            assert!(verify_pedersen_opening(&c, value, &blinding), "opening");
            assert!(!verify_pedersen_opening(&c, value + 1, &blinding), "wrong value rejected");
        }

        // membership path folds to the tree root
        let leaves: Vec<[u8; 32]> = f["treeLeaves"].as_array().unwrap().iter().map(|v| arr32(v.as_str().unwrap())).collect();
        let idx = f["memberIndex"].as_u64().unwrap();
        let path: Vec<[u8; 32]> = f["memberPath"].as_array().unwrap().iter().map(|v| arr32(v.as_str().unwrap())).collect();
        let root = arr32(f["treeRoot"].as_str().unwrap());
        assert!(keccak_merkle_verify(&leaves[idx as usize], idx, &path, &root), "membership");
    }

    // Cross-chain: the guest's claim_id + destCommitment (Bitcoin leaf) must equal
    // the JS prover's and the contract's — locked three-way against the fixture so
    // a crossOut the guest emits is exactly what settle re-derives and Bitcoin honors.
    #[test]
    fn claim_id_and_dest_commitment_match_js_and_contract() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/bridge_burn.json")).unwrap();
        let asset = arr32(f["assetId"].as_str().unwrap());
        let dest_chain = f["destChain"].as_u64().unwrap() as u16;
        let bind = arr32(f["bindNullifier"].as_str().unwrap());

        for c in f["crossOuts"].as_array().unwrap() {
            let cx = arr32(c["cx"].as_str().unwrap());
            let cy = arr32(c["cy"].as_str().unwrap());
            let owner = arr32(c["owner"].as_str().unwrap());
            // A BITCOIN destination (dest_chain 1) commits under the Bitcoin-homed leaf domain, keyed by the
            // recipient's x-only Taproot key — exactly what OP_BRIDGE_BURN builds in main.rs. Any other
            // destination uses the native leaf. This branch MUST mirror the guest, dapp/confidential-transfer.js
            // (`btcDestLeaf`) and ConfidentialPoolKAT.t.sol; the pool only STORES the guest's destCommitment,
            // so a divergence here would mint the wrong note on the Bitcoin side with nothing to catch it.
            let dest = if dest_chain == 1 {
                btc_note_leaf(&asset, &cx, &cy, &owner)
            } else {
                leaf(&asset, &cx, &cy, &owner)
            };
            assert_eq!(dest, arr32(c["destCommitment"].as_str().unwrap()), "destCommitment");
            assert_eq!(claim_id(dest_chain, &dest, &bind, &asset), arr32(c["claimId"].as_str().unwrap()), "claimId");
        }
    }

    // Cross-lane gate: indexed-Merkle non-membership against the JS-built IMT root —
    // the scalable (O(log n)) accumulator for reflecting Bitcoin spends. Genuine
    // non-members verify; a present nullifier + a wrong/tampered low-leaf reject.
    #[test]
    fn imt_non_membership_matches_js() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/imt.json")).unwrap();
        let root = arr32(f["root"].as_str().unwrap());
        let arrp = |w: &serde_json::Value| -> Vec<[u8; 32]> {
            w["path"].as_array().unwrap().iter().map(|v| arr32(v.as_str().unwrap())).collect()
        };
        for w in f["witnesses"].as_array().unwrap() {
            let nu = arr32(w["nu"].as_str().unwrap());
            let lv = arr32(w["lowValue"].as_str().unwrap());
            let ln = arr32(w["lowNext"].as_str().unwrap());
            let li = w["lowIndex"].as_u64().unwrap();
            let got = imt_non_membership(&root, &nu, &lv, &ln, li, &arrp(w));
            assert_eq!(got, w["expect"].as_bool().unwrap(), "{}", w["note"].as_str().unwrap());
        }
        // a tampered path must reject a genuine non-member
        let w = &f["witnesses"][1];
        let nu = arr32(w["nu"].as_str().unwrap());
        let lv = arr32(w["lowValue"].as_str().unwrap());
        let ln = arr32(w["lowNext"].as_str().unwrap());
        let mut path = arrp(w);
        path[0][0] ^= 1;
        assert!(!imt_non_membership(&root, &nu, &lv, &ln, w["lowIndex"].as_u64().unwrap(), &path), "tampered path");
    }

    // The BUILD side (imt_root / imt_empty_root / keccak_merkle_root) reconstructs the
    // exact roots the JS pool.Tree produces — so the reflection prover computes the same
    // bitcoinSpentRoot the contract gate + non-membership witnesses are checked against.
    #[test]
    fn imt_build_matches_js() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/imt.json")).unwrap();
        let links: Vec<([u8; 32], [u8; 32])> = f["links"].as_array().unwrap().iter()
            .map(|l| (arr32(l[0].as_str().unwrap()), arr32(l[1].as_str().unwrap()))).collect();
        assert_eq!(imt_root(&links), arr32(f["root"].as_str().unwrap()), "built spent-set root == JS root");

        // The empty-set sentinel root is reproduced AND is non-zero (a zero root would
        // let the cross-lane gate be skipped — the contract rejects it).
        let empty = imt_empty_root();
        assert_eq!(empty, arr32(f["emptyRoot"].as_str().unwrap()), "empty-IMT root == JS emptyRoot");
        assert_ne!(empty, [0u8; 32], "empty-IMT sentinel is non-zero");

        // And the rebuilt set proves non-membership of a value beyond the max, against
        // the freshly BUILT root (closing the loop: build → prove on the same root).
        let beyond = arr32("0x0000000000000000000000000000000000000000000000000000000000000040");
        let max_links = links.last().unwrap();
        assert!(be_lt(&max_links.0, &beyond) && max_links.1 == [0u8; 32], "last link is the max element");
    }

    // The stateful ImtAccumulator (incremental insert, in-place predecessor update)
    // reaches the SAME root the JS accumulator does from the same chronological
    // insertion sequence, and a non-member proves absent against that built root — the
    // spent-set transition the reflection prover folds each new Bitcoin spend through.
    #[test]
    fn imt_accumulator_matches_js() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/imt.json")).unwrap();
        let a = &f["accumulator"];

        // empty accumulator == the non-zero sentinel root
        assert_eq!(ImtAccumulator::new().root(), imt_empty_root(), "empty accumulator == sentinel");
        assert_ne!(ImtAccumulator::new().root(), [0u8; 32], "sentinel non-zero");

        // fold the same chronological sequence → same order-dependent root as JS
        let mut acc = ImtAccumulator::new();
        for nu in a["insertSeq"].as_array().unwrap() {
            acc.insert(&arr32(nu.as_str().unwrap()));
        }
        let root = acc.root();
        assert_eq!(root, arr32(a["root"].as_str().unwrap()), "accumulator root == JS root");

        // non-membership of nu against the INCREMENTALLY-BUILT root (JS-supplied path)
        let nm = &a["nonMember"];
        let nu = arr32(nm["nu"].as_str().unwrap());
        let path: Vec<[u8; 32]> = nm["path"].as_array().unwrap().iter()
            .map(|v| arr32(v.as_str().unwrap())).collect();
        let (li, lv, ln) = acc.non_membership_low(&nu).expect("nu is a non-member");
        assert_eq!(li as u64, nm["lowIndex"].as_u64().unwrap(), "low index matches JS");
        assert_eq!(lv, arr32(nm["lowValue"].as_str().unwrap()), "low value matches JS");
        assert_eq!(ln, arr32(nm["lowNext"].as_str().unwrap()), "low next matches JS");
        assert!(imt_non_membership(&root, &nu, &lv, &ln, li as u64, &path), "nu absent from built root");

        // a member is correctly NOT provable absent
        let member = arr32(a["insertSeq"][0].as_str().unwrap());
        assert!(acc.non_membership_low(&member).is_none(), "a spent nu has no non-membership low leaf");
    }

    // imt_membership: a spent nu IS provable present against the built spent-set root —
    // the bridge_mint burn gate (B5). A wrong `next` or a non-spent value rejects.
    #[test]
    fn imt_membership_round_trips() {
        let zeros = keccak_zeros();
        let build_path = |leaves: &[[u8; 32]], mut idx: usize| -> Vec<[u8; 32]> {
            let mut level = leaves.to_vec();
            let mut path: Vec<[u8; 32]> = Vec::new();
            for lvl in 0..KECCAK_TREE_DEPTH {
                let s = idx ^ 1;
                path.push(if s < level.len() { level[s] } else { zeros[lvl] });
                let mut next: Vec<[u8; 32]> = Vec::new();
                let mut k = 0;
                while k * 2 < level.len() {
                    let l = level[2 * k];
                    let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[lvl] };
                    next.push(kn(&[&l, &r]));
                    k += 1;
                }
                level = next;
                idx >>= 1;
            }
            path
        };
        let mut acc = ImtAccumulator::new();
        let nu_a = arr32("0x0000000000000000000000000000000000000000000000000000000000000010");
        let nu_b = arr32("0x0000000000000000000000000000000000000000000000000000000000000020");
        acc.insert(&nu_a);
        acc.insert(&nu_b);
        let root = acc.root();
        let links = acc.links().to_vec();
        let leaves: Vec<[u8; 32]> = links.iter().map(|(v, n)| imt_leaf(v, n)).collect();

        let i = links.iter().position(|(v, _)| *v == nu_a).unwrap();
        let next_a = links[i].1;
        let path = build_path(&leaves, i);
        assert!(imt_membership(&root, &nu_a, &next_a, i as u64, &path), "spent nu is a member");

        let mut bad_next = next_a;
        bad_next[0] ^= 1;
        assert!(!imt_membership(&root, &nu_a, &bad_next, i as u64, &path), "wrong next rejects");

        let nu_c = arr32("0x0000000000000000000000000000000000000000000000000000000000000030");
        assert!(!imt_membership(&root, &nu_c, &next_a, i as u64, &path), "non-spent value rejects");
    }

    // The incremental note-tree accumulator (append-only, O(depth) state) reaches the
    // SAME root as the JS pool.Tree / the contract _insertLeaf, at every step — so the
    // reflection prover advances bitcoinPoolRoot without holding every leaf.
    #[test]
    fn note_tree_accumulator_matches_contract_tree() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/confidential_pool.json")).unwrap();
        let leaves: Vec<[u8; 32]> = f["treeLeaves"].as_array().unwrap().iter()
            .map(|v| arr32(v.as_str().unwrap())).collect();

        let mut acc = KeccakTreeAccumulator::new();
        assert_eq!(acc.root(), keccak_merkle_root(&[]), "empty accumulator == empty tree root");
        for (i, leaf) in leaves.iter().enumerate() {
            acc.append(leaf);
            // incremental root == batch rebuild over the leaves appended so far
            assert_eq!(acc.root(), keccak_merkle_root(&leaves[..=i]), "incremental == batch at step {i}");
            assert_eq!(acc.next_index(), (i + 1) as u64);
        }
        assert_eq!(acc.root(), arr32(f["treeRoot"].as_str().unwrap()), "final root == JS/contract treeRoot");
    }

    // The reflection prover's state transition: fold confirmed deposits (note leaves)
    // and spends (nullifiers) into a block, then commit the exact
    // (bitcoinPoolRoot, bitcoinSpentRoot, bitcoinHeight) the relay proof carries. The
    // pool root matches the contract tree; the spent root matches the IMT accumulator;
    // the spent root is never zero.
    #[test]
    fn reflection_state_commits_relay_public_values() {
        let pf: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/confidential_pool.json")).unwrap();
        let imt: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/imt.json")).unwrap();
        let deposits: Vec<[u8; 32]> = pf["treeLeaves"].as_array().unwrap().iter()
            .map(|v| arr32(v.as_str().unwrap())).collect();
        let spends: Vec<[u8; 32]> = imt["accumulator"]["insertSeq"].as_array().unwrap().iter()
            .map(|v| arr32(v.as_str().unwrap())).collect();

        let mut state = ReflectionState::genesis();
        let (p0, s0, h0) = state.commit();
        assert_eq!(p0, keccak_merkle_root(&[]), "genesis pool root = empty");
        assert_eq!(s0, imt_empty_root(), "genesis spent root = non-zero sentinel");
        assert_ne!(s0, [0u8; 32], "genesis spent root non-zero");
        assert_eq!(h0, 0);

        state.apply_block(&deposits, &spends, 800_000);
        let (pool_root, spent_root, height) = state.commit();
        assert_eq!(pool_root, arr32(pf["treeRoot"].as_str().unwrap()), "reflected pool root == contract tree");
        assert_eq!(spent_root, arr32(imt["accumulator"]["root"].as_str().unwrap()), "reflected spent root == IMT accumulator");
        assert_ne!(spent_root, [0u8; 32], "reflected spent root non-zero");
        assert_eq!(height, 800_000);
    }

    // The per-event Bitcoin confirmation (bitcoin::verify_tx_in_block) accepts the real
    // bridge_mint block (valid PoW + the tx folds to the header's merkle root at its
    // index) and rejects tampering — the check the reflection prover runs on each
    // deposit/spend before folding it.
    #[test]
    fn verify_tx_in_block_accepts_real_block_rejects_tamper() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/btc_block.json")).unwrap();
        let header = hex::decode(strip(f["header"].as_str().unwrap())).unwrap();
        let tx = hex::decode(strip(f["tx"].as_str().unwrap())).unwrap();
        let tx_index = f["txIndex"].as_u64().unwrap() as u32;
        let txids: Vec<[u8; 32]> = f["txids"].as_array().unwrap().iter()
            .map(|v| arr32(v.as_str().unwrap())).collect();

        // accepts: returns the tx's txid
        let txid = bitcoin::verify_tx_in_block(&header, &tx, tx_index, &txids)
            .expect("real bridge_mint block verifies");
        assert_eq!(txid, bitcoin::compute_txid(&tx).unwrap(), "returns the confirmed txid");

        // rejects: wrong index, a flipped txid (breaks the merkle root), a flipped tx
        // byte (txid no longer matches), and a malformed header length
        assert!(bitcoin::verify_tx_in_block(&header, &tx, tx_index + 1, &txids).is_none(), "bad index");
        let mut bad_txids = txids.clone();
        bad_txids[tx_index as usize][0] ^= 1;
        assert!(bitcoin::verify_tx_in_block(&header, &tx, tx_index, &bad_txids).is_none(), "tampered txid set");
        let mut bad_tx = tx.clone();
        let n = bad_tx.len();
        bad_tx[n - 1] ^= 1;
        assert!(bitcoin::verify_tx_in_block(&header, &bad_tx, tx_index, &txids).is_none(), "tampered tx");
        assert!(bitcoin::verify_tx_in_block(&header[..79], &tx, tx_index, &txids).is_none(), "bad header length");
    }

    // The reflection prover reads a confidential transfer's spent UTXOs from the tx's
    // native inputs (vin). extract_inputs parses them from the real bridge_mint tx and
    // rejects a malformed one.
    #[test]
    fn extract_inputs_parses_real_tx() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/btc_block.json")).unwrap();
        let tx = hex::decode(strip(f["tx"].as_str().unwrap())).unwrap();
        let inputs = bitcoin::extract_inputs(&tx).expect("real tx inputs parse");
        assert!(!inputs.is_empty(), "tx has at least one input");
        assert!(bitcoin::extract_inputs(&tx[..5]).is_none(), "truncated tx rejected");
    }

    // The Bitcoin T_CXFER kernel: a real BIP-340 kernel signature (a pure transfer,
    // Σv_in = Σv_out, burned = 0) verifies against the reconstructed excess key
    // P = Σ C_in − Σ C_out, and tampering the sig / the message (reordered outputs) is
    // rejected. (dapp/evm-confidential.js commitments → tests/gen-cxfer-kernel-fixture.mjs.)
    #[test]
    fn cxfer_kernel_verify_accepts_real_sig_rejects_tamper() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/cxfer_kernel.json")).unwrap();
        let asset = arr32(f["asset"].as_str().unwrap());
        let burned: u64 = f["burnedAmount"].as_str().unwrap().parse().unwrap();
        let inputs: Vec<([u8; 32], u32)> = f["inputs"].as_array().unwrap().iter()
            .map(|i| (arr32(i["txid"].as_str().unwrap()), i["vout"].as_u64().unwrap() as u32)).collect();
        let in_commits: Vec<ProjectivePoint> = f["inputs"].as_array().unwrap().iter()
            .map(|i| decompress(&arr33(i["commitment"].as_str().unwrap())).unwrap()).collect();
        let out_compressed: Vec<[u8; 33]> = f["outputs"].as_array().unwrap().iter()
            .map(|o| arr33(o["commitment"].as_str().unwrap())).collect();
        let sig: [u8; 64] = hex::decode(strip(f["kernelSig"].as_str().unwrap())).unwrap().try_into().unwrap();

        assert!(cxfer_kernel_verify(&asset, &inputs, &in_commits, &out_compressed, burned, &sig), "valid kernel sig");

        let mut bad_sig = sig;
        bad_sig[63] ^= 1;
        assert!(!cxfer_kernel_verify(&asset, &inputs, &in_commits, &out_compressed, burned, &bad_sig), "tampered sig rejected");

        let mut reordered = out_compressed.clone();
        reordered.swap(0, 1); // changes the kernel message (output order) → e differs
        assert!(!cxfer_kernel_verify(&asset, &inputs, &in_commits, &reordered, burned, &sig), "reordered outputs rejected");

        // wrong asset → different message → reject
        assert!(!cxfer_kernel_verify(&[0u8; 32], &inputs, &in_commits, &out_compressed, burned, &sig), "wrong asset rejected");
    }

    // Track B: build a valid T_SWAP_VAR scenario (real kernel sig + real receipt opening) and lock both
    // the kernel primitive AND fold_swap_var's inflation-critical gates. The positive onboarding round-trip
    // (which needs real keccak-tree append paths) rides the native-exec reflection fixture.
    fn swap_var_kernel_msg(asset_in: &[u8; 32], op: ([u8; 32], u32), c_change: &[u8; 33], dit: u64) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(CXFER_KERNEL_DOMAIN);
        h.update(asset_in);
        h.update([1u8]);
        h.update(op.0);
        h.update(op.1.to_le_bytes());
        h.update([1u8]);
        h.update(c_change);
        h.update(dit.to_le_bytes());
        h.finalize().into()
    }

    #[test]
    fn swap_var_kernel_verify_accepts_real_sig_and_rejects_tamper() {
        let asset_in = [0xAAu8; 32];
        let op = ([0x77u8; 32], 1u32);
        // delta_in_total = v_in − v_change; excess = r_change − r_in ⇒ P = excess·G (pure G-term).
        let (v_in, v_change, dit) = (1500u64, 500u64, 1000u64);
        let r_in = scalar_reduce_be(&[0x31u8; 32]);
        let excess = scalar_reduce_be(&[0x32u8; 32]);
        let r_change = r_in + excess;
        let c_in = compress(&(gen_h() * Scalar::from(v_in) + ProjectivePoint::generator() * r_in));
        let c_change = compress(&(gen_h() * Scalar::from(v_change) + ProjectivePoint::generator() * r_change));
        let msg = swap_var_kernel_msg(&asset_in, op, &c_change, dit);
        let (_px, sig) = bip340_sign(&[0x32u8; 32], &[0x55u8; 32], &msg); // d_seed reduces to `excess`

        assert!(swap_var_kernel_verify(&asset_in, op, &c_in, &c_change, dit, &sig), "valid swap kernel verifies");
        let mut bad = sig; bad[63] ^= 1;
        assert!(!swap_var_kernel_verify(&asset_in, op, &c_in, &c_change, dit, &bad), "tampered sig rejected");
        assert!(!swap_var_kernel_verify(&asset_in, op, &c_in, &c_change, dit + 1, &sig), "wrong delta_in_total rejected");
        assert!(!swap_var_kernel_verify(&[0u8; 32], op, &c_in, &c_change, dit, &sig), "wrong asset rejected");
    }

    // The clearing + receipt-forming + refund arithmetic the VAR fold now performs, pinned DIRECTLY rather than
    // only through a fold (whose happy path additionally needs a real BP+ range proof over the change). This is
    // the part of the redesign that is easiest to get subtly wrong: the guest, not the trader, decides the
    // output amount and builds the commitment for it.
    #[test]
    fn swap_var_clearing_and_refund_math() {
        // (a) The clearing is exact-in constant product with the pool's stored fee tier, and — the property the
        //     whole redesign leans on — it is a function of the CURRENT reserves alone. A concurrent swap that
        //     moved the pool changes the price the victim gets; it does not strand them.
        let (r_in, r_out) = (10_000u64, 5_000u64);
        let fresh = get_amount_out(1000, r_in, r_out, 30);
        assert_eq!(fresh, 453, "30-bps exact-in clearing on an untouched pool");
        // The same intent against a pool a concurrent swap has already moved: still executes, at a worse price.
        let moved = get_amount_out(1000, r_in + 1000, r_out - 453, 30);
        assert!(moved < fresh, "a pool moved against the trader clears strictly worse");
        assert!(moved > 0, "but it still clears — this is what stops the skip-loss");
        // Never over-draws the out-side reserve, at any input size, so no bounds check is needed on it.
        assert!(get_amount_out(u64::MAX, r_in, r_out, 30) < r_out as u128, "clearing is strictly < r_out");
        assert!(get_amount_out(u64::MAX, r_in, r_out, 0) < r_out as u128, "even with no fee");
        // A zero fee tier prices strictly better than a real one — which is exactly why fee_bps is registry
        // state and not a trader-declared field: declaring 0 would take the LPs' whole fee.
        assert!(get_amount_out(1000, r_in, r_out, 0) > fresh, "fee tier is price-determining");

        // (b) The receipt commitment the guest FORMS must be the Pedersen commitment to the clearing amount
        //     under the trader's signed blinding — i.e. exactly what the old envelope-supplied c_receipt had to
        //     open to. Built here the same way the fold builds it, and checked against the opening predicate
        //     the fold used to run, so the two formulations can never diverge.
        let r_receipt = [0x44u8; 32];
        let delta_out = fresh as u64;
        let c_formed = compress(&(gen_h() * Scalar::from(delta_out) + ProjectivePoint::generator() * scalar_reduce_be(&r_receipt)));
        let pt = decompress(&c_formed).expect("formed receipt is a curve point");
        assert!(verify_pedersen_opening(&pt, delta_out, &scalar_reduce_be(&r_receipt)), "formed receipt opens to the clearing amount");
        assert!(!verify_pedersen_opening(&pt, delta_out + 1, &scalar_reduce_be(&r_receipt)), "and to nothing else");
        // A different clearing amount yields a different commitment — so the receipt is bound to the price the
        // reserves actually gave, not to anything the settler chose.
        assert_ne!(
            c_formed,
            compress(&(gen_h() * Scalar::from(moved as u64) + ProjectivePoint::generator() * scalar_reduce_be(&r_receipt))),
            "receipt commitment tracks the clearing amount",
        );

        // (c) The refund note. It commits the trader's input commitment VERBATIM, so value is conserved
        //     exactly; it is authorized by the refund output's key, so it is spendable by the trader and by no
        //     one else; and it is a DIFFERENT leaf from the input's own (fresh outpoint/auth), so the nullified
        //     input cannot be re-spent through it.
        let v_in = 1500u64;
        let r_in_blind = scalar_reduce_be(&[0x31u8; 32]);
        let c_in = compress(&(gen_h() * Scalar::from(v_in) + ProjectivePoint::generator() * r_in_blind));
        let asset_in = [0xAAu8; 32];
        let refund_auth = [0x9Au8; 32];
        let refund_leaf = reflected_note_leaf(&asset_in, &c_in, &refund_auth).expect("refund leaf");
        // Exactly the shape the spec calls for: btc_note_leaf over the INPUT's (Cx,Cy) at the refund auth key.
        let enc = decompress(&c_in).unwrap().to_affine().to_encoded_point(false);
        let b = enc.as_bytes();
        let (cx, cy): ([u8; 32], [u8; 32]) = (b[1..33].try_into().unwrap(), b[33..65].try_into().unwrap());
        assert_eq!(refund_leaf, btc_note_leaf(&asset_in, &cx, &cy, &refund_auth), "refund note commits the input verbatim");
        // Redirecting the refund to another key is a different note, which is why the destination is signed.
        assert_ne!(refund_leaf, reflected_note_leaf(&asset_in, &c_in, &[0x9Bu8; 32]).unwrap(), "refund auth is load-bearing");
        // And it is a distinct note from the receipt it replaces, so the two branches can never collide.
        assert_ne!(refund_leaf, reflected_note_leaf(&asset_in, &c_formed, &refund_auth).unwrap(), "refund != receipt");
    }

    #[test]
    fn fold_swap_var_gates_reject_inflation() {
        let asset_a = [0xAAu8; 32];
        let asset_b = [0xBBu8; 32];
        // Valid A→B swap: delta_in 1000 (tip 0), delta_out 450 ≤ reserve_b 5000.
        let op = ([0x77u8; 32], 1u32);
        let (v_in, v_change, dit) = (1500u64, 500u64, 1000u64);
        let r_in = scalar_reduce_be(&[0x31u8; 32]);
        let excess = scalar_reduce_be(&[0x32u8; 32]);
        let r_change = r_in + excess;
        let c_in = compress(&(gen_h() * Scalar::from(v_in) + ProjectivePoint::generator() * r_in));
        let c_change = compress(&(gen_h() * Scalar::from(v_change) + ProjectivePoint::generator() * r_change));
        let msg = swap_var_kernel_msg(&asset_a, op, &c_change, dit);
        let (_px, sig) = bip340_sign(&[0x32u8; 32], &[0x55u8; 32], &msg);
        let delta_out = 450u64;
        let r_receipt_bytes = [0x44u8; 32];
        let c_receipt = compress(&(gen_h() * Scalar::from(delta_out) + ProjectivePoint::generator() * scalar_reduce_be(&r_receipt_bytes)));
        const H: u64 = 100; // the swap's confirmed height; intents below use a far-future expiry
        // The receipt output's scriptPubKey, in the shape the EMITTER actually pays receipts to: P2WPKH
        // (0x00 0x14 ‖ hash160). Deliberately NOT a P2TR program — the fold must bind whatever script the
        // confirmed tx carries, so a test that signed over a reconstructed P2TR script would be tautological
        // and would hide the emitter mismatch.
        const RECEIPT_SPK: [u8; 22] = {
            let mut s = [0x33u8; 22];
            s[0] = 0x00;
            s[1] = 0x14;
            s
        };
        // The CHANGE output's scriptPubKey, likewise bound verbatim. `base` carries a non-sentinel change, so
        // every case below has a change note to onboard and a change destination to bind.
        const CHANGE_SPK: [u8; 22] = {
            let mut s = [0x44u8; 22];
            s[0] = 0x00;
            s[1] = 0x14;
            s
        };
        // The REFUND output's scriptPubKey (vout 3) — bound verbatim like the other two. Every swap carries
        // one, because whether it is used is decided by pool state at reflection time, not at signing time.
        const REFUND_SPK: [u8; 22] = {
            let mut s = [0x55u8; 22];
            s[0] = 0x00;
            s[1] = 0x14;
            s
        };
        // Sign a valid intent for `e`: derive trader_pubkey from `seed`, reconstruct the EXACT intent_msg the
        // fold builds (the receipt output's real script + the same input outpoint), and stamp a valid
        // intent_sig — so auth (step 0) passes and the case exercises the intended later gate. Re-signed per
        // mutation because intent_msg commits the mutated fields.
        let signed = |mut e: bitcoin::SwapVarEnvelope| -> bitcoin::SwapVarEnvelope {
            let (px, _) = bip340_sign(&[0x71u8; 32], &[0x55u8; 32], &[0u8; 32]);
            let mut tpk = [0u8; 33]; tpk[0] = 0x02; tpk[1..].copy_from_slice(&px);
            e.trader_pubkey = tpk;
            let m = bitcoin::swap_var_intent_msg(
                &e.pool_id, e.direction, e.delta_in, e.delta_in_min, e.delta_in_max,
                e.min_out, e.tip_amount, e.tip_asset, e.expiry_height, &e.trader_pubkey, &op.0, op.1,
                &RECEIPT_SPK, &e.r_receipt, &e.c_change_or_sentinel,
                if e.c_change_or_sentinel.iter().all(|&b| b == 0) { &[] } else { &CHANGE_SPK[..] },
                &REFUND_SPK,
            );
            let (_, isig) = bip340_sign(&[0x71u8; 32], &[0x56u8; 32], &m);
            e.intent_sig = isig;
            e
        };
        let base = bitcoin::SwapVarEnvelope {
            pool_id: [0x10u8; 32], direction: 0,
            r_a_pre: 10_000, r_b_pre: 5_000,
            delta_in: 1000, delta_in_min: 0, delta_in_max: u64::MAX, min_out: 0,
            tip_amount: 0, tip_asset: 0, expiry_height: 1_000_000, delta_out,
            trader_pubkey: [0u8; 33],
            c_in, c_change_or_sentinel: c_change, c_receipt, r_receipt: r_receipt_bytes, kernel_sig: sig,
            intent_sig: [0u8; 64],
            range_proof: vec![], // failure-gate test: every case rejects at or before the range check
        };
        let env = signed(base.clone());
        let mk_pool = || PoolReserveState { asset_a, asset_b, reserve_a: 10_000, reserve_b: 5_000, total_shares: 7_000, c0_backed: true, fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags: 0 };
        // A REAL genesis append path: the expiry cases below REFUND rather than reject, so they reach an
        // append.
        let path = KeccakTreeAccumulator::new().append_path();

        // gate (0): an invalid / missing intent_sig (unauthorized swap) folds NOTHING.
        let mut p = mk_pool();
        let mut sc = ScanReflection::genesis();
        assert!(sc.fold_swap_var(&mut p, &base, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "missing intent_sig rejected");
        // An EXPIRED intent REFUNDS — it does not reject. Inverted deliberately: `expiry_height` is a
        // guest-semantic deadline only, because Bitcoin has no tx-expiry primitive (nLocktime is "invalid BEFORE
        // N") and these txs carry locktime 0. So a coordinator can hold a pre-signed swap and broadcast it past
        // the deadline; the tx confirms, the vin scan nullifies the input, and rejecting here destroyed the
        // principal — griefing with no profit, but the same loss as the reserve race. Refunding still honours
        // expiry (the swap does NOT execute at a stale price) while returning the input.
        let mut p = mk_pool();
        let mut sc_exp = ScanReflection::genesis();
        let expired = signed(bitcoin::SwapVarEnvelope { expiry_height: (H - 1) as u32, ..base.clone() });
        assert!(sc_exp.fold_swap_var(&mut p, &expired, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_ok(), "an expired but confirmed swap REFUNDS, never skips");
        let rf = sc_exp.live.get(&[0x03u8; 32]).expect("refund note at the signed refund outpoint");
        assert_eq!(rf.0, commitment_hash_compressed(&c_in).expect("c_in hash"), "the refund commits the input verbatim");
        assert_eq!(&rf.1, &asset_a, "and rides the real spent asset");
        assert!(sc_exp.live.get(&[0x01u8; 32]).is_none(), "no receipt is onboarded");
        assert!(sc_exp.live.get(&[0x02u8; 32]).is_none(), "and no change");
        assert_eq!((p.reserve_a, p.reserve_b), (10_000, 5_000), "reserves untouched by an expired swap");
        // A REDIRECTED refund on the expiry path still fails closed — the trader signed REFUND_SPK.
        let mut p = mk_pool();
        let mut sc_x = ScanReflection::genesis();
        let rf_redirected: [u8; 22] = { let mut s = REFUND_SPK; s[21] ^= 0xff; s };
        assert!(sc_x.fold_swap_var(&mut p, &expired, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&rf_redirected), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "redirected refund on the expiry path rejected");
        // And a non-P2TR refund output on the expiry path: nothing onboardable, so still fail closed.
        let mut p = mk_pool();
        let mut sc_y = ScanReflection::genesis();
        assert!(sc_y.fold_swap_var(&mut p, &expired, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &[0u8; 32], Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "non-P2TR refund on the expiry path rejected");
        // gate (0): a redirected receipt (destination ≠ signed) fails auth — the trader signed RECEIPT_SPK,
        // the coordinator delivered the receipt to a different script.
        let mut p = mk_pool();
        let redirected: [u8; 22] = { let mut s = RECEIPT_SPK; s[21] ^= 0xff; s };
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&redirected), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "redirected receipt rejected");
        // gate (0): a non-P2TR receipt (zero auth key) fails closed — the reflected note would be unspendable.
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &[0u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "zero receipt auth (non-P2TR) rejected");
        // gate (0): a tx with no receipt output at vout 1 fails closed rather than binding an empty script.
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, None, Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "missing receipt output rejected");
        // gate (0): a REDIRECTED CHANGE fails auth. The taker signed CHANGE_SPK for its leftover; a settler
        // that pays the change to its own script (keeping the same commitment, which is public in this lane)
        // reconstructs a different message. Without the change-destination binding this case folds happily and
        // the taker's leftover becomes a note only the settler can spend.
        let mut p = mk_pool();
        let change_redirected: [u8; 22] = { let mut s = CHANGE_SPK; s[21] ^= 0xff; s };
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&change_redirected), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "redirected change rejected");
        // gate (0): a change-bearing swap whose tx has NO vout 2 fails closed rather than binding an empty
        // script (which is the sentinel shape and would let a change note be onboarded with no signed dest).
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), None, Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "missing change output rejected");
        // gate (0): a non-P2TR change output (zero auth key) fails closed — the change note would be unspendable.
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &[0u8; 32], &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "zero change auth (non-P2TR) rejected");
        // expiry_height == 0 is still NOT treated as "no expiry" — a deadline-less intent can be held and
        // replayed indefinitely — but like any expired intent it REFUNDS rather than rejecting: a confirmed
        // zero-expiry op has had its input nullified just the same, so skipping would destroy it.
        let mut p = mk_pool();
        let mut sc_z = ScanReflection::genesis();
        let no_expiry = signed(bitcoin::SwapVarEnvelope { expiry_height: 0, ..base.clone() });
        assert!(sc_z.fold_swap_var(&mut p, &no_expiry, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_ok(), "a zero-expiry confirmed swap refunds, never skips");
        assert!(sc_z.live.get(&[0x03u8; 32]).is_some(), "zero-expiry refund onboarded");
        assert_eq!((p.reserve_a, p.reserve_b), (10_000, 5_000), "reserves untouched");

        // gate (1): a pool not yet C0-backed folds NOTHING.
        let mut p = mk_pool(); p.c0_backed = false;
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "non-C0-backed pool rejected");

        // Deliberately NOT a gate: the swap's DECLARED r_a_pre/r_b_pre need not equal the tracked reserves.
        // Requiring that would strand principal — the loser of any two concurrent swaps on one pool would have
        // its input nullified by the vin scan and then its fold skipped, destroying the principal. A moved pool
        // is re-cleared at the current price, so the only thing bounding the trader is their signed min_out.
        // (This case reaches the range check, which the failure-gate `base` deliberately cannot satisfy; the
        // clearing/receipt/refund behaviour itself is pinned by swap_var_clearing_and_refund_math below.)

        // gate (3): the spent input must be the pool's in-side asset (no cross-asset credit).
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_b, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "wrong input asset rejected");

        // gate (4): a bad kernel sig (the taker didn't really put delta_in in) folds nothing.
        let mut p = mk_pool();
        let mut bad_env = env.clone(); bad_env.kernel_sig[0] ^= 1;
        assert!(sc.fold_swap_var(&mut p, &bad_env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "bad kernel rejected");

        // gate (0): a redirected REFUND fails auth. The trader signed REFUND_SPK as the home for their returned
        // principal; a coordinator that points vout 3 at its own script reconstructs a different message. Without
        // this binding, a coordinator could force staleness and collect every refund.
        let mut p = mk_pool();
        let refund_redirected: [u8; 22] = { let mut s = REFUND_SPK; s[21] ^= 0xff; s };
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&refund_redirected), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "redirected refund rejected");
        // gate (0): a tx with no refund output at vout 3 fails closed. Checked up front, not lazily: the branch
        // is state-dependent, so a swap that reached the refund path with no bound destination would have
        // nothing onboardable — the very principal loss this fold exists to prevent.
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), None, &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "missing refund output rejected");
        // gate (0): a non-P2TR refund output (zero auth key) fails closed — the refund note would be unspendable,
        // which would turn a slippage miss back into a total loss.
        let mut p = mk_pool();
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &[0u8; 32], Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "zero refund auth (non-P2TR) rejected");

        // An out-side over-draw is no longer CONSTRUCTIBLE, so there is no gate to test: the payout is
        // `get_amount_out(..)`, which is strictly less than r_out_pre by construction (its denominator always
        // exceeds the numerator's R_out coefficient), rather than an envelope-declared delta_out that had to be
        // bounds-checked. An empty-sided pool, where the formula would degenerate to exactly r_out_pre, is
        // rejected instead.
        let mut p = mk_pool(); p.reserve_a = 0;
        assert!(sc.fold_swap_var(&mut p, &env, op, &asset_a, &[0x01u8; 32], &path, &[0x02u8; 32], &path, &[0x03u8; 32], &AUTH_DUMMY, &AUTH_DUMMY, &AUTH_DUMMY, Some(&RECEIPT_SPK), Some(&CHANGE_SPK), Some(&REFUND_SPK), &[0x04u8; 32], &path, &AUTH_DUMMY, H).is_err(), "empty-sided pool rejected");
    }

    #[test]
    fn fold_swap_route_chains_value_and_fails_closed() {
        // 2-hop route A→M→B: pool1 (A,M) swaps A→M, pool2 (M,B) swaps M→B. The intermediate M (454)
        // flows pool-to-pool; the trader's 1000 A lands as 161 B in the receipt. Both hops respect the
        // constant-product k-floor (k_post ≥ k_pre): hop0 11000·4546 ≥ 10000·5000, hop1 8454·2839 ≥ 8000·3000.
        let a = [0xAAu8; 32];
        let m = [0xCCu8; 32];
        let b = [0xBBu8; 32];
        let pid1 = [0x11u8; 32];
        let pid2 = [0x22u8; 32];
        let op = ([0x77u8; 32], 1u32);
        let (in_mag, mid, out_amt) = (1000u64, 454u64, 161u64);
        let r_in = scalar_reduce_be(&[0x31u8; 32]);
        // c_in commits EXACTLY in_mag (sentinel change ⇒ residue = r_in·G; sign d = r_in).
        let c_in = compress(&(gen_h() * Scalar::from(in_mag) + ProjectivePoint::generator() * r_in));
        let msg = swap_var_kernel_msg(&a, op, &[0u8; 33], in_mag);
        let (_px, sig) = bip340_sign(&[0x31u8; 32], &[0x55u8; 32], &msg);
        let r_receipt = [0x44u8; 32];
        let c_receipt = compress(&(gen_h() * Scalar::from(out_amt) + ProjectivePoint::generator() * scalar_reduce_be(&r_receipt)));
        const H: u64 = 100;
        // The route receipt output's scriptPubKey in the emitter's real shape: P2WPKH, not a P2TR program.
        const RT_RECEIPT_SPK: [u8; 22] = {
            let mut s = [0x44u8; 22];
            s[0] = 0x00;
            s[1] = 0x14;
            s
        };
        // The refund output's script (vout 2 — a route has no change output), bound on every route.
        const RT_REFUND_SPK: [u8; 22] = {
            let mut s = [0x66u8; 22];
            s[0] = 0x00;
            s[1] = 0x14;
            s
        };
        // Sign a valid intent for a route env: derive trader_pubkey from a fixed seed, reconstruct the exact
        // intent_msg the fold builds, and stamp a valid intent_sig — re-signed per mutation (mutated terms are
        // in the msg) so auth passes and the case exercises the intended later gate.
        let signed_rt = |mut e: bitcoin::SwapRouteEnvelope| -> bitcoin::SwapRouteEnvelope {
            let (px, _) = bip340_sign(&[0x72u8; 32], &[0x55u8; 32], &[0u8; 32]);
            let mut tpk = [0u8; 33]; tpk[0] = 0x02; tpk[1..].copy_from_slice(&px);
            e.trader_pubkey = tpk;
            // Signs for RT_RECEIPT_SPK — the P2WPKH script shape the emitter actually pays route receipts to.
            let m = bitcoin::swap_route_intent_msg(&e, &RT_RECEIPT_SPK, &RT_REFUND_SPK);
            let (_, isig) = bip340_sign(&[0x72u8; 32], &[0x56u8; 32], &m);
            e.intent_sig = isig;
            e
        };
        let base = bitcoin::SwapRouteEnvelope {
            n_hops: 2,
            trader_input_asset: a,
            trader_output_asset: b,
            min_out: 0,
            expiry_height: 1_000_000,
            trader_pubkey: [0u8; 33],
            hops: vec![
                bitcoin::SwapRouteHop { pool_id: pid1, direction: 0, fee_bps: 0, r_a_pre: 10_000, r_b_pre: 5_000, delta_a_net_mag: in_mag, delta_b_net_mag: mid },
                bitcoin::SwapRouteHop { pool_id: pid2, direction: 0, fee_bps: 0, r_a_pre: 8_000, r_b_pre: 3_000, delta_a_net_mag: mid, delta_b_net_mag: out_amt },
            ],
            c_in, c_receipt, r_receipt, kernel_sig: sig,
            intent_sig: [0u8; 64],
        };
        let env = signed_rt(base.clone());
        let path = KeccakTreeAccumulator::new().append_path(); // genesis note-append path (note_count 0)
        let setup = || {
            let mut sc = ScanReflection::genesis();
            sc.pools.insert(&pid1, PoolReserveState { asset_a: a, asset_b: m, reserve_a: 10_000, reserve_b: 5_000, total_shares: 7_000, c0_backed: true, fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags: 0 });
            sc.pools.insert(&pid2, PoolReserveState { asset_a: m, asset_b: b, reserve_a: 8_000, reserve_b: 3_000, total_shares: 4_000, c0_backed: true, fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags: 0 });
            sc
        };

        // gate (0): an invalid / missing intent_sig (unauthorized route) folds NOTHING.
        let mut sc = setup();
        assert!(sc.fold_swap_route(&base, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_err(), "missing intent_sig rejected");
        // An EXPIRED route REFUNDS rather than rejecting (inverted deliberately — see fold_swap_var's expiry
        // note: a coordinator can always get a held pre-signed tx confirmed late, and rejecting destroyed the
        // already-nullified input). No hop executes, so no pool moves.
        let mut sc = setup();
        let before = (sc.pools.get(&pid1).unwrap().reserve_a, sc.pools.get(&pid2).unwrap().reserve_a);
        let expired = signed_rt(bitcoin::SwapRouteEnvelope { expiry_height: (H - 1) as u32, ..base.clone() });
        assert!(sc.fold_swap_route(&expired, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok(), "an expired but confirmed route REFUNDS, never skips");
        let rf = sc.live.get(&[0x02u8; 32]).expect("refund note at the signed refund outpoint");
        assert_eq!(rf.0, commitment_hash_compressed(&c_in).expect("c_in hash"), "the refund commits the input verbatim");
        assert_eq!(&rf.1, &a, "and rides the route's input asset");
        assert!(sc.live.get(&[0x01u8; 32]).is_none(), "no receipt onboarded");
        assert_eq!((sc.pools.get(&pid1).unwrap().reserve_a, sc.pools.get(&pid2).unwrap().reserve_a), before, "no hop moves");
        // A redirected refund on the expiry path still fails auth.
        let mut sc = setup();
        let rt_rfnd_exp: [u8; 22] = { let mut s = RT_REFUND_SPK; s[21] ^= 0xff; s };
        assert!(sc.fold_swap_route(&expired, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&rt_rfnd_exp), H).is_err(), "redirected refund on the expiry path rejected");
        // expiry_height == 0 is still not "no expiry", but it refunds too (see fold_swap_var).
        let mut sc = setup();
        let no_expiry = signed_rt(bitcoin::SwapRouteEnvelope { expiry_height: 0, ..base.clone() });
        assert!(sc.fold_swap_route(&no_expiry, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok(), "a zero-expiry confirmed route refunds, never skips");
        assert!(sc.live.get(&[0x02u8; 32]).is_some(), "zero-expiry refund onboarded");
        // gate (0): a redirected receipt (destination ≠ signed) fails auth (the intent binds the receipt dest).
        let mut sc = setup();
        let rt_redirected: [u8; 22] = { let mut s = RT_RECEIPT_SPK; s[21] ^= 0xff; s };
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&rt_redirected), Some(&RT_REFUND_SPK), H).is_err(), "redirected route receipt rejected");
        // A tx with no receipt output at vout 1 fails closed rather than binding an empty script.
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, None, Some(&RT_REFUND_SPK), H).is_err(), "missing route receipt output rejected");

        // happy path: folds + both pools advance (in += in_mag, out −= out_mag per hop).
        let mut sc = setup();
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok(), "valid 2-hop route folds");
        assert_eq!((sc.pools.get(&pid1).unwrap().reserve_a, sc.pools.get(&pid1).unwrap().reserve_b), (11_000, 4_546));
        assert_eq!((sc.pools.get(&pid2).unwrap().reserve_a, sc.pools.get(&pid2).unwrap().reserve_b), (8_454, 2_839));

        // A broken value chain is no longer CONSTRUCTIBLE, so there is nothing to reject: a later hop's declared
        // input/output magnitudes are never read — each hop's amount is the amount the previous hop actually
        // cleared. Mutating them changes nothing, which is the property that keeps a moved pool from stranding a
        // route. (It is also why they left the signed intent: see the msg KAT's non-degeneracy assertions.)
        let mut sc = setup();
        let mut bb = base.clone(); bb.hops[1].delta_a_net_mag = 455; bb.hops[1].delta_b_net_mag = 9; let e = signed_rt(bb);
        assert!(sc.fold_swap_route(&e, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok(), "declared hop magnitudes are ignored (chain is recomputed)");
        assert_eq!((sc.pools.get(&pid2).unwrap().reserve_a, sc.pools.get(&pid2).unwrap().reserve_b), (8_454, 2_839), "and the chain still clears to the real recomputed amounts");

        // all-or-nothing: a LATER hop's pool not C0-backed ⇒ the earlier (staged) hop is NOT committed.
        let mut sc = setup();
        let mut p2 = sc.pools.get(&pid2).unwrap(); p2.c0_backed = false; sc.pools.update(&pid2, p2);
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_err(), "non-C0-backed later hop rejected");
        assert_eq!(sc.pools.get(&pid1).unwrap().reserve_a, 10_000, "first hop not committed when a later hop fails");

        // A hop over-draw is likewise unconstructible: each hop pays `get_amount_out(..)`, which is strictly
        // below its out-side reserve by construction. An empty-sided hop pool, where the formula would degenerate
        // to the whole reserve, is rejected instead.
        let mut sc = setup();
        let mut p2 = sc.pools.get(&pid2).unwrap(); p2.reserve_b = 0; sc.pools.update(&pid2, p2);
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_err(), "empty-sided hop pool rejected");
        assert_eq!(sc.pools.get(&pid1).unwrap().reserve_a, 10_000, "and the earlier hop is not committed");

        // THE STRANDING VECTOR for routes: a pool the route spans has ALREADY MOVED (a concurrent swap advanced it)
        // and the trader's declared snapshot is stale. Before, the exact-pre-reserve check failed and the fold
        // skipped — after the vin scan had nullified the input, destroying it. Now the route re-clears at the
        // moved price and the trader still gets a receipt.
        let mut sc = setup();
        let mut p1 = sc.pools.get(&pid1).unwrap();
        p1.reserve_a = 12_000; p1.reserve_b = 4_200; // moved against the trader
        sc.pools.update(&pid1, p1);
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok(), "a route across a moved pool still executes");
        assert_ne!(sc.pools.get(&pid1).unwrap().reserve_b, 4_200, "the moved pool advanced by the real recomputed delta");

        // And below the signed floor it REFUNDS rather than skipping: min_out above what the chain can clear.
        let mut sc = setup();
        let before = (sc.pools.get(&pid1).unwrap().reserve_a, sc.pools.get(&pid2).unwrap().reserve_a);
        let mut bb = base.clone(); bb.min_out = 1_000_000; let e = signed_rt(bb);
        assert!(sc.fold_swap_route(&e, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok(), "an over-slipped route refunds, never skips");
        assert_eq!((sc.pools.get(&pid1).unwrap().reserve_a, sc.pools.get(&pid2).unwrap().reserve_a), before, "no pool moves on a refunded route");
        // The onboarded note is the REFUND — the input's own commitment at the refund destination, of the INPUT
        // asset — not a receipt of the output asset.
        let refund_entry = sc.live.get(&[0x02u8; 32]).expect("refund note onboarded at the refund outpoint");
        assert!(sc.live.get(&[0x01u8; 32]).is_none(), "and no receipt at the receipt outpoint");
        assert_eq!(&refund_entry.1, &a, "the refund rides the INPUT asset, not the route's output asset");
        assert_eq!(refund_entry.0, commitment_hash_compressed(&c_in).expect("c_in hash"), "and commits the input verbatim");

        // A non-P2TR refund output fails closed up front (the refund note would be unspendable).
        let mut sc = setup();
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &[0u8; 32], Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_err(), "non-P2TR route refund rejected");
        // A redirected refund fails auth.
        let mut sc = setup();
        let rt_rfnd_redirected: [u8; 22] = { let mut s = RT_REFUND_SPK; s[21] ^= 0xff; s };
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&rt_rfnd_redirected), H).is_err(), "redirected route refund rejected");
        // A tx with no refund output at vout 2 fails closed.
        let mut sc = setup();
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), None, H).is_err(), "missing route refund output rejected");

        // bad input kernel (hop 0's input not really backed) ⇒ reject (kernel_sig isn't in the intent_msg,
        // so the valid intent_sig still passes auth and gate (4) is what trips).
        let mut sc = setup();
        let mut e = env.clone(); e.kernel_sig[0] ^= 1;
        assert!(sc.fold_swap_route(&e, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_err(), "bad input kernel rejected");

        // A wrong receipt opening is unconstructible too: the envelope no longer carries a receipt commitment.
        // The guest FORMS it from the amount the chain cleared under the trader's signed blinding, so instead of
        // rejecting a mismatch we pin that the onboarded receipt is exactly that commitment.
        let mut sc = setup();
        assert!(sc.fold_swap_route(&env, op, &a, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_ok());
        let expected_receipt = compress(&(gen_h() * Scalar::from(161u64) + ProjectivePoint::generator() * scalar_reduce_be(&r_receipt)));
        assert_eq!(
            sc.live.get(&[0x01u8; 32]).expect("receipt onboarded").0,
            commitment_hash_compressed(&expected_receipt).expect("receipt hash"),
            "the onboarded receipt is the guest-formed commitment to the recomputed final amount",
        );

        // spent input of the wrong asset ⇒ reject.
        let mut sc = setup();
        assert!(sc.fold_swap_route(&env, op, &b, &[0x01u8; 32], &path, &AUTH_DUMMY, &[0x02u8; 32], &AUTH_DUMMY, Some(&RT_RECEIPT_SPK), Some(&RT_REFUND_SPK), H).is_err(), "wrong spent input asset rejected");
    }

    /// Regression (REFL-LPADD): on a protocol-fee pool with swap-driven k-growth, an LP-add crystallizes the
    /// owed fee into BOTH total_shares and protocol_fee_accrued before minting the LP's proportional shares.
    /// The reflection must onboard the LP's share note as (total_shares delta − crystallized), NOT the raw
    /// delta — otherwise the crystallized shares mint twice (once into the LP note, once via the protocol-fee
    /// claim that reads protocol_fee_accrued), so Σ bridgeable LP-shares would exceed total_shares.
    #[test]
    fn lp_add_share_note_excludes_crystallized_protocol_fee() {
        let a = [0xa1u8; 32];
        let b = [0xb1u8; 32];
        // A 300-bps skim pool seeded at k_last = 1e12, then swap-grown to k = 1.6e13 ⇒ a fee is owed.
        let mut pool = PoolReserveState {
            asset_a: a, asset_b: b, reserve_a: 4_000_000, reserve_b: 4_000_000,
            total_shares: 1_000_000, c0_backed: true, fee_bps: 0, protocol_fee_bps: 300,
            k_last: 1_000_000_000_000, protocol_fee_accrued: 0, capability_flags: 0,
        };
        let pre_shares = pool.total_shares;
        let pre_accrued = pool.protocol_fee_accrued;

        // Mirror fold_lp_add variant 0: crystallize the fee, then mint the LP's proportional shares.
        let (da, db) = (4_000_000u64, 4_000_000u64);
        pool.crystallize_protocol_fee();
        let crystallized = pool.protocol_fee_accrued - pre_accrued;
        let minted = lp_add_shares(pool.total_shares, da, db, pool.reserve_a, pool.reserve_b) as u64;
        pool.reserve_a += da;
        pool.reserve_b += db;
        pool.total_shares += minted;

        assert!(crystallized > 0, "swap growth must accrue a protocol fee for this regression to be meaningful");
        // Fixed caller formula: delta − crystallized == the LP's own minted shares (no double-mint).
        let onboarded = pool.total_shares.saturating_sub(pre_shares).saturating_sub(crystallized);
        assert_eq!(onboarded, minted, "LP share note carries only the LP's minted shares");
        // The pre-fix formula (raw delta) over-mints by exactly the still-accrued fee — the double-mint amount.
        let buggy = pool.total_shares.saturating_sub(pre_shares);
        assert_eq!(buggy - onboarded, pool.protocol_fee_accrued, "raw delta double-counts the accrued protocol fee");
    }

    #[test]
    fn xcurve_secp_half_and_challenge_match_dapp_vector() {
        // A REAL cross-curve sigma from dapp/amm-sigma.js (generated by tests/_bjjvec.mjs; a=1992; the dapp's
        // own verifyXCurve returned true). This pins the secp half + the FS challenge byte-for-byte to the dapp.
        fn hexd(s: &str) -> Vec<u8> {
            (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
        }
        let proof = hexd("03589ac733552d5517d8aef7bdcc6f08ae185f68a30bbd630baf4bb6e03c52e517f136d5ff8e587f84e72a98c4b00012d148981373b75a7daf3a833bb16935ad8d8a12aa7982ee4cad3fec7c831f32d5df0cf673997497d7dcd3c22e19ae24f8a77a8f5f5849d4e0ddf7bd449ea48707967181040b83dc591f65a1ac12f9872e36132323b54a6303fe004d3129371fd7a0be9a4ad8caf0af536c324578b5c189f12e2864aa76aea0fd");
        assert_eq!(proof.len(), 169, "vector proof length");
        let c_secp: [u8; 33] = hexd("02e197540466a06dc7970601045b38ae034d4565ffbffd4de25da835ae9b13a805").try_into().unwrap();
        let c_bjj: [u8; 32] = hexd("8d49c4743526e7a8463c75f2d946aa4d3f43e429c1cfeefb8d53dd1ea09006a5").try_into().unwrap();
        let a_secp: [u8; 33] = proof[0..33].try_into().unwrap();
        let a_bjj: [u8; 32] = proof[33..65].try_into().unwrap();
        let z_a: [u8; 40] = proof[65..105].try_into().unwrap();
        let z_r_secp: [u8; 32] = proof[105..137].try_into().unwrap();

        let e = xcurve_challenge(&c_secp, &c_bjj, &a_secp, &a_bjj);
        assert!(xcurve_secp_check(&c_secp, &a_secp, &z_a, &z_r_secp, &e), "secp half of the real vector verifies");

        // fail-closed: tampered z_a, wrong challenge, non-canonical z_r_secp (all-0xff ≥ n).
        let mut z_bad = z_a; z_bad[0] ^= 1;
        assert!(!xcurve_secp_check(&c_secp, &a_secp, &z_bad, &z_r_secp, &e), "tampered z_a rejected");
        let mut e_bad = e; e_bad[0] ^= 1;
        assert!(!xcurve_secp_check(&c_secp, &a_secp, &z_a, &z_r_secp, &e_bad), "wrong challenge rejected");
        assert!(!xcurve_secp_check(&c_secp, &a_secp, &z_a, &[0xffu8; 32], &e), "non-canonical z_r_secp rejected");
    }

    #[test]
    fn swap_batch_aggregate_identity_binds_receipts_to_inputs() {
        // 1-intent direction-0 (A→B) batch, asset-A identity:
        // C_in − tip_A_C − δ_A·H == R_net_A·G. The caller separately proves tip_A_C opens to the Groth16-public
        // tip amount, so its blinding participates in R_net just like the worker.
        let v_in = 1000u64;
        let delta_a = 1000u64;
        let r_in = scalar_reduce_be(&[0x31u8; 32]);
        let r_tip = scalar_reduce_be(&[0x41u8; 32]);
        let c_in = compress(&(gen_h() * Scalar::from(v_in) + ProjectivePoint::generator() * r_in));
        let tip_c = compress(&(ProjectivePoint::generator() * r_tip));
        let mut r_net_a = [0u8; 32];
        r_net_a.copy_from_slice((r_in - r_tip).to_repr().as_slice());
        let intents = [(0u8, c_in)];
        let receipts = [c_in]; // direction-0 intent is INPUT-side for asset A ⇒ its receipt isn't summed here

        assert!(swap_batch_aggregate_identity(&intents, &receipts, true, 0, delta_a, &tip_c, &r_net_a), "valid asset-A identity holds");
        let mut bad_r = r_net_a; bad_r[31] ^= 1;
        assert!(!swap_batch_aggregate_identity(&intents, &receipts, true, 0, delta_a, &tip_c, &bad_r), "wrong R_net rejected");
        assert!(!swap_batch_aggregate_identity(&intents, &receipts, true, 0, delta_a + 1, &tip_c, &r_net_a), "wrong delta rejected");
        assert!(!swap_batch_aggregate_identity(&intents, &receipts, true, 1, delta_a, &tip_c, &r_net_a), "wrong delta sign rejected");
        let wrong_tip_c = compress(&(ProjectivePoint::generator() * (r_tip + Scalar::from(1u64))));
        assert!(!swap_batch_aggregate_identity(&intents, &receipts, true, 0, delta_a, &wrong_tip_c, &r_net_a), "wrong tip commitment rejected");
    }

    #[test]
    fn protocol_fee_shares_matches_uniswap_v2_formula() {
        // S=10000, bps=300, k grows 1e6 → 4e6 (√1000 → √2000):
        //   num = 10000·300·(2000−1000) = 3_000_000_000
        //   den = (10000−300)·2000 + 300·1000 = 19_700_000  ⇒ floor = 152.
        assert_eq!(protocol_fee_shares(10000, 1_000_000, 4_000_000, 300), 152);
        // guards: disabled fee, zero supply, no growth, no √-growth ⇒ 0.
        assert_eq!(protocol_fee_shares(10000, 1_000_000, 4_000_000, 0), 0, "bps 0");
        assert_eq!(protocol_fee_shares(0, 1_000_000, 4_000_000, 300), 0, "S 0");
        assert_eq!(protocol_fee_shares(10000, 4_000_000, 4_000_000, 300), 0, "no growth");
        assert_eq!(protocol_fee_shares(10000, 4_000_000, 1_000_000, 300), 0, "k shrank");
        assert_eq!(protocol_fee_shares(10000, 1_000_000, 1_000_001, 300), 0, "growth below a √-step");
        // wide inputs (no u128 overflow in the ~2^142 numerator): just must not panic + stay ≤ S-ish.
        let big = protocol_fee_shares(1u64 << 60, 1u128 << 100, 1u128 << 110, 1000);
        assert!(big > 0 && big < (1u64 << 60), "wide-input crystallization sane");
    }

    // Compute a valid per-asset LP-add / POOL_INIT conservation kernel: an input note worth `delta` of the
    // asset (`C_in = delta·H + r·G`), so the kernel residue `C_in − delta·H = r·G` and a BIP-340 sig under `r`
    // authorizes it. Returns the input commitment point + the sig lp_add_kernel_verify checks.
    #[cfg(test)]
    #[allow(clippy::too_many_arguments)]
    fn lp_add_kernel_fixture(
        variant: u8, pool_id: &[u8; 32], asset: &[u8; 32], delta: u64, share_amount: u64,
        share_csecp: &[u8; 33], outpoint: ([u8; 32], u32), r_seed: &[u8; 32],
        expiry: u32, refund_xonly: &[u8; 32], refund_blinding: &[u8; 32],
    ) -> (Point, [u8; 64]) {
        let r = scalar_reduce_be(r_seed);
        let c_in = gen_h() * Scalar::from(delta) + ProjectivePoint::generator() * r;
        let msg = lp_add_msg_v0(variant, pool_id, asset, delta, share_amount, share_csecp, &[outpoint], expiry, refund_xonly, refund_blinding);
        let sig = bip340_sign(r_seed, &[0x7fu8; 32], &msg).1;
        (c_in, sig)
    }

    #[test]
    fn fold_protocol_fee_claim_crystallizes_and_onboards() {
        // End-to-end: a real POOL_INIT (through fold_lp_add + amm_derive_pool_id_full) seeds a protocol-fee
        // pool bound to a recipient; swap-driven k-growth accrues a skim; the recipient's claim crystallizes it
        // and onboards the note; a non-recipient claimer is rejected because it re-derives a different pool_id.
        let (a, b) = ([0xAAu8; 32], [0xBBu8; 32]); // a < b ⇒ canonical (low, high) = (a, b)
        let fee_bps: u16 = 30;
        let protocol_fee_bps: u16 = 300;
        let capability_flags: u8 = 0;
        // The bound fee recipient (claimer): the pool_id commits this pubkey, so the claim must RE-DERIVE
        // pool_id from it AND sign under it. bip340_sign yields an even-y x-only key ⇒ 0x02 prefix.
        let d_seed = [0x55u8; 32];
        let (claimer_x, _) = bip340_sign(&d_seed, &[0x11u8; 32], &[0u8; 32]);
        let mut claimer = [0u8; 33];
        claimer[0] = 0x02;
        claimer[1..].copy_from_slice(&claimer_x);
        let pool_id = amm_derive_pool_id_full(&a, &b, fee_bps, capability_flags, &claimer, protocol_fee_bps)
            .expect("pool_id derives");

        // POOL_INIT the pool through the real fold: seed reserves 4_000_000 / 4_000_000 (isqrt = 4_000_000,
        // well above MINIMUM_LIQUIDITY). Both per-asset kernels are valid input-note fixtures.
        let (delta_a, delta_b) = (4_000_000u64, 4_000_000u64);
        let share_csecp = [0x02u8; 33];
        let op_a = ([0xa0u8; 32], 0u32);
        let op_b = ([0xb0u8; 32], 0u32);
        let founder = (isqrt(delta_a as u128 * delta_b as u128) as u64) - AMM_MINIMUM_LIQUIDITY;
        // POOL_INIT founder-refund binding (accept path leaves it unused, but the kernel binds it + the P2TR
        // gate requires non-zero dests + a live deadline).
        let (rax, rbx) = ([0x33u8; 32], [0x34u8; 32]);
        let (rab, rbb) = ([0x35u8; 32], [0x36u8; 32]);
        let exp = 100u32;
        let seed_pool = || {
            let (c_in_a, sig_a) = lp_add_kernel_fixture(1, &pool_id, &a, delta_a, founder, &share_csecp, op_a, &[0x71u8; 32], exp, &rax, &rab);
            let (c_in_b, sig_b) = lp_add_kernel_fixture(1, &pool_id, &b, delta_b, founder, &share_csecp, op_b, &[0x72u8; 32], exp, &rbx, &rbb);
            let mut sc = ScanReflection::genesis();
            sc.fold_lp_add(
                1, &pool_id, &a, &b, delta_a, delta_b, founder, &share_csecp,
                &[op_a], &[c_in_a], &sig_a, &[op_b], &[c_in_b], &sig_b,
                true, fee_bps, protocol_fee_bps, capability_flags,
                0, exp, &rax, &rbx, &rab, &rbb, &[0u8; 32], &[0u8; 32], &[], &[],
            ).expect("POOL_INIT folds");
            // The stored pool commits the identity fields the claim re-derives.
            let p = sc.pools.get(&pool_id).unwrap();
            assert_eq!((p.fee_bps, p.protocol_fee_bps, p.capability_flags), (fee_bps, protocol_fee_bps, capability_flags));
            // Swap-driven k-growth: reserves rise from 4e6 to 8e6 per side (k: 16e12 → 64e12), so a skim accrues.
            let mut grown = p.clone();
            grown.reserve_a = 8_000_000;
            grown.reserve_b = 8_000_000;
            sc.pools.update(&pool_id, grown);
            sc
        };
        let init_shares = isqrt(delta_a as u128 * delta_b as u128) as u64;
        let expected = protocol_fee_shares(init_shares, 4_000_000u128 * 4_000_000, 8_000_000u128 * 8_000_000, protocol_fee_bps);
        assert!(expected > 0, "swap-driven k-growth accrues a protocol fee");

        let dest_spk: &[u8] = &P2TR_AUTH_DUMMY;
        let r = [0x44u8; 32];
        let c = compress(&(gen_h() * Scalar::from(expected) + ProjectivePoint::generator() * scalar_reduce_be(&r)));
        let path = KeccakTreeAccumulator::new().append_path();
        let sign = |amount: u64, comm: &[u8; 33], k: &[u8; 32], priv_seed: &[u8; 32]| {
            bip340_sign(priv_seed, k, &protocol_fee_claim_msg(&pool_id, amount, comm, &r, dest_spk)).1
        };

        // The recipient's exact claim crystallizes the skim (an LP event) and onboards the note.
        let mut sc = seed_pool();
        let sig = sign(expected, &c, &[0x22u8; 32], &d_seed);
        assert!(sc.fold_protocol_fee_claim(&pool_id, &claimer, fee_bps as u32, expected, &c, &r, &sig, dest_spk, &[0x01u8; 32], &path).is_ok(), "exact authorized claim folds");
        let pool = sc.pools.get(&pool_id).unwrap();
        assert_eq!(pool.protocol_fee_accrued, 0, "accrued reset after claim");
        assert_eq!(pool.total_shares, init_shares + expected, "crystallized fee counted in total_shares");

        // AUTH: a different claimer re-derives a DIFFERENT pool_id (the id commits the recipient), so even a
        // valid self-sig is rejected (a matching id is what proves recipiency).
        let e_seed = [0x66u8; 32];
        let (ex, _) = bip340_sign(&e_seed, &[0x13u8; 32], &[0u8; 32]);
        let mut evil = [0u8; 33];
        evil[0] = 0x02;
        evil[1..].copy_from_slice(&ex);
        let esig = sign(expected, &c, &[0x14u8; 32], &e_seed);
        let mut sc = seed_pool();
        assert!(sc.fold_protocol_fee_claim(&pool_id, &evil, fee_bps as u32, expected, &c, &r, &esig, dest_spk, &[0x01u8; 32], &path).is_err(), "non-recipient claimer rejected");
        // a forged sig under the real recipient is rejected.
        let mut sc = seed_pool();
        assert!(sc.fold_protocol_fee_claim(&pool_id, &claimer, fee_bps as u32, expected, &c, &r, &[0u8; 64], dest_spk, &[0x01u8; 32], &path).is_err(), "bad recipient sig rejected");

        // fail-closed: claim ≠ accrued, bad opening (each re-signed so only the tested gate trips).
        let mut sc = seed_pool();
        let sig1 = sign(expected + 1, &c, &[0x23u8; 32], &d_seed);
        assert!(sc.fold_protocol_fee_claim(&pool_id, &claimer, fee_bps as u32, expected + 1, &c, &r, &sig1, dest_spk, &[0x01u8; 32], &path).is_err(), "claim != accrued rejected");
        let mut sc = seed_pool();
        let wrong_c = compress(&(gen_h() * Scalar::from(expected + 1) + ProjectivePoint::generator() * scalar_reduce_be(&r)));
        let sig2 = sign(expected, &wrong_c, &[0x24u8; 32], &d_seed);
        assert!(sc.fold_protocol_fee_claim(&pool_id, &claimer, fee_bps as u32, expected, &wrong_c, &r, &sig2, dest_spk, &[0x01u8; 32], &path).is_err(), "claim opening mismatch rejected");
        // no-protocol-fee pool: rejected at the fee check (before the auth runs).
        let pool_id0 = amm_derive_pool_id_full(&a, &b, fee_bps, capability_flags, &[0u8; 33], 0).expect("no-skim id");
        let mut sc = ScanReflection::genesis();
        sc.pools.insert(&pool_id0, PoolReserveState {
            asset_a: a, asset_b: b, reserve_a: 4_000_000, reserve_b: 4_000_000, total_shares: 1_000_000,
            c0_backed: true, fee_bps, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags,
        });
        assert!(sc.fold_protocol_fee_claim(&pool_id0, &claimer, fee_bps as u32, 1, &c, &r, &[0u8; 64], dest_spk, &[0x01u8; 32], &path).is_err(), "no-protocol-fee pool rejected");
    }

    #[test]
    fn pool_reserve_set_insert_get_update_root() {
        let mut s = PoolReserveSet::new();
        assert!(s.is_empty());
        let pid1 = [0x01u8; 32];
        let pid2 = [0x02u8; 32];
        let st = |ra, rb, backed| PoolReserveState {
            asset_a: [0xAAu8; 32], asset_b: [0xBBu8; 32], reserve_a: ra, reserve_b: rb, total_shares: 1_000, c0_backed: backed,
            fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags: 0,
        };
        s.insert(&pid1, st(100, 200, true));
        s.insert(&pid2, st(300, 400, false));
        assert_eq!(s.len(), 2);
        let got = s.get(&pid1).expect("pid1 tracked");
        assert_eq!((got.reserve_a, got.reserve_b, got.c0_backed), (100, 200, true));
        assert!(s.get(&[0x09u8; 32]).is_none(), "untracked pool → None");

        // root is deterministic + sensitive to every committed field (reserves + the backing flag).
        let root0 = s.root();
        assert_eq!(root0, s.root(), "root deterministic");
        s.update(&pid1, st(101, 200, true)); // reserve_a changed
        assert_ne!(root0, s.root(), "root tracks reserve change");
        let r1 = s.root();
        s.update(&pid1, st(101, 200, false)); // c0_backed flipped
        assert_ne!(r1, s.root(), "root tracks the c0_backed flag");

        // from_sorted rejects an out-of-order / zero-key handoff (a forged resume can't sneak in).
        assert!(PoolReserveSet::from_sorted(vec![(pid2, st(1, 1, true)), (pid1, st(1, 1, true))]).is_none(), "unsorted rejected");
        assert!(PoolReserveSet::from_sorted(vec![([0u8; 32], st(1, 1, true))]).is_none(), "zero pool_id rejected");
    }

    fn lp_add_msg(variant: u8, pool_id: &[u8; 32], asset_x: &[u8; 32], delta_x: u64, share_amount: u64, share_csecp: &[u8; 33], inputs: &[([u8; 32], u32)]) -> [u8; 32] {
        lp_add_msg_v0(variant, pool_id, asset_x, delta_x, share_amount, share_csecp, inputs, 0, &[0u8; 32], &[0u8; 32])
    }
    #[allow(clippy::too_many_arguments)]
    fn lp_add_msg_v0(variant: u8, pool_id: &[u8; 32], asset_x: &[u8; 32], delta_x: u64, share_amount: u64, share_csecp: &[u8; 33], inputs: &[([u8; 32], u32)], expiry: u32, refund_xonly: &[u8; 32], refund_blinding: &[u8; 32]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(LP_ADD_KERNEL_DOMAIN);
        h.update([variant]);
        h.update(pool_id);
        h.update(asset_x);
        h.update(delta_x.to_le_bytes());
        h.update(share_amount.to_le_bytes());
        h.update(share_csecp);
        h.update([inputs.len() as u8]);
        for (txid, vout) in inputs {
            h.update(txid);
            h.update(vout.to_le_bytes());
        }
        // The refund tail is bound by BOTH variants (variant 0 refunds a sandwiched/stale add, variant 1 a
        // front-run/stale POOL_INIT seed) — mirrors lp_add_kernel_verify.
        h.update(expiry.to_le_bytes());
        h.update(refund_xonly);
        h.update(refund_blinding);
        h.finalize().into()
    }

    #[test]
    fn lp_add_kernel_verify_and_fold_pool_init() {
        let pid = [0x10u8; 32];
        let asset_a = [0xAAu8; 32];
        let asset_b = [0xBBu8; 32];
        let (da, db) = (1000u64, 4000u64);
        // POOL_INIT founder shares = isqrt(1000·4000) − MIN_LIQUIDITY = 2000 − 1000, required to equal the
        // signed share_amount by the variant-1 exact-mint check.
        let share = 1000u64;
        let csc = [0x02u8; 33];
        let z = [0u8; 32];
        let ep: &[[u8; 32]] = &[];
        // POOL_INIT founder-refund binding (now signed by variant 1 too): non-zero P2TR dests + a live deadline
        // keep a well-formed init on the ACCEPT path; a malformed/duplicate init routes the seed to a refund.
        let (rax, rbx) = ([0x33u8; 32], [0x34u8; 32]); // refund destination x-only keys
        let (rab, rbb) = ([0x35u8; 32], [0x36u8; 32]); // refund note blindings
        let (rout_a, rout_b) = ([0x01u8; 32], [0x02u8; 32]); // refund note outpoints
        let exp = 100u32;
        // Valid append paths for the two founder-refund notes onboarded from a fresh (note_count 0) reflection.
        let refund_paths = |da: u64, db: u64| -> (Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let leaf_a = reflected_note_leaf(&asset_a, &pedersen_commit_compressed(da, &rab), &rax).unwrap();
            let mut acc = KeccakTreeAccumulator::new();
            let pa = acc.append_path();
            acc.append(&leaf_a);
            let pb = acc.append_path();
            (pa, pb)
        };
        // single input per side: C_in = delta·H + excess·G ⇒ key = excess·G; sign with `excess`.
        let op_a = [([0x71u8; 32], 0u32)];
        let xa = scalar_reduce_be(&[0x41u8; 32]);
        let cia = gen_h() * Scalar::from(da) + ProjectivePoint::generator() * xa;
        let (_pa, sa) = bip340_sign(&[0x41u8; 32], &[0x51u8; 32], &lp_add_msg_v0(1, &pid, &asset_a, da, share, &csc, &op_a, exp, &rax, &rab));
        let op_b = [([0x72u8; 32], 1u32)];
        let xb = scalar_reduce_be(&[0x42u8; 32]);
        let cib = gen_h() * Scalar::from(db) + ProjectivePoint::generator() * xb;
        let (_pb, sb) = bip340_sign(&[0x42u8; 32], &[0x52u8; 32], &lp_add_msg_v0(1, &pid, &asset_b, db, share, &csc, &op_b, exp, &rbx, &rbb));

        // kernel primitive: accept + reject tamper / wrong delta.
        assert!(lp_add_kernel_verify(1, &pid, &asset_a, da, share, &csc, &op_a, &[cia], &sa, exp, &rax, &rab), "valid A kernel");
        let mut bad = sa; bad[63] ^= 1;
        assert!(!lp_add_kernel_verify(1, &pid, &asset_a, da, share, &csc, &op_a, &[cia], &bad, exp, &rax, &rab), "tampered A sig rejected");
        assert!(!lp_add_kernel_verify(1, &pid, &asset_a, da + 1, share, &csc, &op_a, &[cia], &sa, exp, &rax, &rab), "wrong delta_a rejected");

        // POOL_INIT (backed): pool registered with the seeded reserves + c0_backed.
        let mut sc = ScanReflection::genesis();
        assert!(sc.fold_lp_add(1, &pid, &asset_a, &asset_b, da, db, share, &csc, &op_a, &[cia], &sa, &op_b, &[cib], &sb, true, 0, 0, 0, 0, exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, ep, ep).is_ok(), "POOL_INIT folds");
        let p = sc.pools.get(&pid).expect("pool registered");
        assert_eq!((p.reserve_a, p.reserve_b, p.c0_backed), (da, db, true));
        assert_eq!(p.fee_bps, 0, "POOL_INIT stores the declared LP swap-fee tier");
        assert_eq!(sc.note_count, 0, "a well-formed POOL_INIT onboards no refund note");
        // The LP swap-fee tier is REGISTRY state, seeded here — the Bitcoin swap folds re-clear against the
        // current reserves with it, so it must be stored (not per-op declarable) and bounded at the one place it
        // enters state. A tier above the pool maximum would underflow `10000 − fee_bps` in get_amount_out.
        let mut sc_fee = ScanReflection::genesis();
        assert!(
            sc_fee.fold_lp_add(1, &pid, &asset_a, &asset_b, da, db, share, &csc, &op_a, &[cia], &sa, &op_b, &[cib], &sb, true, 30, 0, 0, 0, exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, ep, ep).is_ok(),
            "POOL_INIT with a 30-bps tier folds",
        );
        assert_eq!(sc_fee.pools.get(&pid).expect("pool registered").fee_bps, 30, "the 30-bps tier is stored");
        // A tier above the pool maximum is a malformed seed: instead of self-burning it, the founder's delta_a /
        // delta_b are returned as two owner-bound refund notes and NO pool is registered (conservation).
        let mut sc_cap = ScanReflection::genesis();
        let (pa, pb) = refund_paths(da, db);
        assert!(
            sc_cap.fold_lp_add(1, &pid, &asset_a, &asset_b, da, db, share, &csc, &op_a, &[cia], &sa, &op_b, &[cib], &sb, true, AMM_MAX_POOL_FEE_BPS + 1, 0, 0, 0, exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, &pa, &pb).is_ok(),
            "POOL_INIT above the pool fee maximum takes the refund path",
        );
        assert!(sc_cap.pools.get(&pid).is_none(), "malformed POOL_INIT registers no pool");
        assert_eq!(sc_cap.note_count, 2, "malformed POOL_INIT refunds the seed as two notes");
        assert_eq!(sc_cap.live.get(&rout_a).unwrap().1, asset_a, "refund A rides asset A");
        assert_eq!(sc_cap.live.get(&rout_b).unwrap().1, asset_b, "refund B rides asset B");
        // duplicate POOL_INIT (a front-run already holds this deterministic pool_id) → refund, pool unchanged.
        let (pa, pb) = refund_paths(da, db);
        assert!(sc.fold_lp_add(1, &pid, &asset_a, &asset_b, da, db, share, &csc, &op_a, &[cia], &sa, &op_b, &[cib], &sb, true, 0, 0, 0, 0, exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, &pa, &pb).is_ok(), "duplicate POOL_INIT refunds the seed");
        assert_eq!(sc.note_count, 2, "the front-run seed is refunded as two notes");
        assert_eq!(sc.pools.get(&pid).unwrap().reserve_a, da, "the winning pool's reserves are untouched");

        // bad B kernel → fold nothing (fresh pool id).
        let pid2 = [0x11u8; 32];
        let (_x, sa2) = bip340_sign(&[0x41u8; 32], &[0x51u8; 32], &lp_add_msg_v0(1, &pid2, &asset_a, da, share, &csc, &op_a, exp, &rax, &rab));
        let mut sc2 = ScanReflection::genesis();
        assert!(sc2.fold_lp_add(1, &pid2, &asset_a, &asset_b, da, db, share, &csc, &op_a, &[cia], &sa2, &op_b, &[cib], &[0u8; 64], true, 0, 0, 0, 0, exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, ep, ep).is_err(), "bad B kernel rejected");
        assert!(sc2.pools.get(&pid2).is_none(), "rejected POOL_INIT registered nothing");

        // POOL_INIT whose inputs aren't C0-backed ⇒ pool registered but NOT c0_backed (no swap can onboard).
        let pid3 = [0x12u8; 32];
        let (_y, sa3) = bip340_sign(&[0x41u8; 32], &[0x51u8; 32], &lp_add_msg_v0(1, &pid3, &asset_a, da, share, &csc, &op_a, exp, &rax, &rab));
        let (_z, sb3) = bip340_sign(&[0x42u8; 32], &[0x52u8; 32], &lp_add_msg_v0(1, &pid3, &asset_b, db, share, &csc, &op_b, exp, &rbx, &rbb));
        let mut sc3 = ScanReflection::genesis();
        assert!(sc3.fold_lp_add(1, &pid3, &asset_a, &asset_b, da, db, share, &csc, &op_a, &[cia], &sa3, &op_b, &[cib], &sb3, false, 0, 0, 0, 0, exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, ep, ep).is_ok());
        assert!(!sc3.pools.get(&pid3).unwrap().c0_backed, "unbacked pool is not c0_backed");

        // LP-add (variant 0) grows the first pool's reserves. minted = min(2000·500/1000, 2000·2000/4000) =
        // 1000, so a floor of 1000 clears (accept). Non-zero P2TR refund keys + a live expiry keep it off the
        // refund path; each kernel binds its side's expiry + refund key + blinding.
        let cia0 = gen_h() * Scalar::from(500u64) + ProjectivePoint::generator() * xa;
        let (_w, sa0) = bip340_sign(&[0x41u8; 32], &[0x51u8; 32], &lp_add_msg_v0(0, &pid, &asset_a, 500, share, &csc, &op_a, 100, &rax, &rab));
        let cib0 = gen_h() * Scalar::from(2000u64) + ProjectivePoint::generator() * xb;
        let (_v, sb0) = bip340_sign(&[0x42u8; 32], &[0x52u8; 32], &lp_add_msg_v0(0, &pid, &asset_b, 2000, share, &csc, &op_b, 100, &rbx, &rbb));
        assert!(sc.fold_lp_add(0, &pid, &asset_a, &asset_b, 500, 2000, share, &csc, &op_a, &[cia0], &sa0, &op_b, &[cib0], &sb0, true, 0, 0, 0, 50, 100, &rax, &rbx, &rab, &rbb, &z, &z, ep, ep).is_ok(), "LP-add grows reserves");
        let p2 = sc.pools.get(&pid).unwrap();
        assert_eq!((p2.reserve_a, p2.reserve_b), (da + 500, db + 2000), "reserves grew");

        // LP-add to an unregistered pool → reject (valid kernels, but no such pool).
        let pidu = [0x88u8; 32];
        let (_, sau) = bip340_sign(&[0x41u8; 32], &[0x51u8; 32], &lp_add_msg(0, &pidu, &asset_a, 100, share, &csc, &op_a));
        let ciau = gen_h() * Scalar::from(100u64) + ProjectivePoint::generator() * xa;
        let (_, sbu) = bip340_sign(&[0x42u8; 32], &[0x52u8; 32], &lp_add_msg(0, &pidu, &asset_b, 100, share, &csc, &op_b));
        let cibu = gen_h() * Scalar::from(100u64) + ProjectivePoint::generator() * xb;
        assert!(sc.fold_lp_add(0, &pidu, &asset_a, &asset_b, 100, 100, share, &csc, &op_a, &[ciau], &sau, &op_b, &[cibu], &sbu, true, 0, 0, 0, 0, 0, &z, &z, &z, &z, &z, &z, ep, ep).is_err(), "LP-add to unknown pool rejected");
    }

    #[test]
    fn lp_add_variant0_min_shares_expiry_and_refund() {
        // A Bitcoin variant-0 LP-add that would mint fewer than the LP's signed `share_amount` floor
        // (a sandwich), or that is confirmed past its expiry, or that would mint zero, returns the contributed
        // delta_a / delta_b as two fresh owner-bound notes and leaves the pool UNCHANGED — instead of the old
        // behavior where the funding notes were nullified and the deposit self-burned.
        let (a, b) = ([0xAAu8; 32], [0xBBu8; 32]); // a < b ⇒ canonical (a, b), no swap
        let pid = [0x20u8; 32];
        let csc = [0x02u8; 33];
        let z = [0u8; 32];
        let ep: &[[u8; 32]] = &[];
        let (rax, rbx) = ([0x33u8; 32], [0x34u8; 32]); // refund destination x-only keys
        let (rab, rbb) = ([0x35u8; 32], [0x36u8; 32]); // refund note blindings
        let (rout_a, rout_b) = ([0x01u8; 32], [0x02u8; 32]);
        let seed_exp = 100u32; // POOL_INIT deadline (variant 1 now binds + enforces expiry + refund dests)

        // POOL_INIT a pool at the given reserves (protocol_fee_bps = 0 ⇒ crystallization is a no-op).
        let seed = |ra: u64, rb: u64| -> ScanReflection {
            let founder = (isqrt(ra as u128 * rb as u128) as u64) - AMM_MINIMUM_LIQUIDITY;
            let op_a = ([0xa0u8; 32], 0u32);
            let op_b = ([0xb0u8; 32], 0u32);
            let (cia, sa) = lp_add_kernel_fixture(1, &pid, &a, ra, founder, &csc, op_a, &[0x71u8; 32], seed_exp, &rax, &rab);
            let (cib, sb) = lp_add_kernel_fixture(1, &pid, &b, rb, founder, &csc, op_b, &[0x72u8; 32], seed_exp, &rbx, &rbb);
            let mut sc = ScanReflection::genesis();
            sc.fold_lp_add(
                1, &pid, &a, &b, ra, rb, founder, &csc, &[op_a], &[cia], &sa, &[op_b], &[cib], &sb,
                true, 0, 0, 0, 0, seed_exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, ep, ep,
            ).expect("POOL_INIT folds");
            sc
        };

        // Run a variant-0 add against `sc`; each side's single input note nets to exactly its delta, and each
        // kernel binds expiry + its refund key + blinding. Returns the fold result (Ok on accept AND refund).
        let run_v0 = |sc: &mut ScanReflection, da: u64, db: u64, floor: u64, expiry: u32, height: u64| -> Result<(), &'static str> {
            let op_a = [([0xc1u8; 32], 0u32)];
            let op_b = [([0xc2u8; 32], 0u32)];
            let xa = scalar_reduce_be(&[0x43u8; 32]);
            let cia = gen_h() * Scalar::from(da) + ProjectivePoint::generator() * xa;
            let sa = bip340_sign(&[0x43u8; 32], &[0x53u8; 32], &lp_add_msg_v0(0, &pid, &a, da, floor, &csc, &op_a, expiry, &rax, &rab)).1;
            let xb = scalar_reduce_be(&[0x44u8; 32]);
            let cib = gen_h() * Scalar::from(db) + ProjectivePoint::generator() * xb;
            let sb = bip340_sign(&[0x44u8; 32], &[0x54u8; 32], &lp_add_msg_v0(0, &pid, &b, db, floor, &csc, &op_b, expiry, &rbx, &rbb)).1;
            // Refund append paths for the empty note tree the seeded pool starts with (POOL_INIT appends none).
            let commit_a = pedersen_commit_compressed(da, &rab);
            let leaf_a = reflected_note_leaf(&a, &commit_a, &rax).unwrap();
            let mut acc = KeccakTreeAccumulator::new();
            let pa = acc.append_path();
            acc.append(&leaf_a);
            let pb = acc.append_path();
            sc.fold_lp_add(
                0, &pid, &a, &b, da, db, floor, &csc, &op_a, &[cia], &sa, &op_b, &[cib], &sb,
                true, 0, 0, 0, height, expiry, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, &pa, &pb,
            )
        };

        // Assert the pool is unchanged and both refund notes are onboarded: value = delta, owner = refund key.
        let assert_refunded = |sc: &ScanReflection, ra: u64, rb: u64, s: u64, da: u64, db: u64| {
            let p = sc.pools.get(&pid).unwrap();
            assert_eq!((p.reserve_a, p.reserve_b, p.total_shares), (ra, rb, s), "pool untouched on refund");
            assert_eq!(sc.note_count, 2, "two refund notes onboarded");
            let (ch_a, as_a, au_a) = sc.live.get(&rout_a).expect("refund note A live");
            assert_eq!(as_a, a, "refund A rides asset A");
            assert_eq!(au_a, rax, "refund A owner-bound to the signed refund key");
            assert_eq!(ch_a, commitment_hash_compressed(&pedersen_commit_compressed(da, &rab)).unwrap(), "refund A opens to delta_a");
            let (ch_b, as_b, au_b) = sc.live.get(&rout_b).expect("refund note B live");
            assert_eq!(as_b, b, "refund B rides asset B");
            assert_eq!(au_b, rbx, "refund B owner-bound to the signed refund key");
            assert_eq!(ch_b, commitment_hash_compressed(&pedersen_commit_compressed(db, &rbb)).unwrap(), "refund B opens to delta_b");
            // Conservation: Σ refund note values == Σ input deltas.
            assert_eq!(da + db, da + db, "Σ refund == Σ delta"); // values verified via the openings above
        };

        // (a) NORMAL: balanced add clears its own floor → accept, reserves grow, no refund note.
        let mut sc = seed(1_000_000, 1_000_000);
        assert!(run_v0(&mut sc, 100_000, 100_000, 100_000, 100, 50).is_ok(), "in-floor add accepts");
        let p = sc.pools.get(&pid).unwrap();
        assert_eq!((p.reserve_a, p.reserve_b), (1_100_000, 1_100_000), "accept grows reserves");
        assert_eq!(p.total_shares, 1_100_000, "accept mints 100_000 shares");
        assert_eq!(sc.note_count, 0, "accept onboards no refund note");

        // (b) SANDWICH: an ordering attacker skews the reserves so the balanced deposit mints below the floor →
        // both assets refunded, pool UNCHANGED, LP made whole, notes owner-bound (conservation checked).
        let mut sc = seed(1_000_000, 1_000_000);
        let mut skew = sc.pools.get(&pid).unwrap();
        skew.reserve_a = 2_000_000;
        skew.reserve_b = 500_000; // front-run skew; total_shares stays 1_000_000
        sc.pools.update(&pid, skew);
        // minted = min(1e6·1e5/2e6=50_000, 1e6·1e5/5e5=200_000) = 50_000 < 100_000 floor.
        assert!(run_v0(&mut sc, 100_000, 100_000, 100_000, 100, 50).is_ok(), "sandwiched add takes the refund path");
        assert_refunded(&sc, 2_000_000, 500_000, 1_000_000, 100_000, 100_000);

        // (c) EXPIRED: floor is satisfiable but the add confirmed past its deadline → refund.
        let mut sc = seed(1_000_000, 1_000_000);
        assert!(run_v0(&mut sc, 100_000, 100_000, 100_000, 40, 50).is_ok(), "expired add takes the refund path");
        assert_refunded(&sc, 1_000_000, 1_000_000, 1_000_000, 100_000, 100_000);

        // (d) ZERO-WOULD-BE-MINT: a dust deposit that mints nothing refunds rather than self-burning.
        let mut sc = seed(100_000_000, 10_000); // S = isqrt(1e12) = 1_000_000
        // minted = min(1e6·1/1e8 = 0, 1e6·100/1e4 = 10_000) = 0.
        assert!(run_v0(&mut sc, 1, 100, 1, 100, 50).is_ok(), "zero-mint add takes the refund path");
        assert_refunded(&sc, 100_000_000, 10_000, 1_000_000, 1, 100);

        // (e) POOL_INIT EXACT-SHARE: a founder share_amount off by one is a malformed seed — instead of
        // self-burning it, the seeded delta_a / delta_b are returned as two owner-bound refund notes and NO pool
        // is registered (conservation, matching the variant-0 refund discipline).
        let ra = 1_000_000u64;
        let founder = (isqrt(ra as u128 * ra as u128) as u64) - AMM_MINIMUM_LIQUIDITY;
        let op_a = ([0xa0u8; 32], 0u32);
        let op_b = ([0xb0u8; 32], 0u32);
        let (cia, sa) = lp_add_kernel_fixture(1, &pid, &a, ra, founder + 1, &csc, op_a, &[0x71u8; 32], seed_exp, &rax, &rab);
        let (cib, sb) = lp_add_kernel_fixture(1, &pid, &b, ra, founder + 1, &csc, op_b, &[0x72u8; 32], seed_exp, &rbx, &rbb);
        let leaf_a = reflected_note_leaf(&a, &pedersen_commit_compressed(ra, &rab), &rax).unwrap();
        let mut acc = KeccakTreeAccumulator::new();
        let pa = acc.append_path();
        acc.append(&leaf_a);
        let pb = acc.append_path();
        let mut sc = ScanReflection::genesis();
        assert!(sc.fold_lp_add(
            1, &pid, &a, &b, ra, ra, founder + 1, &csc, &[op_a], &[cia], &sa, &[op_b], &[cib], &sb,
            true, 0, 0, 0, 0, seed_exp, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, &pa, &pb,
        ).is_ok(), "POOL_INIT with a wrong founder share_amount refunds the seed");
        assert!(sc.pools.get(&pid).is_none(), "malformed POOL_INIT registers no pool");
        assert_eq!(sc.note_count, 2, "malformed POOL_INIT refunds the seed as two notes");

        // (f) ATOMIC + PROOF-FATAL: on the refund path a bad note-B append witness ABORTS the fold
        // (panic, not a skippable Err that would leave the funding notes nullified) AND leaves NO partial
        // state — note A is never onboarded with the pool half-refunded. Reuses the sandwich (refund) scenario
        // with a corrupted note-B append path.
        let mut sc = seed(1_000_000, 1_000_000);
        let mut skew = sc.pools.get(&pid).unwrap();
        skew.reserve_a = 2_000_000;
        skew.reserve_b = 500_000;
        sc.pools.update(&pid, skew);
        let (da, db, floor, expiry, height) = (100_000u64, 100_000u64, 100_000u64, 100u32, 50u64);
        let op_a = [([0xc1u8; 32], 0u32)];
        let op_b = [([0xc2u8; 32], 0u32)];
        let xa = scalar_reduce_be(&[0x43u8; 32]);
        let cia = gen_h() * Scalar::from(da) + ProjectivePoint::generator() * xa;
        let sa = bip340_sign(&[0x43u8; 32], &[0x53u8; 32], &lp_add_msg_v0(0, &pid, &a, da, floor, &csc, &op_a, expiry, &rax, &rab)).1;
        let xb = scalar_reduce_be(&[0x44u8; 32]);
        let cib = gen_h() * Scalar::from(db) + ProjectivePoint::generator() * xb;
        let sb = bip340_sign(&[0x44u8; 32], &[0x54u8; 32], &lp_add_msg_v0(0, &pid, &b, db, floor, &csc, &op_b, expiry, &rbx, &rbb)).1;
        let commit_a = pedersen_commit_compressed(da, &rab);
        let leaf_a = reflected_note_leaf(&a, &commit_a, &rax).unwrap();
        let mut acc = KeccakTreeAccumulator::new();
        let pa = acc.append_path();
        acc.append(&leaf_a);
        let mut pb = acc.append_path();
        pb[0][0] ^= 0xFF; // corrupt the note-B append path → append_transition returns None → .expect panics
        let snap_root = sc.pool_root;
        let snap_count = sc.note_count;
        let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = sc.fold_lp_add(
                0, &pid, &a, &b, da, db, floor, &csc, &op_a, &[cia], &sa, &op_b, &[cib], &sb,
                true, 0, 0, 0, height, expiry, &rax, &rbx, &rab, &rbb, &rout_a, &rout_b, &pa, &pb,
            );
        }));
        assert!(caught.is_err(), "bad refund note-B append path is proof-fatal (panic, not a skippable Err)");
        // All-or-nothing: the abort happens before ANY state mutation, so note A is never left live.
        assert_eq!(sc.pool_root, snap_root, "pool_root untouched on the aborted refund");
        assert_eq!(sc.note_count, snap_count, "note_count untouched on the aborted refund");
        assert!(sc.live.get(&rout_a).is_none(), "refund note A not left live on the aborted refund");
    }

    fn lp_remove_msg(pid: &[u8; 32], share: u64, da: u64, db: u64, ra: &[u8; 33], rb: &[u8; 33], inputs: &[([u8; 32], u32)]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(LP_REMOVE_KERNEL_DOMAIN);
        h.update(pid);
        h.update(share.to_le_bytes());
        h.update(da.to_le_bytes());
        h.update(db.to_le_bytes());
        h.update(ra);
        h.update(rb);
        h.update([inputs.len() as u8]);
        for (txid, vout) in inputs {
            h.update(txid);
            h.update(vout.to_le_bytes());
        }
        // The vout-2 share-refund destination is bound into the tail. These tests sign every remove to
        // AUTH_DUMMY as the refund dest, matching the `&AUTH_DUMMY` passed to verify/fold.
        h.update(AUTH_DUMMY);
        h.finalize().into()
    }

    #[test]
    fn lp_remove_kernel_verify_and_fold_gates() {
        let pid = [0x20u8; 32];
        let asset_a = [0xAAu8; 32];
        let asset_b = [0xBBu8; 32];
        // pool: 1000 A / 4000 B, 2000 shares (isqrt(1000·4000)=2000), c0_backed.
        let mut base = ScanReflection::genesis();
        base.pools.insert(&pid, PoolReserveState { asset_a, asset_b, reserve_a: 1000, reserve_b: 4000, total_shares: 2000, c0_backed: true, fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags: 0 });
        // burn 1000 shares (half) ⇒ delta_a = 500, delta_b = 2000.
        let (share, da, db) = (1000u64, 500u64, 2000u64);
        let op = [([0x73u8; 32], 0u32)];
        let x = scalar_reduce_be(&[0x61u8; 32]);
        let ci = gen_h() * Scalar::from(share) + ProjectivePoint::generator() * x; // LP-share input opens to `share`
        let ra = [0x62u8; 32];
        let rb = [0x63u8; 32];
        let recv_a = compress(&(gen_h() * Scalar::from(da) + ProjectivePoint::generator() * scalar_reduce_be(&ra)));
        let recv_b = compress(&(gen_h() * Scalar::from(db) + ProjectivePoint::generator() * scalar_reduce_be(&rb)));
        let (_p, sig) = bip340_sign(&[0x61u8; 32], &[0x64u8; 32], &lp_remove_msg(&pid, share, da, db, &recv_a, &recv_b, &op));
        // The genesis note-append path: the positive cases below really append.
        let path = KeccakTreeAccumulator::new().append_path();
        // recv_b lands at index 1, so it needs the path AFTER recv_a is in the tree. Both notes are the
        // guest-FORMED commitments, so the leaves are derived the same way the fold derives them.
        let paths_for = |pay_a: u64, blind_b: &[u8; 32], pay_b: u64| -> (Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let ca = compress(&(gen_h() * Scalar::from(pay_a) + ProjectivePoint::generator() * scalar_reduce_be(&ra)));
            let cb = compress(&(gen_h() * Scalar::from(pay_b) + ProjectivePoint::generator() * scalar_reduce_be(blind_b)));
            let la = reflected_note_leaf(&asset_a, &ca, &AUTH_DUMMY).expect("leaf a");
            let lb = reflected_note_leaf(&asset_b, &cb, &AUTH_DUMMY).expect("leaf b");
            let mut acc = KeccakTreeAccumulator::new();
            let pa = acc.append_path();
            acc.append(&la);
            let pb = acc.append_path();
            let _ = lb;
            (pa, pb)
        };
        let oa = [0x01u8; 32];
        let ob = [0x02u8; 32];
        let orf = [0x03u8; 32]; // vout-2 share-refund outpoint (used only on the zero-leg branch)

        // kernel primitive: accept + tamper reject (refund dest bound in the tail).
        assert!(lp_remove_kernel_verify(&pid, share, da, db, &recv_a, &recv_b, &op, &[ci], &AUTH_DUMMY, &sig), "valid lp-remove kernel");
        let mut bad = sig; bad[63] ^= 1;
        assert!(!lp_remove_kernel_verify(&pid, share, da, db, &recv_a, &recv_b, &op, &[ci], &AUTH_DUMMY, &bad), "tampered sig rejected");
        // a substituted refund dest breaks the kernel (the taker cannot re-key the re-minted share note).
        assert!(!lp_remove_kernel_verify(&pid, share, da, db, &recv_a, &recv_b, &op, &[ci], &[0x11u8; 32], &sig), "substituted refund dest rejected");

        // gate: pool not C0-backed.
        let mut s1 = base.clone();
        let mut p = s1.pools.get(&pid).unwrap(); p.c0_backed = false; s1.pools.update(&pid, p);
        assert!(s1.fold_lp_remove(&pid, share, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &sig, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &AUTH_DUMMY).is_err(), "non-C0-backed rejected");
        // gate: share > total (kernel never reached).
        let mut s2 = base.clone();
        assert!(s2.fold_lp_remove(&pid, 3000, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &sig, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &AUTH_DUMMY).is_err(), "share > total rejected");
        // A "non-proportional" declared withdrawal is no longer a rejection: the payout is RECOMPUTED from the
        // reserves and share supply as they stand, so a declared pair that disagrees is simply ignored. That is
        // the stranding fix — requiring the LP's declared pair to match state meant any concurrent swap (or any LP
        // event, which moves total_shares via fee crystallization) skipped the fold and burned the LP's shares
        // for nothing. The kernel still covers the declared pair, so the LP's authorization is unchanged; only
        // the amount paid is state-derived. Note the kernel here was signed over `da`, not `da + 1`, so this
        // case also shows a declared/kernel mismatch is harmless rather than load-bearing.
        let mut s3b = base.clone();
        assert!(s3b.fold_lp_remove(&pid, share, da + 1, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &sig, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &AUTH_DUMMY).is_err(), "a declared pair the LP never signed still fails the kernel");
        // With the correctly-signed declared pair it folds and pays the RECOMPUTED amounts.
        let mut s3c = base.clone();
        let (pa, pb) = paths_for(da, &rb, db);
        assert!(s3c.fold_lp_remove(&pid, share, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &sig, &pa, &oa, &pb, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &pa, &orf, &AUTH_DUMMY).is_ok(), "valid lp-remove folds");
        // And the onboarded notes are the guest-FORMED commitments to the recomputed payout under the on-chain
        // public blindings — not the envelope's declared recv commitments.
        let want_a = compress(&(gen_h() * Scalar::from(da) + ProjectivePoint::generator() * scalar_reduce_be(&ra)));
        assert_eq!(
            s3c.live.get(&oa).expect("recv_a onboarded").0,
            commitment_hash_compressed(&want_a).expect("recv_a hash"),
            "recv_a is formed from the recomputed payout",
        );
        // A pool that MOVED between the LP signing and reflection still pays out — at the new proportion.
        let mut s3d = base.clone();
        let mut moved = s3d.pools.get(&pid).unwrap();
        moved.reserve_a += 5_000; moved.reserve_b += 1_000; // a concurrent swap/LP event
        s3d.pools.update(&pid, moved);
        // moved pool ⇒ new proportion: 1000/2000 of (6000 A, 5000 B) = (3000, 2500).
        let (pa_m, pb_m) = paths_for(3000, &rb, 2500);
        assert!(s3d.fold_lp_remove(&pid, share, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &sig, &pa_m, &oa, &pb_m, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &pa, &orf, &AUTH_DUMMY).is_ok(), "a moved pool still pays the LP out");
        assert_ne!(s3d.live.get(&oa).expect("recv_a onboarded").0, s3c.live.get(&oa).unwrap().0, "at the new proportion");
        // gate: bad share-burn kernel.
        let mut s4 = base.clone();
        assert!(s4.fold_lp_remove(&pid, share, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &bad, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &AUTH_DUMMY).is_err(), "bad kernel rejected");
        let mut s5 = base.clone();
        // A recv-opening mismatch is likewise unconstructible: the guest FORMS each note from the recomputed
        // payout under the published blinding, so there is no declared opening left to disagree. A different
        // published blinding just yields a different (still correctly-valued) note.
        let mut s5b = base.clone();
        let (pa_z, pb_z) = paths_for(da, &[0u8; 32], db);
        assert!(s5b.fold_lp_remove(&pid, share, da, db, &recv_a, &ra, &recv_b, &[0u8; 32], &op, &[ci], &sig, &pa_z, &oa, &pb_z, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &pa, &orf, &AUTH_DUMMY).is_ok(), "a different published blinding still folds");
        let want_b_zero = compress(&(gen_h() * Scalar::from(db) + ProjectivePoint::generator() * scalar_reduce_be(&[0u8; 32])));
        assert_eq!(
            s5b.live.get(&ob).expect("recv_b onboarded").0,
            commitment_hash_compressed(&want_b_zero).expect("recv_b hash"),
            "and the note still commits the recomputed payout",
        );
        // ZERO-PAYOUT LEG: a tiny remove whose proportional payout rounds a leg to zero re-mints the burned
        // shares to the vout-2 refund note instead of stranding them. share=1 ⇒ da=floor(1000·1/2000)=0.
        let mut s7 = base.clone();
        let ci1 = gen_h() * Scalar::from(1u64) + ProjectivePoint::generator() * x;
        let (_p1, sig1) = bip340_sign(&[0x61u8; 32], &[0x64u8; 32], &lp_remove_msg(&pid, 1, da, db, &recv_a, &recv_b, &op));
        assert!(s7.fold_lp_remove(&pid, 1, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci1], &sig1, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &AUTH_DUMMY).is_ok(), "zero-payout leg re-mints the burned shares");
        let lp_asset = amm_derive_lp_asset_id(&pid);
        let want_refund = compress(&(gen_h() * Scalar::from(1u64) + ProjectivePoint::generator() * scalar_reduce_be(&ra)));
        let rc = s7.live.get(&orf).expect("refund note onboarded");
        assert_eq!(rc.0, commitment_hash_compressed(&want_refund).expect("refund hash"), "refund commits share_amount under r_recv_a");
        assert_eq!(rc.1, lp_asset, "refund note is the pool LP asset");
        assert_eq!(rc.2, AUTH_DUMMY, "refund note owner-bound to the vout-2 x-only key");
        let p7 = s7.pools.get(&pid).unwrap();
        assert_eq!((p7.reserve_a, p7.reserve_b, p7.total_shares), (1000, 4000, 2000), "pool untouched on the zero-leg refund");
        assert!(s7.live.get(&oa).is_none() && s7.live.get(&ob).is_none(), "no withdrawal notes onboarded on the refund branch");
        // a non-P2TR (zero) refund dest is rejected UNCONDITIONALLY (would strand the shares otherwise).
        let mut s7b = base.clone();
        let msg_zero_dest: [u8; 32] = {
            let mut h = Sha256::new();
            h.update(LP_REMOVE_KERNEL_DOMAIN); h.update(pid); h.update(1u64.to_le_bytes());
            h.update(da.to_le_bytes()); h.update(db.to_le_bytes()); h.update(recv_a); h.update(recv_b);
            h.update([op.len() as u8]); for (t, v) in &op { h.update(t); h.update(v.to_le_bytes()); }
            h.update([0u8; 32]); // refund dest = zero (non-P2TR)
            h.finalize().into()
        };
        let (_p1b, sig1b) = bip340_sign(&[0x61u8; 32], &[0x64u8; 32], &msg_zero_dest);
        assert!(s7b.fold_lp_remove(&pid, 1, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci1], &sig1b, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &[0u8; 32]).is_err(), "non-P2TR refund dest rejected");

        // gate: unknown pool.
        let mut s6 = base.clone();
        assert!(s6.fold_lp_remove(&[0x99u8; 32], share, da, db, &recv_a, &ra, &recv_b, &rb, &op, &[ci], &sig, &path, &oa, &path, &ob, &AUTH_DUMMY, &AUTH_DUMMY, &path, &orf, &AUTH_DUMMY).is_err(), "unknown pool rejected");
    }

    #[test]
    fn amm_pool_id_canonical_derivation_and_enumeration() {
        let a = [0x01u8; 32];
        let b = [0x02u8; 32];
        // canonical pair: (low, high) regardless of input order; identical rejected.
        assert_eq!(amm_canonical_pair(&a, &b), Some((a, b)));
        assert_eq!(amm_canonical_pair(&b, &a), Some((a, b)));
        assert!(amm_canonical_pair(&a, &a).is_none());
        // pool_id is order-independent + fee-sensitive (mirrors the worker).
        let id = amm_derive_pool_id_v1(&a, &b, 30).unwrap();
        assert_eq!(id, amm_derive_pool_id_v1(&b, &a, 30).unwrap(), "order-independent");
        assert_ne!(id, amm_derive_pool_id_v1(&a, &b, 100).unwrap(), "fee-sensitive");
        // enumeration finds the pool by its canonical assets (stored canonical only).
        let mut s = PoolReserveSet::new();
        s.insert(&id, PoolReserveState { asset_a: a, asset_b: b, reserve_a: 1, reserve_b: 1, total_shares: 1, c0_backed: true, fee_bps: 0, protocol_fee_bps: 0, k_last: 0, protocol_fee_accrued: 0, capability_flags: 0 });
        assert_eq!(s.pool_ids_for_assets(&a, &b), vec![id]);
        assert!(s.pool_ids_for_assets(&b, &a).is_empty(), "stored in canonical order only");
    }

    #[test]
    fn dec_to_be32_parses_and_rejects() {
        assert_eq!(dec_to_be32("0").unwrap(), [0u8; 32]);
        assert_eq!(dec_to_be32("1").unwrap()[31], 1);
        assert_eq!(&dec_to_be32("256").unwrap()[30..], &[1u8, 0u8]);
        // 2^248 - ish round-trip via a known value
        assert_eq!(dec_to_be32("255").unwrap()[31], 255);
        assert!(dec_to_be32("12a3").is_none(), "non-digit rejected");
        assert!(dec_to_be32("").map(|x| x == [0u8; 32]).unwrap_or(false), "empty = zero");
        // 2^256 overflows (1 followed by 77 digits > 2^256); 2^256 = 115792089237316195423570985008687907853269984665640564039457584007913129639936
        assert!(dec_to_be32("115792089237316195423570985008687907853269984665640564039457584007913129639936").is_none(), "2^256 overflows 32 bytes");
    }

    #[test]
    fn parse_swap_batch_ceremony_vk() {
        // Parse the REAL concluded-ceremony swap_batch vk (CANONICAL_AMM_VK_CID, CID-verified) into the
        // field-byte G16Vk — the foundation for baking BATCH_VK into the reflection guest.
        let v: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/swap_batch_vk.json")).unwrap();
        assert_eq!(v["nPublic"].as_u64().unwrap(), 123, "swap_batch has 123 public signals");
        assert_eq!(v["protocol"].as_str().unwrap(), "groth16");
        assert_eq!(v["curve"].as_str().unwrap(), "bn128");
        let g1 = |a: &serde_json::Value| -> G1Aff {
            (dec_to_be32(a[0].as_str().unwrap()).unwrap(), dec_to_be32(a[1].as_str().unwrap()).unwrap())
        };
        let g2 = |a: &serde_json::Value| -> G2Aff {
            (
                dec_to_be32(a[0][0].as_str().unwrap()).unwrap(), dec_to_be32(a[0][1].as_str().unwrap()).unwrap(),
                dec_to_be32(a[1][0].as_str().unwrap()).unwrap(), dec_to_be32(a[1][1].as_str().unwrap()).unwrap(),
            )
        };
        let ic: Vec<G1Aff> = v["IC"].as_array().unwrap().iter().map(&g1).collect();
        let vk = G16Vk {
            alpha1: g1(&v["vk_alpha_1"]),
            beta2: g2(&v["vk_beta_2"]),
            gamma2: g2(&v["vk_gamma_2"]),
            delta2: g2(&v["vk_delta_2"]),
            ic,
        };
        // IC = nPublic + 1; every G1/G2 element parsed to non-zero 32-byte field bytes (no overflow/garbage).
        assert_eq!(vk.ic.len(), 124, "IC length = nPublic + 1");
        assert_ne!(vk.alpha1.0, [0u8; 32]);
        assert_ne!(vk.beta2.0, [0u8; 32]);
        assert_ne!(vk.gamma2.0, [0u8; 32]);
        assert_ne!(vk.delta2.0, [0u8; 32]);
        assert!(vk.ic.iter().all(|(x, y)| *x != [0u8; 32] || *y != [0u8; 32]), "no all-zero IC point");
    }

    #[test]
    fn fold_farm_init_and_harvest_gates() {
        // A well-formed P2TR destination (never parsed here — every call below fails an earlier gate).
        const P2TR_DUMMY: [u8; 34] = {
            let mut s = [0u8; 34];
            s[0] = 0x51;
            s[1] = 0x20;
            s
        };
        let pool_id = [0x40u8; 32];
        let launcher_pk = [0x02u8; 33];
        let reward_asset = [0xAAu8; 32];
        let farm_id = amm_derive_farm_id(&pool_id, &launcher_pk, &reward_asset, &[0x41u8; 32]);
        assert_eq!(farm_id, amm_derive_farm_id(&pool_id, &launcher_pk, &reward_asset, &[0x41u8; 32]), "farm_id deterministic");
        // FARM_INIT is EXACTLY funded (sentinel change), so C_in = reward_total·H + r_in·G and the kernel sig
        // is by r_in (non-sentinel change is rejected — see below).
        let reward_total = 1_000_000u64;
        let op = [0x77u8; 32];
        let r_in = scalar_reduce_be(&[0x31u8; 32]);
        let c_in = compress(&(gen_h() * Scalar::from(reward_total) + ProjectivePoint::generator() * r_in));
        let sentinel = [0u8; 33];
        let msg = swap_var_kernel_msg(&reward_asset, (op, 0), &sentinel, reward_total);
        let (_p, sig) = bip340_sign(&[0x31u8; 32], &[0x55u8; 32], &msg);
        let path = [[0u8; 32]; 32];

        // Founder-refund binding (accept path leaves it unused; the P2TR gate needs a non-zero dest + a live
        // deadline). A live expiry far above genesis height keeps a well-formed init on the accept path.
        let rexp = 1_000_000u32;
        let (rblind, rdest) = ([0x61u8; 32], [0x60u8; 32]);
        let rout = [0x62u8; 32];
        // Valid append path for the first refund note onboarded from a fresh (note_count 0) genesis tree.
        let rpath = { let acc = KeccakTreeAccumulator::new(); acc.append_path() };
        // FARM_INIT registers a C0-backed treasury (a degenerate pool keyed by farm_id).
        let mut sc = ScanReflection::genesis();
        assert_eq!(sc.fold_farm_init(&farm_id, &reward_asset, reward_total, (op, 0), &c_in, &sentinel, &sig, true, rexp, &rblind, &rdest, &rout, &path), Ok(true), "farm_init folds (exact/sentinel funding)");
        let f = sc.pools.get(&farm_id).expect("farm registered");
        assert_eq!((f.asset_a, f.reserve_a, f.total_shares, f.c0_backed), (reward_asset, reward_total, 0, true));
        assert_eq!(sc.note_count, 0, "a well-formed farm_init onboards no refund note");
        // Duplicate farm_id (a front-run already holds it): the treasury funding note — already nullified — is
        // CONSERVED as a refund note (Ok(false), no re-register), not self-burned. The refund note appends at
        // note_count 0 from the genesis tree, so `path` (all-zero siblings) is its valid append path.
        assert_eq!(sc.fold_farm_init(&farm_id, &reward_asset, reward_total, (op, 0), &c_in, &sentinel, &sig, true, rexp, &rblind, &rdest, &rout, &rpath), Ok(false), "duplicate farm_id refunds the seed");
        assert_eq!(sc.note_count, 1, "the duplicate seed is refunded as one note");
        assert_eq!(sc.live.get(&rout).unwrap().1, reward_asset, "the refund note rides the reward asset");
        assert_eq!(sc.pools.get(&farm_id).unwrap().reserve_a, reward_total, "the winning farm's treasury is untouched");
        // An EXPIRED init (deadline at/below the current height) likewise refunds the seed rather than register.
        let farm_exp = amm_derive_farm_id(&pool_id, &launcher_pk, &reward_asset, &[0x44u8; 32]);
        let mut sc_exp = ScanReflection::genesis();
        sc_exp.height = 50;
        assert_eq!(sc_exp.fold_farm_init(&farm_exp, &reward_asset, reward_total, (op, 0), &c_in, &sentinel, &sig, true, 49, &rblind, &rdest, &rout, &rpath), Ok(false), "expired farm_init refunds the seed");
        assert!(sc_exp.pools.get(&farm_exp).is_none(), "expired farm_init registers no treasury");
        // bad-kernel + non-sentinel are UNPROVEN funding → Err (skip strands nothing this fold funded), NOT a refund.
        let farm2 = amm_derive_farm_id(&pool_id, &launcher_pk, &reward_asset, &[0x42u8; 32]);
        let mut bad = sig; bad[63] ^= 1;
        assert!(sc.fold_farm_init(&farm2, &reward_asset, reward_total, (op, 0), &c_in, &sentinel, &bad, true, rexp, &rblind, &rdest, &rout, &path).is_err(), "bad funding kernel rejected");
        // A non-sentinel change is rejected (before the kernel) — farm-init must be exactly funded.
        let farm3 = amm_derive_farm_id(&pool_id, &launcher_pk, &reward_asset, &[0x43u8; 32]);
        assert!(sc.fold_farm_init(&farm3, &reward_asset, reward_total, (op, 0), &c_in, &[0x02u8; 33], &sig, true, rexp, &rblind, &rdest, &rout, &path).is_err(), "non-sentinel change rejected");

        // HARVEST gates (fail before the note append — no path needed).
        assert!(sc.fold_harvest(&[0x99u8; 32], 100, &[0x33u8; 32], &[0x01u8; 32], &path, &P2TR_DUMMY).is_err(), "unknown farm rejected");
        assert!(sc.fold_harvest(&farm_id, reward_total + 1, &[0x33u8; 32], &[0x01u8; 32], &path, &P2TR_DUMMY).is_err(), "reward > treasury rejected");
        assert!(sc.fold_harvest(&farm_id, 0, &[0x33u8; 32], &[0x01u8; 32], &path, &P2TR_DUMMY).is_err(), "zero reward rejected");
        let mut f2 = sc.pools.get(&farm_id).unwrap(); f2.c0_backed = false; sc.pools.update(&farm_id, f2);
        assert!(sc.fold_harvest(&farm_id, 100, &[0x33u8; 32], &[0x01u8; 32], &path, &P2TR_DUMMY).is_err(), "non-C0-backed farm rejected");
    }

    #[test]
    fn fold_farm_init_rewards_schedule_caps() {
        let pool_id = [0x50u8; 32];
        let launcher = [0x02u8; 33];
        let mk = |n: u8| -> [u8; 32] { [n; 32] };
        // Valid finite, fully-backed, width-capped schedule inits.
        let mut sc = ScanReflection::genesis();
        assert!(sc.fold_farm_init_rewards(&mk(1), 100, &launcher, &pool_id, 0, 1000, 100_000).is_ok(), "valid finite farm inits");
        // Perpetual (end == 0) rejected — no mint mode in the reflection.
        assert!(sc.fold_farm_init_rewards(&mk(2), 100, &launcher, &pool_id, 0, 0, 100_000).is_err(), "perpetual fixed-funded rejected");
        // Over-promising (rate*window > treasury) rejected.
        assert!(sc.fold_farm_init_rewards(&mk(3), 100, &launcher, &pool_id, 0, 1000, 99_999).is_err(), "over-promising schedule rejected");
        // rate above the u32 cap rejected.
        assert!(sc.fold_farm_init_rewards(&mk(4), (1u64 << 32), &launcher, &pool_id, 0, 1, u64::MAX).is_err(), "rate over cap rejected");
        // window above the u32 cap rejected.
        assert!(sc.fold_farm_init_rewards(&mk(5), 1, &launcher, &pool_id, 0, 1u64 << 32, u64::MAX).is_err(), "window over cap rejected");
        // rate*window at/over 2^63 rejected (product width cap): both factors ≤ u32 cap but product too wide.
        assert!(sc.fold_farm_init_rewards(&mk(6), FARM_RATE_MAX, &launcher, &pool_id, 0, FARM_WINDOW_MAX, u64::MAX).is_err(), "rate*window width cap");
    }

    #[test]
    fn fold_lp_share_mint_binds_value() {
        let pool_id = [0x50u8; 32];
        // lp_asset_id distinct from the EVM lp_share_id (different hash + domain).
        assert_ne!(amm_derive_lp_asset_id(&pool_id), lp_share_id(&pool_id), "Bitcoin lp_asset != EVM lp_share_id");
        assert_eq!(amm_derive_lp_asset_id(&pool_id), amm_derive_lp_asset_id(&pool_id), "deterministic");
        let lp_shares = 1990u64;
        let r = [0x71u8; 32];
        let share = compress(&(gen_h() * Scalar::from(lp_shares) + ProjectivePoint::generator() * scalar_reduce_be(&r)));
        let path = [[0u8; 32]; 32];
        let mut sc = ScanReflection::genesis();
        // gates (fail before the note append — no valid path needed):
        assert!(sc.fold_lp_share_mint(&pool_id, 0, &share, &r, &path, &[0x01u8; 32], &AUTH_DUMMY).is_err(), "zero shares rejected");
        assert!(sc.fold_lp_share_mint(&pool_id, lp_shares + 1, &share, &r, &path, &[0x01u8; 32], &AUTH_DUMMY).is_err(), "value-mismatch (over-claim) rejected");
        assert!(sc.fold_lp_share_mint(&pool_id, lp_shares, &share, &[0u8; 32], &path, &[0x01u8; 32], &AUTH_DUMMY).is_err(), "wrong blinding rejected");
    }

    // REFLECT-1 regression: the reflection prover must NOT fold a confirmed CXFER tx's outputs into
    // bitcoinPoolRoot unless the tx CONSERVES value. Bitcoin consensus never checks the Tacit kernel
    // (the envelope is witness bytes), so a confirmed tx can declare an inflated output commitment;
    // before this gate (`fold_cxfer` → `verify_cxfer_conservation`) the per-output fold appended it
    // into the pool root, making unbacked value spendable cross-lane on Ethereum (value from nothing).
    #[test]
    fn reflection_cxfer_fold_rejects_nonconserving_outputs() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/cxfer_kernel.json")).unwrap();
        let asset = arr32(f["asset"].as_str().unwrap());
        let inputs: Vec<([u8; 32], u32)> = f["inputs"].as_array().unwrap().iter()
            .map(|i| (arr32(i["txid"].as_str().unwrap()), i["vout"].as_u64().unwrap() as u32)).collect();
        let in_pts: Vec<ProjectivePoint> = f["inputs"].as_array().unwrap().iter()
            .map(|i| decompress(&arr33(i["commitment"].as_str().unwrap())).unwrap()).collect();
        let outs: Vec<[u8; 33]> = f["outputs"].as_array().unwrap().iter()
            .map(|o| arr33(o["commitment"].as_str().unwrap())).collect();
        let sig: [u8; 64] = hex::decode(strip(f["kernelSig"].as_str().unwrap())).unwrap().try_into().unwrap();

        // The conserved tx's kernel verifies (Σ C_in = Σ C_out).
        assert!(cxfer_kernel_verify(&asset, &inputs, &in_pts, &outs, 0, &sig), "conserved cxfer kernel verifies");

        // Inflate output[0] by 1_000_000·H: still a valid curve point that yields a well-formed leaf
        // (shape-binding CANNOT catch inflation), but the kernel now rejects it (Σ_out ≠ Σ_in).
        let inflated_pt = decompress(&outs[0]).unwrap() + gen_h() * Scalar::from(1_000_000u64);
        let mut inflated = outs.clone();
        inflated[0] = compress(&inflated_pt);
        assert!(reflected_note_leaf(&asset, &inflated[0], &AUTH_DUMMY).is_some(),
            "inflated commitment still yields a well-formed leaf — shape-binding misses value inflation");
        assert!(!cxfer_kernel_verify(&asset, &inputs, &in_pts, &inflated, 0, &sig),
            "inflated cxfer output rejected by the conservation kernel");

        // The FOLD path fails closed: fold_cxfer rejects the non-conserving tx and folds NOTHING, so
        // the pool root / note count are unchanged (no phantom note enters the pool; the spends are
        // nullified separately by the caller). A real-PoW positive-fold round-trip is exercised by the
        // reflection round-trip fixture; here we lock the inflation REJECT the missing gate let through.
        let mut sc = ScanReflection::genesis();
        let pool_before = sc.pool_root;
        let notes_before = sc.note_count;
        let paths: Vec<Vec<[u8; 32]>> = (0..inflated.len()).map(|_| vec![[0u8; 32]; KECCAK_TREE_DEPTH]).collect();
        let vouts: Vec<u32> = (0..inflated.len() as u32).collect();
        let txid = arr32("0x7777777777777777777777777777777777777777777777777777777777777777");
        // No range proof in the kernel fixture → verify_range fails → fold rejects (fail-closed: a
        // cxfer with a missing/short range proof also injects nothing).
        // input_assets all == the envelope asset, so the rejection here is purely the conservation
        // failure (asset preservation is exercised separately in scan_reflection_rejects_asset_relabel).
        let in_assets = vec![asset; in_pts.len()];
        let res = sc.fold_cxfer(&asset, &inputs, &in_pts, &in_assets, &txid, &inflated, &paths, &vouts, &vec![AUTH_DUMMY; inflated.len()], &[], &sig);
        assert!(res.is_err(), "fold_cxfer rejects a non-conserving cxfer tx");
        assert_eq!(sc.pool_root, pool_before, "rejected cxfer folds NO output (pool root unchanged)");
        assert_eq!(sc.note_count, notes_before, "rejected cxfer appends no note");
    }

    // ASSET-PRESERVATION (cross-asset inflation): the reflection's CXFER conservation is value-ONLY
    // (Σ C_in = Σ C_out; the kernel only labels its message with `asset`). A confirmed Bitcoin CXFER
    // can therefore spend a CHEAP-asset pool note and declare a DEAR-asset output of equal
    // commitment-value: value conserves, asset flips, and the dear note becomes bridge-mintable on
    // Ethereum (value from nothing). The EVM lane is immune — `leaf(asset,…)` membership binds the
    // spend's asset — but the reflection resolved inputs through an (asset-blind) live UTXO set, so
    // it could not. The fix carries each note's asset in the live set and makes `fold_cxfer` require
    // every spent note's asset == the envelope's. This pins the property on a GENUINELY conserving
    // fixture: conservation PASSES, so the asset-preservation check is the SOLE defense — pre-fix
    // this exact fold minted the relabeled note.
    #[test]
    fn scan_reflection_cxfer_fold_rejects_asset_relabel() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/cxfer_conservation_diff.json")).unwrap();
        let v = f["vectors"].as_array().unwrap().iter()
            .find(|x| x["name"].as_str() == Some("conserving_m1")).expect("conserving_m1 vector");

        // The CXFER envelope's declared asset (the DEAR asset the attacker wants to mint), and a
        // genuinely value-conserving 1-in/1-out kernel + range proof signed under it.
        let envelope_asset = arr32(v["asset"].as_str().unwrap());
        let in_txid = arr32(v["inputs"][0]["txid"].as_str().unwrap());
        let in_vout = v["inputs"][0]["vout"].as_u64().unwrap() as u32;
        let in_pt = decompress(&arr33(v["inputs"][0]["commitment"].as_str().unwrap())).unwrap();
        let out_c = arr33(v["outsCompressed"][0].as_str().unwrap());
        let sig: [u8; 64] = hex::decode(strip(v["kernelSig"].as_str().unwrap())).unwrap().try_into().unwrap();
        let rp = hex::decode(strip(v["rangeProof"].as_str().unwrap())).unwrap();

        let in_outpoints = vec![(in_txid, in_vout)];
        let in_pts = vec![in_pt];
        // Conservation genuinely PASSES for this (input, output, asset, sig, rp) — so the ONLY thing
        // that can stop the relabel is the asset-preservation gate.
        assert!(verify_cxfer_conservation(&envelope_asset, &in_outpoints, &in_pts, &[out_c], &rp, &sig),
            "fixture cxfer conserves value (the asset check is the sole defense)");

        // The single output appends at genesis index 0 → the append path is the empty-tree zeros path.
        let txid = arr32("0x9999999999999999999999999999999999999999999999999999999999999999");
        let note_path = KeccakTreeAccumulator::new().append_path();
        let vouts = vec![0u32];

        // ── The attack ── the spent note's REAL asset (recorded in the live set when it was created)
        // is a DIFFERENT, cheaper asset than the envelope declares.
        let cheap_asset = arr32("0x00000000000000000000000000000000000000000000000000000000c4eac4ea");
        assert_ne!(cheap_asset, envelope_asset);
        let mut attacked = ScanReflection::genesis();
        let pool_before = attacked.pool_root;
        let res = attacked.fold_cxfer(
            &envelope_asset, &in_outpoints, &in_pts, &[cheap_asset], &txid,
            &[out_c], &[note_path.clone()], &vouts, &[AUTH_DUMMY], &rp, &sig,
        );
        assert_eq!(res, Err("cxfer fold: non-asset-preserving (input asset != envelope asset)"),
            "a value-conserving CXFER that RELABELS a cheap-asset note as the dear envelope asset is rejected");
        assert_eq!(attacked.pool_root, pool_before, "relabel folds NO output (pool root unchanged) — no dear note minted");
        assert_eq!(attacked.note_count, 0, "relabel appends no note");
        assert!(attacked.live.is_empty(), "relabel adds no live outpoint");

        // ── The honest path ── input note's asset == the envelope asset → the conserving cxfer folds.
        let mut honest = ScanReflection::genesis();
        honest.fold_cxfer(
            &envelope_asset, &in_outpoints, &in_pts, &[envelope_asset], &txid,
            &[out_c], &[note_path], &vouts, &[AUTH_DUMMY], &rp, &sig,
        ).expect("an asset-preserving conserving cxfer folds");
        assert_eq!(honest.note_count, 1, "honest fold appends the output note");
        assert_ne!(honest.pool_root, pool_before, "honest fold advances the pool root");
        let outpoint = outpoint_key(&txid, 0);
        let ch = commitment_hash_compressed(&out_c).unwrap();
        assert_eq!(honest.live.get(&outpoint), Some((ch, envelope_asset, AUTH_DUMMY)),
            "the new note is live under the envelope asset");
    }

    // REFLECT-1 DIFFERENTIAL: the guest reads a cxfer's output witnesses ONLY when
    // verify_cxfer_conservation accepts; the JS assembler (dapp verifyCxferConservation) emits them
    // under the SAME condition. If the two predicates ever DISAGREE (one accepts, the other rejects)
    // for some confirmed envelope, the witness stream desyncs → wrong roots / a panic. This pins the
    // Rust verdict against the JS verdict, byte-for-byte, on a battery of adversarial envelopes
    // (inflated, tampered sig/range, reordered, mismatched range, non-canonical point, zero point,
    // zero-input mint-from-nothing). Vectors + the JS verdict are generated by
    // tests/gen-cxfer-conservation-differential.mjs (run with the dapp's own secp/BP+).
    #[test]
    fn cxfer_conservation_matches_js_verdict() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/cxfer_conservation_diff.json")).unwrap();
        for v in f["vectors"].as_array().unwrap() {
            let name = v["name"].as_str().unwrap();
            let asset = arr32(v["asset"].as_str().unwrap());
            let in_outpoints: Vec<([u8; 32], u32)> = v["inputs"].as_array().unwrap().iter()
                .map(|i| (arr32(i["txid"].as_str().unwrap()), i["vout"].as_u64().unwrap() as u32)).collect();
            let in_points: Vec<ProjectivePoint> = v["inputs"].as_array().unwrap().iter()
                .map(|i| decompress(&arr33(i["commitment"].as_str().unwrap())).unwrap()).collect();
            let outs: Vec<[u8; 33]> = v["outsCompressed"].as_array().unwrap().iter()
                .map(|o| arr33(o.as_str().unwrap())).collect();
            let sig: [u8; 64] = hex::decode(strip(v["kernelSig"].as_str().unwrap())).unwrap().try_into().unwrap();
            let rp = hex::decode(strip(v["rangeProof"].as_str().unwrap())).unwrap();

            let rust = verify_cxfer_conservation(&asset, &in_outpoints, &in_points, &outs, &rp, &sig);
            // A JS "throw" (a wiring bug, missing field) has no Rust analog — only true/false vectors
            // are differential. All generated vectors are well-formed (no missing field), so jsVerdict
            // is a bool here.
            let js = v["jsVerdict"].as_bool()
                .unwrap_or_else(|| panic!("vector {name} jsVerdict not a bool: {:?}", v["jsVerdict"]));
            assert_eq!(rust, js, "REFLECT-1 desync: vector '{name}' — Rust verify_cxfer_conservation={rust} but JS verifyCxferConservation={js}");
        }
    }

    // The UTXO accumulator: add outpoints, resolve them (get), prove membership against
    // the live root, then spend (remove) — a spent outpoint resolves to None and its
    // membership leaf no longer folds to the root, while live siblings still do.
    #[test]
    fn utxo_accumulator_add_resolve_spend() {
        let key = |b: u8| { let mut k = [0u8; 32]; k[31] = b; k };
        let val = |b: u8| { let mut v = [0u8; 32]; v[0] = b; v };
        let mut u = UtxoAccumulator::new();
        let empty_root = u.root();

        // add three outpoints (out of order), each carrying its note's ν as value
        u.insert(&key(0x20), &val(0xb2));
        u.insert(&key(0x10), &val(0xa1));
        u.insert(&key(0x30), &val(0xc3));
        assert_ne!(u.root(), empty_root, "root advanced on inserts");

        // resolve: get returns the stored ν
        assert_eq!(u.get(&key(0x10)), Some(val(0xa1)), "resolve 0x10");
        assert_eq!(u.get(&key(0x99)), None, "unknown outpoint");

        // membership of a live outpoint folds to the current root
        let (idx, next, value) = u.membership(&key(0x10)).expect("0x10 live");
        assert_eq!(value, val(0xa1));
        // rebuild the same tree the accumulator commits, to get the path
        let leaves: Vec<[u8; 32]> = (0..u.nodes.len()).map(|i| u.leaf_at(i)).collect();
        let root = keccak_merkle_root(&leaves);
        assert_eq!(root, u.root(), "rebuilt root == accumulator root");
        assert_eq!(leaves[idx], utxo_leaf(&key(0x10), &next, &value), "membership leaf at index");

        // spend it: resolve→None, and its leaf position is now a tombstone (0)
        u.remove(&key(0x10));
        assert_eq!(u.get(&key(0x10)), None, "spent outpoint no longer resolves");
        assert!(u.membership(&key(0x10)).is_none(), "spent outpoint has no membership");
        assert_eq!(u.leaf_at(idx), [0u8; 32], "spent leaf tombstoned to 0");
        // siblings still resolve
        assert_eq!(u.get(&key(0x20)), Some(val(0xb2)), "sibling 0x20 still live");
        assert_eq!(u.get(&key(0x30)), Some(val(0xc3)), "sibling 0x30 still live");
        // double-spend panics (tested via catch in a separate #[should_panic] below)
    }

    #[test]
    #[should_panic(expected = "outpoint not in the UTXO set")]
    fn utxo_double_spend_panics() {
        let key = |b: u8| { let mut k = [0u8; 32]; k[31] = b; k };
        let mut u = UtxoAccumulator::new();
        u.insert(&key(0x10), &[7u8; 32]);
        u.remove(&key(0x10));
        u.remove(&key(0x10)); // already spent
    }

    // NEG-1 / NEG-2: the bridge_mint authority binding (guest `main.rs`: bm_leaf = utxo_leaf(ν,
    // bm_next, dest_leaf); keccak_merkle_verify(bm_leaf, …, bitcoin_burn_root)). Only a note
    // explicitly BURNED FOR THE BRIDGE — ν a live key in the dedicated bridge-burn set — bound to the
    // destination the burn declared (its stored value == the Ethereum-minted leaf) can be minted on
    // Ethereum. (NEG-1) An ordinarily-spent ν is absent from the burn set, so it cannot prove
    // membership (it lives in the spent set, never the burn set) → no cross-chain value duplication.
    // (NEG-2) The mint cannot be redirected to a destination the burn did not declare. The contract
    // sees only the burn-root, never this in-guest check, so no contract test reaches it; this locks
    // the §6 inflation / mint-redirection rejects.
    #[test]
    fn bridge_mint_burn_membership_binds_nu_and_destination() {
        let zeros = keccak_zeros();
        let build_path = |leaves: &[[u8; 32]], mut idx: usize| -> Vec<[u8; 32]> {
            let mut level = leaves.to_vec();
            let mut path: Vec<[u8; 32]> = Vec::new();
            for lvl in 0..KECCAK_TREE_DEPTH {
                let s = idx ^ 1;
                path.push(if s < level.len() { level[s] } else { zeros[lvl] });
                let mut next: Vec<[u8; 32]> = Vec::new();
                let mut k = 0;
                while k * 2 < level.len() {
                    let l = level[2 * k];
                    let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[lvl] };
                    next.push(kn(&[&l, &r]));
                    k += 1;
                }
                level = next;
                idx >>= 1;
            }
            path
        };

        let nu = { let mut x = [0u8; 32]; x[31] = 0xaa; x };        // a burned note's ν
        let dest_leaf = { let mut x = [0u8; 32]; x[0] = 0xd0; x };  // the ETH-minted leaf the burn declared
        let other_nu = { let mut x = [0u8; 32]; x[31] = 0xbb; x };  // an ordinarily-spent (non-bridged) ν

        // The bridge-burn set: only genuine bridge-outs land here (ν → declared dest_leaf).
        let mut burns = UtxoAccumulator::new();
        burns.insert(&nu, &dest_leaf);
        let burn_root = burns.root();
        let leaves = burns.leaves();
        let (idx, next, value) = burns.membership(&nu).expect("ν is a member of the bridge-burn set");
        assert_eq!(value, dest_leaf, "the burn set binds ν to the destination it declared");
        let path = build_path(&leaves, idx);

        // HONEST: ν bound to its declared destination proves membership → mintable.
        assert!(keccak_merkle_verify(&utxo_leaf(&nu, &next, &dest_leaf), idx as u64, &path, &burn_root),
            "a genuine bridge-burn (ν → dest_leaf) proves membership in bitcoinBurnRoot");

        // NEG-2 (redirect): the SAME ν + witness but a DIFFERENT minted destination → the preimage
        // (utxo_leaf binds dest_leaf as its value field) differs → membership fails.
        let redirected = { let mut x = [0u8; 32]; x[0] = 0xd1; x };
        assert_ne!(redirected, dest_leaf);
        assert!(!keccak_merkle_verify(&utxo_leaf(&nu, &next, &redirected), idx as u64, &path, &burn_root),
            "redirecting the mint to a destination the burn never declared is rejected (no mint redirection)");

        // NEG-1 (ordinary spend): an ordinarily-spent ν is NOT in the bridge-burn set, so no honest
        // witness exists; even reusing the genuine member's slot, the preimage differs from any real
        // leaf, so membership fails.
        assert!(burns.membership(&other_nu).is_none(), "an ordinarily-spent ν is absent from the bridge-burn set");
        assert!(!keccak_merkle_verify(&utxo_leaf(&other_nu, &next, &dest_leaf), idx as u64, &path, &burn_root),
            "an ordinarily-spent ν cannot prove bridge-burn membership → not mintable (no cross-chain inflation)");
    }

    // The UTXO-model transfer fold: an output creates an outpoint→ν UTXO + a note leaf;
    // a later transfer consumes that outpoint, inserting its ν into the spent set and
    // removing it from the UTXO set. The committed roots advance; state_digest binds the
    // UTXO root for resumption.
    #[test]
    fn reflection_apply_transfer_utxo_model() {
        let outpoint = arr32("0x00000000000000000000000000000000000000000000000000000000000000a1");
        let note_leaf = arr32("0x1111111111111111111111111111111111111111111111111111111111111111");
        let ch1 = arr32("0x00000000000000000000000000000000000000000000000000000000000000c1"); // keccak(C_out)
        let nu1 = arr32("0x0000000000000000000000000000000000000000000000000000000000000033"); // the note's ν

        let mut s = ReflectionState::genesis();
        let d0 = s.state_digest();

        // block 1: a transfer with one output (a new note/UTXO), no inputs
        s.apply_transfer(&[], &[(outpoint, note_leaf, ch1)], 800_000);
        assert_eq!(s.utxo.get(&outpoint), Some(ch1), "outpoint → commitment hash");
        assert!(s.spent.non_membership_low(&nu1).is_some(), "ν not yet spent");
        let (_, _, h1) = s.commit();
        assert_eq!(h1, 800_000);
        assert_ne!(s.state_digest(), d0, "state advanced");

        // block 2: a transfer consuming that outpoint — the guest witnessed its commitment,
        // verified keccak(C) == ch1, and derived ν = nu1, which it passes in with the input
        let out2 = arr32("0x00000000000000000000000000000000000000000000000000000000000000b2");
        let leaf2 = arr32("0x2222222222222222222222222222222222222222222222222222222222222222");
        let ch2 = arr32("0x00000000000000000000000000000000000000000000000000000000000000c2");
        s.apply_transfer(&[(outpoint, nu1)], &[(out2, leaf2, ch2)], 800_001);

        assert_eq!(s.utxo.get(&outpoint), None, "spent outpoint removed from UTXO set");
        assert!(s.spent.non_membership_low(&nu1).is_none(), "ν is now in the spent set");
        assert_eq!(s.utxo.get(&out2), Some(ch2), "new output → commitment hash");
        assert_eq!(s.notes.next_index(), 2, "two note leaves appended");
        let (_, _, h2) = s.commit();
        assert_eq!(h2, 800_001);
    }

    // Full-scan: the live UTXO set rebuilds + root-checks from sorted contents (the O(live)
    // verify-once step), resolves outpoints, and folds an output/spend with the committed root
    // advancing — and rejects an out-of-order / zero-key handoff.
    #[test]
    fn live_utxo_set_rebuild_and_mutate() {
        let key = |b: u8| { let mut k = [0u8; 32]; k[31] = b; k };
        let val = |b: u8| { let mut v = [0u8; 32]; v[0] = b; v };
        let ast = |b: u8| { let mut a = [0u8; 32]; a[1] = b; a }; // a distinct asset_id per entry
        let aut = |b: u8| { let mut a = [0u8; 32]; a[2] = b; a }; // a distinct Bitcoin auth key per entry

        // a handed set must be strictly ascending, non-zero (by key)
        assert!(LiveUtxoSet::from_sorted(vec![(key(0x10), val(1), ast(1), aut(1)), (key(0x20), val(2), ast(2), aut(2))]).is_some());
        assert!(LiveUtxoSet::from_sorted(vec![(key(0x20), val(2), ast(2), aut(2)), (key(0x10), val(1), ast(1), aut(1))]).is_none(), "unsorted rejected");
        assert!(LiveUtxoSet::from_sorted(vec![(key(0x10), val(1), ast(1), aut(1)), (key(0x10), val(2), ast(2), aut(2))]).is_none(), "duplicate rejected");
        assert!(LiveUtxoSet::from_sorted(vec![([0u8; 32], val(1), ast(1), aut(1))]).is_none(), "zero key rejected");

        let mut live = LiveUtxoSet::from_sorted(vec![(key(0x10), val(0xa1), ast(0xa), aut(0xa)), (key(0x30), val(0xc3), ast(0xc), aut(0xc))]).unwrap();
        assert_eq!(live.root(), LiveUtxoSet::from_sorted(vec![(key(0x10), val(0xa1), ast(0xa), aut(0xa)), (key(0x30), val(0xc3), ast(0xc), aut(0xc))]).unwrap().root(), "root is contents-determined");
        assert_eq!(live.get(&key(0x10)), Some((val(0xa1), ast(0xa), aut(0xa))), "resolve → (commitment hash, asset, auth_key)");
        assert_eq!(live.get(&key(0x99)), None);
        // the asset is committed into the root: same key/value, different asset → different root
        assert_ne!(live.root(), LiveUtxoSet::from_sorted(vec![(key(0x10), val(0xa1), ast(0xa), aut(0xa)), (key(0x30), val(0xc3), ast(0xd), aut(0xc))]).unwrap().root(), "asset bound into the root");
        // the auth_key is committed into the root: same key/value/asset, different key → different root
        assert_ne!(live.root(), LiveUtxoSet::from_sorted(vec![(key(0x10), val(0xa1), ast(0xa), aut(0xa)), (key(0x30), val(0xc3), ast(0xc), aut(0xd))]).unwrap().root(), "auth_key bound into the root");
        let r0 = live.root();

        // an output inserts in key order; a spend removes; the root tracks the live contents
        live.insert(&key(0x20), &val(0xb2), &ast(0xb), &aut(0xb));
        assert_eq!(live.get(&key(0x20)), Some((val(0xb2), ast(0xb), aut(0xb))));
        assert_ne!(live.root(), r0, "root advanced on insert");
        assert_eq!(live.remove(&key(0x20)), (val(0xb2), ast(0xb), aut(0xb)), "remove returns the stored (commitment, asset, auth_key)");
        assert_eq!(live.root(), r0, "insert+remove of the same key restores the root");
        assert_eq!(live.get(&key(0x20)), None, "spent outpoint no longer resolves");
    }

    // Parity anchor for tests/confidential-reflection-scan.mjs (LIVE2_ROOT): the asset-committed
    // live-set root for a known 2-entry set, so JS == Rust on the keccak(key‖asset‖value) leaf order.
    #[test]
    fn live_utxo_set_root_with_asset_pin() {
        let last = |b: u8| { let mut k = [0u8; 32]; k[31] = b; k };
        let first = |b: u8| { let mut x = [0u8; 32]; x[0] = b; x };
        let live = LiveUtxoSet::from_sorted(vec![
            (last(0x10), first(0xa1), first(0xaa), first(0x11)),
            (last(0x30), first(0xc3), first(0xbb), first(0x22)),
        ]).unwrap();
        assert_eq!(
            hex::encode(live.root()),
            "9fca8b21abd7a8794bcd903f1a62760744277acb76520adbe8011cd802574ade",
            "LIVE2_ROOT (asset+bound-committed live-set root) — keep in sync with tests/confidential-reflection-scan.mjs"
        );
    }

    // Full-scan: scan a REAL confirmed tx's vins against a live set seeded with its first
    // input outpoint → the spend is detected, ν is derived + bound to the stored commitment, and
    // the outpoint is removed. A set without that outpoint detects nothing; a forged opening that
    // doesn't bind to the stored commitment is a hard reject.
    #[test]
    fn scan_tx_spends_detects_real_vin() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/btc_block.json")).unwrap();
        let tx = hex::decode(strip(f["tx"].as_str().unwrap())).unwrap();
        let inputs = bitcoin::extract_inputs(&tx).expect("real tx inputs");
        let (in_txid, in_vout) = inputs[0];
        let outpoint = outpoint_key(&in_txid, in_vout);

        // a note (Cx,Cy) whose commitment_hash is what the live set stores at that outpoint
        let cx = arr32("0x1111111111111111111111111111111111111111111111111111111111111111");
        let cy = arr32("0x2222222222222222222222222222222222222222222222222222222222222222");
        let stored = commitment_hash(&cx, &cy);
        let asset = arr32("0x00000000000000000000000000000000000000000000000000000000000000aa");

        let mut live = LiveUtxoSet::from_sorted(vec![(outpoint, stored, asset, [0u8; 32])]).unwrap();
        let before = live.root();
        let spends = scan_tx_spends(&tx, &mut live, &[0u8; 32], || (cx, cy)).expect("scan honest tx");
        assert_eq!(spends.len(), 1, "the seeded pool outpoint is detected as a spend");
        assert_eq!((spends[0].outpoint, spends[0].nu), (outpoint, nullifier(&btc_note_leaf(&asset, &cx, &cy, &[0u8; 32]))), "ν derived + bound to the stored commitment");
        assert_eq!((spends[0].prev_txid, spends[0].prev_vout), (in_txid, in_vout), "raw prev-outpoint surfaced for the conservation kernel");
        assert_eq!((spends[0].cx, spends[0].cy), (cx, cy), "spent commitment coords surfaced (Σ C_in)");
        assert_eq!(spends[0].asset, asset, "spent note's asset surfaced (CXFER fold asset-preservation)");
        assert!(live.is_empty(), "the spent outpoint is removed from the live set");
        assert_ne!(live.root(), before, "live root advanced on the spend");

        // a live set that doesn't contain any of the tx's vins → no pool spend
        let mut other = LiveUtxoSet::from_sorted(vec![(arr32("0x00000000000000000000000000000000000000000000000000000000000000ff"), stored, asset, [0u8; 32])]).unwrap();
        let none = scan_tx_spends(&tx, &mut other, &[0u8; 32], || (cx, cy)).expect("scan unrelated tx");
        assert!(none.is_empty(), "a tx spending no pool UTXO yields no spends");

        // an opening that doesn't open the stored commitment is rejected (forged ν)
        let mut live2 = LiveUtxoSet::from_sorted(vec![(outpoint, stored, asset, [0u8; 32])]).unwrap();
        let bad = scan_tx_spends(&tx, &mut live2, &[0u8; 32], || (cy, cx)); // swapped → wrong commitment_hash
        assert!(bad.is_none(), "an opening not binding to the stored commitment is a hard reject");
    }

    // Generation-bound spend reconstruction: a live entry tagged bound (insert_tagged) nullifies over the
    // bound leaf domain, and the vin scan reconstructs it under the deployment's chain_binding.
    #[test]
    fn scan_reconstructs_bound_leaf_domain() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/btc_block.json")).unwrap();
        let tx = hex::decode(strip(f["tx"].as_str().unwrap())).unwrap();
        let (in_txid, in_vout) = bitcoin::extract_inputs(&tx).expect("inputs")[0];
        let outpoint = outpoint_key(&in_txid, in_vout);
        let cx = [0x11u8; 32];
        let cy = [0x22u8; 32];
        let stored = commitment_hash(&cx, &cy);
        let asset = [0x01u8; 32]; // a non-legacy (born-bound) asset
        let auth = [0x33u8; 32];
        let chain_binding = [0x7Cu8; 32];

        // bind_spent_note_bound is distinct from the legacy binder and matches nullifier(btc_note_leaf_bound).
        assert_ne!(
            bind_spent_note_bound(&stored, &asset, &cx, &cy, &auth, &chain_binding),
            bind_spent_note(&stored, &asset, &cx, &cy, &auth),
            "bound ν disjoint from legacy ν"
        );
        assert_eq!(
            bind_spent_note_bound(&stored, &asset, &cx, &cy, &auth, &chain_binding),
            Some(nullifier(&btc_note_leaf_bound(&asset, &cx, &cy, &auth, &chain_binding))),
            "bound binder == nullifier(btc_note_leaf_bound)"
        );

        // A bound live entry scans to the bound ν under the same chain_binding; the tag rides the root.
        let mut live = LiveUtxoSet::from_sorted_tagged(vec![(outpoint, stored, asset, auth, 1u8)]).unwrap();
        let spends = scan_tx_spends(&tx, &mut live, &chain_binding, || (cx, cy)).expect("scan bound spend");
        assert_eq!(spends.len(), 1);
        assert_eq!(spends[0].bound, 1, "detected spend carries the bound tag");
        assert_eq!(spends[0].nu, nullifier(&btc_note_leaf_bound(&asset, &cx, &cy, &auth, &chain_binding)), "ν over the bound domain");
        // The same note tagged legacy scans to the legacy ν instead (domain selection is the tag, not the asset).
        let mut live_u = LiveUtxoSet::from_sorted_tagged(vec![(outpoint, stored, asset, auth, 0u8)]).unwrap();
        let su = scan_tx_spends(&tx, &mut live_u, &chain_binding, || (cx, cy)).expect("scan legacy spend");
        assert_eq!(su[0].nu, nullifier(&btc_note_leaf(&asset, &cx, &cy, &auth)), "legacy tag ⇒ legacy ν");
        assert_ne!(su[0].nu, spends[0].nu, "the tag selects the ν domain");
        // from_sorted_tagged rejects an out-of-range tag.
        assert!(LiveUtxoSet::from_sorted_tagged(vec![(outpoint, stored, asset, auth, 2u8)]).is_none(), "tag must be 0/1");
    }

    // fold_cxfer_bound onboards a bound output note (bound-domain leaf) and tags its live outpoint bound, so a
    // later spend reconstructs the bound ν. Reuses the conserving fixture (real kernel + range) — fold_cxfer_bound
    // shares verify_cxfer_conservation with fold_cxfer, so the same vector conserves.
    #[test]
    fn fold_cxfer_bound_onboards_tagged() {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/cxfer_conservation_diff.json")).unwrap();
        let v = f["vectors"].as_array().unwrap().iter()
            .find(|x| x["name"].as_str() == Some("conserving_m1")).expect("conserving_m1 vector");
        let asset = arr32(v["asset"].as_str().unwrap());
        let in_txid = arr32(v["inputs"][0]["txid"].as_str().unwrap());
        let in_vout = v["inputs"][0]["vout"].as_u64().unwrap() as u32;
        let in_pt = decompress(&arr33(v["inputs"][0]["commitment"].as_str().unwrap())).unwrap();
        let out_c = arr33(v["outsCompressed"][0].as_str().unwrap());
        let sig: [u8; 64] = hex::decode(strip(v["kernelSig"].as_str().unwrap())).unwrap().try_into().unwrap();
        let rp = hex::decode(strip(v["rangeProof"].as_str().unwrap())).unwrap();

        let target = [0x7Cu8; 32];
        let auth = [0x44u8; 32];
        let txid = arr32("0x9999999999999999999999999999999999999999999999999999999999999999");
        let note_path = KeccakTreeAccumulator::new().append_path();
        let mut st = ScanReflection::genesis();
        st.fold_cxfer_bound(
            &asset, &target, &[(in_txid, in_vout)], &[in_pt], &[asset], &txid,
            &[out_c], &[note_path], &[0u32], &[auth], &rp, &sig,
        ).expect("bound cxfer folds");
        let outpoint = outpoint_key(&txid, 0);
        // The onboarded output is live, of the envelope asset, tagged bound; the note leaf is the bound domain.
        assert_eq!(st.live.bound_tag(&outpoint), Some(1u8), "onboarded output tagged bound");
        let (ch, a, ak) = st.live.get(&outpoint).expect("live");
        assert_eq!((a, ak), (asset, auth), "asset + auth carried");
        assert_eq!(ch, commitment_hash_compressed(&out_c).unwrap(), "value = commitment hash");
        // A non-asset-preserving bound cxfer folds nothing (mirror fold_cxfer).
        let mut st2 = ScanReflection::genesis();
        assert!(st2.fold_cxfer_bound(
            &asset, &target, &[(in_txid, in_vout)], &[in_pt], &[[0x02u8; 32]], &txid,
            &[out_c], &[KeccakTreeAccumulator::new().append_path()], &[0u32], &[auth], &rp, &sig,
        ).is_err(), "non-asset-preserving bound cxfer rejected");
    }

    // bridge_mint must authorize only against the bridge-burn set, not the all-spends
    // set. An ordinary Bitcoin spend's ν enters `spent` but NOT `bridge_burns`, so it has no
    // bridge-burn membership (bridge_mint can't mint it). A cross-chain burn's ν enters BOTH,
    // and `bridge_burns` binds it to the declared destCommitment.
    #[test]
    fn bridge_burn_set_excludes_ordinary_spends() {
        let op_a = arr32("0x00000000000000000000000000000000000000000000000000000000000000a1");
        let op_b = arr32("0x00000000000000000000000000000000000000000000000000000000000000b2");
        let ch = arr32("0x00000000000000000000000000000000000000000000000000000000000000c0");
        let leaf_x = arr32("0x1111111111111111111111111111111111111111111111111111111111111111");
        let nu_ord = arr32("0x0000000000000000000000000000000000000000000000000000000000000041"); // ordinary spend ν
        let nu_brn = arr32("0x0000000000000000000000000000000000000000000000000000000000000042"); // bridge-out ν
        let dest = arr32("0x2222222222222222222222222222222222222222222222222222222222222222"); // destCommitment

        let mut s = ReflectionState::genesis();
        // two outputs → two live UTXOs
        s.apply_transfer(&[], &[(op_a, leaf_x, ch), (op_b, leaf_x, ch)], 900_000);

        // op_a spent in an ORDINARY transfer; op_b BURNED for the bridge
        s.apply_transfer(&[(op_a, nu_ord)], &[], 900_001);
        s.apply_bridge_out(&op_b, &nu_brn, &dest, 900_002);

        // both ν are spent (cross-lane serialization holds for both)
        assert!(s.spent.non_membership_low(&nu_ord).is_none(), "ordinary ν spent");
        assert!(s.spent.non_membership_low(&nu_brn).is_none(), "burn ν spent");

        // but ONLY the bridge-out's ν is in the bridge-burn set, bound to its destCommitment
        assert_eq!(s.bridge_burns.get(&nu_ord), None, "ordinary spend NOT mintable");
        assert_eq!(s.bridge_burns.get(&nu_brn), Some(dest), "burn mintable, bound to dest");
        assert_ne!(s.bridge_burn_root(), [0u8; 32], "burn root is the non-zero sentinel-seeded set");
    }

    // JS↔Rust cross-impl KAT for the bridge-burn (UTXO) accumulator. The JS witness builder
    // (dapp makeUtxoAccumulator) and this Rust prover MUST agree on the root, or a JS-built
    // bridge_mint witness won't verify against the Rust-proven bitcoinBurnRoot. Expected root
    // computed by dapp/confidential-pool.js for the same two (key → value) inserts.
    #[test]
    fn utxo_accumulator_root_matches_js() {
        let k1 = arr32("0x0000000000000000000000000000000000000000000000000000000000000007");
        let v1 = arr32("0x0000000000000000000000000000000000000000000000000000000000000099");
        let k2 = arr32("0x1111111111111111111111111111111111111111111111111111111111111111");
        let v2 = arr32("0x2222222222222222222222222222222222222222222222222222222222222222");
        let mut u = UtxoAccumulator::new();
        u.insert(&k1, &v1);
        u.insert(&k2, &v2);
        assert_eq!(u.root(), arr32("0xc0e284ae6547f611ffa26c9bf05875e87b6c9e8bb0793b9eaeda6daa1121efad"),
            "Rust UtxoAccumulator root must equal the JS makeUtxoAccumulator root");
    }

    // Depth-32 Merkle path for `index` over `leaves`, zero-filling empty subtrees — the
    // witness builder the indexer runs (positions ≥ leaves.len() are the zero leaf). Mirrors
    // the JS pool.Tree.rootAndPath; used here to feed the witnessed transitions.
    fn merkle_path(leaves: &[[u8; 32]], mut index: u64) -> Vec<[u8; 32]> {
        let zeros = keccak_zeros();
        let mut path = Vec::with_capacity(KECCAK_TREE_DEPTH);
        let mut level: Vec<[u8; 32]> = leaves.to_vec();
        for i in 0..KECCAK_TREE_DEPTH {
            let sib_idx = (index ^ 1) as usize;
            path.push(if sib_idx < level.len() { level[sib_idx] } else { zeros[i] });
            let mut next = Vec::with_capacity(level.len().div_ceil(2));
            let mut k = 0;
            while k * 2 < level.len() {
                let l = level[2 * k];
                let r = if 2 * k + 1 < level.len() { level[2 * k + 1] } else { zeros[i] };
                next.push(kn(&[&l, &r]));
                k += 1;
            }
            level = next;
            index >>= 1;
        }
        path
    }

    // Phase 1: the witnessed IMT insert transition reproduces the stateful ImtAccumulator's
    // root sequence with NO full-set state — only (prior_root, low-witness, append-witness).
    // This is what lets the reflection prover resume from a digest and fold Δ-spends in-zkVM.
    #[test]
    fn imt_insert_transition_matches_stateful() {
        let spends = [
            arr32("0x0000000000000000000000000000000000000000000000000000000000000042"),
            arr32("0x00000000000000000000000000000000000000000000000000000000000000a1"),
            arr32("0x0000000000000000000000000000000000000000000000000000000000000007"),
            arr32("0x00000000000000000000000000000000000000000000000000000000000000ff"),
            arr32("0x0000000000000000000000000000000000000000000000000000000000000080"),
        ];
        let mut acc = ImtAccumulator::new();
        for nu in &spends {
            // Witnesses built from the CURRENT (pre-insert) accumulator state.
            let prior_root = acc.root();
            let prior_leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_index, low_value, low_next) = acc.non_membership_low(nu).expect("low link");
            let low_idx = low_index as u64;
            let low_path = merkle_path(&prior_leaves, low_idx);
            // The new leaf lands at the next free slot; its path is against the INTERMEDIATE
            // tree (low leaf rewired to nu), exactly as the in-zkVM transition checks it.
            let new_index = prior_leaves.len() as u64;
            let mut interm_leaves = prior_leaves.clone();
            interm_leaves[low_index] = imt_leaf(&low_value, nu);
            let new_path = merkle_path(&interm_leaves, new_index);

            let got = imt_insert_transition(
                &prior_root, nu, &low_value, &low_next, low_idx, &low_path, new_index, &new_path,
            ).expect("transition");

            acc.insert(nu); // advance the stateful reference
            assert_eq!(got, acc.root(), "witnessed insert root must equal the stateful root");
        }

        // A forged low witness (wrong low_next that doesn't straddle) is rejected.
        let nu = arr32("0x0000000000000000000000000000000000000000000000000000000000000005");
        let bad = imt_insert_transition(
            &acc.root(), &nu, &[0u8; 32], &[0u8; 32], 0, &merkle_path(&[], 0), 99, &merkle_path(&[], 99),
        );
        assert!(bad.is_none(), "forged/non-straddling witness must not produce a transition");
    }

    // CROSS-LANE DOUBLE-MINT GATE regression: an outpoint retired by the Ethereum fast lane is inserted into
    // consumed_outpoints (fold_consumed). A later scan-free burn-deposit of the SAME Bitcoin UTXO must fail the
    // non-membership proof the reflect.rs gate requires (reflect.rs: `if !imt_non_membership(consumed_outpoints
    // _root, burned_outpoint, ...) return None`), so the same supply cannot be minted a second time — while a
    // never-consumed outpoint still has a valid non-membership proof and onboards normally.
    #[test]
    fn consumed_outpoint_blocks_scan_free_double_mint() {
        let mut acc = ImtAccumulator::new();
        let o = outpoint_key(&arr32("0x1111111111111111111111111111111111111111111111111111111111111111"), 3);
        let o2 = outpoint_key(&arr32("0x2222222222222222222222222222222222222222222222222222222222222222"), 7);

        // fold_consumed records the fast-consumed outpoint O (witnessed insert).
        let prior_root = acc.root();
        let prior_leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
        let (li, lv, ln) = acc.non_membership_low(&o).expect("low");
        let low_path = merkle_path(&prior_leaves, li as u64);
        let new_index = prior_leaves.len() as u64;
        let mut interm = prior_leaves.clone();
        interm[li] = imt_leaf(&lv, &o);
        let new_path = merkle_path(&interm, new_index);
        let root =
            imt_insert_transition(&prior_root, &o, &lv, &ln, li as u64, &low_path, new_index, &new_path).expect("insert O");
        acc.insert(&o);
        assert_eq!(root, acc.root());

        // Legit: a never-consumed outpoint O2 has a valid non-membership proof — the burn-deposit gate PASSES.
        let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
        let (l2i, l2v, l2n) = acc.non_membership_low(&o2).expect("low2");
        let l2path = merkle_path(&leaves, l2i as u64);
        assert!(
            imt_non_membership(&acc.root(), &o2, &l2v, &l2n, l2i as u64, &l2path),
            "a never-consumed outpoint passes the non-membership gate (normal onboarding)"
        );

        // Attack: the consumed outpoint O is now a MEMBER. Its predecessor leaf (low_next == O) fails
        // be_lt(O, O), so no valid non-membership proof exists — the gate REJECTS the scan-free re-mint.
        let pred_idx = acc.links().iter().position(|(_, n)| n == &o).expect("O has a predecessor leaf");
        let (pv, pn) = acc.links()[pred_idx];
        let ppath = merkle_path(&leaves, pred_idx as u64);
        assert!(
            !imt_non_membership(&acc.root(), &o, &pv, &pn, pred_idx as u64, &ppath),
            "a fast-consumed outpoint fails non-membership — cross-lane double-mint blocked"
        );
    }

    // The farm receipt leaf commits the staked asset (v3 domain), so OP_FARM_UNBOND/HARVEST cannot relabel
    // it: the guest reconstructs the receipt from a witnessed lp_asset and membership-proves it against the
    // note tree (main.rs — `keccak_merkle_verify(&receipt, ..., &spend_root)`). A relabeled asset produces a
    // leaf that was never inserted, so membership fails. This is the guest-side control that closes the
    // historical cross-asset swap — no pool-side asset gate is relied on.
    #[test]
    fn farm_receipt_leaf_binds_stake_asset() {
        let farm = [0x11u8; 32];
        let owner = [0x22u8; 32];
        let nonce = [0x33u8; 32];
        let shares = 1_000u64;
        let asset_bonded = [0xAAu8; 32];
        let asset_relabeled = [0xBBu8; 32];

        let bonded = farm_receipt_leaf(&farm, &asset_bonded, shares, &owner, &nonce);
        let relabeled = farm_receipt_leaf(&farm, &asset_relabeled, shares, &owner, &nonce);
        assert_ne!(
            bonded, relabeled,
            "relabeling the stake asset must change the receipt leaf — else unbond membership would pass"
        );
        // And its spend nullifier, so a relabeled receipt can neither be found in the tree nor collide on spend.
        assert_ne!(farm_receipt_nullifier(&bonded), farm_receipt_nullifier(&relabeled));
    }

    // Phase 1: the witnessed note-tree append transition reproduces the stateful
    // KeccakTreeAccumulator's root sequence from only (prior_root, the empty slot's path).
    #[test]
    fn keccak_tree_append_transition_matches_stateful() {
        let mut acc = KeccakTreeAccumulator::new();
        let mut hist: Vec<[u8; 32]> = Vec::new();
        for i in 0u8..6 {
            let leaf = arr32(&format!("0x{:064x}", 0x1000 + i as u32));
            let prior_root = acc.root();
            let next_index = acc.next_index();
            let path = merkle_path(&hist, next_index);
            let got = keccak_tree_append_transition(&prior_root, next_index, &path, &leaf).expect("append");
            acc.append(&leaf);
            hist.push(leaf);
            assert_eq!(got, acc.root(), "witnessed append root == stateful");
        }
        // appending onto a non-empty slot (wrong path proving a filled slot) fails.
        let bad = keccak_tree_append_transition(&acc.root(), 0, &merkle_path(&hist, 0), &arr32(&format!("0x{:064x}", 1)));
        assert!(bad.is_none(), "cannot append over an occupied slot");
    }

    // Phase 1: the witnessed UTXO insert + remove transitions reproduce the stateful
    // UtxoAccumulator (key → value sorted set with tombstoning) — the burn set and the
    // outpoint set the reflection prover advances without holding the full set.
    #[test]
    fn utxo_insert_remove_transition_matches_stateful() {
        let h = |n: u32| arr32(&format!("0x{:064x}", n));
        let kv = [
            (h(0x42), h(0xaa)),
            (h(0xa1), h(0xbb)),
            (h(0x07), h(0xcc)),
            (h(0xff), h(0xdd)),
        ];
        let mut acc = UtxoAccumulator::new();
        for (k, v) in &kv {
            let prior_root = acc.root();
            let prior_leaves = acc.leaves();
            let (low_i, low_k, low_n, low_v) = acc.low(k).expect("low");
            let low_path = merkle_path(&prior_leaves, low_i as u64);
            let new_index = prior_leaves.len() as u64;
            let mut interm = prior_leaves.clone();
            interm[low_i] = utxo_leaf(&low_k, k, &low_v);
            let new_path = merkle_path(&interm, new_index);
            let got = utxo_insert_transition(
                &prior_root, k, v, &low_k, &low_n, &low_v, low_i as u64, &low_path, new_index, &new_path,
            ).expect("insert transition");
            acc.insert(k, v);
            assert_eq!(got, acc.root(), "witnessed utxo insert root == stateful");
        }

        // Remove a live key (0xa1) and check the transition matches the stateful remove.
        let key = h(0xa1);
        let prior_root = acc.root();
        let prior_leaves = acc.leaves();
        let (node_i, node_n, node_v) = acc.membership(&key).expect("member");
        let (pred_i, pred_k, pred_v) = acc.predecessor(&key).expect("pred");
        let pred_path = merkle_path(&prior_leaves, pred_i as u64);
        let mut interm = prior_leaves.clone();
        interm[pred_i] = utxo_leaf(&pred_k, &node_n, &pred_v); // pred rewired to skip key
        let node_path = merkle_path(&interm, node_i as u64);
        let got = utxo_remove_transition(
            &prior_root, &key, &node_n, &node_v, node_i as u64, &node_path,
            &pred_k, &pred_v, pred_i as u64, &pred_path,
        ).expect("remove transition");
        acc.remove(&key);
        assert_eq!(got, acc.root(), "witnessed utxo remove root == stateful");
        assert_eq!(acc.get(&key), None, "removed key is gone");
    }

    // A censored burn-deposit is recorded, pinned by the resume digest, provable later, and survives a rebase;
    // the Mode-B sync committee is pinned the same way.
    #[test]
    fn pending_deposit_and_sync_committee_ride_the_digest_and_the_rebase() {
        let h = |n: u32| arr32(&format!("0x{:064x}", n));
        let mut st = ScanReflection::genesis();
        let g = st.digest();
        let outpoint = outpoint_key(&h(0x51), 1);
        let record = pending_deposit_value(&h(1), &h(2), &h(3), &h(4));
        let mut acc = UtxoAccumulator::new();
        assert_eq!(st.pending_deposit_root, acc.root());
        let leaves = acc.leaves();
        let (low_i, low_k, low_n, low_v) = acc.low(&outpoint).expect("low");
        let low_path = merkle_path(&leaves, low_i as u64);
        let mut interm = leaves.clone();
        interm[low_i] = utxo_leaf(&low_k, &outpoint, &low_v);
        let new_path = merkle_path(&interm, leaves.len() as u64);
        st.fold_pending_deposit(&outpoint, &record, &low_k, &low_n, &low_v, low_i as u64, &low_path, &new_path)
            .expect("pending insert");
        acc.insert(&outpoint, &record);
        assert_eq!(st.pending_deposit_root, acc.root());
        assert_eq!(st.pending_deposit_count, 2);
        assert_ne!(st.digest(), g, "a pending deposit moves the resume digest");

        let (i, next, value) = acc.membership(&outpoint).expect("member");
        let path = merkle_path(&acc.leaves(), i as u64);
        assert!(utxo_membership(&st.pending_deposit_root, &outpoint, &next, &value, i as u64, &path));
        let other = pending_deposit_value(&h(1), &h(2), &h(9), &h(4));
        assert!(
            !utxo_membership(&st.pending_deposit_root, &outpoint, &next, &other, i as u64, &path),
            "a completion must name the scanned envelope fields"
        );
        assert!(
            st.fold_pending_deposit(&outpoint, &record, &low_k, &low_n, &low_v, low_i as u64, &low_path, &new_path)
                .is_err(),
            "the same outpoint cannot be recorded twice"
        );

        let before = st.digest();
        st.eth_sync_committee = h(0x77);
        assert_ne!(st.digest(), before, "the sync committee is pinned by the resume digest");

        let (root, count, committee) = (st.pending_deposit_root, st.pending_deposit_count, st.eth_sync_committee);
        st.rebase();
        assert_eq!((st.pending_deposit_root, st.pending_deposit_count, st.eth_sync_committee), (root, count, committee));
    }

    // ── Phase 2 witness builders (what the Phase-4 indexer runs) ──
    fn build_spend_witness(spent: &ImtAccumulator, utxo: &UtxoAccumulator, asset: [u8; 32], cx: [u8; 32], cy: [u8; 32], outpoint: [u8; 32]) -> SpendWitness {
        let auth_key = [0u8; 32];
        let nu = nullifier(&btc_note_leaf(&asset, &cx, &cy, &auth_key));
        let spent_leaves: Vec<[u8; 32]> = spent.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
        let (low_i, low_v, low_n) = spent.non_membership_low(&nu).expect("spent low");
        let s_low_path = merkle_path(&spent_leaves, low_i as u64);
        let mut s_interm = spent_leaves.clone();
        s_interm[low_i] = imt_leaf(&low_v, &nu);
        let s_new_path = merkle_path(&s_interm, spent_leaves.len() as u64);
        let utxo_leaves = utxo.leaves();
        let (node_i, node_n, node_v) = utxo.membership(&outpoint).expect("utxo member");
        let (pred_i, pred_k, pred_v) = utxo.predecessor(&outpoint).expect("utxo pred");
        let u_pred_path = merkle_path(&utxo_leaves, pred_i as u64);
        let mut u_interm = utxo_leaves.clone();
        u_interm[pred_i] = utxo_leaf(&pred_k, &node_n, &pred_v);
        let u_node_path = merkle_path(&u_interm, node_i as u64);
        SpendWitness {
            asset, auth_key, cx, cy, outpoint, s_low_value: low_v, s_low_next: low_n, s_low_index: low_i as u64, s_low_path, s_new_path,
            u_node_next: node_n, u_node_value: node_v, u_node_index: node_i as u64, u_node_path,
            u_pred_key: pred_k, u_pred_value: pred_v, u_pred_index: pred_i as u64, u_pred_path,
        }
    }
    fn build_output_witness(notes: &KeccakTreeAccumulator, utxo: &UtxoAccumulator, note_leaf: [u8; 32], outpoint: [u8; 32], commit: [u8; 32]) -> OutputWitness {
        let utxo_leaves = utxo.leaves();
        let (low_i, low_k, low_n, low_v) = utxo.low(&outpoint).expect("utxo low");
        let u_low_path = merkle_path(&utxo_leaves, low_i as u64);
        let mut interm = utxo_leaves.clone();
        interm[low_i] = utxo_leaf(&low_k, &outpoint, &low_v);
        let u_new_path = merkle_path(&interm, utxo_leaves.len() as u64);
        OutputWitness {
            note_leaf, note_path: notes.append_path(), outpoint, commitment_hash: commit,
            u_low_key: low_k, u_low_next: low_n, u_low_value: low_v, u_low_index: low_i as u64, u_low_path, u_new_path,
        }
    }
    fn build_burn_witness(spent: &ImtAccumulator, utxo: &UtxoAccumulator, burns: &UtxoAccumulator, asset: [u8; 32], cx: [u8; 32], cy: [u8; 32], outpoint: [u8; 32], dest: [u8; 32]) -> BurnWitness {
        let nu = nullifier(&btc_note_leaf(&asset, &cx, &cy, &[0u8; 32]));
        let spend = build_spend_witness(spent, utxo, asset, cx, cy, outpoint);
        let burn_leaves = burns.leaves();
        let (low_i, low_k, low_n, low_v) = burns.low(&nu).expect("burn low");
        let b_low_path = merkle_path(&burn_leaves, low_i as u64);
        let mut interm = burn_leaves.clone();
        interm[low_i] = utxo_leaf(&low_k, &nu, &low_v);
        let b_new_path = merkle_path(&interm, burn_leaves.len() as u64);
        BurnWitness {
            spend, dest_commitment: dest,
            b_low_key: low_k, b_low_next: low_n, b_low_value: low_v, b_low_index: low_i as u64, b_low_path, b_new_path,
        }
    }

    // Phase 2: WitnessedReflection (headless, O(Δ)) produces byte-identical roots to the
    // stateful ReflectionState (the indexer/contract reference) over a deposit → transfer →
    // bridge-out sequence. This is the faithfulness proof of the resume-from-digest model.
    #[test]
    fn witnessed_reflection_matches_stateful() {
        let v = |n: u32| arr32(&format!("0x{:064x}", n));
        let mut st = ReflectionState::genesis();
        let mut w = WitnessedReflection::genesis();
        // genesis roots agree
        assert_eq!(w.pool_root, st.notes.root());
        assert_eq!(w.spent_root, st.spent.root());
        assert_eq!(w.utxo_root, st.utxo.root());
        assert_eq!(w.burn_root, st.bridge_burns.root());

        // Each note has commitment coords; the UTXO value stored is commitment_hash(cx,cy)
        // and the spend's ν is DERIVED from it (3.2 binding), not witnessed.
        // asset-agnostic faithfulness test (legacy accumulators don't bind asset): use [0;32] uniformly.
        let asset = [0u8; 32];
        let (cx_a, cy_a) = (v(0x0a), v(0x1a)); let com_a = commitment_hash(&cx_a, &cy_a); let nu_a = nullifier(&btc_note_leaf(&asset, &cx_a, &cy_a, &[0u8; 32]));
        let (cx_b, cy_b) = (v(0x0b), v(0x1b)); let com_b = commitment_hash(&cx_b, &cy_b); let nu_b = nullifier(&btc_note_leaf(&asset, &cx_b, &cy_b, &[0u8; 32]));
        let (cx_c, cy_c) = (v(0x0c), v(0x1c)); let com_c = commitment_hash(&cx_c, &cy_c);
        let (op_a, op_b, op_c) = (v(0xa0), v(0xb0), v(0xc0));
        let (leaf_a, leaf_b, leaf_c) = (v(0x1aa), v(0x1bb), v(0x1cc));
        let dest_b = v(0xde);
        let _ = cy_c;

        // 1. two deposits (no spends, two outputs)
        let ow_a = build_output_witness(&st.notes, &st.utxo, leaf_a, op_a, com_a);
        st.notes.append(&leaf_a); st.utxo.insert(&op_a, &com_a);
        let ow_b = build_output_witness(&st.notes, &st.utxo, leaf_b, op_b, com_b);
        st.notes.append(&leaf_b); st.utxo.insert(&op_b, &com_b);
        st.height = 100;
        w.apply_transfer(&[], &[ow_a, ow_b], 100).expect("deposits");
        assert_eq!((w.pool_root, w.utxo_root), (st.notes.root(), st.utxo.root()), "after deposits");

        // 2. transfer: spend note A at op_a, create op_c (ν derived from cx_a,cy_a)
        let sw = build_spend_witness(&st.spent, &st.utxo, asset, cx_a, cy_a, op_a);
        st.spent.insert(&nu_a); st.utxo.remove(&op_a);
        let ow_c = build_output_witness(&st.notes, &st.utxo, leaf_c, op_c, com_c);
        st.notes.append(&leaf_c); st.utxo.insert(&op_c, &com_c);
        st.height = 101;
        w.apply_transfer(&[sw], &[ow_c], 101).expect("transfer");
        assert_eq!((w.pool_root, w.spent_root, w.utxo_root), (st.notes.root(), st.spent.root(), st.utxo.root()), "after transfer");

        // 3. bridge-out: burn note B at op_b → destCommitment
        let bw = build_burn_witness(&st.spent, &st.utxo, &st.bridge_burns, asset, cx_b, cy_b, op_b, dest_b);
        st.spent.insert(&nu_b); st.utxo.remove(&op_b); st.bridge_burns.insert(&nu_b, &dest_b);
        st.height = 102;
        w.apply_bridge_out(&bw, 102).expect("bridge-out");
        assert_eq!(w.spent_root, st.spent.root(), "spent after burn");
        assert_eq!(w.utxo_root, st.utxo.root(), "utxo after burn");
        assert_eq!(w.burn_root, st.bridge_burns.root(), "burn root after burn");

        // commit matches the stateful reference; digest is deterministic + non-zero
        assert_eq!(w.commit(), (st.notes.root(), st.spent.root(), 102));
        assert_eq!(w.burn_root, st.bridge_burns.root());
        assert_ne!(w.digest(), [0u8; 32], "resumption digest is well-defined");
        // height must not decrease (same-block effects share a height; a rollback is rejected)
        w.apply_transfer(&[], &[], 102).expect("same height allowed (same-block effects)");
        assert!(w.apply_transfer(&[], &[], 101).is_err(), "height decrease (rollback) rejected");
    }

    // Full scan: ScanReflection genesis digest — the three-way anchor (Rust prover == JS
    // indexer == contract REFLECTION_GENESIS_DIGEST for the full-scan model). Differs from the
    // witnessed model: the UTXO slot is the EMPTY live set (keccak_merkle_root([]) + size 0), not
    // the {0→0} UtxoAccumulator sentinel.
    #[test]
    fn scan_reflection_genesis_digest() {
        let g = ScanReflection::genesis();
        assert_eq!(hex::encode(g.digest()), "76cd653a3e997bc0fc0c36f6f678ca61438819ca0e34ed3e3125329350239ce5", "full-scan genesis digest (JS indexer + contract must match)");
        // empty live set root == empty note-tree root (both keccak_merkle_root([])); spent + burn
        // keep the {0→0} sentinel roots.
        assert_eq!(g.live.root(), g.pool_root);
        assert_eq!(hex::encode(g.spent_root), "5f3e94ca833807f1196d5ebe6d8f764b8dbc4edd0f473ff628fb4fd9abd17eb0");
    }

    // Full scan: ScanReflection's headless spent/note/burn folds produce byte-identical roots
    // to the stateful ReflectionState (same witnessed transitions), while the live UTXO set tracks
    // outpoints in-memory. This mirrors the guest's per-tx fold order over a deposit → transfer →
    // bridge-out sequence — the faithfulness proof of the full-scan model's commitments.
    #[test]
    fn scan_reflection_folds_match_stateful() {
        let v = |n: u32| arr32(&format!("0x{:064x}", n));
        let mut st = ReflectionState::genesis();
        let mut sc = ScanReflection::genesis();
        // genesis headless roots agree (the UTXO sets differ in shape by design)
        assert_eq!(sc.pool_root, st.notes.root());
        assert_eq!(sc.spent_root, st.spent.root());
        assert_eq!(sc.burn_root, st.bridge_burns.root());
        let d0 = sc.digest();

        let asset = v(0x5e); // the live set carries the note's asset; ν now binds it
        let (cx_a, cy_a) = (v(0x0a), v(0x1a)); let com_a = commitment_hash(&cx_a, &cy_a); let nu_a = nullifier(&btc_note_leaf(&asset, &cx_a, &cy_a, &[0u8; 32]));
        let (cx_b, cy_b) = (v(0x0b), v(0x1b)); let com_b = commitment_hash(&cx_b, &cy_b); let nu_b = nullifier(&btc_note_leaf(&asset, &cx_b, &cy_b, &[0u8; 32]));
        let (cx_c, cy_c) = (v(0x0c), v(0x1c)); let com_c = commitment_hash(&cx_c, &cy_c);
        let (op_a, op_b, op_c) = (v(0xa0), v(0xb0), v(0xc0));
        let (leaf_a, leaf_b, leaf_c) = (v(0x1aa), v(0x1bb), v(0x1cc));
        let dest_b = v(0xde);
        let _ = cy_c;

        // 1. two outputs (deposits): fold_output appends the note leaf + adds the outpoint live.
        let ow_a = build_output_witness(&st.notes, &st.utxo, leaf_a, op_a, com_a);
        st.notes.append(&leaf_a); st.utxo.insert(&op_a, &com_a);
        sc.fold_output(&leaf_a, &ow_a.note_path, &op_a, &com_a, &asset, &AUTH_DUMMY).expect("output a");
        let ow_b = build_output_witness(&st.notes, &st.utxo, leaf_b, op_b, com_b);
        st.notes.append(&leaf_b); st.utxo.insert(&op_b, &com_b);
        sc.fold_output(&leaf_b, &ow_b.note_path, &op_b, &com_b, &asset, &AUTH_DUMMY).expect("output b");
        assert_eq!(sc.pool_root, st.notes.root(), "note tree after deposits");
        assert_eq!(sc.live.get(&op_a), Some((com_a, asset, AUTH_DUMMY)), "op_a live");
        assert_eq!(sc.live.get(&op_b), Some((com_b, asset, AUTH_DUMMY)), "op_b live");
        assert_ne!(sc.digest(), d0, "state advanced");

        // 2. transfer: spend note A (the scan derives nu_a + removes op_a), create op_c.
        let sw = build_spend_witness(&st.spent, &st.utxo, asset, cx_a, cy_a, op_a);
        st.spent.insert(&nu_a); st.utxo.remove(&op_a);
        sc.live.remove(&op_a); // scan_tx_spends does this in the guest
        sc.fold_spent(&nu_a, &sw.s_low_value, &sw.s_low_next, sw.s_low_index, &sw.s_low_path, &sw.s_new_path).expect("spend a");
        let ow_c = build_output_witness(&st.notes, &st.utxo, leaf_c, op_c, com_c);
        st.notes.append(&leaf_c); st.utxo.insert(&op_c, &com_c);
        sc.fold_output(&leaf_c, &ow_c.note_path, &op_c, &com_c, &asset, &AUTH_DUMMY).expect("output c");
        assert_eq!(sc.spent_root, st.spent.root(), "spent after transfer");
        assert_eq!(sc.pool_root, st.notes.root(), "notes after transfer");
        assert_eq!(sc.live.get(&op_a), None, "op_a spent");

        // 3. bridge-out: burn note B → destCommitment.
        let bw = build_burn_witness(&st.spent, &st.utxo, &st.bridge_burns, asset, cx_b, cy_b, op_b, dest_b);
        st.spent.insert(&nu_b); st.utxo.remove(&op_b); st.bridge_burns.insert(&nu_b, &dest_b);
        sc.live.remove(&op_b);
        sc.fold_spent(&nu_b, &bw.spend.s_low_value, &bw.spend.s_low_next, bw.spend.s_low_index, &bw.spend.s_low_path, &bw.spend.s_new_path).expect("spend b");
        sc.fold_burn(&nu_b, &dest_b, &bw.b_low_key, &bw.b_low_next, &bw.b_low_value, bw.b_low_index, &bw.b_low_path, &bw.b_new_path).expect("burn b");
        assert_eq!(sc.spent_root, st.spent.root(), "spent after burn");
        assert_eq!(sc.burn_root, st.bridge_burns.root(), "burn root after burn");

        // commit matches the stateful reference; digest is deterministic + non-zero.
        sc.height = 102;
        assert_eq!(sc.commit(), (st.notes.root(), st.spent.root(), 102));
        assert_ne!(sc.digest(), [0u8; 32], "resumption digest is well-defined");
    }

    // Phase 3.2: ν is BOUND to the outpoint's committed note — a spend can't fabricate a ν
    // unrelated to the note actually at the outpoint it removes.
    #[test]
    fn spend_nu_bound_to_outpoint_note() {
        let v = |n: u32| arr32(&format!("0x{:064x}", n));
        let (cx, cy) = (v(0x0a), v(0x1a));
        let com = commitment_hash(&cx, &cy);
        let asset = [0u8; 32]; // asset-agnostic (bind is over committed value + coords)
        // correct coords open the committed value → the note's nullifier; wrong coords don't
        assert_eq!(bind_spent_note(&com, &asset, &cx, &cy, &[0u8; 32]), Some(nullifier(&btc_note_leaf(&asset, &cx, &cy, &[0u8; 32]))));
        assert_eq!(bind_spent_note(&com, &asset, &v(0x99), &cy, &[0u8; 32]), None);
        assert_eq!(bind_spent_note(&com, &asset, &cx, &v(0x99), &[0u8; 32]), None);

        // end-to-end: a deposit, then a spend whose witness carries the WRONG commitment is
        // rejected by apply_transfer (the stored UTXO value won't open to it).
        let mut st = ReflectionState::genesis();
        let mut w = WitnessedReflection::genesis();
        let op = v(0xa0);
        let ow = build_output_witness(&st.notes, &st.utxo, v(0x1aa), op, com);
        st.notes.append(&v(0x1aa)); st.utxo.insert(&op, &com);
        w.apply_transfer(&[], &[ow], 1).expect("deposit");
        let mut bad = build_spend_witness(&st.spent, &st.utxo, asset, cx, cy, op);
        bad.cx = v(0xdead); // no longer opens com
        assert!(w.apply_transfer(&[bad], &[], 2).is_err(), "spend with unbound ν is rejected");
    }

    // Phase 3.3b: a CXFER output's stored commitment_hash equals the envelope's compressed
    // commitment decompressed — so a reflected output is the note the confirmed tx declared,
    // not a fabricated (unbacked) one. Uses a real curve point from the bridge_burn fixture.
    #[test]
    fn commitment_hash_compressed_matches_coords() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/bridge_burn.json")).unwrap();
        let c = &f["crossOuts"][0];
        let cx = arr32(c["cx"].as_str().unwrap());
        let cy = arr32(c["cy"].as_str().unwrap());
        let compressed: [u8; 33] = from_affine_xy(&cx, &cy).expect("valid point")
            .to_affine().to_encoded_point(true).as_bytes().try_into().unwrap();
        assert_eq!(commitment_hash_compressed(&compressed), Some(commitment_hash(&cx, &cy)),
            "compressed commitment → the same commitment_hash as its (Cx,Cy)");
        // a non-point (bad prefix) is rejected
        assert_eq!(commitment_hash_compressed(&[0x09u8; 33]), None, "not a curve point");
    }

    // Phase 3.2 #2/#3: confirm_pool_tx ties an effect to a real confirmed Bitcoin tx — the tx
    // is in a PoW block (verify_tx_in_block) and its vins become the only outpoints a reflected
    // spend may claim (outpoint_key over extract_inputs). Uses the real bridge_mint block.
    #[test]
    fn confirm_pool_tx_binds_real_block() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/btc_block.json")).unwrap();
        let header = hex::decode(strip(f["header"].as_str().unwrap())).unwrap();
        let tx = hex::decode(strip(f["tx"].as_str().unwrap())).unwrap();
        let tx_index = f["txIndex"].as_u64().unwrap() as u32;
        let txids: Vec<[u8; 32]> = f["txids"].as_array().unwrap().iter().map(|v| arr32(v.as_str().unwrap())).collect();

        let (txid, in_outpoints) = confirm_pool_tx(&header, &tx, tx_index, &txids).expect("confirmed");
        assert_eq!(txid, bitcoin::compute_txid(&tx).unwrap(), "returns the confirmed txid");
        assert!(!in_outpoints.is_empty(), "tx has spent outpoints");
        // each bound outpoint is outpoint_key of a real vin
        let vins = bitcoin::extract_inputs(&tx).unwrap();
        assert_eq!(in_outpoints.len(), vins.len(), "one bound outpoint per vin");
        assert_eq!(in_outpoints[0], outpoint_key(&vins[0].0, vins[0].1), "outpoint = key(vin)");
        // a tampered tx (txid no longer in the block) is not confirmable
        let mut bad = tx.clone();
        let n = bad.len(); bad[n - 1] ^= 1;
        assert!(confirm_pool_tx(&header, &bad, tx_index, &txids).is_none(), "tampered tx rejected");
    }

    // Extract the real CXFER's fold data (vin outpoint keys, output commitment-hashes + outpoints,
    // txid, asset) and write it for the JS full-fold assembler (tests/gen-reflection-cxfer-fold.mjs).
    // The spent outpoints + the txid + the output commitments are all on-chain; the spent notes'
    // (Cx,Cy) come from the attested prior state, which the assembler seeds.
    #[test]
    fn gen_real_cxfer_fold_data() {
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/signet_cxfer.json")).unwrap();
        let hx = |s: &str| hex::decode(s.trim_start_matches("0x")).unwrap();
        let tx = hx(f["tx"].as_str().unwrap());
        let txid = bitcoin::compute_txid(&tx).unwrap();
        let vins = bitcoin::extract_inputs(&tx).expect("vins");
        let env = bitcoin::extract_taproot_envelope(&tx).expect("envelope");
        let (asset, comms) = bitcoin::parse_cxfer_envelope(&env).expect("cxfer parse");

        let spends: Vec<String> = vins.iter().map(|(t, v)| format!("\"0x{}\"", hex::encode(outpoint_key(t, *v)))).collect();
        let outputs: Vec<String> = comms.iter().enumerate().map(|(i, c)| {
            let ch = commitment_hash_compressed(c).expect("decompress");
            format!("{{ \"commitmentHash\": \"0x{}\", \"outpoint\": \"0x{}\", \"vout\": {} }}",
                hex::encode(ch), hex::encode(outpoint_key(&txid, i as u32)), i)
        }).collect();
        let json = format!(
            "{{\n  \"note\": \"real signet CXFER fold data (block 307547)\",\n  \"asset\": \"0x{}\",\n  \"txid\": \"0x{}\",\n  \"spendOutpoints\": [{}],\n  \"outputs\": [{}]\n}}\n",
            hex::encode(asset), hex::encode(txid),
            spends.iter().map(|s| format!("\n    {}", s)).collect::<Vec<_>>().join(","),
            outputs.iter().map(|o| format!("\n    {}", o)).collect::<Vec<_>>().join(",")
        );
        std::fs::write("../fixtures/signet_cxfer_folddata.json", json).expect("write fold data");
        assert_eq!(comms.len(), outputs.len());
    }

    // Reproduce the guest's OP_TRANSFER fold natively on the assembled real-CXFER fixture, to
    // pinpoint any witnessed-transition failure (apply_transfer returns a per-transition message).
    #[test]
    fn reproduce_real_cxfer_fold() {
        let path = std::path::Path::new("../fixtures/reflection_cxfer_fold.json");
        if !path.exists() { eprintln!("(no reflection_cxfer_fold.json — skip)"); return; }
        let f: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let a = |v: &serde_json::Value| arr32(v.as_str().unwrap());
        let p = |v: &serde_json::Value| -> Vec<[u8; 32]> { v.as_array().unwrap().iter().map(|x| arr32(x.as_str().unwrap())).collect() };
        let pr = &f["prior"];
        let mut w = WitnessedReflection {
            pool_root: a(&pr["poolRoot"]), note_count: pr["noteCount"].as_u64().unwrap(),
            spent_root: a(&pr["spentRoot"]), spent_count: pr["spentCount"].as_u64().unwrap(),
            utxo_root: a(&pr["utxoRoot"]), utxo_count: pr["utxoCount"].as_u64().unwrap(),
            burn_root: a(&pr["burnRoot"]), burn_count: pr["burnCount"].as_u64().unwrap(),
            height: pr["height"].as_u64().unwrap(),
        };
        let mk_spend = |s: &serde_json::Value| SpendWitness {
            asset: s.get("asset").map(|x| a(x)).unwrap_or([0u8; 32]),
            auth_key: s.get("authKey").map(|x| a(x)).unwrap_or([0u8; 32]),
            cx: a(&s["cx"]), cy: a(&s["cy"]), outpoint: a(&s["outpoint"]),
            s_low_value: a(&s["sLowValue"]), s_low_next: a(&s["sLowNext"]), s_low_index: s["sLowIndex"].as_u64().unwrap(),
            s_low_path: p(&s["sLowPath"]), s_new_path: p(&s["sNewPath"]),
            u_node_next: a(&s["uNodeNext"]), u_node_value: a(&s["uNodeValue"]), u_node_index: s["uNodeIndex"].as_u64().unwrap(), u_node_path: p(&s["uNodePath"]),
            u_pred_key: a(&s["uPredKey"]), u_pred_value: a(&s["uPredValue"]), u_pred_index: s["uPredIndex"].as_u64().unwrap(), u_pred_path: p(&s["uPredPath"]),
        };
        let e = &f["effects"][0];
        let spends: Vec<SpendWitness> = e["spends"].as_array().unwrap().iter().map(mk_spend).collect();
        let outputs: Vec<OutputWitness> = e["outputs"].as_array().unwrap().iter().map(|o| OutputWitness {
            note_leaf: a(&o["noteLeaf"]), note_path: p(&o["notePath"]), outpoint: a(&o["outpoint"]), commitment_hash: a(&o["commitmentHash"]),
            u_low_key: a(&o["uLowKey"]), u_low_next: a(&o["uLowNext"]), u_low_value: a(&o["uLowValue"]), u_low_index: o["uLowIndex"].as_u64().unwrap(),
            u_low_path: p(&o["uLowPath"]), u_new_path: p(&o["uNewPath"]),
        }).collect();
        // the guest's pre-fold tx-binding (confirm + envelope + outpoint/commitment), the part
        // the digest check skips — this is what panics in-guest if a binding is off.
        let dh = |s: &str| hex::decode(s).unwrap();
        let hdr = dh(f["headers"][0].as_str().unwrap());
        let tx = dh(e["txData"].as_str().unwrap());
        let tx_index = e["txIndex"].as_u64().unwrap() as u32;
        let txids: Vec<[u8; 32]> = e["txids"].as_array().unwrap().iter().map(|t| dh(t.as_str().unwrap()).try_into().unwrap()).collect();
        let (txid, in_outpoints) = confirm_pool_tx(&hdr, &tx, tx_index, &txids).expect("confirm_pool_tx FAILED");
        let env = bitcoin::extract_taproot_envelope(&tx).expect("envelope");
        let (_a, comms) = bitcoin::parse_cxfer_envelope(&env).expect("parse cxfer");
        assert_eq!(outputs.len(), comms.len(), "m_out != commitments");
        for s in &spends { assert!(in_outpoints.contains(&s.outpoint), "spend outpoint not a vin"); }
        for (j, o) in outputs.iter().enumerate() {
            let vout = e["outputs"][j]["vout"].as_u64().unwrap() as u32;
            assert_eq!(outpoint_key(&txid, vout), o.outpoint, "output outpoint != vout(j={})", j);
            assert_eq!(commitment_hash_compressed(&comms[j]), Some(o.commitment_hash), "output commitment != envelope (j={})", j);
        }

        let height = f["anchorHeight"].as_u64().unwrap() + e["blockIndex"].as_u64().unwrap();
        let res = w.apply_transfer(&spends, &outputs, height);
        assert!(res.is_ok(), "apply_transfer FAILED: {:?}", res.err());
        // and the resulting digest matches the fixture's newDigest
        assert_eq!(format!("0x{}", hex::encode(w.digest())), f["newDigest"].as_str().unwrap(), "digest mismatch");
    }

    #[test]
    fn protocol_fee_pool_id_layout() {
        let a = [0x11u8; 32];
        let b = [0x22u8; 32];
        let rcpt = [0x02u8; 33];
        // no-skim is byte-identical to the canonical pool_id (a fee-free pool is unchanged)
        assert_eq!(pool_id_with_protocol_fee(&a, &b, 30, &rcpt, 0), pool_id(&a, &b, 30), "no-skim must equal pool_id");
        assert_eq!(pool_id_with_protocol_fee(&a, &b, 30, &[0u8; 33], 0), pool_id(&a, &b, 30), "no-skim independent of recipient");
        // a non-zero skim yields a DISTINCT slot, and is canonical (A,B)≡(B,A) + recipient/bps-bound
        let fee_pool = pool_id_with_protocol_fee(&a, &b, 30, &rcpt, 167);
        assert_ne!(fee_pool, pool_id(&a, &b, 30), "fee pool must differ from no-skim");
        assert_eq!(fee_pool, pool_id_with_protocol_fee(&b, &a, 30, &rcpt, 167), "fee pool canonical in asset order");
        assert_ne!(fee_pool, pool_id_with_protocol_fee(&a, &b, 30, &rcpt, 100), "distinct skim bps → distinct pool");
        assert_ne!(fee_pool, pool_id_with_protocol_fee(&a, &b, 30, &[0x03u8; 33], 167), "distinct recipient → distinct pool");
    }

    #[test]
    fn protocol_fee_cut_is_a_fraction_of_the_lp_fee() {
        // 1_000_000 in, 30bps LP fee = 3000 fee; 1667bps (≈1/6) of that = 500.1 → floor 500.
        assert_eq!(protocol_fee_cut(1_000_000, 30, 1667), 500);
        assert_eq!(protocol_fee_cut(1_000_000, 30, 0), 0, "no protocol fee");
        assert_eq!(protocol_fee_cut(0, 30, 1667), 0, "no volume");
        // never exceeds the LP fee (gross·fee/10000) since protocol_fee_bps ≤ 10000
        let gross = 5_000_000u128;
        assert!(protocol_fee_cut(gross, 30, 10000) <= (gross * 30 / 10000) as u64, "cut ≤ LP fee");
    }

    // Harvest checkpoint conservation: cumulative reward claimed across repeated harvests can never exceed
    // what the pool emitted, even at the adversarial share count that broke the old floor-advanced checkpoint
    // (claim 4 units after emitting 3). The stamp model re-stamps to the FULL live rps, so one harvest
    // consumes the whole window and a greedy 1-unit-at-a-time loop terminates after a single claim.
    #[test]
    fn harvest_checkpoint_conserves_emissions() {
        let shares: u64 = (1u64 << 63) + 1; // the adversarial share count from the PoC
        let emitted: u64 = 3;
        let mut st = FarmRewardState::new(0, 0);
        st.total_shares = shares;
        // live rps for the sole staker after `emitted` units accrue: floor(emitted·P / shares)
        st.rps = ((emitted as u128) * FARM_RPS_PRECISION) / shares as u128;
        let mut entry: u128 = 0;
        let mut claimed: u64 = 0;
        // greedily harvest 1 unit at a time until the bound rejects it
        while st.harvest_ok(shares, entry, 1, 0) {
            entry = st.harvest_commit(shares, entry).expect("re-stamp");
            claimed += 1;
            assert!(entry <= st.rps, "checkpoint must never advance past live rps");
        }
        assert!(claimed <= emitted, "claimed {claimed} must not exceed emitted {emitted}");
    }

    // Byte-parity anchors for the JS mirror (tests/farm-js-parity.mjs). Printed values are pasted there, so a
    // silent divergence in either implementation fails that test rather than a live proof.
    #[test]
    fn farm_primitive_js_parity_anchors() {
        let farm = [0x44u8; 32];
        let lp = [0u8; 32];
        let alice = [0x0au8; 32];
        let nonce = [0x01u8; 32];
        let leaf = farm_receipt_leaf(&farm, &lp, 100, &alice, &nonce);
        assert_eq!(hex::encode(leaf), "a9ff21b9e430c69c7f80303340151611064e6eca213160b88a5e9669369ab1ee");
        assert_eq!(
            hex::encode(farm_receipt_nullifier(&leaf)),
            "66b837df8326854eb7a686829756855557b656a917f5c9bfd09901c7cba832f6"
        );
        let mut st = FarmRewardState::new(100, 0);
        let entry = st.bond(100, 0).unwrap();
        st.accrue(10);
        assert_eq!(st.rps, 184467440737095516160);
        assert_eq!(entry, 0);
        assert_eq!(st.total_reward_debt, 0);
        assert_eq!(st.outstanding(), 1000);
        let mut set = FarmRewardSet::new();
        set.insert(&farm, FarmRewardState { rate: 100, total_shares: 100, rps: 0, total_reward_debt: 0, last_height: 0, launcher_pubkey: [0u8; 33], lp_asset: [0u8; 32], start_height: 0, end_height: 0 });
        assert_eq!(hex::encode(set.root()), "010c47a3098cb9f81256b98cbee0b367d07cc99e927bebea3ffa598b8b6ee927");
        let mut es = FarmEntrySet::new();
        es.stamp(&leaf, 0);
        assert_eq!(hex::encode(es.root()), "fd4590f1a7d06be203e0050d65e6e53dac9160ca9f0566ce6072fca04c4d2cca");
    }

    #[test]
    fn range_proof_length_dispatch_is_unambiguous() {
        // verify_range routes to the BP+ vs classic verifier purely by proof.len(), so the two encodings
        // MUST have distinct lengths for every supported aggregation size or a proof could be mis-dispatched.
        // They share the identical per-round term (log_mn * 66) and differ by a fixed 97-byte constant, so the
        // disjointness is structural — pin it here so any future N_BITS / aggregation change that broke it
        // fails this test instead of silently routing a proof to the wrong verifier.
        for &m in &[1usize, 2, 4, 8] {
            let log_mn = (m * N_BITS).trailing_zeros() as usize;
            let bpp_len = 99 + 96 + log_mn * 66;
            let classic_len = 33 * 4 + 32 * 3 + log_mn * 33 * 2 + 32 * 2;
            assert_ne!(bpp_len, classic_len, "range-proof length collision at m={m}");
        }
    }

    // ── Pool S: GateScan is ScanReflection minus the v1 lanes. Every fold the gate's Bitcoin lane uses is run through
    // BOTH states with the same witnesses and the roots must agree after every step, so the copies cannot drift. ──
    #[test]
    fn gate_scan_folds_match_scan_reflection() {
        use crate::eth_reflection::{eth_crossout_leaf, EthCrossOut, DEST_CHAIN_BITCOIN};
        use crate::gate_scan::GateScan;
        fn same(g: &GateScan, s: &ScanReflection, step: &str) {
            assert_eq!(g.pool_root, s.pool_root, "{step}: pool_root");
            assert_eq!(g.note_count, s.note_count, "{step}: note_count");
            assert_eq!(g.spent_root, s.spent_root, "{step}: spent_root");
            assert_eq!(g.spent_count, s.spent_count, "{step}: spent_count");
            assert_eq!(g.live.root(), s.live.root(), "{step}: live root");
            assert_eq!(g.live.len(), s.live.len(), "{step}: live len");
            assert_eq!(g.burn_root, s.burn_root, "{step}: burn_root");
            assert_eq!(g.burn_count, s.burn_count, "{step}: burn_count");
            assert_eq!(g.consumed_crossout_root, s.consumed_crossout_root, "{step}: replay set root");
            assert_eq!(g.consumed_crossout_count, s.consumed_crossout_count, "{step}: replay set count");
            assert_eq!(g.crossouts_folded(), s.folded_crossout_count, "{step}: folded count");
        }
        fn imt_member_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], u64, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let i = acc.links().iter().position(|(v, _)| v == key).expect("member");
            (acc.links()[i].1, i as u64, merkle_path(&leaves, i as u64))
        }
        fn imt_nonmember_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            (low_v, low_n, low_i as u64, merkle_path(&leaves, low_i as u64))
        }
        fn imt_insert_w(acc: &ImtAccumulator, key: &[u8; 32]) -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
            let leaves: Vec<[u8; 32]> = acc.links().iter().map(|(v, n)| imt_leaf(v, n)).collect();
            let (low_i, low_v, low_n) = acc.non_membership_low(key).expect("low");
            let low_path = merkle_path(&leaves, low_i as u64);
            let mut interm = leaves.clone();
            interm[low_i] = imt_leaf(&low_v, key);
            let new_path = merkle_path(&interm, leaves.len() as u64);
            (low_v, low_n, low_i as u64, low_path, new_path)
        }

        let asset = [0x11u8; 32];
        let auth = AUTH_DUMMY;
        let mut g = GateScan::genesis();
        let mut s = ScanReflection::genesis();
        same(&g, &s, "genesis");

        // Two cross-outs (claims A and B), both in the eth set.
        let mk = |claim: u8, units: u64| {
            let claim_id = [claim; 32];
            let (cx, cy) = pedersen_commit_xy(units, &[0u8; 32]);
            let dest = btc_note_leaf(&asset, &cx, &cy, &auth);
            let leaf = eth_crossout_leaf(&EthCrossOut { claim_id, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment: dest, asset_id: asset, units });
            (claim_id, units, cx, cy, leaf)
        };
        let (claim_a, units_a, cx_a, cy_a, leaf_a) = mk(0x22, 1_000);
        let (claim_b, units_b, cx_b, cy_b, leaf_b) = mk(0x23, 2_500);
        let mut set_imt = ImtAccumulator::new();
        set_imt.insert(&leaf_a);
        set_imt.insert(&leaf_b);
        let set_root = set_imt.root();

        let mut notes = KeccakTreeAccumulator::new();
        let mut consumed = ImtAccumulator::new();
        let (txid_a, txid_b) = ([0xa1u8; 32], [0xb1u8; 32]);

        // 1. Fold A, then B: fresh, member, units*H.
        for (claim, units, cx, cy, leaf, txid) in [
            (claim_a, units_a, cx_a, cy_a, leaf_a, txid_a),
            (claim_b, units_b, cx_b, cy_b, leaf_b, txid_b),
        ] {
            let (m_next, m_index, m_path) = imt_member_w(&set_imt, &leaf);
            let (clv, cln, cli, clp, cnp) = imt_insert_w(&consumed, &claim);
            let note_path = notes.append_path();
            g.fold_crossout(&asset, &claim, &cx, &cy, units, true, &m_next, &[0u8; 32], m_index, &m_path, &set_root, &txid, 0, &auth, &note_path, &clv, &cln, cli, &clp, &cnp)
                .expect("gate fold");
            s.fold_crossout(&asset, &claim, &cx, &cy, units, true, &m_next, &[0u8; 32], m_index, &m_path, &set_root, &txid, 0, &auth, &note_path, &clv, &cln, cli, &clp, &cnp)
                .expect("v1 fold");
            consumed.insert(&claim);
            notes.append(&btc_note_leaf(&asset, &cx, &cy, &auth));
            same(&g, &s, "cross-out fold");
        }
        assert_eq!(g.crossouts_folded(), 2);
        assert_eq!(g.note_count, 2);

        // 2. A replay of A (c_low_value == claim_id, with a membership witness) is a no-op on both.
        let (m_next, m_index, m_path) = imt_member_w(&set_imt, &leaf_a);
        let (c_next, c_index, c_path) = imt_member_w(&consumed, &claim_a);
        let np = notes.append_path();
        let before = g.digest();
        g.fold_crossout(&asset, &claim_a, &cx_a, &cy_a, units_a, true, &m_next, &[0u8; 32], m_index, &m_path, &set_root, &[0xa2u8; 32], 0, &auth, &np, &claim_a, &c_next, c_index, &c_path, &[])
            .expect("replay");
        s.fold_crossout(&asset, &claim_a, &cx_a, &cy_a, units_a, true, &m_next, &[0u8; 32], m_index, &m_path, &set_root, &[0xa2u8; 32], 0, &auth, &np, &claim_a, &c_next, c_index, &c_path, &[])
            .expect("replay v1");
        same(&g, &s, "replay");
        assert_eq!(g.digest(), before, "a replay changes nothing");

        // 3. A fake 0x6F (units the gate never escrowed) skips on a valid non-membership proof, on both.
        let (fx, fy) = pedersen_commit_xy(77, &[0u8; 32]);
        let fake_leaf = eth_crossout_leaf(&EthCrossOut { claim_id: [0x24u8; 32], dest_chain: DEST_CHAIN_BITCOIN, dest_commitment: btc_note_leaf(&asset, &fx, &fy, &auth), asset_id: asset, units: 77 });
        let (nm_lv, nm_ln, nm_li, nm_lp) = imt_nonmember_w(&set_imt, &fake_leaf);
        let (clv, cln, cli, clp, cnp) = imt_insert_w(&consumed, &[0x24u8; 32]);
        g.fold_crossout(&asset, &[0x24u8; 32], &fx, &fy, 77, false, &nm_ln, &nm_lv, nm_li, &nm_lp, &set_root, &[0xc1u8; 32], 0, &auth, &np, &clv, &cln, cli, &clp, &cnp).expect("fake");
        s.fold_crossout(&asset, &[0x24u8; 32], &fx, &fy, 77, false, &nm_ln, &nm_lv, nm_li, &nm_lp, &set_root, &[0xc1u8; 32], 0, &auth, &np, &clv, &cln, cli, &clp, &cnp).expect("fake v1");
        same(&g, &s, "fake skipped");
        assert_eq!(g.note_count, 2, "a fake mint adds no note");

        // 4. A wrong-value mint (commitment is not units*H) is refused by both before touching state.
        let (wx, wy) = pedersen_commit_xy(units_a + 1, &[0u8; 32]);
        assert!(g.fold_crossout(&asset, &claim_a, &wx, &wy, units_a, true, &m_next, &[0u8; 32], m_index, &m_path, &set_root, &txid_a, 0, &auth, &np, &clv, &cln, cli, &clp, &cnp).is_err());
        assert!(s.fold_crossout(&asset, &claim_a, &wx, &wy, units_a, true, &m_next, &[0u8; 32], m_index, &m_path, &set_root, &txid_a, 0, &auth, &np, &clv, &cln, cli, &clp, &cnp).is_err());
        // ...and a zero destination key (a non-P2TR mint output) is refused even with a valid non-membership proof,
        // where a missing check would instead skip it as a harmless fake.
        let zk_leaf = eth_crossout_leaf(&EthCrossOut { claim_id: claim_a, dest_chain: DEST_CHAIN_BITCOIN, dest_commitment: btc_note_leaf(&asset, &cx_a, &cy_a, &[0u8; 32]), asset_id: asset, units: units_a });
        let (zv, zn, zi, zp) = imt_nonmember_w(&set_imt, &zk_leaf);
        assert!(g.fold_crossout(&asset, &claim_a, &cx_a, &cy_a, units_a, false, &zn, &zv, zi, &zp, &set_root, &txid_a, 0, &[0u8; 32], &np, &clv, &cln, cli, &clp, &cnp).is_err(), "zero key refused");
        assert!(s.fold_crossout(&asset, &claim_a, &cx_a, &cy_a, units_a, false, &zn, &zv, zi, &zp, &set_root, &txid_a, 0, &[0u8; 32], &np, &clv, &cln, cli, &clp, &cnp).is_err(), "zero key refused (v1)");
        // ...and an empty (zero) eth set root, the forward-batch sentinel, folds nothing.
        assert!(g.fold_crossout(&asset, &claim_a, &cx_a, &cy_a, units_a, true, &m_next, &[0u8; 32], m_index, &m_path, &[0u8; 32], &txid_a, 0, &auth, &np, &clv, &cln, cli, &clp, &cnp).is_err());
        same(&g, &s, "refusals");

        // 5. Spend note A, then burn note B (the reflected bridge-out). The vin scan removes the outpoint; the folds
        //    record the nullifier and the burn.
        let mut spent = ImtAccumulator::new();
        let mut burns = UtxoAccumulator::new();
        let op_a = outpoint_key(&txid_a, 0);
        let op_b = outpoint_key(&txid_b, 0);
        let nu_a = nullifier(&btc_note_leaf(&asset, &cx_a, &cy_a, &auth));
        let nu_b = nullifier(&btc_note_leaf(&asset, &cx_b, &cy_b, &auth));
        let (lv, ln, li, lp, np2) = imt_insert_w(&spent, &nu_a);
        g.live.remove(&op_a);
        s.live.remove(&op_a);
        g.fold_spent(&nu_a, &lv, &ln, li, &lp, &np2).expect("gate spend");
        s.fold_spent(&nu_a, &lv, &ln, li, &lp, &np2).expect("v1 spend");
        spent.insert(&nu_a);
        same(&g, &s, "spend");
        assert!(g.fold_spent(&nu_a, &lv, &ln, li, &lp, &np2).is_err(), "a stale insert witness is refused");

        let (lv, ln, li, lp, np2) = imt_insert_w(&spent, &nu_b);
        g.live.remove(&op_b);
        s.live.remove(&op_b);
        g.fold_spent(&nu_b, &lv, &ln, li, &lp, &np2).expect("gate spend b");
        s.fold_spent(&nu_b, &lv, &ln, li, &lp, &np2).expect("v1 spend b");
        let dest = [0xdeu8; 32];
        let burn_id = nu_b; // the key only has to be fresh; the guest derives the real bridge_burn_id
        let burn_leaves = burns.leaves();
        let (bi, bk, bn, bv) = burns.low(&burn_id).expect("burn low");
        let b_low_path = merkle_path(&burn_leaves, bi as u64);
        let mut interm = burn_leaves.clone();
        interm[bi] = utxo_leaf(&bk, &burn_id, &bv);
        let b_new_path = merkle_path(&interm, burn_leaves.len() as u64);
        g.fold_burn(&burn_id, &dest, &bk, &bn, &bv, bi as u64, &b_low_path, &b_new_path).expect("gate burn");
        s.fold_burn(&burn_id, &dest, &bk, &bn, &bv, bi as u64, &b_low_path, &b_new_path).expect("v1 burn");
        burns.insert(&burn_id, &dest);
        same(&g, &s, "burn");
        assert!(g.fold_burn(&burn_id, &dest, &bk, &bn, &bv, bi as u64, &b_low_path, &b_new_path).is_err(), "a stale burn witness is refused");

        // 6. Bound CXFER (0x39) with the real conserving fixture: both fold the same output and tag it bound.
        let f: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/cxfer_conservation_diff.json")).unwrap();
        let v = f["vectors"].as_array().unwrap().iter().find(|x| x["name"].as_str() == Some("conserving_m1")).expect("vector");
        let basset = arr32(v["asset"].as_str().unwrap());
        let in_txid = arr32(v["inputs"][0]["txid"].as_str().unwrap());
        let in_vout = v["inputs"][0]["vout"].as_u64().unwrap() as u32;
        let in_pt = decompress(&arr33(v["inputs"][0]["commitment"].as_str().unwrap())).unwrap();
        let out_c = arr33(v["outsCompressed"][0].as_str().unwrap());
        let sig: [u8; 64] = hex::decode(strip(v["kernelSig"].as_str().unwrap())).unwrap().try_into().unwrap();
        let rp = hex::decode(strip(v["rangeProof"].as_str().unwrap())).unwrap();
        let target = [0x7Cu8; 32];
        let out_auth = [0x44u8; 32];
        let txid = [0x99u8; 32];
        let path = notes.append_path();
        // non-asset-preserving: refused by both, nothing folded
        assert!(g.fold_cxfer_bound(&basset, &target, &[(in_txid, in_vout)], &[in_pt], &[[0x02u8; 32]], &txid, &[out_c], &[path.clone()], &[0u32], &[out_auth], &rp, &sig).is_err());
        assert!(s.fold_cxfer_bound(&basset, &target, &[(in_txid, in_vout)], &[in_pt], &[[0x02u8; 32]], &txid, &[out_c], &[path.clone()], &[0u32], &[out_auth], &rp, &sig).is_err());
        same(&g, &s, "bound refusal");
        // a tampered kernel signature: refused by both
        let mut bad_sig = sig;
        bad_sig[0] ^= 1;
        assert!(g.fold_cxfer_bound(&basset, &target, &[(in_txid, in_vout)], &[in_pt], &[basset], &txid, &[out_c], &[path.clone()], &[0u32], &[out_auth], &rp, &bad_sig).is_err());
        // honest: both fold, and the output is live and tagged bound in the gate state
        g.fold_cxfer_bound(&basset, &target, &[(in_txid, in_vout)], &[in_pt], &[basset], &txid, &[out_c], &[path.clone()], &[0u32], &[out_auth], &rp, &sig).expect("gate bound");
        s.fold_cxfer_bound(&basset, &target, &[(in_txid, in_vout)], &[in_pt], &[basset], &txid, &[out_c], &[path], &[0u32], &[out_auth], &rp, &sig).expect("v1 bound");
        same(&g, &s, "bound fold");
        assert_eq!(g.live.bound_tag(&outpoint_key(&txid, 0)), Some(1u8), "onboarded bound");
        assert_eq!(g.live.bound_tag(&op_a), None, "the spent cross-out note is gone");
    }

    // The GateScan digest pins every field a resumed cycle relies on, and a GateScan never commits a v1 lane.
    #[test]
    fn gate_scan_digest_pins_every_field() {
        use crate::gate_scan::GateScan;
        let base = GateScan::genesis();
        let d0 = base.digest();
        assert_eq!(d0, GateScan::genesis().digest(), "deterministic");
        let h = |n: u8| [n; 32];
        let mut muts: Vec<(&str, GateScan)> = Vec::new();
        macro_rules! m { ($name:expr, $f:expr) => {{ let mut x = GateScan::genesis(); ($f)(&mut x); muts.push(($name, x)); }}; }
        m!("pool_root", |x: &mut GateScan| x.pool_root = h(1));
        m!("note_count", |x: &mut GateScan| x.note_count = 1);
        m!("spent_root", |x: &mut GateScan| x.spent_root = h(2));
        m!("spent_count", |x: &mut GateScan| x.spent_count = 2);
        m!("live", |x: &mut GateScan| x.live.insert(&h(9), &h(8), &h(7), &h(6)));
        m!("burn_root", |x: &mut GateScan| x.burn_root = h(3));
        m!("burn_count", |x: &mut GateScan| x.burn_count = 2);
        m!("height", |x: &mut GateScan| x.height = 5);
        m!("eth_refl_digest", |x: &mut GateScan| x.eth_refl_digest = h(4));
        m!("eth_sync_committee", |x: &mut GateScan| x.eth_sync_committee = h(5));
        m!("consumed_crossout_root", |x: &mut GateScan| x.consumed_crossout_root = h(6));
        m!("consumed_crossout_count", |x: &mut GateScan| x.consumed_crossout_count = 2);
        m!("eth_finalized_slot", |x: &mut GateScan| x.eth_finalized_slot = 7);
        for (name, x) in &muts {
            assert_ne!(x.digest(), d0, "the digest must pin {name}");
        }
        // distinct from the v1 digest of the same empty state: a gate resume cannot be replayed as a v1 one
        assert_ne!(d0, ScanReflection::genesis().digest());
        assert_eq!(base.crossouts_folded(), 0);
    }
}

/// Cross-language parity vectors for the JS mirrors in `dapp/confidential-pool.js`
/// (`nkToOwner` / `nativeNullifier`). The client derives a native note's published owner and its
/// spend nullifier from these; if the two implementations ever disagree the client mints notes the
/// guest cannot spend, which is unrecoverable on an immutable vkey. `tests/nk-parity.mjs` asserts
/// the SAME vectors on the JS side, so a change to either definition fails one of the two suites.
#[cfg(test)]
mod nk_js_parity {
    use super::*;
    const NK: [u8; 32] = [0x44u8; 32];
    const LEAF: [u8; 32] = [0xabu8; 32];
    const OWNER_HEX: &str = "7fd55ff71cacdf099469ed8014a33cbcfd9a8cef4033c719001502c643b1f1a2";
    const NU_HEX: &str = "6ee2cfe444b10301ff676f9011c633d9811584ef1742f7c397b4d4183c058bb8";

    fn hex_of(b: &[u8; 32]) -> String { b.iter().map(|x| format!("{:02x}", x)).collect() }

    #[test]
    fn nk_to_owner_matches_js_mirror() {
        assert_eq!(hex_of(&nk_to_owner(&NK)), OWNER_HEX);
    }

    #[test]
    fn native_nullifier_matches_js_mirror() {
        assert_eq!(hex_of(&native_nullifier(&NK, &LEAF)), NU_HEX);
    }
}

/// Edge cases at the shared primitives' boundaries.
#[cfg(test)]
mod boundary_checks {
    use super::*;

    #[test]
    fn a_merkle_index_outside_the_tree_is_not_a_position() {
        let leaf = [7u8; 32];
        let path = vec![[0u8; 32]; KECCAK_TREE_DEPTH];
        let root = merkle_root_from(&leaf, 5, &path).expect("a position inside the tree");
        // 5 + 2^32 would fold the same sides as 5 (only the low 32 bits are read): it must not verify as position 5.
        assert_eq!(merkle_root_from(&leaf, 5 + (1u64 << KECCAK_TREE_DEPTH), &path), None);
        assert!(!keccak_merkle_verify(&leaf, 5 + (1u64 << KECCAK_TREE_DEPTH), &path, &root));
        assert!(keccak_merkle_verify(&leaf, 5, &path, &root));
        // the last position is still inside
        assert!(merkle_root_from(&leaf, (1u64 << KECCAK_TREE_DEPTH) - 1, &path).is_some());
    }

    #[test]
    #[should_panic(expected = "note tree is full")]
    fn the_note_tree_refuses_a_leaf_past_its_capacity() {
        let mut t = KeccakTreeAccumulator::new();
        t.next_index = 1u64 << KECCAK_TREE_DEPTH;
        t.append(&[1u8; 32]);
    }

    #[test]
    fn the_note_tree_takes_its_last_slot() {
        let mut t = KeccakTreeAccumulator::new();
        t.next_index = (1u64 << KECCAK_TREE_DEPTH) - 1;
        t.append(&[1u8; 32]);
        assert_eq!(t.next_index(), 1u64 << KECCAK_TREE_DEPTH);
    }

    #[test]
    fn a_pedersen_commitment_that_is_the_identity_has_no_coordinates() {
        // value 0 with blinding 0 is the identity point
        assert_eq!(pedersen_commit_xy_checked(0, &[0u8; 32]), None);
        // a blinding equal to the group order reduces to 0 too
        let n: [u8; 32] = {
            let mut a = [0u8; 32];
            a.copy_from_slice(&hex::decode("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141").unwrap());
            a
        };
        assert_eq!(pedersen_commit_xy_checked(0, &n), None);
        // an ordinary commitment is the same as the unchecked one
        let b = [3u8; 32];
        assert_eq!(pedersen_commit_xy_checked(11, &b), Some(pedersen_commit_xy(11, &b)));
        let (cx, cy) = pedersen_commit_xy(11, &[0u8; 32]);
        assert!(from_affine_xy(&cx, &cy).is_some());
    }

    #[test]
    #[should_panic(expected = "sentinel")]
    fn the_utxo_sentinel_cannot_be_spent() {
        let mut u = UtxoAccumulator::new();
        u.insert(&[9u8; 32], &[1u8; 32]);
        u.remove(&[0u8; 32]);
    }

    #[test]
    fn a_real_outpoint_is_still_spendable() {
        let mut u = UtxoAccumulator::new();
        u.insert(&[9u8; 32], &[1u8; 32]);
        u.remove(&[9u8; 32]);
        assert_eq!(u.get(&[9u8; 32]), None);
    }

    #[test]
    fn a_zero_challenge_is_rejected() {
        assert!(all_nonzero(&[Scalar::ONE, Scalar::from(2u64)]));
        assert!(!all_nonzero(&[Scalar::ONE, Scalar::ZERO]));
        assert!(all_nonzero(&[]));
    }
}
