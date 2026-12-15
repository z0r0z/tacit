//! Make a share of a lock, or open a lock. Both need a large machine at full size (hundreds of GB of memory).
//!
//!   praxis share [--pool-header <hex>] <export.txt> <statement.json> <seed: 64 hex> <maker: 40 hex> <out.lock>
//!       writes out.lock (the encrypted share) and out.lock.share (its point, signature and maker); the maker is the
//!       Ethereum account that will send the share to the pool, which the signature names. --pool-header is what
//!       `praxis-gate.mjs pool-header` prints (0x and hex, or a file holding it): the share is refused before any
//!       encrypting if the seed's statement does not encode to that header, which the pool would refuse after it
//!   praxis open --output-key <64 hex> [--wait | --wait-proof] <export.txt> <proof.json> <a.lock> [<b.lock> ...]
//!       opens every share with one proof and writes the lock's private key to a.lock.key, only if the shares add up to
//!       --output-key, the lock's Bitcoin output key as the pool lists it (`outputKeyOf(seed)`); --wait-proof reads the
//!       locks first and then waits for the proof files
//!   praxis pay-script <account: 40 hex> [<reference: 64 hex>]
//!       prints the OP_RETURN script (hex) a deposit into a PraxisPool carries, naming the account the pool mints to;
//!       the payment's other output pays the lock (`OP_1 PUSH32 <output key>`), see src/pay.rs
//!   praxis seed [--write-seed] [--pool-header <hex>] <export.txt> <statement.json> <seed: 64 hex> <out.lock>
//!       a lock that holds a 32-byte seed (for a PQSB P2WSH output, praxis/pqsb/): writes out.lock and out.lock.commit
//!       (the seed's hash commitment, public). The seed itself is written to out.lock.maker.seed (mode 0600: derive the
//!       output from it, then delete it) only with --write-seed; without it the seed is not kept anywhere
//!   praxis open-seed [--wait] <export.txt> <proof.json> <a.lock>
//!       opens a seed lock and writes its seed to a.lock.seed (mode 0600)
//!
//! export.txt is the gnark BLS12-381 key (and, for open, the proof) as sp1's `export` tool prints it; statement.json needs
//! only "public_inputs"; every maker of a lock uses the same statement and seed.
use ark_bls12_381::Fr;
use std::io::{BufReader, BufWriter, Write};
use std::time::Instant;
use zeroize::Zeroize;
use tacit_praxis::enc::Builder;
use tacit_praxis::file::read;
use tacit_praxis::g16_bls::{encode, p_big};
use tacit_praxis::lock::{check_output_key, check_pool_header, check_statement, header, lock_point, lock_secret, make_seed_to, make_to, open, open_seed, Share, TABLE4};
use tacit_praxis::sp1::{proof_from_export, public_from_json, vk_from_export};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn unhex<const N: usize>(s: &str) -> Result<[u8; N]> {
    let s = s.trim();
    if s.len() != 2 * N || !s.is_ascii() { return Err(format!("expected {} hex characters", 2 * N).into()); }
    let mut out = [0u8; N];
    for (i, v) in out.iter_mut().enumerate() { *v = u8::from_str_radix(&s[2 * i..2 * i + 2], 16)?; }
    Ok(out)
}
fn stage<T>(name: &str, f: impl FnOnce() -> T) -> T {
    let t = Instant::now();
    let out = f();
    println!("{name}: {:.1} s", t.elapsed().as_secs_f64());
    out
}

fn share(args: &[String]) -> Result<()> {
    let (pool_header, args) = split_pool_header(args)?;
    let [export, statement, seed, maker, out] = &args[..] else { return Err("share takes five arguments".into()) };
    let vk = vk_from_export(&std::fs::read_to_string(export)?);
    let public = public_from_json(&std::fs::read_to_string(statement)?);
    let mut b = Builder::<Fr>::new(p_big(), 8);
    stage("encode the statement", || encode(&mut b, &vk, &public, None));
    let (system, _) = b.finish();
    let public: [Fr; 5] = public.try_into().map_err(|_| "five public inputs")?;
    let h = header(&system, &TABLE4, unhex::<32>(seed)?, public);
    check_statement(&h)?;
    if let Some(pool) = &pool_header { check_pool_header(&h, pool)?; }
    let maker = unhex::<20>(maker)?;
    // encrypted and written a row at a time (`lock::make_to`): the lock's points are never all in memory
    let share = stage("encrypt and write the share", || make_to(&system, &h, &maker, &mut BufWriter::new(std::fs::File::create(out)?)))?;
    std::fs::write(format!("{out}.share"), format!("{}\n{}\n{}\n", hex(&share.point), hex(&share.proof), hex(&maker)))?;
    println!("share {}", hex(&share.point));
    Ok(())
}

/// a file only its owner reads, never overwritten
fn write_private(path: &str, text: &str) -> Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(text.as_bytes())?;
    Ok(())
}

/// a lock file opens only with a proof of its own statement, on a system of its own size: a file that says otherwise
/// is refused here, not left to fail (or panic) in the decryption
fn check_opens(h: &tacit_praxis::file::Header, public: &[Fr], unknowns: usize) -> Result<()> {
    if h.public.as_slice() != public { return Err("the proof's public inputs are not the lock's".into()); }
    if h.unknowns != unknowns { return Err("the lock was made for another statement: its unknowns differ".into()); }
    Ok(())
}

/// `--pool-header <hex or a file of it>`: the header the pool builds for the seed, and the other arguments
fn split_pool_header(args: &[String]) -> Result<(Option<Vec<u8>>, Vec<String>)> {
    let Some(at) = args.iter().position(|a| a == "--pool-header") else { return Ok((None, args.to_vec())) };
    let value = args.get(at + 1).ok_or("--pool-header takes the header, in hex or as a file")?;
    let text = if std::path::Path::new(value).is_file() { std::fs::read_to_string(value)? } else { value.clone() };
    let text = text.trim().trim_start_matches("0x");
    if text.len() % 2 != 0 || !text.bytes().all(|c| c.is_ascii_hexdigit()) { return Err("--pool-header is not hex".into()); }
    let bytes = (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16)).collect::<std::result::Result<Vec<u8>, _>>()?;
    let rest = args.iter().enumerate().filter(|(i, _)| *i != at && *i != at + 1).map(|(_, a)| a.clone()).collect();
    Ok((Some(bytes), rest))
}

/// `--write-seed` is the one switch of `seed`: returns it and the other arguments
fn split_write_seed(args: &[String]) -> (bool, Vec<String>) {
    (args.iter().any(|a| a == "--write-seed"), args.iter().filter(|a| *a != "--write-seed").cloned().collect())
}

fn seed_lock(args: &[String]) -> Result<()> {
    let (pool_header, args) = split_pool_header(args)?;
    let (write_seed, args) = split_write_seed(&args);
    let [export, statement, seed, out] = &args[..] else { return Err("seed takes four arguments".into()) };
    let vk = vk_from_export(&std::fs::read_to_string(export)?);
    let public = public_from_json(&std::fs::read_to_string(statement)?);
    let mut b = Builder::<Fr>::new(p_big(), 8);
    stage("encode the statement", || encode(&mut b, &vk, &public, None));
    let (system, _) = b.finish();
    let public: [Fr; 5] = public.try_into().map_err(|_| "five public inputs")?;
    let h = header(&system, &TABLE4, unhex::<32>(seed)?, public);
    check_statement(&h)?;
    if let Some(pool) = &pool_header { check_pool_header(&h, pool)?; }
    let (mut secret, commitment) = stage("encrypt and write the seed", || make_seed_to(&system, &h, &mut BufWriter::new(std::fs::File::create(out)?)))?;
    if write_seed {
        write_private(&format!("{out}.maker.seed"), &format!("{}\n", hex(&secret)))?;
    } else {
        eprintln!("the seed was not written anywhere (pass --write-seed to keep it in {out}.maker.seed)");
    }
    secret.zeroize();
    // last: its presence says the lock file is whole (`open-seed --wait`)
    std::fs::write(format!("{out}.commit"), format!("{}\n", hex(&commitment)))?;
    println!("commitment {}", hex(&commitment));
    Ok(())
}

fn open_seed_cmd(args: &[String]) -> Result<()> {
    let wait = args.iter().any(|a| a == "--wait");
    let args: Vec<String> = args.iter().filter(|a| *a != "--wait").cloned().collect();
    let [export, proof_json, lock] = &args[..] else { return Err("open-seed takes an export file, a proof file and a lock file".into()) };
    let text = std::fs::read_to_string(export)?;
    let (vk, proof) = (vk_from_export(&text), proof_from_export(&text));
    let public = public_from_json(&std::fs::read_to_string(proof_json)?);
    if !vk.verify(&public, &proof) { return Err("the proof does not verify".into()); }
    let mut b = Builder::<Fr>::new(p_big(), 8);
    stage("encode the proof", || encode(&mut b, &vk, &public, Some(&proof)));
    let (system, values) = b.finish();
    while wait && !std::path::Path::new(&format!("{lock}.commit")).exists() {
        std::thread::sleep(std::time::Duration::from_secs(10));
    }
    if wait { std::thread::sleep(std::time::Duration::from_secs(5)); }
    let commitment = unhex::<32>(&std::fs::read_to_string(format!("{lock}.commit"))?)?;
    let (h, ct) = stage("read", || read(&mut BufReader::new(std::fs::File::open(lock)?)))?;
    check_opens(&h, &public, system.n)?;
    let mut seed = stage("open", || open_seed(&system, &values, &h, &commitment, &ct))?;
    write_private(&format!("{lock}.seed"), &format!("{}\n", hex(&seed)))?;
    seed.zeroize();
    println!("opened the seed lock {}: seed written to {lock}.seed", hex(&commitment));
    Ok(())
}

fn open_all(args: &[String]) -> Result<()> {
    // --wait: encode the proof first and wait for the lock files (each is complete once its .share exists), so an opener
    // can start while the lock is still being made
    // --wait-proof: read the lock files first, then wait for the proof files (the export last, put in place whole by a
    // rename), so the read overlaps the proving
    let wait = args.iter().any(|a| a == "--wait");
    let wait_proof = args.iter().any(|a| a == "--wait-proof");
    // the lock's output key, from the pool (`outputKeyOf(seed)`) and never from the files: what the shares must add up to
    let at = args.iter().position(|a| a == "--output-key").ok_or("open needs --output-key <64 hex>: the lock's output key as the pool lists it")?;
    let output_key = unhex::<32>(args.get(at + 1).ok_or("--output-key takes 64 hex characters")?)?;
    let args: Vec<String> = args.iter().enumerate().filter(|(i, a)| *a != "--wait" && *a != "--wait-proof" && *i != at && *i != at + 1).map(|(_, a)| a.clone()).collect();
    let [export, proof_json, locks @ ..] = &args[..] else { return Err("open takes an export file, a proof file and lock files".into()) };
    if locks.is_empty() { return Err("no lock files".into()); }
    let mut read_first = Vec::new();
    if wait_proof {
        for path in locks {
            read_first.push(Some(stage("read", || read(&mut BufReader::new(std::fs::File::open(path)?)))?));
        }
        while !std::path::Path::new(export).exists() || !std::path::Path::new(proof_json).exists() {
            std::thread::sleep(std::time::Duration::from_secs(10));
        }
        std::thread::sleep(std::time::Duration::from_secs(5));
    }
    let text = std::fs::read_to_string(export)?;
    let (vk, proof) = (vk_from_export(&text), proof_from_export(&text));
    let public = public_from_json(&std::fs::read_to_string(proof_json)?);
    if !vk.verify(&public, &proof) { return Err("the proof does not verify".into()); }
    let mut b = Builder::<Fr>::new(p_big(), 8);
    stage("encode the proof", || encode(&mut b, &vk, &public, Some(&proof)));
    let (system, values) = b.finish();
    let (mut first, mut shares, mut scalars) = (None, vec![], vec![]);
    for (i, path) in locks.iter().enumerate() {
        while wait && !std::path::Path::new(&format!("{path}.share")).exists() {
            std::thread::sleep(std::time::Duration::from_secs(10));
        }
        // the .share file is three short lines written in one call: give it a moment to land whole
        if wait { std::thread::sleep(std::time::Duration::from_secs(5)); }
        let (h, ct) = match read_first.get_mut(i).and_then(Option::take) {
            Some(done) => done,
            None => stage("read", || read(&mut BufReader::new(std::fs::File::open(path)?)))?,
        };
        check_opens(&h, &public, system.n)?;
        if *first.get_or_insert_with(|| h.clone()) != h { return Err(format!("{path} belongs to another lock").into()); }
        let text = std::fs::read_to_string(format!("{path}.share"))?;
        let mut lines = text.lines();
        let share = Share { point: unhex(lines.next().unwrap_or(""))?, proof: unhex(lines.next().unwrap_or(""))? };
        let maker = unhex::<20>(lines.next().unwrap_or(""))?;
        scalars.push(stage("open", || open(&system, &values, &h, &maker, &share, &ct))?);
        shares.push((maker, share));
    }
    let point = lock_point(&first.expect("at least one lock"), &shares).ok_or("a share does not verify")?;
    check_output_key(&point, &output_key)?;
    let out = format!("{}.key", locks[0]);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut key = lock_secret(&scalars);
    writeln!(options.open(&out)?, "{}", hex(&key))?;
    key.zeroize();
    println!("opened the lock {}: its INTERNAL private key is written to {out} (spend with the BIP-341 tweak applied: negate it if the point's y is odd, then add H_TapTweak(x))", hex(&point));
    Ok(())
}

fn pay_script(args: &[String]) -> Result<()> {
    let to: [u8; 20] = unhex(args.first().ok_or("pay-script <account: 40 hex> [<reference: 64 hex>]")?)?;
    if to == [0u8; 20] {
        return Err("the account to mint to is not zero".into());
    }
    let reference: Option<[u8; 32]> = args.get(1).map(|r| unhex(r)).transpose()?;
    println!("{}", hex(&tacit_praxis::pay::mint_script(&to, reference.as_ref())));
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("share") => share(&args[1..]),
        Some("open") => open_all(&args[1..]),
        Some("pay-script") => pay_script(&args[1..]),
        Some("seed") => seed_lock(&args[1..]),
        Some("open-seed") => open_seed_cmd(&args[1..]),
        _ => Err("usage: praxis share|open|pay-script|seed|open-seed (see the top of src/bin/praxis.rs)".into()),
    };
    if let Err(e) = result {
        eprintln!("{e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::split_write_seed;

    #[test]
    fn the_seed_is_kept_only_when_asked() {
        let args: Vec<String> = ["a", "b", "c", "d"].iter().map(|x| x.to_string()).collect();
        assert_eq!(split_write_seed(&args), (false, args.clone()));
        let mut with = args.clone();
        with.insert(2, "--write-seed".into());
        assert_eq!(split_write_seed(&with), (true, args));
    }
}
