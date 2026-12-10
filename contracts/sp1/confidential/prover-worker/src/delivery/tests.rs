use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::Instant;

struct MockPool {
    socket: TcpListener,
    base: String,
    lease: PathBuf,
}

impl MockPool {
    fn new() -> Self {
        let socket = TcpListener::bind("127.0.0.1:0").unwrap();
        socket.set_nonblocking(true).unwrap();
        let addr = socket.local_addr().unwrap();
        let lease = std::env::temp_dir().join(format!(
            "tacit-voucher-test-{}-{}",
            std::process::id(),
            addr.port()
        ));
        std::fs::write(&lease, "lease").unwrap();
        Self {
            socket,
            base: format!("http://{addr}"),
            lease,
        }
    }

    fn request(&self, path: &str) -> (TcpStream, Vec<u8>) {
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut conn = loop {
            match self.socket.accept() {
                Ok((stream, _)) => break stream,
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(5));
                }
                Err(e) => panic!("waiting for {path}: {e}"),
            }
        };
        conn.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut reader = BufReader::new(&mut conn);
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert_eq!(line.trim_end(), format!("POST {path} HTTP/1.1"));
        let mut size = None;
        loop {
            line.clear();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some((key, value)) = line.split_once(':') {
                if key.eq_ignore_ascii_case("content-length") {
                    size = Some(value.trim().parse::<usize>().unwrap());
                }
            }
        }
        let mut body = vec![0; size.unwrap()];
        reader.read_exact(&mut body).unwrap();
        (conn, body)
    }
}

fn reply(mut conn: TcpStream, status: &str, headers: &str, body: &str) {
    write!(conn, "HTTP/1.1 {status}\r\n{headers}Content-Type: application/json\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len()).unwrap();
}

fn start(base: &str, lease: &std::path::Path) -> (VoucherDelivery, ureq::Agent) {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(5))
        .build();
    let mut delivery = VoucherDelivery::default();
    delivery.submit(
        &agent,
        base,
        serde_json::json!({"id":"v","lease":"lease","publicValues":"0xaa","proof":"0x0123"}),
        lease.to_str().unwrap(),
        true,
    );
    (delivery, agent)
}

#[test]
fn claims_during_backoff_then_retries_the_same_voucher() {
    let pool = MockPool::new();
    let lease = pool.lease.clone();
    let base = pool.base.clone();
    let server = thread::spawn(move || {
        let (conn, initial) = pool.request("/prover/pool/submit");
        let since = Instant::now();
        reply(conn, "429 Too Many Requests", "Retry-After: 1\r\n", "{}");
        let (claim, _) = pool.request("/prover/community/claim");
        reply(claim, "200 OK", "", r#"{"job":{"jobId":"board-job"}}"#);
        let (retry, body) = pool.request("/prover/pool/submit");
        assert!(since.elapsed() >= Duration::from_secs(1));
        assert_eq!(initial, body);
        assert!(pool.lease.exists());
        reply(retry, "200 OK", "", r#"{"ok":true}"#);
    });
    let (mut delivery, agent) = start(&base, &lease);
    assert_eq!(delivery.before_claim(false, false), BeforeClaim::Poll);
    assert!(delivery.pending());
    let claim: serde_json::Value = agent
        .post(&format!("{base}/prover/community/claim"))
        .send_json(serde_json::json!({"programs":["confidential"]}))
        .unwrap()
        .into_json()
        .unwrap();
    assert_eq!(claim["job"]["jobId"], "board-job");
    server.join().unwrap();
    assert_eq!(delivery.before_claim(false, true), BeforeClaim::Reload);
    assert!(!lease.exists());
}

#[test]
fn pause_and_reload_drain_delivery_before_acknowledging() {
    for paused in [true, false] {
        let pool = MockPool::new();
        let lease = pool.lease.clone();
        let base = pool.base.clone();
        let server = thread::spawn(move || {
            let (conn, initial) = pool.request("/prover/pool/submit");
            reply(conn, "429 Too Many Requests", "Retry-After: 1\r\n", "{}");
            let (retry, body) = pool.request("/prover/pool/submit");
            assert_eq!(initial, body);
            assert!(pool.lease.exists());
            reply(retry, "200 OK", "", "{}");
        });
        let (mut delivery, _) = start(&base, &lease);
        let action = delivery.before_claim(paused, true);
        assert_eq!(
            action,
            if paused {
                BeforeClaim::Pause
            } else {
                BeforeClaim::Reload
            }
        );
        assert!(!delivery.pending());
        assert!(!lease.exists());
        assert_eq!(delivery.before_claim(false, true), BeforeClaim::Reload);
        server.join().unwrap();
    }
}

#[test]
fn terminal_first_response_finishes_inline() {
    for status in ["200 OK", "400 Bad Request"] {
        let pool = MockPool::new();
        let base = pool.base.clone();
        let lease = pool.lease.clone();
        let server = thread::spawn(move || {
            let (conn, _) = pool.request("/prover/pool/submit");
            reply(conn, status, "", "{}");
        });
        let (delivery, _) = start(&base, &lease);
        assert!(!delivery.pending());
        assert!(!lease.exists());
        server.join().unwrap();
    }
}
