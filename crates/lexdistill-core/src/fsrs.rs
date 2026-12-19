//! Versioned scheduling for the LexDistill FSRS-6 profile.
//! All instants are UTC Unix milliseconds supplied by the caller.
mod model;
use serde::{Deserialize, Serialize};

pub const ID: &str = "fsrs";
pub const VERSION: &str = "6.0.1";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum State {
    New,
    Learning,
    Review,
    Relearning,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "UPPERCASE")]
pub enum Rating {
    Again = 1,
    Hard,
    Good,
    Easy,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub state: State,
    pub stability: f64,
    pub difficulty: f64,
    pub reps: u32,
    pub lapses: u32,
    pub learning_steps: Option<u32>,
    pub scheduled_days: Option<u32>,
    pub last_reviewed_at_ms: Option<i64>,
    pub due_at_ms: i64,
}

impl Card {
    pub fn new(now_ms: i64) -> Self {
        Self {
            state: State::New,
            stability: 0.0,
            difficulty: 0.0,
            reps: 0,
            lapses: 0,
            learning_steps: Some(0),
            scheduled_days: Some(0),
            last_reviewed_at_ms: None,
            due_at_ms: now_ms,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trace {
    pub algorithm_id: &'static str,
    pub algorithm_version: &'static str,
    pub input_state: Card,
    pub rating: Rating,
    pub evaluated_at_ms: i64,
    pub output_state: Card,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Error {
    #[serde(rename = "E_ALGORITHM_VERSION")]
    AlgorithmVersion,
    #[serde(rename = "E_INVALID_INPUT")]
    InvalidInput,
}

/// The output state lives in the trace so callers cannot persist a different result.
pub fn schedule(
    algorithm_id: &str,
    version: &str,
    input: Card,
    rating: Rating,
    now_ms: i64,
) -> Result<Trace, Error> {
    if (algorithm_id, version) != (ID, VERSION) {
        return Err(Error::AlgorithmVersion);
    }
    Ok(Trace {
        algorithm_id: ID,
        algorithm_version: VERSION,
        input_state: input,
        rating,
        evaluated_at_ms: now_ms,
        output_state: advance(input, rating, now_ms)?,
    })
}

// Preserve the ECMAScript Date range used by persisted card timestamps.
const MAX_MS: i64 = 8_640_000_000_000_000;
const DAY_MS: i64 = 86_400_000;

fn valid_time(ms: i64) -> bool {
    (-MAX_MS..=MAX_MS).contains(&ms)
}

// For the pinned 1m/10m learning and 10m relearning steps, return the
// resulting phase, step index and delay in seconds. None means graduation.
fn short_step(card: &Card, rating: Rating) -> Option<(State, u32, i64)> {
    let step = card.learning_steps.unwrap_or(0);
    match (card.state, step, rating) {
        (State::New | State::Learning, 0..=1, Rating::Again) => Some((State::Learning, 0, 60)),
        (State::New | State::Learning, 0..=1, Rating::Hard) => Some((State::Learning, step, 330)),
        (State::New | State::Learning, 0, Rating::Good) => Some((State::Learning, 1, 600)),
        (State::Review | State::Relearning, 0, Rating::Again) => Some((State::Relearning, 0, 600)),
        (State::Relearning, 0, Rating::Hard) => Some((State::Relearning, 0, 900)),
        _ => None,
    }
}

fn advance(mut card: Card, rating: Rating, now_ms: i64) -> Result<Card, Error> {
    use Error::InvalidInput;
    if !valid_time(now_ms) || !card.stability.is_finite() || !card.difficulty.is_finite() {
        return Err(InvalidInput);
    }
    let elapsed = if card.state == State::New {
        card = Card::new(now_ms);
        0
    } else {
        let last = card.last_reviewed_at_ms.ok_or(InvalidInput)?;
        if !valid_time(last)
            || !valid_time(card.due_at_ms)
            || last > now_ms
            || card.stability < model::MIN_STABILITY
            || !(1.0..=10.0).contains(&card.difficulty)
        {
            return Err(InvalidInput);
        }
        // Count UTC day boundaries, not complete 24-hour periods.
        now_ms.div_euclid(DAY_MS) - last.div_euclid(DAY_MS)
    };
    let stability = model::stability(&card, rating, elapsed);
    let (state, step, days, delay) = match short_step(&card, rating) {
        Some((phase, next, seconds)) => (phase, next, 0, seconds * 1000),
        None => {
            let days = model::days(&card, rating, elapsed, stability);
            (State::Review, 0, days, i64::from(days) * DAY_MS)
        }
    };
    let due_at_ms = now_ms + delay;
    if !valid_time(due_at_ms) {
        return Err(InvalidInput);
    }
    let lapsed = card.state == State::Review && rating == Rating::Again;
    Ok(Card {
        state,
        stability,
        difficulty: model::difficulty(&card, rating),
        reps: card.reps.checked_add(1).ok_or(InvalidInput)?,
        lapses: card
            .lapses
            .checked_add(u32::from(lapsed))
            .ok_or(InvalidInput)?,
        learning_steps: Some(step),
        scheduled_days: Some(days),
        last_reviewed_at_ms: Some(now_ms),
        due_at_ms,
    })
}
