//! Only the skill and level of eligible questions are needed for ordering.
use super::{Attempt, Exercise};
#[derive(Clone)]
pub(super) struct Level {
    pub id: String,
    pub tier: u8,
}

pub struct FollowUp {
    current: u8,
    candidates: Vec<Level>,
}

impl Exercise {
    pub fn follow_up(&self, tail: &[String]) -> Option<FollowUp> {
        let Attempt::Quiz { id, levels, .. } = &self.attempt else {
            return None;
        };
        let (first, remaining) = tail.split_first()?;
        if first != id || remaining.is_empty() {
            return None;
        }
        let find = |key: &String| levels.iter().find(|q| &q.id == key);
        Some(FollowUp {
            current: find(first)?.tier,
            candidates: remaining.iter().filter_map(find).cloned().collect(),
        })
    }
}

impl FollowUp {
    pub fn choose(self, correct: bool) -> Option<(String, String)> {
        // Prefer the closest level in the intended direction. Preserve the
        // preview order on ties. A miss can also use another same-level item.
        let from = self.current;
        let next = self
            .candidates
            .into_iter()
            .filter(|q| {
                if correct {
                    q.tier > from
                } else {
                    q.tier <= from
                }
            })
            .min_by_key(|q| (q.tier == from, q.tier.abs_diff(from)))?;
        let to = next.tier;
        let reason = if from == to {
            format!("同技能再练 · 难度 {from}")
        } else {
            let goal = if correct { "进阶" } else { "巩固" };
            format!("同技能{goal} · 难度 {from} → {to}")
        };
        Some((next.id, reason))
    }
}
