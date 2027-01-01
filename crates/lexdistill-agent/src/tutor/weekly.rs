//! A proposal is transient turn data. The tool has no database handle and
//! cannot execute a plan or request any learning records.
use super::{Phase, Shared};
use rmcp::model::Tool;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;

pub const NAME: &str = "propose_weekly_plan";
pub const REQUEST: &str = "每周练习草案 v1 · ";
pub const KINDS: [&str; 8] = [
    "QUIZ",
    "VOCAB_REVIEW",
    "VOCAB_NEW",
    "READING",
    "CLOZE",
    "DICTATION",
    "TRANSLATION",
    "WRITING",
];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Block {
    pub kind: String,
    pub count: usize,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub name: String,
    pub weekdays: Vec<usize>,
    pub blocks: Vec<Block>,
}

impl Plan {
    pub fn valid(&self) -> bool {
        if !(1..=7).contains(&self.weekdays.len()) {
            return false;
        }
        !self.name.trim().is_empty()
            && self.name == self.name.trim()
            && self.name.chars().count() <= 24
            && !self.name.contains(['「', '」'])
            && !self.name.chars().any(char::is_control)
            && self
                .weekdays
                .iter()
                .enumerate()
                .all(|(i, &n)| n < 7 && !self.weekdays[..i].contains(&n))
            && (1..=8).contains(&self.blocks.len())
            && self.blocks.iter().all(|b| {
                KINDS.contains(&b.kind.as_str()) && (1..=limit(&b.kind)).contains(&b.count)
            })
    }
}
fn limit(kind: &str) -> usize {
    if matches!(kind, "TRANSLATION" | "WRITING") {
        20
    } else {
        30
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Proposal {
    pub turn_id: Uuid,
    pub plan: Plan,
}

pub(super) fn tool() -> Tool {
    let schema = json!({
        "type":"object","additionalProperties":false,"required":["turnId","plan"],
        "properties":{
            "turnId":{"type":"string","description":"Exact turnId from this weekly request."},
            "plan":{"type":"object","additionalProperties":false,"required":["name","weekdays","blocks"],
                "properties":{
                    "name":{"type":"string","minLength":1,"maxLength":24},
                    "weekdays":{"type":"array","minItems":1,"maxItems":7,"uniqueItems":true,
                        "items":{"type":"integer","minimum":0,"maximum":6},"description":"Sunday=0, Monday=1. Repeat the same blocks on each selected day."},
                    "blocks":{"type":"array","minItems":1,"maxItems":8,
                        "items":{"type":"object","additionalProperties":false,"required":["kind","count"],
                            "properties":{"kind":{"type":"string","enum":KINDS},"count":{"type":"integer","minimum":1,"maximum":30,"description":"At most 20 for TRANSLATION or WRITING."}}}}
                }
            }
        }
    });
    Tool::new(
        NAME,
        "Submit one editable weekly practice draft for this turn. Never saves, starts or grades a practice.",
        schema.as_object().unwrap().clone(),
    )
}

pub(super) fn submit(state: &Shared, args: Value) -> Result<Value, &'static str> {
    let proposal: Proposal = serde_json::from_value(args).map_err(|_| "Invalid weekly draft.")?;
    if !proposal.plan.valid() {
        return Err("Invalid weekly draft.");
    }
    let mut view = state.edit();
    if view.phase != Phase::Running
        || view.approval.is_some()
        || view.weekly.is_some()
        || !view.turns.last().is_some_and(|t| {
            t.id == proposal.turn_id && !t.cancelled && t.question.starts_with(REQUEST)
        })
    {
        return Err("Weekly draft unavailable for this turn.");
    }
    view.weekly = Some(Arc::new(proposal));
    Ok(json!({"status":"draft_only","saved":false}))
}
