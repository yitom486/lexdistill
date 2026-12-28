use super::{Deserialize, Error, Language, Resources, Serialize, Transaction, params};
use rusqlite::OptionalExtension;
use serde_json::json;
use std::collections::HashSet;

#[derive(Deserialize, Serialize, Clone)]
pub(super) struct Unit {
    pub id: String,
    track: Language,
    stage: u8,
    order: u32,
    kind: String,
    pub title: String,
    pub summary: String,
    requires: Vec<String>,
    evidence: Rule,
    pub activity: Activity,
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Activity {
    pub plan_kind: String,
    pub navigate_to: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_count: Option<u32>,
}
#[derive(Deserialize, Serialize, Clone)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
enum Rule {
    KanaCoverage {
        kana_ids: Vec<String>,
        min_ok: usize,
    },
    WordsStudied {
        #[serde(skip_serializing_if = "Option::is_none")]
        group: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        take: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        entry_ids: Option<Vec<String>>,
        min_studied: usize,
    },
    ExamPass {
        target_level: String,
    },
    QuizSkill {
        skill_id: String,
        min_attempts: u32,
        min_accuracy: f64,
    },
    LessonPlusQuiz {
        skill_id: String,
        min_attempts: u32,
        min_accuracy: f64,
    },
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub(super) units: Vec<Item>,
    next_up_id: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Item {
    pub unit: Unit,
    pub status: &'static str,
    pub progress: String,
    needs_review: bool,
}

struct Evidence {
    kana: HashSet<String>,
    stale: HashSet<String>,
    words: HashSet<String>,
}
fn coverage(n: usize, goal: usize, review: bool) -> (bool, String, bool) {
    (n >= goal, format!("{}/{goal}", n.min(goal)), review)
}
impl Evidence {
    fn load(tx: &Transaction<'_>, user: &str, lang: Language) -> Result<Self, Error> {
        let mut kana = HashSet::new();
        let mut stale = HashSet::new();
        if lang == Language::Ja {
            let mut stmt = tx.prepare(
                "SELECT kana_id,consecutive_errors,fsrs_json
             FROM kana_practice_states
             WHERE user_id=?",
            )?;
            let mut rows = stmt.query([user])?;
            while let Some(r) = rows.next()? {
                if r.get::<_, u32>(1)? > 0 {
                    stale.insert(r.get(0)?);
                } else if repeated(&r.get::<_, String>(2)?) {
                    kana.insert(r.get(0)?);
                }
            }
        }
        let mut words = HashSet::new();
        let mut stmt = tx.prepare(
            "SELECT source_entry_id,fsrs
             FROM flashcards
             WHERE user_id=?1
             AND language=?2
             AND studied_at IS NOT NULL
             AND source_entry_id IS NOT NULL",
        )?;
        let mut rows = stmt.query(params![user, lang.code()])?;
        while let Some(r) = rows.next()? {
            if repeated(&r.get::<_, String>(1)?) {
                words.insert(r.get(0)?);
            }
        }
        Ok(Self { kana, stale, words })
    }
    fn progress(
        &self,
        tx: &Transaction<'_>,
        user: &str,
        unit: &Unit,
    ) -> Result<(bool, String, bool), Error> {
        let lang = unit.track.code();
        Ok(match &unit.evidence {
            Rule::KanaCoverage { kana_ids, min_ok } => coverage(
                kana_ids.iter().filter(|id| self.kana.contains(*id)).count(),
                *min_ok,
                kana_ids.iter().any(|id| self.stale.contains(id)),
            ),
            Rule::WordsStudied {
                group,
                take,
                entry_ids,
                min_studied,
            } => {
                let n = if let Some(ids) = entry_ids {
                    ids.iter().filter(|id| self.words.contains(*id)).count()
                } else {
                    let pattern = match group.as_deref() {
                        Some("ja-n5-core") => "n5_ja_*",
                        Some("ko-starter") => "starter_ko_*",
                        Some("en-starter") => "starter_en_*",
                        _ => return Err(Error::Invalid),
                    };
                    let mut stmt = tx.prepare(
                        "SELECT id
             FROM local_dictionary_entries
             WHERE language=?1
             AND id GLOB ?2
             ORDER BY id
             LIMIT ?3",
                    )?;
                    let mut rows = stmt.query(params![lang, pattern, take.unwrap_or(100000)])?;
                    let mut n = 0;
                    while let Some(row) = rows.next()? {
                        n += usize::from(self.words.contains(&row.get::<_, String>(0)?));
                    }
                    n
                };
                coverage(n, *min_studied, false)
            }
            Rule::ExamPass { target_level } => {
                let done: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1
             FROM placement_exams
             WHERE user_id=?
             AND language=?
             AND target_level=?
             AND status='passed')",
                    params![user, lang, target_level],
                    |r| r.get(0),
                )?;
                (done, if done { "已通过" } else { "未通过" }.into(), false)
            }
            Rule::LessonPlusQuiz {
                skill_id,
                min_attempts,
                min_accuracy,
            }
            | Rule::QuizSkill {
                skill_id,
                min_attempts,
                min_accuracy,
            } => {
                let stale = tx
                    .query_row(
                        "SELECT consecutive_errors>0
             FROM skill_metrics
             WHERE user_id=?
             AND language=?
             AND skill_id=?",
                        params![user, lang, skill_id],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(false);
                let lesson = matches!(unit.evidence, Rule::LessonPlusQuiz { .. });
                if lesson
                    && !tx.query_row(
                        "SELECT EXISTS(SELECT 1
             FROM lesson_progress
             WHERE user_id=?
             AND skill_id=?)",
                        params![user, skill_id],
                        |r| r.get::<_, bool>(0),
                    )?
                {
                    return Ok((false, "讲义未学".into(), stale));
                }
                let (n, c): (u32, u32) = tx.query_row(
                    "SELECT count(*),coalesce(sum(is_correct),0)
             FROM quiz_attempts
             WHERE user_id=?
             AND language=?
             AND tested_skill_id=?",
                    params![user, lang, skill_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let acc = f64::from(c) / f64::from(n.max(1));
                let done = n >= *min_attempts && acc >= *min_accuracy;
                let text = if lesson {
                    format!("已学·测验 {n}/{min_attempts} 题")
                } else if n == 0 {
                    "0 题".into()
                } else {
                    format!("{n} 题 · {}%", (acc * 100.).round())
                };
                (done, text, stale)
            }
        })
    }
}
fn repeated(raw: &str) -> bool {
    #[derive(Deserialize)]
    struct Memory {
        reps: f64,
    }
    serde_json::from_str::<Memory>(raw).is_ok_and(|m| m.reps >= 2.)
}

impl Resources {
    pub(super) fn route(
        &self,
        tx: &Transaction<'_>,
        user: &str,
        lang: Language,
        record_at: Option<&str>,
    ) -> Result<Route, Error> {
        let mut stmt = tx.prepare(
            "SELECT unit_id
             FROM unit_progress
             WHERE user_id=?
             AND status='mastered'",
        )?;
        let recorded = stmt
            .query_map([user], |r| r.get::<_, String>(0))?
            .collect::<Result<HashSet<_>, _>>()?;
        let evidence = Evidence::load(tx, user, lang)?;
        let mut mastered = recorded.clone();
        let mut evaluated = vec![];
        for unit in self.units.iter().filter(|u| u.track == lang) {
            evaluated.push((unit, evidence.progress(tx, user, unit)?));
        }
        // Resolve the entire chain even if a prerequisite follows its dependent in display order.
        loop {
            let before = mastered.len();
            for (unit, (done, _, _)) in &evaluated {
                if *done && unit.requires.iter().all(|id| mastered.contains(id)) {
                    mastered.insert(unit.id.clone());
                }
            }
            if mastered.len() == before {
                break;
            }
        }
        let mut units = vec![];
        for (unit, (_, progress, stale)) in evaluated {
            let n = unit
                .requires
                .iter()
                .filter(|id| mastered.contains(*id))
                .count();
            let total = unit.requires.len();
            let (status, progress, needs_review) = if mastered.contains(&unit.id) {
                let label = if recorded.contains(&unit.id) {
                    "已掌握"
                } else {
                    if let Some(iso) = record_at {
                        let data = json!({"progress":"已达标","at":iso});
                        super::super::changed(tx.execute(
                            "INSERT INTO unit_progress(user_id,unit_id,status,evidence_json,
             updated_at)
             VALUES(?1,?2,'mastered',?3,?4)
             ON CONFLICT(user_id,unit_id) DO UPDATE
             SET status='mastered',evidence_json=excluded.evidence_json,
             updated_at=excluded.updated_at",
                            params![user, unit.id, data.to_string(), iso],
                        )?)?;
                    }
                    "已达标"
                };
                ("mastered", label.into(), stale)
            } else if n < total {
                ("locked", format!("前置 {n}/{total}"), false)
            } else {
                ("available", progress, false)
            };
            units.push(Item {
                unit: unit.clone(),
                status,
                progress,
                needs_review,
            });
        }
        let next_up_id = units
            .iter()
            .find(|u| u.status == "available")
            .map(|u| u.unit.id.clone());
        Ok(Route { units, next_up_id })
    }
}
