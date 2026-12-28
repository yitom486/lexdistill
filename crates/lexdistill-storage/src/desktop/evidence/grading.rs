//! Model invocations stay outside SQLite. The host owns the durable grading receipts.
use super::*;
use crate::desktop::{changed, objective::Progress, timestamp};
use rusqlite::{OptionalExtension, Transaction};
mod writing;
pub(super) use writing::WritingMeta;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Grading {
    Writing(writing::Writing),
    Bank(generation::BankGrade),
}

impl Catalog {
    pub(in crate::desktop) fn grade_request(
        &self,
        path: &Path,
        user: &str,
        query: Grading,
        ms: i64,
    ) -> Result<Value, PrepareError> {
        self.checked_write(path, user, |tx| {
            let data = match query {
                Grading::Bank(input) => input.apply(&self.evidence, tx, user, ms)?,
                Grading::Writing(input) => input.apply(&self.evidence, tx, user, ms)?,
            };
            Ok(json!({"operation":"studyGrading","userId":user,"data":data}))
        })
    }
}
