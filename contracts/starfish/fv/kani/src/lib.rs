#![allow(unexpected_cfgs)]

use tacit_block_v2::{BlockIn, NfMember, NfWitness, SpendData, State, STATE_LEN};

/// The harnesses are compiled by Kani. Kani treats an arbitrary fixed-size
/// byte array as symbolic input and reports a panic if a decoder indexes
/// beyond its checked boundary.
#[cfg(kani)]
#[kani::proof]
#[kani::unwind(2)]
fn state_decoder_is_total_for_short_inputs() {
    let bytes: [u8; 64] = kani::any();
    assert!(State::from_bytes(&bytes).is_none());
}

#[cfg(kani)]
#[kani::proof]
#[kani::unwind(3)]
fn witness_decoders_are_total_for_short_inputs() {
    let bytes: [u8; 64] = kani::any();
    let _ = NfWitness::from_bytes(&bytes);
    let _ = NfMember::from_bytes(&bytes);
    let _ = SpendData::from_bytes(&bytes);
}

#[cfg(kani)]
#[kani::proof]
#[kani::unwind(2)]
fn block_decoder_is_total_for_short_inputs() {
    let bytes: [u8; 128] = kani::any();
    let _ = BlockIn::from_bytes(&bytes);
}

#[cfg(kani)]
#[kani::proof]
fn state_length_is_fixed() {
    assert_eq!(STATE_LEN, 2264);
}

// ──────────────────── S1: the spend AIR's value constraints (conservation and range) ────────────────────
//
// The transcription in fv/s1/balance.rs is the AIR's last-row balance and limb range constraints as integer arithmetic modulo
// KoalaBear's P; the test `fv_s1::the_transcription_is_the_airs` (spend crate, cfg(test)) checks it against `SpendAir::eval` on real
// traces. These harnesses prove, for every assignment, that the constraints imply the intended relation over the integers.

#[allow(dead_code)]
mod balance {
    include!("../../s1/balance.rs");
}

/// A field cell: any element of KoalaBear.
#[cfg(kani)]
fn cell() -> u64 {
    let x: u64 = kani::any();
    kani::assume(x < balance::P);
    x
}

/// Checks that the balance constraints (with carry cells that are bits, and the given limbs) imply inputs + deposit = outputs + exit
/// + fee over the integers. `drop_top` leaves out the last residue (a mutant AIR).
#[cfg(kani)]
fn s1_balance(cb_are_bits: bool, drop_top: bool) {
    use balance::*;
    // two input and two output values, as the range constraints leave them: four 16-bit limbs each
    let ins: [u64; 2] = [kani::any(), kani::any()];
    let outs: [u64; 2] = [kani::any(), kani::any()];
    let (dep, exit, fee): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    let l = |v: u64| limbs_of(v);
    // the running sum on the last row, as the AIR's acc recurrence leaves it: inputs +, outputs -, in the field
    let acc: [u64; 4] = core::array::from_fn(|k| md(l(ins[0])[k] as i128 + l(ins[1])[k] as i128 - l(outs[0])[k] as i128 - l(outs[1])[k] as i128));
    let cb: [u64; 9] = core::array::from_fn(|_| if cb_are_bits { kani::any::<bool>() as u64 } else { cell() });
    let r = balance_residues(&acc, &l(dep), &l(exit), &l(fee), &cb);
    kani::assume(r[0] == 0 && r[1] == 0 && r[2] == 0 && (drop_top || r[3] == 0));
    assert!(
        ins[0] as u128 + ins[1] as u128 + dep as u128 == outs[0] as u128 + outs[1] as u128 + exit as u128 + fee as u128,
        "S1: the balance constraints hold but value is not conserved"
    );
}

/// The reduction mod P, exactly, with the quotient chosen by the solver: x = q P + r with 0 <= r < P has one solution, so this is
/// `balance::md` itself for every x it is called with (the assert checks |x| < 2^20 P, which every residue here satisfies), written so
/// the solver's formula has no division.
#[cfg(kani)]
fn md_exact(x: i128) -> u64 {
    let p = balance::P as i128;
    assert!(-(p << 20) < x && x < (p << 20), "a residue's integer is within 2^20 P");
    let q: i32 = kani::any();
    kani::assume(-(1 << 21) < q && q < (1 << 21));
    let r = x - q as i128 * p;
    kani::assume(0 <= r && r < p);
    r as u64
}

/// S1 (conservation): over every u64 value of two inputs, two outputs, deposit, exit and fee, and every carry bit, the four balance
/// constraints imply in0 + in1 + dep = out0 + out1 + exit + fee over the integers.
#[cfg(kani)]
#[kani::proof]
#[kani::stub(balance::md, md_exact)]
fn s1_balance_implies_integer_conservation() {
    s1_balance(true, false);
}

/// S1 (conservation), the step the field carries: over every value and carry bit, the four balance residues being zero mod P means
/// the four limb equations hold over the integers (d0 = c0 2^16, d1 + c0 = c1 2^16, d2 + c1 = c2 2^16, d3 + c2 = 0): no such sum
/// comes near P, so zero mod P is zero. Multiplying the k-th by 2^(16k) and adding, the
/// carries cancel: sum_k d_k 2^(16k) = 0, which is in0 + in1 + dep - out0 - out1 - exit - fee = 0 over the integers.
/// (`s1_balance_implies_integer_conservation` asks the solver for that last sum too.)
#[cfg(kani)]
#[kani::proof]
#[kani::stub(balance::md, md_exact)]
fn s1_balance_limb_equations_hold_over_the_integers() {
    use balance::*;
    let ins: [u64; 2] = [kani::any(), kani::any()];
    let outs: [u64; 2] = [kani::any(), kani::any()];
    let (dep, exit, fee): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    let l = |v: u64| limbs_of(v);
    let acc: [u64; 4] = core::array::from_fn(|k| md(l(ins[0])[k] as i128 + l(ins[1])[k] as i128 - l(outs[0])[k] as i128 - l(outs[1])[k] as i128));
    let cb: [u64; 9] = core::array::from_fn(|_| kani::any::<bool>() as u64);
    let r = balance_residues(&acc, &l(dep), &l(exit), &l(fee), &cb);
    kani::assume(r == [0; 4]);
    let int_d = |k: usize| l(ins[0])[k] as i128 + l(ins[1])[k] as i128 - l(outs[0])[k] as i128 - l(outs[1])[k] as i128 + l(dep)[k] as i128 - l(exit)[k] as i128 - l(fee)[k] as i128;
    let c = |i: usize| (cb[3 * i] + 2 * cb[3 * i + 1] + 4 * cb[3 * i + 2]) as i128 - 3;
    let s = 1i128 << 16;
    assert!(int_d(0) == c(0) * s);
    assert!(int_d(1) + c(0) == c(1) * s);
    assert!(int_d(2) + c(1) == c(2) * s);
    assert!(int_d(3) + c(2) == 0);
}

/// Mutant: carry cells that are any field element (no bool constraint). Kani must find an imbalance.
#[cfg(kani)]
#[kani::proof]
#[kani::should_panic]
fn mutant_s1_carries_unconstrained() {
    s1_balance(false, false);
}

/// Mutant: the top limb's constraint dropped. Kani must find an imbalance.
#[cfg(kani)]
#[kani::proof]
#[kani::should_panic]
fn mutant_s1_top_limb_dropped() {
    s1_balance(true, true);
}

/// S1 (range): a cell whose bool constraint holds (b (1 - b) = 0 mod P) is 0 or 1. Checked for every one of KoalaBear's P elements
/// by enumeration (a complete check; a SAT encoding of the 62-bit product mod P did not finish in minutes).
#[cfg(test)]
#[test]
fn s1_bool_constraint_is_a_bit_for_every_element() {
    use balance::P;
    let mut roots = 0;
    for b in 0..P {
        if (b as u128 * ((1 + P - b) % P) as u128) % P as u128 == 0 {
            assert!(b <= 1, "a non-bit root: {b}");
            roots += 1;
        }
    }
    assert_eq!(roots, 2);
}

/// S1 (range): a limb cell equal (mod P) to sixteen bits' weighted sum is below 2^16, so a note's four limbs are its u64 value.
#[cfg(kani)]
#[kani::proof]
#[kani::unwind(17)]
fn s1_limb_is_16_bits() {
    let limb = cell();
    let bits: [u64; 16] = core::array::from_fn(|_| kani::any::<bool>() as u64);
    let (bools, sum) = balance::limb_residues(limb, &bits);
    kani::assume(sum == 0 && bools.iter().all(|r| *r == 0));
    assert!(limb < 1 << 16);
}

/// Mutant: a limb with no bit decomposition (only its sum constraint against unconstrained bit cells). Kani must find a limb past
/// 2^16.
#[cfg(kani)]
#[kani::proof]
#[kani::should_panic]
#[kani::unwind(17)]
fn mutant_s1_limb_bits_unconstrained() {
    let limb = cell();
    let bits: [u64; 16] = core::array::from_fn(|_| cell());
    let (_, sum) = balance::limb_residues(limb, &bits);
    kani::assume(sum == 0);
    assert!(limb < 1 << 16);
}
