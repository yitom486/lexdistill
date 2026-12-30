//! Single-turn calls use a new, tool-free session. Await shutdown even after a stop.
use super::{Mode, Phase, Request, Shared, Turn, transport};
use std::{process::Command, time::Duration};
use tokio::sync::{mpsc, watch};
use uuid::Uuid;

const INVALID: &str = "模型未返回有效结果。";
const CANCELLED: &str = "已取消本次模型请求。";

#[derive(Debug)]
pub enum IsolatedError {
    Cancelled,
    Unconfirmed,
    Failed(&'static str),
}

impl IsolatedError {
    pub fn message(&self) -> &'static str {
        match self {
            Self::Cancelled => CANCELLED,
            Self::Unconfirmed => "无法确认模型端是否已停止，连接已关闭。请核对后再操作。",
            Self::Failed(message) => message,
        }
    }
}
impl From<&'static str> for IsolatedError {
    fn from(message: &'static str) -> Self {
        Self::Failed(message)
    }
}

pub struct TextReply {
    pub model: String,
    pub text: String,
}

pub async fn isolated_text(
    command: Command,
    model: Option<String>,
    effort: Option<String>,
    prompt: String,
    cancel: watch::Receiver<bool>,
) -> Result<TextReply, IsolatedError> {
    if prompt.trim().is_empty() || prompt.len() > 64 * 1024 {
        return Err(INVALID.into());
    }
    let (text, model) = single(command, model, effort, prompt, Vec::new(), cancel).await?;
    let model = model.filter(|m| crate::worker::valid(m)).ok_or(INVALID)?;
    Ok(TextReply { model, text })
}

pub(super) async fn single(
    command: Command,
    model: Option<String>,
    effort: Option<String>,
    prompt: String,
    images: Vec<String>,
    mut cancel: watch::Receiver<bool>,
) -> Result<(String, Option<String>), IsolatedError> {
    let deadline = if images.is_empty() { 110 } else { 180 };
    if [model.as_deref(), effort.as_deref()]
        .into_iter()
        .flatten()
        .any(|s| !crate::worker::valid(s))
    {
        return Err("请检查已选模型和推理设置。".into());
    }
    if *cancel.borrow() || cancel.has_changed().is_err() {
        return Err(IsolatedError::Cancelled);
    }
    let id = Uuid::new_v4();
    let state = Shared::default();
    {
        let mut view = state.edit();
        view.phase = Phase::Running;
        view.turns.push(Turn {
            id,
            question: String::new(),
            answer: String::new(),
            cancelled: false,
        });
    }
    let (tx, rx) = mpsc::channel(2);
    tx.try_send(Request::Isolated(prompt, images))
        .map_err(|_| INVALID)?;
    let work = transport::run(command, model, effort, rx, &state, Mode::Temporary);
    tokio::pin!(work);
    let outcome = tokio::select! {
        biased;
        _ = cancel.changed() => Err(IsolatedError::Cancelled),
        _ = tokio::time::sleep(Duration::from_secs(deadline)) => Err(IsolatedError::Failed("模型响应超时，已停止。")),
        result = &mut work => Ok(result?),
    };
    if let Err(message) = outcome {
        state.edit().phase = Phase::Stopping;
        let _ = tx.try_send(Request::Stop(id));
        work.await.map_err(|_| IsolatedError::Unconfirmed)?;
        return Err(message);
    }
    let view = state.read();
    let turn = view.turns.last().ok_or(INVALID)?;
    if *cancel.borrow() || turn.cancelled || view.phase != Phase::Ready {
        return Err(IsolatedError::Cancelled);
    }
    Ok((turn.answer.clone(), outcome?))
}
