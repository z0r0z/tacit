//! Tacit Praxis: witness encryption to Boolean quadratic systems, after the rank-template construction
//! (Hair and Sahai) as restated and extended in "Praxis: Practical Witness Encryption for NP" (ePrint 2026/2971).
//!
//! Built up in layers, each tested before the next:
//!   - `system`:   Boolean quadratic systems (R1CS / degree-two CCS with Boolean unknowns), Section 2.1 / Def 4.1
//!   - `group`:    the encoding [v]; `Mock` keeps the exponent itself (for algebra tests), real groups come later
//!   - `opening`:  the factored table of Section 2.3: a QAP over pairs of points, two factors of width two, pairings
//!   - `enc`:      equations modulo a foreign prime as Boolean quadratic systems (the base of the verifier encoder)
//!   - `g16`:      a Groth16 verifier on BN254 in that form
//!   - `template`: the rank template of Section 2.2: one symmetric table, a test mask, a key in the corner, and the search
pub mod coset;
pub mod enc;
pub mod ext;
pub mod file;
pub mod fastpoly;
pub mod forms;
pub mod g16;
pub mod g16_bls;
pub mod grid;
pub mod group;
pub mod lock;
pub mod opening;
pub mod pay;
pub mod pairing;
pub mod poly;
pub mod search;
pub mod sp1;
pub mod system;
pub mod template;
pub mod weights;
pub mod weights2;
