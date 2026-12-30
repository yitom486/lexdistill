use super::audio::{Tts, synthesize};
use super::{Connect, OWNER, UNREACHABLE, read_settings};
use crate::catalog;
use lexdistill_storage::desktop::card_formats::anki::Note;
use lexdistill_storage::desktop::cards::Language;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Push {
    card_id: String,
    format_id: Option<String>,
    deck_name: Option<String>,
    tts: Option<Tts>,
    #[serde(skip)]
    expected: Option<Box<Confirmation>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub note_id: u64,
    card_id: String,
    deck_name: String,
    model_name: String,
    format_id: String,
    pub(super) audio_stored: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) audio_skipped_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) tts_warning: Option<String>,
}

const BAD_REPLY: &str = "Anki 返回的数据不完整，请检查插件版本。";
impl Connect {
    async fn names(&self, action: &str) -> Result<Vec<String>, String> {
        serde_json::from_value(self.invoke(action, json!({})).await?).map_err(|_| BAD_REPLY.into())
    }
    async fn prepare(&self, note: &Note, fields: &[&str]) -> Result<(), String> {
        self.version().await?;
        if !self.names("deckNames").await?.contains(&note.deck_name) {
            self.invoke("createDeck", json!({"deck":note.deck_name}))
                .await?
                .as_u64()
                .filter(|n| *n > 0)
                .ok_or(BAD_REPLY)?;
        }
        if self.names("modelNames").await?.contains(&note.model_name) {
            let actual = self
                .invoke("modelFieldNames", json!({"modelName":note.model_name}))
                .await?;
            if actual != json!(fields) {
                return Err("Anki 同名笔记类型的字段或顺序与模板不符，请核对后再推送。".into());
            }
        } else {
            let (front, back, css) = note.template();
            let result=self.invoke("createModel",json!({
                "modelName":note.model_name,"inOrderFields":fields,"css":css,"isCloze":false,
                "cardTemplates":[{"Name":"Card 1","Front":front,"Back":back}]
            })).await?;
            if !result.is_object() {
                return Err(BAD_REPLY.into());
            }
        }
        Ok(())
    }
}

/// The native host shows this exact destination and ordered note before sending.
/// Re-read both in the same task that prepares the request. A stale screen
/// must never send new content or contact a newly configured endpoint.
#[derive(Clone, PartialEq, Eq)]
pub struct Confirmation {
    card_id: String,
    language: Language,
    pub endpoint: String,
    pub deck: String,
    pub model: String,
    format_id: String,
    templates: [String; 3],
    pub fields: Vec<(String, String)>,
    pub tags: Vec<String>,
}

impl Confirmation {
    fn snapshot(card_id: &str, endpoint: &str, note: &Note) -> Result<Self, String> {
        let (front, back, css) = note.template();
        Ok(Self {
            card_id: card_id.to_owned(),
            language: serde_json::from_value(json!(note.language)).map_err(|_| "卡片语种无效。")?,
            endpoint: endpoint.to_owned(),
            deck: note.deck_name.clone(),
            model: note.model_name.clone(),
            format_id: note.format_id.clone(),
            templates: [front.into(), back.into(), css.into()],
            fields: note
                .fields(None)
                .map_err(|e| e.to_string())?
                .into_iter()
                .collect(),
            tags: note.tags.clone(),
        })
    }
    pub fn preview(
        path: &Path,
        language: Language,
        card_id: &str,
        format_id: &str,
    ) -> Result<Self, String> {
        let settings = read_settings(path)?;
        if !settings.enabled {
            return Err("请先在 AnkiConnect 设置中启用推送。".into());
        }
        let note = catalog()?
            .anki_note(path, OWNER, card_id, format_id)
            .map_err(|e| e.to_string())?;
        let data = Self::snapshot(card_id, &settings.endpoint, &note)?;
        if data.language != language {
            return Err("请在卡片所属语种中推送。".into());
        }
        Ok(data)
    }
    pub async fn send(&self, path: PathBuf, language: Language) -> Result<Receipt, String> {
        if self.language != language {
            return Err("推送语种已变化，请重新预览。".into());
        }
        let request = Push {
            card_id: self.card_id.clone(),
            format_id: Some(self.format_id.clone()),
            deck_name: None,
            tts: None,
            expected: Some(Box::new(self.clone())),
        };
        send(path, request).await
    }
}

pub async fn send(path: PathBuf, request: Push) -> Result<Receipt, String> {
    push(path, request, None).await
}

pub(super) async fn push(
    path: PathBuf,
    request: Push,
    port: Option<u16>,
) -> Result<Receipt, String> {
    let (settings, note, card_id, tts) = tokio::task::spawn_blocking(move || {
        let settings = read_settings(&path)?;
        if !settings.enabled {
            return Err("Anki 推送未启用，请先打开推送开关。".to_string());
        }
        if request.tts.is_some() && port.is_none() {
            return Err("发音合成需要本地语音服务，未推送卡片。".into());
        }
        let mut note = catalog()?
            .anki_note(
                &path,
                OWNER,
                &request.card_id,
                request.format_id.as_deref().unwrap_or("study-basic"),
            )
            .map_err(|e| e.to_string())?;
        if let Some(deck) = request.deck_name {
            if deck.trim().is_empty()
                || deck.chars().any(char::is_control)
                || deck.encode_utf16().count() > 256
            {
                return Err("Anki 牌组名称无效。".into());
            }
            note.deck_name = deck;
        }
        if let Some(expected) = request.expected
            && *expected != Confirmation::snapshot(&request.card_id, &settings.endpoint, &note)?
        {
            return Err("设置、模板或卡片已变化，请重新预览。".into());
        }
        Ok((settings, note, request.card_id, request.tts))
    })
    .await
    .map_err(|_| "读取 Anki 卡片任务异常结束。")??;
    let fields = note.fields(None).map_err(|e| e.to_string())?;
    if tts.is_some() {
        note.fields(Some("[sound:check.mp3]"))
            .map_err(|e| e.to_string())?;
    }
    let client = Connect::new(&settings.endpoint)?;
    let keys: Vec<_> = fields.keys().map(String::as_str).collect();
    client.prepare(&note, &keys).await?;
    let mut payload = json!({"deckName":note.deck_name,"modelName":note.model_name,"fields":fields,
        "tags":note.tags,"options":{"allowDuplicate":false,"duplicateScope":"deck"}});
    let mut skipped = Some("未请求语音合成，已推送无音频卡片。".to_string());
    let mut warning = None;
    if let (Some(tts), Some(port)) = (tts, port) {
        let check = client
            .invoke("canAddNotes", json!({"notes":[payload]}))
            .await?;
        if check == json!([false]) {
            return Err("Anki 未接受此笔记，请检查重复内容和模板首字段。".into());
        }
        if check != json!([true]) {
            return Err(BAD_REPLY.into());
        }
        let audio = synthesize(
            &client.client,
            port,
            tts,
            note.speech(),
            &note.language,
            &card_id,
        )
        .await?;
        warning = audio.warning;
        if let Some(data) = audio.data {
            let sound = format!("[sound:{}]", audio.name);
            let with_audio = note.fields(Some(&sound)).map_err(|e| e.to_string())?;
            let stored = client
                .invoke("storeMediaFile", json!({"filename":audio.name,"data":data}))
                .await;
            if stored.as_ref().ok().and_then(Value::as_str) == Some(audio.name.as_str()) {
                payload["fields"] = json!(with_audio);
                skipped = None;
            } else {
                skipped = Some("Anki 媒体入库失败，已推送无音频卡片。".into());
            }
        } else {
            skipped = Some("合成音频超过 8 MiB，已推送无音频卡片。".into());
        }
    }
    let uncertain = "未能确认 Anki 是否已写入，请先在 Anki 中检查这张笔记。";
    let note_id = client
        .invoke("addNote", json!({"note":payload}))
        .await
        .map_err(|e| {
            if e == UNREACHABLE {
                uncertain.to_string()
            } else {
                e
            }
        })?
        .as_u64()
        .filter(|id| (1..=9_007_199_254_740_991).contains(id))
        .ok_or(uncertain)?;
    Ok(Receipt {
        card_id,
        note_id,
        deck_name: note.deck_name,
        model_name: note.model_name,
        format_id: note.format_id,
        audio_stored: skipped.is_none(),
        audio_skipped_reason: skipped,
        tts_warning: warning,
    })
}
