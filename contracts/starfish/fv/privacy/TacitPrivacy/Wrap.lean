import Mathlib
import TacitPrivacy.WrapParams
import TacitPrivacy.WrapFamilies
import TacitPrivacy.NegativeControls

/-!
# The block wrap: the families, at the real sizes, and their controls

The wrap proof (the compact shrink proof of the pinned Ziren fork, run with blinding on) is modelled as
an ordered system of pad blocks (`Pads.lean`).  This file

* states, family by family, the uniformity of the revealed values at the **real sizes** of the code
  (`WrapParams.lean`, generated from the pinned sources): the column openings against the random rows,
  the skip message, the zerocheck, jagged and GKR round messages, the GKR layer values, the stripe
  blinds, the answers to the queries of a hiding oracle against its seeds, and the GKR virtual leaves;
* checks the counts by `decide` (revealed coordinates against mask cells, with the margins);
* proves **negative controls**: with a rank-deficient random-row matrix, a zero challenge, one seed
  short, or a cyclic dependence between blocks, the revealed law DOES depend on the witness;
* names the WHIR chain statement (`whir_chain_hides`), whose per-stage onto-ness is a hypothesis (the
  "joint rank" event; `JointRank.lean` proves the part of it that depends on one challenge, and the rest
  is not formalized).

What is NOT here: that the Rust prover reveals exactly these blocks with this ordering (that is the
argued, tested part), the Fiat-Shamir/Merkle/hash layer, the WHIR stage-0 sumcheck masks (they rest on
the paper the code cites, ePrint 2026/391), and the probability that a random challenge is degenerate.
-/

open scoped BigOperators
open TacitPrivacy.WrapParams

set_option linter.unusedSectionVars false

namespace TacitPrivacy
namespace Wrap

/-! ## Counts at the real parameters -/

/-- Margin zero: the two openings of a column reveal `COLUMN_EVALUATIONS · EXT_DEG` base coordinates and
the trace has exactly as many random rows (`RANDOM_ROWS_FACTOR · EXT_DEG`). -/
theorem column_coordinates_eq_random_rows :
    COLUMN_EVALUATIONS * EXT_DEG = RANDOM_ROWS_FACTOR * EXT_DEG := by decide

theorem column_coordinates_value : COLUMN_EVALUATIONS * EXT_DEG = 10 := by decide

/-- The skip message has `SKIP_POLY_LEN` coefficients, one of which is fixed by the round identity: the
free ones are exactly the committed mask coefficients. -/
theorem skip_cells_eq_free_coefficients : SKIP_MASK_DEGREE = SKIP_POLY_LEN - 1 := by decide

theorem skip_poly_len_value : SKIP_POLY_LEN = 4 * (SKIP_SIZE - 1) + 1 ∧ SKIP_MASK_DEGREE = 60 := by
  decide

/-- A GKR layer reveals two children (numerator and denominator at `h = 0, 1`): four values, four mask
cells. -/
theorem layer_cells_value : LAYER_MASK_CELLS = 2 * 2 := by decide

/-- The top layer reveals four values (two fractions) with one public balance relation: three free values
against the three virtual-leaf masks `p, u₀, u₁`. -/
theorem virtual_cells_eq_free : VIRTUAL_LEAF_CELLS = 2 * 2 - 1 := by decide

/-- A hiding oracle draws `queries + SEEDS_OVER_QUERIES` seeds per row: never fewer than the queries. -/
theorem seeds_cover_queries (q : ℕ) : q ≤ q + SEEDS_OVER_QUERIES := by
  have : SEEDS_OVER_QUERIES = 1 := by decide
  omega

/-- The stage masks of the production WHIR schedule: a fold of `k` variables reveals `1 + 2k` free values
(`FOLD_MESSAGE_FREE` per round and the first sum), and the mask has `ZK_MASK_COORDS · (k + 1)` extension
coefficients.  At the four production folds the mask has one coefficient to spare. -/
theorem stage_masks_cover_fold_messages :
    1 + FOLD_MESSAGE_FREE * FOLD_0 ≤ ZK_MASK_COORDS * (FOLD_0 + 1) ∧
    1 + FOLD_MESSAGE_FREE * FOLD_1 ≤ ZK_MASK_COORDS * (FOLD_1 + 1) ∧
    1 + FOLD_MESSAGE_FREE * FOLD_2 ≤ ZK_MASK_COORDS * (FOLD_2 + 1) ∧
    1 + FOLD_MESSAGE_FREE * FOLD_3 ≤ ZK_MASK_COORDS * (FOLD_3 + 1) := by decide

/-- Each stage's pad must cover the OOD samples of the round before it; the production schedule takes
`OOD_SAMPLES` of them per non-final round (the prover asserts the cell count: `stage_pad_shortfall`). -/
theorem ood_samples_value : OOD_SAMPLES = 2 := by decide

/-! ## The families at the real sizes -/

section Families

variable {F E : Type} [Field F] [Fintype F] [Field E] [Fintype E]

/-- **Column openings.**  The `COLUMN_EVALUATIONS · EXT_DEG` base coordinates a column's two openings reveal
are `a + A r`, where `r` is the column's `RANDOM_ROWS_FACTOR · EXT_DEG` random-row cells and `A` the weight
matrix of the two points over those rows.  When the verifier's rank check passes (`A` has full row rank), the
revealed coordinates are exactly uniform whatever `a` (the column's real cells) is. -/
theorem column_opening_uniform
    (A : Matrix (Fin (COLUMN_EVALUATIONS * EXT_DEG)) (Fin (RANDOM_ROWS_FACTOR * EXT_DEG)) F)
    (hA : A.rank = COLUMN_EVALUATIONS * EXT_DEG) (a : Fin (COLUMN_EVALUATIONS * EXT_DEG) → F) :
    (unif (Fin (RANDOM_ROWS_FACTOR * EXT_DEG) → F)).map (fun r => A.mulVec r + a)
      = unif (Fin (COLUMN_EVALUATIONS * EXT_DEG) → F) :=
  map_unif_affine (mulVecHom A) (surjective_mulVec_of_rank A (by simpa using hA)) a

/-- **Zerocheck skip message.**  The `SKIP_MASK_DEGREE` free coefficients are `a + c g`, with `g` the mask
coefficients and `c = ρ · 2^{hi variables}`; uniform whenever the verifier's `ρ ≠ 0` check passes. -/
theorem skip_message_uniform (c : E) (hc : c ≠ 0) (a : Fin SKIP_MASK_DEGREE → E) :
    (unif (Fin SKIP_MASK_DEGREE → E)).map (fun g => c • g + a) = unif (Fin SKIP_MASK_DEGREE → E) :=
  map_unif_affine (scalarHom SKIP_MASK_DEGREE c) (scalarHom_surjective _ hc) a

/-- **Zerocheck round message** (`ZEROCHECK_MASK_DEGREE` free coefficients per variable). -/
theorem zerocheck_round_uniform (c : E) (hc : c ≠ 0) (a : Fin ZEROCHECK_MASK_DEGREE → E) :
    (unif (Fin ZEROCHECK_MASK_DEGREE → E)).map (fun g => c • g + a)
      = unif (Fin ZEROCHECK_MASK_DEGREE → E) :=
  map_unif_affine (scalarHom ZEROCHECK_MASK_DEGREE c) (scalarHom_surjective _ hc) a

/-- **Jagged round message** (`JAGGED_MASK_DEGREE` free coefficients per variable). -/
theorem jagged_round_uniform (c : E) (hc : c ≠ 0) (a : Fin JAGGED_MASK_DEGREE → E) :
    (unif (Fin JAGGED_MASK_DEGREE → E)).map (fun g => c • g + a)
      = unif (Fin JAGGED_MASK_DEGREE → E) :=
  map_unif_affine (scalarHom JAGGED_MASK_DEGREE c) (scalarHom_surjective _ hc) a

/-- **GKR round message** (`GKR_MASK_DEGREE` free coefficients per variable). -/
theorem gkr_round_uniform (c : E) (hc : c ≠ 0) (a : Fin GKR_MASK_DEGREE → E) :
    (unif (Fin GKR_MASK_DEGREE → E)).map (fun g => c • g + a) = unif (Fin GKR_MASK_DEGREE → E) :=
  map_unif_affine (scalarHom GKR_MASK_DEGREE c) (scalarHom_surjective _ hc) a

/-- **GKR layer values.**  `ñ_h = n_h + Z (a₀ + a₁ h)` and `d̃_h = d_h + Z (b₀ + b₁ h)` (four mask cells,
`LAYER_MASK_CELLS`): uniform whenever `Z ≠ 0` (the verifier refuses a last-bound challenge in `{0, 1}`). -/
theorem gkr_layer_uniform (Z : E) (hZ : Z ≠ 0) (a : (E × E) × (E × E)) :
    (unif ((E × E) × (E × E))).map (fun p => ((layerHom Z) p.1, (layerHom Z) p.2) + a)
      = unif ((E × E) × (E × E)) :=
  map_unif_affine ((layerBlk Z hZ).L) (layerBlk Z hZ).surj a

/-- **Stripe blinds** `v_j = ⟨eq, S_j⟩ + δ_j` with the fresh blind `δ_j`. -/
theorem stripe_blind_uniform (a : E) : (unif E).map (fun δ => δ + a) = unif E :=
  map_unif_affine (AddMonoidHom.id E) Function.surjective_id a

end Families

section Seeds

variable {K : Type} [Field K] [Fintype K] {ι : Type} [Fintype ι] [DecidableEq ι]

/-- **Answers to the queries of a hiding oracle.**  A row is `seeds(X) + X^T · message(X)`, with
`zk_seeds q = q + SEEDS_OVER_QUERIES` seeds.  At `≤ q` distinct opened domain points the answers are
`a + Vandermonde · seeds`: exactly uniform whatever `a` (the message part) is. -/
theorem seed_answers_uniform {q : ℕ} (hq : Fintype.card ι ≤ q) (x : ι → K) (hx : Function.Injective x)
    (a : ι → K) :
    (unif (Fin (q + SEEDS_OVER_QUERIES) → K)).map (fun s => seedHom (q + SEEDS_OVER_QUERIES) x s + a)
      = unif (ι → K) :=
  map_unif_affine (seedHom (q + SEEDS_OVER_QUERIES) x)
    (seedHom_surjective x hx (le_trans hq (seeds_cover_queries q))) a

end Seeds

/-- **GKR virtual leaves** (see `WrapFamilies.virtual_leaf_hides`): conditioned on acceptance the three
free top-layer values are uniform for every real fraction sums with nonzero denominators. -/
theorem virtual_leaves_uniform {E : Type} [Field E] [Fintype E] [DecidableEq E] (n0 d0 d1 : E)
    (hd0 : d0 ≠ 0) (hd1 : d1 ≠ 0) :
    (unif ((NZ E × NZ E) × E)).map (virtMap n0 d0 d1 hd0 hd1) = unif ((NZ E × NZ E) × E) :=
  virtual_leaf_hides n0 d0 d1 hd0 hd1

/-! ## The chain -/

/-- **One stage of the hiding WHIR opening** as a block: the pads of the stage's mask and OOD pad mapped
onto its two OOD answers and its sumcheck messages (`lin`, onto exactly on the joint-rank event), next to
the stage's seeds mapped onto the answers to its opened queries (a Vandermonde map, onto when seeds ≥
queries).  The two parts use disjoint cells: the code's claim weights are zero on an oracle's own
seeds, which is what the product `Blk.prod` encodes. -/
noncomputable def whirStageBlk {K : Type} [Field K] [Fintype K] {ι : Type} [Fintype ι] [DecidableEq ι]
    (lin : Blk) {q : ℕ} (x : ι → K) (hx : Function.Injective x) (hq : Fintype.card ι ≤ q) : Blk :=
  lin.prod (seedBlk (q + SEEDS_OVER_QUERIES) x hx (le_trans hq (seeds_cover_queries q)))

/-- **The chain of blocks hides the witness** (the composition step, for any ordered system of blocks:
the outer layers of the shard and the stages of the WHIR chain alike).  The offsets `a`, `a'` stand for
two different witnesses (and any incoming messages); each reads only pads of earlier blocks. -/
theorem whir_chain_hides (m : ℕ) (stage : Fin m → Blk) (a a' : ∀ i, (∀ j, (stage j).V) → (stage i).W)
    (ha : ∀ i (v v' : ∀ j, (stage j).V), (∀ j, j < i → v j = v' j) → a i v = a i v')
    (ha' : ∀ i (v v' : ∀ j, (stage j).V), (∀ j, j < i → v j = v' j) → a' i v = a' i v') :
    (unif (∀ j, (stage j).V)).map (fun v i => a i v + (stage i).L (v i))
      = (unif (∀ j, (stage j).V)).map (fun v i => a' i v + (stage i).L (v i)) :=
  ordered_pads_witness_independent m stage a a' ha ha'

/-! ## Negative controls: every hypothesis is needed -/

section Controls

variable {K : Type} [Field K] [Fintype K]

/-- **Rank drop.**  If one random row is lost (the weight matrix has a zero row: rank below the number of
openings), two witnesses give different laws of the revealed openings. -/
theorem column_rank_deficient_leaks {n n' : ℕ} (A : Matrix (Fin (n + 1)) (Fin n') K)
    (hA : ∀ j, A (Fin.last n) j = 0) :
    ∃ a a' : Fin (n + 1) → K, (unif (Fin n' → K)).map (fun r => (mulVecHom A) r + a)
      ≠ (unif (Fin n' → K)).map (fun r => (mulVecHom A) r + a') :=
  exists_offsets_distinguishable _ (mulVecHom_not_surjective_of_zero_row A hA)

/-- **A zero challenge** (`ρ = 0` or `c = 0`) removes the pad: the messages leak. -/
theorem zero_challenge_leaks {n : ℕ} (hn : 0 < n) :
    ∃ a a' : Fin n → K, (unif (Fin n → K)).map (fun g => (0 : K) • g + a)
      ≠ (unif (Fin n → K)).map (fun g => (0 : K) • g + a') :=
  exists_offsets_distinguishable (scalarHom n (0 : K)) (scalarHom_zero_not_surjective hn)

/-- **`Z = 0`** removes the layer mask. -/
theorem layer_zero_leaks :
    ∃ a a' : K × K, (unif (K × K)).map (fun p => (layerHom (0 : K)) p + a)
      ≠ (unif (K × K)).map (fun p => (layerHom (0 : K)) p + a') :=
  exists_offsets_distinguishable (layerHom (0 : K)) layerHom_zero_not_surjective

/-- **One opening too many.**  A column that reveals `n + 1` base coordinates against `n` random-row cells
leaks (`column_coordinates_eq_random_rows` says the real margin is exactly zero): there are more possible
revealed vectors than pad vectors, so the reveal map is never onto, whatever the weight matrix is. -/
theorem column_extra_opening_leaks {n : ℕ} (A : Matrix (Fin (n + 1)) (Fin n) K) :
    ∃ a a' : Fin (n + 1) → K, (unif (Fin n → K)).map (fun r => (mulVecHom A) r + a)
      ≠ (unif (Fin n → K)).map (fun r => (mulVecHom A) r + a') := by
  refine exists_offsets_distinguishable _ ?_
  intro hs
  have hle := Fintype.card_le_of_surjective (mulVecHom A) hs
  simp only [Fintype.card_fun, Fintype.card_fin] at hle
  have h1 : 1 < Fintype.card K := Fintype.one_lt_card
  exact absurd hle (not_le.mpr (Nat.pow_lt_pow_right h1 (Nat.lt_succ_self n)))

variable {ι : Type} [Fintype ι] [DecidableEq ι]

/-- **Too few seeds.**  With fewer seeds than opened points the answers are not uniform. -/
theorem too_few_seeds_leaks {T : ℕ} (x : ι → K) (hT : T < Fintype.card ι) :
    ∃ a a' : ι → K, (unif (Fin T → K)).map (fun s => seedHom T x s + a)
      ≠ (unif (Fin T → K)).map (fun s => seedHom T x s + a') :=
  exists_offsets_distinguishable (seedHom T x) (seedHom_not_surjective x hT)

end Controls

/-- **The ordering condition is needed.**  Two one-cell blocks over `ZMod 2` whose offsets read each
other's pads (a cycle, which the ordering condition forbids): the revealed pair is always equal, so it is
not uniform. -/
theorem ordering_condition_needed :
    ∃ a : ∀ _i : Fin 2, (∀ _j : Fin 2, (idBlk (ZMod 2)).V) → (idBlk (ZMod 2)).W,
      (unif (∀ _j : Fin 2, (idBlk (ZMod 2)).V)).map
          (fun v i => a i v + (idBlk (ZMod 2)).L (v i))
        ≠ unif (∀ _i : Fin 2, (idBlk (ZMod 2)).W) := by
  refine ⟨fun i v => v (1 - i), ?_⟩
  intro h
  have hmem : (![0, 1] : Fin 2 → ZMod 2) ∈ (unif (∀ _i : Fin 2, (idBlk (ZMod 2)).W)).support := by
    simp [unif]
  rw [← h, PMF.mem_support_map_iff] at hmem
  obtain ⟨v, -, hv⟩ := hmem
  have h0 := congrFun hv 0
  have h1 := congrFun hv 1
  let x : ZMod 2 := v 0
  let y : ZMod 2 := v 1
  have e0 : y + x = 0 := h0
  have e1 : x + y = 1 := h1
  rw [add_comm, e0] at e1
  exact absurd e1 (by decide)

end Wrap
end TacitPrivacy
