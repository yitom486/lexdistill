//! Private line protocol with the native host. Reject unsolicited options:
//! no program, filesystem paths, credential overrides or command lines on this wire.
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};
use tokio::sync::mpsc;
use turnforge::{native::ClientError, runtime::ContentBlock};

const MAX_LINE: u64 = 9 * 1024 * 1024;

#[derive(Deserialize)]
pub struct Frame {
    pub id: u64,
    pub traceparent: Option<String>,
    #[serde(flatten)]
    pub command: Command,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Open(Open),
    Catalog {
        model: Option<String>,
    },
    TutorModels,
    Quota,
    Prompt {
        blocks: Vec<ContentBlock>,
    },
    Cancel {
        turn: u64,
    },
    Steer {
        turn: u64,
        text: String,
    },
    Answer {
        turn: u64,
        ticket: String,
        allow: bool,
    },
    Fork,
    Rewind {
        count: u32,
    },
    Compact,
    Configure {
        key: String,
        value: String,
    },
    Mode {
        mode: String,
    },
    Close {
        #[serde(default)]
        delete: bool,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Open {
    pub resume: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub mcp: Option<String>,
    pub chapter: Option<u8>,
    #[serde(default)]
    pub require_image: bool,
    #[serde(default)]
    pub text_only: bool,
    #[serde(default)]
    pub ephemeral: bool,
}

pub type Input = mpsc::Receiver<Frame>;

pub fn read_frames() -> Input {
    let (tx, rx) = mpsc::channel(3);
    std::thread::spawn(move || {
        let mut reader = io::stdin().lock();
        let mut last = 0;
        loop {
            let mut line = Vec::new();
            if reader
                .by_ref()
                .take(MAX_LINE + 1)
                .read_until(b'\n', &mut line)
                .is_err()
                || line.last() != Some(&b'\n')
                || line.len() as u64 > MAX_LINE
            {
                break;
            }
            let Ok(frame) = serde_json::from_slice::<Frame>(&line) else {
                break;
            };
            if frame.id <= last || frame.id > 9_007_199_254_740_991 {
                break;
            }
            last = frame.id;
            if tx.blocking_send(frame).is_err() {
                break;
            }
        }
    });
    rx
}

// Data is already reduced to explicit public fields. Never serialize SDK errors,
// descriptors, raw tool arguments or unfiltered native events.
pub fn emit(value: Value) -> bool {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &value).is_ok()
        && out.write_all(b"\n").is_ok()
        && out.flush().is_ok()
}
pub fn reply(id: u64, result: Result<Value, ClientError>) -> bool {
    observed_reply(id, result, None)
}

pub fn observed_reply(
    id: u64,
    result: Result<Value, ClientError>,
    span: Option<crate::telemetry::Operation>,
) -> bool {
    let mut frame = match result {
        Ok(value) => json!({"id":id,"ok":true,"value":value}),
        Err(err) => {
            let code = match err {
                ClientError::Rpc(429) => "E_ACP_RATE_LIMIT",
                ClientError::TurnFailed => "E_ACP_PROVIDER_FAILED",
                ClientError::Cancelled => "E_ACP_CANCELLED",
                ClientError::CancelUnconfirmed => "E_ACP_CANCEL_UNCONFIRMED",
                ClientError::TimedOut | ClientError::IdleTimedOut => "E_ACP_TIMEOUT",
                ClientError::SessionMismatch | ClientError::RestoreUnsupported => {
                    "E_ACP_RESTORE_UNCONFIRMED"
                }
                ClientError::Configuration => "E_ACP_CONFIG",
                ClientError::ResourceNotFound => "E_ACP_MISSING",
                ClientError::AuthenticationRequired => "E_ACP_LOGIN",
                ClientError::UnsupportedMcp => "E_ACP_MCP_UNSUPPORTED",
                ClientError::MethodNotFound => "E_ACP_UNSUPPORTED",
                ClientError::InputLimit
                | ClientError::InvalidBlock
                | ClientError::EmptyPrompt
                | ClientError::UnsupportedBlock(_)
                | ClientError::UnconfirmedBlock(_) => "E_ACP_INPUT",
                _ => "E_ACP_RUNTIME",
            };
            json!({"id":id,"ok":false,"code":code})
        }
    };
    if let Some(record) =
        span.and_then(|s| s.finish(frame["ok"] == false || frame["value"]["blocked"] == true))
    {
        frame["telemetry"] = record;
    }
    emit(frame)
}
