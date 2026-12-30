//! A coverage report is a read. Only its frozen syllabus and token can be
//! used for the subsequent explicit practice or exam request.
use super::{Library, Mode, Read, api, checked, open_request};
use crate::workspace::{Action, List, Route, Row, new_id};
use lexdistill_runtime::assessment;
use lexdistill_storage::desktop::cards::Language;
use lexdistill_storage::desktop::evidence::{QuestionPreview, QuestionSource};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::HashSet, path::Path, sync::Arc};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub skill_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub level: Option<String>,
    pub count: u32,
    pub points: u32,
}

impl Slot {
    pub fn blank() -> Self {
        Self {
            skill_id: String::new(),
            kind: "choice".into(),
            level: None,
            count: 1,
            points: 1,
        }
    }
    pub fn label(&self) -> String {
        let kind = if self.kind == "choice" {
            "选择"
        } else {
            "填空"
        };
        format!(
            "{} · {kind} · {}",
            self.skill_id,
            self.level.as_deref().unwrap_or("不限等级")
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spec {
    pub language: Language,
    pub title: String,
    pub version: String,
    pub source: String,
    pub materials: String,
    pub rows: Vec<Slot>,
}

pub fn skill_prefix(lang: Language) -> &'static str {
    match lang {
        Language::En => "en.",
        Language::Ja => "jp.",
        Language::Ko => "ko.",
    }
}

impl Spec {
    pub fn validate(&self, lang: Language) -> Result<(), String> {
        if lang != self.language {
            return Err("大纲与当前语种不符。".into());
        }
        if self.title.trim().is_empty()
            || self.version.trim().is_empty()
            || self.source.trim().is_empty()
        {
            return Err("请填写大纲名称、版本与来源。".into());
        }
        if !(1..=20).contains(&self.rows.len()) {
            return Err("每份大纲可设置 1 至 20 项要求。".into());
        }
        let prefix = skill_prefix(lang);
        let mut seen = HashSet::new();
        let mut total = 0;
        for (i, r) in self.rows.iter().enumerate() {
            if !r.skill_id.starts_with(prefix) || r.skill_id.len() <= prefix.len() {
                return Err(format!("第 {} 项请填写以 {prefix} 开头的考点。", i + 1));
            }
            if !seen.insert((&r.skill_id, &r.kind, &r.level)) {
                return Err(format!(
                    "第 {} 项与前面的考点、题型和等级重复，请合并题量。",
                    i + 1
                ));
            }
            if !(1..=50).contains(&r.count) || !(1..=100).contains(&r.points) {
                return Err(format!(
                    "第 {} 项的题量须为 1 至 50，每题分值须为 1 至 100。",
                    i + 1
                ));
            }
            total += r.count;
        }
        if total > 50 {
            return Err("一份试卷最多 50 题。".into());
        }
        Ok(())
    }
    pub fn points(&self, index: usize) -> Option<u32> {
        let mut offset = 0;
        for row in &self.rows {
            offset += row.count as usize;
            if index < offset {
                return Some(row.points);
            }
        }
        None
    }
}

pub fn options(path: &Path, lang: Language) -> Result<Vec<Slot>, String> {
    let library: Library = checked(api::assessment(path, lang, Read::Library)?, lang)?;
    let mut seen = HashSet::new();
    let mut suggestions = Vec::new();
    for item in library.items {
        if item.state == "approved"
            && seen.insert((item.skill_id.clone(), item.kind.clone(), item.level.clone()))
        {
            suggestions.push(Slot {
                skill_id: item.skill_id,
                kind: item.kind,
                level: item.level,
                ..Slot::blank()
            });
        }
    }
    suggestions
        .sort_by(|a, b| (&a.skill_id, &a.kind, &a.level).cmp(&(&b.skill_id, &b.kind, &b.level)));
    Ok(suggestions)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    user_id: String,
    language: Language,
    total: u32,
    total_points: u32,
    missing: u32,
    token: String,
    rows: Vec<Allocation>,
}
#[derive(Deserialize)]
struct Allocation {
    #[serde(flatten)]
    slot: Slot,
    missing: u32,
    matches: Vec<Source>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Source {
    label: String,
    external_id: String,
    origin_id: String,
    source_kind: String,
    revision: u32,
    opened_before: bool,
}

pub struct Assembly {
    spec: Arc<Spec>,
    token: String,
    mode: Mode,
    request: String,
}

impl Assembly {
    pub fn execute(&self, path: &Path, lang: Language) -> Result<String, String> {
        self.spec.validate(lang)?;
        let input = json!({"requestId":self.request,"mode":self.mode,"syllabus":&*self.spec,"coverageToken":self.token});
        open_request(path, lang, self.mode, input)
    }
}

pub fn supplement(
    path: &Path,
    lang: Language,
    spec: &Spec,
    token: &str,
) -> Result<QuestionPreview, String> {
    spec.validate(lang)?;
    assessment::preview(
        path,
        lang,
        QuestionSource::Syllabus {
            syllabus: json!(spec),
            token: token.to_owned(),
        },
    )
}

pub fn coverage(path: &Path, lang: Language, spec: &Arc<Spec>) -> Result<List, String> {
    spec.validate(lang)?;
    let (data, waiting) = assessment::plan_syllabus(path, lang, &json!(&**spec))?;
    let result: Report = crate::study::project(data)?;
    if result.user_id != super::OWNER
        || result.language != lang
        || result.rows.len() != spec.rows.len()
        || result
            .rows
            .iter()
            .zip(&spec.rows)
            .any(|(r, s)| &r.slot != s || r.matches.len() + r.missing as usize != s.count as usize)
        || result.token.is_empty()
    {
        return Err("大纲与覆盖报告不匹配，请重新预览。".into());
    }
    let summary = format!(
        "{} · {}   ·   {} 道题   ·   {} 分   ·   缺 {} 题",
        spec.title, spec.version, result.total, result.total_points, result.missing
    );
    let mut rows = Vec::new();
    if result.missing == 0 {
        let open = |mode| {
            Action::Assemble(Arc::new(Assembly {
                spec: spec.clone(),
                token: result.token.clone(),
                mode,
                request: new_id(),
            }))
        };
        rows.push(
            Row::new("题量已满足", "开始后将固定题目和分值。")
                .action("开始练习", open(Mode::Practice))
                .action("模拟考试", open(Mode::Exam)),
        );
    } else if waiting {
        rows.push(
            Row::new("已有符合要求的待审题", "审核后再检查大纲，避免重复生成。")
                .action("查看待审题", Action::Open(Route::Pending)),
        );
    } else {
        rows.push(
            Row::new(
                "题量不足，尚未组卷",
                "可修改要求或导入题目。AI 每次最多补 5 题，预览不会发送请求。",
            )
            .action(
                "准备 AI 补题",
                Action::Open(Route::FillGaps(spec.clone(), result.token)),
            )
            .action("导入题库", Action::Open(Route::QuestionImport)),
        );
    }
    for row in result.rows {
        let labels = row
            .matches
            .into_iter()
            .map(|s| {
                let suffix = if s.opened_before { "（已用）" } else { "" };
                let id = super::question_label(&s.source_kind, &s.origin_id, &s.external_id);
                format!("{} · {id} · 第 {} 版{suffix}", s.label, s.revision)
            })
            .collect::<Vec<_>>();
        rows.push(
            Row::new(
                row.slot.label(),
                format!(
                    "匹配 {} / {} 题   ·   每题 {} 分   ·   缺 {} 题",
                    labels.len(),
                    row.slot.count,
                    row.slot.points,
                    row.missing
                ),
            )
            .note(labels.join("，")),
        );
    }
    Ok(List::new(summary, "", rows))
}
