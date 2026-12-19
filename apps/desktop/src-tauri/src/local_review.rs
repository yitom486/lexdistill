//! Desktop glue only. All database paths, the local owner and clock are host-owned.
use super::gateway_db_path;
use lexdistill_storage::desktop::{
    self,
    cards::{self, Language, Page, PageRequest},
    catalog::{Catalog, PrepareError},
    progress::{self, manual, settings, DailyTask, Snapshot},
    Review, Schedule,
};
use std::{
    sync::OnceLock,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;

const OWNER: &str = "student_web_01";
const CATALOG: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/review-catalog.json"));

fn catalog() -> Result<&'static Catalog, String> {
    static DATA: OnceLock<Result<Catalog, PrepareError>> = OnceLock::new();
    DATA.get_or_init(|| Catalog::decode(CATALOG))
        .as_ref()
        .map_err(|_| "本地复习资源异常，请重新安装应用。".into())
}

fn now() -> Result<i64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|t| t.as_millis() as i64)
        .map_err(|_| "请检查系统时间。".into())
}

fn setup_error(error: PrepareError) -> String {
    match error {
        PrepareError::Version => "学习库版本不匹配，请先以完整模式打开，原库已保留。",
        _ => "无法打开本地学习库，请检查文件权限和可用空间。",
    }
    .into()
}

#[tauri::command]
pub async fn local_learning_progress(
    app: AppHandle,
    language: Option<Language>,
) -> Result<Snapshot, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ms = now()?;
        catalog()?
            .ensure_store(&path, OWNER, ms)
            .map_err(setup_error)?;
        progress::snapshot(&path, OWNER, language, ms)
            .map_err(|_| "无法读取学习档案或今日进度，请检查学习库后重试。".to_string())
    })
    .await
    .map_err(|_| "读取学习进度的任务异常结束。")?
}

#[tauri::command]
pub async fn local_activity_history(
    app: AppHandle,
    language: Language,
    days: u32,
) -> Result<Vec<DailyTask>, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?.verify(&path).map_err(setup_error)?;
        progress::history(&path, OWNER, language, days, now()?)
            .map_err(|_| "无法读取学习历史，请检查学习库后重试。".to_string())
    })
    .await
    .map_err(|_| "读取学习历史的任务异常结束。")?
}

#[tauri::command]
pub async fn local_record_activity(
    app: AppHandle,
    entry: manual::Entry,
) -> Result<DailyTask, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?.verify(&path).map_err(setup_error)?;
        manual::record(&path, OWNER, &entry, now()?).map_err(|error| {
            match error {
                desktop::Error::Stale => "学习日或计数已变化，本次未补记，请核对最新记录。",
                _ => "补记未确认，请先核对今日记录，避免重复补记。",
            }
            .to_string()
        })
    })
    .await
    .map_err(|_| "补记任务异常结束，请核对今日记录。")?
}

#[tauri::command]
pub async fn local_save_profile(app: AppHandle, edit: settings::Edit) -> Result<Snapshot, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?.verify(&path).map_err(setup_error)?;
        settings::save(&path, OWNER, &edit, now()?).map_err(|error| {
            match error {
                desktop::Error::Stale | desktop::Error::NotFound => {
                    "学习设置已变化，请关闭后重新打开再修改。"
                }
                desktop::Error::Invalid => "无法保存，请检查语种、学习目标、配额和考试信息。",
                desktop::Error::Database(_) => "无法确认保存结果，请重新打开学习设置核对。",
            }
            .to_string()
        })
    })
    .await
    .map_err(|_| "保存学习设置的任务异常结束。")?
}

#[tauri::command]
pub async fn local_review_page(app: AppHandle, request: PageRequest) -> Result<Page, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ms = now()?;
        catalog()?
            .prepare(&path, OWNER, request.language, ms)
            .map_err(setup_error)?;
        cards::page(&path, OWNER, request, ms)
            .map_err(|_| "无法读取本地卡片，请检查学习库后重试。".to_string())
    })
    .await
    .map_err(|_| "读取任务异常结束。")?
}

#[tauri::command]
pub async fn local_review_grade(app: AppHandle, review: Review) -> Result<Schedule, String> {
    if review.user_id != OWNER {
        return Err("当前档案无法使用本地复习。".into());
    }
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?.verify(&path).map_err(setup_error)?;
        desktop::commit(&path, &review, now()?).map_err(|error| {
            match error {
                desktop::Error::Stale | desktop::Error::NotFound => "卡片已变化，请刷新后再评分。",
                desktop::Error::Invalid => "卡片状态异常，请检查学习库。",
                desktop::Error::Database(_) => "无法确认评分，请重新读取复习队列。",
            }
            .to_string()
        })
    })
    .await
    .map_err(|_| "评分任务异常结束。")?
}
