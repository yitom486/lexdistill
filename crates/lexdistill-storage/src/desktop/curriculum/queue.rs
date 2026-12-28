use super::{Catalog, Kana, PrepareError};
use crate::desktop::{Error, Schedule, millis};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Script {
    Hiragana,
    Katakana,
    Romaji,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Queue {
    types: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kana_ids: Option<Vec<String>>,
    script_type: Script,
    limit: usize,
}

// Same tiers and tie breaks as learner-core/selectAdaptiveKanaIds.
// Only rank the existing schedules. Opening a queue never updates FSRS.
fn priority(sort_order: i64, memory: Option<&(Schedule, u32)>, now: i64) -> f64 {
    let Some((state, errors)) = memory.filter(|(s, _)| s.reps > 0) else {
        return 4_000_000.0 - sort_order.min(100_000) as f64;
    };
    let due = millis(&state.due_at).unwrap_or(now);
    let delta = (now as f64 - due as f64) / 3_600_000.0;
    let overdue = delta.clamp(0.0, 100_000.0);
    if *errors > 0 {
        return 6_000_000.0
            + f64::from(*errors) * 100_000.0
            + f64::from(state.lapses) * 10_000.0
            + overdue;
    }
    if state.lapses > 0 {
        return 5_000_000.0
            + if due <= now {
                overdue
            } else {
                100_000.0 / (1.0 - delta)
            };
    }
    if due <= now {
        return 3_000_000.0 + overdue;
    }
    let ahead = (-delta).min(100_000.0);
    if state.reps < 3 {
        2_000_000.0 - f64::from(state.reps) * 10_000.0 - ahead
    } else {
        1_000_000.0 - ahead
    }
}
impl Catalog {
    pub fn kana_queue(
        &self,
        path: &Path,
        user: &str,
        req: &Queue,
        now: i64,
    ) -> Result<Vec<Kana>, PrepareError> {
        if req.types.len() > 5 || req.kana_ids.as_ref().is_some_and(|ids| ids.len() > 104) {
            return Err(Error::Invalid.into());
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let script = match req.script_type {
            Script::Hiragana => "HIRAGANA",
            Script::Katakana => "KATAKANA",
            Script::Romaji => "ROMAJI",
        };
        let mut q = tx.prepare(
            "SELECT kana_id,fsrs_json,consecutive_errors FROM kana_practice_states
            WHERE user_id=?1 AND script_type=?2",
        )?;
        let mut rows = q.query(params![user, script])?;
        let mut memories = HashMap::new();
        while let Some(r) = rows.next()? {
            if let Ok(state) = serde_json::from_str::<Schedule>(&r.get::<_, String>(1)?) {
                memories.insert(
                    r.get::<_, String>(0)?,
                    (state, r.get::<_, u32>(2).unwrap_or_default()),
                );
            }
        }
        let mut items: Vec<_> = self
            .kana_rows(&tx)?
            .into_iter()
            .filter(|k| {
                (req.types.is_empty() || req.types.contains(&k.kind))
                    && req.kana_ids.as_ref().is_none_or(|ids| ids.contains(&k.id))
            })
            .map(|k| (priority(k.sort_order, memories.get(&k.id), now), k))
            .collect();
        items.sort_by(|(a, left), (b, right)| {
            b.total_cmp(a)
                .then(left.sort_order.cmp(&right.sort_order))
                .then(left.id.cmp(&right.id))
        });
        if req.limit > 0 {
            items.truncate(req.limit.min(104));
        }
        Ok(items.into_iter().map(|(_, k)| k).collect())
    }
}
