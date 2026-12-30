use super::*;
use lexdistill_storage::desktop::cards::Language;
use serde_json::{json, Value};
use std::io::Write;
use zip::{write::SimpleFileOptions, ZipWriter};

fn bank(title: &str, version: u32, word: &str) -> Vec<u8> {
    let mut zip = ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (file, data) in [
        (
            "index.json",
            json!({"title":title,"format":version,"revision":"2026"}),
        ),
        (
            "term_bank_1.json",
            json!([[word,"あめ","","",0,["雨水",{"type":"structured-content","content":[{"type":"text","text":" rain "},{"type":"image"}]}],1,"n"] ]),
        ),
        (
            "kanji_bank_1.json",
            json!([["空", "クウ", "そら から", "", ["sky"]]]),
        ),
        (
            "term_meta_bank_1.json",
            json!([[word,"pitch",{"reading":"あめ","pitches":[{"position":1},0]}],[word,"freq",{"reading":"あめ","frequency":"42"}]]),
        ),
    ] {
        zip.start_file(format!("dir/{file}"), SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data.to_string().as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn gz(raw: &str) -> Vec<u8> {
    let mut w = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    w.write_all(raw.as_bytes()).unwrap();
    w.finish().unwrap()
}

#[test]
fn builtin_parsers_and_thresholds() {
    let db = tempfile::tempdir().unwrap();
    let path = db.path().join("local.db");
    let actual = catalog().unwrap();
    let mut fixture: Value =
        serde_json::from_slice(&lexdistill_runtime::catalog_bytes().unwrap()).unwrap();
    for manifest in fixture["dictionaries"].as_array_mut().unwrap() {
        manifest["minEntryCount"] = json!(1);
    }
    let small = Catalog::decode(&serde_json::to_vec(&fixture).unwrap()).unwrap();
    small.ensure_store(&path, OWNER, 1_800_000_000_000).unwrap();
    let en = gz(
        r#"<LexicalResource><Lexicon><LexicalEntry id="word1"><Lemma writtenForm="sky" partOfSpeech="n"><Pronunciation>skai</Pronunciation></Lemma><Sense synset="s"/></LexicalEntry><Synset id="s"><Definition>blue &amp; clear</Definition></Synset></Lexicon></LexicalResource>"#,
    );
    let ja = gz(
        r#"<?xml version="1.0"?><!DOCTYPE JMdict [<!ENTITY n "noun">]><JMdict><entry><ent_seq>1</ent_seq><k_ele><keb>雨</keb></k_ele><r_ele><reb>あめ</reb></r_ele><sense><pos>&n;</pos><gloss xml:lang="ger">Regen</gloss><gloss>rain</gloss></sense></entry></JMdict>"#,
    );
    for (id, bytes, language, word, meaning) in [
        ("oewn-2025", en, Language::En, "sky", "blue & clear"),
        ("jmdict-e", ja, Language::Ja, "雨", "rain"),
        (
            "kengdic-2021",
            b"id\tword\treading\tgloss\n123\t\xeb\xac\xbc\t\twater;liquid\n".to_vec(),
            Language::Ko,
            "물",
            "water",
        ),
    ] {
        assert!(install_builtin(actual, &path, id, &bytes).is_err());
        let result = json!(install_builtin(&small, &path, id, &bytes).unwrap());
        assert_eq!(result["entryCount"], 1);
        assert_eq!(result["id"], id);
        let entries =
            json!(small.dictionary_lookup(&path, language, word, 20).unwrap())["entries"].clone();
        assert_eq!(entries[0]["meanings"][0], meaning);
        if language == Language::En {
            assert_eq!(entries[0]["pronunciation"]["ipa"], "skai");
        }
        if language == Language::Ja {
            assert_eq!(entries[0]["partOfSpeech"], "noun");
        }
        assert!(install_builtin(&small, &path, id, b"broken").is_err());
        assert_eq!(
            entries,
            json!(small.dictionary_lookup(&path, language, word, 20).unwrap())["entries"]
        );
    }
    let mut zip = ZipWriter::new(std::io::Cursor::new(Vec::new()));
    zip.start_file("index.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(br#"{"format":3,"revision":"1","title":"pitch"}"#)
        .unwrap();
    zip.start_file("term_meta_bank_1.json", SimpleFileOptions::default())
        .unwrap();
    zip.write_all(json!([["雨","pitch",{"reading":"あめ","pitches":[1]}],["雨","pitch",{"reading":"う","pitches":[2]}]]).to_string().as_bytes()).unwrap();
    let data = zip.finish().unwrap().into_inner();
    assert!(install_builtin(actual, &path, "kanjium-pitch", &data).is_err());
    let package = json!(install_builtin(&small, &path, "kanjium-pitch", &data).unwrap());
    assert_eq!(package["entryCount"], 2);
    // A valid term dictionary must not replace the pitch-only layer.
    assert!(install_builtin(&small, &path, "kanjium-pitch", &bank("Terms", 3, "雨")).is_err());
    let results = json!(small
        .dictionary_lookup(&path, Language::Ja, "雨", 20)
        .unwrap());
    let rain = results["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == "jmdict-e:jmdict-1")
        .unwrap();
    assert_eq!(rain["pronunciation"]["pitch"]["positions"], json!([1]));
    assert!(install_builtin(&small, &path, "missing", b"").is_err());
}

#[test]
fn custom_zip_replacement_metadata_and_failure() {
    let db = tempfile::tempdir().unwrap();
    let path = db.path().join("local.db");
    let c = catalog().unwrap();
    c.ensure_store(&path, OWNER, 1_800_000_000_000).unwrap();
    let save = |bytes: &[u8], lang| install_custom(c, &path, lang, bytes, "local-file");
    let good = bank("My 日本", 3, "雨");
    let first = json!(save(&good, Language::Ja).unwrap());
    assert_eq!(first["id"], "yomitan-custom-my-日本");
    assert_eq!(first["entryCount"], 2);
    assert_eq!(first["licenseName"], "用户自备（未验证）");
    for bad in [
        bank("My 日本", 2, "雨"),
        good[..good.len() / 2].to_vec(),
        vec![],
    ] {
        assert!(save(&bad, Language::Ja).is_err());
    }
    assert!(save(&good, Language::Ko).is_err());
    let get = |word| {
        let all = json!(c.dictionary_lookup(&path, Language::Ja, word, 20).unwrap());
        let mut entries = all["entries"].as_array().unwrap().clone();
        entries.retain(|e| {
            e["id"]
                .as_str()
                .unwrap()
                .starts_with("yomitan-custom-my-日本:")
        });
        json!(entries)
    };
    let e = &get("雨")[0];
    assert_eq!(e["meanings"], json!(["雨水", "rain"]));
    assert_eq!(e["frequency"], 42.0);
    assert_eq!(e["pronunciation"]["pitch"]["label"], "①/⓪");
    assert_eq!(get("空")[0]["partOfSpeech"], "kanji");
    let edit = serde_json::from_value(
        json!({"id":first["id"],"expected":{"enabled":true,"priority":0},"priority":42}),
    )
    .unwrap();
    c.update_dictionary_source(&path, edit).unwrap();
    let next = json!(save(&bank("My 日本", 3, "飴"), Language::Ja).unwrap());
    assert_eq!(next["priority"], 42);
    assert_eq!(get("雨"), json!([]));
    assert!(!c
        .dictionary_lookup(&path, Language::Ja, "雨", 20)
        .unwrap()
        .entries
        .is_empty());
    assert_eq!(get("飴")[0]["frequency"], 42.0);
}
