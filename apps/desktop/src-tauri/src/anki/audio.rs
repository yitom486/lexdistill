//! Only the host-managed speech service receives TTS credentials.
use super::post;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Client;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Tts {
    provider: String,
    local_base_url: Option<String>,
    local_api_key: Option<String>,
    api_key: Option<String>,
    region: Option<String>,
    voice: Option<String>,
    model: Option<String>,
    gender: Option<String>,
}

pub(super) struct Audio {
    pub name: String,
    pub data: Option<String>,
    pub warning: Option<String>,
}

const FAILURE: &str = "语音合成失败，未推送卡片，请检查语音服务及凭证。";
const MAX: usize = 8 * 1024 * 1024;
pub(super) async fn synthesize(
    client: &Client,
    port: u16,
    tts: Tts,
    text: &str,
    language: &str,
    id: &str,
) -> Result<Audio, String> {
    let mut credentials = json!({});
    if let Some(key) = tts.api_key {
        match tts.provider.as_str() {
            "gemini" => credentials["geminiApiKey"] = json!(key),
            "azure" => credentials["azureKey"] = json!(key),
            _ => {}
        }
    }
    for (name, value) in [
        ("azureRegion", tts.region),
        ("localBaseUrl", tts.local_base_url),
        ("localApiKey", tts.local_api_key),
    ] {
        if let Some(v) = value {
            credentials[name] = json!(v);
        }
    }
    let mut body = json!({"preferredService":tts.provider,"text":text,"language":language,"credentials":credentials,"voicePreference":{}});
    if let Some(voice) = tts.voice {
        body["voicePreference"]["voiceId"] = json!(voice);
    }
    if let Some(gender) = tts.gender {
        body["voicePreference"]["gender"] = json!(gender.to_lowercase());
    }
    if let Some(model) = tts.model {
        body["model"] = json!(model);
    }
    let url = format!("http://127.0.0.1:{port}/api/tts-studio/tts/unified");
    let result = post(
        client.post(&url).timeout(Duration::from_secs(125)),
        body,
        MAX * 2,
    )
    .await
    .map_err(|_| FAILURE)?;
    if result["ok"] != true {
        return Err(FAILURE.into());
    }
    let encoded = result["audioBase64"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(FAILURE)?;
    let bytes = STANDARD.decode(encoded).map_err(|_| FAILURE)?;
    let size = bytes.len();
    let mime = result["mimeType"]
        .as_str()
        .filter(|s| s.starts_with("audio/"))
        .ok_or(FAILURE)?
        .to_ascii_lowercase();
    let ext = if mime.contains("wav") {
        "wav"
    } else if mime.contains("ogg") {
        "ogg"
    } else if mime.contains("webm") {
        "webm"
    } else if mime.contains("mp4") || mime.contains("m4a") {
        "m4a"
    } else {
        "mp3"
    };
    let key: String = id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .take(24)
        .collect();
    // Identifiers can share the same prefix. Retrying the same audio must reuse its name.
    let digest = Sha256::digest(bytes);
    let name = format!(
        "ss-{}-{digest:x}.{ext}",
        if key.is_empty() { "audio" } else { &key }
    );
    let warning = result["usedFallback"]
        .as_bool()
        .ok_or(FAILURE)?
        .then(|| "首选语音服务失败，已使用本地 TTS。".into());
    Ok(Audio {
        name,
        data: (size <= MAX).then(|| encoded.to_owned()),
        warning,
    })
}
