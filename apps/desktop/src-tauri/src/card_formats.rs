use lexdistill_runtime::card_formats;
use lexdistill_storage::desktop::card_formats::{Format, Preview, Request};

crate::store_task::commands! {
    local_card_formats() -> Vec<Format>
        => card_formats::card_formats, "模板列表读取任务异常结束。";
    local_save_card_format(format: Format) -> Format
        => card_formats::save_card_format, "模板保存任务异常结束。";
    local_reset_card_format(format_id: String, expected_version: u32) -> Format
        => card_formats::reset_card_format, "模板恢复任务异常结束。";
    local_preview_card(request: Request) -> Preview
        => card_formats::preview_card, "模板预览任务异常结束。";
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
