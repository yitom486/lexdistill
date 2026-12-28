//! Apply each template action to the exact snapshot shown to the learner.
//! Never update the frozen runs or their attempts.
use super::{Catalog, Error, Language, PrepareError, decode, timestamp};
use crate::desktop::changed;
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, path::Path};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TemplateChange {
    Save {
        template: Value,
        previous: Option<Value>,
    },
    Copy {
        previous: Value,
        id: String,
    },
    Toggle {
        previous: Value,
        enabled: bool,
    },
    Delete {
        previous: Value,
    },
}

fn id(value: &Value) -> Result<&str, Error> {
    value["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(Error::Invalid)
}

impl Catalog {
    pub fn practice_templates(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Value>, PrepareError> {
        let db = self.checked_reader(path)?;
        self.template_rows(&db, user, lang, None)
            .map_err(Into::into)
    }

    pub(super) fn template_rows(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        key: Option<&str>,
    ) -> Result<Vec<Value>, Error> {
        self.filtered_templates(db, user, Some(lang), key, true)
    }

    pub(in crate::desktop) fn filtered_templates(
        &self,
        db: &Connection,
        user: &str,
        lang: Option<Language>,
        key: Option<&str>,
        include_disabled: bool,
    ) -> Result<Vec<Value>, Error> {
        let mut stmt = db.prepare(
            "SELECT id,name,enabled,revision,blocks_json,schedule_json,created_at,updated_at,language
             FROM practice_plan_templates WHERE user_id=?1 AND (?2 IS NULL OR language=?2)
             AND (?3 IS NULL OR id=?3) AND (?4 OR enabled=1) ORDER BY updated_at DESC",
        )?;
        let mut rows = stmt.query(params![
            user,
            lang.map(Language::code),
            key,
            include_disabled
        ])?;
        let mut list = Vec::new();
        while let Some(r) = rows.next()? {
            let mut row = json!({"id":r.get::<_,String>(0)?,"userId":user,"language":r.get::<_,String>(8)?,
                "name":r.get::<_,String>(1)?,"enabled":r.get::<_,i64>(2)?==1,"revision":r.get::<_,i64>(3)?,
                "blocks":decode(r.get(4)?)?,"createdAt":r.get::<_,String>(6)?,"updatedAt":r.get::<_,String>(7)?});
            // Legacy schedules that cannot be parsed mean daily in the existing reader.
            if let Some(raw) = r.get::<_, Option<String>>(5)?
                && let Ok(schedule) = self.evidence.parse("schedule", raw)
            {
                row["schedule"] = schedule;
            }
            self.evidence.validate("template", &row)?;
            list.push(row);
        }
        Ok(list)
    }

    pub(super) fn check_scope(&self, row: &Value, user: &str, lang: Language) -> Result<(), Error> {
        self.evidence.validate("template", row)?;
        if row["userId"] != user || row["language"] != lang.code() {
            return Err(Error::Invalid);
        }
        Ok(())
    }

    fn validate_template_write(&self, row: &Value) -> Result<(), Error> {
        if row["name"].as_str().is_none_or(|s| s.trim().is_empty()) {
            return Err(Error::Invalid);
        }
        self.validate_blocks(row)
    }

    pub(super) fn validate_blocks(&self, row: &Value) -> Result<(), Error> {
        self.evidence.validate("templateRules", row)?;
        let mut seen = HashSet::new();
        for block in row["blocks"].as_array().ok_or(Error::Invalid)? {
            if !seen.insert(id(block)?) {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }

    pub fn change_practice_template(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        change: TemplateChange,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let now = timestamp(ms)?;
        self.checked_write(path, user, |tx| {
            self.apply_template(tx, user, lang, change, &now)
        })
    }

    fn apply_template(
        &self,
        tx: &Connection,
        user: &str,
        lang: Language,
        change: TemplateChange,
        now: &str,
    ) -> Result<Value, Error> {
        let previous = match &change {
            TemplateChange::Save { previous, .. } => previous.as_ref(),
            TemplateChange::Copy { previous, .. }
            | TemplateChange::Delete { previous }
            | TemplateChange::Toggle { previous, .. } => Some(previous),
        };
        let current = if let Some(old) = previous {
            self.check_scope(old, user, lang)?;
            self.template_rows(tx, user, lang, Some(id(old)?))?.pop()
        } else {
            None
        };
        let (mut next, insert) = match &change {
            TemplateChange::Save { template, .. } => {
                self.check_scope(template, user, lang)?;
                let mut next = template.clone();
                let revision = template["revision"].as_i64().ok_or(Error::Invalid)?;
                if let Some(old) = previous {
                    if id(template)? != id(old)? || old["revision"] != revision {
                        return Err(Error::Stale);
                    }
                    next["createdAt"] = old["createdAt"].clone();
                } else if revision != 0 {
                    return Err(Error::Stale);
                }
                next["revision"] = json!(revision.checked_add(1).ok_or(Error::Invalid)?);
                (next, previous.is_none())
            }
            TemplateChange::Copy {
                previous,
                id: target,
            } => {
                if current.as_ref() != Some(previous) || target == id(previous)? {
                    return Err(Error::Stale);
                }
                self.validate_template_write(previous)?;
                let mut next = previous.clone();
                next["id"] = json!(target);
                next["name"] = json!(format!(
                    "{}（副本）",
                    previous["name"].as_str().ok_or(Error::Invalid)?
                ));
                next["revision"] = json!(1);
                next["enabled"] = json!(false);
                // A single destination id identifies a copy and all its blocks across retries.
                for (index, block) in next["blocks"]
                    .as_array_mut()
                    .ok_or(Error::Invalid)?
                    .iter_mut()
                    .enumerate()
                {
                    block["id"] = json!(format!("blk_{target}_{index}"));
                }
                (next, true)
            }
            TemplateChange::Toggle { previous, enabled } => {
                let mut next = previous.clone();
                next["enabled"] = json!(enabled);
                (next, false)
            }
            TemplateChange::Delete { previous } => {
                let key = id(previous)?;
                if let Some(existing) = current {
                    if existing != *previous {
                        return Err(Error::Stale);
                    }
                    changed(tx.execute(
                        "DELETE FROM practice_plan_templates
                             WHERE id=?1 AND user_id=?2 AND language=?3",
                        params![key, user, lang.code()],
                    )?)?;
                } else if tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM practice_plan_templates WHERE id=?1)",
                    [key],
                    |r| r.get(0),
                )? {
                    return Err(Error::Stale);
                }
                return Ok(json!({"id":key,"deleted":true}));
            }
        };
        let key = id(&next)?.to_owned();
        let existing = if insert {
            self.template_rows(tx, user, lang, Some(&key))?.pop()
        } else {
            current
        };
        if insert {
            next["createdAt"] = json!(now);
        }
        next["updatedAt"] = json!(now);
        self.check_scope(&next, user, lang)?;
        self.validate_template_write(&next)?;
        // A lost response must not advance another revision or create an extra copy.
        if let Some(actual) = &existing {
            let mut replay = next.clone();
            replay["updatedAt"] = actual["updatedAt"].clone();
            if insert {
                replay["createdAt"] = actual["createdAt"].clone();
            }
            if &replay == actual {
                return Ok(replay);
            }
        }
        if (insert && existing.is_some()) || (!insert && existing.as_ref() != previous) {
            return Err(Error::Stale);
        }
        if let TemplateChange::Toggle { enabled, .. } = change {
            // Do not reserialize legacy schedules or blocks when changing just the switch.
            changed(tx.execute(
                "UPDATE practice_plan_templates SET enabled=?4,updated_at=?5
                 WHERE id=?1 AND user_id=?2 AND language=?3",
                params![key, user, lang.code(), enabled, now],
            )?)?;
        } else {
            let sql = if insert {
                "INSERT INTO practice_plan_templates
                (id,user_id,language,name,enabled,revision,blocks_json,schedule_json,created_at,updated_at)
                VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"
            } else {
                "UPDATE practice_plan_templates SET name=?4,enabled=?5,revision=?6,blocks_json=?7,
                schedule_json=?8,updated_at=?10 WHERE id=?1 AND user_id=?2 AND language=?3 AND created_at=?9"
            };
            changed(tx.execute(
                sql,
                params![
                    key,
                    user,
                    lang.code(),
                    next["name"].as_str(),
                    next["enabled"].as_bool(),
                    next["revision"].as_i64(),
                    next["blocks"].to_string(),
                    next.get("schedule").map(Value::to_string),
                    next["createdAt"].as_str(),
                    now
                ],
            )?)?;
        }
        let stored = self
            .template_rows(tx, user, lang, Some(&key))?
            .pop()
            .ok_or(Error::Invalid)?;
        if stored != next {
            return Err(Error::Invalid);
        }
        Ok(stored)
    }
}
