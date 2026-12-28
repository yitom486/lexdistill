//! Select a live thread using metadata only. The transcript, tool input,
//! credentials and user prompt stay outside the desktop control channel.
use super::super::cards::Language;
use super::{Deserialize, Error, Value, json, runtime::label};
use std::collections::BTreeSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    id: String,
    user_id: String,
    lane: String,
    language: Option<Language>,
    runtime_id: String,
    archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Active {
    binding: Option<Binding>,
    matching_selection: bool,
    retired: bool,
    tools: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Turn {
    pub(super) language: Language,
    lane: String,
    runtime_id: String,
    fresh: bool,
    explicit_tools: bool,
    control: bool,
    tools: Vec<String>,
    requested: Option<Binding>,
    active: Option<Active>,
}

fn names(tools: &[String]) -> Result<BTreeSet<&str>, Error> {
    if tools.len() > 512 || tools.iter().any(|s| !label(s, 256)) {
        return Err(Error::Invalid);
    }
    Ok(tools.iter().map(String::as_str).collect())
}

impl Turn {
    fn owns(&self, owner: &str, b: &Binding) -> bool {
        // The first successful restore tags legacy records without a language.
        b.user_id == owner
            && !b.archived
            && b.lane == self.lane
            && b.runtime_id == self.runtime_id
            && label(&b.id, 512)
            && b.language.is_none_or(|lang| lang == self.language)
    }

    pub(super) fn decide(&self, owner: &str) -> Result<Value, Error> {
        let tutor = self.lane.strip_prefix("tutor:");
        if let Some(key) = tutor {
            let (lang, topic): (Language, Option<String>) =
                serde_json::from_str(key).map_err(|_| Error::Invalid)?;
            if lang != self.language || topic.is_some_and(|name| name.encode_utf16().count() > 512)
            {
                return Err(Error::Invalid);
            }
        } else if !matches!(self.lane.as_str(), "coach" | "learning") {
            return Err(Error::Invalid);
        }
        if !label(&self.runtime_id, 128) || self.fresh && self.requested.is_some() {
            return Err(Error::Invalid);
        }
        if self
            .requested
            .as_ref()
            .is_some_and(|b| !self.owns(owner, b))
        {
            return Err(Error::NotFound);
        }
        let requested = self.requested.as_ref().map(|b| b.id.as_str());
        let active = self.active.as_ref();
        let live = active
            .and_then(|a| a.binding.as_ref())
            .filter(|b| self.owns(owner, b));
        let current = live.map(|b| b.id.as_str());
        let matches = active.is_some_and(|a| !a.retired)
            && current.is_some()
            && requested.is_none_or(|id| Some(id) == current);
        let tools = names(&self.tools)?;
        let mut resume = if self.explicit_tools { None } else { requested };
        let decision = if self.control {
            if self.lane != "coach" || self.fresh || requested.is_none() || !matches {
                return Err(Error::Stale);
            }
            "reuse"
        } else if let Some(active) = active {
            let changed = tools != names(&active.tools)?;
            if matches && !self.fresh && !changed && active.matching_selection {
                "reuse"
            } else {
                // A resumed normal thread can carry its old tool surface. Do not
                // restore it after a tool change or a same-thread model change.
                if tutor.is_none()
                    && (changed || (!active.matching_selection && requested == current))
                {
                    resume = None;
                }
                "replace"
            }
        } else {
            "open"
        };
        if decision == "reuse" {
            resume = None
        }
        Ok(
            json!({"language":self.language,"lane":self.lane,"runtimeId":self.runtime_id,
            "decision":decision,"resume":resume,"requested":requested,"current":current}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn binding() -> Value {
        json!({"id":"thread","userId":"a","lane":"coach","language":"ja","runtimeId":"codex-native","archived":false})
    }
    fn request() -> Value {
        json!({"language":"ja","lane":"coach","runtimeId":"codex-native","fresh":false,
            "control":false,"explicitTools":false,"tools":["read","lookup"],"requested":binding(),
            "active":{"binding":binding(),"matchingSelection":true,"retired":false,"tools":["lookup","read"]}})
    }
    fn plan(raw: Value) -> Result<Value, Error> {
        serde_json::from_value::<Turn>(raw).unwrap().decide("a")
    }

    #[test]
    fn refuses_wrong_owner_track_runtime_lane_and_archived_requests() {
        for (field, value) in [
            ("userId", json!("b")),
            ("language", json!("en")),
            ("runtimeId", json!("custom")),
            ("lane", json!("learning")),
            ("archived", json!(true)),
        ] {
            let mut data = request();
            data["requested"][field] = value;
            assert!(matches!(plan(data), Err(Error::NotFound)));
        }
        let mut data = request();
        data["fresh"] = json!(true);
        assert!(matches!(plan(data), Err(Error::Invalid)));
    }

    #[test]
    fn reuses_matching_set_but_retires_stale_sessions_and_upgrades_tools() {
        assert_eq!(plan(request()).unwrap()["decision"], "reuse");
        for (field, value) in [
            ("matchingSelection", json!(false)),
            ("tools", json!(["read"])),
        ] {
            let mut data = request();
            data["active"][field] = value;
            let action = plan(data).unwrap();
            assert_eq!(action["decision"], "replace");
            assert!(action["resume"].is_null());
        }
        let mut data = request();
        data["active"]["retired"] = json!(true);
        assert_eq!(plan(data.clone()).unwrap()["resume"], "thread");
        data["control"] = json!(true);
        assert!(matches!(plan(data), Err(Error::Stale)));
    }

    #[test]
    fn strict_resume_or_new_and_legacy_ownership() {
        let mut data = request();
        data["active"] = Value::Null;
        data["requested"]["language"] = Value::Null;
        assert_eq!(plan(data.clone()).unwrap()["resume"], "thread");
        data["explicitTools"] = json!(true);
        assert!(plan(data.clone()).unwrap()["resume"].is_null());
        data["requested"] = Value::Null;
        data["fresh"] = json!(true);
        assert_eq!(plan(data).unwrap()["decision"], "open");
    }

    #[test]
    fn topic_and_control_belong_to_the_selected_track_and_attached_thread() {
        let mut data = request();
        data["control"] = json!(true);
        assert_eq!(plan(data.clone()).unwrap()["decision"], "reuse");
        data["active"]["binding"]["id"] = json!("other");
        assert!(matches!(plan(data.clone()), Err(Error::Stale)));
        data["active"] = Value::Null;
        data["control"] = json!(false);
        data["lane"] = json!(r#"tutor:["ja","READING"]"#);
        data["requested"]["lane"] = data["lane"].clone();
        assert_eq!(plan(data.clone()).unwrap()["resume"], "thread");
        data["lane"] = json!(r#"tutor:["ja",null]"#);
        data["requested"]["lane"] = data["lane"].clone();
        assert_eq!(plan(data.clone()).unwrap()["resume"], "thread");
        data["language"] = json!("ko");
        assert!(matches!(plan(data), Err(Error::Invalid)));
    }
}
