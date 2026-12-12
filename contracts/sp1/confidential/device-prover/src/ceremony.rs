// ceremony.rs: once, this machine adds a contribution to the Tacit Praxis phase-1 ceremony (ceremony-phase1/README.md: the
// BLS12-381 powers of tau at 2^25 behind Praxis's next proving keys), for the ceremony's points to the mining address.
//
// While mining is on and the ceremony is open, the prover takes one turn away from the proof pool: it finishes the pool job it has,
// leases no other, and runs the ceremony's own tool (tacit-p1ceremony contribute, in the pool lane, so it waits behind every person
// in the ceremony's queue), with the mining address as its handle. The tool streams the head down (about 10 GB), adds fresh randomness
// that is dropped when it exits (a block of points at a time on every core: under 1 GB of memory, about 10 core-hours: about 70
// minutes on 8 server cores), uploads the result and checks the coordinator's signed receipt; then mining carries on as before. A proof of the owner's own comes first: one that
// starts or waits stops the contribution (the tool gives up its place cleanly), and it is tried again later. It needs about 4 GB of
// memory, 4 or more cores and 22 GB of free disk, and is skipped on battery.
//
// The tool is fetched from the ceremony's release and checked against the SHA-256 pinned here; the coordinator's key is pinned too
// (the tool checks the receipt against it). Only the coordinator's address is read at run time, from the ceremony's HTTPS window
// (GET /api/coordinator), so the coordinator can move without a new release of this program. Until INFO, KEY and TOOLS are filled in
// (once the coordinator is running and the tool released) the job stays idle: "the ceremony is not open".
//
// Files (in ~/.tacit-prover): ceremony1.json ({on}: absent means on while mining), ceremony1/done.json (the receipt once accepted: then
// never again), ceremony1/tacit-p1ceremony (the tool), ceremony1/log (its output). The phase-2 ceremony's files (ceremony/) are left as
// they are: a machine that contributed to it contributes to this one too. Env: TACIT_CEREMONY=0 (never), TACIT_CEREMONY_INFO (another
// https window, for testing).
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const INFO: &str = "https://tacit.finance/ceremony1/info.json"; // the phase-1 ceremony's https window, once it runs
const KEY: &str = "109b804e1e20c7800965130016dcb1550e0de087f6e032057ad822588ee621ab";// the phase-1 coordinator's ed25519 key (hex), once it is set up
const RELEASE: &str = "https://github.com/z0r0z/tacit/releases/download/ceremony1-v1.0.0";
// SHA256SUMS of the release (built reproducibly by ceremony-phase1/release.sh); empty until it is released
const TOOLS: &[(&str, &str, &str)] = &[
    ("macos", "aarch64", "218adede703438f1114d2a0f56db140011b3000898d150c5f9470571ad95a09a"),
    ("macos", "x86_64", "d46eda01655618ee24e48899db056a350d6af41a573d9c2490c75f941608e065"),
    ("linux", "x86_64", "3f4f38ed1dc4eee692ccd0d5197afd37228273c487166686ce171797ce9b5d05"),
    ("linux", "aarch64", "5ef14ee49996541de542f649732629981dbfe4622624e478e534745898f0d6be"),
];
const MIN_RAM: u64 = (4 << 30) - (512 << 20); // a 4 GB machine reports a little under 4 GiB
const MIN_DISK: u64 = 22 << 30; // the head and the new file, about 9.7 GB each at 2^25, and room to spare
const MIN_CORES: usize = 4; // the tool's own floor (ceremony-phase1 CheckCores): the upload must start within 10 hours of the claim
const RETRY: Duration = Duration::from_secs(3600);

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
pub fn wants_turn() -> bool { WANTS.load(Ordering::Relaxed) }

fn set_state(s: &'static str, err: Option<String>) { *STATE.lock().unwrap() = (s, err); }

fn tool_for(os: &str, arch: &str) -> Option<(String, &'static str)> {
    let (_, _, sha) = TOOLS.iter().find(|(o, a, _)| *o == os && *a == arch)?;
    let name = format!("tacit-p1ceremony-{}-{}", if os == "macos" { "darwin" } else { "linux" }, if arch == "aarch64" { "arm64" } else { "amd64" });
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
fn done(dir: &Path) -> Option<Value> {
    std::fs::read(dir.join("ceremony1").join("done.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
}
pub fn status(dir: &Path) -> Value {
    let (state, err) = STATE.lock().unwrap().clone();
    json!({ "on": enabled(dir), "state": if done(dir).is_some() { "done" } else { state }, "receipt": done(dir), "error": err })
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

fn info() -> Result<(String, u64), String> {
    let url = std::env::var("TACIT_CEREMONY_INFO").ok().filter(|u| u.starts_with("https://")).unwrap_or_else(|| INFO.into());
    if url.is_empty() || KEY.len() != 64 || TOOLS.is_empty() { return Err("the ceremony is not open".into()) }
    let v: Value = reqwest::blocking::Client::builder().timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?
        .get(url).send().map_err(|e| e.to_string())?.json().map_err(|e| e.to_string())?;
    if v["open"].as_bool() != Some(true) { return Err("the ceremony is not open".into()) }
    let c = v["coordinator"].as_str().unwrap_or("").trim_end_matches('/').to_string();
    if !(c.starts_with("http://") || c.starts_with("https://")) || c.contains(char::is_whitespace) { return Err("no coordinator address".into()) }
    Ok((c, v["queue"].as_u64().unwrap_or(0)))
}

// The tool, fetched once and checked against the pinned hash (a file already here is checked again before each use).
fn tool(dir: &Path) -> Result<PathBuf, String> {
    let (name, sha) = tool_for(std::env::consts::OS, std::env::consts::ARCH).ok_or("no ceremony tool for this platform")?;
    let path = dir.join("tacit-p1ceremony");
    let ok = |p: &Path| std::fs::read(p).map(|b| hex::encode(Sha256::digest(&b)) == sha).unwrap_or(false);
    if !ok(&path) {
        let bytes = reqwest::blocking::Client::builder().timeout(Duration::from_secs(300)).build().map_err(|e| e.to_string())?
            .get(format!("{RELEASE}/{name}")).send().and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?
            .bytes().map_err(|e| e.to_string())?;
        if hex::encode(Sha256::digest(&bytes)) != sha { return Err("the ceremony tool does not match its pinned hash".into()) }
        let tmp = dir.join("tacit-p1ceremony.tmp");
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
fn contribute(ctx: &Ctx, miner: &str, coordinator: &str) -> Result<Value, String> {
    let dir = ctx.dir.join("ceremony1");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // a run that tacit-prover could not finish (a crash, a kill) leaves the tool's work directory with up to two 10 GB files:
    // cleared before each run, or the disk check would fail for good
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        if e.file_name().to_string_lossy().starts_with("tacit-p1ceremony-") && e.path().is_dir() { let _ = std::fs::remove_dir_all(e.path()); }
    }
    set_state("fetching", None);
    let exe = tool(&dir)?;
    run_tool(ctx, &exe, KEY, miner, coordinator)
}

// The tool's turn, from a fetched and checked tool: it runs in ctx.dir/ceremony1 (its work files, its log, the receipt it saves)
// and the receipt for this miner becomes done.json.
fn run_tool(ctx: &Ctx, exe: &Path, key: &str, miner: &str, coordinator: &str) -> Result<Value, String> {
    let dir = ctx.dir.join("ceremony1");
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
            if !st.success() { return Err(format!("the ceremony tool exited with {st}; see ceremony1/log")) }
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
        let mut next_try = Instant::now() + Duration::from_secs(60);
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let miner = (ctx.miner)();
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(0);
            let why = blocked(enabled(&ctx.dir), done(&ctx.dir).is_some(), miner.is_some(), cores, ctx.ram, disk_free(&ctx.dir), crate::gentle::on_battery());
            if let Some(w) = why {
                WANTS.store(false, Ordering::Relaxed);
                set_state("idle", Some(w.into()));
                continue;
            }
            if Instant::now() < next_try || (ctx.owner_busy)() { WANTS.store(false, Ordering::Relaxed); continue; }
            let (coordinator, _queue) = match info() {
                Ok(i) => i,
                Err(e) => { set_state("idle", Some(e)); next_try = Instant::now() + Duration::from_secs(600); continue; }
            };
            // take the turn: no new pool job; start once the current one is done
            WANTS.store(true, Ordering::Relaxed);
            set_state("waiting for the pool job to finish", None);
            while (ctx.pool_busy)() && !(ctx.owner_busy)() { std::thread::sleep(Duration::from_secs(2)); }
            if (ctx.owner_busy)() { WANTS.store(false, Ordering::Relaxed); continue; }
            let r = contribute(&ctx, miner.as_deref().unwrap_or_default(), &coordinator);
            WANTS.store(false, Ordering::Relaxed);
            match r {
                Ok(rc) => { eprintln!("tacit-prover: ceremony contribution accepted as phase1-{}", rc["index"]); set_state("done", None); }
                Err(e) => {
                    eprintln!("tacit-prover: ceremony contribution not made: {e}");
                    set_state("idle", Some(e.clone()));
                    next_try = Instant::now() + if e == "stopped" { Duration::from_secs(900) } else { RETRY };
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
        if INFO.is_empty() || KEY.is_empty() || TOOLS.is_empty() { assert_eq!(info().unwrap_err(), "the ceremony is not open"); }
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
        let d = std::env::temp_dir().join(format!("p1-xtool-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let busy = Arc::new(AtomicBool::new(false));
        let b2 = busy.clone();
        let ctx = Ctx { dir: d.clone(), miner: Box::new(|| None), owner_busy: Arc::new(move || b2.load(Ordering::Relaxed)), pool_busy: Arc::new(|| false), ram: None };
        let miner = "0x00000000000000000000000000000000000000a1";
        let r = run_tool(&ctx, Path::new(&exe), &key, miner, &coord).unwrap_or_else(|e| panic!("{e}: {}", std::fs::read_to_string(d.join("ceremony1/log")).unwrap_or_default()));
        assert_eq!(r["handle"], miner);
        assert!(r["index"].as_u64().unwrap() >= 1 && r["signature"].as_str().unwrap().len() == 128);
        assert_eq!(done(&d).unwrap(), r, "the receipt is kept as done.json");
        eprintln!("xtool: accepted as phase1-{} ({})", r["index"], r["contribution_hash"]);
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
        let e = run_tool(&ctx, Path::new(&exe), &key, "0x00000000000000000000000000000000000000a2", &coord).unwrap_err();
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
            assert_eq!(tool_for("macos", "aarch64").unwrap().0, "tacit-p1ceremony-darwin-arm64");
            assert_eq!(tool_for("linux", "x86_64").unwrap().0, "tacit-p1ceremony-linux-amd64");
        }
        assert!(tool_for("windows", "x86_64").is_none());
    }
}
