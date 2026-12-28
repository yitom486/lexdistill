//! Desktop glue only. All database paths, the local owner and clock are host-owned.
use super::gateway_db_path;
use lexdistill_storage::desktop::{
    self,
    cards::{self, Language, Page, PageRequest},
    catalog::{Catalog, PrepareError},
    dictionary_collection, dictionary_history, dictionary_lookup, dictionary_packages, encounters,
    progress::{self, manual, settings, DailyTask, Snapshot},
    skills,
    wordlists::daily_pick,
    Review, Schedule,
};
use std::{
    sync::OnceLock,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;

pub(super) const OWNER: &str = "student_web_01";
pub(super) const CATALOG: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/review-catalog.json"));

pub(super) fn catalog() -> Result<&'static Catalog, String> {
    static DATA: OnceLock<Result<Catalog, PrepareError>> = OnceLock::new();
    DATA.get_or_init(|| Catalog::decode(CATALOG))
        .as_ref()
        .map_err(|_| "本地复习资源异常，请重新安装应用。".into())
}

pub(super) fn now() -> Result<i64, String> {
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

#[derive(serde::Serialize)]
pub struct LocalLookup {
    language: Language,
    query: String,
    #[serde(flatten)]
    result: dictionary_lookup::Lookup,
}

#[tauri::command]
pub async fn local_dictionary_lookup(
    app: AppHandle,
    language: Language,
    query: String,
) -> Result<LocalLookup, String> {
    let path = gateway_db_path(&app)?;
    let query = query.trim().to_owned();
    if query.is_empty() || query.encode_utf16().count() > 64 {
        return Err("请输入 1 到 64 个字符。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let result = catalog()?
            .dictionary_lookup(&path, language, &query, 20)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                _ => "无法读取本机词典，请检查学习库后重试。".to_string(),
            })?;
        Ok(LocalLookup {
            language,
            query,
            result,
        })
    })
    .await
    .map_err(|_| "本机查词任务异常结束。")?
}

#[tauri::command]
pub async fn local_daily_pick(
    app: AppHandle,
    request: daily_pick::Request,
) -> Result<daily_pick::Report, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .daily_pick(&path, OWNER, request)
            .map_err(|err| match err {
                daily_pick::PickError::Store(PrepareError::Version) => {
                    setup_error(PrepareError::Version)
                }
                _ => err.to_string(),
            })
    })
    .await
    .map_err(|_| "本机选词任务异常结束。")?
}

#[tauri::command]
pub async fn local_collect_vocabulary(
    app: AppHandle,
    request: desktop::vocabulary::collection::Request,
) -> Result<desktop::vocabulary::collection::Collection, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .collect_vocabulary(&path, OWNER, request, now()?)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                PrepareError::Storage(desktop::Error::NotFound) => {
                    "当前档案、语种或教材章节中没有该词汇，请刷新词汇库。".into()
                }
                PrepareError::Storage(desktop::Error::Invalid) => {
                    "词汇或复习卡数据不完整，请检查学习库。".into()
                }
                _ => "无法确认是否已加入复习，请刷新词汇库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "加入复习的任务异常结束，请刷新词汇库。")?
}

#[tauri::command]
pub async fn local_add_cards(
    app: AppHandle,
    language: Language,
    cards: Vec<desktop::batch::Content>,
) -> Result<desktop::batch::Receipt, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .add_cards(&path, OWNER, language, cards, now()?)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                PrepareError::Storage(desktop::Error::Invalid) => {
                    "卡片内容、语种或关联不匹配，请核对后重试。".into()
                }
                _ => "无法确认整批卡片是否保存，请刷新复习列表后核对。".into(),
            })
    })
    .await
    .map_err(|_| "批量加卡任务异常结束。")?
}

#[tauri::command]
pub async fn local_backfill_encounters(
    app: AppHandle,
    language: Language,
) -> Result<desktop::backfill::Counts, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .backfill_encounters(&path, OWNER, language)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                _ => "查词历史回填失败，请刷新后重试。".into(),
            })
    })
    .await
    .map_err(|_| "查词历史回填任务异常结束。")?
}

#[tauri::command]
pub fn local_pitch_lexicon(query: String) -> Result<desktop::pitch::Matches<'static>, String> {
    Ok(catalog()?.pitch_lexicon(&query))
}

fn draft_error(err: PrepareError) -> String {
    match err {
        PrepareError::Version => setup_error(err),
        PrepareError::Storage(desktop::Error::NotFound) => {
            "当前档案或语种中未找到这条草稿，请刷新列表。".into()
        }
        PrepareError::Storage(desktop::Error::Stale) => {
            "草稿已变化或与其他待确认草稿重复，请刷新后核对。".into()
        }
        PrepareError::Storage(desktop::Error::Invalid) => {
            "草稿内容无效，请检查词头、读音和释义。".into()
        }
        _ => "无法确认草稿操作结果，请刷新草稿列表后重试。".into(),
    }
}

#[tauri::command]
pub async fn local_change_card_draft(
    app: AppHandle,
    request: desktop::card_drafts::Change,
) -> Result<desktop::card_drafts::Draft, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .change_card_draft(&path, OWNER, request, now()?)
            .map_err(draft_error)
    })
    .await
    .map_err(|_| "操作草稿的任务异常结束，请刷新草稿列表。")?
}

#[tauri::command]
pub async fn local_propose_card_drafts(
    app: AppHandle,
    drafts: Vec<desktop::card_drafts::Proposal>,
) -> Result<Vec<desktop::card_drafts::Draft>, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .propose_card_drafts(&path, OWNER, drafts, now()?)
            .map_err(draft_error)
    })
    .await
    .map_err(|_| "添加草稿的任务异常结束，请刷新草稿列表。")?
}

#[tauri::command]
pub async fn local_card_drafts(
    app: AppHandle,
    language: Language,
) -> Result<desktop::card_drafts::Report, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .card_drafts(&path, OWNER, language)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                _ => "无法读取本机生词草稿，请检查学习库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "读取生词草稿的任务异常结束。")?
}

#[tauri::command]
pub async fn local_vocabulary(
    app: AppHandle,
    language: Language,
    scope: desktop::vocabulary::Scope,
) -> Result<desktop::vocabulary::Report, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .vocabulary(&path, OWNER, language, scope)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                _ => "无法读取本机词汇库，请检查学习库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "读取本机词汇库的任务异常结束。")?
}

#[tauri::command]
pub async fn local_wordlists(
    app: AppHandle,
    language: Language,
) -> Result<desktop::wordlists::Report, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .wordlists(&path, OWNER, language)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                _ => "无法读取本机单词表，请检查学习库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "读取本机单词表的任务异常结束。")?
}

#[tauri::command]
pub async fn local_mark_card_studied(
    app: AppHandle,
    language: Language,
    card_id: String,
) -> Result<desktop::studied::StudyReceipt, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .mark_card_studied(&path, OWNER, language, &card_id, now()?)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                PrepareError::Storage(desktop::Error::NotFound) => {
                    "当前档案和语种中没有这张卡片，请刷新后重试。".into()
                }
                PrepareError::Storage(desktop::Error::Invalid) => {
                    "卡片或讲透时间异常，请核对学习库。".into()
                }
                _ => "无法标记讲透，请检查学习库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "本机标记讲透任务异常结束。")?
}

#[tauri::command]
pub async fn local_collect_dictionary_entry(
    app: AppHandle,
    request: dictionary_collection::Request,
) -> Result<dictionary_collection::Collection, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .collect_dictionary_entry(&path, OWNER, request, now()?)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                PrepareError::Storage(desktop::Error::NotFound) => {
                    "当前语种没有该词条，请重新查词。".into()
                }
                PrepareError::Storage(desktop::Error::Invalid) => {
                    "词条或已有卡片数据不完整，无法收藏。".into()
                }
                PrepareError::Storage(desktop::Error::Stale) => {
                    "收藏记录已变更，请重新查词后核对。".into()
                }
                _ => "无法加入生词本，请检查学习库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "收藏任务异常结束，请核对生词本。")?
}

#[tauri::command]
pub async fn local_dictionary_packages(
    app: AppHandle,
) -> Result<dictionary_packages::Packages, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .dictionary_packages(&path)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                _ => "无法读取本地词典包状态，请检查学习库后重试。".to_string(),
            })
    })
    .await
    .map_err(|_| "读取词典包状态的任务异常结束。")?
}

#[tauri::command]
pub async fn local_update_dictionary_source(
    app: AppHandle,
    edit: dictionary_packages::Edit,
) -> Result<dictionary_packages::Saved, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .update_dictionary_source(&path, edit)
            .map_err(|err| match err {
                PrepareError::Version => setup_error(err),
                PrepareError::Storage(desktop::Error::NotFound) => {
                    "词典来源不存在，请重新检查安装状态。".into()
                }
                PrepareError::Storage(desktop::Error::Stale) => {
                    "词典设置已变更，请核对后重试。".into()
                }
                PrepareError::Storage(desktop::Error::Invalid) => {
                    "词典设置无效，请检查启用状态和优先级。".into()
                }
                _ => "无法保存词典设置，请检查学习库后重试。".into(),
            })
    })
    .await
    .map_err(|_| "保存词典设置的任务异常结束。")?
}

#[tauri::command]
pub async fn local_dictionary_history(
    app: AppHandle,
    language: Language,
    limit: i64,
) -> Result<dictionary_history::History, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?.verify(&path).map_err(setup_error)?;
        dictionary_history::read(&path, OWNER, language, limit)
            .map_err(|_| "无法读取最近查词记录，请检查学习库后重试。".to_string())
    })
    .await
    .map_err(|_| "读取最近查词记录的任务异常结束。")?
}

#[tauri::command]
pub async fn local_encountered_terms(
    app: AppHandle,
    language: Language,
    limit: i64,
) -> Result<encounters::RecentTerms, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?.verify(&path).map_err(setup_error)?;
        encounters::read(&path, OWNER, language, limit)
            .map_err(|_| "无法读取本地相遇词，请检查学习库后重试。".to_string())
    })
    .await
    .map_err(|_| "读取相遇词的任务异常结束。")?
}

#[tauri::command]
pub async fn local_learning_analysis(
    app: AppHandle,
    language: Language,
) -> Result<progress::Report, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ms = now()?;
        catalog()?
            .ensure_store(&path, OWNER, ms)
            .map_err(setup_error)?;
        progress::analysis(&path, OWNER, language, ms)
            .map_err(|_| "无法读取本地学习分析，请检查学习记录后重试。".to_string())
    })
    .await
    .map_err(|_| "读取学习分析的任务异常结束。")?
}

#[tauri::command]
pub async fn local_skill_radar(
    app: AppHandle,
    language: Language,
) -> Result<skills::Radar, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let catalog = catalog()?;
        catalog
            .ensure_store(&path, OWNER, now()?)
            .map_err(setup_error)?;
        skills::read(&path, OWNER, language)
            .map_err(|_| "无法读取本地技能画像，请检查学习库后重试。".to_string())
    })
    .await
    .map_err(|_| "读取技能画像的任务异常结束。")?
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
                desktop::Error::Stale => "学习日或活动数据已变化，本次未保存，请核对最新记录。",
                _ => "保存未确认，请先核对今日记录，避免重复记录。",
            }
            .to_string()
        })
    })
    .await
    .map_err(|_| "保存任务异常结束，请核对今日记录。")?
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
