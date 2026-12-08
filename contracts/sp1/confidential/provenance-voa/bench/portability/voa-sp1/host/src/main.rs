
use sp1_sdk::{
    blocking::{Prover, ProverClient},
    Elf, SP1Stdin,
};
use std::{fs, path::PathBuf, time::Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let elf: &'static [u8] =
        Box::leak(fs::read(&args[1]).unwrap().into_boxed_slice());
    let dir = PathBuf::from(&args[2]);
    let client = ProverClient::builder().mock().build();

    for (name, size) in [
        ("anchored_walk_1", 128),
        ("cp_257_257", 144),
    ] {
        let input = fs::read(dir.join(format!("{name}.input"))).unwrap();
        let expected = fs::read(dir.join(format!("{name}.ziren"))).unwrap();

        let mut stdin = SP1Stdin::new();
        let mut offset = 0;

        while offset < input.len() {
            let n = u32::from_le_bytes(
                input[offset..offset + 4].try_into().unwrap()
            ) as usize;
            offset += 4;
            stdin.write_vec(input[offset..offset + n].to_vec());
            offset += n;
        }

        assert_eq!(offset, input.len());

        let start = Instant::now();
        let (out, report) =
            client.execute(Elf::Static(elf), stdin).run().unwrap();

        assert_eq!(report.exit_code, 0);
        assert_eq!(out.as_slice().len(), size);
        assert_eq!(out.as_slice(), expected.as_slice());

        fs::write(
            dir.join(format!("{name}.sp1")),
            out.as_slice()
        ).unwrap();

        println!("Scenario: {name}");
        println!("Public values: {}", hex::encode(out.as_slice()));
        println!("SP1 instructions: {}", report.total_instruction_count());
        println!("Execution seconds: {:.2}", start.elapsed().as_secs_f64());
        println!("PASS: SP1-Ziren byte-identical public values");
    }
}
