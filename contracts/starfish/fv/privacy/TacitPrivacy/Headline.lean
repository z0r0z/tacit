import TacitPrivacy.Wrap
import TacitPrivacy.JointRank
import TacitPrivacy.SpendReal
import TacitPrivacy.Budget
import TacitPrivacy.NegativeControls
import TacitPrivacy.Satisfiable
import TacitPrivacy.SatisfiableWrap
import TacitPrivacy.KoalaBear
import TacitPrivacy.OodPoints

/-!
# Headline theorems and their axioms

`scripts/check_clean.sh` runs this file and checks that every line lists only `propext`,
`Classical.choice` and `Quot.sound`, and writes the output to `AXIOMS.md`.
-/

-- counting core
#print axioms TacitPrivacy.map_unif_of_fiber_card
#print axioms TacitPrivacy.map_unif_of_surjective_addHom
#print axioms TacitPrivacy.map_unif_affine
#print axioms TacitPrivacy.map_unif_equiv
#print axioms TacitPrivacy.bind_fresh_pad
#print axioms TacitPrivacy.map_unif_coset
#print axioms TacitPrivacy.bind_coset_pad
#print axioms TacitPrivacy.map_unif_pi_affine
#print axioms TacitPrivacy.unif_prod
#print axioms TacitPrivacy.stage_uniform
#print axioms TacitPrivacy.stage_out
#print axioms TacitPrivacy.stage_coset
-- masked evaluations (spend)
#print axioms TacitPrivacy.exists_poly_crt
#print axioms TacitPrivacy.exists_poly_mixed
#print axioms TacitPrivacy.maskMap_surjective
#print axioms TacitPrivacy.maskMapMat_surjective
#print axioms TacitPrivacy.masked_column_uniform
#print axioms TacitPrivacy.masked_columns_uniform
#print axioms TacitPrivacy.budget_of_finrank
-- quotient balancing
#print axioms TacitPrivacy.balancedLast_balances
#print axioms TacitPrivacy.last_chunk_formula
-- spend: the opening layer
#print axioms TacitPrivacy.opening_layer_hides
#print axioms TacitPrivacy.spend_opening_layer_hides_real
#print axioms TacitPrivacy.spend_opening_layer_witness_independent
#print axioms TacitPrivacy.fri_stage_hides
-- spend: budgets at the real parameters
#print axioms TacitPrivacy.trace_code_budget_ok
#print axioms TacitPrivacy.quot_code_budget_ok
#print axioms TacitPrivacy.rand_code_budget_ok
#print axioms TacitPrivacy.random_codewords_ok
#print axioms TacitPrivacy.trace_count_ok
#print axioms TacitPrivacy.quot_count_ok
#print axioms TacitPrivacy.our_trace_count_le_code_budget
#print axioms TacitPrivacy.our_quot_count_le_code_budget
-- negative controls (spend)
#print axioms TacitPrivacy.exists_offsets_distinguishable
#print axioms TacitPrivacy.not_surjective_of_over_budget
#print axioms TacitPrivacy.over_budget_distinguishable
-- wrap: composition
#print axioms TacitPrivacy.ordered_pads_uniform
#print axioms TacitPrivacy.ordered_pads_witness_independent
#print axioms TacitPrivacy.derived_values_same
-- wrap: families
#print axioms TacitPrivacy.surjective_mulVec_of_rank
#print axioms TacitPrivacy.scalarHom_surjective
#print axioms TacitPrivacy.layerHom_surjective
#print axioms TacitPrivacy.seedHom_surjective
#print axioms TacitPrivacy.virtual_leaf_hides
#print axioms TacitPrivacy.virtual_leaf_fourth
#print axioms TacitPrivacy.Wrap.column_opening_uniform
#print axioms TacitPrivacy.Wrap.skip_message_uniform
#print axioms TacitPrivacy.Wrap.zerocheck_round_uniform
#print axioms TacitPrivacy.Wrap.jagged_round_uniform
#print axioms TacitPrivacy.Wrap.gkr_round_uniform
#print axioms TacitPrivacy.Wrap.gkr_layer_uniform
#print axioms TacitPrivacy.Wrap.stripe_blind_uniform
#print axioms TacitPrivacy.Wrap.seed_answers_uniform
#print axioms TacitPrivacy.Wrap.virtual_leaves_uniform
#print axioms TacitPrivacy.Wrap.whir_chain_hides
-- wrap: the challenge-dependent part of the joint-rank condition
#print axioms TacitPrivacy.pencil_singular_card_le
#print axioms TacitPrivacy.stage_onto_of_det_ne
#print axioms TacitPrivacy.stage_bad_challenges_le
#print axioms TacitPrivacy.whir_chain_hides_at_good_challenges
#print axioms TacitPrivacy.stage_without_L_leaks
-- wrap: counts at the real parameters
#print axioms TacitPrivacy.Wrap.column_coordinates_eq_random_rows
#print axioms TacitPrivacy.Wrap.skip_cells_eq_free_coefficients
#print axioms TacitPrivacy.Wrap.seeds_cover_queries
#print axioms TacitPrivacy.Wrap.stage_masks_cover_fold_messages
-- wrap: negative controls
#print axioms TacitPrivacy.Wrap.column_rank_deficient_leaks
#print axioms TacitPrivacy.Wrap.column_extra_opening_leaks
#print axioms TacitPrivacy.Wrap.zero_challenge_leaks
#print axioms TacitPrivacy.Wrap.layer_zero_leaks
#print axioms TacitPrivacy.Wrap.too_few_seeds_leaks
#print axioms TacitPrivacy.Wrap.ordering_condition_needed
-- non-vacuity: the hypotheses of the spend theorem can all be met at the real sizes
#print axioms TacitPrivacy.exists_last_chunk
#print axioms TacitPrivacy.hAIR_satisfiable
#print axioms TacitPrivacy.aeval_surjective_of_not_mem_range
#print axioms TacitPrivacy.exists_avoiding
#print axioms TacitPrivacy.exists_goodPts
#print axioms TacitPrivacy.cosetVanish_ne_zero
#print axioms TacitPrivacy.exists_nodes
#print axioms TacitPrivacy.spend_hypotheses_satisfiable
-- non-vacuity: the side conditions of the wrap theorems can be met
#print axioms TacitPrivacy.Wrap.column_weight_matrix_exists
#print axioms TacitPrivacy.Wrap.skip_scale_ne_zero
#print axioms TacitPrivacy.Wrap.scale_bad_challenges_le_one
#print axioms TacitPrivacy.Wrap.skip_message_uniform_of_challenge
#print axioms TacitPrivacy.Wrap.layer_Z_ne_zero_iff
#print axioms TacitPrivacy.Wrap.layer_bad_challenges_le_two
#print axioms TacitPrivacy.Wrap.exists_layer_challenge
#print axioms TacitPrivacy.Wrap.gkr_layer_uniform_of_challenge
#print axioms TacitPrivacy.Wrap.exists_injective_points
#print axioms TacitPrivacy.exists_good_stage_challenge
#print axioms TacitPrivacy.exists_good_stage_challenges
-- the real field's prime, read from the pinned sources (KoalaBear.lean)
#print axioms TacitPrivacy.wrap_modulus_eq_spend_prime
#print axioms TacitPrivacy.koalabear_prime_prime
#print axioms TacitPrivacy.two_ne_zero_of_charP
#print axioms TacitPrivacy.two_ne_zero_of_zmod_algebra
#print axioms TacitPrivacy.skip_message_uniform_real
#print axioms TacitPrivacy.scale_bad_challenges_le_one_real
#print axioms TacitPrivacy.koalabear_card_ge
#print axioms TacitPrivacy.spend_hypotheses_satisfiable_koalabear
-- the out-of-domain points: which values of the random point are excluded, and how many (OodPoints.lean)
#print axioms TacitPrivacy.minpoly_ne_of_pow_ne_one
#print axioms TacitPrivacy.goodPts_trace
#print axioms TacitPrivacy.goodPts_quot
#print axioms TacitPrivacy.ood_good_of_not_mem_bad
#print axioms TacitPrivacy.card_oodBad_le
#print axioms TacitPrivacy.ood_bad_real_size
#print axioms TacitPrivacy.ood_bad_card_lt_real
#print axioms TacitPrivacy.ood_bad_probability_le_real
