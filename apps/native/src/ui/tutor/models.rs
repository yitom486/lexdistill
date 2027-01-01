//! Per-language defaults only apply to new chats. A live or reopened session
//! keeps the request settings owned by the agent, including implicit defaults.
use super::*;
mod agents;
mod agents_view;
mod library;
use gpui_kit::{assets::IconName as Symbol, component::ActiveTheme};
use library::Library;
use serde::{Deserialize, Serialize};
use std::{io::Write, path::Path};

#[derive(Default, Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
struct Choice {
    model: Option<String>,
    effort: Option<String>,
}
#[derive(Deserialize)]
struct Model {
    value: String,
    label: String,
    efforts: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Catalog {
    default_model: String,
    models: Vec<Model>,
}
fn valid(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.len() <= 512 && !s.chars().any(char::is_control)
}
impl Catalog {
    fn decode(raw: serde_json::Value) -> Result<Self, &'static str> {
        const BAD: &str = "模型目录不完整，请刷新。";
        let data: Self = serde_json::from_value(raw).map_err(|_| BAD)?;
        let mut seen = std::collections::HashSet::new();
        if !valid(&data.default_model)
            || data.models.is_empty()
            || data.models.iter().any(|m| {
                !valid(&m.value)
                    || !valid(&m.label)
                    || !seen.insert(&m.value)
                    || m.efforts.iter().any(|v| !valid(v))
            })
        {
            return Err(BAD);
        }
        Ok(data)
    }
    fn accepts(&self, choice: &Choice) -> bool {
        match &choice.model {
            None => choice.effort.is_none(),
            Some(id) => self.models.iter().any(|m| {
                &m.value == id && choice.effort.as_ref().is_none_or(|e| m.efforts.contains(e))
            }),
        }
    }
}
#[derive(Default)]
pub(super) struct Settings {
    path: PathBuf,
    library: Library,
    pub(super) settings_scroll: ScrollHandle,
    pub(super) agents: Option<agents::Page>,
    draft: Choice,
    catalog: Option<Catalog>,
    pub(super) editing: bool,
    pub(super) loading: Option<Task<()>>,
    error: Option<&'static str>,
    corrupted: bool,
}
impl Settings {
    pub(super) fn load(dir: &Path, lang: Language) -> Self {
        let suffix = match lang {
            Language::En => "en",
            Language::Ja => "ja",
            Language::Ko => "ko",
        };
        let path = dir.join(format!("tutor-options-{suffix}.json"));
        let mut s = Self {
            path,
            ..Self::default()
        };
        match Library::load(&s.path) {
            Ok(library) => s.library = library,
            Err(_) => s.corrupted = true,
        }
        s
    }
    fn selected(&self) -> &Choice {
        self.library.choice()
    }
    fn persist(&mut self, next: Library) -> Result<(), &'static str> {
        next.write(&self.path)?;
        self.library = next;
        self.editing = false;
        self.agents = None;
        self.corrupted = false;
        self.error = None;
        Ok(())
    }
    fn save(&mut self) -> Result<(), &'static str> {
        if !self
            .catalog
            .as_ref()
            .is_some_and(|c| c.accepts(&self.draft))
        {
            return Err("所选模型或推理强度不可用，请重新选择。");
        }
        let mut next = self.library.clone();
        *next.choice_mut() = self.draft.clone();
        self.persist(next)
    }
}

impl Pane {
    pub(super) fn bound(&self) -> bool {
        self.saved.is_some() || !self.state.turns.is_empty()
    }
    pub(super) fn persona(&self) -> Option<&Persona> {
        if self.bound() {
            self.session_persona.as_ref()
        } else {
            self.models.library.persona()
        }
    }
    pub(super) fn agent_name(&self) -> &str {
        self.persona().map_or("通用导师", |p| &p.name)
    }
    pub(super) fn selection(&self) -> (Option<String>, Option<String>) {
        if self.bound() {
            (
                self.state.requested_model.clone(),
                self.state.requested_effort.clone(),
            )
        } else {
            (
                self.models.selected().model.clone(),
                self.models.selected().effort.clone(),
            )
        }
    }
    pub(super) fn models_block_send(&self) -> bool {
        self.models.editing
            || self.models.agents.is_some()
            || (!self.bound()
                && (self.models.corrupted
                    || self
                        .models
                        .catalog
                        .as_ref()
                        .is_some_and(|c| !c.accepts(self.models.selected()))))
    }
    fn discover(&mut self, cx: &mut Context<Self>) {
        if self.models.loading.is_some() || self.bound() || self.task.is_some() {
            return;
        }
        self.models.error = None;
        let job = cx.background_spawn(async {
            let (command, _dir) = lexdistill_runtime::tutor::agent_command()?;
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|_| "无法启动模型查询。")?;
            Catalog::decode(rt.block_on(lexdistill_agent::tutor::model_catalog(command))?)
        });
        self.models.loading = Some(cx.spawn(async move |this, cx| {
            let result = job.await;
            let _ = this.update(cx, |p, cx| {
                p.models.loading = None;
                match result {
                    Ok(c) => p.models.catalog = Some(c),
                    Err(e) => p.models.error = Some(e),
                }
                cx.notify();
            });
        }));
        cx.notify();
    }
}
mod picker;
#[cfg(all(test, feature = "ui-tests"))]
mod tests;
