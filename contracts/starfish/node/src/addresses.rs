//! The node's address book: whole v2 addresses kept by their hash, the 32 bytes a short address carries, and the registrations its
//! leader sends to the ERC-6538 registry for wallets.
//!
//! A lookup needs no trust in the node: the asker takes an address only if its hash is the short form's (the wallet's
//! `shortAddressMatches`). So the book checks only what can be checked without the wallet's keys: an address's length, version and
//! checksum (an alpha address's: another deployment's checksum names its deployment, and the wallet that pays it checks it). An address is SHA-256("tacit-v2-address-id" ‖ its 1,254 bytes) by hash, as the wallet's `Address::fingerprint`.
//!
//! A registration is what `registerKeysOnBehalf(registrant, scheme, signature, hash)` takes, signed by the tacit1 key's Ethereum
//! address (the registrant), with the whole address after the call's arguments as extra calldata, which the registry ignores. So the
//! registry keeps 32 bytes and the transaction carries the address for anyone who reads it back: the last 1,254 bytes of its calldata,
//! checked against the hash in its `StealthMetaAddressSet` log. The node holds registrations until its leader has sent them; it checks
//! their shape, and the leader simulates each before it pays for one.

use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::{BufRead, Write};
use std::net::IpAddr;

/// version ‖ owner key ‖ scan key ‖ encapsulation key ‖ checksum, as the wallet's `ADDRESS_LEN`.
pub const ADDRESS_LEN: usize = 1 + 32 + 33 + 1184 + 4;
/// An alpha address, and an address of any other deployment (the wallet's `DEPLOYMENT_ADDRESS_VERSION`).
const ADDRESS_VERSION: u8 = 1;
const DEPLOYMENT_ADDRESS_VERSION: u8 = 2;
const ADDRESS_DOMAIN: &[u8] = b"tacit-v2-address";
const FINGERPRINT_DOMAIN: &[u8] = b"tacit-v2-address-id";
pub const PREFIX: &str = "tacit2:";
/// Addresses the book keeps at most: TACIT_NODE_ADDRESS_CAP (about 1.3 KB each).
pub const ADDRESS_CAP: usize = 100_000;
/// The longest line the file is read in: "tacit2:", an address in hex and a newline.
const MAX_LINE: usize = PREFIX.len() + 2 * ADDRESS_LEN + 2;
/// Registrations waiting for the leader at most, and results kept for wallets to read.
const MAX_WAITING: usize = 1_000;
const MAX_RESULTS: usize = 10_000;
/// Registrations waiting at once from one registrant. The node cannot check a signature (the registry's nonce is the chain's), so a later
/// post naming a registrant never displaces an earlier one: anyone could otherwise keep a registrant's real registration from the leader by
/// posting an unsigned one in its place. The leader simulates each and sends the one that holds; a registrant at its limit waits for it.
const MAX_PER_REGISTRANT: usize = 4;
/// Registrations one client address may have waiting: TACIT_NODE_REGISTRATIONS_PER_CLIENT. With it one sender cannot fill the queue.
const MAX_PER_CLIENT: usize = 8;
/// How long a registration waits for the leader before it is let go (seconds): TACIT_NODE_REGISTRATION_SECS.
const REGISTRATION_SECS: u64 = 86_400;

fn env_or<T: std::str::FromStr>(k: &str, d: T) -> T {
    std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d)
}

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

/// The hash a short address carries, of an address's bytes whose length, version and checksum hold.
pub fn fingerprint(bytes: &[u8]) -> Result<[u8; 32], &'static str> {
    if bytes.len() != ADDRESS_LEN {
        return Err("an address is 1,254 bytes");
    }
    if bytes[0] != ADDRESS_VERSION && bytes[0] != DEPLOYMENT_ADDRESS_VERSION {
        return Err("an address version this node does not read");
    }
    let (body, sum) = bytes.split_at(ADDRESS_LEN - 4);
    if bytes[0] == ADDRESS_VERSION && sha(&[ADDRESS_DOMAIN, body])[..4] != *sum {
        return Err("the address's checksum does not match");
    }
    Ok(sha(&[FINGERPRINT_DOMAIN, bytes]))
}

/// The bytes of "tacit2:" and hex (either case, the colon also as %3A), or of bare hex with or without 0x.
pub fn parse(s: &str) -> Result<Vec<u8>, &'static str> {
    let s = s.trim().replace("%3A", ":").replace("%3a", ":");
    let h = match s.get(..PREFIX.len()) {
        Some(p) if p.eq_ignore_ascii_case(PREFIX) => &s[PREFIX.len()..],
        _ => s.trim_start_matches("0x"),
    };
    hex::decode(h).map_err(|_| "an address that is not hex")
}

/// A registration the leader is to send.
#[derive(Clone)]
pub struct Registration {
    pub registrant: [u8; 20],
    pub signature: Vec<u8>,
    pub hash: [u8; 32],
    /// When it came (this node's clock), and the client address it came from.
    at: u64,
    from: Option<IpAddr>,
}

pub struct Book {
    by_hash: HashMap<[u8; 32], Vec<u8>>,
    /// The hashes in the order they came, oldest first: a full book drops the oldest address nothing holds (it is not named by a registration
    /// waiting for the leader or one the leader sent), so a flood of throwaway addresses cannot shut real ones out.
    order: VecDeque<[u8; 32]>,
    /// The addresses of registrations the leader sent: kept while the node runs.
    registered: HashSet<[u8; 32]>,
    file: Option<String>,
    /// Lines the file holds now (the stale and the live): when they pass twice the cap the file is written again with the live ones alone.
    file_lines: usize,
    cap: usize,
    /// Waiting for the leader, by id, up to MAX_PER_REGISTRANT for each registrant (the leader sends the one that simulates).
    waiting: BTreeMap<u64, Registration>,
    next_id: u64,
    /// What became of each registrant's last registration: sent (with the transaction) or refused (with why).
    results: BTreeMap<[u8; 20], serde_json::Value>,
}

impl Book {
    /// The book kept in `file` (one address in hex a line, appended to as addresses come; read again at start, each line checked and
    /// hashed afresh), holding at most `cap` addresses. The file is read a line at a time, none longer than an address's, and is written
    /// again with the live addresses alone when it holds history, here and again whenever its lines pass twice the cap: its size, and
    /// what a start reads, is held to the cap too, not only the book in memory.
    pub fn open(file: Option<String>, cap: usize) -> Book {
        let mut by_hash = HashMap::new();
        let mut order = VecDeque::new();
        let mut file_lines = 0usize;
        if let Some(f) = &file {
            if let Ok(fh) = std::fs::File::open(f) {
                let mut r = std::io::BufReader::new(fh);
                let mut buf = String::new();
                loop {
                    buf.clear();
                    // a line is at most the prefix, an address in hex and its newline: more is read past, never held
                    let n = match std::io::Read::take(&mut r, MAX_LINE as u64 + 1).read_line(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    if n > MAX_LINE && !buf.ends_with('\n') {
                        let mut rest = Vec::new();
                        if r.read_until(b'\n', &mut rest).unwrap_or(0) == 0 {
                            break;
                        }
                        buf.clear();
                    }
                    file_lines += 1;
                    if let Some((h, b)) = parse(buf.trim_end()).ok().and_then(|b| fingerprint(&b).ok().map(|h| (h, b))) {
                        if by_hash.insert(h, b).is_none() {
                            order.push_back(h);
                        }
                        // the newest `cap` are kept
                        if by_hash.len() > cap {
                            if let Some(old) = order.pop_front() {
                                by_hash.remove(&old);
                            }
                        }
                    }
                }
            }
        }
        let mut book = Book { by_hash, order, registered: HashSet::new(), file, file_lines, cap, waiting: BTreeMap::new(), next_id: 1, results: BTreeMap::new() };
        if book.file_lines > book.by_hash.len() {
            book.compact();
        }
        book
    }

    /// Writes the file again with the live addresses, oldest first, to a new file put in the old one's place whole.
    fn compact(&mut self) {
        let Some(f) = self.file.clone() else { return };
        let tmp = format!("{f}.tmp");
        let written = (|| -> std::io::Result<()> {
            let mut w = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
            for h in &self.order {
                if let Some(b) = self.by_hash.get(h) {
                    writeln!(w, "{PREFIX}{}", hex::encode(b))?;
                }
            }
            w.flush()?;
            w.get_ref().sync_all()?;
            std::fs::rename(&tmp, &f)
        })();
        match written {
            Ok(()) => self.file_lines = self.by_hash.len(),
            Err(e) => {
                let _ = std::fs::remove_file(&tmp);
                eprintln!("tacit-node-v2: could not rewrite {f}: {e}");
                // tried again after another cap's worth of addresses, not on every one
                self.file_lines = self.cap;
            }
        }
    }

    pub fn len(&self) -> usize {
        self.by_hash.len()
    }

    /// Keeps a whole address; its short form back.
    pub fn post(&mut self, address: &str) -> Result<[u8; 32], (u16, String)> {
        let bytes = parse(address).map_err(|e| (400, e.to_string()))?;
        let h = fingerprint(&bytes).map_err(|e| (400, e.to_string()))?;
        if self.by_hash.contains_key(&h) {
            return Ok(h);
        }
        if self.by_hash.len() >= self.cap && !self.evict() {
            return Err((507, "the node's address book is full".into()));
        }
        // an address the node could not keep is refused, not taken as kept: a wallet asks again, where one taken and lost at the next
        // start would be read back as 404 by whoever it was given to
        if let Some(f) = &self.file {
            let line = format!("{PREFIX}{}\n", hex::encode(&bytes));
            if let Err(e) = std::fs::OpenOptions::new().create(true).append(true).open(f).and_then(|mut w| w.write_all(line.as_bytes())) {
                eprintln!("tacit-node-v2: could not write {f}: {e}");
                return Err((503, "the node could not keep the address: ask again later".into()));
            }
            self.file_lines += 1;
        }
        self.by_hash.insert(h, bytes);
        self.order.push_back(h);
        if self.file.is_some() && self.file_lines >= self.cap.saturating_mul(2).max(2) {
            self.compact();
        }
        Ok(h)
    }

    /// Drops the oldest address that no registration holds, waiting or sent; false when every one is held.
    fn evict(&mut self) -> bool {
        let held: HashSet<[u8; 32]> = self.waiting.values().map(|r| r.hash).collect();
        let Some(at) = self.order.iter().position(|h| !held.contains(h) && !self.registered.contains(h)) else { return false };
        if let Some(h) = self.order.remove(at) {
            self.by_hash.remove(&h);
        }
        true
    }

    /// The whole address for a short one ("tacit2:" and 64 hex characters, or the 32 bytes in hex).
    pub fn get(&self, short: &str) -> Result<serde_json::Value, (u16, String)> {
        let h: [u8; 32] = parse(short).map_err(|e| (400, e.to_string()))?.try_into().map_err(|_| (400, "a short address is 32 bytes after its prefix".to_string()))?;
        let bytes = self.by_hash.get(&h).ok_or((404, "no address with that hash here".to_string()))?;
        Ok(serde_json::json!({ "address": format!("{PREFIX}{}", hex::encode(bytes)), "short": format!("{PREFIX}{}", hex::encode(h)) }))
    }

    /// Takes a registration for the leader to send: { registrant, signature (65 bytes), address (whole) }. The address is kept too.
    pub fn register(&mut self, body: &serde_json::Value, now: u64, from: Option<IpAddr>) -> Result<serde_json::Value, (u16, String)> {
        self.expire(now);
        let field = |k: &str| body[k].as_str().ok_or((400, format!("{k}: a hex string")));
        let registrant: [u8; 20] = hex::decode(field("registrant")?.trim_start_matches("0x")).ok().and_then(|b| b.try_into().ok()).ok_or((400, "registrant: a 20-byte address".to_string()))?;
        let signature = hex::decode(field("signature")?.trim_start_matches("0x")).map_err(|_| (400, "signature: bad hex".to_string()))?;
        if signature.len() != 65 {
            return Err((400, "signature: 65 bytes (r, s, v)".into()));
        }
        if registrant == [0u8; 20] {
            return Err((400, "registrant: not the zero address".into()));
        }
        let hash_of = fingerprint(&parse(field("address")?).map_err(|e| (400, e.to_string()))?).map_err(|e| (400, e.to_string()))?;
        // the same registration again is the one waiting: its id back
        if let Some((id, _)) = self.waiting.iter().find(|(_, r)| r.registrant == registrant && r.signature == signature && r.hash == hash_of) {
            return Ok(serde_json::json!({ "id": id, "short": format!("{PREFIX}{}", hex::encode(hash_of)), "status": "waiting" }));
        }
        if self.waiting.values().filter(|r| r.registrant == registrant).count() >= MAX_PER_REGISTRANT {
            return Err((503, "registrations from that address are waiting for the leader: ask again once they are sent".into()));
        }
        if from.is_some() && self.waiting.values().filter(|r| r.from == from).count() >= env_or("TACIT_NODE_REGISTRATIONS_PER_CLIENT", MAX_PER_CLIENT) {
            return Err((503, "registrations from here are waiting for the leader: ask again once they are sent".into()));
        }
        if self.waiting.len() >= MAX_WAITING {
            return Err((503, "too many registrations waiting: ask again later".into()));
        }
        let hash = self.post(field("address")?)?;
        let id = self.next_id;
        self.next_id += 1;
        self.waiting.insert(id, Registration { registrant, signature, hash, at: now, from });
        self.results.remove(&registrant);
        Ok(serde_json::json!({ "id": id, "short": format!("{PREFIX}{}", hex::encode(hash)), "status": "waiting" }))
    }

    /// Lets go of the registrations that have waited past their time, so a leader that is down or sends none does not leave the queue full.
    pub fn expire(&mut self, now: u64) {
        let secs = env_or("TACIT_NODE_REGISTRATION_SECS", REGISTRATION_SECS);
        let old: Vec<u64> = self.waiting.iter().filter(|(_, r)| now >= r.at.saturating_add(secs)).map(|(id, _)| *id).collect();
        for id in old {
            if let Some(r) = self.waiting.remove(&id) {
                self.result(r.registrant, serde_json::json!({ "status": "refused", "error": "the leader did not send it in time: ask again" }));
            }
        }
    }

    /// Keeps what became of a registrant's registration.
    fn result(&mut self, registrant: [u8; 20], result: serde_json::Value) {
        if self.results.len() >= MAX_RESULTS && !self.results.contains_key(&registrant) {
            if let Some(k) = self.results.keys().next().copied() {
                self.results.remove(&k);
            }
        }
        self.results.insert(registrant, result);
    }

    /// What became of a registrant's last registration.
    pub fn status(&self, registrant: &str) -> Result<serde_json::Value, (u16, String)> {
        let r: [u8; 20] = hex::decode(registrant.trim_start_matches("0x")).ok().and_then(|b| b.try_into().ok()).ok_or((400, "a 20-byte address".to_string()))?;
        if self.waiting.values().any(|w| w.registrant == r) {
            return Ok(serde_json::json!({ "status": "waiting" }));
        }
        self.results.get(&r).cloned().ok_or((404, "no registration from that address here".into()))
    }

    /// The leader's: what waits to be sent, oldest first.
    pub fn waiting(&self) -> serde_json::Value {
        let list: Vec<_> = self
            .waiting
            .iter()
            .map(|(id, r)| {
                serde_json::json!({ "id": id, "registrant": hx(&r.registrant), "signature": hx(&r.signature), "hash": hx(&r.hash), "address": hx(&self.by_hash[&r.hash]) })
            })
            .collect();
        serde_json::json!({ "registrations": list })
    }

    /// The leader's: { done: [{ id, tx? , error? }] }, each sent (its transaction) or given up on (why).
    pub fn done(&mut self, body: &serde_json::Value) -> Result<serde_json::Value, (u16, String)> {
        let list = body["done"].as_array().ok_or((400, "done: a list".to_string()))?;
        let mut n = 0;
        for d in list {
            let Some(id) = d["id"].as_u64() else { continue };
            let Some(r) = self.waiting.remove(&id) else { continue };
            let result = match (d["tx"].as_str(), d["error"].as_str()) {
                (Some(tx), _) => serde_json::json!({ "status": "sent", "tx": tx, "short": format!("{PREFIX}{}", hex::encode(r.hash)) }),
                (None, Some(e)) => serde_json::json!({ "status": "refused", "error": e.chars().take(240).collect::<String>() }),
                (None, None) => serde_json::json!({ "status": "refused", "error": "the leader gave it up" }),
            };
            if result["status"] == "sent" {
                self.registered.insert(r.hash);
            }
            self.result(r.registrant, result);
            n += 1;
        }
        Ok(serde_json::json!({ "done": n }))
    }
}
