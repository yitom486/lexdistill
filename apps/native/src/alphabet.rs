//! Character recall uses the same item identifiers and receipts as the shared curriculum.
use crate::{
    study::project,
    workspace::{Action, List, Route, Row, new_id},
};
use lexdistill_runtime::{OWNER, curriculum};
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;

#[derive(Deserialize)]
struct Kana {
    id: String,
    hiragana: String,
    katakana: String,
    romaji: String,
    mnemonic: Option<String>,
}
#[derive(Deserialize)]
struct Hangul {
    id: String,
    jamo: String,
    name: String,
    romanization: String,
    mnemonic: Option<String>,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Letter {
    id: String,
    script: String,
}

fn open(id: &str, script: &str) -> Action {
    Action::Open(Route::Letter(Letter {
        id: id.to_owned(),
        script: script.to_owned(),
    }))
}

impl Letter {
    fn language(&self) -> Result<Language, String> {
        match self.script.as_str() {
            "HIRAGANA" | "KATAKANA" => Ok(Language::Ja),
            "CONSONANT" | "VOWEL" | "YVOWEL" | "COMPOUND" | "CODA" => Ok(Language::Ko),
            _ => Err("字母类型暂不支持。".into()),
        }
    }
}

pub fn chart(path: &Path, lang: Language) -> Result<List, String> {
    let (description, rows) = match lang {
        Language::Ja => {
            let kana: Vec<Kana> = project(curriculum::curriculum_kana(path, None)?)?;
            let rows = kana
                .into_iter()
                .map(|k| {
                    Row::new(format!("{}     {}", k.hiragana, k.katakana), "")
                        .action("平假名", open(&k.id, "HIRAGANA"))
                        .action("片假名", open(&k.id, "KATAKANA"))
                })
                .collect();
            ("假名认读   ·   先回忆读音，再选择要核对的字形。", rows)
        }
        Language::Ko => {
            let items: Vec<Hangul> = project(curriculum::curriculum_hangul(path, None)?)?;
            let rows = items
                .into_iter()
                .map(|h| Row::new(h.jamo, "").action("核对读音", open(&h.id, &h.kind)))
                .collect();
            ("谚文认读   ·   先回忆读音，再核对答案。", rows)
        }
        Language::En => return Err("当前语种没有假名或谚文课程。".into()),
    };
    Ok(List::new(description, "当前语种没有可练习的字母。", rows))
}

pub fn answer(path: &Path, lang: Language, item: &Letter) -> Result<List, String> {
    let stale = "字母与当前课程不符，请重新打开。";
    if item.language()? != lang {
        return Err(stale.into());
    }
    let (glyph, reading, mnemonic) = match lang {
        Language::Ja => {
            let kana: Vec<Kana> = project(curriculum::curriculum_kana(path, None)?)?;
            let k = kana.into_iter().find(|k| k.id == item.id).ok_or(stale)?;
            (
                if item.script == "HIRAGANA" {
                    k.hiragana
                } else {
                    k.katakana
                },
                k.romaji,
                k.mnemonic,
            )
        }
        Language::Ko => {
            let items: Vec<Hangul> = project(curriculum::curriculum_hangul(path, None)?)?;
            let h = items
                .into_iter()
                .find(|h| h.id == item.id && h.kind == item.script)
                .ok_or(stale)?;
            (
                h.jamo,
                format!("{}   {}", h.name, h.romanization),
                h.mnemonic,
            )
        }
        Language::En => return Err(stale.into()),
    };
    let token = new_id();
    let mark = |correct| Action::Drill(item.clone(), token.clone(), correct);
    let row = Row::new(
        format!("{glyph}     {reading}"),
        mnemonic.unwrap_or_default(),
    )
    .action("认读正确", mark(true))
    .action("需要复习", mark(false));
    Ok(List::new(
        "请根据刚才的回忆自评。返回字母表不会记录成绩。",
        "",
        vec![row],
    ))
}

pub fn record(
    path: &Path,
    lang: Language,
    item: Letter,
    token: String,
    correct: bool,
) -> Result<&'static str, String> {
    if item.language()? != lang {
        return Err("字母与当前档案不符。".into());
    }
    let answer =
        json!({"itemId":item.id,"scriptType":item.script,"requestId":token,"isCorrect":correct});
    let receipt: serde_json::Value = project(curriculum::record_drill(path, project(&answer)?)?)?;
    if receipt["success"] != true
        || receipt["userId"] != OWNER
        || receipt["language"] != json!(lang)
        || receipt["answer"] != answer
    {
        return Err("认读回执与本次作答不符，请检查学习记录。".into());
    }
    Ok("已记录本次认读自评")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{profile, workspace::Write};
    #[test]
    fn reading_a_letter_is_free_and_self_assessment_is_scoped_and_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("letters.db");
        for (lang, other) in [(Language::Ja, Language::Ko), (Language::Ko, Language::Ja)] {
            profile::load(&db, Some(lang)).unwrap();
            let chart = chart(&db, lang).unwrap();
            let row = &chart.rows[0];
            for (_, action) in &row.actions {
                let Action::Open(Route::Letter(item)) = action else {
                    panic!()
                };
                let check = answer(&db, lang, item).unwrap();
                assert!(answer(&db, other, item).is_err());
                let actions = &check.rows[0].actions;
                let grade = || Write::Row(actions[0].1.clone());
                assert!(grade().commit(&db, other).is_err());
                grade().commit(&db, lang).unwrap();
                grade().commit(&db, lang).unwrap();
                assert!(Write::Row(actions[1].1.clone()).commit(&db, lang).is_err());
            }
            assert_eq!(
                profile::load(&db, Some(lang))
                    .unwrap()
                    .daily_task
                    .quizzes_count,
                row.actions.len() as u32
            );
        }
    }
}
