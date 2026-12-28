//! Local template generation. A preview only reads. Collection writes use the
//! same connection for checking lesson locks, building questions and saving.
use super::{
    Catalog, Error, Language, PrepareError,
    assembly::field,
    sources::{content_templates, template_question},
    timestamp,
};
use crate::desktop::{
    evidence::{hash, prefix},
    notebook::{Collection, Pool},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Quiz,
    Writing,
    Dictation,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContentRequest {
    request_id: String,
    kind: Kind,
    language: Language,
    skill_id: Option<String>,
    format: Option<String>,
    genre: Option<String>,
    count: u8,
    difficulty: u8,
    collect: bool,
    collection_title: Option<String>,
}

impl ContentRequest {
    fn templates(
        &self,
        catalog: &Catalog,
        db: &Connection,
        skill: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        let (action, format) = match self.kind {
            Kind::Quiz => ("generate_quiz", self.format.as_deref()),
            Kind::Writing => ("generate_writing_prompt", None),
            Kind::Dictation => ("dictation", Some("LISTENING_DICTATION")),
        };
        let mut rows = content_templates(catalog, db, self.language.code(), action)?;
        if let Some(format) = format {
            rows.retain(|r| r["format"] == format);
        }
        let genre = self.genre.as_deref().unwrap_or("translation");
        if self.kind == Kind::Writing && rows.iter().any(|r| r["genre"] == genre) {
            rows.retain(|r| r["genre"] == genre);
        }
        if let Some(skill) = skill {
            if rows.iter().any(|r| r["skillId"] == skill) {
                rows.retain(|r| r["skillId"] == skill);
            } else if skill.contains("particle") {
                let particle = |r: &Value| {
                    r["skillId"]
                        .as_str()
                        .is_some_and(|s| s.contains("particle"))
                };
                if rows.iter().any(particle) {
                    rows.retain(particle);
                }
            }
        }
        Ok(rows)
    }

    fn build(
        &self,
        catalog: &Catalog,
        db: &Connection,
        user: &str,
        now: &str,
    ) -> Result<Value, Error> {
        let lang = self.language;
        let auto = self.kind == Kind::Quiz && self.skill_id.is_none();
        let mut skill = self.skill_id.as_deref();
        let mut level = i64::from(self.difficulty);
        let mut note = String::new();
        let gate = if auto {
            let gate = catalog.question_gate(db, user, lang)?;
            let locks = catalog.locked_skills(db, user, lang)?;
            let defaults = catalog.assembly["skills"][lang.code()]
                .as_array()
                .ok_or(Error::Invalid)?;
            let picked = defaults
                .iter()
                .filter_map(Value::as_str)
                .find(|s| !gate.blocked.contains(*s) && !locks.contains(*s))
                .ok_or(Error::NotFound)?;
            if defaults.first().and_then(Value::as_str) != Some(picked) {
                note = format!("（系统默认考点超纲或讲义未学，已降级为基础考点 {picked}）");
            }
            skill = Some(picked);
            level = level.min(gate.cap);
            Some((gate, locks))
        } else {
            None
        };
        let templates = self.templates(catalog, db, skill)?;
        let key = hash((user, self))?;
        let mut ids = Vec::new();
        let mut questions = Vec::new();
        let mut extras = Vec::new();
        let genre = self.genre.as_deref().unwrap_or("translation");
        let (action, stem) = match self.kind {
            Kind::Quiz => ("generate_quiz", "q_dyn"),
            Kind::Writing => ("generate_writing_prompt", "write"),
            Kind::Dictation => ("dictation", "dict"),
        };
        let limit = if self.kind == Kind::Writing {
            usize::from(self.count)
        } else {
            templates.len().min(usize::from(self.count))
        };
        for (index, row) in templates.iter().cycle().take(limit).enumerate() {
            let mut q = template_question(action, &row["payload"]);
            if !q.is_object() {
                return Err(Error::Invalid);
            }
            let id = format!("{stem}_{key}_{index}");
            q["id"] = json!(id);
            q["difficultyTier"] = json!(level);
            if let Some(skill) = skill
                && match self.kind {
                    Kind::Quiz => skill.contains("particle") || field(&q, "testedSkillId").is_err(),
                    Kind::Writing => index == 0,
                    Kind::Dictation => true,
                }
            {
                q["testedSkillId"] = json!(skill);
            }
            let actual = field(&q, "testedSkillId")?;
            if !actual.starts_with(&format!("{}.", prefix(lang))) {
                return Err(Error::Invalid);
            }
            if let Some((gate, locked)) = &gate
                && (gate.blocked.contains(actual) || locked.contains(actual))
            {
                continue;
            }
            catalog.evidence.validate("coachQuestion", &q)?;
            field(&q, "correctAnswer")?;
            field(&q, "prompt")?;
            if self.kind != Kind::Quiz {
                let mut extra = match self.kind {
                    Kind::Writing => row["payload"]["prompt"].clone(),
                    _ => row["payload"]["item"].clone(),
                };
                if !extra.is_object() {
                    return Err(Error::Invalid);
                }
                extra["id"] = json!(id);
                extra["testedSkillId"] = json!(actual);
                if self.kind == Kind::Writing {
                    let label = match genre {
                        "email" => Some("邮件写作"),
                        "diary" => Some("日记体"),
                        "news_response" => Some("读后续写"),
                        _ => None,
                    };
                    if let Some(label) = label {
                        extra["category"] = json!(format!("{label} · Lv.{level}"));
                    }
                    strings(
                        &extra,
                        &[
                            "chinesePrompt",
                            "category",
                            "standardAnswer",
                            "contextHint",
                            "grammarFocus",
                        ],
                    )?;
                } else {
                    strings(
                        &extra,
                        &[
                            "sourceLesson",
                            "speaker",
                            "fullJapanese",
                            "chinese",
                            "blankPrompt",
                            "clozeDisplay",
                            "targetWord",
                            "furiganaHint",
                            "categoryTag",
                            "grammarExplanation",
                        ],
                    )?;
                }
                extras.push(extra);
            }
            let template = field(row, "id")?;
            if !ids.contains(&template) {
                ids.push(template);
            }
            questions.push(q);
        }
        let n = questions.len();
        if n == 0 {
            return Err(Error::NotFound);
        }
        let summary = match self.kind {
            Kind::Quiz => format!(
                "已从内容库组出 {n} 道自适应练习题（{}）。{note}",
                skill.ok_or(Error::Invalid)?
            ),
            Kind::Writing => format!("已按体裁「{genre}」从内容库载入 {n} 道写作/翻译题干。"),
            Kind::Dictation => format!("已从内容库组出 {n} 道挖词听写题。"),
        };
        let mut out = json!({"userId":user,"requestId":self.request_id,"language":lang,"kind":self.kind,"questions":questions,"summary":summary});
        match self.kind {
            Kind::Writing => out["writingPrompts"] = json!(extras),
            Kind::Dictation => out["dictationItems"] = json!(extras),
            Kind::Quiz => {}
        }
        if self.collect {
            let collection = format!("pcol_content_{}", self.request_id);
            let action = if self.kind == Kind::Writing {
                "generate_writing_prompt"
            } else {
                "generate_quiz"
            };
            let title = match &self.collection_title {
                Some(title) => title.clone(),
                None => {
                    // A retry after midnight still refers to the original set.
                    let day = db
                        .query_row(
                            "SELECT substr(created_at,1,10) FROM practice_collections
                         WHERE id=? AND user_id=? AND language=?",
                            params![collection, user, lang.code()],
                            |row| row.get::<_, String>(0),
                        )
                        .optional()?;
                    format!("练习 · {action} · {}", day.as_deref().unwrap_or(&now[..10]))
                }
            };
            let source = format!(
                "{};template:{}",
                self.skill_id.as_deref().unwrap_or("auto"),
                ids.join(",")
            );
            let category = if self.kind == Kind::Writing {
                ""
            } else {
                "learning.content 自适应组卷"
            };
            Collection {
                id: &collection,
                key: &key,
                title: &title,
                source: &source,
                language: lang,
                pool: Pool::Content(category),
            }
            .store(db, user, &questions, now)?;
            out["collectionId"] = json!(collection);
            out["summary"] = json!(format!("{summary} 已收入练习队列「{title}」。"));
        }
        Ok(out)
    }
}
fn strings(data: &Value, keys: &[&str]) -> Result<(), Error> {
    if keys.iter().all(|key| data[key].is_string()) {
        Ok(())
    } else {
        Err(Error::Invalid)
    }
}

impl Catalog {
    pub fn generate_content(
        &self,
        path: &Path,
        user: &str,
        request: ContentRequest,
        now: i64,
    ) -> Result<Value, PrepareError> {
        self.evidence
            .validate("textbookRequestId", &json!(request.request_id))?;
        if !(1..=20).contains(&request.count)
            || !(1..=5).contains(&request.difficulty)
            || request.skill_id.as_deref().is_some_and(|s| {
                s.len() > 256 || !s.starts_with(&format!("{}.", prefix(request.language)))
            })
            || request
                .collection_title
                .as_deref()
                .is_some_and(|s| s.trim().is_empty() || s.len() > 2048)
            || request.genre.as_deref().is_some_and(|s| s.len() > 128)
        {
            return Err(Error::Invalid.into());
        }
        let time = timestamp(now)?;
        if request.collect {
            self.checked_write(path, user, |tx| request.build(self, tx, user, &time))
        } else {
            let mut db = self.checked_reader(path)?;
            let tx = db.transaction()?;
            Ok(request.build(self, &tx, user, &time)?)
        }
    }
}
