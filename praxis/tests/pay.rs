//! The mint script of a payment to a pool: the bytes `PraxisLocks.show` reads (`sol/test/PraxisPool.t.sol`,
//! `test_the_mint_script_bytes`, pins the same two vectors).
use tacit_praxis::pay::{lock_script, mint_script, parse_mint_script, payment_outputs};

const ACCOUNT: [u8; 20] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0a, 0x11, 0xce];

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

#[test]
fn the_script_without_a_reference() {
    // 6a, a push of 26, "PXMINT", the account
    assert_eq!(hex(&mint_script(&ACCOUNT, None)), "6a1a50584d494e5400000000000000000000000000000000000a11ce");
}

#[test]
fn the_script_with_a_reference() {
    let reference = [0x11u8; 32];
    let s = mint_script(&ACCOUNT, Some(&reference));
    assert_eq!(hex(&s), format!("{}{}", "6a3a50584d494e5400000000000000000000000000000000000a11ce", "11".repeat(32)));
    assert_eq!(s.len(), 60);
}

#[test]
fn a_script_reads_back_and_nothing_else_does() {
    let reference = [7u8; 32];
    assert_eq!(parse_mint_script(&mint_script(&ACCOUNT, None)), Some((ACCOUNT, None)));
    assert_eq!(parse_mint_script(&mint_script(&ACCOUNT, Some(&reference))), Some((ACCOUNT, Some(reference))));
    // another tag, a wrong push, a zero account, a lock output, a script of another length
    let mut other = mint_script(&ACCOUNT, None);
    other[7] = b'U';
    assert_eq!(parse_mint_script(&other), None);
    let mut push = mint_script(&ACCOUNT, None);
    push[1] = 0x19;
    assert_eq!(parse_mint_script(&push), None);
    assert_eq!(parse_mint_script(&mint_script(&[0u8; 20], None)), None);
    assert_eq!(parse_mint_script(&lock_script(&[9u8; 32])), None);
    assert_eq!(parse_mint_script(&mint_script(&ACCOUNT, None)[..27]), None);
}

#[test]
fn a_payment_pays_the_lock_then_names_the_account() {
    let key = [5u8; 32];
    let outs = payment_outputs(&key, 10_000, &ACCOUNT, None);
    assert_eq!(outs.len(), 2);
    assert_eq!(outs[0], (10_000, lock_script(&key)));
    assert_eq!(hex(&outs[0].1), format!("5120{}", "05".repeat(32)));
    assert_eq!(outs[1], (0, mint_script(&ACCOUNT, None)));
}
