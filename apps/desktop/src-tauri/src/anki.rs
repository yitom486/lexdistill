//! AnkiConnect v6. The webview never supplies a database path or a push destination.
use crate::{
    gateway_db_path,
    local_review::{catalog, now, OWNER},
};
use lexdistill_storage::desktop::card_formats::{
    anki::{Settings, DEFAULT_ENDPOINT},
    FormatError,
};
use reqwest::{redirect::Policy, Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use tauri::AppHandle;

const UNREACHABLE: &str = "连不上本机 Anki，请确认 Anki 已打开并安装了 AnkiConnect 插件。";
const BAD_URL: &str = "AnkiConnect 只允许不含登录信息的本机 HTTP 或 HTTPS 地址。";

fn endpoint(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(DEFAULT_ENDPOINT.into());
    }
    let url = Url::parse(raw).map_err(|_| BAD_URL)?;
    if raw.len() > 2048
        || !matches!(url.scheme(), "http" | "https")
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(BAD_URL.into());
    }
    Ok(url
        .as_str()
        .strip_suffix('/')
        .unwrap_or(url.as_str())
        .into())
}

fn read_settings(path: &Path) -> Result<Settings, String> {
    let mut settings = catalog()?
        .anki_settings(path)
        .map_err(|_| "无法读取 Anki 设置，请检查学习库。")?;
    settings.endpoint = endpoint(&settings.endpoint)?;
    Ok(settings)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    enabled: Option<bool>,
    endpoint: Option<String>,
}

fn save_settings(path: &Path, patch: Patch) -> Result<Settings, String> {
    if patch.enabled.is_none() && patch.endpoint.is_none() {
        return Err("缺少 Anki 设置。".into());
    }
    catalog()?
        .update_anki_settings(path, now()?, |s| {
            s.enabled = patch.enabled.unwrap_or(s.enabled);
            s.endpoint = endpoint(patch.endpoint.as_deref().unwrap_or(&s.endpoint))
                .map_err(FormatError::Invalid)?;
            Ok(())
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn local_save_anki_settings(app: AppHandle, patch: Patch) -> Result<Settings, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || save_settings(&path, patch))
        .await
        .map_err(|_| "Anki 设置保存任务异常结束。")?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(flatten)]
    settings: Settings,
    connected: bool,
    anki_version: Option<u64>,
}

#[tauri::command]
pub async fn local_anki_status(app: AppHandle) -> Result<Status, String> {
    let path = gateway_db_path(&app)?;
    let settings = tauri::async_runtime::spawn_blocking(move || read_settings(&path))
        .await
        .map_err(|_| "Anki 设置读取任务异常结束。")??;
    status(settings).await
}

async fn status(settings: Settings) -> Result<Status, String> {
    let anki_version = if settings.enabled {
        Connect::new(&settings.endpoint)?.version().await.ok()
    } else {
        None
    };
    Ok(Status {
        settings,
        connected: anki_version.is_some(),
        anki_version,
    })
}

struct Connect {
    client: Client,
    url: String,
}

impl Connect {
    fn new(raw: &str) -> Result<Self, String> {
        let url = endpoint(raw)?;
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .resolve("localhost", std::net::SocketAddr::from(([127, 0, 0, 1], 0)))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| UNREACHABLE)?;
        Ok(Self { client, url })
    }

    async fn invoke(&self, action: &str, params: Value) -> Result<Value, String> {
        let body = json!({"version":6,"action":action,"params":params});
        let envelope = post(self.client.post(&self.url), body, 2 * 1024 * 1024)
            .await
            .map_err(|_| UNREACHABLE)?;
        match envelope.get("error") {
            Some(Value::Null) => envelope
                .get("result")
                .cloned()
                .ok_or_else(|| UNREACHABLE.into()),
            Some(Value::String(message)) if message.to_ascii_lowercase().contains("duplicate") => {
                Err("Anki 里已有相同笔记，已跳过重复推送。".into())
            }
            Some(Value::String(_)) => Err(format!(
                "Anki 操作失败（{action}），请检查插件权限和模板字段。"
            )),
            _ => Err(UNREACHABLE.into()),
        }
    }

    async fn version(&self) -> Result<u64, String> {
        self.invoke("version", json!({}))
            .await?
            .as_u64()
            .filter(|v| *v >= 6 && *v <= u32::MAX as u64)
            .ok_or_else(|| UNREACHABLE.into())
    }
}

async fn post(request: reqwest::RequestBuilder, body: Value, limit: usize) -> Result<Value, ()> {
    let mut response = request
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|_| ())?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > limit as u64)
    {
        return Err(());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        if bytes.len() + chunk.len() > limit {
            return Err(());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| ())
}

mod audio;
pub mod push;

#[cfg(test)]
mod tests;
