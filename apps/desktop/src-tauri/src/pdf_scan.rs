//! Each language owns a single draft. A view can subscribe without starting or stopping work.
use lexdistill_storage::desktop::{cards::Language, textbooks::DocumentImport};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex, MutexGuard};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::sync::watch;
use uuid::Uuid;

const STALE: &str = "识别任务已变化，请刷新。";
const FAILED: &str = "无法完成 PDF 识别，请重试。";

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Read,
    Start {
        first: u32,
        last: u32,
        runtime_id: String,
        model: Option<String>,
        effort: Option<String>,
    },
    Stop {
        id: Uuid,
    },
    Discard {
        id: Uuid,
    },
    Save {
        id: Uuid,
        pages: Vec<String>,
    },
}

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "camelCase")]
enum Phase {
    Picking,
    Rendering,
    Running,
    Stopping,
    Review { pages: Vec<String> },
    Failed { message: String },
    Saving,
    Saved { receipt: serde_json::Value },
}

#[derive(Serialize)]
struct Job {
    id: Uuid,
    first: u32,
    last: u32,
    filename: Option<String>,
    #[serde(flatten)]
    phase: Phase,
    #[serde(skip)]
    stop: watch::Sender<bool>,
}

impl Job {
    fn finished(&self) -> bool {
        matches!(
            self.phase,
            Phase::Review { .. } | Phase::Failed { .. } | Phase::Saved { .. }
        )
    }
    fn cancel(&mut self) -> Result<(), String> {
        if !matches!(self.phase, Phase::Rendering | Phase::Running) {
            return Err(STALE.into());
        }
        self.phase = Phase::Stopping;
        self.stop.send_replace(true);
        Ok(())
    }
}

type Slot = Option<Job>;
#[derive(Clone, Default)]
pub struct Scans(Arc<[Mutex<Slot>; 3]>);

impl Scans {
    fn slot(&self, language: Language) -> MutexGuard<'_, Slot> {
        self.0[match language {
            Language::En => 0,
            Language::Ja => 1,
            Language::Ko => 2,
        }]
        .lock()
        .unwrap()
    }
    pub fn busy(&self) -> bool {
        self.0.iter().any(|s| {
            s.lock()
                .unwrap()
                .as_ref()
                .is_some_and(|job| !job.finished())
        })
    }
    fn update<T>(
        &self,
        lang: Language,
        id: Uuid,
        apply: impl FnOnce(&mut Job) -> Result<T, String>,
    ) -> Result<T, String> {
        apply(
            self.slot(lang)
                .as_mut()
                .filter(|j| j.id == id)
                .ok_or(STALE)?,
        )
    }
    fn begin(&self, lang: Language, first: u32, last: u32) -> Result<Uuid, String> {
        if first == 0 || last > 10000 || last < first || last - first >= 4 {
            return Err("请在第 1 至 10000 页内选择连续 1 至 4 页。".into());
        }
        let mut slot = self.slot(lang);
        if slot.is_some() {
            return Err("请先处理当前识别任务。".into());
        }
        let id = Uuid::new_v4();
        *slot = Some(Job {
            id,
            first,
            last,
            filename: None,
            phase: Phase::Picking,
            stop: watch::channel(false).0,
        });
        Ok(id)
    }
    fn finish(&self, lang: Language, id: Uuid, result: Result<Option<Vec<String>>, String>) {
        let mut slot = self.slot(lang);
        let Some(job) = slot.as_mut().filter(|j| j.id == id) else {
            return;
        };
        if *job.stop.borrow() || matches!(result, Ok(None)) {
            *slot = None;
            return;
        }
        job.phase = match result {
            Ok(Some(pages)) => Phase::Review { pages },
            Err(message) => Phase::Failed { message },
            Ok(None) => unreachable!(),
        }
    }
    async fn recognize(
        &self,
        window: tauri::Window,
        lang: Language,
        id: Uuid,
        model: Option<String>,
        effort: Option<String>,
    ) -> Result<Option<Vec<String>>, String> {
        let Some((filename, bytes)) = crate::curriculum::imports::pick_book(
            window.clone(),
            id.to_string(),
            "选择扫描或图文 PDF",
            "PDF",
            &["pdf"],
            |path, _| DocumentImport::scan_source(path),
        )
        .await?
        else {
            return Ok(None);
        };
        let (first, last) = self.update(lang, id, |j| {
            j.filename = Some(filename.clone());
            Ok((j.first, j.last))
        })?;
        let approved=tauri::async_runtime::spawn_blocking(move||{
            window.dialog().message(format!("将《{filename}》第 {first} 至 {last} 页的完整图像（包括批注和个人信息）发送给 Codex 识别，可能消耗模型额度。请确认有权发送。"))
                .title("确认发送 PDF 页面").parent(&window)
                .buttons(MessageDialogButtons::OkCancelCustom("发送所选页".into(),"取消".into())).blocking_show()
        }).await.map_err(|_|FAILED)?;
        if !approved {
            return Ok(None);
        }
        let stop = self.update(lang, id, |j| {
            j.phase = Phase::Rendering;
            Ok(j.stop.subscribe())
        })?;
        let images =
            lexdistill_runtime::pdf_worker::parse(&bytes, Some((first, last)), stop.clone())
                .await
                .map_err(|e| e.error().to_string())?;
        drop(bytes);
        self.update(lang, id, |j| {
            if *stop.borrow() {
                return Err(STALE.into());
            }
            j.phase = Phase::Running;
            Ok(())
        })?;
        let (cmd, _dir) = crate::tutor::agent_command()?;
        Ok(Some(
            lexdistill_agent::tutor::transcribe(cmd, model, effort, first, images, stop).await?,
        ))
    }
    async fn save(
        &self,
        app: tauri::AppHandle,
        lang: Language,
        id: Uuid,
        pages: Vec<String>,
    ) -> Result<(), String> {
        let (book, previous) = self.update(lang, id, |j| {
            if !matches!(j.phase, Phase::Review { .. }) {
                return Err(STALE.into());
            }
            let book = DocumentImport::reviewed_scan(
                j.filename.as_deref().ok_or(STALE)?,
                id.to_string(),
                j.first,
                j.last,
                pages,
            )
            .map_err(|e| e.to_string())?;
            Ok((book, std::mem::replace(&mut j.phase, Phase::Saving)))
        })?;
        let result = crate::store_task::run(app, "保存识别教材失败。", move |path| {
            lexdistill_runtime::imports::document(path, book)
        })
        .await;
        self.update(lang, id, |j| match result {
            Ok(receipt) => {
                j.phase = Phase::Saved { receipt };
                Ok(())
            }
            Err(e) => {
                j.phase = previous;
                Err(e)
            }
        })
    }
}

#[tauri::command]
pub async fn local_pdf_scan(
    window: tauri::Window,
    language: Language,
    request: Request,
    scans: tauri::State<'_, Scans>,
) -> Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err(STALE.into());
    }
    match request {
        Request::Read => {}
        Request::Start {
            first,
            last,
            runtime_id,
            model,
            effort,
        } => {
            if runtime_id != "codex-native" {
                return Err("扫描识别需要选择 Codex 运行时。".into());
            }
            let id = scans.begin(language, first, last)?;
            let state = scans.inner().clone();
            tauri::async_runtime::spawn(async move {
                let owner = state.clone();
                let result = tauri::async_runtime::spawn(async move {
                    owner.recognize(window, language, id, model, effort).await
                })
                .await
                .unwrap_or_else(|_| Err(FAILED.into()));
                state.finish(language, id, result);
            });
        }
        Request::Stop { id } => scans.update(language, id, Job::cancel)?,
        Request::Discard { id } => {
            let mut slot = scans.slot(language);
            if !slot.as_ref().is_some_and(|j| j.id == id && j.finished()) {
                return Err(STALE.into());
            }
            *slot = None;
        }
        Request::Save { id, pages } => {
            scans
                .save(window.app_handle().clone(), language, id, pages)
                .await?
        }
    }
    Ok(
        serde_json::json!({"userId":lexdistill_runtime::OWNER,"language":language,"job":*scans.slot(language)}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Requires a synthetic market PDF, desktop host and an explicitly approved live Codex request"]
    async fn live_scan_market_pages() {
        let dir = tempfile::tempdir().unwrap();
        let mut cmd =
            std::process::Command::new(std::env::var_os("LEXDISTILL_TEST_NATIVE_HOST").unwrap());
        cmd.arg("--agent-stdio").current_dir(dir.path());
        let pdf = std::fs::read(std::env::var_os("LEXDISTILL_SCAN_FIXTURE").unwrap()).unwrap();
        let images = lexdistill_runtime::scan::render(pdf, 1, 2).unwrap();
        let (_tx, rx) = watch::channel(false);
        let pages = lexdistill_agent::tutor::transcribe(cmd, None, None, 1, images, rx)
            .await
            .unwrap();
        assert_eq!(pages.len(), 2);
        assert!(pages[0].contains("Seven lemons"));
        assert!(pages[1].contains("Market lesson") && pages[1].contains("Eight berries"));
    }
    #[test]
    fn cancel_checks_scope_and_waits_for_worker() {
        let state = Scans::default();
        let lang = Language::En;
        for (a, b) in [(0, 1), (5, 4), (1, 5), (10001, 10001)] {
            assert!(state.begin(lang, a, b).is_err());
        }
        let id = state.begin(lang, 1, 2).unwrap();
        assert!(state.update(lang, id, Job::cancel).is_err());
        let stop = state
            .update(lang, id, |j| {
                j.phase = Phase::Rendering;
                Ok(j.stop.subscribe())
            })
            .unwrap();
        assert!(state.update(Language::Ko, id, Job::cancel).is_err());
        assert!(state.update(lang, Uuid::new_v4(), Job::cancel).is_err());
        assert!(!*stop.borrow());
        state.update(lang, id, Job::cancel).unwrap();
        assert!(*stop.borrow() && state.busy() && state.begin(lang, 1, 2).is_err());
        state.finish(lang, id, Ok(Some(vec!["late".into()])));
        assert!(!state.busy() && state.slot(lang).is_none());
        let next = state.begin(lang, 1, 2).unwrap();
        state.finish(lang, id, Ok(None));
        assert!(state.busy());
        state.finish(lang, next, Ok(None));
        assert!(state.slot(lang).is_none());
        assert!(serde_json::from_value::<Request>(serde_json::json!({"action":"start","runtimeId":"codex-native","first":1,"last":2,"path":"x.pdf"})).is_err());
    }
}
