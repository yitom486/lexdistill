//! Desktop templates are shared by all profiles. Only the host chooses the store.
use crate::{
    gateway_db_path,
    local_review::{catalog, now},
};
use lexdistill_storage::desktop::card_formats::{Format, Preview, Request};
use tauri::AppHandle;

#[tauri::command]
pub async fn local_card_formats(app: AppHandle) -> Result<Vec<Format>, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .card_formats(&path, now()?)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "模板列表读取任务异常结束。")?
}

#[tauri::command]
pub async fn local_save_card_format(app: AppHandle, format: Format) -> Result<Format, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .save_card_format(&path, format, now()?)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "模板保存任务异常结束。")?
}

#[tauri::command]
pub async fn local_reset_card_format(
    app: AppHandle,
    format_id: String,
    expected_version: u32,
) -> Result<Format, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .reset_card_format(&path, &format_id, expected_version, now()?)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "模板恢复任务异常结束。")?
}

#[tauri::command]
pub async fn local_preview_card(app: AppHandle, request: Request) -> Result<Preview, String> {
    let path = gateway_db_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        catalog()?
            .preview_card(&path, request)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|_| "模板预览任务异常结束。")?
}

#[cfg(test)]
mod tests {
    use super::Format;

    #[test]
    fn template_field_order_survives_tauri_json_arguments() {
        // Tauri parses invoke arguments into a Value before deserializing the command.
        let args: serde_json::Value = serde_json::from_str(
            r#"{
            "format": {
                "id":"study-basic","name":"Basic","entryType":"term",
                "fields":{"Word":"{expression}","Definition":"{glossary}","Reading":"{reading}"},
                "frontTemplate":"{{Word}}","backTemplate":"{{Definition}}","css":"",
                "templateVersion":4,"userModified":false
            }
        }"#,
        )
        .unwrap();
        let format: Format = serde_json::from_value(args["format"].clone()).unwrap();
        let saved = serde_json::to_string(&format).unwrap();
        assert!(saved.contains(
            r#""fields":{"Word":"{expression}","Definition":"{glossary}","Reading":"{reading}"}"#
        ));
    }
}
