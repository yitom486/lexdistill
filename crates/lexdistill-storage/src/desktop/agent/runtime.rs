//! The SDK owns credentials and probes. Only public fields cross this boundary.
use super::*;
use serde::Serialize;
use std::collections::HashSet;
use url::Url;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Runtime {
    Dispatch(super::dispatch::Request),
    Catalog {
        entries: Vec<Entry>,
        provider: Provider,
    },
    Options {
        runtime_id: String,
        model: Option<String>,
        models: Vec<Model>,
        efforts: Vec<String>,
        audio_prompt_support: String,
        failed: bool,
    },
    Quota {
        runtime_id: String,
        quota: Option<Box<Quota>>,
    },
    Provider {
        intent: Intent,
        provider: Provider,
    },
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Intent {
    Read,
    Save,
    Clear,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Entry {
    id: String,
    label: String,
    hint: String,
    configured: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    support_tier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verified_versions: Option<Vec<String>>,
    capabilities: Capabilities,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Capabilities {
    supports_history: bool,
    supports_session_tools: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Model {
    value: String,
    label: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Provider {
    configured: bool,
    has_api_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wire_api: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Quota {
    runtime_id: String,
    updated_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    primary_window: Option<Window>,
    #[serde(skip_serializing_if = "Option::is_none")]
    secondary_window: Option<Window>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credits: Option<Credits>,
}
#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum Amount {
    Text(String),
    Number(serde_json::Number),
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Credits {
    #[serde(skip_serializing_if = "Option::is_none")]
    balance: Option<Amount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    currency: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unlimited: Option<bool>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Window {
    label: String,
    percent_left: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    used_percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    used: Option<Amount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<Amount>,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_duration_mins: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    resets_at: Option<Amount>,
}
fn check(ok: bool) -> Result<(), Error> {
    if ok { Ok(()) } else { Err(Error::Invalid) }
}
pub(super) fn label(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && !s.chars().any(char::is_control) && s.encode_utf16().count() <= max
}
impl Provider {
    fn validate(mut self, intent: &Intent) -> Result<Self, Error> {
        if !self.configured {
            check(
                !matches!(intent, Intent::Save)
                    && !self.has_api_key
                    && self.base_url.is_none()
                    && self.model.is_none()
                    && self.wire_api.is_none()
                    && self.name.is_none(),
            )?;
            return Ok(self);
        }
        check(
            !matches!(intent, Intent::Clear)
                && self.has_api_key
                && (self.wire_api.as_deref() == Some("responses")
                    || (matches!(intent, Intent::Read)
                        && self.wire_api.as_deref() == Some("chat"))),
        )?;
        let addr = self.base_url.as_mut().ok_or(Error::Invalid)?;
        let model = self.model.as_mut().ok_or(Error::Invalid)?;
        check(label(addr, 2048) && label(model, 512))?;
        *addr = addr.trim().to_string();
        *model = model.trim().to_string();
        let url = Url::parse(addr).map_err(|_| Error::Invalid)?;
        check(
            matches!(url.scheme(), "http" | "https")
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
                && !addr.contains(['\\', '"', ' ']),
        )?;
        if let Some(s) = self.name.take().filter(|v| !v.trim().is_empty()) {
            check(label(&s, 40))?;
            self.name = Some(s.trim().to_string());
        }
        Ok(self)
    }
}

impl Runtime {
    pub(super) fn resolve(self) -> Result<Value, Error> {
        Ok(match self {
            Self::Dispatch(request) => request.resolve()?,
            Self::Catalog { entries, provider } => {
                let mut ids = HashSet::new();
                check(
                    !entries.is_empty()
                        && entries.len() <= 256
                        && entries.iter().all(|e| {
                            e.id != "custom"
                                && label(&e.id, 128)
                                && label(&e.label, 256)
                                && ids.insert(&e.id)
                        }),
                )?;
                let custom = provider.validate(&Intent::Read)?;
                let ready = custom.configured && custom.wire_api.as_deref() == Some("responses");
                let hint = if ready {
                    format!(
                        "{} · {}",
                        custom.name.as_deref().unwrap_or("已配置"),
                        custom.model.as_deref().unwrap_or("")
                    )
                } else if custom.configured {
                    "原生运行时需要 Responses API。请确认自定义端点支持该协议后重新保存。".into()
                } else {
                    "自备兼容端点（OpenAI 兼容）".into()
                };
                let mut rows = entries;
                rows.push(Entry {
                    id: "custom".into(),
                    label: "自定义 API".into(),
                    hint,
                    configured: Some(ready),
                    support_tier: None,
                    verified_versions: None,
                    capabilities: Capabilities {
                        supports_history: true,
                        supports_session_tools: false,
                    },
                });
                json!({"kind":"catalog","runtimes":rows})
            }
            Self::Options {
                runtime_id,
                model,
                mut models,
                mut efforts,
                audio_prompt_support,
                failed,
            } => {
                check(
                    label(&runtime_id, 128)
                        && model.as_deref().is_none_or(|s| label(s, 512))
                        && models.len() <= 4096
                        && efforts.len() <= 256,
                )?;
                check(matches!(
                    audio_prompt_support.as_str(),
                    "unknown" | "supported" | "unsupported" | "transport-unavailable"
                ))?;
                let mut seen = HashSet::new();
                for m in &models {
                    check(label(&m.value, 512) && label(&m.label, 1024))?;
                }
                models.retain(|m| seen.insert(m.value.clone()));
                seen.clear();
                check(efforts.iter().all(|v| label(v, 128)))?;
                efforts.retain(|e| seen.insert(e.clone()));
                let unmatched = model
                    .as_ref()
                    .is_some_and(|id| !models.is_empty() && !models.iter().any(|m| &m.value == id));
                if failed || unmatched {
                    efforts.clear();
                }
                let mut options = json!({"models":models,"efforts":efforts,"audioPromptSupport":audio_prompt_support});
                if unmatched {
                    options["error"] = json!("所选模型在当前运行时不可用，请重新选择。");
                } else if failed {
                    options["error"] =
                        json!("无法确认模型与思考深度，请检查运行时配置和登录状态。");
                }
                json!({"kind":"options","runtimeId":runtime_id,"model":model,"options":options})
            }
            Self::Quota { runtime_id, quota } => {
                check(label(&runtime_id, 128))?;
                if let Some(q) = quota.as_ref() {
                    check(
                        q.runtime_id == runtime_id
                            && q.updated_at <= 9_007_199_254_740_991
                            && matches!(
                                q.status.as_deref(),
                                None | Some(
                                    "ok" | "warning"
                                        | "exhausted"
                                        | "banned"
                                        | "unauthorized"
                                        | "unavailable"
                                        | "unknown"
                                )
                            ),
                    )?;
                    for w in [&q.primary_window, &q.secondary_window]
                        .into_iter()
                        .flatten()
                    {
                        check(
                            label(&w.label, 256)
                                && (0.0..=100.0).contains(&w.percent_left)
                                && w.used_percent.is_none_or(|p| (0.0..=100.0).contains(&p))
                                && w.window_duration_mins.is_none_or(|v| v >= 0.0),
                        )?;
                    }
                }
                json!({"kind":"quota","runtimeId":runtime_id,"quota":quota})
            }
            Self::Provider { intent, provider } => {
                json!({"kind":"provider","intent":intent,"provider":provider.validate(&intent)?})
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_secrets_and_untrusted_observations() {
        let run = |data| {
            serde_json::from_value::<Runtime>(data)
                .ok()
                .and_then(|x| x.resolve().ok())
        };
        let mut req = json!({"kind":"provider","intent":"read","provider":{"configured":true,"hasApiKey":true,"baseUrl":"https://example.invalid","model":"base","wireApi":"chat"}});
        assert!(run(req.clone()).is_some());
        req["intent"] = json!("save");
        assert!(run(req.clone()).is_none());
        req["provider"]["wireApi"] = json!("responses");
        assert!(run(req.clone()).is_some());
        req["provider"]["apiKey"] = json!("NO");
        assert!(run(req).is_none());
        let mut quota = json!({"kind":"quota","runtimeId":"x","quota":{"runtimeId":"x","updatedAt":1,"primaryWindow":{"label":"5h","percentLeft":0}}});
        assert!(run(quota.clone()).is_some());
        quota["quota"]["primaryWindow"]["percentLeft"] = json!(101);
        assert!(run(quota).is_none());
    }
}
