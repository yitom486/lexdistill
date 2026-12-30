use lexdistill_runtime::tts::local::{synthesize, Speech};
use std::{collections::HashMap, sync::Mutex};
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Requests(Mutex<HashMap<Uuid, watch::Sender<bool>>>);

struct Active<'a>(&'a Requests, Uuid);
impl Drop for Active<'_> {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.0 .0.lock() {
            jobs.remove(&self.1);
        }
    }
}
impl Requests {
    fn start(&self, id: Uuid) -> Result<(Active<'_>, watch::Receiver<bool>), &'static str> {
        let mut jobs = self.0.lock().map_err(|_| "无法启动语音请求。")?;
        if jobs.len() >= 2 || jobs.contains_key(&id) {
            return Err("已有语音任务在进行。");
        }
        let (tx, rx) = watch::channel(false);
        jobs.insert(id, tx);
        Ok((Active(self, id), rx))
    }
    fn cancel(&self, id: Uuid) {
        if let Ok(jobs) = self.0.lock() {
            if let Some(tx) = jobs.get(&id) {
                tx.send_replace(true);
            }
        }
    }
}

#[tauri::command]
pub(super) fn local_stop_speech(jobs: tauri::State<'_, Requests>, request_id: Uuid) {
    jobs.cancel(request_id);
}

#[tauri::command]
pub(super) async fn local_synthesize_speech(
    window: tauri::Window,
    jobs: tauri::State<'_, Requests>,
    request_id: Uuid,
    request: Speech,
) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("此窗口不能请求朗读。".into());
    }
    let (_active, mut cancel) = jobs.start(request_id)?;
    tokio::select! {
        biased;
        _=cancel.changed()=>Err("朗读已取消。".into()),
        result=synthesize(request)=>Ok(tauri::ipc::Response::new(result?.bytes))
    }
}

#[test]
fn stop_only_affects_its_active_request() {
    let jobs = Requests::default();
    let id = Uuid::new_v4();
    let (guard, rx) = jobs.start(id).unwrap();
    assert!(jobs.start(id).is_err());
    let (_other, other) = jobs.start(Uuid::new_v4()).unwrap();
    jobs.cancel(id);
    assert!(*rx.borrow() && !*other.borrow());
    drop(guard);
    assert!(jobs.start(id).is_ok());
}

#[tauri::command]
pub(super) fn local_tts_defaults() -> Result<lexdistill_runtime::tts::TtsDefaults, &'static str> {
    lexdistill_runtime::tts::defaults()
}

#[test]
fn embedded_defaults_cover_supported_tracks() {
    let data = serde_json::to_value(local_tts_defaults().unwrap()).unwrap();
    assert!(!data["providers"].as_array().unwrap().is_empty());
    for lang in ["en", "ja", "ko"] {
        assert!(!data["previewTexts"][lang]
            .as_str()
            .unwrap()
            .trim()
            .is_empty());
    }
}
