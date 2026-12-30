//! Synchronous local learning operations, shared by desktop and headless callers.
use crate::{OWNER, catalog, now};
use lexdistill_storage::desktop::{
    self, Review, Schedule,
    cards::{Language, Page, PageRequest},
    catalog::PrepareError,
    dictionary_collection, dictionary_history, dictionary_lookup, dictionary_packages, encounters,
    progress::{self, DailyTask, Snapshot, manual, settings},
    skills,
    wordlists::daily_pick,
};
use std::path::Path;

fn setup_error(error: PrepareError) -> String {
    match error {
        PrepareError::Version => "学习库版本不匹配，请先以完整模式打开，原库已保留。",
        _ => "无法打开本地学习库，请检查文件权限和可用空间。",
    }
    .into()
}

fn read_error(error: PrepareError, message: &str) -> String {
    match error {
        PrepareError::Storage(_) => message.into(),
        _ => setup_error(error),
    }
}

pub fn learning_progress(path: &Path, language: Option<Language>) -> Result<Snapshot, String> {
    catalog()?
        .learning_progress(path, OWNER, language, now()?)
        .map_err(|err| read_error(err, "无法读取学习档案或今日进度，请检查学习库后重试。"))
}

#[derive(serde::Serialize)]
pub struct LocalLookup {
    language: Language,
    query: String,
    #[serde(flatten)]
    result: dictionary_lookup::Lookup,
}

pub fn dictionary_lookup(
    path: &Path,
    language: Language,
    query: String,
) -> Result<LocalLookup, String> {
    let query = query.trim().to_owned();
    if query.is_empty() || query.encode_utf16().count() > 64 {
        return Err("请输入 1 到 64 个字符。".into());
    }

    let result = catalog()?
        .dictionary_lookup(path, language, &query, 20)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            _ => "无法读取本机词典，请检查学习库后重试。".to_string(),
        })?;
    Ok(LocalLookup {
        language,
        query,
        result,
    })
}

pub fn daily_pick(path: &Path, request: daily_pick::Request) -> Result<daily_pick::Report, String> {
    catalog()?
        .daily_pick(path, OWNER, request)
        .map_err(|err| match err {
            daily_pick::PickError::Store(PrepareError::Version) => {
                setup_error(PrepareError::Version)
            }
            _ => err.to_string(),
        })
}

pub fn collect_vocabulary(
    path: &Path,
    request: desktop::vocabulary::collection::Request,
) -> Result<desktop::vocabulary::collection::Collection, String> {
    catalog()?
        .collect_vocabulary(path, OWNER, request, now()?)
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
}

pub fn add_cards(
    path: &Path,
    language: Language,
    cards: Vec<desktop::batch::Content>,
) -> Result<desktop::batch::Receipt, String> {
    catalog()?
        .add_cards(path, OWNER, language, cards, now()?)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            PrepareError::Storage(desktop::Error::Invalid) => {
                "卡片内容、语种或关联不匹配，请核对后重试。".into()
            }
            _ => "无法确认整批卡片是否保存，请刷新复习列表后核对。".into(),
        })
}

pub fn backfill_encounters(
    path: &Path,
    language: Language,
) -> Result<desktop::backfill::Counts, String> {
    catalog()?
        .backfill_encounters(path, OWNER, language)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            _ => "查词历史回填失败，请刷新后重试。".into(),
        })
}

pub fn pitch_lexicon(query: String) -> Result<desktop::pitch::Matches<'static>, String> {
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

pub fn change_card_draft(
    path: &Path,
    request: desktop::card_drafts::Change,
) -> Result<desktop::card_drafts::Draft, String> {
    catalog()?
        .change_card_draft(path, OWNER, request, now()?)
        .map_err(draft_error)
}

pub fn propose_card_drafts(
    path: &Path,
    drafts: Vec<desktop::card_drafts::Proposal>,
) -> Result<Vec<desktop::card_drafts::Draft>, String> {
    catalog()?
        .propose_card_drafts(path, OWNER, drafts, now()?)
        .map_err(draft_error)
}

pub fn card_drafts(
    path: &Path,
    language: Language,
) -> Result<desktop::card_drafts::Report, String> {
    catalog()?
        .card_drafts(path, OWNER, language)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            _ => "无法读取本机生词草稿，请检查学习库后重试。".into(),
        })
}

pub fn vocabulary_page(
    path: &Path,
    language: Language,
    request: desktop::vocabulary::page::Request,
) -> Result<desktop::vocabulary::page::Page, String> {
    catalog()?
        .vocabulary_page(path, OWNER, language, request)
        .map_err(|error| read_error(error, "无法读取本机词汇库，请检查学习库后重试。"))
}

pub fn vocabulary(
    path: &Path,
    language: Language,
    scope: desktop::vocabulary::Scope,
) -> Result<desktop::vocabulary::Report, String> {
    catalog()?
        .vocabulary(path, OWNER, language, scope)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            _ => "无法读取本机词汇库，请检查学习库后重试。".into(),
        })
}

pub fn wordlists(path: &Path, language: Language) -> Result<desktop::wordlists::Report, String> {
    catalog()?
        .wordlists(path, OWNER, language)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            _ => "无法读取本机单词表，请检查学习库后重试。".into(),
        })
}

pub fn mark_card_studied(
    path: &Path,
    language: Language,
    card_id: String,
) -> Result<desktop::studied::StudyReceipt, String> {
    catalog()?
        .mark_card_studied(path, OWNER, language, &card_id, now()?)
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
}

pub fn collect_dictionary_entry(
    path: &Path,
    request: dictionary_collection::Request,
) -> Result<dictionary_collection::Collection, String> {
    catalog()?
        .collect_dictionary_entry(path, OWNER, request, now()?)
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
}

pub fn dictionary_packages(path: &Path) -> Result<dictionary_packages::Packages, String> {
    catalog()?
        .dictionary_packages(path)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            _ => "无法读取本地词典包状态，请检查学习库后重试。".to_string(),
        })
}

pub fn update_dictionary_source(
    path: &Path,
    edit: dictionary_packages::Edit,
) -> Result<dictionary_packages::Saved, String> {
    catalog()?
        .update_dictionary_source(path, edit)
        .map_err(|err| match err {
            PrepareError::Version => setup_error(err),
            PrepareError::Storage(desktop::Error::NotFound) => {
                "词典来源不存在，请重新检查安装状态。".into()
            }
            PrepareError::Storage(desktop::Error::Stale) => "词典设置已变更，请核对后重试。".into(),
            PrepareError::Storage(desktop::Error::Invalid) => {
                "词典设置无效，请检查启用状态和优先级。".into()
            }
            _ => "无法保存词典设置，请检查学习库后重试。".into(),
        })
}

pub fn dictionary_history(
    path: &Path,
    language: Language,
    limit: i64,
) -> Result<dictionary_history::History, String> {
    catalog()?
        .dictionary_history(path, OWNER, language, limit)
        .map_err(|err| read_error(err, "无法读取最近查词记录，请检查学习库后重试。"))
}

pub fn encountered_terms(
    path: &Path,
    language: Language,
    limit: i64,
) -> Result<encounters::RecentTerms, String> {
    catalog()?
        .encountered_terms(path, OWNER, language, limit)
        .map_err(|err| read_error(err, "无法读取本地相遇词，请检查学习库后重试。"))
}

pub fn learning_analysis(path: &Path, language: Language) -> Result<progress::Report, String> {
    catalog()?
        .learning_analysis(path, OWNER, language, now()?)
        .map_err(|err| read_error(err, "无法读取本地学习分析，请检查学习记录后重试。"))
}

pub fn skill_radar(path: &Path, language: Language) -> Result<skills::Radar, String> {
    catalog()?
        .skill_radar(path, OWNER, language, now()?)
        .map_err(|err| read_error(err, "无法读取本地技能画像，请检查学习库后重试。"))
}

pub fn activity_history(
    path: &Path,
    language: Language,
    days: u32,
) -> Result<Vec<DailyTask>, String> {
    catalog()?
        .activity_history(path, OWNER, language, days, now()?)
        .map_err(|err| read_error(err, "无法读取学习历史，请检查学习库后重试。"))
}

pub fn record_activity(path: &Path, entry: manual::Entry) -> Result<DailyTask, String> {
    catalog()?
        .record_activity(path, OWNER, &entry, now()?)
        .map_err(|error| {
            match error {
                PrepareError::Version | PrepareError::Io(_) => return setup_error(error),
                PrepareError::Storage(desktop::Error::Stale) => {
                    "学习日或活动数据已变化，本次未保存，请核对最新记录。"
                }
                _ => "保存未确认，请先核对今日记录，避免重复记录。",
            }
            .to_string()
        })
}

pub fn save_profile(path: &Path, edit: settings::Edit) -> Result<Snapshot, String> {
    catalog()?
        .save_profile(path, OWNER, &edit, now()?)
        .map_err(|error| {
            match error {
                PrepareError::Version | PrepareError::Io(_) => return setup_error(error),
                PrepareError::Storage(desktop::Error::Stale | desktop::Error::NotFound) => {
                    "学习设置已变化，请关闭后重新打开再修改。"
                }
                PrepareError::Storage(desktop::Error::Invalid) => {
                    "无法保存，请检查语种、学习目标、配额和考试信息。"
                }
                _ => "无法确认保存结果，请重新打开学习设置核对。",
            }
            .to_string()
        })
}

pub fn review_page(path: &Path, request: PageRequest) -> Result<Page, String> {
    catalog()?
        .review_page(path, OWNER, request, now()?)
        .map_err(|err| read_error(err, "无法读取本地卡片，请检查学习库后重试。"))
}

pub fn review_grade(path: &Path, review: Review) -> Result<Schedule, String> {
    catalog()?
        .review_grade(path, OWNER, &review, now()?)
        .map_err(|error| {
            match error {
                PrepareError::Version | PrepareError::Io(_) => return setup_error(error),
                PrepareError::Storage(desktop::Error::Stale | desktop::Error::NotFound) => {
                    "卡片已变化，请刷新后再评分。"
                }
                PrepareError::Storage(desktop::Error::Invalid) if review.user_id != OWNER => {
                    "当前档案无法使用本地复习。"
                }
                PrepareError::Storage(desktop::Error::Invalid) => "卡片状态异常，请检查学习库。",
                _ => "无法确认评分，请重新读取复习队列。",
            }
            .to_string()
        })
}
