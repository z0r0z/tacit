//! The checks of the Praxis gate program for kind 1, "an Ethereum pool's burn" (`praxis/DESIGN-gate.md` §1), once the
//! light client has given a finalized execution state root:
//!
//! 1. the pool's account is in that state (account proof);
//! 2. its storage slot `redeemKeyOf[seed]` holds a nonzero key `K` (storage proof);
//! 3. `K` signed `sha256("tacit-praxis/open/v1" ‖ S)` (BIP-340).
//!
//! On success the program commits exactly the statement bytes `S` of `praxis/STATEMENT-v2.md`, and nothing else.
//! Everything here also runs natively, so the checks are tested against real proofs from a node.
use alloy_primitives::{keccak256, Address, Bytes, B256, U256};
use alloy_trie::{proof::verify_proof, Nibbles, TrieAccount};
use k256::schnorr::{signature::hazmat::PrehashVerifier, Signature, VerifyingKey};
use sha2::{Digest, Sha256};

/// the tag of every v2 statement (`praxis/STATEMENT-v2.md`: the BLS12-381 key; v1 was the BN254 ceremony's)
pub const STATEMENT_TAG: &[u8] = b"tacit-praxis-statement-v2";
/// the kind this gate opens: a burn in an Ethereum pool (provisional until `praxis-gate` is published)
pub const KIND_ETH_BURN: u32 = 1;
/// the storage position of `PraxisPool.redeemKeyOf` (pinned by the pool's `test_the_gate_slot`)
pub const REDEEM_KEY_SLOT: u64 = 7;
/// the domain of the redeemer's signature
pub const OPEN_TAG: &[u8] = b"tacit-praxis/open/v1";

/// `S = tag ‖ u32le kind ‖ u32le len ‖ u64le chainid ‖ pool ‖ seed`, as `PraxisPool.gateValues(seed)` builds it
pub fn statement(chain_id: u64, pool: Address, seed: B256) -> Vec<u8> {
    let mut s = STATEMENT_TAG.to_vec();
    s.extend_from_slice(&KIND_ETH_BURN.to_le_bytes());
    s.extend_from_slice(&60u32.to_le_bytes());
    s.extend_from_slice(&chain_id.to_le_bytes());
    s.extend_from_slice(pool.as_slice());
    s.extend_from_slice(seed.as_slice());
    s
}

/// what the redeemer signs: binds the opening to this statement, so a signature for one lock opens no other
pub fn open_message(statement: &[u8]) -> [u8; 32] {
    Sha256::new().chain_update(OPEN_TAG).chain_update(statement).finalize().into()
}

/// the storage key of `redeemKeyOf[seed]`: `keccak256(seed ‖ uint256(7))`
pub fn redeem_key_slot(seed: B256) -> B256 {
    let mut b = [0u8; 64];
    b[..32].copy_from_slice(seed.as_slice());
    b[32..].copy_from_slice(&U256::from(REDEEM_KEY_SLOT).to_be_bytes::<32>());
    keccak256(b)
}

/// Beacon slots in an epoch.
pub const SLOTS_PER_EPOCH: u64 = 32;

/// Whether a finalized header of `slot` may be read in the format it came in: a Gloas header (its execution payload
/// reached through a block hash) only from the pinned `gloas_epoch` on, and the earlier format (the payload in the
/// header) only before it. The light client takes a header's format from the header itself, so the program asserts
/// that the format and the pinned fork schedule agree, and a header cannot be read in the wrong one.
pub fn header_format_fits(slot: u64, gloas_epoch: u64, is_gloas: bool) -> bool {
    (slot / SLOTS_PER_EPOCH >= gloas_epoch) == is_gloas
}

/// the private inputs after the light client: all of them come from the redeemer
pub struct BurnWitness {
    /// the pool's account as the state holds it
    pub account: TrieAccount,
    /// `eth_getProof`'s `accountProof` for the pool
    pub account_proof: Vec<Bytes>,
    /// `eth_getProof`'s `storageProof[0].proof` for `redeemKeyOf[seed]`
    pub storage_proof: Vec<Bytes>,
    /// the key the burn named: the slot's value, and the signer
    pub redeem_key: B256,
    /// BIP-340 signature by `redeem_key` over `open_message(S)`
    pub signature: [u8; 64],
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// the pool's account is not in the state root as given
    Account,
    /// the slot does not hold the key as given (this includes an empty slot: no burn yet)
    Storage,
    /// the slot is empty
    NoBurn,
    /// the key is not a BIP-340 key, or the signature is not by it over this statement
    Signature,
}

/// checks 1–3 against a finalized execution state root; returns `S`, the program's only public value
pub fn check_burn(state_root: B256, chain_id: u64, pool: Address, seed: B256, w: &BurnWitness) -> Result<Vec<u8>, Refused> {
    verify_proof(state_root, Nibbles::unpack(keccak256(pool)), Some(alloy_rlp::encode(&w.account)), &w.account_proof)
        .map_err(|_| Refused::Account)?;

    let value = U256::from_be_bytes(w.redeem_key.0);
    if value.is_zero() {
        return Err(Refused::NoBurn);
    }
    let key = Nibbles::unpack(keccak256(redeem_key_slot(seed)));
    verify_proof(w.account.storage_root, key, Some(alloy_rlp::encode(value)), &w.storage_proof)
        .map_err(|_| Refused::Storage)?;

    let s = statement(chain_id, pool, seed);
    let vk = VerifyingKey::from_bytes(w.redeem_key.as_slice()).map_err(|_| Refused::Signature)?;
    let sig = Signature::try_from(&w.signature[..]).map_err(|_| Refused::Signature)?;
    vk.verify_prehash(&open_message(&s), &sig).map_err(|_| Refused::Signature)?;
    Ok(s)
}

/// `BurnWitness` and what it names, as the redeemer's host writes it for the guest
#[cfg(feature = "serde")]
#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct BurnInput {
    pub pool: Address,
    pub seed: B256,
    pub nonce: u64,
    pub balance: U256,
    pub storage_root: B256,
    pub code_hash: B256,
    pub account_proof: Vec<Bytes>,
    pub storage_proof: Vec<Bytes>,
    pub redeem_key: B256,
    pub signature: Vec<u8>,
}

#[cfg(feature = "serde")]
impl BurnInput {
    /// the witness `check_burn` takes; `None` if the signature is not 64 bytes
    pub fn witness(&self) -> Option<BurnWitness> {
        Some(BurnWitness {
            account: TrieAccount {
                nonce: self.nonce,
                balance: self.balance,
                storage_root: self.storage_root,
                code_hash: self.code_hash,
            },
            account_proof: self.account_proof.clone(),
            storage_proof: self.storage_proof.clone(),
            redeem_key: self.redeem_key,
            signature: self.signature.as_slice().try_into().ok()?,
        })
    }
}
