//! Daily study reads one consistent snapshot. The catalog supplies course and JLPT rules.
use super::{Catalog, Language, PrepareError, Word};
use crate::desktop::progress;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

#[derive(Deserialize)]
pub(super) struct Rules {
    levels: Vec<String>,
    ceilings: HashMap<String, String>,
    days: u32,
    ratio: f64,
    units: Vec<Unit>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Unit {
    id: String,
    track: Language,
    group: Option<String>,
    take: Option<usize>,
    entry_ids: Option<Vec<String>>,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Order {
    Random,
    Sequential,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    lang: Language,
    count: usize,
    order: Order,
    bank_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    course_unit_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    user_id: String,
    request: Request,
    words: Vec<Word>,
    pick: Summary,
    locked: Option<Lock>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    bank_id: String,
    requested: usize,
    returned: usize,
    skipped_locked: usize,
    unlocked_jlpt_max: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Lock {
    required_jlpt: String,
    required_mastery: f64,
    current_mastery: f64,
}

#[derive(Debug, thiserror::Error)]
pub enum PickError {
    #[error("请选择有效的词库、数量与出词方式。")]
    Invalid,
    #[error("请选择当前语种的词汇单元。")]
    Unit,
    #[error("单元词汇所属词库尚未解锁，请先完成基础学习。")]
    Locked,
    #[error("无法读取本机词库或学习档案，请检查后重试。")]
    Store(#[from] PrepareError),
}

#[derive(Default)]
struct Gate {
    unlocked: Option<String>,
    filter: Option<Vec<String>>,
    mastery: HashMap<String, f64>,
}

#[derive(Serialize)]
pub(in crate::desktop) struct Mastery {
    jlpt: String,
    total: u32,
    stable: u32,
}

impl Rules {
    fn mastery(
        &self,
        db: &Connection,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Mastery>, PrepareError> {
        // Each vocabulary ID links to at most one vocabulary card for this owner.
        let mut stmt = db.prepare(
            "SELECT g.jlpt_level, COUNT(*),
               SUM(COALESCE(CAST(json_extract(f.fsrs,'$.stability') AS REAL),0) >= ?2)
             FROM global_vocabulary g LEFT JOIN flashcards f ON f.vocabulary_id=g.id
               AND f.user_id=g.user_id AND f.language=g.language AND f.type='VOCABULARY'
             WHERE g.user_id=?1 AND g.language=?3 AND g.jlpt_level IS NOT NULL AND g.jlpt_level<>''
             GROUP BY g.jlpt_level ORDER BY g.jlpt_level",
        )?;
        Ok(stmt
            .query_map(params![user, self.days, lang.code()], |row| {
                Ok(Mastery {
                    jlpt: row.get(0)?,
                    total: row.get(1)?,
                    stable: row.get(2)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?)
    }
    fn gate(&self, db: &Connection, user: &str, lang: Language) -> Result<Gate, PrepareError> {
        if lang != Language::Ja {
            return Ok(Gate::default());
        }
        // A missing language profile only inherits the primary row if it is active.
        let prefs = db
            .query_row(
                "SELECT learner_level,word_level_filter_json FROM learner_language_profiles
             WHERE user_id=?1 AND language='ja'
             UNION ALL SELECT learner_level,word_level_filter_json FROM learner_profiles
             WHERE user_id=?1 AND target_language='ja' LIMIT 1",
                [user],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
            )
            .optional()?
            .unwrap_or_else(|| ("NOVICE".into(), None));
        let mastery: HashMap<_, _> = self
            .mastery(db, user, lang)?
            .into_iter()
            .map(|row| (row.jlpt, f64::from(row.stable) / f64::from(row.total)))
            .collect();
        let level = if prefs.0.is_empty() {
            "BEGINNER"
        } else {
            &prefs.0
        };
        let mut index = self
            .ceilings
            .get(level)
            .and_then(|l| self.index(l))
            .unwrap_or(0);
        let ceiling = self.levels.get(index).ok_or(PrepareError::Catalog)?;
        if mastery.get(ceiling).is_some_and(|v| *v >= self.ratio) && index + 1 < self.levels.len() {
            index += 1;
        }
        Ok(Gate {
            unlocked: Some(self.levels[index].clone()),
            filter: progress::levels(prefs.1),
            mastery,
        })
    }

    fn index(&self, level: &str) -> Option<usize> {
        self.levels.iter().position(|l| l == level)
    }
}

impl Catalog {
    pub(in crate::desktop) fn vocabulary_mastery(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
    ) -> Result<Vec<Mastery>, PrepareError> {
        self.wordlists
            .rules
            .mastery(&self.checked_reader(path)?, user, lang)
    }

    pub fn daily_pick(
        &self,
        path: &Path,
        user: &str,
        request: Request,
    ) -> Result<Report, PickError> {
        if user.trim().is_empty()
            || request.bank_id.trim().is_empty()
            || !(1..=50).contains(&request.count)
        {
            return Err(PickError::Invalid);
        }
        let rules = &self.wordlists.rules;
        let unit = request
            .course_unit_id
            .as_ref()
            .map(|id| {
                rules
                    .units
                    .iter()
                    .find(|u| u.track == request.lang && u.id == *id)
                    .ok_or(PickError::Unit)
            })
            .transpose()?;
        let (groups, gate) = {
            let mut db = self.checked_reader(path)?;
            let tx = db.transaction().map_err(PrepareError::from)?;
            (
                self.read_groups(&tx, user, request.lang)?,
                rules.gate(&tx, user, request.lang)?,
            )
        };
        let bank = unit
            .and_then(|u| u.group.as_ref())
            .unwrap_or(&request.bank_id);
        let group = groups
            .iter()
            .find(|g| g.id == *bank)
            .ok_or(PickError::Invalid)?;
        let allowed = |level: Option<&str>| match (
            level.and_then(|l| rules.index(l)),
            gate.unlocked.as_deref().and_then(|l| rules.index(l)),
        ) {
            (Some(index), Some(max)) => index <= max,
            _ => true,
        };
        let included = |level: Option<&String>| {
            level.is_none_or(|l| gate.filter.as_ref().is_none_or(|f| f.contains(l)))
        };
        let mut pick = Summary {
            bank_id: group.id.clone(),
            requested: request.count,
            returned: 0,
            skipped_locked: 0,
            unlocked_jlpt_max: gate.unlocked.clone(),
        };
        if let Some(level) = group.jlpt.as_deref().filter(|l| !allowed(Some(l))) {
            pick.skipped_locked = group.words.len();
            let locked = Lock {
                required_jlpt: level.into(),
                required_mastery: rules.ratio,
                current_mastery: gate.mastery.get(level).copied().unwrap_or(0.0),
            };
            return Ok(Report {
                user_id: user.into(),
                request,
                words: vec![],
                pick,
                locked: Some(locked),
            });
        }

        let mut pool = if let Some(ids) = unit.and_then(|u| u.entry_ids.as_ref()) {
            // A greeting unit may span several banks. Check each source before filtering.
            let mut by_id = HashMap::new();
            for source in &groups {
                for word in source.words.iter().filter(|w| ids.contains(&w.entry_id)) {
                    if !allowed(source.jlpt.as_deref()) {
                        return Err(PickError::Locked);
                    }
                    if included(source.jlpt.as_ref()) {
                        by_id.insert(&word.entry_id, word);
                    }
                }
            }
            ids.iter()
                .filter_map(|id| by_id.get(id).copied())
                .collect::<Vec<_>>()
        } else {
            let mut words = group.words.iter().collect::<Vec<_>>();
            if let Some(unit) = unit {
                words.sort_by_key(|w| &w.entry_id);
                if let Some(limit) = unit.take {
                    words.truncate(limit);
                }
            }
            words
        };
        if pool.iter().any(|w| !w.studied) {
            pool.retain(|w| !w.studied);
        }
        pool.retain(|w| included(w.jlpt.as_ref()));
        let kept = pool.len();
        pool.retain(|w| allowed(w.jlpt.as_deref()));
        pick.skipped_locked = kept - pool.len();
        if request.order == Order::Random {
            fastrand::shuffle(&mut pool);
        }
        pool.truncate(request.count);
        pick.returned = pool.len();
        let words = pool
            .into_iter()
            .cloned()
            .map(|mut w| {
                w.card_id = None;
                w
            })
            .collect();
        Ok(Report {
            user_id: user.into(),
            request,
            words,
            pick,
            locked: None,
        })
    }
}
