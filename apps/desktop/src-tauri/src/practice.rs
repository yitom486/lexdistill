use crate::{
    gateway_db_path,
    local_review::{catalog, now, OWNER},
};
use lexdistill_storage::desktop::{
    cards::Language,
    catalog::PrepareError,
    practice::{Collections, Conversion, Items},
    Error,
};
use tauri::AppHandle;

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

#[tauri::command]
pub async fn local_practice_collections(
    app: AppHandle,
    language: Language,
) -> Result<Collections, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .practice_collections(&path, OWNER, language)
            .map_err(message)
    })
    .await
    .map_err(|_| "练习集合读取任务异常结束。")?
}

#[tauri::command]
pub async fn local_practice_items(
    app: AppHandle,
    language: Language,
    collection_id: String,
) -> Result<Items, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .practice_items(&path, OWNER, language, &collection_id)
            .map_err(message)
    })
    .await
    .map_err(|_| "练习条目读取任务异常结束。")?
}

#[tauri::command]
pub async fn local_practice_to_cards(
    app: AppHandle,
    language: Language,
    collection_id: String,
    item_ids: Vec<String>,
) -> Result<Conversion, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .practice_to_cards(&path, OWNER, language, &collection_id, item_ids, now()?)
            .map_err(message)
    })
    .await
    .map_err(|_| "练习转卡任务异常结束。")?
}
