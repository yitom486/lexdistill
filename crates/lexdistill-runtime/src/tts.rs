//! Only public metadata from the pinned speech registry is shipped with the desktop.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[cfg(feature = "speech")]
#[path = "local_speech.rs"]
pub mod local;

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
pub struct TtsDefaults {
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

pub fn defaults() -> Result<TtsDefaults, &'static str> {
    read_catalog(include_str!("../resources/tts.json"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[cfg(feature = "speech")]
    #[tokio::test]
    async fn local_speech_is_loopback_only_and_checks_wav() {
        use super::local::{Speech, synthesize};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/v1", listener.local_addr().unwrap());
        let request = |url: &str| {
            serde_json::from_value::<Speech>(json!({"endpoint":url,"voice":"anna","model":"speech-test","speed":1.25,"text":"A test","key":"fixture"})).unwrap()
        };
        for url in [
            "http://example.org:8080",
            "http://localhost:9000/admin",
            "http://user@localhost:8000",
            "http://127.0.0.1:3000?key=x",
            "file:///tmp/voice",
        ] {
            assert!(request(url).url().is_err());
        }
        let server = tokio::spawn(async move {
            let mut wav = std::io::Cursor::new(Vec::new());
            let spec = hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            };
            let mut writer = hound::WavWriter::new(&mut wav, spec).unwrap();
            writer.write_sample(12_i16).unwrap();
            writer.finalize().unwrap();
            for bytes in [b"bad".to_vec(), wav.into_inner()] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut wire = Vec::new();
                while !wire.ends_with(b"}") {
                    let mut buf = [0; 1024];
                    let n = socket.read(&mut buf).await.unwrap();
                    assert!(n > 0 && wire.len() < 4096);
                    wire.extend_from_slice(&buf[..n]);
                }
                let raw = String::from_utf8(wire).unwrap();
                assert!(raw.starts_with("POST /v1/audio/speech HTTP/1.1"));
                assert!(raw.to_lowercase().contains("authorization: bearer fixture"));
                let body = raw.split_once("\r\n\r\n").unwrap().1;
                assert_eq!(
                    serde_json::from_str::<serde_json::Value>(body).unwrap(),
                    json!({"model":"speech-test","voice":"anna","speed":1.25,"input":"A test","response_format":"wav"})
                );
                socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: audio/wav\r\nContent-Length: {}\r\n\r\n",bytes.len()).as_bytes()).await.unwrap();
                socket.write_all(&bytes).await.unwrap();
            }
        });
        assert!(synthesize(request(&endpoint)).await.is_err());
        let wav = synthesize(request(&endpoint)).await.unwrap();
        assert_eq!(wav.sample_rate, 24000);
        assert_eq!(&wav.bytes[..4], b"RIFF");
        server.await.unwrap();
    }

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
}
