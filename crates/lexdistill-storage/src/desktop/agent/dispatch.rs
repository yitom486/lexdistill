//! Decide the transport before the host creates a client. Never receive prompts,
//! images, credentials, paths, or registry command lines.
use super::Error;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    runtime_id: String,
    job: Job,
    #[serde(skip_serializing_if = "Option::is_none")]
    input: Option<Input>,
    #[serde(skip_serializing_if = "Option::is_none")]
    standard_deepseek: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Job {
    Session,
    Options,
    Quota,
    Batch,
    Chapter,
    Images,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Input {
    bytes: u64,
    images: u64,
}

impl Request {
    pub(super) fn resolve(self) -> Result<Value, Error> {
        let native = self.native(cfg!(windows))?;
        let mut receipt = serde_json::to_value(self).map_err(|_| Error::Invalid)?;
        receipt["kind"] = json!("dispatch");
        receipt["transport"] = json!(if native { "native" } else { "sdk" });
        Ok(receipt)
    }

    fn native(&self, windows: bool) -> Result<bool, Error> {
        let id = self.runtime_id.as_str();
        if !super::runtime::label(id, 128)
            || id.trim() != id
            || (id == "deepseek") != self.standard_deepseek.is_some()
        {
            return Err(Error::Invalid);
        }
        match self.job {
            Job::Images if id != "codex-native" || self.input.is_none() => {
                return Err(Error::Invalid);
            }
            Job::Session | Job::Options | Job::Quota if self.input.is_some() => {
                return Err(Error::Invalid);
            }
            Job::Quota => return Ok(id == "codex-native"),
            _ => {}
        }
        if let Some(size) = &self.input {
            // acp-client 0.1.4 limits the encoded prompt and the number of content blocks.
            if size.bytes == 0
                || size.bytes > 9_007_199_254_740_991
                || size.images > 9_007_199_254_740_991
            {
                return Err(Error::Invalid);
            }
            if size.bytes > 8 * 1024 * 1024 || size.images >= 128 {
                return Ok(false);
            }
        }
        Ok(match id {
            "codex-native" | "custom" => true,
            _ if windows => false, // registry script shims require the SDK launcher
            "deepseek" => self.standard_deepseek == Some(true),
            "gemini" | "copilot" | "opencode" | "opencode-v2" | "claude" | "cursor-cli"
            | "antigravity" => true,
            _ => false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(raw: Value, windows: bool) -> Result<bool, Error> {
        serde_json::from_value::<Request>(raw)
            .map_err(|_| Error::Invalid)?
            .native(windows)
    }

    #[test]
    fn transport_matches_the_platform_and_registered_launcher() {
        for id in [
            "codex-native",
            "custom",
            "gemini",
            "copilot",
            "opencode",
            "opencode-v2",
            "claude",
            "cursor-cli",
            "antigravity",
        ] {
            let request = json!({"job":"session","runtimeId":id});
            assert!(route(request.clone(), false).unwrap());
            assert_eq!(
                route(request, true).unwrap(),
                matches!(id, "codex-native" | "custom")
            );
        }
        for standard in [false, true] {
            let request =
                json!({"job":"options","runtimeId":"deepseek","standardDeepseek":standard});
            assert_eq!(route(request.clone(), false).unwrap(), standard);
            assert!(!route(request, true).unwrap());
        }
        assert!(!route(json!({"job":"options","runtimeId":"future"}), false).unwrap());
        assert!(route(json!({"job":"quota","runtimeId":"codex-native"}), true).unwrap());
        assert!(!route(json!({"job":"quota","runtimeId":"opencode"}), false).unwrap());
    }

    #[test]
    fn limits_apply_before_batch_chapter_or_image_launch() {
        for job in ["batch", "chapter", "images"] {
            let input = |bytes: u64, images: u64| {
                route(
                    json!({"job":job,"runtimeId":"codex-native","input":{"bytes":bytes,"images":images}}),
                    false,
                )
            };
            assert!(input(8_388_608, 127).unwrap());
            assert!(!input(8_388_609, 1).unwrap());
            assert!(!input(80000, 128).unwrap());
            assert!(input(0, 1).is_err());
        }
        for bad in [
            json!({"job":"images","runtimeId":"custom","input":{"bytes":1,"images":2}}),
            json!({"job":"images","runtimeId":"codex-native"}),
            json!({"job":"options","runtimeId":"deepseek"}),
            json!({"job":"session","runtimeId":"codex-native","prompt":"sensitive"}),
            json!({"job":"batch","runtimeId":"custom","input":{"bytes":1,"images":1,"url":"private"}}),
        ] {
            assert!(route(bad, false).is_err());
        }
    }
}
