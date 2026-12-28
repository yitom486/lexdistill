//! Rebuild the FSRS projection from surviving evidence in target/id order.
//! No additional schedule survives a source deletion or contributes to formal grades.
use super::{Error, Scope, Value, json, timestamp};
use lexdistill_core::fsrs::{self, Card, Rating};
use serde::Serialize;
use std::cmp::Reverse;

const DAY: i64 = 86_400_000;
const WEEK: i64 = 7 * DAY;

// Declaration order is the priority within an overdue week.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Strategy {
    Contrast,
    Retry,
    Recall,
    Transfer,
    Maintenance,
}

#[derive(Serialize)]
struct Effect {
    state: &'static str,
    tested: u64,
    matched: u64,
}

impl Effect {
    fn record(&mut self, matched: bool) {
        let prior = matches!(self.state, "first_match" | "repeated" | "recovered");
        self.state = match (self.tested, matched, prior) {
            (0, true, _) => "first_match",
            (0, false, _) => "missed",
            (_, true, true) => "repeated",
            (_, true, false) => "recovered",
            (_, false, true) => "slipped",
            (_, false, false) => "stalled",
        };
        self.tested += 1;
        self.matched += u64::from(matched);
    }
}

pub(super) struct Review {
    key: String,
    target: String,
    card: Card,
    answered: i64,
    due: i64,
    attempts: u64,
    mismatches: u64,
    misses: u64,
    strategy: Strategy,
    effect: Effect,
}

impl Review {
    fn new(key: String, at: i64) -> Self {
        Self {
            key,
            target: String::new(),
            card: Card::new(at),
            answered: at,
            due: at,
            attempts: 0,
            mismatches: 0,
            misses: 0,
            strategy: Strategy::Transfer,
            effect: Effect {
                state: "unverified",
                tested: 0,
                matched: 0,
            },
        }
    }

    fn advance(
        &mut self,
        at: i64,
        matched: bool,
        choice: bool,
        changed: bool,
    ) -> Result<(), Error> {
        use Strategy::*;
        let earliest = at.checked_add(DAY).ok_or(Error::Invalid)?;
        let delayed = self.attempts > 0 && changed && !choice && at - self.answered >= DAY;
        if delayed {
            self.effect.record(matched);
        }
        self.attempts += 1;
        self.answered = at;
        self.misses = if matched { 0 } else { self.misses + 1 };
        self.mismatches += u64::from(!matched);
        // Corrections reset the minimum delay without increasing FSRS stability.
        if self.attempts > 1 && matched && !changed {
            self.strategy = if choice {
                Recall
            } else if self.strategy == Maintenance {
                Maintenance
            } else {
                Transfer
            };
            self.due = self.due.max(earliest);
            return Ok(());
        }
        let rating = if !matched {
            Rating::Again
        } else if choice {
            Rating::Hard
        } else {
            Rating::Good
        };
        self.card = fsrs::schedule(fsrs::ID, fsrs::VERSION, self.card, rating, at)
            .map_err(|_| Error::Invalid)?
            .output_state;
        let extend = delayed && matched && self.effect.state != "recovered";
        self.strategy = if self.misses >= 2 || (!matched && self.effect.state == "stalled") {
            Contrast
        } else if !matched {
            Retry
        } else if choice {
            Recall
        } else if extend {
            Maintenance
        } else {
            Transfer
        };
        self.due = if extend {
            earliest.max(self.card.due_at_ms)
        } else {
            earliest
        };
        Ok(())
    }

    pub(super) fn summary(&self) -> Result<Value, Error> {
        let format = if matches!(self.strategy, Strategy::Contrast | Strategy::Retry) {
            "choice"
        } else {
            "cloze"
        };
        Ok(
            json!({"target":self.target,"answeredAt":self.answered,"dueAt":timestamp(self.due)?,
            "format":format,"strategy":self.strategy,"attempts":self.attempts,"mismatches":self.mismatches,
            "spacedRecalls":self.effect.matched,"effect":self.effect}),
        )
    }
}

impl Scope<'_> {
    pub(super) fn reviews(
        &self,
        target: Option<&str>,
        mut visit: impl FnMut(Review) -> Result<(), Error>,
    ) -> Result<(), Error> {
        // A single-target preview can seek directly into coach_cloze_target.
        let predicate = if target.is_some() {
            "AND target_key=?4"
        } else {
            ""
        };
        let mut stmt = self.db.prepare(&format!(
            "SELECT target_key,answer,answered_at,matches_original,choices_json IS NOT NULL,changed_material
             FROM coach_cloze WHERE user_id=?1 AND language=?2 AND thread_id=?3 AND answered_at IS NOT NULL
             {predicate} ORDER BY target_key,id"
        ))?;
        let scope = [self.user, self.language, self.thread];
        let mut rows = stmt.query(rusqlite::params_from_iter(scope.into_iter().chain(target)))?;
        let mut current: Option<Review> = None;
        while let Some(row) = rows.next()? {
            let key = row.get::<_, String>(0)?;
            let at = row.get::<_, i64>(2)?;
            if at < 0 {
                return Err(Error::Invalid);
            }
            if let Some(prior) = current.take_if(|item| item.key != key) {
                visit(prior)?;
            }
            let item = current.get_or_insert_with(|| Review::new(key, at));
            item.target = row.get(1)?;
            item.advance(at, row.get(3)?, row.get(4)?, row.get(5)?)?;
        }
        if let Some(item) = current {
            visit(item)?;
        }
        Ok(())
    }

    pub(super) fn outlook(&self, days: &[i64], now: i64) -> Result<Value, Error> {
        let through = now.checked_add(WEEK).ok_or(Error::Invalid)?;
        // The Gateway supplies local midnights. Keep the horizon an elapsed
        // seven days even across a daylight-saving transition.
        if days.len() != 10
            || days[0] > now
            || days[2] <= now
            || days[9] <= through
            || days.windows(2).any(|pair| {
                !(DAY - 7_200_000..=DAY + 7_200_000).contains(&pair[1].saturating_sub(pair[0]))
            })
        {
            return Err(Error::Invalid);
        }
        if !self.pending()?.is_null() {
            return Ok(json!({"pending":true}));
        }
        let mut counts = [0u64; 10];
        let mut due = Vec::new();
        let mut upcoming = Vec::new();
        let mut next: Option<i64> = None;
        let (mut overdue, mut soon, mut later) = (0u64, 0u64, 0u64);
        let mut evaluation = json!({"unverified":0,"first_match":0,"repeated":0,"missed":0,"slipped":0,"stalled":0,"recovered":0});
        let (mut tested, mut matched) = (0, 0);
        self.reviews(None, |item| {
            let state = &mut evaluation[item.effect.state];
            *state = json!(state.as_u64().ok_or(Error::Invalid)? + 1);
            tested += item.effect.tested;
            matched += item.effect.matched;
            if item.due <= now {
                overdue += 1;
                due.push(item);
                due.sort_by_key(|r| (Reverse((now - r.due) / WEEK), r.strategy, r.due));
                due.truncate(3);
            } else if item.due <= through {
                soon += 1;
                counts[days.partition_point(|&start| start <= item.due) - 1] += 1;
                upcoming.push(item);
                upcoming.sort_by_key(|r| r.due);
                upcoming.truncate(5);
            } else {
                later += 1;
                next = Some(next.unwrap_or(item.due).min(item.due));
            }
            Ok(())
        })?;
        let total = overdue + soon + later;
        if total == 0 {
            return Ok(Value::Null);
        }
        evaluation["targets"] = json!(total);
        evaluation["tested"] = json!(tested);
        evaluation["matched"] = json!(matched);
        let by_day: Vec<_> = days
            .iter()
            .zip(counts)
            .filter(|(_, n)| *n > 0)
            .map(|(start, count)| json!({"start":start,"count":count}))
            .collect();
        let summaries = |items: &[Review]| {
            items
                .iter()
                .map(Review::summary)
                .collect::<Result<Vec<_>, _>>()
        };
        Ok(
            json!({"kind":"assisted","asOf":timestamp(now)?,"through":timestamp(through)?,
            "dueCount":overdue,"due":summaries(&due)?,"upcomingCount":soon,"upcoming":summaries(&upcoming)?,
            "upcomingByDay":by_day,"laterCount":later,"nextLaterAt":next.map(timestamp).transpose()?,"evaluation":evaluation}),
        )
    }
}
