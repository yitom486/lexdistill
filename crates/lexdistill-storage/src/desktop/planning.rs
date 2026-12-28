//! Desktop learning reads that can also initialize a profile or freeze progress.
mod daily;
pub use daily::StepCommand;
pub use warmup::WarmupCommand;
mod route;
pub use route::Route;
mod signals;
mod templates;
mod warmup;
use super::{
    Error,
    activity::ensure_profiles,
    cards::Language,
    catalog::{Catalog, PrepareError},
    timestamp,
};
use rusqlite::{Transaction, params};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::Path};

#[derive(Deserialize)]
pub(super) struct Resources {
    hints: HashMap<String, String>,
    exams: HashMap<String, bool>,
    units: Vec<route::Unit>,
    bank: warmup::Bank,
}

#[derive(Serialize)]
pub struct Level {
    level: String,
    hint: String,
}

impl Catalog {
    pub fn level_info(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        now: i64,
    ) -> Result<Level, PrepareError> {
        self.checked_write(path, user, |tx| {
            ensure_profiles(tx, user, lang.code(), &timestamp(now)?)?;
            let level: String = tx.query_row(
                "SELECT learner_level
             FROM learner_language_profiles
             WHERE user_id=?1
             AND language=?2",
                params![user, lang.code()],
                |r| r.get(0),
            )?;
            let hint = self
                .planning
                .hints
                .get(&level)
                .ok_or(Error::Invalid)?
                .clone();
            Ok(Level { level, hint })
        })
    }

    pub fn course_route(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        now: i64,
    ) -> Result<Route, PrepareError> {
        self.checked_write(path, user, |tx| {
            self.planning.route(tx, user, lang, Some(&timestamp(now)?))
        })
    }
}
