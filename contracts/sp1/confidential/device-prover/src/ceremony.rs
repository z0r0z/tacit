// ceremony.rs: once per ceremony, this machine adds a contribution to Tacit Praxis's BLS12-381 setup, for the ceremony's points to the
// mining address: phase 1 (ceremony-phase1/README.md: the powers of tau at 2^25 behind Praxis's next proving keys), then each phase 2 on
// its sealed output (ceremony-bls-phase2/: the lock keys, SP1's wrap circuit at 2^24, and the pool keys, pool v2's transact circuit).
// The ceremonies are taken in that order, one turn at a time: CHAINS.
//
// While mining is on and a ceremony is open, the prover takes one turn away from the proof pool: it finishes the pool job it has,
// leases no other, and runs the ceremony's own tool (tacit-p1ceremony or tacit-bls-p2ceremony contribute, in the pool lane, so it waits
// behind every person in the ceremony's queue), with the mining address as its handle. Phase 1's tool streams the head down (about
// 10 GB), adds fresh randomness that is dropped when it exits (a block of points at a time on every core: under 1 GB of memory, about 10
// core-hours: about 70 minutes on 8 server cores), uploads the result and checks the coordinator's signed receipt; a phase 2 does the
// same with a smaller file (the lock keys about 1.6 GB, the pool keys a few MB); then mining carries on as before. A proof of the
// owner's own comes first: one that starts or waits stops the contribution (the tool gives up its place cleanly), and it is tried
// again later. It needs about 4 GB of memory, 4 or more cores and the ceremony's disk (22 GB for phase 1, 5 GB and 1 GB for the phase
// 2s), and is skipped on battery.
//
// Each tool is fetched from its ceremony's release and checked against the SHA-256 pinned here; each coordinator's key is pinned too
// (the tool checks the receipt against it). Only the coordinator's address is read at run time, from the ceremony's info file on the
// page (https://tacit.finance/ceremony1/info.json, ceremony2-wrap/, ceremony2-pool/: {open, coordinator}), so a coordinator can move
// without a new release of this program, and "open": false pauses every prover's turn on it. Until a ceremony's key and tools are
// filled in (once its coordinator is running and its tool released) the job passes over it: "the ceremony is not open".
//
// Files (in ~/.tacit-prover): ceremony1.json ({on}: absent means on while mining; one switch for every ceremony), and per ceremony its
// directory (ceremony1/, ceremony2-wrap/, ceremony2-pool/) with done.json (the receipt once accepted: then never again), the tool
// and log (its output). The old phase-2 ceremony's files (ceremony/) are left as they are. Env: TACIT_CEREMONY=0 (never),
// TACIT_CEREMONY_INFO (another https info file for phase 1, for testing).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const INFO: &str = "https://tacit.finance/ceremony1/info.json"; // the phase-1 ceremony's https window, once it runs
const KEY: &str = "109b804e1e20c7800965130016dcb1550e0de087f6e032057ad822588ee621ab";// the phase-1 coordinator's ed25519 key (hex), once it is set up
const RELEASE: &str = "https://github.com/z0r0z/tacit/releases/download/ceremony1-v1.2.0";
// SHA256SUMS of the release (built reproducibly by ceremony-phase1/release.sh); empty until it is released
const TOOLS: &[(&str, &str, &str)] = &[
    ("macos", "aarch64", "c570e911ca510ce7a80a5aee8c4e95ec97b42642f1bed68fb955412aa70c5c52"),
    ("macos", "x86_64", "82a53ddbcf72c7f6f9729b83f9103e065dc1f527b2bc6d5cb4dc0ce9c0f4bb37"),
    ("linux", "x86_64", "b6e15f3070547d49978ae15bb8b4192d62bba3c02a52eef23c31c394e01b525d"),
    ("linux", "aarch64", "c267c1faeb4ed8ce10121aacfe8eb9b963fb88740e35d88f227d4648bfabee73"),
];
const MIN_RAM: u64 = (4 << 30) - (512 << 20); // a 4 GB machine reports a little under 4 GiB
const MIN_DISK: u64 = 22 << 30; // the head and the new file, about 9.7 GB each at 2^25, and room to spare
const MIN_CORES: usize = 4; // the tool's own floor (ceremony-phase1 CheckCores): the upload must start within 10 hours of the claim
const RETRY: Duration = Duration::from_secs(3600);

// The phase-2 ceremonies: one tool (tacit-bls-p2ceremony, ceremony-bls-phase2/release.sh) for both chains, each chain with its own
// coordinator and key. Empty until each is set up; the /prove card (dapp/prove/phase1.js) pins the same release, hashes and keys.
const P2_RELEASE: &str = "https://github.com/z0r0z/tacit/releases/download/ceremony2-v1.0.0"; // https://github.com/z0r0z/tacit/releases/download/ceremony2-v1.0.0 once released
const WRAP_KEY: &str = "b98378934e80ff2a2d1c724d27927646fa7ec3c2bccbf404d3dddaf5b0ecc363"; // the lock-key (wrap circuit) coordinator's ed25519 key (hex)
const POOL_KEY: &str = "01d49af0ade5734108aa290ae437619553f343ac4d4b9d648b140374b06ba64c"; // the pool-key (transact circuit) coordinator's ed25519 key (hex)
// SHA256SUMS of the phase-2 release, one line each marked `// p2` (tests/prove-phase1.test.mjs reads them); empty until it is released
const P2_TOOLS: &[(&str, &str, &str)] = &[
    ("macos", "aarch64", "8d3ecdd7ebb6ff03a2f91025fe8bfa64b249efb9c3035e780e7c72dfe28bd492"), // p2
    ("macos", "x86_64", "41a8eb1ef252ccbfae2f2b891ca621ccc6c11eefcf2c50a61b57a76f9ccc3da0"), // p2
    ("linux", "x86_64", "0bdec670bd89a87a12a866a7221483367cdc13d426891df47e84e457827c37cb"), // p2
    ("linux", "aarch64", "e19bec4d8f11d673925f6c042030251f253f7e6ba6adae715e7ccaec7348a5f5"), // p2
];

// One ceremony the job takes a turn on.
pub struct Chain {
    pub id: &'static str,   // its name on the /prove card: phase1, wrap, pool
    dir: &'static str,      // its directory in ~/.tacit-prover
    info: &'static str,     // its info file ({open, coordinator})
    key: &'static str,
    release: &'static str,
    tool: &'static str,
    tools: &'static [(&'static str, &'static str, &'static str)],
    min_disk: u64,          // the head and the new file, and room to spare
}

// In the order the turns are taken: phase 1 first (the phase 2s open on its sealed output), then the lock keys, then the pool keys.
pub const CHAINS: &[Chain] = &[
    Chain { id: "phase1", dir: "ceremony1", info: INFO, key: KEY, release: RELEASE, tool: "tacit-p1ceremony", tools: TOOLS, min_disk: MIN_DISK },
    Chain { id: "wrap", dir: "ceremony2-wrap", info: "https://tacit.finance/ceremony2-wrap/info.json", key: WRAP_KEY, release: P2_RELEASE, tool: "tacit-bls-p2ceremony", tools: P2_TOOLS, min_disk: 5 << 30 },
    Chain { id: "pool", dir: "ceremony2-pool", info: "https://tacit.finance/ceremony2-pool/info.json", key: POOL_KEY, release: P2_RELEASE, tool: "tacit-bls-p2ceremony", tools: P2_TOOLS, min_disk: 1 << 30 },
];

pub struct Ctx {
    pub dir: PathBuf,
    pub miner: Box<dyn Fn() -> Option<String> + Send + Sync>,
    pub owner_busy: Arc<dyn Fn() -> bool + Send + Sync>, // a proof of the owner's own is running or waiting
    pub pool_busy: Arc<dyn Fn() -> bool + Send + Sync>,  // a pool job is being proved
    pub ram: Option<u64>,
}

// The mining loop leases no pool job while this is set: the ceremony is waiting for the current one to end, or running.
static WANTS: AtomicBool = AtomicBool::new(false);
static STATE: Mutex<(&'static str, Option<String>)> = Mutex::new(("idle", None));
static AT: Mutex<Option<&'static str>> = Mutex::new(None); // the ceremony the current turn is on
pub fn wants_turn() -> bool { WANTS.load(Ordering::Relaxed) }

fn set_state(s: &'static str, err: Option<String>) { *STATE.lock().unwrap() = (s, err); }

fn tool_for(c: &Chain, os: &str, arch: &str) -> Option<(String, &'static str)> {
    let (_, _, sha) = c.tools.iter().find(|(o, a, _)| *o == os && *a == arch)?;
    let name = format!("{}-{}-{}", c.tool, if os == "macos" { "darwin" } else { "linux" }, if arch == "aarch64" { "arm64" } else { "amd64" });
    Some((name, sha))
}

pub fn enabled(dir: &Path) -> bool {
    if std::env::var("TACIT_CEREMONY").as_deref() == Ok("0") { return false; }
    let s: Value = std::fs::read(dir.join("ceremony1.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null);
    s["on"].as_bool().unwrap_or(true)
}
pub fn set(dir: &Path, on: bool) -> Result<(), String> {
    let _ = std::fs::create_dir_all(dir);
    std::fs::write(dir.join("ceremony1.json"), json!({ "on": on }).to_string()).map_err(|e| e.to_string())
}
fn done_in(dir: &Path, c: &Chain) -> Option<Value> {
    std::fs::read(dir.join(c.dir).join("done.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
}
fn done(dir: &Path) -> Option<Value> { done_in(dir, &CHAINS[0]) }
// GET /ceremony: the switch, what the job is doing (and on which ceremony), phase 1's receipt as before, and each ceremony's receipt
// (the /prove card's rows: dapp/prove/phase1.js cleanLocal)
pub fn status(dir: &Path) -> Value {
    let (state, err) = STATE.lock().unwrap().clone();
    let at = *AT.lock().unwrap();
    let chains: serde_json::Map<String, Value> = CHAINS.iter().map(|c| (c.id.to_string(), json!({ "receipt": done_in(dir, c) }))).collect();
    let all_done = CHAINS.iter().all(|c| done_in(dir, c).is_some());
    json!({ "on": enabled(dir), "state": if all_done { "done" } else { state }, "receipt": done(dir), "error": err, "chain": at, "chains": chains })
}

fn disk_free(dir: &Path) -> Option<u64> {
    let out = Command::new("df").arg("-k").arg(dir).output().ok()?;
    let line = String::from_utf8(out.stdout).ok()?.lines().nth(1)?.to_string();
    Some(line.split_whitespace().nth(3)?.parse::<u64>().ok()? * 1024)
}

// Why the machine should not take its turn now, or None.
pub fn blocked(enabled: bool, done: bool, miner: bool, cores: usize, ram: Option<u64>, disk: Option<u64>, battery: bool) -> Option<&'static str> {
    if !enabled { return Some("switched off") }
    if done { return Some("already contributed") }
    if !miner { return Some("mining is off") }
    if cores != 0 && cores < MIN_CORES { return Some("needs 4 or more cores") }
    if ram.map_or(true, |r| r < MIN_RAM) { return Some("needs about 4 GB of memory") }
    if disk.map_or(true, |d| d < MIN_DISK) { return Some("needs about 22 GB of free disk") }
    if battery { return Some("on battery") }
    None
}

// Why this ceremony's turn should not be taken now (the machine's own gate passed), or None: it was made, or the disk is short for it.
pub fn chain_blocked(c: &Chain, done: bool, disk: Option<u64>) -> Option<String> {
    if done { return Some("already contributed".into()) }
    if disk.map_or(true, |d| d < c.min_disk) { return Some(format!("needs about {} GB of free disk", c.min_disk >> 30)) }
    None
}

// The ceremony to try next: the first in CHAINS whose turn is not blocked and whose last try is long enough ago (due).
pub fn next_chain(blocked: &[Option<String>], due: &[bool]) -> Option<usize> {
    (0..CHAINS.len()).find(|&i| blocked[i].is_none() && due[i])
}

fn info(c: &Chain) -> Result<(String, u64), String> {
    let test = if c.id == "phase1" { std::env::var("TACIT_CEREMONY_INFO").ok().filter(|u| u.starts_with("https://")) } else { None };
    let url = test.unwrap_or_else(|| c.info.into());
    if url.is_empty() || c.key.len() != 64 || c.tools.is_empty() || c.release.is_empty() { return Err("the ceremony is not open".into()) }
    let v: Value = reqwest::blocking::Client::builder().timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?
        .get(url).send().map_err(|e| e.to_string())?.json().map_err(|e| e.to_string())?;
    if v["open"].as_bool() != Some(true) { return Err("the ceremony is not open".into()) }
    let c = v["coordinator"].as_str().unwrap_or("").trim_end_matches('/').to_string();
    if !(c.starts_with("http://") || c.starts_with("https://")) || c.contains(char::is_whitespace) { return Err("no coordinator address".into()) }
    Ok((c, v["queue"].as_u64().unwrap_or(0)))
}

// The tool, fetched once and checked against the pinned hash (a file already here is checked again before each use).
fn tool(c: &Chain, dir: &Path) -> Result<PathBuf, String> {
    let (name, sha) = tool_for(c, std::env::consts::OS, std::env::consts::ARCH).ok_or("no ceremony tool for this platform")?;
    let path = dir.join(c.tool);
    let ok = |p: &Path| std::fs::read(p).map(|b| hex::encode(Sha256::digest(&b)) == sha).unwrap_or(false);
    if !ok(&path) {
        let bytes = reqwest::blocking::Client::builder().timeout(Duration::from_secs(300)).build().map_err(|e| e.to_string())?
            .get(format!("{}/{name}", c.release)).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?
            .bytes().map_err(|e| e.to_string())?;
        if hex::encode(Sha256::digest(&bytes)) != sha { return Err("the ceremony tool does not match its pinned hash".into()) }
        let tmp = dir.join(format!("{}.tmp", c.tool));
        std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    }
    if !ok(&path) { return Err("the ceremony tool does not match its pinned hash".into()) }
    Ok(path)
}

fn terminate(pid: u32) {
    // SIGTERM, so the tool gives up its place in the queue and removes its files
    let _ = Command::new("kill").arg("-TERM").arg(pid.to_string()).status();
}

// One contribution: Ok(receipt) when accepted, Err(why) otherwise (Err("stopped") when a proof of the owner's came first).
fn contribute(ctx: &Ctx, c: &Chain, miner: &str, coordinator: &str) -> Result<Value, String> {
    let dir = ctx.dir.join(c.dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // a run that tacit-prover could not finish (a crash, a kill) leaves the tool's work directory with up to two 10 GB files:
    // cleared before each run, or the disk check would fail for good
    let work = format!("{}-", c.tool);
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        if e.file_name().to_string_lossy().starts_with(&work) && e.path().is_dir() { let _ = std::fs::remove_dir_all(e.path()); }
    }
    set_state("fetching", None);
    let exe = tool(c, &dir)?;
    run_tool(ctx, c, &exe, c.key, miner, coordinator)
}

// The tool's turn, from a fetched and checked tool: it runs in the ceremony's directory (its work files, its log, the receipt it
// saves) and the receipt for this miner becomes done.json. Both tools take the same contribute flags.
fn run_tool(ctx: &Ctx, c: &Chain, exe: &Path, key: &str, miner: &str, coordinator: &str) -> Result<Value, String> {
    let dir = ctx.dir.join(c.dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let log = std::fs::File::create(dir.join("log")).map_err(|e| e.to_string())?;
    set_state("contributing", None);
    let mut child = Command::new(exe)
        .args(["contribute", "--coordinator", coordinator, "--coordinator-key", key, "--name", "tacit-prover", "--handle", miner, "--lane", "pool"])
        .arg("--workdir").arg(&dir).arg("--receipt-dir").arg(&dir)
        .stdin(Stdio::null()).stdout(log.try_clone().map_err(|e| e.to_string())?).stderr(log)
        .spawn().map_err(|e| e.to_string())?;
    let started = Instant::now();
    loop {
        if let Some(st) = child.try_wait().map_err(|e| e.to_string())? {
            if !st.success() { return Err(format!("the ceremony tool exited with {st}; see {}/log", c.dir)) }
            break;
        }
        if (ctx.owner_busy)() || !enabled(&ctx.dir) || started.elapsed() > Duration::from_secs(16 * 3600) {
            terminate(child.id());
            let _ = child.wait();
            return Err("stopped".into());
        }
        std::thread::sleep(Duration::from_millis(500));
    }
    // the receipt the tool saved (it checked the signature, the hash and the head before saving it)
    let receipt = std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("receipt-"))
        .filter_map(|e| std::fs::read(e.path()).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()))
        .find(|r| r["handle"].as_str() == Some(miner))
        .ok_or("no receipt was saved")?;
    std::fs::write(dir.join("done.json"), receipt.to_string()).map_err(|e| e.to_string())?;
    Ok(receipt)
}

pub fn start(ctx: Ctx) {
    std::thread::Builder::new().name("ceremony".into()).spawn(move || {
        let mut next_try = vec![Instant::now() + Duration::from_secs(60); CHAINS.len()];
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let miner = (ctx.miner)();
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0);
            let disk = disk_free(&ctx.dir);
            // the machine's own gate (phase 1's done and disk are its chain's, below)
            let why = blocked(enabled(&ctx.dir), false, miner.is_some(), cores, ctx.ram, Some(u64::MAX), crate::gentle::on_battery());
            if let Some(w) = why {
                WANTS.store(false, Ordering::Relaxed);
                set_state("idle", Some(w.into()));
                continue;
            }
            let now = Instant::now();
            let chain_why: Vec<Option<String>> = CHAINS.iter().map(|c| chain_blocked(c, done_in(&ctx.dir, c).is_some(), disk)).collect();
            let due: Vec<bool> = next_try.iter().map(|t| now >= *t).collect();
            if (ctx.owner_busy)() { WANTS.store(false, Ordering::Relaxed); continue; }
            let Some(i) = next_chain(&chain_why, &due) else {
                WANTS.store(false, Ordering::Relaxed);
                // nothing to do now: say why for the first ceremony not made yet (or that all are made)
                if let Some(w) = chain_why.iter().flatten().find(|w| *w != "already contributed") { set_state("idle", Some(w.clone())); }
                else if chain_why.iter().all(|w| w.as_deref() == Some("already contributed")) { set_state("done", None); }
                continue;
            };
            let c = &CHAINS[i];
            let (coordinator, _queue) = match info(c) {
                Ok(v) => v,
                Err(e) => { set_state("idle", Some(e)); next_try[i] = Instant::now() + Duration::from_secs(600); continue; }
            };
            // take the turn: no new pool job; start once the current one is done
            WANTS.store(true, Ordering::Relaxed);
            *AT.lock().unwrap() = Some(c.id);
            set_state("waiting for the pool job to finish", None);
            while (ctx.pool_busy)() && !(ctx.owner_busy)() { std::thread::sleep(Duration::from_secs(2)); }
            if (ctx.owner_busy)() { WANTS.store(false, Ordering::Relaxed); *AT.lock().unwrap() = None; continue; }
            let r = contribute(&ctx, c, miner.as_deref().unwrap_or_default(), &coordinator);
            WANTS.store(false, Ordering::Relaxed);
            *AT.lock().unwrap() = None;
            match r {
                Ok(rc) => { eprintln!("tacit-prover: ceremony contribution accepted ({}, index {})", c.id, rc["index"]); set_state("idle", None); }
                Err(e) => {
                    eprintln!("tacit-prover: ceremony contribution not made ({}): {e}", c.id);
                    set_state("idle", Some(e.clone()));
                    next_try[i] = Instant::now() + if e == "stopped" { Duration::from_secs(900) } else { RETRY };
                }
            }
        }
    }).expect("ceremony thread");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn eligibility() {
        let gb = |n: u64| Some(n << 30);
        assert_eq!(blocked(true, false, true, 8, gb(8), gb(30), false), None);
        assert_eq!(blocked(false, false, true, 8, gb(8), gb(30), false), Some("switched off"));
        assert_eq!(blocked(true, true, true, 8, gb(8), gb(30), false), Some("already contributed"));
        assert_eq!(blocked(true, false, false, 8, gb(8), gb(30), false), Some("mining is off"));
        assert_eq!(blocked(true, false, true, 8, gb(2), gb(30), false), Some("needs about 4 GB of memory"));
        assert_eq!(blocked(true, false, true, 8, Some((4 << 30) - (300 << 20)), gb(30), false), None, "a 4 GB machine qualifies");
        assert_eq!(blocked(true, false, true, 8, gb(8), gb(20), false), Some("needs about 22 GB of free disk"));
        assert_eq!(blocked(true, false, true, 8, gb(8), gb(30), true), Some("on battery"));
        assert_eq!(blocked(true, false, true, 8, None, gb(30), false), Some("needs about 4 GB of memory"));
        assert_eq!(blocked(true, false, true, 2, gb(8), gb(30), false), Some("needs 4 or more cores"));
        assert_eq!(blocked(true, false, true, 4, gb(8), gb(30), false), None, "four cores qualify");
        assert_eq!(blocked(true, false, true, 0, gb(8), gb(30), false), None, "an unknown count goes on, as the tool's own check does");
    }
    #[test]
    fn closed_until_configured() {
        // with no window, key or release pinned yet the job never reaches a network
        if INFO.is_empty() || KEY.is_empty() || TOOLS.is_empty() { assert_eq!(info(&CHAINS[0]).unwrap_err(), "the ceremony is not open"); }
        // each phase 2 likewise, until its key, release and tools are pinned
        for c in &CHAINS[1..] {
            if c.key.is_empty() || c.tools.is_empty() || c.release.is_empty() { assert_eq!(info(c).unwrap_err(), "the ceremony is not open"); }
        }
    }
    #[test]
    fn chains_in_turn() {
        assert_eq!(CHAINS.iter().map(|c| c.id).collect::<Vec<_>>(), ["phase1", "wrap", "pool"]);
        assert_eq!(CHAINS.iter().map(|c| c.dir).collect::<Vec<_>>(), ["ceremony1", "ceremony2-wrap", "ceremony2-pool"]);
        assert!(CHAINS.iter().all(|c| c.info.starts_with("https://tacit.finance/") && c.info.ends_with("/info.json")));
        assert_eq!(CHAINS[1].tool, "tacit-bls-p2ceremony");
        let gb = |n: u64| Some(n << 30);
        assert_eq!(chain_blocked(&CHAINS[0], false, gb(30)), None);
        assert_eq!(chain_blocked(&CHAINS[0], false, gb(20)).as_deref(), Some("needs about 22 GB of free disk"));
        assert_eq!(chain_blocked(&CHAINS[1], false, gb(20)), None, "the lock keys need 5 GB, not phase 1's 22");
        assert_eq!(chain_blocked(&CHAINS[1], false, gb(3)).as_deref(), Some("needs about 5 GB of free disk"));
        assert_eq!(chain_blocked(&CHAINS[2], false, gb(3)), None);
        assert_eq!(chain_blocked(&CHAINS[2], true, gb(30)).as_deref(), Some("already contributed"));
        assert_eq!(chain_blocked(&CHAINS[2], false, None).as_deref(), Some("needs about 1 GB of free disk"));
        // phase 1 first; once made (or short of disk, or tried lately) the next ceremony
        let free = || vec![None, None, None];
        assert_eq!(next_chain(&free(), &[true, true, true]), Some(0));
        assert_eq!(next_chain(&[Some("already contributed".into()), None, None], &[true, true, true]), Some(1));
        assert_eq!(next_chain(&free(), &[false, true, true]), Some(1), "a ceremony tried lately waits; the next one goes");
        assert_eq!(next_chain(&[Some("already contributed".into()), Some("already contributed".into()), None], &[true, true, false]), None);
        assert_eq!(next_chain(&[Some("needs about 22 GB of free disk".into()), None, None], &[true, true, true]), Some(1));
    }
    #[test]
    fn status_names_each_ceremony() {
        let d = std::env::temp_dir().join(format!("p2-status-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("ceremony2-pool")).unwrap();
        std::fs::write(d.join("ceremony2-pool").join("done.json"), r#"{"index":3,"handle":"0xab"}"#).unwrap();
        let s = status(&d);
        assert_eq!(s["chains"]["pool"]["receipt"]["index"], 3);
        assert!(s["chains"]["phase1"]["receipt"].is_null() && s["chains"]["wrap"]["receipt"].is_null() && s["receipt"].is_null());
        assert_ne!(s["state"], "done", "one ceremony made is not all of them");
        for c in &CHAINS[..2] {
            std::fs::create_dir_all(d.join(c.dir)).unwrap();
            std::fs::write(d.join(c.dir).join("done.json"), r#"{"index":1}"#).unwrap();
        }
        let s = status(&d);
        assert_eq!(s["state"], "done");
        assert_eq!(s["receipt"]["index"], 1, "phase 1's receipt stays where an older page reads it");
        let _ = std::fs::remove_dir_all(&d);
    }
    // The job's own run of the real tool against a real coordinator (a cross-check with the Go side, not a unit test):
    //   TACIT_CEREMONY_XTOOL=<tacit-p1ceremony> TACIT_CEREMONY_XCOORD=http://127.0.0.1:<port> TACIT_CEREMONY_XKEY=<hex> \
    //     cargo test --release xtool -- --ignored --test-threads 1
    // It contributes once in the pool lane with a miner address as the handle (done.json is that receipt), then starts a second turn
    // and stops it once the tool is contributing, as a proof of the owner's would (the tool gives up its place and its files go); a
    // coordinator domain of 2^16 or more gives the stop time to land. The coordinator's chain is then
    // checked with the Go tool (tacit-p1ceremony verify-chain): see ceremony-phase1/README.md.
    #[test]
    #[ignore]
    fn xtool_contributes_and_stops() {
        let (Ok(exe), Ok(coord), Ok(key)) = (std::env::var("TACIT_CEREMONY_XTOOL"), std::env::var("TACIT_CEREMONY_XCOORD"), std::env::var("TACIT_CEREMONY_XKEY")) else {
            panic!("set TACIT_CEREMONY_XTOOL, TACIT_CEREMONY_XCOORD and TACIT_CEREMONY_XKEY");
        };
        // TACIT_CEREMONY_XCHAIN=wrap|pool runs a phase-2 chain's turn with tacit-bls-p2ceremony instead (the contribution only: a pool
        // zkey takes seconds, too short for the stop below to land)
        let chain = std::env::var("TACIT_CEREMONY_XCHAIN").unwrap_or_else(|_| "phase1".into());
        let c = CHAINS.iter().find(|c| c.id == chain).expect("TACIT_CEREMONY_XCHAIN: phase1, wrap or pool");
        let d = std::env::temp_dir().join(format!("p1-xtool-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let busy = Arc::new(AtomicBool::new(false));
        let b2 = busy.clone();
        let ctx = Ctx { dir: d.clone(), miner: Box::new(|| None), owner_busy: Arc::new(move || b2.load(Ordering::Relaxed)), pool_busy: Arc::new(|| false), ram: None };
        let miner = "0x00000000000000000000000000000000000000a1";
        let r = run_tool(&ctx, c, Path::new(&exe), &key, miner, &coord).unwrap_or_else(|e| panic!("{e}: {}", std::fs::read_to_string(d.join(c.dir).join("log")).unwrap_or_default()));
        assert_eq!(r["handle"], miner);
        assert!(r["index"].as_u64().unwrap() >= 1 && r["signature"].as_str().unwrap().len() == 128);
        assert_eq!(done_in(&d, c).unwrap(), r, "the receipt is kept as done.json");
        assert_eq!(status(&d)["chains"][c.id]["receipt"], r);
        eprintln!("xtool: accepted on {} as index {} ({})", c.id, r["index"], r["contribution_hash"]);
        if c.id != "phase1" { let _ = std::fs::remove_dir_all(&d); return; }
        // a second turn, stopped once it has started working: the owner's proof comes first
        let _ = std::fs::remove_file(d.join("ceremony1").join("done.json"));
        let log = d.join("ceremony1").join("log");
        let _ = std::fs::remove_file(&log); // the first turn's log says "contributing:" too
        let t = std::thread::spawn(move || {
            // once the tool is working on its turn (a domain of 2^16 or more gives it seconds of work)
            for _ in 0..1200 {
                if std::fs::read_to_string(&log).unwrap_or_default().contains("contributing:") { break; }
                std::thread::sleep(Duration::from_millis(50));
            }
            busy.store(true, Ordering::Relaxed);
        });
        let e = run_tool(&ctx, &CHAINS[0], Path::new(&exe), &key, "0x00000000000000000000000000000000000000a2", &coord).unwrap_err();
        t.join().unwrap();
        assert_eq!(e, "stopped");
        let left: Vec<_> = std::fs::read_dir(d.join("ceremony1")).unwrap().flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with("tacit-p1ceremony-")).collect();
        assert!(left.is_empty(), "the stopped tool left its work directory: {:?}", left.iter().map(|e| e.path()).collect::<Vec<_>>());
        let _ = std::fs::remove_dir_all(&d);
    }
    #[test]
    fn tools_pinned_per_platform() {
        for (_, _, sha) in TOOLS { assert_eq!(sha.len(), 64); }
        if !TOOLS.is_empty() {
            assert_eq!(tool_for(&CHAINS[0], "macos", "aarch64").unwrap().0, "tacit-p1ceremony-darwin-arm64");
            assert_eq!(tool_for(&CHAINS[0], "linux", "x86_64").unwrap().0, "tacit-p1ceremony-linux-amd64");
        }
        for (_, _, sha) in P2_TOOLS { assert_eq!(sha.len(), 64); }
        if !P2_TOOLS.is_empty() { assert_eq!(tool_for(&CHAINS[1], "linux", "x86_64").unwrap().0, "tacit-bls-p2ceremony-linux-amd64"); }
        assert!(tool_for(&CHAINS[0], "windows", "x86_64").is_none());
    }
}
