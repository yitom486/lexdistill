//! Native previews render a sample through the same template engine as Anki.
//! Only plain text reaches GPUI: no scripts, external resources or navigation.
use crate::{
    study::project,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::card_formats as api;
use lexdistill_storage::desktop::card_formats::Format;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;

pub fn plain_text(html: &str) -> String {
    let doc = dom_query::Document::from(html);
    doc.select("script,style,template,noscript,svg").remove();
    doc.formatted_text().trim().to_string()
}

pub fn list(path: &Path, card: Option<&str>) -> Result<List, String> {
    let mut rows = Vec::new();
    for f in api::card_formats(path)? {
        let mut row = Row::new(
            f.name,
            format!(
                "{}  ·  {}  ·  v{}",
                f.deck_name.as_deref().unwrap_or("LexDistill"),
                f.model_name.as_deref().unwrap_or("LexDistill Basic"),
                f.template_version
            ),
        );
        if let Some(id) = card {
            row = row.action(
                "预览推送",
                Action::Open(Route::AnkiPreview(id.into(), f.id)),
            );
        } else {
            row = row.action("编辑与预览", Action::Open(Route::Format(f.id.clone())));
            if f.user_modified && lexdistill_runtime::catalog()?.is_builtin_format(&f.id) {
                row = row.action(
                    "恢复默认…",
                    Action::Open(Route::ResetFormat(f.id, f.template_version)),
                );
            }
        }
        rows.push(row);
    }
    Ok(List::new(
        if card.is_some() {
            "请选择用于推送的卡片模板。"
        } else {
            "此处的更改用于后续导出和推送，不修改学习记录或 Anki 中已有的笔记类型。"
        },
        "没有可用的模板。",
        rows,
    ))
}

pub fn get(path: &Path, id: &str) -> Result<Format, String> {
    api::card_formats(path)?
        .into_iter()
        .find(|f| f.id == id)
        .ok_or_else(|| "模板已变更，请刷新。".into())
}

pub fn reset_prompt(path: &Path, id: &str, version: u32) -> Result<List, String> {
    let f = get(path, id)?;
    if f.template_version != version || !lexdistill_runtime::catalog()?.is_builtin_format(id) {
        return Err("模板已变化，请重新选择。".into());
    }
    Ok(List::new(
        "恢复后会覆盖这份模板的自定义内容。",
        "",
        vec![
            Row::new(f.name, format!("当前版本 {version}"))
                .action("确认恢复", Action::ResetFormat(id.into(), version)),
        ],
    ))
}

#[derive(Deserialize)]
struct Output {
    rendered: Rendered,
    issues: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rendered {
    front_html: String,
    back_html: String,
}
pub struct Preview {
    pub front: String,
    pub back: String,
    pub issues: Vec<String>,
}

pub fn preview(
    path: &Path,
    f: &Format,
    [word, reading, meaning]: [String; 3],
) -> Result<Preview, String> {
    let input = project(
        json!({"inlineFormat":f,"entry":{"headword":word,"reading":reading,"meanings":[meaning]}}),
    )?;
    let output: Output = project(api::preview_card(path, input)?)?;
    Ok(Preview {
        front: plain_text(&output.rendered.front_html),
        back: plain_text(&output.rendered.back_html),
        issues: output.issues,
    })
}
