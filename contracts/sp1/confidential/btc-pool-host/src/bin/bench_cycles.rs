//! Executes any guest ELF (argv[1]) locally with u32 inputs (argv[2..]) written to stdin in order, and
//! prints {"instructions","gas","syscalls","exit"}. Measurement only: no proving, no network.
use serde_json::json;
use sp1_sdk::blocking::{Prover, ProverClient};
use sp1_sdk::{Elf, SP1Stdin};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bytes = std::fs::read(&args[1]).expect("read elf");
    let elf: &'static [u8] = Box::leak(bytes.into_boxed_slice());
    let mut stdin = SP1Stdin::new();
    for a in &args[2..] {
        stdin.write(&a.parse::<u32>().expect("u32 arg"));
    }
    let client = ProverClient::builder().cpu().build();
    let (_, report) = client.execute(Elf::Static(elf), stdin).calculate_gas(true).run().expect("execute");
    println!("{}", json!({ "instructions": report.total_instruction_count(), "gas": report.gas(),
        "syscalls": report.total_syscall_count(), "exit": report.exit_code }));
}
