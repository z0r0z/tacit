use std::thread::{self, JoinHandle};
use std::time::Duration;

#[derive(Default)]
pub(super) struct VoucherDelivery(Option<JoinHandle<()>>);

#[derive(Debug, PartialEq)]
pub(super) enum BeforeClaim {
    Poll,
    Pause,
    Reload,
}

impl VoucherDelivery {
    pub(super) fn start(&mut self, agent: ureq::Agent, base: String, body: serde_json::Value, file: String) {
        assert!(self.0.is_none(), "a voucher delivery already owns the lease file");
        self.0 = Some(thread::spawn(move || submit(&agent, &base, &body, &file)));
    }

    pub(super) fn pending(&self) -> bool {
        self.0.is_some()
    }

    pub(super) fn before_claim(&mut self, paused: bool, reload: bool) -> BeforeClaim {
        if paused || reload || self.0.as_ref().is_some_and(JoinHandle::is_finished) {
            if let Some(handle) = self.0.take() {
                handle.join().expect("voucher delivery thread panicked");
            }
        }
        if paused { BeforeClaim::Pause } else if reload { BeforeClaim::Reload } else { BeforeClaim::Poll }
    }
}

// Only delivery owns the lease file until the final response or retry exhaustion.
// A process that dies mid-delivery leaves the lease for the normal startup recovery.
pub(super) fn submit(agent: &ureq::Agent, base: &str, body: &serde_json::Value, file: &str) {
    let url = format!("{base}/prover/pool/submit");
    for attempt in 1..=6 {
        let delay = match agent.post(&url).send_json(body) {
            Ok(_) => break,
            Err(ureq::Error::Status(503, _)) | Err(ureq::Error::Transport(_)) => 20,
            Err(ureq::Error::Status(429, response)) => response.header("Retry-After")
                .and_then(|s| s.trim().parse::<u64>().ok()).unwrap_or(20).clamp(1, 120),
            Err(ureq::Error::Status(code, response)) => {
                println!("pool job {}: not taken ({code}): {}", body["id"], response.into_string().unwrap_or_default().chars().take(200).collect::<String>());
                break;
            }
        };
        if attempt < 6 {
            thread::sleep(Duration::from_secs(delay));
        } else {
            println!("pool job {}: submission retries exhausted", body["id"]);
        }
    }
    let _ = std::fs::remove_file(file);
}

#[cfg(test)]
mod tests;
