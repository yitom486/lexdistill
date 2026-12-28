//! Assemble only empty, active, non-placement runs. A committed set is immutable,
//! even if a later request finds more material or the learner has levelled up.
use super::{Catalog, Error, Language, PrepareError, runs::is_placement, timestamp};
use crate::desktop::{changed, notebook::Gate};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub(super) struct Source<'a> {
    pub db: &'a Connection,
    pub catalog: &'a Catalog,
    pub user: &'a str,
    pub lang: Language,
    pub now: &'a str,
    pub gate: &'a Gate,
    pub locked: HashSet<String>,
}

#[derive(Default)]
struct Used {
    ids: HashSet<String>,
    content: HashSet<(String, String, String)>,
}

pub(super) struct Picks<'a> {
    used: &'a mut Used,
    pub block: &'a Value,
    pub formats: &'a Value,
    pub count: usize,
    items: Vec<Value>,
    pub lesson: bool,
    pub level: bool,
    pub study: bool,
}
pub(super) use crate::desktop::objective::field;
impl Picks<'_> {
    pub fn used_count(&self) -> usize {
        self.used.ids.len()
    }
    pub fn full(&self) -> bool {
        self.items.len() == self.count
    }
    pub fn take(&mut self, src: &Source<'_>, q: Value, from_card: bool) -> Result<(), Error> {
        let id = field(&q, "id")?;
        let skill = field(&q, "testedSkillId")?;
        let kind = field(self.block, "kind")?;
        let format = field(&q, "type")?;
        let body = q["reading"]["body"].as_str().unwrap_or_default().trim();
        if self.full() || self.used.ids.contains(id) {
            return Ok(());
        }
        if !from_card {
            if !self
                .formats
                .as_array()
                .ok_or(Error::Invalid)?
                .contains(&q["type"])
                || (matches!(kind, "READING" | "CLOZE") && body.is_empty())
                || (kind == "CLOZE" && skill != format!("{}.reading.cloze", src.prefix()))
                || (kind == "DICTATION" && format != "LISTENING_DICTATION")
                || (format == "LISTENING_DICTATION"
                    && field(&q["dictation"], "fullJapanese").is_err())
                || (kind != "CLOZE"
                    && self.block["skillIds"]
                        .as_array()
                        .is_some_and(|ids| !ids.is_empty() && !ids.contains(&q["testedSkillId"])))
            {
                return Ok(());
            }
            if src.locked.contains(skill) {
                self.lesson = true;
                return Ok(());
            }
            if src.gate.blocked.contains(skill)
                || q["difficultyTier"].as_i64().ok_or(Error::Invalid)? > src.gate.cap
            {
                self.level = true;
                return Ok(());
            }
        }
        let answer = field(&q, "correctAnswer")?.trim();
        let content = q["content"].as_str().ok_or(Error::Invalid)?.trim();
        let stem = if content.is_empty() {
            field(&q, "prompt")?.trim()
        } else {
            content
        };
        if format == "MULTIPLE_CHOICE" && q["options"].as_array().is_none_or(|o| o.len() < 2) {
            return Ok(());
        }
        if self
            .used
            .content
            .insert((body.into(), stem.into(), answer.into()))
        {
            self.used.ids.insert(id.into());
            self.items.push(q);
        }
        Ok(())
    }
    fn reason(&self) -> Option<&'static str> {
        if self.study {
            Some("NEED_STUDY")
        } else if self.lesson {
            Some("NEED_LESSON")
        } else if self.level {
            Some("LEVEL_GATE")
        } else {
            None
        }
    }
}

impl Catalog {
    pub fn assemble_practice_run(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        id: &str,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;
        self.checked_write(path, user, |db| {
            let run = self.frozen_run(db, user, lang, id)?;
            if run["status"] != "IN_PROGRESS"
                || run.get("completedAt").is_some()
                || is_placement(db, id)?
            {
                return Err(Error::Stale);
            }
            self.validate_blocks(&run)?;
            let specs = run["blocks"].as_array().ok_or(Error::Invalid)?;
            let mut existing = HashMap::new();
            let mut query = db.prepare(
                "SELECT block_id,id,grading_mode FROM practice_collections WHERE plan_run_id=?",
            )?;
            let mut rows = query.query([id])?;
            while let Some(r) = rows.next()? {
                if existing
                    .insert(
                        r.get::<_, String>(0)?,
                        (r.get::<_, String>(1)?, r.get::<_, String>(2)?),
                    )
                    .is_some()
                {
                    return Err(Error::Invalid);
                }
            }
            let replay = !existing.is_empty();
            let items = self.run_items(db, user, lang, id, None)?;
            if !replay
                && db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM practice_item_attempts WHERE run_id=?)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )?
            {
                return Err(Error::Stale);
            }
            let src = if replay {
                None
            } else {
                Some(Source {
                    db,
                    catalog: self,
                    user,
                    lang,
                    now: &now,
                    gate: self.question_gate(db, user, lang)?,
                    locked: self.locked_skills(db, user, lang)?,
                })
            };
            let mut used = Used::default();
            let (mut blocks, mut skipped, mut total) = (Vec::new(), Vec::new(), 0);
            for b in specs {
                let key = field(b, "id")?;
                let kind = field(b, "kind")?;
                let mode = field(b, "gradingMode")?;
                let count = b["count"].as_u64().ok_or(Error::Invalid)? as usize;
                let mut skip = json!({"blockId":key,"kind":kind});
                let (collection, n) = if let Some(src) = &src {
                    let formats = if b["questionFormats"]
                        .as_array()
                        .is_some_and(|v| !v.is_empty())
                    {
                        &b["questionFormats"]
                    } else {
                        &self.assembly["formats"][kind]
                    };
                    let mut picks = Picks {
                        block: b,
                        used: &mut used,
                        formats,
                        count,
                        items: vec![],
                        study: false,
                        level: false,
                        lesson: false,
                    };
                    src.collect(&mut picks)?;
                    if picks.items.is_empty() {
                        if let Some(reason) = picks.reason() {
                            skip["reason"] = json!(reason);
                        }
                        skipped.push(skip);
                        continue;
                    }
                    let collection = src.persist(id, b, &picks.items, total)?;
                    (collection, picks.items.len())
                } else if let Some((collection, stored_mode)) = existing.remove(key) {
                    let n = items.iter().filter(|i| i["blockId"] == key).count();
                    if stored_mode != mode || n == 0 || n > count {
                        return Err(Error::Invalid);
                    }
                    (collection, n)
                } else {
                    skipped.push(skip);
                    continue;
                };
                blocks.push(json!({"blockId":key,"collectionId":collection,"itemCount":n}));
                total += n;
            }
            if !existing.is_empty() || (replay && items.len() != total) {
                return Err(Error::Invalid);
            }
            Ok(json!({"run":run,"blocks":blocks,"totalItems":total,"skippedBlocks":skipped}))
        })
    }
}

impl Source<'_> {
    pub(super) fn persist(
        &self,
        run: &str,
        b: &Value,
        items: &[Value],
        offset: usize,
    ) -> Result<String, Error> {
        let col = format!("pcol_{:032x}", fastrand::u128(..));
        let title = format!(
            "练习运行 {} · {}",
            run.chars()
                .skip(run.chars().count().saturating_sub(6))
                .collect::<String>(),
            field(b, "kind")?
        );
        let block = field(b, "id")?;
        let mode = field(b, "gradingMode")?;
        changed(self.db.execute("INSERT INTO practice_collections(id,user_id,language,title,intent,plan_run_id,block_id,grading_mode,created_at)
          VALUES (?1,?2,?3,?4,'GENERATE_QUIZ',?5,?6,?7,?8)",params![col,self.user,self.lang.code(),title,run,block,mode,self.now])?)?;
        for (i, q) in items.iter().enumerate() {
            let id = format!("pitem_{:032x}", fastrand::u128(..));
            self.catalog.evidence.validate(
                "runItem",
                &json!({"itemId":id,"blockId":block,"gradingMode":mode,"question":q}),
            )?;
            // The Drizzle reader sorts by sort_order across all collections in the run.
            changed(self.db.execute("INSERT INTO practice_items(id,user_id,language,collection_id,question_json,skill_ids,sort_order,collected_at)
               VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",params![id,self.user,self.lang.code(),col,q.to_string(),json!([q["testedSkillId"]]).to_string(),(offset+i) as i64,self.now])?)?;
        }
        Ok(col)
    }
}
