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
}
impl Entry {
    fn row(self, group: &str) -> Row {
        let origin = self.license_note.as_deref().unwrap_or(group);
        let collected = self.collected == Some(true);
        let reading = self
            .reading
            .filter(|r| !r.is_empty() && r != &self.headword);
        let row = Row::new(self.headword, self.meanings.join(" · "))
            .with_data(RowData::Word { reading, collected })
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
    let report: Groups = project(review::wordlists(path, lang)?)?;
    let mut rows = vec![];
    for group in report.groups {
        rows.extend(group.words.into_iter().map(|word| word.row(&group.title)));
    }
    Ok(List::new(
        format!("{} 个词条 · 收藏后可在复习中学习", rows.len()),
        "当前语种暂无单词表。",
        rows,
    ))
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
    matches_list(lang, query, result)
}

fn matches_list(lang: Language, query: &str, reply: impl serde::Serialize) -> Result<List, String> {
    #[derive(Deserialize)]
    struct Matches {
        language: Language,
        entries: Vec<Entry>,
    }
    let report: Matches = project(reply)?;
    if report.language != lang {
        return Err("查词结果与当前语种不符。".into());
    }
    Ok(List::new(
        format!("“{}”  ·  {} 条结果", query, report.entries.len()),
        "本机词典未匹配到词条，可尝试原形。",
        report
            .entries
            .into_iter()
            .map(|entry| entry.row(""))
            .collect(),
    ))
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
                reading,
                collected: w.collected,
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
