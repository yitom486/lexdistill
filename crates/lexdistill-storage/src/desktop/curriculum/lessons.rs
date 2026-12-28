use super::{Catalog, PrepareError};
use crate::desktop::{Error, cards::Language, timestamp};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

#[derive(Clone, Deserialize, Serialize)]
struct Section {
    heading: String,
    body: Vec<String>,
}
#[derive(Clone, Deserialize, Serialize)]
struct Example {
    ja: String,
    #[serde(default)]
    reading: String,
    #[serde(default)]
    zh: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
struct Body {
    sections: Vec<Section>,
    examples: Vec<Example>,
    pitfall: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Content {
    skill_id: String,
    language: Language,
    min_level: String,
    title: String,
    summary: String,
    #[serde(flatten)]
    body: Body,
    sort_order: i64,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lesson {
    #[serde(flatten)]
    content: Content,
    completed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Completion {
    skill_id: String,
    completed_at: String,
}
impl Catalog {
    fn content(&self, db: &Connection, lang: Language) -> Result<Vec<Content>, Error> {
        if !db.query_row("SELECT EXISTS(SELECT 1 FROM curriculum_lessons)", [], |r| {
            r.get::<_, bool>(0)
        })? {
            let mut rows: Vec<_> = self
                .curriculum
                .lessons
                .iter()
                .filter(|l| l.language == lang)
                .cloned()
                .collect();
            rows.sort_by_key(|l| l.sort_order);
            return Ok(rows);
        }
        let mut q = db.prepare(
            "SELECT id,min_level,title,summary,body_json,sort_order
            FROM curriculum_lessons WHERE language=?1 ORDER BY sort_order",
        )?;
        Ok(q.query_map([lang.code()], |r| {
            let level: String = r.get(1)?;
            Ok(Content {
                skill_id: r.get(0)?,
                language: lang,
                min_level: match level.as_str() {
                    "BEGINNER" | "INTERMEDIATE" | "ADVANCED" => level,
                    _ => "NOVICE".into(),
                },
                title: r.get(2)?,
                summary: r.get(3)?,
                body: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
                sort_order: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
    }
    pub(in crate::desktop) fn locked_skills(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
    ) -> Result<std::collections::HashSet<String>, Error> {
        let mut locked: std::collections::HashSet<_> = self
            .content(db, lang)?
            .into_iter()
            .map(|c| c.skill_id)
            .collect();
        let mut query = db.prepare("SELECT skill_id FROM lesson_progress WHERE user_id=?1")?;
        for id in query.query_map([user], |r| r.get::<_, String>(0))? {
            locked.remove(&id?);
        }
        Ok(locked)
    }
    pub fn lessons(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Lesson>, PrepareError> {
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let mut done = tx
            .prepare("SELECT skill_id,completed_at FROM lesson_progress WHERE user_id=?1")?
            .query_map([user], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        Ok(self
            .content(&tx, lang)?
            .into_iter()
            .map(|content| {
                let completed_at = done.remove(&content.skill_id);
                Lesson {
                    content,
                    completed: completed_at.is_some(),
                    completed_at,
                }
            })
            .collect())
    }
    pub fn complete_lesson(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        skill: &str,
        now: i64,
    ) -> Result<Completion, PrepareError> {
        let skill = skill.trim();
        self.checked_write(path, user, |tx| {
            if skill.is_empty() || !self.content(tx, lang)?.iter().any(|l| l.skill_id == skill) {
                return Err(Error::NotFound);
            }
            tx.execute(
                "INSERT INTO lesson_progress(user_id,skill_id,completed_at) VALUES(?1,?2,?3)
                ON CONFLICT(user_id,skill_id) DO NOTHING",
                params![user, skill, timestamp(now)?],
            )?;
            let completed_at = tx.query_row(
                "SELECT completed_at FROM lesson_progress WHERE user_id=?1 AND skill_id=?2",
                params![user, skill],
                |r| r.get(0),
            )?;
            Ok(Completion {
                skill_id: skill.into(),
                completed_at,
            })
        })
    }
}
