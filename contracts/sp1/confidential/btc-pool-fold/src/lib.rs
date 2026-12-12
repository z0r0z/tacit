//! Track A1 spike: fold Bitcoin shielded-pool envelopes into the reflection's provenance state
//! (docs/STUCK-TAC-VOA.md, pool exits; docs/research/A1-pool-fold-spike.md).
//!
//! A shield's inputs must be VOA notes not yet consumed, at the carrier's exact input outpoints; they are consumed
//! in the consumed-outpoint set the burn-deposit fast lane also checks. The shield's kernel, boundary and Halo2-KZG
//! proof (pinned key) bind the pool commitment to those inputs and the new leaves to it. A spend's proof is checked
//! against the fold's own note-tree root at its anchor, its nullifiers are inserted into the fold's spent set, and an
//! exit enters the VOA at the carrier's exact output with the boundary's commitment. Batches are all or nothing.
//!
//! No amount, blinding or note secret ever enters: the fold sees commitments, proofs and public envelope fields.
//! No guest links this crate; nothing deployed changes.

pub mod chain;
pub mod envelope;
pub mod fold;
pub mod tree;

pub use chain::{verify_carrier, Carrier, ConfirmedBlocks};
pub use fold::{anchor_in_window, apply_batch, envelope_publics, ANCHOR_WINDOW, Context, ImtInsert, Op, PoolFoldState, PoolVerifier, Report, ShieldInput, ShieldOp, SpendOp};
