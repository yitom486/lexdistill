use crate::{
    approval::Approvals,
    wire::{Command, Frame, Input, Open, emit, reply},
};
use serde_json::{Value, json};
use std::time::Duration;
use turnforge::{
    native::{ClientError as Error, OpenMode, codex, find_program},
    runtime::{ContentBlock, Launch, PromptRequest, Session, SessionUpdate, lookup},
};

pub(crate) fn valid(input: &str) -> bool {
    !input.is_empty()
        && input.trim() == input
        && input.len() <= 512
        && !input.chars().any(char::is_control)
}

async fn confirmed_settings(
    session: &mut Session,
    args: &Open,
    session_id: &str,
) -> Result<Value, Error> {
    if !valid(session_id) || args.resume.as_ref().is_some_and(|id| id != session_id) {
        return Err(Error::SessionMismatch);
    }
    if session.acp_mut().is_some() {
        if args.model.is_some() || args.effort.is_some() {
            return Err(Error::Configuration);
        }
        let mut report = crate::stdio::snapshot(session)?;
        report["sessionId"] = json!(session_id);
        report["restored"] = json!(args.resume.is_some());
        return Ok(report);
    }
    let controls = session.controls();
    let chat = session.codex_mut().ok_or(Error::Configuration)?;
    let model = chat.model().to_owned();
    if !valid(&model) || args.model.as_ref().is_some_and(|id| id != &model) {
        return Err(Error::Configuration);
    }
    if let Some(effort) = &args.effort {
        chat.select_model(&model, effort).await?;
    }
    let media = chat.input_modalities().await?;
    if args.require_image && media.image != Some(true) {
        return Err(Error::InvalidBlock);
    }
    let audio = media.audio;
    Ok(json!({
        "sessionId":session_id,"restored":args.resume.is_some(),
        "model":model,"effort":args.effort,"audio":audio,
        "controls":{"steer":controls.steer,"compact":controls.compact,"fork":controls.fork && !args.ephemeral,
            "rewind":controls.rewind && !args.ephemeral}
    }))
}

async fn codex_session(
    args: &Open,
    cwd: &std::path::Path,
    approvals: &Approvals,
) -> Result<Session, Error> {
    let program = find_program("codex").ok_or(Error::ResourceNotFound)?;
    let recipe = lookup("codex-native").ok_or(Error::Configuration)?;
    let mut config = codex::Config::default();
    config.model = args.model.clone();
    config.effort = args.effort.clone();
    config.ephemeral = args.ephemeral;
    config.sandbox = codex::Sandbox::ReadOnly;
    config.approval = codex::ApprovalPolicy::OnRequest;
    if args.chapter.is_some() {
        // The chapter scheduler enforces first-response and stall deadlines.
        config.limits.turn = Duration::from_secs(3600);
        config.limits.idle = Some(config.limits.turn);
        let active = approvals.clone();
        config = config.with_tool_events(move |_| {
            if let Some(turn) = active.turn() {
                emit(json!({"event":"activity","turn":turn}));
            }
        });
    } else {
        config.limits.turn = Duration::from_secs(540);
        config.limits.idle = Some(Duration::from_secs(180));
    }
    if args.ephemeral && args.mcp.is_none() {
        let policy = approvals.clone();
        let observer = approvals.clone();
        config = config
            .with_reviewer(move |_| {
                policy.block_tool();
                async { false }
            })
            .with_tool_events(move |_| observer.block_tool());
    }
    if let Some(raw) = &args.mcp {
        let (name, server) = crate::endpoint::descriptor(raw, args.chapter)?;
        config.mcp_servers.push(server);
        let tickets = approvals.clone();
        config = config.with_mcp_approval(move |req| {
            let tickets = tickets.clone();
            let bound = req.server_name == name;
            async move { bound && valid(&req.tool_name) && tickets.ask(req.tool_name).await }
        });
    }
    let details = approvals.clone();
    config = config.with_turn_details(move |event| {
        if let (Some(turn), codex::Detail::Summary { delta, .. }) = (details.turn(), event.detail) {
            emit(json!({"event":"thought","turn":turn,"text":delta}));
        }
    });
    let mode = args
        .resume
        .as_deref()
        .map_or(OpenMode::New, OpenMode::RestoreOnly);
    Launch::new(recipe, &program)
        .open_codex(cwd, mode, config)
        .await
}

async fn open(args: Open, approvals: Approvals) -> Result<(Session, Value), Error> {
    if [&args.resume, &args.model, &args.effort]
        .into_iter()
        .flatten()
        .any(|s| !valid(s))
        || (args.resume.is_some() && args.ephemeral)
        || (args.require_image
            && (!args.ephemeral || args.mcp.is_some() || std::env::args_os().nth(2).is_some()))
        || (args.chapter.is_some() && (!args.ephemeral || args.mcp.is_none()))
    {
        return Err(Error::Configuration);
    }
    let cwd = std::env::current_dir().map_err(|_| Error::RelativeDirectory)?;
    let mut session = if std::env::args_os().nth(2).is_some() {
        crate::stdio::open(&args, &cwd, approvals.clone()).await?
    } else {
        codex_session(&args, &cwd, &approvals).await?
    };
    let session_id = session.opened().id.clone();
    let settings = confirmed_settings(&mut session, &args, &session_id).await;
    let value = match settings {
        Ok(value) => value,
        Err(error) => {
            session.disconnect().await?;
            return Err(error);
        }
    };
    let isolated = args.ephemeral && args.mcp.is_none();
    let track_tools = (args.chapter.is_some() || isolated) && session.acp_mut().is_some();
    session.on_update(move |event| {
        let Some(turn) = approvals.turn() else {
            return;
        };
        if event.session_id.0.as_ref() != session_id {
            return;
        }
        if track_tools
            && matches!(
                &event.update,
                SessionUpdate::ToolCall(_) | SessionUpdate::ToolCallUpdate(_)
            )
        {
            if isolated {
                approvals.block_tool();
            } else {
                emit(json!({"event":"activity","turn":turn}));
            }
        }
        if let SessionUpdate::AgentMessageChunk(chunk) = event.update
            && let ContentBlock::Text(text) = chunk.content
        {
            emit(json!({"event":"text","turn":turn,"text":text.text}));
        }
    });
    Ok((session, value))
}

async fn execute(
    session: &mut Session,
    frame: Frame,
    input: &mut Input,
    approvals: &Approvals,
) -> Result<Value, Error> {
    let turn = frame.id;
    let blocks = match frame.command {
        Command::Prompt { blocks } => blocks,
        Command::Quota => return crate::probe::quota(session).await,
        Command::Configure { key, value } if valid(&key) && valid(&value) => {
            session.set_config_option(&key, value.as_str()).await?;
            return crate::stdio::snapshot(session);
        }
        Command::Mode { mode } if valid(&mode) => {
            session.set_mode(&mode).await?;
            return crate::stdio::snapshot(session);
        }
        Command::Compact => {
            session.compact().await?;
            return Ok(Value::Null);
        }
        Command::Fork => return Ok(json!({"sessionId":session.fork().await?})),
        Command::Rewind { count } if (1..=99).contains(&count) => {
            let boundary = session.rewind_target(count).await?;
            session.rewind(&boundary).await?;
            return Ok(Value::Null);
        }
        _ => return Err(Error::Configuration),
    };
    if blocks.is_empty() || blocks.len() > 128 {
        return Err(Error::InvalidBlock);
    }
    let request = PromptRequest::new(session.opened().id.clone(), blocks);
    let (handle, mut work) = session.start_turn(request)?;
    let denied = approvals.begin(turn);
    let mut signal = denied.clone();
    // Deny immediately and discard the response. Both Codex and ACP can
    // already be sending their terminal event. Interrupt only a still-live
    // prompt after the short drain window. Explicit user cancels bypass it.
    let interrupt = async move {
        signal.changed().await.ok()?;
        tokio::time::sleep(Duration::from_millis(250)).await;
        Some(())
    };
    tokio::pin!(interrupt);
    let mut watching = true;
    let mut steering = tokio::task::JoinSet::new();
    let mut listening = true;
    let result = loop {
        tokio::select! {
            biased;
            result=&mut work=>break result,
            violation = &mut interrupt, if watching => {
                watching = false;
                if violation.is_some() {
                    handle.cancel();
                }
            }
            Some(_)=steering.join_next(), if !steering.is_empty()=>{},
            next=input.recv(), if listening=>{
                let Some(msg)=next else {
                    listening=false;
                    watching=false;
                    approvals.end();
                    handle.cancel();
                    continue;
                };
                let id=msg.id;
                let sent=match msg.command {
                    Command::Cancel{turn:id} if id==turn=>{
                        watching=false;
                        approvals.end();
                        handle.cancel()
                    }
                    Command::Answer{turn:id,ticket,allow} if id==turn=>approvals.answer(&ticket,allow),
                    Command::Steer{turn:which,text} if which==turn && steering.is_empty()
                      && !text.trim().is_empty() && text.len()<=64*1024=>{
                        let handle=handle.clone();
                        steering.spawn_local(async move {
                            reply(id,handle.steer(&text).await.map(|_|Value::Null));
                        });
                        continue;
                    }
                    _=>false,
                };
                reply(id,if sent{Ok(Value::Null)}else{Err(Error::SessionMismatch)});
            }
        }
    };
    drop(work);
    approvals.end();
    while steering.join_next().await.is_some() {}
    if *denied.borrow() && matches!(result, Ok(_) | Err(Error::Cancelled)) {
        return Ok(json!({"blocked":true}));
    }
    let mut value = match result {
        Ok(report) => {
            // Codex keeps current occupancy on the conversation. A cumulative
            // session token count is not a measurement of the context window.
            let context = session
                .codex_mut()
                .and_then(|chat| chat.context_usage())
                .or_else(|| {
                    session
                        .acp_mut()
                        .and_then(|c| c.conversation().context_usage())
                });
            if let Some((used, size)) = context {
                emit(json!({"event":"usage","turn":turn,"used":used,"size":size}));
            }
            json!({"stopReason":report.response.stop_reason})
        }
        Err(Error::Cancelled) => json!({"stopReason":"cancelled"}),
        Err(error) => return Err(error),
    };
    if session.acp_mut().is_some() {
        value["state"] = crate::stdio::snapshot(session)?;
    }
    Ok(value)
}

async fn handshake(id: u64, command: Command, approvals: Approvals) -> Option<(Session, Value)> {
    let result = match command {
        Command::Open(args) => match open(args, approvals).await {
            Ok(opened) => return Some(opened),
            Err(error) => Err(error),
        },
        Command::Catalog { model } => crate::probe::inspect(model, false).await,
        Command::Quota => crate::probe::inspect(None, true).await,
        _ => Err(Error::Configuration),
    };
    reply(id, result);
    None
}

pub async fn serve(mut input: Input) {
    let Some(Frame { id, command }) = input.recv().await else {
        return;
    };
    // Opening and probing can stall before the provider has assigned a turn.
    // The only valid next input before the first receipt is EOF. Drop the
    // SDK connection on peer loss so it terminates the child immediately.
    let approvals = Approvals::default();
    let opened = tokio::select! {
        _ = input.recv()=>return,
        result = handshake(id,command,approvals.clone()) => result,
    };
    let Some((mut session, value)) = opened else {
        return;
    };
    if reply(id, Ok(value)) {
        while let Some(frame) = input.recv().await {
            let id = frame.id;
            if let Command::Close { delete } = frame.command {
                reply(id, crate::stdio::release(session, delete).await);
                return;
            }
            if !reply(
                id,
                execute(&mut session, frame, &mut input, &approvals).await,
            ) {
                break;
            }
        }
    }
    let _ = session.disconnect().await;
}
