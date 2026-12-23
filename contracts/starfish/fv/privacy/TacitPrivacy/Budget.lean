import TacitPrivacy.Params

/-!
# The mask budget at the real parameters

`TacitPrivacy.Params` is generated from the Rust sources (`scripts/bind_constants.py`).  This file
checks the numeric side conditions of the hiding theorems against those constants, by `decide`
(kernel evaluation, no `native_decide`): if a Rust constant changes, the regenerated `Params.lean` makes
one of these fail to compile.

`hidingBudget` is Plonky3's own formula (`fri/src/hiding_pcs.rs`, `hiding_budget`, lines 167-172):
a matrix opened at `points` points with `ext`-limb challenge values needs
`(ext * max points 1 + num_queries) * 2` free mask values, and both the prover and the verifier refuse
to proceed unless that is at most the mask height.
-/

namespace TacitPrivacy

open Params

/-- Plonky3's hiding budget: `(ext * max(points, 1) + queries) * BUDGET_FACTOR`. -/
def hidingBudget (ext points queries : Nat) : Nat := (ext * max points 1 + queries) * BUDGET_FACTOR

/-- Our count of revealed base-field functionals of one trace column: the queried node `y` and its
shift `g*y` for each query (an upper bound: repeated queries and coincidences only lower it), and
`EXT` limbs for each opening point. -/
def traceCount : Nat := 2 * NUM_QUERIES + ROUND_TRACE_POINTS * EXT

/-- The same for one column of a quotient chunk or of the randomizer: queried nodes plus the limbs
of the opening points. -/
def quotCount : Nat := NUM_QUERIES + ROUND_QUOT_POINTS * EXT

def randCount : Nat := NUM_QUERIES + ROUND_RAND_POINTS * EXT

/-! ### Plonky3's own check, at the real parameters -/

theorem trace_code_budget : hidingBudget EXT ROUND_TRACE_POINTS NUM_QUERIES = 84 := by decide
theorem quot_code_budget : hidingBudget EXT ROUND_QUOT_POINTS NUM_QUERIES = 74 := by decide
theorem rand_code_budget : hidingBudget EXT ROUND_RAND_POINTS NUM_QUERIES = 74 := by decide

theorem trace_code_budget_ok : hidingBudget EXT ROUND_TRACE_POINTS NUM_QUERIES ≤ MASK_HEIGHT := by decide
theorem quot_code_budget_ok : hidingBudget EXT ROUND_QUOT_POINTS NUM_QUERIES ≤ MASK_HEIGHT := by decide
theorem rand_code_budget_ok : hidingBudget EXT ROUND_RAND_POINTS NUM_QUERIES ≤ MASK_HEIGHT := by decide

/-- The hiding commitment needs at least as many random codewords as the challenge degree. -/
theorem random_codewords_ok : EXT ≤ RANDOM_CODEWORDS := by decide

/-! ### Our counts (the hypotheses of the Lean theorems) -/

theorem trace_count_val : traceCount = 74 := by decide
theorem quot_count_val : quotCount = 37 := by decide
theorem rand_count_val : randCount = 37 := by decide

theorem trace_count_ok : traceCount ≤ MASK_HEIGHT := by decide
theorem quot_count_ok : quotCount ≤ MASK_HEIGHT := by decide
/-- The randomizer and the random codewords are uniform polynomials of degree below `2 * ROWS`. -/
theorem rand_count_ok : randCount ≤ 2 * ROWS := by decide
theorem trace_count_random_cols_ok : traceCount ≤ 2 * ROWS := by decide

/-- Margins in free mask values (the room left under the mask height). -/
theorem trace_margin : MASK_HEIGHT - traceCount = 54 := by decide
theorem quot_margin : MASK_HEIGHT - quotCount = 91 := by decide
theorem trace_code_margin : MASK_HEIGHT - hidingBudget EXT ROUND_TRACE_POINTS NUM_QUERIES = 44 := by decide
theorem quot_code_margin : MASK_HEIGHT - hidingBudget EXT ROUND_QUOT_POINTS NUM_QUERIES = 54 := by decide

/-- **The code's runtime check implies our hypothesis, for any parameters.**  Whenever a matrix
opened at `points ≥ 1` points passes Plonky3's budget check against mask height `h`, our count
`2 * queries + points * ext` (trace) is at most `h`. -/
theorem our_trace_count_le_code_budget (ext points queries : Nat) (hp : 1 ≤ points) :
    2 * queries + points * ext ≤ hidingBudget ext points queries := by
  unfold hidingBudget
  simp only [BUDGET_FACTOR]
  have : max points 1 = points := Nat.max_eq_left hp
  rw [this]
  have := Nat.mul_comm points ext
  omega

theorem our_quot_count_le_code_budget (ext points queries : Nat) (hp : 1 ≤ points) :
    queries + points * ext ≤ hidingBudget ext points queries := by
  unfold hidingBudget
  simp only [BUDGET_FACTOR]
  have : max points 1 = points := Nat.max_eq_left hp
  rw [this]
  have := Nat.mul_comm points ext
  omega

/-! ### Shape facts used by the model -/

theorem mask_height_eq_rows : MASK_HEIGHT = ROWS := by decide
theorem main_width_val : MAIN_WIDTH = 254 := by decide
theorem trace_width_val : ROUND_TRACE_WIDTH = MAIN_WIDTH + RANDOM_CODEWORDS := by decide
theorem quot_chunks_val : QUOTIENT_CHUNKS = 7 + 1 := by decide
theorem quot_chunks_pow : QUOTIENT_CHUNKS = 2 ^ (SIZING_LOG_NUM_QUOTIENT_CHUNKS + 1) := by decide
theorem quot_width_val : ROUND_QUOT_WIDTH = EXT + RANDOM_CODEWORDS := by decide
theorem ext_eq_random : RANDOM_CODEWORDS = EXT := by decide
theorem layer0_nodes : NUM_QUERIES * 2 ^ LOG_ARITY_0 = 256 := by decide
/-- The batched FRI polynomial has degree below `2 * ROWS - 1 = 255`, and `NUM_QUERIES * 2^LOG_ARITY_0 = 256`
nodes of it are revealed in the first folding round: one more than its degree bound. -/
theorem fri_degree_bound : 2 * ROWS - 1 = 255 := by decide

end TacitPrivacy
