//! Prints the BridgeGate's genesis digest for a Bitcoin resume height: `GateScan::genesis_at(height).digest()`, the value passed to the
//! gate's constructor (GATE_GENESIS_DIGEST in script/DeployBridgeGate.s.sol) beside the hash of the Bitcoin block at that height
//! (GATE_GENESIS_ANCHOR). The relay's first batch must then start at `height + 1`.
//!
//!   cargo run --offline --example gate_genesis -- 880000
//!
//! The digest does not depend on the gate's address: the Ethereum-reflection digest chain is seeded per gate inside the guest.

fn main() {
    let arg = std::env::args().nth(1).unwrap_or_else(|| {
        eprintln!("usage: gate_genesis <bitcoin height>");
        std::process::exit(2);
    });
    let height: u64 = arg.parse().unwrap_or_else(|_| {
        eprintln!("the height must be a whole number, got {arg:?}");
        std::process::exit(2);
    });
    let digest = cxfer_core::gate_scan::GateScan::genesis_at(height).digest();
    println!("0x{}", hex::encode(digest));
}
