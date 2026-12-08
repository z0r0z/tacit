
fn parts(path: &str) -> Vec<Vec<u8>> {
    let input = std::fs::read(path).unwrap();
    let mut offset = 0;
    let mut parts = Vec::new();

    while offset < input.len() {
        let n = u32::from_le_bytes(
            input[offset..offset + 4].try_into().unwrap()
        ) as usize;
        offset += 4;
        parts.push(input[offset..offset + n].to_vec());
        offset += n;
    }

    assert_eq!(offset, input.len());
    assert_eq!(parts.len(), 9);
    assert_eq!(parts[0], vec![2]);
    parts
}

fn confirm_exit_one(error: &str) {
    let normalized = error.to_ascii_lowercase();
    let tokens: Vec<&str> = normalized
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect();

    assert!(
        tokens.windows(3).any(|w| w == ["exit", "code", "1"])
            || tokens.windows(2).any(|w| w == ["exitcode", "1"]),
        "Unclassified executor failure: {error}"
    );
}

use sp1_sdk::{
    blocking::{Prover, ProverClient},
    Elf, SP1Stdin,
};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let elf: &'static [u8] = Box::leak(
        std::fs::read(&args[1]).unwrap().into_boxed_slice()
    );

    let mut stdin = SP1Stdin::new();

    for part in parts(&args[2]) {
        stdin.write_vec(part);
    }

    let client = ProverClient::builder().mock().build();

    match client.execute(Elf::Static(elf), stdin).run() {
        Err(e) => {
            println!("SP1 rejection: {e:?}");
            confirm_exit_one(&format!("{e:?} {e}"));
        }
        Ok((_, report)) => {
            println!("SP1 exit code: {}", report.exit_code);
            assert_eq!(report.exit_code, 1);
        }
    }

    println!("PASS: SP1 rejects corrupted checkpoint");
}
