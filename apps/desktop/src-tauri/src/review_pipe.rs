//! Private, per-launch review frames on the existing gateway pipes.
//! Paths and time come from this host. Ordinary log lines cannot select a writer.
use lexdistill_storage::desktop::{self, Error, Review};
use serde::Deserialize;
use serde_json::json;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Frame {
    id: String,
    expires: i64,
    input: Review,
}

pub(super) fn configure(command: &mut Command) -> String {
    let key = uuid::Uuid::new_v4().simple().to_string();
    command.env("LEXDISTILL_REVIEW_PIPE", &key);
    key
}

fn handle(path: &Path, line: &str, key: &str) -> Option<String> {
    if line.len() > 8192 {
        return None;
    }
    let (token, body) = line.strip_prefix("@review ")?.split_once(' ')?;
    if token != key {
        return None;
    }
    let Frame { id, expires, input } = serde_json::from_str(body).ok()?;
    uuid::Uuid::parse_str(&id).ok()?;
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis() as i64;
    // Leave enough time for the bounded SQLite busy wait. An expired frame
    // must not start a second write after a client has refreshed its state.
    let result = if expires < now + 1600 || expires > now + 5000 {
        json!({"id":id,"error":"database"})
    } else {
        match desktop::commit(path, &input, now) {
            Ok(state) => json!({"id":id,"state":state}),
            Err(error) => {
                let code = match error {
                    Error::NotFound => "missing",
                    Error::Stale => "stale",
                    Error::Invalid => "invalid",
                    Error::Database(_) => "database",
                };
                json!({"id":id,"error":code})
            }
        }
    };
    Some(format!("@review {result}\n"))
}

pub(super) fn listen(
    stdout: ChildStdout,
    child: &Arc<Mutex<Option<Child>>>,
    path: PathBuf,
    key: String,
) {
    let owner = Arc::downgrade(child);
    std::thread::spawn(move || {
        for bytes in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
            let line = String::from_utf8_lossy(&bytes);
            if !line.starts_with("@review ") {
                if !line.is_empty() && !line.contains(&key) {
                    println!("[gateway] {line}");
                }
                continue;
            }
            let Some(owner) = owner.upgrade() else { break };
            let Ok(mut guard) = owner.lock() else { break };
            let Some(child) = guard.as_mut() else { break };
            if !matches!(child.try_wait(), Ok(None)) {
                break;
            }
            let Some(reply) = handle(&path, &line, &key) else {
                continue;
            };
            let Some(stdin) = child.stdin.as_mut() else {
                break;
            };
            if stdin
                .write_all(reply.as_bytes())
                .and_then(|_| stdin.flush())
                .is_err()
            {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests;
