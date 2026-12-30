use crate::{
    stream::TurnStream,
    telemetry::{Operation, Telemetry},
    wire::{Command, Frame, Input, Open, observed_reply, reply},
};
use serde_json::{Value, json};
use std::time::Duration;
use turnforge::{
    native::{ClientError as Error, OpenMode, codex, find_program},
    runtime::{
        ContentBlock, Launch, Outcome, PromptRequest, Session, SessionUpdate, StopReason, lookup,
    },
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
    let audio = if args.text_only {
        Some(false)
    } else {
        let media = chat.input_modalities().await?;
        if args.require_image && media.image != Some(true) {
            return Err(Error::InvalidBlock);
        }
        media.audio
    };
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
    stream: &TurnStream,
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
        let active = stream.clone();
        config = config.with_tool_events(move |_| active.activity());
    } else {
        config.limits.turn = Duration::from_secs(540);
        config.limits.idle = Some(Duration::from_secs(180));
    }
    if args.text_only || (args.ephemeral && args.mcp.is_none()) {
        let learning = args.text_only && args.mcp.is_some();
        let policy = stream.clone();
        let observer = stream.clone();
        config = config
            .with_reviewer(move |_| {
                policy.block_tool();
                async { false }
            })
            .with_tool_events(move |event| {
                use codex::ToolActivity;
                let started = matches!(&event.activity, ToolActivity::Started(_));
                let allowed = learning
                    && match event.activity {
                        ToolActivity::Started(info) | ToolActivity::Completed(info) => {
                            info.kind == "mcpToolCall"
                                && info.server.as_deref() == Some(crate::endpoint::SESSION)
                                && info
                                    .tool
                                    .as_deref()
                                    .and_then(crate::tutor::LearningTool::named)
                                    .is_some()
                        }
                        ToolActivity::Progress(_) => true,
                        _ => false,
                    };
                if !allowed {
                    observer.block_tool();
                } else if started {
                    observer.activity();
                }
            });
    }
    if let Some(raw) = &args.mcp {
        let (name, server) = crate::endpoint::descriptor(raw, args.chapter)?;
        config.mcp_servers.push(server);
        let tickets = stream.clone();
        let learning = args.text_only;
        config = config.with_mcp_approval(move |req| {
            let tickets = tickets.clone();
            let bound = req.server_name == name;
            async move {
                // The local MCP handler asks for fresh consent immediately before each read.
                if learning {
                    bound && crate::tutor::LearningTool::named(&req.tool_name).is_some()
                } else {
                    bound && valid(&req.tool_name) && tickets.ask(req.tool_name).await
                }
            }
        });
    }
    let details = stream.clone();
    config = config.with_turn_details(move |event| {
        if let codex::Detail::Summary { delta, .. } = event.detail {
            details.message(delta, true);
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

async fn open(args: Open, stream: TurnStream) -> Result<(Session, Value), Error> {
    if [&args.resume, &args.model, &args.effort]
        .into_iter()
        .flatten()
        .any(|s| !valid(s))
        || (args.resume.is_some() && args.ephemeral)
        || (args.text_only
            && ((!args.ephemeral && args.mcp.is_some())
                || args.require_image
                || args.chapter.is_some()
                || std::env::args_os().nth(2).is_some()))
        || (args.require_image
            && (!args.ephemeral || args.mcp.is_some() || std::env::args_os().nth(2).is_some()))
        || (args.chapter.is_some() && (!args.ephemeral || args.mcp.is_none()))
    {
        return Err(Error::Configuration);
    }
    let cwd = std::env::current_dir().map_err(|_| Error::RelativeDirectory)?;
    let mut session = if std::env::args_os().nth(2).is_some() {
        crate::stdio::open(&args, &cwd, stream.clone()).await?
    } else {
        codex_session(&args, &cwd, &stream).await?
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
                stream.block_tool();
            } else {
                stream.activity();
            }
        }
        if let SessionUpdate::AgentMessageChunk(chunk) = event.update
            && let ContentBlock::Text(text) = chunk.content
        {
            stream.message(&text.text, false);
        }
    });
    Ok((session, value))
}

async fn execute(
    session: &mut Session,
    frame: Frame,
    input: &mut Input,
    stream: &TurnStream,
    observation: Option<&mut Operation>,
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
    let denied = stream.begin(turn);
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
                    stream.stop();
                    handle.cancel();
                    continue;
                };
                let id=msg.id;
                let sent=match msg.command {
                    Command::Cancel{turn:id} if id==turn=>{
                        watching=false;
                        stream.stop();
                        handle.cancel()
                    }
                    Command::Answer{turn:id,ticket,allow} if id==turn=>stream.answer(&ticket,allow),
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
    let blocked = *denied.borrow();
    let terminal = match result {
        Ok(report)
            if report.execution.session_id.0.as_ref() != session.opened().id
                || !matches!(
                    (report.execution.outcome, &report.response.stop_reason),
                    (Outcome::Completed, _) | (Outcome::Cancelled, StopReason::Cancelled)
                ) =>
        {
            Err(Error::SessionMismatch)
        }
        Ok(report) => {
            if let (Some(span), Some(usage)) = (observation, report.usage.turn.as_ref()) {
                span.usage(usage.input_tokens, usage.output_tokens);
            }
            Ok(report.response.stop_reason)
        }
        Err(Error::Cancelled) => Ok(StopReason::Cancelled),
        Err(error) => Err(error),
    };
    // Context occupancy is distinct from cumulative token usage.
    let context = if !blocked && matches!(terminal, Ok(StopReason::EndTurn)) {
        session
            .codex_mut()
            .and_then(|chat| chat.context_usage())
            .or_else(|| {
                session
                    .acp_mut()
                    .and_then(|c| c.conversation().context_usage())
            })
    } else {
        None
    };
    let count = stream.finish(context);
    while steering.join_next().await.is_some() {}
    let reason = terminal?;
    if blocked {
        return Ok(json!({"blocked":true,"eventCount":count}));
    }
    let mut value = json!({"stopReason":reason,"eventCount":count});
    if session.acp_mut().is_some() {
        value["state"] = crate::stdio::snapshot(session)?;
    }
    Ok(value)
}

async fn handshake(
    id: u64,
    command: Command,
    stream: TurnStream,
    observation: Option<Operation>,
) -> Option<Session> {
    let result = match command {
        Command::Open(args) => match open(args, stream).await {
            Ok((session, value)) => {
                if observed_reply(id, Ok(value), observation) {
                    return Some(session);
                }
                let _ = session.disconnect().await;
                return None;
            }
            Err(error) => Err(error),
        },
        Command::Catalog { model } => crate::probe::inspect(model, false).await,
        Command::Quota => crate::probe::inspect(None, true).await,
        _ => Err(Error::Configuration),
    };
    observed_reply(id, result, observation);
    None
}

pub async fn serve(mut input: Input) {
    let Some(Frame {
        id,
        command,
        traceparent,
    }) = input.recv().await
    else {
        return;
    };
    // Opening and probing can stall before the provider has assigned a turn.
    // The only valid next input before the first receipt is EOF. Drop the
    // SDK connection on peer loss so it terminates the child immediately.
    let stream = TurnStream::default();
    let text_only = matches!(&command, Command::Open(args) if args.text_only);
    let telemetry = Telemetry::default();
    let observation = telemetry.start(&command, traceparent.as_deref());
    let opened = tokio::select! {
        _ = input.recv()=>return,
        result = handshake(id,command,stream.clone(),observation) => result,
    };
    let Some(mut session) = opened else {
        return;
    };
    while let Some(frame) = input.recv().await {
        let id = frame.id;
        if text_only
            && matches!(&frame.command, Command::Prompt { blocks } if blocks.iter().any(|b| !matches!(b, ContentBlock::Text(_))))
        {
            if !reply(id, Err(Error::InvalidBlock)) {
                break;
            }
            continue;
        }
        let mut observation = telemetry.start(&frame.command, frame.traceparent.as_deref());
        if let Command::Close { delete } = frame.command {
            observed_reply(
                id,
                crate::stdio::release(session, delete).await,
                observation,
            );
            return;
        }
        let result = execute(
            &mut session,
            frame,
            &mut input,
            &stream,
            observation.as_mut(),
        )
        .await;
        if !observed_reply(id, result, observation) {
            break;
        }
    }
    let _ = session.disconnect().await;
}
