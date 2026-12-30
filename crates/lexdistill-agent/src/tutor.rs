//! One text conversation per host-owned slot. Reading never opens a process.
mod history;
mod stream;
pub use history::History;
pub use stream::{Change, Updates};
mod scan;
mod single;
pub use single::{IsolatedError, TextReply, isolated_text};
mod tools;
mod transport;
pub use scan::transcribe;
pub use tools::{Approval, LearningTool, Reader};

use serde::Serialize;
use std::{process::Command, sync::Arc, thread};
use tokio::sync::mpsc;
use uuid::Uuid;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Ready,
    Running,
    Stopping,
    Failed,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Turn {
    pub id: Uuid,
    pub question: String,
    pub answer: String,
    pub cancelled: bool,
}

#[derive(Debug, Default, Clone, Serialize)]
pub struct Snapshot {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<Approval>,
    pub phase: Phase,
    pub turns: Vec<Turn>,
    pub error: Option<&'static str>,
}

type Shared = Arc<stream::Feed>;
pub enum Mode {
    Temporary,
    Learning(Reader),
    Saved(Arc<History>),
}
enum Request {
    Send(String),
    Isolated(String, Vec<String>),
    Stop(Uuid),
}

pub struct Tutor {
    state: Shared,
    requests: Option<mpsc::Sender<Request>>,
    task: Option<thread::JoinHandle<()>>,
}

const STALE: &str = "会话已变化，请重新读取当前回合。";
const CLOSED: &str = "导师连接已关闭，请新建会话。";

impl Tutor {
    /// Only the host supplies the executable, arguments and working directory.
    pub fn start(
        command: Command,
        model: Option<String>,
        effort: Option<String>,
    ) -> Result<Self, &'static str> {
        Self::start_with(command, model, effort, Mode::Temporary)
    }

    pub fn start_with(
        command: Command,
        model: Option<String>,
        effort: Option<String>,
        mode: Mode,
    ) -> Result<Self, &'static str> {
        if [model.as_deref(), effort.as_deref()]
            .into_iter()
            .flatten()
            .any(|v| !crate::worker::valid(v))
        {
            return Err("模型或推理设置无效。");
        }
        let (tx, rx) = mpsc::channel(2);
        let state = Shared::default();
        if let Mode::Saved(history) = &mode {
            if history.settings() != (&model, &effort) {
                return Err("长期对话的模型设置不匹配。");
            }
            *state.edit() = history.snapshot();
        }
        let output = state.clone();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| CLOSED)?;
        let task = thread::Builder::new()
            .name("lexdistill-tutor".into())
            .spawn(move || {
                let result =
                    runtime.block_on(transport::run(command, model, effort, rx, &output, mode));
                if let Err(message) = result {
                    let mut state = output.edit();
                    state.approval = None;
                    state.phase = Phase::Failed;
                    state.error = Some(message);
                }
            })
            .map_err(|_| CLOSED)?;
        Ok(Self {
            state,
            requests: Some(tx),
            task: Some(task),
        })
    }

    pub fn snapshot(&self) -> Snapshot {
        let mut snapshot = self.state.read().clone();
        if let Some(a) = &mut snapshot.approval {
            a.decision = None;
        }
        snapshot
    }

    pub fn answer(&self, turn_id: Uuid, ticket: Uuid, allow: bool) -> Result<(), &'static str> {
        let mut view = self.state.edit();
        if view.phase != Phase::Running
            || view.turns.last().map(|t| t.id) != Some(turn_id)
            || !view.approval.as_ref().is_some_and(|a| {
                a.id == ticket && a.turn_id == turn_id && tokio::time::Instant::now() < a.expires
            })
        {
            return Err(STALE);
        }
        view.approval
            .take()
            .and_then(|a| a.decision)
            .ok_or(STALE)?
            .send(allow)
            .map_err(|_| STALE)
    }

    pub fn send(&self, previous: Option<Uuid>, question: &str) -> Result<Uuid, &'static str> {
        let question = question.trim();
        if question.is_empty() || question.len() > 16 * 1024 {
            return Err("请输入不超过 16 KiB 的问题。");
        }
        let mut state = self.state.edit();
        if state.phase != Phase::Ready || previous != state.turns.last().map(|t| t.id) {
            return Err(STALE);
        }
        if state.turns.len() >= 20 {
            return Err("本次对话已达 20 轮，请新建会话。");
        }
        self.requests
            .as_ref()
            .ok_or(CLOSED)?
            .try_send(Request::Send(question.into()))
            .map_err(|_| CLOSED)?;
        let id = Uuid::new_v4();
        state.turns.push(Turn {
            id,
            question: question.into(),
            answer: String::new(),
            cancelled: false,
        });
        state.phase = Phase::Running;
        Ok(id)
    }

    pub fn stop(&self, id: Uuid) -> Result<(), &'static str> {
        let mut state = self.state.edit();
        if state.turns.last().map(|t| t.id) != Some(id) {
            return Err(STALE);
        }
        if state.phase == Phase::Stopping {
            return Ok(());
        }
        if state.phase != Phase::Running {
            return Err(STALE);
        }
        self.requests
            .as_ref()
            .ok_or(CLOSED)?
            .try_send(Request::Stop(id))
            .map_err(|_| CLOSED)?;
        state.phase = Phase::Stopping;
        state.approval = None;
        Ok(())
    }
}

impl Drop for Tutor {
    fn drop(&mut self) {
        {
            let mut view = self.state.edit();
            view.approval = None;
            if view.phase == Phase::Running {
                view.phase = Phase::Stopping;
            }
        }
        self.requests.take();
        if let Some(task) = self.task.take() {
            let _ = task.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    async fn post(url: String, body: serde_json::Value) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (addr, path) = url
            .strip_prefix("http://")
            .unwrap()
            .split_once('/')
            .unwrap();
        let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "POST /{path} HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nMCP-Protocol-Version: 2025-03-26\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
            body.to_string().len()
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut text = String::new();
        tokio::time::timeout(
            std::time::Duration::from_secs(4),
            socket.read_to_string(&mut text),
        )
        .await
        .unwrap()
        .unwrap();
        text
    }

    #[tokio::test]
    async fn mcp_uses_private_route_and_takes_no_scope_arguments() {
        use serde_json::json;
        let (tx, _rx) = mpsc::channel(2);
        let tutor = Tutor {
            state: Shared::default(),
            requests: Some(tx),
            task: None,
        };
        let mut tasks = tokio::task::JoinSet::new();
        let url = tools::serve(
            tutor.state.clone(),
            Arc::new(|_| Ok(json!({"dueCards":123}))),
            &mut tasks,
        )
        .await
        .unwrap();
        crate::endpoint::descriptor(&url, None).unwrap();
        let list = json!({"jsonrpc":"2.0","id":1,"method":"tools/list"});
        assert!(
            post(format!("{url}x"), list.clone())
                .await
                .contains("404 Not Found")
        );
        let response = post(url.clone(), list).await;
        for name in ["due_cards", "weak_skills", "skill_totals"] {
            assert!(response.contains(name), "{response}");
        }
        let call = |name: &str, args: serde_json::Value| json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":name,"arguments":args}});
        let valid = call("due_cards", json!({}));
        let idle = post(url.clone(), valid.clone()).await;
        assert!(idle.contains("Permission denied"), "{idle}");
        let turn = tutor.send(None, "hello").unwrap();
        for invalid in [
            call("write", json!({})),
            call("due_cards", json!({"language":"ko"})),
        ] {
            let response = post(url.clone(), invalid).await;
            assert!(response.contains("-32602"), "{response}");
            assert!(tutor.snapshot().approval.is_none());
        }
        let request = tokio::spawn(post(url, valid));
        for _ in 0..100 {
            if let Some(a) = tutor.snapshot().approval {
                tutor.answer(turn, a.id, true).unwrap();
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let result = request.await.unwrap();
        assert!(
            result.contains("dueCards") && result.contains("123"),
            "{result}"
        );
        tasks.shutdown().await;
    }

    #[tokio::test]
    async fn abandoned_and_expired_requests_release_the_slot() {
        tokio::time::pause();
        let (tx, _rx) = mpsc::channel(2);
        let tutor = Tutor {
            state: Shared::default(),
            requests: Some(tx),
            task: None,
        };
        let turn = tutor.send(None, "hi").unwrap();
        let ask = || {
            tokio::spawn(tools::query(
                tutor.state.clone(),
                Arc::new(|_| panic!("read without approval")),
                LearningTool::SkillTotals,
            ))
        };
        let abandoned = ask();
        tokio::task::yield_now().await;
        assert!(tutor.snapshot().approval.is_some());
        abandoned.abort();
        assert!(abandoned.await.unwrap_err().is_cancelled());
        assert!(tutor.snapshot().approval.is_none());
        let expiring = ask();
        tokio::task::yield_now().await;
        let id = tutor.snapshot().approval.unwrap().id;
        tokio::time::advance(std::time::Duration::from_secs(61)).await;
        assert!(tutor.answer(turn, id, true).is_err());
        assert!(expiring.await.unwrap().is_err());
        assert!(tutor.snapshot().approval.is_none());
        assert!(tutor.answer(turn, id, true).is_err());
    }

    #[tokio::test]
    async fn permission_is_single_use_and_stop_revokes_it() {
        let (tx, _rx) = mpsc::channel(2);
        let tutor = Tutor {
            state: Shared::default(),
            requests: Some(tx),
            task: None,
        };
        let turn = tutor.send(None, "hi").unwrap();
        let reads = Arc::new(AtomicUsize::new(0));
        let count = reads.clone();
        let read: Reader = Arc::new(move |_| {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(serde_json::json!(12))
        });
        let ask = || {
            tokio::spawn(tools::query(
                tutor.state.clone(),
                read.clone(),
                LearningTool::DueCards,
            ))
        };
        let pending = ask();
        tokio::task::yield_now().await;
        let ticket = tutor.snapshot().approval.unwrap().id;
        assert!(ask().await.unwrap().is_err());
        assert!(tutor.answer(Uuid::new_v4(), ticket, true).is_err());
        assert!(tutor.answer(turn, Uuid::new_v4(), true).is_err());
        tutor.answer(turn, ticket, false).unwrap();
        assert!(pending.await.unwrap().is_err());
        assert!(tutor.answer(turn, ticket, true).is_err());
        assert_eq!(reads.load(Ordering::SeqCst), 0);
        let pending = ask();
        tokio::task::yield_now().await;
        let ticket = tutor.snapshot().approval.unwrap().id;
        tutor.answer(turn, ticket, true).unwrap();
        assert_eq!(pending.await.unwrap().unwrap(), 12);
        let pending = ask();
        tokio::task::yield_now().await;
        let ticket = tutor.snapshot().approval.unwrap().id;
        tutor.stop(turn).unwrap();
        assert!(tutor.answer(turn, ticket, true).is_err());
        assert!(pending.await.unwrap().is_err());
        assert_eq!(reads.load(Ordering::SeqCst), 1);
    }
}
