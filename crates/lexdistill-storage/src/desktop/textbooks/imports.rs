//! Read saved import events from the Gateway's separate telemetry store.
//! Only the host can choose the database. Never create it or change its schema.
use super::{Catalog, Error, PrepareError};
use crate::desktop::cards::reader;
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{fs, path::Path};

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ImportRead {
    Events {
        trace_id: String,
        after: i64,
        first: Option<i64>,
        through: Option<i64>,
    },
    Detail {
        trace_id: String,
        sequence: i64,
    },
    History {
        document_id: String,
        before: Option<i64>,
    },
}

const MAX_SEQUENCE: i64 = 9_007_199_254_740_991;
enum Projection {
    History,
    Monitor,
    Detail,
}

const COLUMNS: &str = "sequence,user_id,trace_id,document_id,job_id,node_id,session_id,
    thread_id,attempt_id,call_id,category,name,occurred_at";

impl Catalog {
    pub fn import_history(
        &self,
        main: &Path,
        path: &Path,
        user: &str,
        request: ImportRead,
    ) -> Result<Value, PrepareError> {
        if user.trim().is_empty() || !fs::symlink_metadata(path)?.is_file() {
            return Err(Error::Invalid.into());
        }
        let mut db = reader(path)?;
        let tx = db.transaction()?;
        let data = match request {
            ImportRead::Events {
                trace_id,
                after,
                first,
                through,
            } => {
                if trace_id.trim().is_empty() || !(0..=MAX_SEQUENCE).contains(&after) {
                    return Err(Error::Invalid.into());
                }
                if let Some(first) = first {
                    if !(1..=after).contains(&first) {
                        return Err(Error::Invalid.into());
                    }
                    // Timeline events are append-only. Retention removes the oldest
                    // prefix, so two indexed seeks suffice to check the saved range.
                    let retained: bool = tx.query_row(
                        "SELECT coalesce((SELECT min(sequence) FROM otel_timeline_events
                            WHERE user_id=?1 AND trace_id=?2)=?3,0)
                         AND EXISTS(SELECT 1 FROM otel_timeline_events
                            WHERE user_id=?1 AND trace_id=?2 AND sequence=?4)",
                        params![user, trace_id, first, after],
                        |row| row.get(0),
                    )?;
                    if !retained {
                        return Ok(json!({"traceId":trace_id,"after":after,"reset":true}));
                    }
                }
                // A continuous import must not keep a page walk running indefinitely.
                let through = match through {
                    Some(end) => end,
                    None => tx.query_row(
                        "SELECT coalesce(max(sequence),?3) FROM otel_timeline_events
                        WHERE user_id=?1 AND trace_id=?2 AND sequence>?3",
                        params![user, trace_id, after],
                        |row| row.get(0),
                    )?,
                };
                if !(after..=MAX_SEQUENCE).contains(&through) {
                    return Err(Error::Invalid.into());
                }
                let rows = self.import_rows(
                    &tx,
                    "trace_id=?2 AND sequence>?3 AND sequence<=?4 ORDER BY sequence LIMIT 200",
                    params![user, trace_id, after, through],
                    Projection::Monitor,
                )?;
                let cursor = rows
                    .last()
                    .and_then(|r| r["sequence"].as_i64())
                    .unwrap_or(after);
                if cursor < through && rows.len() < 200 {
                    return Err(Error::Stale.into());
                }
                json!({"traceId":trace_id,"after":after,"through":through,"page":{"events":rows,"cursor":cursor}})
            }
            ImportRead::Detail { trace_id, sequence } => {
                if trace_id.trim().is_empty() || !(1..=MAX_SEQUENCE).contains(&sequence) {
                    return Err(Error::Invalid.into());
                }
                self.import_rows(
                    &tx,
                    "trace_id=?2 AND sequence=?3",
                    params![user, trace_id, sequence],
                    Projection::Detail,
                )?
                .pop()
                .ok_or(Error::NotFound)?
            }
            ImportRead::History {
                document_id,
                before,
            } => {
                if document_id.trim().is_empty()
                    || before.is_some_and(|n| !(1..=MAX_SEQUENCE).contains(&n))
                {
                    return Err(Error::Invalid.into());
                }
                let owned: bool = self.checked_reader(main)?.query_row(
                    "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1 AND user_id=?2)",
                    params![document_id, user],
                    |r| r.get(0),
                )?;
                if !owned {
                    return Err(Error::NotFound.into());
                }
                let mut rows = self.import_rows(
                    &tx,
                    "document_id=?2 AND sequence<?3 ORDER BY sequence DESC LIMIT 31",
                    params![user, document_id, before.unwrap_or(MAX_SEQUENCE + 1)],
                    Projection::History,
                )?;
                let more = rows.len() > 30;
                rows.truncate(30);
                json!({"documentId":document_id,"before":before,"events":rows,"hasMore":more})
            }
        };
        Ok(data)
    }

    fn import_rows(
        &self,
        db: &Connection,
        filter: &str,
        args: impl rusqlite::Params,
        mode: Projection,
    ) -> Result<Vec<Value>, Error> {
        // Omitted keys and explicit nulls have different meanings for the detail UI.
        let projection = match mode {
            Projection::History => "NULL",
            Projection::Monitor => {
                "CASE WHEN name IN ('failed','error','rejected') THEN detail_json END"
            }
            Projection::Detail => "detail_json",
        };
        let mut stmt = db.prepare(&format!(
            "SELECT {COLUMNS},{projection}
            FROM otel_timeline_events WHERE user_id=?1 AND {filter}"
        ))?;
        let mut rows = stmt.query(args)?;
        let mut events = Vec::new();
        while let Some(row) = rows.next()? {
            let sequence: i64 = row.get(0)?;
            if !(1..=MAX_SEQUENCE).contains(&sequence) {
                return Err(Error::Invalid);
            }
            let mut event = json!({
                "sequence":sequence, "userId":row.get::<_,String>(1)?, "traceId":row.get::<_,String>(2)?,
                "documentId":row.get::<_,Option<String>>(3)?, "jobId":row.get::<_,Option<String>>(4)?,
                "nodeId":row.get::<_,Option<String>>(5)?, "sessionId":row.get::<_,Option<String>>(6)?,
                "threadId":row.get::<_,Option<String>>(7)?, "attemptId":row.get::<_,Option<String>>(8)?,
                "callId":row.get::<_,Option<String>>(9)?, "category":row.get::<_,String>(10)?,
                "name":row.get::<_,String>(11)?, "occurredAt":row.get::<_,String>(12)?,
            });
            if let Some(raw) = row.get::<_, Option<String>>(13)? {
                event["detail"] = serde_json::from_str(&raw).map_err(|_| Error::Invalid)?;
            } else if matches!(mode, Projection::Detail) {
                return Err(Error::Invalid);
            }
            self.evidence.validate("importEvent", &event)?;
            events.push(event);
        }
        Ok(events)
    }
}
