//! Summaries of recorded practice, not placement or overall language ability.
use serde::Serialize;

#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Practice {
    pub total_attempts: u32,
    pub correct_attempts: u32,
    pub consecutive_errors: u32,
    pub proficiency: f64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Status {
    Normal,
    Weakness,
    Strength,
}

fn rounded(ratio: f64) -> f64 {
    let base = (ratio * 100.).floor();
    (base
        + if ratio.mul_add(100., -base) >= 0.5 {
            1.
        } else {
            0.
        })
        / 100.
}

impl Practice {
    /// Reading counts questions for accuracy and whole passages for error streaks.
    pub fn reading(self, count: u32, score: u32) -> Option<Self> {
        self.status()?;
        if count == 0 || score > count {
            return None;
        }
        let total_attempts = self.total_attempts.checked_add(count)?;
        let correct_attempts = self.correct_attempts.checked_add(score)?;
        let consecutive_errors = if u64::from(score) * 5 >= u64::from(count) * 3 {
            0
        } else {
            self.consecutive_errors.checked_add(1)?
        };
        let ratio = f64::from(correct_attempts) / f64::from(total_attempts);
        Some(Self {
            total_attempts,
            correct_attempts,
            consecutive_errors,
            proficiency: rounded(ratio).max(0.05),
        })
    }

    /// Match recordSkillAttempt, including JavaScript toFixed(2) at ties.
    pub fn record(self, correct: bool) -> Option<Self> {
        self.status()?;
        let total_attempts = self.total_attempts.checked_add(1)?;
        let correct_attempts = self.correct_attempts + u32::from(correct);
        let consecutive_errors = if correct {
            0
        } else {
            self.consecutive_errors + 1
        };
        let penalty = if consecutive_errors >= 2 {
            f64::from(consecutive_errors) * 0.08
        } else {
            0.
        };
        let ratio =
            (f64::from(correct_attempts) / f64::from(total_attempts) - penalty).clamp(0., 1.);
        let proficiency = rounded(ratio);
        Some(Self {
            total_attempts,
            correct_attempts,
            consecutive_errors,
            proficiency,
        })
    }

    /// Recompute the practice signal, ignoring any old cached label.
    pub fn status(self) -> Option<Status> {
        if !(0.0..=1.0).contains(&self.proficiency)
            || self.correct_attempts > self.total_attempts
            || self.consecutive_errors > self.total_attempts - self.correct_attempts
        {
            return None;
        }
        Some(if self.total_attempts < 2 {
            Status::Normal
        } else if self.consecutive_errors >= 2
            || (self.total_attempts >= 5 && self.proficiency < 0.6)
        {
            Status::Weakness
        } else if self.total_attempts >= 5
            && self.proficiency >= 0.85
            && self.consecutive_errors == 0
        {
            Status::Strength
        } else {
            Status::Normal
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub attempts: u64,
    pub correct: u64,
    pub observed_skill_count: usize,
    pub accuracy: Option<f64>,
}

/// Aggregate by attempt, keeping "no observations" distinct from zero correct.
pub fn summarize(practices: impl IntoIterator<Item = Practice>) -> Option<Evidence> {
    let (mut attempts, mut correct, mut observed_skill_count) = (0u64, 0u64, 0);
    for practice in practices {
        practice.status()?;
        if practice.total_attempts == 0 {
            continue;
        }
        attempts = attempts.checked_add(u64::from(practice.total_attempts))?;
        correct = correct.checked_add(u64::from(practice.correct_attempts))?;
        observed_skill_count += 1;
    }
    Some(Evidence {
        attempts,
        correct,
        observed_skill_count,
        accuracy: if attempts == 0 {
            None
        } else {
            Some(correct as f64 / attempts as f64)
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unobserved_is_not_zero_or_a_strength() {
        let unseen = Practice {
            total_attempts: 0,
            correct_attempts: 0,
            consecutive_errors: 0,
            proficiency: 1.,
        };
        assert_eq!(unseen.status(), Some(Status::Normal));
        assert_eq!(summarize([unseen]).unwrap().accuracy, None);
        let first = Practice {
            total_attempts: 1,
            consecutive_errors: 1,
            proficiency: 0.,
            ..unseen
        };
        assert_eq!(first.status(), Some(Status::Normal));
        assert_eq!(summarize([unseen, first]).unwrap().accuracy, Some(0.));
        assert!(
            summarize([Practice {
                correct_attempts: 1,
                ..first
            }])
            .is_none()
        );
        assert!(
            summarize([Practice {
                proficiency: f64::NAN,
                ..unseen
            }])
            .is_none()
        );
    }
}
