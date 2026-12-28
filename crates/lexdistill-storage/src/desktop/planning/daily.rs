use super::super::changed;
use super::{
    Catalog, Error, Language, Path, PrepareError, ensure_profiles, params,
    route::Route,
    signals::Signals,
    templates::{Step, templates},
    timestamp,
};
use chrono::{DateTime, NaiveDate};
use rusqlite::OptionalExtension;
use serde_json::{Value, json};
use std::collections::HashSet;

struct Stored {
    id: String,
    created: String,
    steps: String,
    completed: String,
    warmup: Option<String>,
}

fn overlay(step: &Step, route: &Route, s: &Signals, completed: &[String]) -> Result<Value, Error> {
    let unit = step
        .course_unit_id
        .as_deref()
        .or_else(|| step.id.strip_prefix("step_unit_"));
    if let Some(id) = unit {
        let item = route
            .units
            .iter()
            .find(|u| u.unit.id == id)
            .ok_or(Error::Invalid)?;
        let mut view = json!(Step::unit(&item.unit));
        view["id"] = json!(step.id);
        view["progressText"] = json!(item.progress);
        view["currentCount"] = json!(0);
        view["done"] = json!(item.status == "mastered");
        return Ok(view);
    }
    let a = &s.activity;
    let count = match step.kind.as_str() {
        "CARDS" | "NEW_WORDS" => a.cards,
        "ALPHABET" => a.alphabet,
        "READING" => a.reading,
        "MISTAKES" => a.mistakes,
        "GRAMMAR" => step
            .skill_id
            .as_ref()
            .map_or(a.quizzes, |id| s.attempts.get(id).copied().unwrap_or(0)),
        "QUIZ" => a.quizzes,
        "PRACTICE_PLAN" => s.practice.map_or(0, |p| p.0),
        _ => return Err(Error::Invalid),
    };
    let done = completed.contains(&step.id)
        || match step.kind.as_str() {
            "MISTAKES" => count > 0 || s.mistakes == 0,
            "PRACTICE_PLAN" => s.practice.is_some_and(|(_, total)| count >= total),
            _ => count >= step.target_count.unwrap_or(1).max(1),
        };
    let mut view = json!(step);
    view["done"] = json!(done);
    view["currentCount"] = json!(count);
    Ok(view)
}
#[derive(super::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StepCommand {
    language: Language,
    date: String,
    plan_id: String,
    step_id: String,
}

pub(super) fn plan_date(raw: &str) -> Result<NaiveDate, Error> {
    raw.parse::<NaiveDate>()
        .ok()
        .filter(|d| d.to_string() == raw && raw.len() == 10)
        .ok_or(Error::Invalid)
}
fn today(now: i64) -> Result<NaiveDate, Error> {
    Ok(DateTime::from_timestamp_millis(now)
        .ok_or(Error::Invalid)?
        .date_naive())
}

#[derive(Clone, Copy)]
enum Action<'a> {
    Preview,
    Save,
    Complete {
        plan_id: Option<&'a str>,
        step_id: &'a str,
    },
}

impl Catalog {
    // The coach can check off a step directly from an unsaved preview.
    // Resolve the profile and validate the step in the same snapshot as the write.
    pub(in crate::desktop) fn coach_daily(
        &self,
        path: &Path,
        user: &str,
        requested: Option<Language>,
        date: Option<&str>,
        step_id: Option<&str>,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let day = date.map(plan_date).transpose()?.unwrap_or(today(now)?);
        let language = |tx: &super::Transaction<'_>| -> Result<Language, Error> {
            match requested {
                Some(lang) => Ok(lang),
                None => Ok(super::super::progress::active(tx, user)?.unwrap_or(Language::En)),
            }
        };
        if let Some(step_id) = step_id {
            if step_id.trim().is_empty() {
                return Err(Error::Invalid.into());
            }
            return self.checked_write(path, user, |tx| {
                let plan = self.hydrate(
                    tx,
                    user,
                    language(tx)?,
                    day,
                    now,
                    Action::Complete {
                        plan_id: None,
                        step_id,
                    },
                )?;
                // Reject before commit if the reply cannot fit the private desktop frame.
                if plan.to_string().len() > 2 * 1024 * 1024 - 16 * 1024 {
                    return Err(Error::Invalid);
                }
                Ok(plan)
            });
        }
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        self.check(&tx)?;
        let plan = self.hydrate(&tx, user, language(&tx)?, day, now, Action::Preview)?;
        tx.commit()?;
        Ok(plan)
    }

    pub fn daily_plan(
        &self,
        path: &Path,
        user: &str,
        lang: Language,
        date: Option<&str>,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let day = match date {
            Some(raw) => plan_date(raw)?,
            None => today(now)?,
        };
        self.checked_write(path, user, |tx| {
            self.hydrate(tx, user, lang, day, now, Action::Save)
        })
    }

    pub fn complete_plan_step(
        &self,
        path: &Path,
        user: &str,
        command: StepCommand,
        now: i64,
    ) -> Result<Value, PrepareError> {
        let day = plan_date(&command.date)?;
        if command.plan_id.trim().is_empty() || command.step_id.trim().is_empty() {
            return Err(Error::Invalid.into());
        }
        self.checked_write(path, user, |tx| {
            self.hydrate(
                tx,
                user,
                command.language,
                day,
                now,
                Action::Complete {
                    plan_id: Some(&command.plan_id),
                    step_id: &command.step_id,
                },
            )
        })
    }

    fn hydrate(
        &self,
        tx: &super::Transaction<'_>,
        user: &str,
        lang: Language,
        day: NaiveDate,
        now: i64,
        action: Action<'_>,
    ) -> Result<Value, Error> {
        let today = today(now)?;
        let date = day.to_string();
        let iso = timestamp(now)?;
        let persist = !matches!(action, Action::Preview);
        let starter_due = if persist {
            ensure_profiles(tx, user, lang.code(), &iso)?;
            self.seed(tx, user, lang, now).map_err(|err| match err {
                PrepareError::Sql(e) => Error::Database(e),
                PrepareError::Storage(e) => e,
                _ => Error::Invalid,
            })?;
            0
        } else {
            self.starter_due(tx, user, lang)?
        };
        let route = self
            .planning
            .route(tx, user, lang, persist.then_some(iso.as_str()))?;
        let signals = Signals::read(tx, user, lang, &date, &iso, starter_due)?;
        if !self.planning.hints.contains_key(&signals.level) {
            return Err(Error::Invalid);
        }
        let old = tx
            .query_row(
                "SELECT id,created_at,steps_json,completed_step_ids_json,
             warmup_json
             FROM daily_study_plans
             WHERE user_id=?1
             AND language=?2
             AND plan_date=?3",
                params![user, lang.code(), date],
                |r| {
                    Ok(Stored {
                        id: r.get(0)?,
                        created: r.get(1)?,
                        steps: r.get(2)?,
                        completed: r.get(3)?,
                        warmup: r.get(4)?,
                    })
                },
            )
            .optional()?;
        if let Action::Complete {
            plan_id: Some(expected),
            ..
        } = action
            && old.as_ref().is_none_or(|r| r.id != expected)
        {
            return Err(Error::Stale);
        }
        let frozen = old
            .as_ref()
            .map(|row| serde_json::from_str::<Vec<Step>>(&row.steps))
            .transpose()
            .map_err(|_| Error::Invalid)?
            .filter(|v| !v.is_empty() && v.iter().all(Step::valid));
        let steps = templates(frozen.as_deref(), &route, &signals, lang, day == today);
        let mut ids = HashSet::new();
        if steps.iter().any(|step| !ids.insert(&step.id)) {
            return Err(Error::Invalid);
        }
        let (raw, warmup) = self.planning.warmup(
            old.as_ref().and_then(|r| r.warmup.as_deref()),
            lang,
            day,
            &signals.goal,
            signals.conversation,
        )?;
        let mut completed: Vec<String> = old
            .as_ref()
            .map(|row| serde_json::from_str(&row.completed))
            .transpose()
            .map_err(|_| Error::Invalid)?
            .unwrap_or_default();
        let previous = completed.len();
        if let Action::Complete { step_id, .. } = action {
            let step = steps.iter().find(|s| s.id == step_id).ok_or(Error::Stale)?;
            // A manual check-in cannot substitute for a unit's mastery evidence.
            if step.course_unit_id.is_some() || step.id.starts_with("step_unit_") {
                if overlay(step, &route, &signals, &completed)?["done"] != true {
                    return Err(Error::Invalid);
                }
            } else if !completed.contains(&step.id) {
                completed.push(step.id.clone());
            }
        }
        let (id, created) = if let Some(row) = old {
            if previous != completed.len() {
                changed(tx.execute(
                    "UPDATE daily_study_plans SET completed_step_ids_json=?1
                     WHERE id=?2 AND user_id=?3 AND language=?4 AND plan_date=?5",
                    params![
                        json!(completed).to_string(),
                        row.id,
                        user,
                        lang.code(),
                        date
                    ],
                )?)?;
            }
            if persist && (frozen.as_ref() != Some(&steps) || row.warmup.as_ref() != Some(&raw)) {
                changed(tx.execute(
                    "UPDATE daily_study_plans SET steps_json=?1,warmup_json=?2
                     WHERE id=?3 AND user_id=?4 AND language=?5 AND plan_date=?6",
                    params![
                        json!(steps).to_string(),
                        raw,
                        row.id,
                        user,
                        lang.code(),
                        date
                    ],
                )?)?;
            }
            (row.id, row.created)
        } else {
            let id = format!("plan_{:032x}", fastrand::u128(..));
            if persist {
                changed(tx.execute(
                    "INSERT INTO daily_study_plans(id,user_id,language,plan_date,steps_json,
                     created_at,warmup_json,completed_step_ids_json)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
                    params![
                        id,
                        user,
                        lang.code(),
                        date,
                        json!(steps).to_string(),
                        iso,
                        raw,
                        json!(completed).to_string()
                    ],
                )?)?;
            }
            (id, iso)
        };
        let views = steps
            .iter()
            .map(|t| overlay(t, &route, &signals, &completed))
            .collect::<Result<Vec<_>, _>>()?;
        let count = views.iter().filter(|v| v["done"] == true).count();
        let mut plan = json!({
            "id": id, "createdAt": created, "userId": user, "language": lang, "planDate": date,
            "steps": views, "totalCount": views.len(), "completedCount": count, "warmup": warmup
        });
        if matches!(signals.level.as_str(), "INTERMEDIATE" | "ADVANCED") {
            if signals.goal == "DAILY_CONVERSATION" {
                if warmup["goal"] == signals.goal {
                    plan["focus"] = json!({"kind":"conversation"});
                }
            } else if views
                .iter()
                .any(|v| v["id"] == "step_reading" && v["done"] == false)
            {
                plan["focus"] = json!({"kind":"step","stepId":"step_reading"});
            }
        }
        Ok(plan)
    }
}
