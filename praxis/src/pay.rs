//! The Bitcoin side of a deposit into `PraxisPool`: the outputs of the payment transaction. A payment pays the lock
//! (`OP_1 PUSH32 <output key>`, exactly `size` satoshis) and carries, in the same transaction, one OP_RETURN that names
//! who the pool mints to. `PraxisLocks.show` reads the same bytes: `sol/test/PraxisPool.t.sol` pins the vectors below.
//!
//! The OP_RETURN script is `6a`, one direct push of 26 or 58 bytes, `PXMINT`, the 20 bytes of the Ethereum account
//! and, with 58, a further 32 bytes the pool stores as the payment's reference.

/// the first six bytes of the OP_RETURN's data
pub const MINT_TAG: &[u8; 6] = b"PXMINT";

/// a payment's output to a lock: `OP_1 PUSH32 <output key>`, a taproot output
pub fn lock_script(output_key: &[u8; 32]) -> Vec<u8> {
    let mut s = vec![0x51, 0x20];
    s.extend_from_slice(output_key);
    s
}

/// the OP_RETURN script naming who the payment mints to, with an optional 32-byte reference
pub fn mint_script(to: &[u8; 20], reference: Option<&[u8; 32]>) -> Vec<u8> {
    let len = 6 + 20 + if reference.is_some() { 32 } else { 0 };
    let mut s = vec![0x6a, len as u8];
    s.extend_from_slice(MINT_TAG);
    s.extend_from_slice(to);
    if let Some(r) = reference {
        s.extend_from_slice(r);
    }
    s
}

/// the account and reference in a mint script, or `None` if it is not one (the pool refuses a zero account as well)
pub fn parse_mint_script(script: &[u8]) -> Option<([u8; 20], Option<[u8; 32]>)> {
    if (script.len() != 28 && script.len() != 60) || script[0] != 0x6a || script[1] as usize != script.len() - 2 || &script[2..8] != MINT_TAG {
        return None;
    }
    let to: [u8; 20] = script[8..28].try_into().ok()?;
    if to == [0u8; 20] {
        return None;
    }
    let reference = if script.len() == 60 { Some(script[28..60].try_into().ok()?) } else { None };
    Some((to, reference))
}

/// the two outputs of a payment, `(satoshis, script)`: the lock, then the OP_RETURN (worth nothing). Anything else in
/// the transaction (inputs, change) is the wallet's; there must be no second mint script.
pub fn payment_outputs(output_key: &[u8; 32], sats: u64, to: &[u8; 20], reference: Option<&[u8; 32]>) -> Vec<(u64, Vec<u8>)> {
    vec![(sats, lock_script(output_key)), (0, mint_script(to, reference))]
}
