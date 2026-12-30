//! Settle interactive and queued output using metadata only. A text delta
//! alone is never evidence that a provider finished.
use super::{Error, runtime::label};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    session_id: String,
    turn_id: String,
    thread_id: Option<String>,
    lane: String,
    from_queue: bool,
    completed: bool,
    has_output: bool,
    has_input: bool,
    has_failure_message: bool,
    error_code: Option<String>,
}

impl Report {
    pub(super) fn settle(self) -> Result<Value, Error> {
        if !label(&self.session_id, 255)
            || !label(&self.turn_id, 255)
            || !matches!(self.lane.as_str(), "coach" | "learning")
            || self.thread_id.as_ref().is_some_and(|id| !label(id, 512))
            || self.from_queue && (self.lane != "coach" || self.thread_id.is_none())
            || self
                .error_code
                .as_ref()
                .is_some_and(|code| !label(code, 128))
        {
            return Err(Error::Invalid);
        }
        if self.completed {
            if !self.has_output || self.has_failure_message || self.error_code.is_some() {
                return Err(Error::Invalid);
            }
            return Ok(json!({
                "report": self, "status":"COMPLETED", "source":"agent", "outcome":"streamed",
                "record": self.thread_id.is_some() && self.has_input
            }));
        }
        let code = self.error_code.as_deref().unwrap_or_default();
        let category = if self.from_queue {
            "QUEUE"
        } else if code.contains("SESSION") || code.contains("CREATE") {
            "SESSION_CREATE"
        } else if code.contains("STREAM") || code.contains("TURN") {
            "STREAM"
        } else if code.contains("QUEUE") {
            "QUEUE"
        } else {
            "UNKNOWN"
        };
        let fallback = self.from_queue || self.has_failure_message || self.error_code.is_some();
        Ok(json!({
            "report":self,"status":"FAILED","source":"local","record":false,
            "outcome":if fallback {"fallback"} else {"not_requested"}, "category":category
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_confirmed_output_can_be_recorded() {
        let mut report = json!({"sessionId":"s","turnId":"t","threadId":"thread","lane":"coach",
          "fromQueue":false,"completed":true,"hasOutput":true,"hasInput":true,
          "hasFailureMessage":false,"errorCode":null});
        let decide = |value: &Value| {
            serde_json::from_value::<Report>(value.clone())
                .map_err(|_| Error::Invalid)?
                .settle()
        };
        assert_eq!(decide(&report).unwrap()["record"], true);
        report["hasOutput"] = json!(false);
        assert!(decide(&report).is_err());
        report["hasOutput"] = json!(true);
        report["errorCode"] = json!("E_AGENT_STREAM");
        assert!(decide(&report).is_err());
        report["completed"] = json!(false);
        let partial = decide(&report).unwrap();
        assert_eq!(partial["category"], "STREAM");
        assert_eq!(partial["record"], false);
        report["fromQueue"] = json!(true);
        assert_eq!(decide(&report).unwrap()["category"], "QUEUE");
        report["lane"] = json!("learning");
        assert!(decide(&report).is_err());
        report["fromQueue"] = json!(false);
        report["prompt"] = json!("private");
        assert!(decide(&report).is_err());
    }
}
