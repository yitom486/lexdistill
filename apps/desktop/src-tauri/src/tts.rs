//! Only public metadata from the pinned speech registry is shipped with the desktop.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const INVALID: &str = "内置语音服务或试音文案不完整，请检查应用版本。";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Provider {
    id: String,
    display_name: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct PreviewTexts {
    en: String,
    ja: String,
    ko: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Catalog {
    providers: Vec<Provider>,
    preview_texts: PreviewTexts,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct TtsDefaults {
    default_provider: String,
    #[serde(flatten)]
    catalog: Catalog,
}

fn read_catalog(raw: &str) -> Result<TtsDefaults, &'static str> {
    let catalog: Catalog = serde_json::from_str(raw).map_err(|_| INVALID)?;
    let mut ids = HashSet::new();
    let texts = &catalog.preview_texts;
    if catalog.providers.iter().any(|p| {
        p.id.is_empty()
            || !p
                .id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || !ids.insert(&p.id)
            || p.display_name.trim().is_empty()
    }) || [&texts.en, &texts.ja, &texts.ko]
        .iter()
        .any(|s| s.trim().is_empty())
    {
        return Err(INVALID);
    }
    // Match the Gateway's registration order, independent of saved user choices.
    let default_provider = catalog.providers.first().ok_or(INVALID)?.id.clone();
    Ok(TtsDefaults {
        default_provider,
        catalog,
    })
}

#[tauri::command]
pub(super) fn local_tts_defaults() -> Result<TtsDefaults, &'static str> {
    read_catalog(include_str!(concat!(env!("OUT_DIR"), "/tts-catalog.json")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_incomplete_or_ambiguous_catalogs() {
        let mut catalog = json!({
            "providers":[{"id":"first","displayName":"First"}],
            "previewTexts":{"ja":"日","en":"English","ko":"한국어"}
        });
        let read = |v: &serde_json::Value| read_catalog(&v.to_string());
        assert!(read(&catalog).is_ok());
        for bad in [
            json!([]),
            json!([{"id":" ","displayName":"A"}]),
            json!([{"id":"one","displayName":"A"},{"id":"one","displayName":"B"}]),
            json!([{"id":"first","displayName":" "}]),
            json!([{"id":"first","displayName":"First","apiKey":"not public"}]),
        ] {
            let mut invalid = catalog.clone();
            invalid["providers"] = bad;
            assert!(read(&invalid).is_err());
        }
        catalog["previewTexts"]["ko"] = json!(" ");
        assert!(read(&catalog).is_err());
        catalog["previewTexts"]
            .as_object_mut()
            .unwrap()
            .remove("ko");
        assert!(read(&catalog).is_err());
    }

    #[test]
    #[ignore = "requires Bun and the Gateway workspace"]
    fn embedded_defaults_match_both_gateway_routes() {
        let result = std::process::Command::new("bun")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../../gateway"))
            .args(["-e", r#"
                import { createTtsRoutes } from "./src/transport/http/tts-routes.ts";
                import { createTtsDefaultsRoutes } from "./src/transport/http/tts-defaults-routes.ts";
                const {providers} = await (await createTtsRoutes().request("/api/tts-studio/providers")).json();
                const defaults = await (await createTtsDefaultsRoutes().request("/api/tts-studio/defaults")).json();
                console.log(JSON.stringify({...defaults, providers: providers.map(({id,displayName}) => ({id,displayName}))}));
            "#])
            .output().unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let reference: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(
            serde_json::to_value(local_tts_defaults().unwrap()).unwrap(),
            reference
        );
    }
}
