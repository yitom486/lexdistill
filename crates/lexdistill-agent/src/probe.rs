//! The catalog and quota are from the provider. Never infer the active model
//! from the first entry, or return a zero quota after an unavailable probe.
use crate::wire::Command;
use serde_json::{Value, json};
use turnforge::{
    native::{ClientError as Error, OpenMode, codex, find_program},
    runtime::{Launch, Session, lookup},
};

fn options(models: &[codex::Model], model: &str) -> Result<Value, Error> {
    let visible = models.iter().filter(|m| !m.hidden);
    let items: Vec<_> = visible
        .clone()
        .map(|m| json!({"value":m.model,"label":m.display_name}))
        .collect();
    let mut selected = visible.filter(|m| m.model == model);
    let choice = selected.next();
    if selected.next().is_some() || items.is_empty() {
        return Err(Error::InvalidResponse);
    }
    let mut result = json!({
        "models": items,
        "efforts": choice.map_or(&[][..], |m| &m.efforts),
        "audioPromptSupport": match choice.and_then(|m| m.modalities.audio) {
            Some(true) => "supported", Some(false) => "unsupported", None => "unknown"
        }
    });
    if choice.is_none() {
        result["error"] = json!("所选模型在当前运行时不可用，请重新选择。");
    }
    Ok(result)
}

fn window(w: &codex::RateWindow, label: &str) -> Value {
    let mut value = json!({"label":label,"usedPercent":w.used_percent,"percentLeft":100-w.used_percent.clamp(0,100)});
    if let Some(minutes) = w.window_duration_mins {
        value["windowDurationMins"] = json!(minutes);
    }
    if let Some(seconds) = w.resets_at {
        value["resetsAt"] = json!(seconds);
    }
    value
}

pub async fn quota(session: &mut Session) -> Result<Value, Error> {
    let info = session
        .codex_mut()
        .ok_or(Error::Configuration)?
        .rate_limits()
        .await?;
    let mut value = json!({"runtimeId":"codex-native"});
    let bucket = info.rate_limits;
    if let Some(w) = bucket.primary {
        value["primaryWindow"] = window(&w, "主额度");
    }
    if let Some(w) = bucket.secondary {
        value["secondaryWindow"] = window(&w, "次额度");
    }
    if bucket.spend_control_reached == Some(true) {
        value["status"] = json!("exhausted");
    }
    let mut extra = Vec::new();
    for (id, item) in info.rate_limits_by_limit_id.unwrap_or_default() {
        if bucket.limit_id.as_ref() == Some(&id) {
            continue;
        }
        if let Some(w) = item.primary {
            extra.push(window(&w, &id));
        }
        if let Some(w) = item.secondary {
            extra.push(window(&w, &format!("{id} 次额度")));
        }
    }
    if !extra.is_empty() {
        value["extraWindows"] = Value::Array(extra);
    }
    if value.as_object().is_some_and(|v| v.len() == 1) {
        return Ok(Value::Null);
    }
    Ok(value)
}

pub async fn inspect(request: Command) -> Result<Value, Error> {
    let cwd = std::env::current_dir().map_err(|_| Error::RelativeDirectory)?;
    let mut config = codex::Config::default();
    config.program = find_program("codex").ok_or(Error::ResourceNotFound)?;
    if let Command::Catalog { model: Some(model) } = request {
        return options(&codex::list_models(&config, &cwd).await?, &model);
    }
    // Only a handshake for an ephemeral thread exposes the CLI's actual selection.
    config.ephemeral = true;
    let recipe = lookup("codex-native").ok_or(Error::Configuration)?;
    let program = config.program.clone();
    let mut session = Launch::new(recipe, &program)
        .open_codex(&cwd, OpenMode::New, config)
        .await?;
    let result = if matches!(request, Command::Quota) {
        quota(&mut session).await
    } else {
        let chat = session.codex_mut().expect("opened Codex");
        let selected = chat.model().to_owned();
        chat.models().await.and_then(|models| {
            if matches!(request, Command::TutorModels) {
                let items: Vec<_> = models
                    .iter()
                    .filter(|m| !m.hidden)
                    .map(|m| json!({"value":m.model,"label":m.display_name,"efforts":m.efforts}))
                    .collect();
                Ok(json!({"defaultModel":selected,"models":items}))
            } else {
                options(models, &selected)
            }
        })
    };
    session.disconnect().await?;
    result
}
