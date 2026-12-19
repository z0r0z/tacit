#!/usr/bin/env bash
# S1 and B1 to B4, B6: every Kani harness one at a time, then the property tests. Run from anywhere; needs cargo-kani 0.68 on PATH.
# Each harness's result is one line in $OUT/summary.txt and its log in $OUT/log.<harness>. A `mutant_*` harness passes when Kani finds
# its counterexample (#[kani::should_panic]). Reach checks and memory-safety checks are off (the code is safe Rust; overflow, unwinding
# and every assertion are checked): with them on, the depth-32 trees made tens of thousands of checks.
#   fv/kani/run-b.sh [group...]     groups: s1 b3 b2 pricing apply mutants props s1tests (default: all)
set -u
here=$(cd "$(dirname "$0")" && pwd)
starfish=$(cd "$here/../.." && pwd)
OUT=${OUT:-$starfish/fv/kani/out-b}
mkdir -p "$OUT"
cd "$starfish"
S=$OUT/summary.txt
one() {
  n=$1; shift
  ( ulimit -v "${VM:-25000000}"; timeout "${TO:-5400}" "$@" ) > "$OUT/log.$n" 2>&1
  echo "$n exit=$? $(grep -E 'VERIFICATION:|Complete -|test result|Verification Time' "$OUT/log.$n" | tr '\n' ' ' | cut -c1-300)" >> "$S"
}
# harnesses in fv/kani-block (the block crate's unchanged sources plus fv/kani/block_props.rs under cfg(kani))
kb() { for h in "$@"; do one "$h" cargo kani --manifest-path fv/kani-block/Cargo.toml -Z stubbing --no-assertion-reach-checks --no-memory-safety-checks --harness "fv_kani_props::$h" --exact; done; }
# harnesses in this crate (src/lib.rs)
kf() { for h in "$@"; do one "$h" cargo kani --manifest-path fv/kani/Cargo.toml -Z stubbing --no-assertion-reach-checks --no-memory-safety-checks --harness "$h" --exact; done; }
groups=${*:-s1 b3 b2 pricing apply mutants props s1tests}
for g in $groups; do
  case $g in
    s1) kf s1_limb_is_16_bits mutant_s1_limb_bits_unconstrained s1_balance_limb_equations_hold_over_the_integers \
          s1_balance_implies_integer_conservation mutant_s1_carries_unconstrained mutant_s1_top_limb_dropped
        one s1_bool cargo test --release --manifest-path fv/kani/Cargo.toml --lib s1_bool ;;
    b3) kb b3_append_1_1 b3_append_1_2 b3_append_2_3 b3_append_3_3 mutant_b3_append_forgets ;;
    b2) kb b2_nf_insert_refuses_present_and_keeps_order mutant_b2_nf_insert_weak_order ;;
    pricing) kb b4_pricing_covers b4_pricing_cost b6_pricing_pays b6_pricing_tip b4_b6_pricing_helpers ;;
    apply) kb b_apply_one_spend_deposit b_apply_one_spend_exit b_apply_one_spend_all b_apply_two_spends b_apply_three_spends ;;
    mutants) kb mutant_b4_covers_always mutant_b6_pays_always mutant_b6_no_exit_fee mutant_b6_tip_no_least mutant_b1_tip_plus_one \
               mutant_b2_deposit_key_dropped mutant_valid_any_proof ;;
    props) one props env PROPTEST_CASES="${CASES:-4000}" cargo test --release --manifest-path fv/kani/Cargo.toml --test block_props -- --nocapture ;;
    s1tests) one s1tests cargo test --release --manifest-path fv/s1-spend/Cargo.toml --lib fv_s1 -- --nocapture ;;
    *) echo "unknown group $g" >&2; exit 2 ;;
  esac
done
cat "$S"
