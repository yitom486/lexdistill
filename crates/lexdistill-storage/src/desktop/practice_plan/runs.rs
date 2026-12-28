//! Practice runs and subjective drafts share the existing Gateway tables.
//! Run IDs belong to a start action, so replaying it cannot freeze a newer template.
use super::{Catalog, Error, Language, PrepareError, omit_nulls, timestamp};
use crate::desktop::changed;
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartRun {
    id: String,
    template: Option<Value>,
    blocks: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveDraft {
    run_id: String,
    item_id: String,
    previous: Option<Value>,
    user_answer: String,
}

pub(super) fn is_placement(db: &Connection, run: &str) -> Result<bool, Error> {
    Ok(db.query_row(
        "SELECT EXISTS (SELECT 1 FROM placement_exams WHERE run_id=?)",
        [run],
        |r| r.get(0),
    )?)
}

impl Catalog {
    pub fn start_practice_run(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: StartRun,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        let StartRun {
            id,
            template,
            blocks,
        } = request;
        if !id.starts_with("prun_")
            || id.len() <= 5
            || id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err(Error::Invalid.into());
        }
        let now = timestamp(ms)?;
        let (template_id, revision, blocks) = match (&template, blocks) {
            (Some(t), None) => {
                self.check_scope(t, user, lang)?;
                if t["enabled"] != true {
                    return Err(Error::Stale.into());
                }
                (
                    t["id"].as_str(),
                    t["revision"].as_i64(),
                    t["blocks"].clone(),
                )
            }
            (None, Some(blocks)) => (None, None, blocks),
            _ => return Err(Error::Invalid.into()),
        };
        let run = omit_nulls(json!({
            "id":id,"userId":user,"language":lang,"status":"IN_PROGRESS","blocks":blocks,
            "templateId":template_id,"templateRevision":revision,"startedAt":now,"createdAt":now
        }));
        self.evidence.validate("run", &run)?;
        self.validate_blocks(&run)?;
        self.checked_write(path, user, |tx| {
            self.insert_run(tx, user, lang, run, template.as_ref())
        })
    }

    pub(super) fn insert_run(
        &self,
        tx: &Connection,
        user: &str,
        lang: Language,
        mut run: Value,
        template: Option<&Value>,
    ) -> Result<Value, Error> {
        let id = run["id"].as_str().ok_or(Error::Invalid)?.to_owned();
        let template_id = run["templateId"].as_str();
        let revision = run["templateRevision"].as_i64();
        let now = run["createdAt"].as_str();

        if is_placement(tx, &id)? {
            return Err(Error::Stale);
        }
        let exists: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM practice_plan_runs WHERE id=?)",
            [&id],
            |r| r.get(0),
        )?;
        if exists {
            let stored = self.frozen_run(tx, user, lang, &id)?;
            run["startedAt"] = stored["startedAt"].clone();
            run["createdAt"] = stored["createdAt"].clone();
            return if stored == run {
                Ok(stored)
            } else {
                Err(Error::Stale)
            };
        }
        if let Some(expected) = template {
            let actual = self
                .template_rows(tx, user, lang, template_id)?
                .pop()
                .ok_or(Error::Stale)?;
            if *expected != actual {
                return Err(Error::Stale);
            }
        }
        // An orphaned item or attempt must never be adopted by a new run.
        let orphan: bool = tx.query_row(
            "SELECT EXISTS (SELECT 1 FROM practice_collections WHERE plan_run_id=?1)
                  OR EXISTS (SELECT 1 FROM practice_item_attempts WHERE run_id=?1)",
            [&id],
            |r| r.get(0),
        )?;
        if orphan {
            return Err(Error::Stale);
        }
        changed(tx.execute(
                "INSERT INTO practice_plan_runs (id,user_id,language,template_id,template_revision,
                 blocks_json,status,started_at,created_at) VALUES (?1,?2,?3,?4,?5,?6,'IN_PROGRESS',?7,?7)",
                params![id,user,lang.code(),template_id,revision,run["blocks"].to_string(),now],
            )?)?;
        if self.frozen_run(tx, user, lang, &id)? != run {
            return Err(Error::Invalid);
        }
        Ok(run)
    }

    pub fn save_practice_draft(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        request: SaveDraft,
    ) -> Result<Value, PrepareError> {
        self.checked_write(path, user, |tx| self.persist_draft(tx, user, lang, request))
    }

    fn persist_draft(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
        request: SaveDraft,
    ) -> Result<Value, Error> {
        let SaveDraft {
            run_id,
            item_id,
            previous,
            user_answer,
        } = request;
        let run = self.frozen_run(db, user, lang, &run_id)?;
        if run["status"] != "IN_PROGRESS"
            || run.get("completedAt").is_some()
            || is_placement(db, &run_id)?
        {
            return Err(Error::Stale);
        }
        let item = self
            .run_items(db, user, lang, &run_id, Some(&item_id))?
            .pop()
            .ok_or(Error::Stale)?;
        let block = run["blocks"]
            .as_array()
            .ok_or(Error::Invalid)?
            .iter()
            .find(|b| b["id"] == item["blockId"])
            .ok_or(Error::Invalid)?;
        if block["gradingMode"] != item["gradingMode"]
            || item["gradingMode"] == "AUTO_IMMEDIATE"
            || !matches!(
                item["question"]["type"].as_str(),
                Some("TRANSLATION" | "LISTENING_DICTATION")
            )
        {
            return Err(Error::Invalid);
        }
        let latest = || -> Result<Option<Value>, Error> {
            Ok(self.latest_attempts(db, &run_id, Some(&item_id))?.pop())
        };
        let current = latest()?;
        if let Some(row) = &current {
            if !matches!(row["status"].as_str(), Some("DRAFT" | "PENDING"))
                || ["submittedAt", "gradedAt", "gradingResult"]
                    .iter()
                    .any(|k| row.get(k).is_some())
                || (row["blockId"] != "" && row["blockId"] != item["blockId"])
            {
                return Err(Error::Stale);
            }
            if row["status"] == "DRAFT" && row["userAnswer"] == user_answer {
                return Ok(row.clone());
            }
        }
        if current != previous {
            return Err(Error::Stale);
        }
        if let Some(row) = current {
            changed(db.execute(
                "UPDATE practice_item_attempts SET user_answer=?1,status='DRAFT'
                 WHERE id=?2 AND run_id=?3 AND item_id=?4 AND status IN ('PENDING','DRAFT')",
                params![user_answer, row["id"].as_str(), run_id, item_id],
            )?)?;
        } else {
            let id = format!("patt_{:032x}", fastrand::u128(..));
            changed(db.execute(
                "INSERT INTO practice_item_attempts (id,run_id,block_id,item_id,status,user_answer,attempt_no,submission_kind)
                 VALUES (?1,?2,?3,?4,'DRAFT',?5,1,'INDEPENDENT')",
                params![id,run_id,item["blockId"].as_str(),item_id,user_answer],
            )?)?;
        }
        let saved = latest()?.ok_or(Error::Invalid)?;
        if saved["userAnswer"] != user_answer || saved["status"] != "DRAFT" {
            return Err(Error::Invalid);
        }
        Ok(saved)
    }
}
