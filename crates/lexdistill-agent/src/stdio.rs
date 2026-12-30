//! Standard ACP agents are resolved by the installed registry at process launch.
//! Never read an executable, flags, or environment overrides from the request wire.
use crate::{stream::TurnStream, wire::Open};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use turnforge::{
    native::{ClientError as Error, OpenMode, PermissionOptionKind, find_program, stdio},
    runtime::{Dialect, Session, lookup},
};
use uuid::Uuid;

fn launch() -> Result<(stdio::AcpAgentConfig, Dialect), Error> {
    let flags: Vec<_> = std::env::args_os()
        .skip(2)
        .map(|s| s.into_string().map_err(|_| Error::Configuration))
        .collect::<Result<_, _>>()?;
    launch_config(&flags)
}

fn launch_config(flags: &[String]) -> Result<(stdio::AcpAgentConfig, Dialect), Error> {
    let [id, executable, args @ ..] = flags else {
        return Err(Error::Configuration);
    };
    let (name, source) = match id.as_str() {
        "gemini" if args == ["--acp"] => ("gemini", "gemini"),
        "copilot" if args == ["--acp", "--stdio"] => ("copilot", "copilot"),
        "opencode" if args == ["acp"] => ("opencode", "opencode"),
        "opencode-v2" if args == ["acp"] => ("opencode", "opencode"),
        "claude" if args.is_empty() => ("claude-agent-acp", "claude-acp"),
        "cursor-cli" if args == ["acp"] => ("agent", "cursor-cli"),
        "antigravity-cli" if args == ["acp"] => ("agy", "antigravity-cli"),
        "deepseek" if args == ["--profile", "acp"] => ("dsh", "deepseek"),
        _ => return Err(Error::Configuration),
    };
    let program = PathBuf::from(executable);
    let file = program
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(Error::Configuration)?;
    let file = if cfg!(windows) {
        file.strip_suffix(".exe").unwrap_or(file)
    } else {
        file
    };
    if file != name {
        return Err(Error::Configuration);
    }
    let path = if program.is_absolute() {
        program
    } else if program.components().count() == 1 {
        find_program(name).ok_or(Error::ResourceNotFound)?
    } else {
        return Err(Error::Configuration);
    };
    let dialect = lookup(source)
        .and_then(|runtime| runtime.dialect)
        .unwrap_or(Dialect::Standard);
    Ok((
        stdio::AcpAgentConfig::new(path).args(args.iter().cloned()),
        dialect,
    ))
}

#[test]
fn acp_requires_direct_programs_and_exact_arguments() {
    let dir = tempfile::tempdir().unwrap();
    let config = |id: &str, name: &str, args: &[&str]| {
        let mut flags = vec![
            id.to_owned(),
            dir.path().join(name).to_str().unwrap().to_owned(),
        ];
        flags.extend(args.iter().map(|arg| (*arg).to_owned()));
        launch_config(&flags)
    };
    for (id, name, args) in [
        ("claude", "claude-agent-acp", &[][..]),
        ("deepseek", "dsh", &["--profile", "acp"][..]),
        ("opencode-v2", "opencode", &["acp"][..]),
    ] {
        assert!(config(id, name, args).is_ok());
        assert!(config(id, "wrapper", args).is_err());
        assert!(config(id, name, &["-y", "package"]).is_err());
    }
}

fn clean(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(240)
        .collect()
}

// The host owns the live user's policy, including changes between prompts.
// Use opaque per-connection keys so raw tool input never leaves this worker.
#[derive(Clone, Default)]
struct ReviewKeys(Arc<Mutex<HashMap<String, Uuid>>>);

impl ReviewKeys {
    fn token(&self, mut params: Value) -> Option<Uuid> {
        let call = params.get_mut("toolCall")?.as_object_mut()?;
        if call.get("name")?.as_str()?.trim().is_empty() || call.get("rawInput")?.is_null() {
            return None;
        }
        call.remove("toolCallId");
        let key = serde_json::to_string(&params).ok()?;
        if key.len() > 4096 {
            return None;
        }
        let mut known = self.0.lock().ok()?;
        if known.len() >= 128 {
            return known.get(&key).copied();
        }
        Some(*known.entry(key).or_insert_with(Uuid::new_v4))
    }
}

// The SDK already validates MCP identities, option IDs and the active session.
// Its generic reviewer also receives nonstandard requests. A lossy schema
// round trip, dialect question or warning always requires user confirmation.
fn ordinary(request: &stdio::Review) -> bool {
    let params = &request.params;
    if request.is_question()
        || !params["securityWarning"].is_null()
        || !params["kind"].is_null() && params["kind"] != "permission"
        || !params["nonAutoApprovable"].is_null() && params["nonAutoApprovable"] != false
        || request.request.meta.is_some()
        || request.request.tool_call.meta.is_some()
        || request
            .request
            .options
            .iter()
            .any(|option| option.meta.is_some())
    {
        return false;
    }
    let Ok(mut typed) = serde_json::to_value(&request.request) else {
        return false;
    };
    for k in ["kind", "nonAutoApprovable", "securityWarning"] {
        if let Some(value) = params.get(k) {
            typed[k] = value.clone();
        }
    }
    typed == *params
}

async fn review(tickets: TurnStream, keys: ReviewKeys, request: stdio::Review) -> Option<String> {
    let mut grants = request
        .request
        .options
        .iter()
        .filter(|o| o.kind == PermissionOptionKind::AllowOnce);
    let id = grants.next()?.option_id.to_string();
    if grants.next().is_some() {
        return None;
    }
    let call = &request.params["toolCall"];
    let title = clean(call["title"].as_str().unwrap_or("ACP 工具调用"));
    if title.trim().is_empty()
        || call["name"]
            .as_str()
            .is_some_and(|name| name.starts_with("mcp_"))
    {
        // Namespaced tools must have passed the SDK's exact server/tool check.
        return None;
    }
    let warning = request
        .security_warning()
        .unwrap_or(&request.params["securityWarning"]);
    let note = warning["message"]
        .as_str()
        .or_else(|| warning["title"].as_str())
        .or_else(|| warning.as_str())
        .map(clean);
    let required = !ordinary(&request);
    let scope = if required {
        None
    } else {
        keys.token(request.params).map(|id| id.to_string())
    };
    tickets
        .request(json!({"event":"permission","title":title,"confirm":required,"warning":note,"scope":scope}))
        .await
        .then_some(id)
}

pub async fn open(args: &Open, cwd: &Path, approvals: TurnStream) -> Result<Session, Error> {
    let (config, dialect) = launch()?;
    let mut options = stdio::SessionOptions::default();
    options.limits.turn = Duration::from_secs(if args.chapter.is_some() { 3600 } else { 540 });
    options.limits.idle = Some(Duration::from_secs(if args.chapter.is_some() {
        3600
    } else {
        180
    }));
    let mut permissions = stdio::Permissions::default();
    if args.ephemeral && args.mcp.is_none() {
        let tickets = approvals.clone();
        permissions = permissions.with_reviewer(move |_| {
            tickets.block_tool();
            async { None }
        });
    } else if args.chapter.is_none() {
        let tickets = approvals.clone();
        let keys = ReviewKeys::default();
        permissions =
            permissions.with_reviewer(move |req| review(tickets.clone(), keys.clone(), req));
    }
    if let Some(raw) = &args.mcp {
        let (name, server) = crate::endpoint::descriptor(raw, args.chapter)?;
        options.mcp_servers.push(server);
        permissions = permissions.with_mcp_approval(move |req| {
            let tickets = approvals.clone();
            let bound = req.server_name == name;
            async move {
                bound && crate::worker::valid(&req.tool_name) && tickets.ask(req.tool_name).await
            }
        });
    }
    options.permissions = permissions;
    let mode = args
        .resume
        .as_deref()
        .map_or(OpenMode::New, OpenMode::RestoreOnly);
    let connection = stdio::Connection::open_with_services(
        config,
        cwd,
        mode,
        options,
        None,
        stdio::ClientServices::default().dialect(dialect),
    )
    .await?;
    Ok(connection.into())
}

// Keep the official schema's option/group structure but never forward private
// extension data or provider descriptions into the host.
fn public_options(options: &mut Value) {
    if let Value::Array(rows) = options {
        for row in rows {
            if let Value::Object(fields) = row {
                fields.remove("_meta");
                fields.remove("description");
                if let Some(nested) = fields.get_mut("options") {
                    public_options(nested);
                }
            }
        }
    }
}

pub fn snapshot(session: &mut Session) -> Result<Value, Error> {
    let controls = session.controls();
    let chat = session
        .acp_mut()
        .ok_or(Error::Configuration)?
        .conversation();
    let modes: Vec<_> = chat
        .session_modes()
        .into_iter()
        .flat_map(|m| &m.available_modes)
        .map(|m| json!({"id":m.id}))
        .collect();
    let commands: Vec<_> = chat
        .available_commands()
        .unwrap_or_default()
        .iter()
        .map(|c| json!({"name":c.name}))
        .collect();
    let mut config = json!(chat.config_options());
    public_options(&mut config);
    Ok(
        json!({"configOptions":config,"modes":modes,"commands":commands,
          "audio":chat.prompt_capabilities().audio,
          "controls":{"steer":controls.steer,"compact":controls.compact,"fork":controls.fork,"rewind":controls.rewind}}),
    )
}

pub async fn release(mut session: Session, delete: bool) -> Result<Value, Error> {
    let controls = session.controls();
    let result = if session.acp_mut().is_some() {
        if delete && controls.delete {
            session.delete().await
        } else if controls.close {
            session.close().await
        } else {
            Ok(())
        }
    } else {
        Ok(())
    };
    session.disconnect().await?;
    result.map(|_| Value::Null)
}
