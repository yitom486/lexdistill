//! FSRS-6 with the exact weights, operation order and rounding points used
//! by ts-fsrs 6.0.1. See ../../LICENSE-ts-fsrs for the upstream MIT notice.
use super::{Card, Rating, State};

const W: [f64; 21] = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];
pub(super) const MIN_STABILITY: f64 = 0.001;
const MAX_DAYS: u32 = 36_500;
const RETENTION: f64 = 0.9;
const DECAY: f64 = -W[20];

// JavaScript rounds negative half ties toward +infinity, unlike f64::round.
fn round8(x: f64) -> f64 {
    let scaled = x * 1e8;
    let n = if scaled.fract() == -0.5 {
        scaled.ceil()
    } else {
        scaled.round()
    };
    n / 1e8
}

fn factor() -> f64 {
    round8((DECAY.recip() * RETENTION.ln()).exp() - 1.0)
}

fn initial_difficulty(rating: Rating) -> f64 {
    round8(W[4] - ((rating as u8 - 1) as f64 * W[5]).exp() + 1.0)
}

pub(super) fn difficulty(card: &Card, rating: Rating) -> f64 {
    if card.state == State::New {
        return initial_difficulty(rating).clamp(1.0, 10.0);
    }
    let d = card.difficulty;
    let delta = -W[6] * (rating as u8 as f64 - 3.0);
    let damped = d + round8(delta * (10.0 - d) / 9.0);
    // The reversion target is the unclamped initial Easy difficulty.
    round8(W[7] * initial_difficulty(Rating::Easy) + (1.0 - W[7]) * damped).clamp(1.0, 10.0)
}

pub(super) fn stability(card: &Card, rating: Rating, elapsed: i64) -> f64 {
    if card.state == State::New {
        return W[rating as usize - 1];
    }
    let s = card.stability;
    let d = card.difficulty;
    let bounded = |x: f64| round8(x.clamp(MIN_STABILITY, MAX_DAYS as f64));
    if elapsed == 0 {
        let change = s.powf(-W[19]) * (W[17] * (rating as u8 as f64 - 3.0 + W[18])).exp();
        return bounded(
            s * if rating == Rating::Again {
                change
            } else {
                change.max(1.0)
            },
        );
    }
    let recall = round8((1.0 + factor() * elapsed as f64 / s).powf(DECAY));
    if rating == Rating::Again {
        let forgotten = bounded(
            W[11] * d.powf(-W[12]) * ((s + 1.0).powf(W[13]) - 1.0) * ((1.0 - recall) * W[14]).exp(),
        );
        return round8(s / (W[17] * W[18]).exp()).clamp(MIN_STABILITY, forgotten);
    }
    let multiplier = match rating {
        Rating::Hard => W[15],
        Rating::Easy => W[16],
        _ => 1.0,
    };
    let gain = W[8].exp() * (11.0 - d) * s.powf(-W[9]) * (((1.0 - recall) * W[10]).exp() - 1.0);
    bounded(s * (1.0 + gain * multiplier))
}

fn interval(s: f64) -> u32 {
    (s / factor() * (RETENTION.powf(DECAY.recip()) - 1.0))
        .round()
        .max(1.0) as u32
}

// Long-term grades are ordered even if the raw intervals round to the same day.
pub(super) fn days(card: &Card, rating: Rating, elapsed: i64, next_s: f64) -> u32 {
    let raw = interval(next_s);
    if card.state != State::Review || rating == Rating::Again {
        return raw;
    }
    let lower_bound = match rating {
        Rating::Good => interval(stability(card, Rating::Hard, elapsed)) + 1,
        Rating::Easy => {
            let hard = interval(stability(card, Rating::Hard, elapsed));
            interval(stability(card, Rating::Good, elapsed)).max(hard + 1) + 1
        }
        _ => 1,
    };
    raw.max(lower_bound).min(MAX_DAYS)
}
