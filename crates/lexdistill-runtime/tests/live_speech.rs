#![cfg(feature = "speech")]
use lexdistill_runtime::tts::local::synthesize;
use serde_json::json;
use std::{env, io::Cursor};

#[tokio::test]
#[ignore = "requires an explicit local voice service endpoint, model and voice"]
async fn live_english_speech() {
    let request = serde_json::from_value(json!({
        "endpoint": env::var("LEXDISTILL_TEST_TTS_URL").unwrap(),
        "model": env::var("LEXDISTILL_TEST_TTS_MODEL").unwrap(),
        "voice": env::var("LEXDISTILL_TEST_TTS_VOICE").unwrap(),
        "text": "Good morning. Let's practice reading together.",
        "speed": 1.0
    }))
    .unwrap();
    let audio = synthesize(request).await.unwrap();
    let wav = hound::WavReader::new(Cursor::new(audio.bytes)).unwrap();
    let ms = u64::from(wav.duration()) * 1000 / u64::from(audio.sample_rate);
    assert!(ms > 250);
    let mut audible = 0;
    for sample in wav.into_samples::<i16>() {
        if sample.unwrap().unsigned_abs() > 32 {
            audible += 1;
        }
    }
    assert!(audible > audio.sample_rate / 20);
    eprintln!(
        "Verified {} Hz, {ms} ms of non-silent speech",
        audio.sample_rate
    );
}
