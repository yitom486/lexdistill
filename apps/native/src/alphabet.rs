//! Character recall uses the same item identifiers and receipts as the shared curriculum.
mod guide;
use crate::{
    study::project,
    workspace::{Action, List, Route, Row, RowData, new_id},
};
use lexdistill_runtime::{OWNER, curriculum};
use lexdistill_storage::desktop::cards::Language;
use serde::Deserialize;
use serde_json::json;
use std::path::Path;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Kana {
    #[serde(rename = "type")]
    kind: String,
    row: String,
    col: String,
    audio_text: String,
    #[serde(default)]
    learning_guide: serde_json::Value,
    id: String,
    hiragana: String,
    katakana: String,
    romaji: String,
    mnemonic: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hangul {
    audio_text: String,
    id: String,
    jamo: String,
    name: String,
    romanization: String,
    mnemonic: Option<String>,
    #[serde(rename = "type")]
    kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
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
                    let group = match k.kind.as_str() {
                        "SEION" | "SPECIAL" => "清音与拨音",
                        "DAKUON" | "HANDAKUON" => "浊音与半浊音",
                        "YOON" => "拗音",
                        _ => "其他",
                    };
                    Row::new(k.hiragana, k.katakana)
                        .note(k.row)
                        .with_data(RowData::Glyph(
                            group,
                            ["あ段", "い段", "う段", "え段", "お段"]
                                .iter()
                                .position(|col| *col == k.col),
                        ))
                        .action("平假名", open(&k.id, "HIRAGANA"))
                        .action("片假名", open(&k.id, "KATAKANA"))
                })
                .collect();
            ("左侧平假名，右侧片假名。先回忆读音，再点字形核对。", rows)
        }
        Language::Ko => {
            let items: Vec<Hangul> = project(curriculum::curriculum_hangul(path, None)?)?;
            let rows = items
                .into_iter()
                .map(|h| {
                    let (group, line) = match h.kind.as_str() {
                        "CONSONANT" => ("辅音", "初声"),
                        "VOWEL" => ("元音", "基本元音"),
                        "YVOWEL" => ("元音", "带 y 音的元音"),
                        "COMPOUND" => ("元音", "复合元音"),
                        "CODA" => ("收音", "代表收音"),
                        _ => ("其他", "其他"),
                    };
                    Row::new(h.jamo, "")
                        .note(line)
                        .with_data(RowData::Glyph(group, None))
                        .action("核对读音", open(&h.id, &h.kind))
                })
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
    let guide = match lang {
        Language::Ja => {
            let kana: Vec<Kana> = project(curriculum::curriculum_kana(path, None)?)?;
            let k = kana.into_iter().find(|k| k.id == item.id).ok_or(stale)?;
            guide::Guide::kana(k, item.script == "HIRAGANA")
        }
        Language::Ko => {
            let items: Vec<Hangul> = project(curriculum::curriculum_hangul(path, None)?)?;
            let h = items
                .into_iter()
                .find(|h| h.id == item.id && h.kind == item.script)
                .ok_or(stale)?;
            guide::Guide::hangul(h)
        }
        Language::En => return Err(stale.into()),
    };
    let token = new_id();
    let mark = |correct| Action::Drill(item.clone(), token.clone(), correct);
    let row = Row::new(guide.glyph, guide.reading)
        .with_data(RowData::Pronunciation(guide.audio))
        .action("认读正确", mark(true))
        .action("需要复习", mark(false));
    Ok(List::new(
        "请根据刚才的回忆自评。返回字母表不会记录成绩。",
        "",
        std::iter::once(row).chain(guide.details).collect(),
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
    fn letter_study_embedded_guides_cover_each_script_and_syllable() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("test.db");
        profile::load(&db, Some(Language::Ja)).unwrap();
        let kana: Vec<Kana> = project(curriculum::curriculum_kana(&db, None).unwrap()).unwrap();
        assert!(kana.len() >= 104);
        for k in kana {
            for hira in [true, false] {
                let key = if hira { "hiragana" } else { "katakana" };
                let cue = k.learning_guide["scripts"][key]["recognitionCue"]
                    .as_str()
                    .unwrap();
                assert!(!cue.is_empty());
            }
        }
        profile::load(&db, Some(Language::Ko)).unwrap();
        let items: Vec<Hangul> =
            project(curriculum::curriculum_hangul(&db, None).unwrap()).unwrap();
        assert!(items.len() >= 42);
        for h in items {
            let coda = h.kind == "CODA";
            let g = guide::Guide::hangul(h);
            let ch = g.audio.chars().next().unwrap();
            assert!(('가'..='힣').contains(&ch));
            assert_eq!(!(ch as u32 - '가' as u32).is_multiple_of(28), coda);
            if g.glyph == "ㅇ" {
                assert_eq!(g.audio, if coda { "앙" } else { "아" });
                assert!(g.reading.contains(if coda { "ng" } else { "不发音" }));
            }
        }
    }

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
