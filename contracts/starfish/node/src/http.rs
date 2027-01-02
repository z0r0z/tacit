//! The node's HTTP/1.1 server, on the standard library alone. Each connection is served on its own thread, every read and write under a
//! deadline, a request's head and body bounded, and each request is handed whole to the one thread that answers them in turn (`serve.rs`),
//! so a client that sends slowly, or never finishes, holds up only its own connection. Connections are bounded in all and from one address
//! that connects directly, bodies being read in all and from one client, and accepting goes on whatever one accept does.

use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{IpAddr, Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The most headers a request may have.
const MAX_HEADERS: usize = 100;
/// Bodies that may be read at once from this machine's own loopback address (the leader's calls), apart from the outside limit.
const LOCAL_READERS: usize = 16;
/// How long a connection may sit with no request once three quarters of the connections are open (each then gets one request).
const CROWDED_IDLE: Duration = Duration::from_secs(5);
/// The most bytes of a chunk's size line.
const MAX_CHUNK_LINE: usize = 1024;

/// A request as read off its connection.
pub struct Request {
    pub method: String,
    /// The request target as sent: the path and its query.
    pub url: String,
    /// Each header's name and value, in the order sent.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    /// Who is asking, read by `Limits::client`.
    pub client: IpAddr,
}

impl Request {
    /// The value of the last header named `name` (in any case).
    pub fn header(&self, name: &str) -> Option<&str> {
        header(&self.headers, name)
    }
}

fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers.iter().rev().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

/// An answer: its status and its JSON body.
pub type Reply = (u16, Vec<u8>);

/// The requests read, each with where its answer goes.
pub type Incoming = Receiver<(Request, Sender<Reply>)>;

/// Where a client's address is read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ClientRule {
    /// The address that connected.
    Direct,
    /// Behind a proxy that adds the address it was reached from to the end of X-Forwarded-For (TACIT_NODE_TRUST_PROXY=1): the last entry,
    /// or the one before it when the last is one of Cloudflare's addresses (on Render, Cloudflare adds the address it accepted and Render
    /// then adds the Cloudflare address it came from). The entries before those are what the client sent, and are not read.
    Forwarded,
    /// One header holding one address, which the proxy in front always sets itself, replacing any a client sent
    /// (TACIT_NODE_CLIENT_HEADER). Named only when that holds for every way to the node.
    Header(String),
}

/// The bounds connections and requests are held to.
#[derive(Clone, Debug)]
pub struct Limits {
    pub client: ClientRule,
    /// With a `Header` rule: the secret the proxy in front sends in `x-tacit-proxy` (TACIT_NODE_PROXY_SECRET). A request without it is a client of its own
    /// address, so a header any caller can send names no one: identity comes only from the channel that holds the secret.
    pub proxy_secret: Option<String>,
    /// The most bytes a request's line and headers may take (431 past it).
    pub head_bytes: usize,
    /// The most bytes a request's body may take (413 past it).
    pub body_bytes: usize,
    /// How long a request's head may take once its first byte has come, its body once its head has, and its answer to be taken; how long
    /// a connection kept open may sit with no request.
    pub head_time: Duration,
    pub body_time: Duration,
    pub write_time: Duration,
    pub idle_time: Duration,
    /// How many connections may be open at once, and from one address that connects directly (not a loopback address, and none with a
    /// proxy in front, where every client comes from the proxy's addresses).
    pub connections: usize,
    pub connections_per_peer: usize,
    /// Connections kept for this machine's own loopback address (the leader's) past `connections`, so outside ones cannot shut it out; 0 counts
    /// loopback with the rest.
    pub local_connections: usize,
    /// How many bodies may be read at once, and for one client. (No per-address connection cap is added with a proxy in front: every
    /// client comes from the proxy's own addresses, so a cap there would cap everyone at once; the per-client reader cap and the proxy's
    /// own limits are the guard.)
    pub readers: usize,
    pub readers_per_client: usize,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits {
            client: ClientRule::Direct,
            proxy_secret: None,
            head_bytes: 16 << 10,
            body_bytes: 1 << 20,
            head_time: Duration::from_secs(10),
            body_time: Duration::from_secs(30),
            write_time: Duration::from_secs(60),
            idle_time: Duration::from_secs(30),
            connections: 512,
            connections_per_peer: 32,
            local_connections: 32,
            // (past the 16 loopback ones for the leader: a slow-body flood needs readers / readers_per_client distinct client identities, 64 of
            // them, each holding 4 slots for body_time at most; an edge that buffers whole bodies before forwarding removes it)
            readers: 256,
            readers_per_client: 4,
        }
    }
}

type Counts = Arc<Mutex<BTreeMap<IpAddr, usize>>>;

struct Shared {
    limits: Limits,
    open: Arc<AtomicUsize>,
    peers: Counts,
    reading: Arc<AtomicUsize>,
    /// bodies read from this machine itself (the leader), counted apart so outside senders cannot take its slots
    local_reading: Arc<AtomicUsize>,
    readers: Counts,
}

/// One more of what `count` counts for `key`, unless it already has `max`: released when dropped.
struct Held {
    count: Counts,
    key: IpAddr,
}

impl Held {
    fn take(count: &Counts, key: IpAddr, max: usize) -> Option<Held> {
        let mut m = count.lock().unwrap_or_else(|e| e.into_inner());
        let n = m.entry(key).or_insert(0);
        if *n >= max {
            return None;
        }
        *n += 1;
        Some(Held { count: count.clone(), key })
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let mut m = self.count.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = m.get_mut(&self.key) {
            *n -= 1;
            if *n == 0 {
                m.remove(&self.key);
            }
        }
    }
}

/// One more of `n`, unless it already has `max`: released when dropped.
struct Counted(Arc<AtomicUsize>);

impl Counted {
    fn take(n: &Arc<AtomicUsize>, max: usize) -> Option<Counted> {
        if n.fetch_add(1, SeqCst) >= max {
            n.fetch_sub(1, SeqCst);
            return None;
        }
        Some(Counted(n.clone()))
    }
}

impl Drop for Counted {
    fn drop(&mut self) {
        self.0.fetch_sub(1, SeqCst);
    }
}

/// Accepts connections on `listener` from now on, on a thread of its own that never ends: → each request read, with where its answer goes.
pub fn start(listener: TcpListener, limits: Limits) -> Incoming {
    let (tx, rx) = channel();
    let shared = Arc::new(Shared { limits, open: Arc::default(), peers: Counts::default(), reading: Arc::default(), local_reading: Arc::default(), readers: Counts::default() });
    std::thread::Builder::new().name("accept".into()).spawn(move || accept(listener, shared, tx)).expect("a thread to accept connections on");
    rx
}

fn accept(listener: TcpListener, sh: Arc<Shared>, tx: Sender<(Request, Sender<Reply>)>) {
    let mut said: Option<Instant> = None;
    loop {
        let (stream, addr) = match listener.accept() {
            Ok(c) => c,
            // (out of file descriptors, a connection reset before it was taken: said at most every ten seconds, and accepting goes on)
            Err(e) => {
                if said.is_none_or(|t| t.elapsed() >= Duration::from_secs(10)) {
                    eprintln!("tacit-node-v2: accepting a connection: {e}");
                    said = Some(Instant::now());
                }
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
        };
        let peer = canonical(addr.ip());
        // (counted here, before a thread is spent on it)
        let Some(open) = Counted::take(&sh.open, sh.limits.connections + if peer.is_loopback() { sh.limits.local_connections } else { 0 }) else {
            refuse(stream, 503, "too many connections");
            continue;
        };
        let per_peer = match (sh.limits.client == ClientRule::Direct && !peer.is_loopback()).then(|| Held::take(&sh.peers, peer, sh.limits.connections_per_peer)) {
            Some(None) => {
                refuse(stream, 429, "too many connections from here");
                continue;
            }
            held => held.flatten(),
        };
        let (sh, tx) = (sh.clone(), tx.clone());
        let spawned = std::thread::Builder::new().stack_size(256 << 10).spawn(move || {
            let _held = (open, per_peer);
            connection(stream, peer, &sh, &tx);
        });
        if let Err(e) = spawned {
            if said.is_none_or(|t| t.elapsed() >= Duration::from_secs(10)) {
                eprintln!("tacit-node-v2: a thread for a connection: {e}");
                said = Some(Instant::now());
            }
        }
    }
}

/// Answers a connection that is not served with `code`, without waiting on it (what it sent already is read off first, so closing does
/// not reset it before the answer is read).
fn refuse(mut s: TcpStream, code: u16, why: &str) {
    let _ = s.set_nonblocking(true);
    let _ = s.write_all(&reply_bytes(code, &error_body(why), false, false));
    let _ = s.shutdown(Shutdown::Write);
    let mut sink = [0u8; 4096];
    for _ in 0..16 {
        if !matches!(s.read(&mut sink), Ok(n) if n > 0) {
            break;
        }
    }
}

fn error_body(why: &str) -> Vec<u8> {
    serde_json::json!({ "error": why }).to_string().into_bytes()
}

/// Why a request is not read on: the peer closed, or the status to answer it with before closing.
enum Stop {
    Closed,
    Status(u16, &'static str),
}

const fn bad(why: &'static str) -> Stop {
    Stop::Status(400, why)
}

/// A connection and the bytes read off it and not yet used (a request sent before the answer to the last one is kept for after it).
struct Conn {
    s: TcpStream,
    buf: Vec<u8>,
}

impl Conn {
    /// Reads more bytes into `buf` by `until`: Ok(false) once the peer has closed, Err once `until` has passed.
    fn fill(&mut self, until: Instant) -> Result<bool, ()> {
        let mut chunk = [0u8; 8192];
        loop {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(());
            }
            let _ = self.s.set_read_timeout(Some(left.max(Duration::from_millis(1))));
            match self.s.read(&mut chunk) {
                Ok(0) => return Ok(false),
                Ok(n) => {
                    self.buf.extend_from_slice(&chunk[..n]);
                    return Ok(true);
                }
                Err(e) if matches!(e.kind(), ErrorKind::Interrupted | ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
                Err(_) => return Ok(false),
            }
        }
    }

    fn more(&mut self, until: Instant, late: &'static str) -> Result<(), Stop> {
        match self.fill(until) {
            Ok(true) => Ok(()),
            Ok(false) => Err(Stop::Closed),
            Err(()) => Err(Stop::Status(408, late)),
        }
    }

    /// The next `n` bytes, by `until`.
    fn exact(&mut self, n: usize, until: Instant) -> Result<Vec<u8>, Stop> {
        while self.buf.len() < n {
            self.more(until, "the request's body took too long")?;
        }
        Ok(self.buf.drain(..n).collect())
    }

    /// The next line, its CRLF taken off, of at most `max` bytes, by `until`.
    fn line(&mut self, max: usize, until: Instant) -> Result<Vec<u8>, Stop> {
        loop {
            if let Some(i) = find(&self.buf, b"\r\n") {
                if i > max {
                    return Err(bad("a line too long"));
                }
                let l = self.buf[..i].to_vec();
                self.buf.drain(..i + 2);
                return Ok(l);
            }
            if self.buf.len() > max + 1 {
                return Err(bad("a line too long"));
            }
            self.more(until, "the request's body took too long")?;
        }
    }

    /// Writes all of `b` by `until`: false when it could not.
    fn write(&mut self, mut b: &[u8], until: Instant) -> bool {
        while !b.is_empty() {
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            let _ = self.s.set_write_timeout(Some(left.max(Duration::from_millis(1))));
            match self.s.write(b) {
                Ok(0) => return false,
                Ok(n) => b = &b[n..],
                Err(e) if matches!(e.kind(), ErrorKind::Interrupted | ErrorKind::WouldBlock | ErrorKind::TimedOut) => continue,
                Err(_) => return false,
            }
        }
        true
    }

    /// Answers with `code` and closes, reading for a moment what the peer still sends, so its last bytes do not reset the connection before
    /// it reads the answer.
    fn close_with(mut self, code: u16, why: &str, write_time: Duration) {
        if self.write(&reply_bytes(code, &error_body(why), false, false), Instant::now() + write_time) {
            let _ = self.s.shutdown(Shutdown::Write);
            let until = Instant::now() + Duration::from_secs(2);
            let mut dropped = 0usize;
            self.buf.clear();
            while dropped < (1 << 20) && matches!(self.fill(until), Ok(true)) {
                dropped += self.buf.len();
                self.buf.clear();
            }
        }
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// A request's line and headers.
struct Head {
    method: String,
    url: String,
    http11: bool,
    headers: Vec<(String, String)>,
}

/// How a request's body is sent.
enum Body {
    None,
    Length(usize),
    Chunked,
}

/// Reads up to the end of a request's head: → its length in `buf` (its last CRLF CRLF with it), None when the peer closed or sat idle
/// before a request began. Empty lines before a request line are passed over (RFC 9112, 2.2).
fn read_head(c: &mut Conn, lim: &Limits, idle_time: Duration) -> Result<Option<usize>, Stop> {
    let idle = Instant::now() + idle_time;
    let mut deadline: Option<Instant> = None;
    loop {
        let blank = c.buf.iter().take_while(|&&b| b == b'\r' || b == b'\n').count();
        c.buf.drain(..blank);
        if !c.buf.is_empty() {
            if let Some(i) = find(&c.buf, b"\r\n\r\n") {
                return if i + 4 > lim.head_bytes { Err(Stop::Status(431, "a request's head is too large")) } else { Ok(Some(i + 4)) };
            }
            if c.buf.len() > lim.head_bytes {
                return Err(Stop::Status(431, "a request's head is too large"));
            }
            deadline.get_or_insert(Instant::now() + lim.head_time);
        }
        match c.fill(deadline.unwrap_or(idle)) {
            Ok(true) => {}
            Ok(false) => return Ok(None),
            Err(()) if deadline.is_some() => return Err(Stop::Status(408, "the request's head took too long")),
            Err(()) => return Ok(None),
        }
    }
}

fn parse_head(raw: &[u8]) -> Result<Head, Stop> {
    let text = std::str::from_utf8(raw).map_err(|_| bad("a request's head is not text"))?;
    let mut lines = text.split("\r\n");
    let mut parts = lines.next().unwrap_or("").split(' ');
    let (Some(method), Some(url), Some(version), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err(bad("a request line"));
    };
    if method.is_empty() || !method.bytes().all(|b| b.is_ascii_uppercase()) || url.is_empty() || url.bytes().any(|b| b <= b' ' || b == 0x7f) {
        return Err(bad("a request line"));
    }
    let http11 = match version {
        "HTTP/1.1" => true,
        "HTTP/1.0" => false,
        _ => return Err(Stop::Status(505, "HTTP/1.1 is served")),
    };
    let mut headers = vec![];
    for l in lines.filter(|l| !l.is_empty()) {
        let (n, v) = l.split_once(':').ok_or(bad("a header"))?;
        if n.is_empty() || !n.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)) {
            return Err(bad("a header's name"));
        }
        if headers.len() >= MAX_HEADERS {
            return Err(Stop::Status(431, "too many headers"));
        }
        headers.push((n.to_string(), v.trim_matches([' ', '\t']).to_string()));
    }
    Ok(Head { method: method.to_string(), url: url.to_string(), http11, headers })
}

/// How the body is sent, by Content-Length (every one the same number) or chunked; a body over `max` bytes is refused before it is read.
fn framing(h: &Head, max: usize) -> Result<Body, Stop> {
    let of = |name: &str| h.headers.iter().filter(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str()).collect::<Vec<_>>();
    let (te, cl) = (of("transfer-encoding"), of("content-length"));
    if !te.is_empty() {
        // (both is how a request is smuggled past a proxy that reads the other)
        if !cl.is_empty() || !h.http11 {
            return Err(bad("a body sent both ways"));
        }
        return if te.len() == 1 && te[0].eq_ignore_ascii_case("chunked") { Ok(Body::Chunked) } else { Err(Stop::Status(501, "a transfer coding other than chunked")) };
    }
    let mut n: Option<u64> = None;
    for v in cl.iter().flat_map(|v| v.split(',')).map(str::trim) {
        if v.is_empty() || v.len() > 19 || !v.bytes().all(|b| b.is_ascii_digit()) {
            return Err(bad("Content-Length"));
        }
        let x: u64 = v.parse().map_err(|_| bad("Content-Length"))?;
        if n.is_some_and(|m| m != x) {
            return Err(bad("Content-Length"));
        }
        n = Some(x);
    }
    match n {
        None | Some(0) => Ok(Body::None),
        Some(x) if x > max as u64 => Err(Stop::Status(413, "too large")),
        Some(x) => Ok(Body::Length(x as usize)),
    }
}

/// A chunked body of at most `max` bytes, its trailers read and passed over (at most `head_max` bytes of them).
fn chunked(c: &mut Conn, max: usize, head_max: usize, until: Instant) -> Result<Vec<u8>, Stop> {
    let mut body = vec![];
    loop {
        let line = c.line(MAX_CHUNK_LINE, until)?;
        let size = line.split(|&b| b == b';').next().unwrap_or(&[]);
        let size = std::str::from_utf8(size).ok().map(|s| s.trim_matches([' ', '\t'])).filter(|s| !s.is_empty() && s.len() <= 16).and_then(|s| u64::from_str_radix(s, 16).ok()).ok_or(bad("a chunk's size"))?;
        if size == 0 {
            break;
        }
        if size > (max - body.len()) as u64 {
            return Err(Stop::Status(413, "too large"));
        }
        let data = c.exact(size as usize + 2, until)?;
        if !data.ends_with(b"\r\n") {
            return Err(bad("a chunk not ended by CRLF"));
        }
        body.extend_from_slice(&data[..size as usize]);
    }
    let mut trailers = 0;
    loop {
        let l = c.line(head_max, until)?;
        if l.is_empty() {
            return Ok(body);
        }
        trailers += l.len() + 2;
        if trailers > head_max {
            return Err(Stop::Status(431, "a request's trailers are too large"));
        }
    }
}

fn reason(code: u16) -> &'static str {
    match code {
        100 => "Continue",
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        408 => "Request Timeout",
        413 => "Content Too Large",
        429 => "Too Many Requests",
        431 => "Request Header Fields Too Large",
        500 => "Internal Server Error",
        501 => "Not Implemented",
        503 => "Service Unavailable",
        505 => "HTTP Version Not Supported",
        _ => "",
    }
}

/// How long a caller answered 503 (the node starting, busy or stopping) is told to wait before it asks again, in seconds (`Retry-After`).
pub const RETRY_AFTER_SECS: u64 = 10;

/// An answer's bytes: a JSON body (none for 204, or for a HEAD request, `head_only`) with what a page that calls the node needs to read it.
fn reply_bytes(code: u16, body: &[u8], keep: bool, head_only: bool) -> Vec<u8> {
    let mut out = format!("HTTP/1.1 {code} {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: content-type\r\nX-Content-Type-Options: nosniff\r\n", reason(code));
    if code != 204 {
        out.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
    }
    if code == 503 {
        out.push_str(&format!("Retry-After: {RETRY_AFTER_SECS}\r\n"));
    }
    out.push_str(if keep { "Connection: keep-alive\r\n\r\n" } else { "Connection: close\r\n\r\n" });
    let mut out = out.into_bytes();
    if code != 204 && !head_only {
        out.extend_from_slice(body);
    }
    out
}

/// Whether the Connection header lists `token`.
fn connection_says(headers: &[(String, String)], token: &str) -> bool {
    headers.iter().filter(|(n, _)| n.eq_ignore_ascii_case("connection")).flat_map(|(_, v)| v.split(',')).any(|t| t.trim().eq_ignore_ascii_case(token))
}

/// Serves one connection's requests in turn until it closes, sits idle, or a request is refused.
fn connection(s: TcpStream, peer: IpAddr, sh: &Shared, tx: &Sender<(Request, Sender<Reply>)>) {
    let lim = &sh.limits;
    let _ = s.set_nodelay(true);
    let mut c = Conn { s, buf: vec![] };
    let crowded = || !(peer.is_loopback() && lim.local_connections > 0) && sh.open.load(SeqCst) * 4 >= lim.connections * 3;
    loop {
        let idle = if crowded() { lim.idle_time.min(CROWDED_IDLE) } else { lim.idle_time };
        let len = match read_head(&mut c, lim, idle) {
            Ok(Some(n)) => n,
            Ok(None) | Err(Stop::Closed) => return,
            Err(Stop::Status(code, why)) => return c.close_with(code, why, lim.write_time),
        };
        let head = parse_head(&c.buf[..len]);
        c.buf.drain(..len);
        let head = match head.and_then(|h| framing(&h, lim.body_bytes).map(|b| (h, b))) {
            Ok(h) => h,
            Err(Stop::Closed) => return,
            Err(Stop::Status(code, why)) => return c.close_with(code, why, lim.write_time),
        };
        let (h, framing) = head;
        let client = client_of(&h.headers, peer, &lim.client, lim.proxy_secret.as_deref());
        let body = if matches!(framing, Body::None) {
            vec![]
        } else {
            // one client may have only a few bodies being read, so a sender that never finishes cannot hold every reader
            // (its own place first: a sender refused for having too many takes none of the shared ones)
            let Some(own) = Held::take(&sh.readers, client, lim.readers_per_client) else { return c.close_with(429, "too many requests from here at once", lim.write_time) };
            let Some(reading) = (if peer.is_loopback() { Counted::take(&sh.local_reading, LOCAL_READERS) } else { Counted::take(&sh.reading, lim.readers) }) else {
                drop(own);
                return c.close_with(503, "busy", lim.write_time);
            };
            let until = Instant::now() + lim.body_time;
            if h.http11 && header(&h.headers, "expect").is_some_and(|v| v.eq_ignore_ascii_case("100-continue")) && !c.write(b"HTTP/1.1 100 Continue\r\n\r\n", Instant::now() + lim.write_time) {
                return;
            }
            let read = match framing {
                Body::Length(n) => c.exact(n, until),
                _ => chunked(&mut c, lim.body_bytes, lim.head_bytes, until),
            };
            // (the body is read or refused: its places go back before a refusal is written and what still comes is read off)
            drop((own, reading));
            match read {
                Ok(b) => b,
                Err(Stop::Closed) => return,
                Err(Stop::Status(code, why)) => return c.close_with(code, why, lim.write_time),
            }
        };
        let keep = !crowded() && if h.http11 { !connection_says(&h.headers, "close") } else { connection_says(&h.headers, "keep-alive") };
        let head_only = h.method == "HEAD";
        let (code, answer) = if h.method == "OPTIONS" {
            (204, vec![])
        } else {
            let (rtx, rrx) = channel();
            let req = Request { method: h.method, url: h.url, headers: h.headers, body, client };
            if tx.send((req, rtx)).is_err() {
                return c.close_with(503, "the node is stopping", lim.write_time);
            }
            rrx.recv().unwrap_or_else(|_| (500, error_body("the node could not answer that")))
        };
        if !c.write(&reply_bytes(code, &answer, keep, head_only), Instant::now() + lim.write_time) || !keep {
            let _ = c.s.shutdown(Shutdown::Both);
            return;
        }
    }
}

/// Cloudflare's own addresses (https://www.cloudflare.com/ips/, as the fast bridge's provider lists them): a forwarded entry in one of
/// them is a hop of its edge.
const CLOUDFLARE: [&str; 22] = [
    "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20",
    "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
    "2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32",
];

/// An address as itself: an IPv4 address mapped into IPv6 as the IPv4 one.
fn unmapped(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        v4 => v4,
    }
}

fn cloudflare(ip: IpAddr) -> bool {
    let ip = unmapped(ip);
    CLOUDFLARE.iter().any(|c| {
        let (net, len) = c.split_once('/').expect("a range");
        let len: u32 = len.parse().expect("a prefix length");
        match (net.parse::<IpAddr>().expect("an address"), ip) {
            (IpAddr::V4(n), IpAddr::V4(x)) => (u32::from(n) ^ u32::from(x)).checked_shr(32 - len).unwrap_or(0) == 0,
            (IpAddr::V6(n), IpAddr::V6(x)) => (u128::from(n) ^ u128::from(x)).checked_shr(128 - len).unwrap_or(0) == 0,
            _ => false,
        }
    })
}

/// A client address as limits count it: an IPv6 client is its /64, the rest of which a network gives to one customer.
pub fn canonical(ip: IpAddr) -> IpAddr {
    match unmapped(ip) {
        IpAddr::V6(v6) => IpAddr::V6(std::net::Ipv6Addr::from(u128::from(v6) & !((1u128 << 64) - 1))),
        v4 => v4,
    }
}

/// Two secrets compared in a time that does not depend on where they differ.
fn same_secret(a: &str, b: &str) -> bool {
    let (x, y) = (Sha256::digest(a.as_bytes()), Sha256::digest(b.as_bytes()));
    x.iter().zip(y.iter()).fold(0u8, |d, (p, q)| d | (p ^ q)) == 0
}

/// Who is asking, by `rule`: the address that connected (`peer`) when the rule's header is missing or holds no address.
pub fn client_of(headers: &[(String, String)], peer: IpAddr, rule: &ClientRule, secret: Option<&str>) -> IpAddr {
    let read = match rule {
        ClientRule::Direct => None,
        // a header only the proxy may set: honoured when the request holds the proxy's secret (when one is set)
        ClientRule::Header(_) if !secret.is_none_or(|s| header(headers, "x-tacit-proxy").is_some_and(|v| same_secret(v.trim(), s))) => None,
        ClientRule::Header(name) => {
            let mut all = headers.iter().filter(|(n, _)| n.eq_ignore_ascii_case(name));
            match (all.next(), all.next()) {
                (Some((_, v)), None) => v.trim().parse::<IpAddr>().ok(),
                _ => None,
            }
        }
        ClientRule::Forwarded => {
            let list: Vec<&str> = headers.iter().filter(|(n, _)| n.eq_ignore_ascii_case("x-forwarded-for")).flat_map(|(_, v)| v.split(',')).map(str::trim).filter(|x| !x.is_empty()).collect();
            let last = list.len().checked_sub(1);
            let at = match last {
                Some(i) if i > 0 && list[i].parse::<IpAddr>().is_ok_and(cloudflare) => Some(i - 1),
                other => other,
            };
            at.and_then(|i| list[i].parse::<IpAddr>().ok())
        }
    };
    canonical(read.unwrap_or(peer))
}
