//! Only the host can bind an account, database and language to this session.
use super::{Phase, Shared};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    model::{
        CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, ListToolsResult,
        PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    },
    service::RequestContext,
    transport::streamable_http_server::{
        StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
    },
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{sync::Arc, time::Duration};
use tokio::{sync::watch, task::JoinSet};
use uuid::Uuid;

pub type Reader = Arc<dyn Fn(LearningTool) -> Result<Value, &'static str> + Send + Sync>;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LearningTool {
    SkillTotals,
    WeakSkills,
    DueCards,
    PracticeProgress,
}

const TOOLS: [(&str, LearningTool, &str); 4] = [
    (
        "practice_progress",
        LearningTool::PracticeProgress,
        "Last 30 UTC days, current language only. Counts of practice runs started by status (excluding placement tests), and up to 200 linked quiz attempts. latestWrong counts distinct questions last answered incorrectly. Requires consent.",
    ),
    (
        "skill_totals",
        LearningTool::SkillTotals,
        "Current language skill practice totals. Requires user consent each time.",
    ),
    (
        "weak_skills",
        LearningTool::WeakSkills,
        "Up to three assessed weak skills and practice counts for the current language. Requires user consent each time.",
    ),
    (
        "due_cards",
        LearningTool::DueCards,
        "Number of cards due for review in the current language. Requires user consent each time.",
    ),
];

impl LearningTool {
    pub(crate) fn named(name: &str) -> Option<Self> {
        TOOLS.iter().find(|t| t.0 == name).map(|t| t.1)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub id: Uuid,
    pub turn_id: Uuid,
    pub tool: LearningTool,
    #[serde(skip)]
    pub(super) expires: tokio::time::Instant,
    #[serde(skip)]
    pub(super) decision: Option<watch::Sender<bool>>,
}

struct Pending(Shared, Uuid);
impl Drop for Pending {
    fn drop(&mut self) {
        let mut view = self.0.edit();
        if view.approval.as_ref().is_some_and(|a| a.id == self.1) {
            view.approval = None;
        }
    }
}

const DENIED: &str = "Permission denied or expired. Do not retry without a new user request.";
const FAILED: &str = "Learning data unavailable.";

pub(super) async fn query(
    state: Shared,
    read: Reader,
    tool: LearningTool,
) -> Result<Value, &'static str> {
    let (tx, mut rx) = watch::channel(false);
    let id = Uuid::new_v4();
    let expires = tokio::time::Instant::now() + Duration::from_secs(60);
    let turn_id = {
        let mut view = state.edit();
        if view.phase != Phase::Running || view.approval.is_some() {
            return Err(DENIED);
        }
        let turn_id = view.turns.last().ok_or(DENIED)?.id;
        view.approval = Some(Approval {
            id,
            turn_id,
            tool,
            expires,
            decision: Some(tx),
        });
        turn_id
    };
    let _pending = Pending(state.clone(), id);
    if !matches!(
        tokio::time::timeout_at(expires, rx.changed()).await,
        Ok(Ok(()))
    ) || !*rx.borrow()
    {
        return Err(DENIED);
    }
    tokio::task::spawn_blocking(move || {
        let active = || {
            let view = state.read();
            view.phase == Phase::Running && view.turns.last().is_some_and(|t| t.id == turn_id)
        };
        if !active() {
            return Err(DENIED);
        }
        let value = read(tool).map_err(|_| FAILED)?;
        if !active() {
            return Err(DENIED);
        }
        Ok(value)
    })
    .await
    .map_err(|_| FAILED)?
}

#[derive(Clone)]
struct LearningServer {
    planning: bool,
    state: Shared,
    read: Reader,
}

impl ServerHandler for LearningServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }
    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let schema = json!({"type":"object","properties":{},"additionalProperties":false});
        Ok(ListToolsResult::with_all_items(
            TOOLS
                .into_iter()
                .filter(|(_, tool, _)| {
                    self.planning || !matches!(tool, LearningTool::PracticeProgress)
                })
                .map(|(name, _, description)| {
                    Tool::new(name, description, schema.as_object().unwrap().clone())
                })
                .chain(self.planning.then(super::weekly::tool))
                .collect(),
        ))
    }
    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        context: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if self.planning && request.name == super::weekly::NAME {
            let args = Value::Object(request.arguments.unwrap_or_default());
            let value = super::weekly::submit(&self.state, args)
                .map_err(|e| ErrorData::invalid_params(e, None))?;
            return Ok(CallToolResult::success(vec![ContentBlock::text(value.to_string())]).into());
        }
        let tool = LearningTool::named(&request.name)
            .filter(|tool| self.planning || !matches!(tool, LearningTool::PracticeProgress))
            .filter(|_| request.arguments.as_ref().is_none_or(|a| a.is_empty()))
            .ok_or_else(|| {
                ErrorData::invalid_params("Unknown tool or unexpected arguments", None)
            })?;
        let result = tokio::select! {
            _=context.ct.cancelled()=>Err(DENIED),
            value=query(self.state.clone(),self.read.clone(),tool)=>value,
        };
        Ok(match result {
            Ok(v) => CallToolResult::success(vec![ContentBlock::text(v.to_string())]),
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e)]),
        }
        .into())
    }
}

pub(super) async fn serve(
    state: Shared,
    read: Reader,
    tasks: &mut JoinSet<()>,
    planning: bool,
) -> Result<String, &'static str> {
    let handler = LearningServer {
        state,
        read,
        planning,
    };
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(32 * 1024);
    let service: StreamableHttpService<LearningServer, LocalSessionManager> =
        StreamableHttpService::new(move || Ok(handler.clone()), Default::default(), config);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "无法启动本地学习工具。")?;
    let addr = listener.local_addr().map_err(|_| super::CLOSED)?;
    let path = format!("/mcp/session/st-{}", Uuid::new_v4());
    let app = axum::Router::new().route_service(&path, service);
    tasks.spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(format!("http://{addr}{path}"))
}
