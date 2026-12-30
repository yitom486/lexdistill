//! The archive stores full source text. Generation works on a separately
//! previewed selection. Metadata and unselected passages stay on this device.
use super::{Read, Write, api, checked};
use crate::{
    question_file::Rights,
    workspace::{Action, List, Route, Row},
};
use lexdistill_runtime::assessment;
use lexdistill_storage::desktop::{
    cards::Language,
    evidence::{QuestionPreview, QuestionSource},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Metadata {
    pub label: String,
    pub category: String,
    pub url: Option<String>,
    pub rights: Rights,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Heading {
    id: String,
    revision: u32,
    #[serde(flatten)]
    source: Metadata,
}

#[derive(Deserialize)]
struct Archive {
    items: Vec<Heading>,
}

#[derive(Deserialize)]
struct Detail {
    id: String,
    revision: u32,
    material: Body,
}

#[derive(Deserialize)]
struct Body {
    #[serde(flatten)]
    source: Metadata,
    text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    pub lang: Language,
    pub source: Metadata,
    pub text: String,
    pub fill: bool,
    pub split: bool,
}

pub fn library(path: &Path, lang: Language) -> Result<List, String> {
    let archive: Archive = checked(api::assessment(path, lang, Read::Materials)?, lang)?;
    let rows = archive
        .items
        .into_iter()
        .map(|h| {
            Row::new(
                &h.source.label,
                format!(
                    "{}   ·   第 {} 版   ·   {}",
                    h.source.category,
                    h.revision,
                    h.source.rights.label()
                ),
            )
            .note(h.source.url.clone().unwrap_or_default())
            .action("打开原文", Action::Open(Route::Material(Some(Arc::new(h)))))
        })
        .collect();
    Ok(List::new(
        "同名且网址相同的原文按修订保留各版本，重复保存不增加版本。",
        "还没有原文。可以先添加一篇有权使用的材料。",
        rows,
    ))
}

pub fn load(path: &Path, lang: Language, h: &Heading) -> Result<Draft, String> {
    let result: Detail = checked(
        api::assessment(path, lang, Read::Material { id: h.id.clone() })?,
        lang,
    )?;
    if result.id != h.id || result.revision != h.revision || result.material.source != h.source {
        return Err("原文版本不符，请刷新原文库。".into());
    }
    Ok(Draft {
        lang,
        source: result.material.source,
        text: result.material.text,
        fill: false,
        split: false,
    })
}

impl Draft {
    fn check(&self, lang: Language) -> Result<(), String> {
        if self.lang != lang {
            return Err("请切回原语种核对原文。".into());
        }
        if self.source.label.is_empty()
            || self.source.category.is_empty()
            || self.text.trim().is_empty()
        {
            return Err("请填写来源名称、分类和正文。".into());
        }
        if self.text.len() > 1024 * 1024 {
            return Err("原文不能超过 1 MiB。".into());
        }
        Ok(())
    }
    pub fn save(&self, path: &Path, lang: Language) -> Result<String, String> {
        self.check(lang)?;
        let mut material = json!(self.source);
        material["text"] = json!(self.text);
        let result: Heading = checked(
            api::assessment_write(path, lang, Write::Archive { material })?,
            lang,
        )?;
        if result.source != self.source || load(path, lang, &result)?.text != self.text {
            return Err("原文保存回执不匹配，请刷新原文库。".into());
        }
        Ok(format!("已保存到原文库   ·   第 {} 版", result.revision))
    }

    pub fn preview(&self, path: &Path, lang: Language) -> Result<QuestionPreview, String> {
        self.check(lang)?;
        let mut excerpts = Vec::new();
        if self.split {
            let mut lines = Vec::new();
            for line in self.text.lines().chain(std::iter::once("")) {
                if line.trim().is_empty() {
                    if !lines.is_empty() {
                        excerpts.push(lines.join("\n"));
                        lines.clear();
                    }
                    if excerpts.len() > 5 {
                        return Err("每次最多选择 5 段，请减少选段。".into());
                    }
                } else {
                    lines.push(line);
                }
            }
        } else {
            excerpts.push(self.text.clone());
        }
        if excerpts.is_empty()
            || excerpts
                .iter()
                .any(|s| s.trim().encode_utf16().count() < 10)
            || excerpts
                .iter()
                .map(|s| s.trim().encode_utf16().count())
                .sum::<usize>()
                > 8000
        {
            return Err("每段至少 10 个字符，合计最多 8000 个字符。".into());
        }
        let mut material = json!({"label":self.source.label,"url":self.source.url,"rights":self.source.rights,
            "type":if self.fill {"fill"}else{"choice"},"text":excerpts[0]});
        if excerpts.len() > 1 {
            material["additional"] = json!(&excerpts[1..]);
        }
        assessment::preview(path, lang, QuestionSource::Material(material))
    }
}

pub fn blind(path: &Path, lang: Language, id: &str) -> Result<QuestionPreview, String> {
    assessment::preview(path, lang, QuestionSource::Blind(id.to_owned()))
}

pub fn message(receipt: Value, id: &str, preview: &QuestionPreview) -> Result<String, String> {
    if receipt["requestId"] == id {
        if let Some(v) = preview.version() {
            if receipt["versionId"] == v && receipt["verdict"].is_string() {
                return Ok("独立盲答已完成，请核对结果。".into());
            }
        } else if let Some(ids) = receipt["versionIds"].as_array()
            && (1..=5).contains(&ids.len())
            && ids
                .iter()
                .all(|v| v.as_str().is_some_and(|s| s.len() == 64))
        {
            if let Some(profile) = preview.payload().get("profile") {
                return (ids.len() == 1)
                    .then(|| {
                        super::suggestions::evidence::focus::advice(profile, &receipt["guidance"])
                    })
                    .flatten()
                    .ok_or_else(|| "定向练习回执不匹配，请核对待审题目。".to_string());
            }
            return Ok(format!(
                "已生成 {} 道待审题，逐题批准后才能组卷。",
                ids.len()
            ));
        }
    }
    Err("模型任务回执不匹配，请核对待审核列表。".into())
}
