//! Local OpenAI-compatible synthesis. The host controls cancellation and IPC.
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use std::time::Duration;

const ADDRESS: &str = "请填写本机语音地址，例如 http://127.0.0.1:8000/v1。";
const BAD: &str = "本机语音服务未返回有效的 WAV 音频。";
const LARGE: &str = "音频过长，请缩短朗读内容。";
const MAX: usize = 12 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Speech {
    endpoint: String,
    text: String,
    voice: String,
    model: String,
    speed: f64,
    key: Option<String>,
}

pub struct Audio {
    pub sample_rate: u32,
    pub bytes: Vec<u8>,
}

impl Speech {
    pub(super) fn url(&self) -> Result<Url, &'static str> {
        let raw = self.endpoint.trim().trim_end_matches('/');
        if raw.len() > 256
            || raw.contains(['@', '\\', '?', '#', '%'])
            || raw.contains("..")
            || raw.chars().any(char::is_whitespace)
        {
            return Err(ADDRESS);
        }
        let mut url = Url::parse(raw).map_err(|_| ADDRESS)?;
        if url.scheme() != "http"
            || !matches!(url.path(), "/" | "/v1")
            || url.port().is_none_or(|p| p == 0)
            || !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
        {
            return Err(ADDRESS);
        }
        if url.host_str() == Some("localhost") {
            url.set_host(Some("127.0.0.1")).map_err(|_| ADDRESS)?;
        }
        url.set_path("/v1/audio/speech");
        Ok(url)
    }
    pub fn validate(&self) -> Result<(), &'static str> {
        self.checked_url().map(drop)
    }

    fn checked_url(&self) -> Result<Url, &'static str> {
        let url = self.url()?;
        if self.text.trim().is_empty()
            || self.text.encode_utf16().count() > 20000
            || !(0.25..=4.0).contains(&self.speed)
            || [&self.model, &self.voice]
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 256 || s.chars().any(char::is_control))
        {
            return Err("请检查朗读内容、语速、模型和音色。");
        }
        if self
            .key
            .as_ref()
            .is_some_and(|key| key.len() > 4096 || key.chars().any(char::is_control))
        {
            return Err("语音服务密钥格式无效。");
        }
        Ok(url)
    }
}

pub async fn synthesize(input: Speech) -> Result<Audio, &'static str> {
    let url = input.checked_url()?;
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|_| "无法初始化本机语音连接。")?;
    let body = serde_json::json!({"input":input.text,"model":input.model,"voice":input.voice,"speed":input.speed,"response_format":"wav"});
    let mut request = client
        .post(url)
        .header("Content-Type", "application/json")
        .body(body.to_string());
    if let Some(key) = input.key.filter(|s| !s.is_empty()) {
        request = request.bearer_auth(key);
    }
    let mut response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "本机语音服务响应超时。"
        } else {
            "无法连接本机语音服务，请检查端口和运行状态。"
        }
    })?;
    match response.status().as_u16() {
        200 => (),
        401 | 403 => return Err("本机语音服务拒绝访问，请检查密钥。"),
        429 => return Err("本机语音服务已限流（429）。"),
        _ => return Err("语音请求失败，请检查服务地址、模型和音色。"),
    }
    if response
        .content_length()
        .is_some_and(|size| size > MAX as u64)
    {
        return Err(LARGE);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| BAD)? {
        if bytes.len() + chunk.len() > MAX {
            return Err(LARGE);
        }
        bytes.extend_from_slice(&chunk);
    }
    validate(bytes)
}

fn validate(bytes: Vec<u8>) -> Result<Audio, &'static str> {
    if bytes.len() < 44
        || u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize != bytes.len() - 8
    {
        return Err(BAD);
    }
    let mut wav = hound::WavReader::new(std::io::Cursor::new(bytes.as_slice())).map_err(|_| BAD)?;
    let spec = wav.spec();
    if !matches!(spec.channels, 1 | 2)
        || !(8000..=96000).contains(&spec.sample_rate)
        || spec.sample_format != hound::SampleFormat::Int
        || spec.bits_per_sample != 16
        || wav.duration() == 0
        || wav.duration() > spec.sample_rate * 180
    {
        return Err(BAD);
    }
    wav.seek(wav.duration() - 1).map_err(|_| BAD)?;
    for _ in 0..spec.channels {
        wav.samples::<i16>().next().ok_or(BAD)?.map_err(|_| BAD)?;
    }
    Ok(Audio {
        bytes,
        sample_rate: spec.sample_rate,
    })
}
