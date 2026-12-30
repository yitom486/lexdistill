//! Preview exactly the bytes to be committed. Selecting, cancelling and
//! reloading a file never write questions to the library.
use crate::{
    exercise::checked,
    workspace::{Action, List, Row},
};
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::{
    cards::Language,
    evidence::{AssessmentRead, AssessmentWrite},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io::Read, path::Path, sync::Arc};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Rights {
    Original,
    Authorized,
    Open,
}
impl Rights {
    pub fn label(self) -> &'static str {
        match self {
            Self::Original => "本人原创",
            Self::Authorized => "已获授权",
            Self::Open => "开放许可",
        }
    }
}

pub fn sources() -> List {
    let rows = [Rights::Original, Rights::Authorized, Rights::Open]
        .into_iter()
        .map(|r| {
            Row::new(
                r.label(),
                match r {
                    Rights::Original => "题目由你编写。",
                    Rights::Authorized => "题目所有者已授权你使用。",
                    Rights::Open => "题目按开放许可使用。",
                },
            )
            .action("选择文件", Action::ChooseBank(r))
        })
        .collect();
    List::new(
        "请选择真实的来源授权。支持 UTF-8 编码的 CSV 或 JSON，最大 1 MiB。文件名用作题库来源，同名文件中的同一题号按修订处理。",
        "",
        rows,
    )
}

#[derive(Deserialize)]
struct Preview {
    token: String,
    changes: usize,
    invalid: usize,
    lines: Vec<Line>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Line {
    row: usize,
    external_id: Option<String>,
    message: String,
    skill_id: Option<String>,
}

pub struct Import {
    lang: Language,
    file: Value,
    token: String,
}
impl Import {
    pub fn commit(&self, db: &Path, lang: Language) -> Result<String, String> {
        if self.lang != lang {
            return Err("请在预览时的语种下导入。".into());
        }
        #[derive(Deserialize)]
        struct Receipt {
            created: usize,
            skipped: usize,
        }
        let result: Receipt = checked(
            curriculum::assessment_write(
                db,
                lang,
                AssessmentWrite::Import {
                    file: self.file.clone(),
                    token: self.token.clone(),
                },
            )?,
            lang,
        )?;
        Ok(format!(
            "题库已更新   ·   写入 {} 道   ·   跳过 {} 道",
            result.created, result.skipped
        ))
    }
}

pub fn preview(db: &Path, lang: Language, path: &Path, rights: Rights) -> Result<List, String> {
    let kind = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(kind.as_str(), "csv" | "json") {
        return Err("请选择 CSV 或 JSON 题库。".into());
    }
    let label = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("文件名不是有效的 UTF-8 文本。")?;
    if !path.is_file() {
        return Err("请选择本机题库文件。".into());
    }
    const MAX: usize = 1024 * 1024;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|f| f.take((MAX + 1) as u64).read_to_end(&mut bytes))
        .map_err(|_| "无法读取题库文件。")?;
    if bytes.len() > MAX {
        return Err("题库大于 1 MiB，请分成小文件。".into());
    }
    let text = String::from_utf8(bytes).map_err(|_| "请将题库保存为 UTF-8 编码。")?;
    let file = json!({"format":kind,"label":label,"url":null,"rights":rights,"text":text});
    let preview: Preview = checked(
        curriculum::assessment(
            db,
            lang,
            AssessmentRead::ImportPreview { file: file.clone() },
        )?,
        lang,
    )?;
    let summary = format!(
        "{}   ·   {}   ·   {} 行   ·   将写入 {} 道   ·   {} 行有误",
        label,
        rights.label(),
        preview.lines.len(),
        preview.changes,
        preview.invalid
    );
    let mut rows = Vec::new();
    if preview.invalid == 0 && preview.changes > 0 {
        rows.push(
            Row::new("题目核对无误后即可导入", "只保存本次预览的内容。").action(
                "确认导入",
                Action::ImportBank(Arc::new(Import {
                    lang,
                    file,
                    token: preview.token,
                })),
            ),
        );
    }
    rows.extend(preview.lines.into_iter().map(|line| {
        Row::new(
            format!(
                "第 {} 行   {}",
                line.row,
                line.external_id.unwrap_or_default()
            ),
            line.message,
        )
        .note(line.skill_id.unwrap_or_default())
    }));
    Ok(List::new(summary, "没有待导入的题目。", rows))
}
