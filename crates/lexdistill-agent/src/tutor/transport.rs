use super::{CLOSED, Phase, Request, Shared};
use serde_json::{Value, json};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout, Command},
    sync::mpsc,
    time::timeout,
};

const BAD: &str = "导师回执不完整，已停止会话。";
const TIMEOUT: &str = "导师响应超时，已停止会话。";
const LIMIT: usize = 128 * 1024;
type Result<T> = std::result::Result<T, &'static str>;

struct Peer {
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    line: Vec<u8>,
}

impl Peer {
    async fn send(&mut self, frame: Value) -> Result<()> {
        let bytes = format!("{frame}\n");
        timeout(
            Duration::from_secs(3),
            self.stdin.write_all(bytes.as_bytes()),
        )
        .await
        .map_err(|_| TIMEOUT)?
        .map_err(|_| CLOSED)
    }

    async fn read(&mut self) -> Result<Value> {
        let mut bounded = (&mut self.stdout).take((LIMIT + 1 - self.line.len()) as u64);
        if bounded
            .read_until(b'\n', &mut self.line)
            .await
            .map_err(|_| CLOSED)?
            == 0
        {
            return Err(CLOSED);
        }
        if self.line.len() > LIMIT || self.line.last() != Some(&b'\n') {
            return Err(BAD);
        }
        let frame = serde_json::from_slice(&self.line).map_err(|_| BAD)?;
        self.line.clear();
        Ok(frame)
    }
}

fn receipt(frame: &Value, id: u64) -> Result<&Value> {
    if frame["id"] != id {
        return Err(BAD);
    }
    if frame["ok"] != true {
        return Err(match frame["code"].as_str() {
            Some("E_ACP_MISSING") => "未找到 Codex CLI，请先安装并登录。",
            Some("E_ACP_LOGIN") => "请先登录本机 Codex CLI。",
            Some("E_ACP_CONFIG") => "请检查已选模型和推理设置。",
            Some("E_ACP_RATE_LIMIT") => "模型请求已限流，请稍后重试。",
            Some("E_ACP_TIMEOUT") => TIMEOUT,
            Some("E_ACP_CANCEL_UNCONFIRMED") => "未能确认停止，已关闭连接。",
            _ => "导师请求失败，请检查本机模型服务。",
        });
    }
    frame.get("value").ok_or(BAD)
}

fn update(state: &Shared, frame: &Value, turn: u64, seq: u64, learning: bool) -> Result<()> {
    if frame["turn"] != turn || frame["seq"] != seq {
        return Err(BAD);
    }
    let update = &frame["update"];
    match (update["type"].as_str(), update["role"].as_str()) {
        (Some("tool_call"), None) if learning => {
            // A model may announce its action before making the call. Keep its
            // next message separate without interpreting any model text.
            let mut view = state.edit();
            let answer = &mut view.turns.last_mut().ok_or(BAD)?.answer;
            if !answer.is_empty() && !answer.ends_with("\n\n") {
                if answer.len() + 2 > LIMIT {
                    return Err(BAD);
                }
                answer.push_str("\n\n");
            }
        }
        (Some("message_delta"), Some("agent")) => {
            let text = update["text"].as_str().ok_or(BAD)?;
            let mut view = state.edit();
            let answer = &mut view.turns.last_mut().ok_or(BAD)?.answer;
            if answer.len() + text.len() > LIMIT {
                return Err("回复过长，已停止会话。");
            }
            answer.push_str(text);
        }
        (Some("message_delta"), Some("thought")) | (Some("usage_update"), _) => (),
        _ => return Err(BAD),
    }
    Ok(())
}

async fn converse(
    peer: &mut Peer,
    settings: (Option<String>, Option<String>),
    mut input: mpsc::Receiver<Request>,
    state: &Shared,
    first: (String, Option<Vec<String>>),
    mcp: Option<String>,
    history: Option<&super::History>,
) -> Result<Option<String>> {
    let (mut question, payload) = first;
    let isolated = payload.is_some();
    let mut images = payload.unwrap_or_default();
    let scan = !images.is_empty();
    let resume = history.and_then(|h| h.session());
    peer.send(
        json!({"op":"open","id":1,"ephemeral":history.is_none(),"resume":resume,"textOnly":!scan,"requireImage":scan,"model":settings.0,"effort":settings.1,"mcp":mcp}),
    )
    .await?;
    let opening = tokio::select! {
        frame = timeout(Duration::from_secs(45),peer.read()) => frame.map_err(|_| TIMEOUT)??,
        _ = input.recv() => return Err("连接已中止，请新建会话。"),
    };
    let opened = receipt(&opening, 1)?;
    let session = opened["sessionId"]
        .as_str()
        .filter(|s| crate::worker::valid(s))
        .ok_or(BAD)?;
    if opened["restored"] != resume.is_some() || resume.is_some_and(|s| s != session) {
        return Err(BAD);
    }
    let model = opened["model"]
        .as_str()
        .filter(|m| crate::worker::valid(m))
        .ok_or(BAD)?;
    if settings.0.as_deref().is_some_and(|m| m != model) || opened["effort"] != json!(settings.1) {
        return Err(BAD);
    }
    state.edit().confirmed_model = Some(model.to_owned());
    let mut turn = 2;
    loop {
        // Do not send a queued follow-up if its stop arrived before dispatch.
        if state.read().phase == Phase::Stopping {
            if !matches!(input.recv().await, Some(Request::Stop(_))) {
                return Ok(None);
            }
            let mut view = state.edit();
            view.turns.last_mut().ok_or(BAD)?.cancelled = true;
            if let Some(h) = history {
                h.record(session, &view.turns, false)?;
            }
            view.phase = Phase::Ready;
        } else {
            // Mark dispatch durably so a crash can never silently replay a question.
            if let Some(h) = history {
                h.record(session, &state.read().turns, true)?;
            }
            let mut blocks = vec![json!({"type":"text","text":question})];
            blocks.extend(
                images
                    .drain(..)
                    .map(|data| json!({"type":"image","mimeType":"image/jpeg","data":data})),
            );
            peer.send(json!({"op":"prompt","id":turn,"blocks":blocks}))
                .await?;
            let mut count = 0u64;
            let mut cancelling = false;
            let mut acknowledged = false;
            let deadline = tokio::time::sleep(Duration::from_secs(560));
            tokio::pin!(deadline);
            loop {
                let frame = tokio::select! {
                    _ = &mut deadline => return Err(TIMEOUT),
                    request = input.recv() => {
                        match request {
                            None => return Ok(None),
                            Some(Request::Stop(id)) if !cancelling && state.read().turns.last().is_some_and(|t| t.id==id) => {
                                cancelling = true;
                                deadline.as_mut().reset(tokio::time::Instant::now() + Duration::from_secs(12));
                                peer.send(json!({"op":"cancel","id":turn+1,"turn":turn})).await?;
                                continue;
                            }
                            _ => return Err(BAD),
                        }
                    }
                    result = peer.read() => result?,
                };
                if frame["event"] == "update" {
                    count += 1;
                    update(state, &frame, turn, count, mcp.is_some())?;
                    continue;
                }
                if cancelling && !acknowledged && frame["id"] == turn + 1 {
                    receipt(&frame, turn + 1)?;
                    acknowledged = true;
                    continue;
                }
                let end = receipt(&frame, turn)?;
                if end["eventCount"] != count {
                    return Err(BAD);
                }
                if end["blocked"] == true {
                    state.edit().turns.last_mut().ok_or(BAD)?.answer.clear();
                    return Err("本次对话不允许调用工具。");
                }
                let cancelled = match end["stopReason"].as_str() {
                    Some("cancelled") => true,
                    Some("end_turn") => false,
                    _ => return Err(BAD),
                };
                if cancelling && !acknowledged {
                    let late = timeout(Duration::from_secs(3), peer.read())
                        .await
                        .map_err(|_| TIMEOUT)??;
                    if late["id"] != turn + 1 || late["ok"] != false {
                        return Err(BAD);
                    }
                }
                let mut view = state.edit();
                let last = view.turns.last_mut().ok_or(BAD)?;
                if !cancelled && last.answer.trim().is_empty() {
                    return Err("导师没有返回正文。");
                }
                last.cancelled = cancelled;
                view.approval = None;
                if let Some(h) = history {
                    h.record(session, &view.turns, false)?;
                }
                view.phase = Phase::Ready;
                break;
            }
            turn += 2;
        }
        if isolated {
            return Ok(opened["model"].as_str().map(str::to_owned));
        }
        loop {
            let next = tokio::select! {
                _ = peer.read() => return Err(CLOSED),
                next = input.recv() => next,
            };
            match next {
                Some(Request::Send(text)) => {
                    question = text;
                    break;
                }
                Some(Request::Stop(_)) => continue,
                Some(Request::Isolated(..)) => return Err(BAD),
                None => return Ok(None),
            }
        }
    }
}

fn connect(command: std::process::Command) -> Result<(tokio::process::Child, Peer)> {
    let mut child = Command::from(command)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| CLOSED)?;
    let peer = Peer {
        stdin: child.stdin.take().ok_or(CLOSED)?,
        stdout: BufReader::new(child.stdout.take().ok_or(CLOSED)?),
        line: Vec::new(),
    };
    Ok((child, peer))
}

async fn finish(mut child: tokio::process::Child, peer: Peer) -> Result<()> {
    drop(peer);
    if !matches!(
        timeout(Duration::from_secs(4), child.wait()).await,
        Ok(Ok(_))
    ) {
        child.kill().await.map_err(|_| CLOSED)?;
    }
    Ok(())
}

/// Explicit, bounded discovery in a separate worker. Never sends a prompt.
pub async fn model_catalog(command: std::process::Command) -> Result<Value> {
    let (child, mut peer) = connect(command)?;
    let result = async {
        peer.send(json!({"op":"tutorModels","id":1})).await?;
        let frame = timeout(Duration::from_secs(45), peer.read())
            .await
            .map_err(|_| TIMEOUT)??;
        receipt(&frame, 1).cloned()
    }
    .await;
    finish(child, peer).await?;
    result
}

pub(super) async fn run(
    command: std::process::Command,
    model: Option<String>,
    effort: Option<String>,
    mut input: mpsc::Receiver<Request>,
    state: &Shared,
    mode: super::Mode,
) -> Result<Option<String>> {
    let first = match input.recv().await {
        Some(Request::Send(question)) => (question, None),
        Some(Request::Isolated(question, images)) if matches!(mode, super::Mode::Temporary) => {
            (question, Some(images))
        }
        _ => return Ok(None),
    };
    let mut servers = tokio::task::JoinSet::new();
    let planning = matches!(mode, super::Mode::Planning(_));
    let (mcp, history) = match mode {
        super::Mode::Learning(reader) | super::Mode::Planning(reader) => (
            Some(super::tools::serve(state.clone(), reader, &mut servers, planning).await?),
            None,
        ),
        super::Mode::Temporary => (None, None),
        super::Mode::Saved(history) => (None, Some(history)),
    };
    let (child, mut peer) = connect(command)?;
    let result = converse(
        &mut peer,
        (model, effort),
        input,
        state,
        first,
        mcp,
        history.as_deref(),
    )
    .await;
    servers.shutdown().await;
    finish(child, peer).await?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tutor::Turn;

    #[tokio::test]
    async fn subscription_catches_up_without_replaying_or_crossing_turns() {
        use super::super::{Snapshot, Tutor, Updates};
        use tokio::sync::mpsc;
        let (tx, _rx) = mpsc::channel(2);
        let tutor = Tutor {
            state: Shared::default(),
            requests: Some(tx),
            task: None,
        };
        let id = tutor.send(None, "test").unwrap();
        let mut ui = tutor.snapshot();
        let delta = |n, text: &str| {
            let frame = json!({"turn":2,"seq":n,"update":{"type":"message_delta","role":"agent","text":text}});
            update(&tutor.state, &frame, 2, n, false).unwrap();
        };
        delta(1, "日");
        let mut resumed = tutor.follow(id, 0).unwrap();
        async fn next(stream: &mut Updates) -> super::super::Change {
            timeout(Duration::from_millis(500), stream.next())
                .await
                .unwrap()
                .unwrap()
        }
        let first = next(&mut resumed).await;
        assert_eq!(first.appended, "日");
        assert!(first.apply(&mut Snapshot::default()).is_err());
        drop(resumed);
        let mut stream = tutor.follow(id, 0).unwrap();
        let first = next(&mut stream).await;
        first.apply(&mut ui).unwrap();
        assert_eq!(ui.turns[0].answer, "日");
        assert!(tutor.follow(id, 1).is_err());
        assert!(tutor.follow(uuid::Uuid::new_v4(), 0).is_err());
        delta(2, "本");
        delta(3, "語🌊");
        let tail = next(&mut stream).await;
        assert_eq!(tail.appended, "本語🌊");
        tail.apply(&mut ui).unwrap();
        assert_eq!(ui.turns[0].answer, "日本語🌊");
        drop(stream);
        assert_eq!(tutor.snapshot().phase, Phase::Running);
        let mut stream = tutor.follow(id, ui.turns[0].answer.len()).unwrap();
        tutor.stop(id).unwrap();
        stream.next().await.unwrap().apply(&mut ui).unwrap();
        assert_eq!(ui.phase, Phase::Stopping);
        assert_eq!(ui.turns.len(), 1);
    }

    #[test]
    fn only_learning_sessions_can_separate_messages_with_a_tool_call() {
        let state = Shared::default();
        state.edit().turns.push(Turn {
            id: uuid::Uuid::new_v4(),
            question: "test".into(),
            answer: "Checking.".into(),
            cancelled: false,
        });
        let call = json!({"turn":2,"seq":1,"update":{"type":"tool_call"}});
        assert!(update(&state, &call, 2, 1, false).is_err());
        assert!(update(&state, &call, 3, 1, true).is_err());
        update(&state, &call, 2, 1, true).unwrap();
        let end = json!({"turn":2,"seq":2,"update":{"type":"message_delta","role":"agent","text":"DENIED"}});
        update(&state, &end, 2, 2, true).unwrap();
        assert_eq!(state.read().turns[0].answer, "Checking.\n\nDENIED");
    }
}
