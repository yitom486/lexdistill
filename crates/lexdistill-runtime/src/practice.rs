use crate::{OWNER, catalog, now};
use lexdistill_storage::desktop::{
    Error,
    cards::Language,
    catalog::PrepareError,
    practice::{Collections, Conversion, Items},
};
use std::path::Path;
fn message(error: PrepareError) -> String {
    match error {
        PrepareError::Version => "学习库版本不匹配，请先以完整模式打开。",
        PrepareError::Storage(Error::NotFound) => "当前档案或语种下找不到该练习集合，请刷新列表。",
        PrepareError::Storage(Error::Invalid) => "练习条目无效或不完整，请重新读取后再试。",
        PrepareError::Storage(Error::Stale) => "已有卡片与练习条目冲突，未替换原卡片。",
        _ => "无法访问练习队列，请检查学习库后重试。",
    }
    .into()
}

pub fn practice_collections(path: &Path, language: Language) -> Result<Collections, String> {
    catalog()?
        .practice_collections(path, OWNER, language)
        .map_err(message)
}

pub fn practice_items(
    path: &Path,
    language: Language,
    collection_id: String,
) -> Result<Items, String> {
    catalog()?
        .practice_items(path, OWNER, language, &collection_id)
        .map_err(message)
}

pub fn practice_to_cards(
    path: &Path,
    language: Language,
    collection_id: String,
    item_ids: Vec<String>,
) -> Result<Conversion, String> {
    catalog()?
        .practice_to_cards(path, OWNER, language, &collection_id, item_ids, now()?)
        .map_err(message)
}
