//! Resolve a command against a server-owned snapshot. No UI state, transcript or
//! approval content is needed. The caller must still check the live handle.
use super::{Error, runtime::label};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Lane {
    Coach,
    Learning,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Interrupt,
    Approval,
    Steer,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Opening,
    Sending,
    Committing,
    Stopping,
    Sealed,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Live {
    lane: Lane,
    turn_id: String,
    phase: Phase,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Control {
    session_id: String,
    kind: Kind,
    lane: Option<Lane>,
    turn_id: Option<String>,
    active: Vec<Live>,
}

impl Control {
    pub(super) fn target(self) -> Result<Value, Error> {
        if !label(&self.session_id, 255)
            || self.active.len() > 2
            || self.active.iter().any(|t| !label(&t.turn_id, 255))
            || matches!(self.active.as_slice(), [a, b] if a.lane == b.lane)
        {
            return Err(Error::Invalid);
        }
        let live = match (self.lane, self.active.as_slice()) {
            (None, [only]) => only,
            (Some(lane), turns) => turns.iter().find(|t| t.lane == lane).ok_or(Error::Stale)?,
            _ => return Err(Error::Stale),
        };
        if self.turn_id.as_ref().is_some_and(|id| *id != live.turn_id) {
            return Err(Error::Stale);
        }
        let allowed = match self.kind {
            Kind::Interrupt => matches!(
                live.phase,
                Phase::Opening | Phase::Sending | Phase::Stopping
            ),
            Kind::Approval => matches!(live.phase, Phase::Sending),
            Kind::Steer => self.turn_id.is_some() && matches!(live.phase, Phase::Sending),
        };
        if !allowed {
            return Err(Error::Stale);
        }
        Ok(
            json!({"kind":self.kind,"sessionId":self.session_id,"lane":live.lane,"turnId":live.turn_id}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_and_lane_fence_commands() {
        let decide = |kind: &str, phase: &str, lane: Option<&str>, turn: &str| {
            let control: Control = serde_json::from_value(json!({
                "sessionId":"s","kind":kind,"lane":lane,"turnId":turn,
                "active":[{"lane":"coach","turnId":"a","phase":phase},
                          {"lane":"learning","turnId":"b","phase":"sending"}]
            }))
            .unwrap();
            control.target()
        };
        for kind in ["interrupt", "approval", "steer"] {
            for phase in ["opening", "sending", "committing", "stopping", "sealed"] {
                let ok = phase == "sending"
                    || kind == "interrupt" && matches!(phase, "opening" | "stopping");
                assert_eq!(decide(kind, phase, Some("coach"), "a").is_ok(), ok);
                assert!(decide(kind, phase, None, "a").is_err());
                assert!(decide(kind, phase, Some("learning"), "a").is_err());
                assert_eq!(
                    decide(kind, phase, Some("learning"), "b").unwrap()["turnId"],
                    "b"
                );
            }
        }
    }
}
