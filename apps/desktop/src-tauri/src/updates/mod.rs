mod cache;

use crate::GatewaySidecar;
use cache::{package, Delta, LIMIT};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{
    async_runtime::{spawn_blocking, Mutex},
    AppHandle, Manager, State,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Updates {
    offer: Mutex<Option<Offer>>,
    on_close: AtomicBool,
    installing: AtomicBool,
}

#[derive(Clone, Default, Deserialize)]
struct Artifact {
    size: Option<usize>,
    sha256: Option<String>,
    delta: Option<Delta>,
}

#[derive(Clone)]
struct Offer {
    update: Update,
    dir: PathBuf,
    artifact: Artifact,
    ready: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    version: String,
    notes: String,
    kind: &'static str,
    bytes: Option<usize>,
    full_bytes: Option<usize>,
}

fn release_url(url: &str, version: &str) -> bool {
    url.strip_prefix(&format!(
        "https://github.com/yitom486/lexdistill/releases/download/v{version}/"
    ))
    .is_some_and(|name| !name.is_empty() && !name.contains(['/', '?', '#']))
}

async fn download(url: &str, expected: Option<usize>) -> Result<Vec<u8>, String> {
    let limit = expected.unwrap_or(LIMIT);
    if limit == 0 || limit > LIMIT {
        return Err("更新包大小无效".into());
    }
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(300))
        .connect_timeout(Duration::from_secs(15))
        .user_agent("LexDistill-Updater")
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .send()
        .await
        .map_err(|_| "连接更新服务器失败")?;
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n > limit as u64)
    {
        return Err(format!(
            "更新下载异常，HTTP {}，请检查网络和包大小",
            response.status()
        ));
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "更新下载中断")? {
        if chunk.len() > limit - data.len() {
            return Err("更新包超过大小限制".into());
        }
        data.extend_from_slice(&chunk);
    }
    if data.is_empty() || expected.is_some_and(|n| n != data.len()) {
        return Err("更新包不完整".into());
    }
    Ok(data)
}

impl Offer {
    fn new(update: Update, dir: PathBuf) -> Result<Self, String> {
        let url = update.download_url.as_str();
        if !release_url(url, &update.version) {
            return Err("更新来源或版本不匹配".into());
        }
        let entry = update.raw_json["platforms"]
            .as_object()
            .and_then(|map| map.values().find(|item| item["url"] == url))
            .ok_or("更新清单缺少对应的安装包")?;
        let mut artifact: Artifact =
            serde_json::from_value(entry.clone()).map_err(|_| "更新清单格式错误")?;
        if artifact.size.is_some_and(|n| n == 0 || n > LIMIT) {
            return Err("更新包大小无效".into());
        }
        let target = package(&dir, &update.version);
        let ready = match cache::read(&target)? {
            Some(data) if update.verify(&data).is_ok() => true,
            Some(_) => {
                // Only remove a rejected candidate, never the running version's base.
                std::fs::remove_file(&target).map_err(|e| e.to_string())?;
                return Err("已丢弃签名无效的缓存，请重新检查更新".into());
            }
            None => false,
        };
        if !ready {
            if let Some(delta) = &artifact.delta {
                let size = artifact.size.ok_or("缺少目标包大小")?;
                if artifact.sha256.is_none() {
                    return Err("缺少目标包摘要".into());
                }
                let base = package(&dir, &update.current_version);
                if delta.from != update.current_version
                    || !cache::read(&base)?
                        .is_some_and(|b| delta.applies(&update.current_version, size, &b))
                {
                    artifact.delta = None;
                }
            }
        }
        Ok(Self {
            update,
            dir,
            artifact,
            ready,
        })
    }

    fn plan(&self) -> Plan {
        let (kind, bytes) = match (self.ready, &self.artifact.delta) {
            (true, _) => ("cached", Some(0)),
            (false, Some(delta)) => ("delta", Some(delta.size)),
            (false, None) => ("full", self.artifact.size),
        };
        Plan {
            version: self.update.version.clone(),
            notes: self.update.body.clone().unwrap_or_default(),
            kind,
            bytes,
            full_bytes: self.artifact.size,
        }
    }

    async fn prepare(&mut self, full: bool) -> Result<(), String> {
        if self.ready {
            return Ok(());
        }
        let delta = self.artifact.delta.clone().filter(|_| !full);
        let url = self.update.download_url.as_str();
        let bytes = match &delta {
            Some(d) => download(&format!("{url}.from-{}.zst", d.from), Some(d.size)).await?,
            None => download(url, self.artifact.size).await?,
        };
        let offer = self.clone();
        spawn_blocking(move || {
            let current = package(&offer.dir, &offer.update.current_version);
            let target = package(&offer.dir, &offer.update.version);
            let data = if let Some(d) = delta {
                let base = cache::read(&current)?.ok_or("基础包已丢失")?;
                d.restore(
                    &base,
                    &bytes,
                    offer.artifact.size.ok_or("缺少目标大小")?,
                    offer.artifact.sha256.as_deref().ok_or("缺少目标摘要")?,
                )?
            } else {
                if offer
                    .artifact
                    .sha256
                    .is_some_and(|s| cache::hash(&bytes) != s)
                {
                    return Err("完整包摘要校验失败".to_string());
                }
                bytes
            };
            cache::save(&target, &data, |data| {
                offer
                    .update
                    .verify(data)
                    .map_err(|e| format!("安装包签名或版本校验失败 {e}"))
            })?;
            cache::prune(&offer.dir, &current, &target);
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())??;
        self.ready = true;
        Ok(())
    }

    fn install(self, app: &AppHandle) -> Result<(), String> {
        if cfg!(debug_assertions) {
            return Err("开发模式不替换已安装的应用".into());
        }
        let data = cache::read(&package(&self.dir, &self.update.version))?
            .ok_or("缓存已丢失，请重新检查")?;
        // The plugin checks the signed version and bytes again before invoking the OS installer.
        self.update
            .install(data)
            .map_err(|e| format!("安装更新失败，请重新启动应用后重试。{e}"))?;
        shutdown(app);
        Ok(())
    }
}

fn shutdown(app: &AppHandle) {
    if let Some(sidecar) = app.try_state::<GatewaySidecar>() {
        sidecar.shutdown();
    }
}

#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
) -> Result<Option<Plan>, String> {
    let mut active = state.offer.lock().await;
    let owner = app.clone();
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .on_before_exit(move || {
            shutdown(&owner);
            owner.cleanup_before_exit();
        })
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| format!("检查更新失败 {e}"))?;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("updates-v1");
    *active = spawn_blocking(move || update.map(|u| Offer::new(u, dir)).transpose())
        .await
        .map_err(|e| e.to_string())??;
    Ok(active.as_ref().map(Offer::plan))
}

#[tauri::command]
pub async fn prepare_app_update(
    state: State<'_, Updates>,
    version: String,
    full: bool,
) -> Result<Plan, String> {
    let mut active = state.offer.lock().await;
    let offer = active
        .as_mut()
        .filter(|o| o.update.version == version)
        .ok_or("请重新检查更新")?;
    offer.prepare(full).await?;
    Ok(offer.plan())
}

#[tauri::command]
pub fn set_install_on_close(state: State<'_, Updates>, enabled: bool) {
    state.on_close.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
) -> Result<(), String> {
    let active = state.offer.lock().await;
    let offer = active
        .as_ref()
        .filter(|o| o.ready && o.update.version == version)
        .ok_or("更新尚未就绪，请重新检查")?
        .clone();
    if state.installing.swap(true, Ordering::SeqCst) {
        return Err("正在安装更新".into());
    }
    let owner = app.clone();
    let result = spawn_blocking(move || offer.install(&owner))
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r);
    if let Err(e) = result {
        state.installing.store(false, Ordering::SeqCst);
        return Err(e);
    }
    app.restart()
}

// Never wait for the network on close. Keep the event loop alive for OS installer dialogs.
pub fn handle_close(app: &AppHandle, api: &tauri::CloseRequestApi) {
    let state = app.state::<Updates>();
    if state.installing.load(Ordering::SeqCst) {
        api.prevent_close();
        return;
    }
    if state.on_close.load(Ordering::SeqCst) && !cfg!(debug_assertions) {
        let ready = state
            .offer
            .try_lock()
            .ok()
            .and_then(|o| o.as_ref().filter(|o| o.ready).cloned());
        if let Some(offer) = ready {
            api.prevent_close();
            if state.installing.swap(true, Ordering::SeqCst) {
                return;
            }
            let owner = app.clone();
            spawn_blocking(move || {
                if let Err(e) = offer.install(&owner) {
                    owner
                        .dialog()
                        .message(e)
                        .title("LexDistill 更新未完成")
                        .blocking_show();
                    shutdown(&owner);
                }
                owner.exit(0);
            });
            return;
        }
    }
    shutdown(app);
}

#[cfg(test)]
mod tests;
