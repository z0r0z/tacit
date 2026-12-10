// A temporary Cargo example built against the unmodified frozen 32-query spend source.
// Prints actual AIR analysis, opening geometry, and the upstream reports.
use p3_air::BaseAir;
use sha2::{Digest, Sha256};
use tacit_block_v2::Relation;
use tacit_spend_v2::relation::{SpendRelation, ID_DESCRIPTION};
use p3_field::coset::TwoAdicMultiplicativeCoset;
use p3_field::extension::QuinticTrinomialExtensionField;
use p3_field::PrimeCharacteristicRing;
use p3_security::fri::FriRegime;
use p3_uni_stark::{
    AirLayout, ConjecturedSecurity, GrindingSites, OpeningShape, ProvenSecurity,
    StarkSecurityParams,
};
use tacit_spend_v2::{
    SpendAir, F, LOG_BLOWUP, LOG_FINAL_POLY_LEN, LOG_ROWS, MAIN_WIDTH,
    MAX_LOG_ARITY, NUM_QUERIES, PREP_WIDTH, QUERY_POW_BITS, RANDOM_CODEWORDS,
};

fn main() {
    let relation_id = <SpendRelation as Relation>::ID;
    let description_hash: [u8; 32] = Sha256::digest(ID_DESCRIPTION.as_bytes()).into();
    assert_eq!(relation_id, description_hash);
    assert_eq!(NUM_QUERIES, 32);
    assert!(ID_DESCRIPTION.contains(&format!(" queries {} pow {} ", NUM_QUERIES, QUERY_POW_BITS)));
    let id_hex = relation_id.iter().map(|b| format!("{b:02x}")).collect::<String>();
    type EF = QuinticTrinomialExtensionField<F>;
    let air = SpendAir::default();
    let fri = FriRegime {
        log_blowup: LOG_BLOWUP,
        num_queries: NUM_QUERIES,
        log_final_poly_len: LOG_FINAL_POLY_LEN,
        max_log_arity: MAX_LOG_ARITY,
        commit_pow_bits: 0,
        query_pow_bits: QUERY_POW_BITS,
    };
    let p = StarkSecurityParams::from_air::<F, EF, _>(
        fri, &air, AirLayout::from_air::<F>(&air),
        TwoAdicMultiplicativeCoset::new(F::ONE, LOG_ROWS).unwrap(),
        154, 128, 2,
        OpeningShape::Hiding { num_random_codewords: RANDOM_CODEWORDS },
        GrindingSites::NONE,
    );
    let proven = ProvenSecurity::compute_from_proof(LOG_ROWS + 1, &p);
    let conjectured = ConjecturedSecurity::compute_from_params(&p, LOG_ROWS + 1);
    let mut raw = p.clone();
    raw.fri_query_proof_of_work_bits = 0;
    let no_credit = ProvenSecurity::compute_from_proof(LOG_ROWS + 1, &raw);
    let v = serde_json::json!({
        "relation_binding": {
            "description": ID_DESCRIPTION, "id_hex": id_hex,
            "sha256_matches": relation_id == description_hash,
            "query_count_matches": NUM_QUERIES == 32,
        },
        "log_rows": LOG_ROWS,
        "degree_bits": LOG_ROWS + 1,
        "log_blowup": LOG_BLOWUP,
        "num_queries": NUM_QUERIES,
        "query_pow_bits": QUERY_POW_BITS,
        "commit_pow_bits": p.fri_commit_proof_of_work_bits,
        "max_log_arity": MAX_LOG_ARITY,
        "log_final_poly_len": LOG_FINAL_POLY_LEN,
        "random_codewords": RANDOM_CODEWORDS,
        "main_width": MAIN_WIDTH,
        "preprocessed_width": PREP_WIDTH,
        "main_next": !air.main_next_row_columns().is_empty(),
        "preprocessed_next": !air.preprocessed_next_row_columns().is_empty(),
        "num_constraints": p.num_constraints,
        "max_constraint_degree": p.air_max_constraint_degree,
        "num_quotient_chunks": p.num_quotient_chunks,
        "max_combo": p.max_combo,
        "num_batched_functions": p.num_batched_functions,
        "num_modulus_bits": p.num_modulus_bits,
        "collision_resistance": p.collision_resistance,
        "proven": proven.security_bits(),
        "proven_ldr": proven.list_decoding_bits,
        "proven_udr": proven.unique_decoding_bits,
        "conjectured": conjectured.security_bits,
        "zero_query_grinding_credit": no_credit.security_bits(),
        "zero_query_grinding_credit_ldr": no_credit.list_decoding_bits,
        "zero_query_grinding_credit_udr": no_credit.unique_decoding_bits,
    });
    println!("{}", serde_json::to_string_pretty(&v).unwrap());
}
