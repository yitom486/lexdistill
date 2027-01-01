use crate::{
    study::project,
    workspace::{Action, List, Route, Row, RowData},
};
use lexdistill_runtime::review;
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use std::path::Path;

fn label(word: String, reading: Option<String>) -> String {
    match reading {
        Some(r) if !r.is_empty() && r != word => format!("{word}    {r}"),
        _ => word,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(alias = "entryId")]
    id: String,
    headword: String,
    reading: Option<String>,
    meanings: Vec<String>,
    source_label: String,
    license_note: Option<String>,
    collected: Option<bool>,
    part_of_speech: Option<String>,
    romanization: Option<String>,
    pronunciation: Option<serde_json::Value>,
    jlpt: Option<String>,
    inflection_note: Option<String>,
}
impl Entry {
    fn row(self, group: &str) -> Row {
        let origin = self.license_note.as_deref().unwrap_or(group);
        let collected = self.collected == Some(true);
        let reading = self
            .reading
            .filter(|r| !r.is_empty() && r != &self.headword);
        let info = [
            self.part_of_speech.map(|pos| {
                if !self.id.starts_with("oewn-2025:") {
                    return pos;
                }
                match pos.as_str() {
                    "n" => "名词".into(),
                    "v" => "动词".into(),
                    "a" | "s" => "形容词".into(),
                    "r" => "副词".into(),
                    _ => pos,
                }
            }),
            self.jlpt,
            self.romanization,
            self.pronunciation
                .as_ref()
                .and_then(|v| v.get("ipa")?.as_str())
                .filter(|s| !s.is_empty() && s.len() <= 256 && !s.chars().any(char::is_control))
                .map(|s| format!("IPA {s}")),
            self.inflection_note,
        ]
        .into_iter()
        .flatten()
        .filter(|s| !s.trim().is_empty() && s != &self.headword && Some(s) != reading.as_ref())
        .collect::<Vec<_>>()
        .join("  ·  ");
        let row = Row::new(self.headword, self.meanings.join(" · "))
            .with_data(RowData::Word {
                id: self.id.clone(),
                reading,
                collected,
                info,
            })
            .note(format!("{}   {}", self.source_label, origin));
        if collected {
            row
        } else {
            row.action("收藏", Action::Collect(self.id))
        }
    }
}

pub fn wordlists(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Groups {
        groups: Vec<Group>,
    }
    #[derive(Deserialize)]
    struct Group {
        title: String,
        words: Vec<Entry>,
    }
    let (report, pack) = lexdistill_runtime::catalog()?
        .wordlists_with_core(path, lexdistill_runtime::OWNER, lang)
        .map_err(|_| "本机单词表读取失败，请检查学习库。")?;
    let report: Groups = project(report)?;
    let mut rows = vec![];
    use lexdistill_storage::desktop::wordlists::everyday;
    for group in report.groups {
        for (i, word) in group.words.into_iter().enumerate() {
            let label = if everyday::is_entry(&word.id) {
                everyday::TOPICS
                    .get(i / everyday::PER_TOPIC)
                    .copied()
                    .ok_or("核心词包主题不完整。")?
            } else {
                &group.title
            };
            rows.push(word.row(label));
        }
    }
    let mut list = List::new(
        format!("{} 个词条 · 收藏后可在复习中学习", rows.len()),
        "当前语种暂无单词表。",
        rows,
    );
    list.core = Some(pack);
    list.page_size = everyday::PER_TOPIC;
    Ok(list)
}

pub fn unit(path: &Path, lang: Language, id: &str, count: u32) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Groups {
        groups: Vec<Bank>,
    }
    #[derive(Deserialize)]
    struct Bank {
        id: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Pick {
        user_id: String,
        request: serde_json::Value,
        words: Vec<Entry>,
        locked: Option<Lock>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Lock {
        required_jlpt: String,
    }

    // The unit can override the starting bank or span several sources.
    let groups: Groups = project(review::wordlists(path, lang)?)?;
    let first = groups.groups.first().ok_or("请先为当前语种安装词库。")?;
    let request = serde_json::json!({"lang":lang,"count":count,"order":"sequential","courseUnitId":id,"bankId":first.id});
    let picked: Pick = project(review::daily_pick(path, project(&request)?)?)?;
    if picked.user_id != lexdistill_runtime::OWNER
        || picked.request != request
        || picked.words.len() > count as usize
    {
        return Err("单元词汇与当前计划不符。".into());
    }
    if let Some(lock) = picked.locked {
        return Err(format!("请先解锁 {} 词汇。", lock.required_jlpt));
    }
    let rows = picked.words.into_iter().map(|w| w.row("本单元")).collect();
    Ok(List::new(
        "单元词汇   ·   收藏后请到本地复习巩固。",
        "当前单元暂无可学词汇。",
        rows,
    ))
}

pub fn lookup(path: &Path, lang: Language, query: &str) -> Result<List, String> {
    matches_list(
        path,
        lang,
        query,
        review::dictionary_lookup(path, lang, query.to_owned())?,
    )
}

pub fn search_and_record(
    path: &Path,
    lang: Language,
    query: &str,
    id: &str,
) -> Result<List, String> {
    use lexdistill_runtime::{OWNER, catalog, now};
    let request = project(serde_json::json!({"language":lang,"query":query,"actionId":id}))?;
    let result = catalog()?
        .full_lookup(path, OWNER, request, now()?)
        .map_err(|_| "查词或保存记录失败，请检查词语长度（1 到 64 个字符）和学习库。")?;
    matches_list(path, lang, query, result).map_err(|e| format!("查词记录已保存。{e}"))
}

fn matches_list(
    path: &Path,
    lang: Language,
    query: &str,
    reply: impl serde::Serialize,
) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Matches {
        language: Language,
        kind: String,
        entries: Vec<Entry>,
    }
    let report: Matches = project(reply)?;
    if report.language != lang {
        return Err("查词结果与当前语种不符。".into());
    }
    let ids = report
        .entries
        .iter()
        .map(|e| e.id.as_str())
        .collect::<Vec<_>>();
    let collected = lexdistill_runtime::catalog()?
        .collected_dictionary_ids(path, lexdistill_runtime::OWNER, lang, &ids)
        .map_err(|_| "无法核对词条收藏状态，请刷新。")?;
    let (prefix, empty) = if report.kind == "meaning" {
        (
            "中文反查  ·  ",
            "未匹配到中文释义，试试更短的中文词语，或在词典管理中启用三语包。",
        )
    } else {
        ("", "本机词典未匹配到词条，可尝试原形。")
    };
    List::new(
        format!("{prefix}“{}”  ·  {} 条结果", query, report.entries.len()),
        empty,
        report
            .entries
            .into_iter()
            .map(|mut entry| {
                entry.collected = Some(collected.contains(&entry.id));
                entry.row("")
            })
            .collect(),
    )
    .with_dictionary(path, lang)
}

pub fn vocabulary(
    path: &Path,
    lang: Language,
    index: usize,
    collected: Option<bool>,
) -> Result<List, String> {
    let report = review::vocabulary_page(
        path,
        lang,
        lexdistill_storage::desktop::vocabulary::page::Request {
            index,
            collected,
            limit: crate::workspace::PAGE,
        },
    )?;
    let rows = report
        .entries
        .into_iter()
        .map(|w| {
            let reading = (!w.reading.is_empty() && w.reading != w.word).then_some(w.reading);
            let row = Row::new(w.word, w.meaning).with_data(RowData::Word {
                id: w.id.clone(),
                reading,
                collected: w.collected,
                info: String::new(),
            });
            if w.collected {
                row
            } else {
                row.action("加入复习", Action::AddWord(w.id))
            }
        })
        .collect();
    let mut list = List::new("从本地教材中整理的词语", "当前语种还没有教材词汇。", rows);
    list.counts = Some(report.counts);
    Ok(list)
}

pub fn drafts(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Report {
        drafts: Vec<Draft>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Draft {
        id: String,
        headword: String,
        reading: Option<String>,
        meanings: Vec<String>,
        updated_at: String,
    }
    let report: Report = project(review::card_drafts(path, lang)?)?;
    let rows = report
        .drafts
        .into_iter()
        .map(|w| {
            Row::new(label(w.headword, w.reading), w.meanings.join(" · "))
                .action("确认收录", Action::Accept(w.id, w.updated_at))
        })
        .collect();
    Ok(List::new("待确认的词卡", "暂无待确认的生词草稿。", rows))
}

/// The preview and the editable lesson use exactly the same excerpts.
pub fn recent_practice(path: &Path, lang: Language) -> Result<String, String> {
    let entries: Vec<Entry> = project(
        lexdistill_runtime::catalog()?
            .recent_dictionary_practice(path, lexdistill_runtime::OWNER, lang)
            .map_err(|_| "无法读取本机查词记录，请稍后重试。")?,
    )?;
    if entries.is_empty() {
        return Err(
            "最近没有可用的词条。请在「本地查词」中完整查询一个单词或读音，再来练习。".into(),
        );
    }
    let mut lines = Vec::new();
    for entry in entries {
        let term = label(entry.headword, entry.reading);
        let meaning = entry
            .meanings
            .iter()
            .find(|m| !m.trim().is_empty())
            .ok_or("词典释义为空。")?;
        let mut line = format!("{term} · {meaning}")
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if let Some((cut, _)) = line.char_indices().nth(150) {
            line.truncate(cut);
            line.push('…');
        }
        lines.push(line);
    }
    Ok(lines.join("\n"))
}

pub fn lookups(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Report {
        items: Vec<Search>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Search {
        query: String,
        hit_count: u32,
        created_at: String,
    }
    let report: Report = project(review::dictionary_history(path, lang, 50)?)?;
    let rows = report
        .items
        .into_iter()
        .map(|s| {
            Row::new(&s.query, format!("{} 条结果", s.hit_count))
                .note(s.created_at)
                .action("再查一次", Action::Open(Route::Search(s.query)))
        })
        .collect();
    Ok(List::new(
        "学习库中最近 50 条查词记录",
        "还没有已保存的查词记录。",
        rows,
    ))
}

pub fn encounters(path: &Path, lang: Language) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Report {
        terms: Vec<Term>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Term {
        headword: String,
        reading: Option<String>,
        exposure_count: u32,
        lookup_count: u32,
        read_count: u32,
    }
    let report: Report = project(review::encountered_terms(path, lang, 50)?)?;
    let rows = report
        .terms
        .into_iter()
        .map(|s| {
            Row::new(
                label(s.headword.clone(), s.reading),
                format!(
                    "相遇 {} 次   ·   查词 {} 次   ·   阅读 {} 次",
                    s.exposure_count, s.lookup_count, s.read_count
                ),
            )
            .action("查词", Action::Open(Route::Search(s.headword)))
        })
        .collect();
    Ok(List::new("最近相遇的 50 个词语", "暂时没有相遇词。", rows))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn course_words_obey_the_unit_language_and_count() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("words.db");
        crate::profile::load(&path, Some(Language::Ja)).unwrap();
        assert_eq!(
            unit(&path, Language::Ja, "ja-u-words1", 3)
                .unwrap()
                .rows
                .len(),
            3
        );
        assert!(unit(&path, Language::En, "ja-u-words1", 3).is_err());
    }
}
