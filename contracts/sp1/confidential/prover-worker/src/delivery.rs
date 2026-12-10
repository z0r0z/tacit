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
    pub(super) fn submit(
        &mut self,
        agent: &ureq::Agent,
        base: &str,
        body: serde_json::Value,
        file: &str,
        background_retry: bool,
    ) {
        assert!(
            self.0.is_none(),
            "a voucher delivery already owns the lease file"
        );
        let url = format!("{base}/prover/pool/submit");
        let Some(mut delay) = submit_once(agent, &url, &body) else {
            let _ = std::fs::remove_file(file);
            return;
        };
        let agent = agent.clone();
        let file = file.to_owned();
        let retry = move || {
            for attempt in 2..=6 {
                thread::sleep(delay);
                match submit_once(&agent, &url, &body) {
                    None => break,
                    Some(wait) => delay = wait,
                }
                if attempt == 6 {
                    println!("pool job {}: submission retries exhausted", body["id"]);
                }
            }
            let _ = std::fs::remove_file(file);
        };
        if background_retry {
            self.0 = Some(thread::spawn(retry));
        } else {
            retry();
        }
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
        if paused {
            BeforeClaim::Pause
        } else if reload {
            BeforeClaim::Reload
        } else {
            BeforeClaim::Poll
        }
    }
}

// A terminal response finishes delivery. A transient failure supplies the wait before another attempt.
fn submit_once(agent: &ureq::Agent, url: &str, body: &serde_json::Value) -> Option<Duration> {
    let seconds = match agent.post(url).send_json(body) {
        Ok(_) => return None,
        Err(ureq::Error::Status(503, _)) | Err(ureq::Error::Transport(_)) => 20,
        Err(ureq::Error::Status(429, response)) => response
            .header("Retry-After")
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(20)
            .clamp(1, 120),
        Err(ureq::Error::Status(code, response)) => {
            println!(
                "pool job {}: not taken ({code}): {}",
                body["id"],
                response
                    .into_string()
                    .unwrap_or_default()
                    .chars()
                    .take(200)
                    .collect::<String>()
            );
            return None;
        }
    };
    Some(Duration::from_secs(seconds))
}

#[cfg(test)]
mod tests;
