use super::*;

fn spec(lang: Language, prefix: &str) -> Value {
    json!({"language":lang,"title":"Private course","version":"private-v2","source":"secret-source","materials":"unopened","rows":[
        {"skillId":format!("{prefix}.reading.detail"),"type":"choice","level":"A2","count":1,"points":9},
        {"skillId":format!("{prefix}.vocab"),"type":"fill","level":null,"count":1,"points":2}
    ]})
}

fn source(path: &Path, lang: Language, syllabus: &Value) -> QuestionSource {
    let (report, waiting) = plan_syllabus(path, lang, syllabus).unwrap();
    assert!(!waiting);
    assert_eq!(
        report,
        data(
            path,
            lang,
            Read::Coverage {
                syllabus: syllabus.clone()
            }
        )
    );
    QuestionSource::Syllabus {
        syllabus: syllabus.clone(),
        token: report["token"].as_str().unwrap().into(),
    }
}

#[test]
fn generation_examples_do_not_supply_a_correct_option() {
    let dir = tempdir().unwrap();
    let path = &dir.path().join("examples.db");
    let material = setup(path, En, sample());
    let gaps = preview(path, En, source(path, En, &spec(En, "en"))).unwrap();
    for preview in [material, gaps] {
        let text = prompt(&preview);
        let (task, input) = text.rsplit_once('\n').unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(input).unwrap(),
            *preview.payload()
        );
        for key in 'A'..='H' {
            let example = format!(r#""answer":"{key}""#);
            assert!(
                !task.contains(&example),
                "generation example anchors option {key}"
            );
        }
    }
}

fn batch() -> Value {
    let mut v = reply();
    v["questions"][0]["passage"] = sample()["text"].clone();
    v["questions"].as_array_mut().unwrap().push(json!({"number":2,"passage":"The train arrives on Monday.","prompt":"The train arrives on ___.","quote":"on Monday","answer":"Monday","explanation":"周一到站。"}));
    v
}

#[test]
fn only_missing_fields_are_sent_and_pending_questions_require_review() {
    let dir = tempdir().unwrap();
    let path = &dir.path().join("test.db");
    learning_progress(path, Some(En)).unwrap();
    let s = spec(En, "en");
    let p = preview(path, En, source(path, En, &s)).unwrap();
    assert_eq!(
        p.payload(),
        &json!({"language":"en","slots":[
            {"skillId":"en.reading.detail","type":"choice","level":"A2"},
            {"skillId":"en.vocab","type":"fill","level":null}
        ]})
    );
    assert!(!prompt(&p).contains("Private"));
    assert!(!prompt(&p).contains("secret-source"));
    assert!(preview(path, Ko, source(path, En, &s)).is_err());
    let result = complete(&begin(&p, "missing"), batch()).unwrap();
    let ids = result["versionIds"].as_array().unwrap();
    assert_eq!(ids.len(), 2);
    let (r, waiting) = plan_syllabus(path, En, &s).unwrap();
    assert_eq!(r["missing"], 2);
    assert!(waiting);
    assert!(
        catalog()
            .unwrap()
            .begin_questions(&p, request("duplicate"), now().unwrap())
            .is_err()
    );
    let pending = data(path, En, Read::Pending);
    for (i, id) in ids.iter().enumerate() {
        let row = pending["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["versionId"] == *id)
            .unwrap();
        for key in ["type", "level", "skillId"] {
            assert_eq!(row["content"][key], s["rows"][i][key]);
        }
        assert_eq!(row["provenance"]["parser"], "syllabus-ai-v1");
        curriculum::assessment_write(path,En,Write::Review{ input:json!({"requestId":format!("review-{i}"),"action":if i==0{"approve"}else{"reject"},"versionId":id})}).unwrap();
    }
    let fresh = preview(path, En, source(path, En, &s)).unwrap();
    assert_eq!(fresh.payload()["slots"], json!([p.payload()["slots"][1]]));
    assert!(
        catalog()
            .unwrap()
            .begin_questions(&p, request("outdated"), now().unwrap())
            .is_err()
    );
    let mut v = batch()["questions"][1].clone();
    v["number"] = json!(1);
    v["passage"] = sample()["text"].clone();
    v["answer"] = json!("cafe");
    v["quote"] = json!("small cafe");
    assert!(complete(&begin(&fresh, "known"), json!({"questions":[v]})).is_err());
    assert_eq!(data(path, En, Read::Pending)["items"], json!([]));
}

#[test]
fn stale_and_invalid_batches_never_register_partial_drafts() {
    let dir = tempdir().unwrap();
    let path = &dir.path().join("test.db");
    learning_progress(path, Some(En)).unwrap();
    let s = spec(En, "en");
    let p = preview(path, En, source(path, En, &s)).unwrap();
    let mut bad = batch();
    bad["questions"][1]["level"] = json!("B2");
    assert!(complete(&begin(&p, "spoof"), bad).is_err());
    let mut same = batch();
    same["questions"][1]["passage"] = sample()["text"].clone();
    same["questions"][1]["quote"] = json!("runs a small cafe");
    same["questions"][1]["answer"] = json!("cafe");
    assert!(complete(&begin(&p, "duplicate"), same).is_err());
    assert_eq!(data(path, En, Read::Library)["items"], json!([]));
    let job = begin(&p, "concurrent");
    let file = json!({"format":"csv","label":"Class","rights":"original","url":null,
        "text":"id,language,type,skillId,prompt,answer,explanation\nq2,en,fill,en.vocab,I drink ___.,water,Water 表示水。"});
    let import = data(path, En, Read::ImportPreview { file: file.clone() });
    curriculum::assessment_write(
        path,
        En,
        Write::Import {
            file,
            token: import["token"].as_str().unwrap().into(),
        },
    )
    .unwrap();
    assert_eq!(plan_syllabus(path, En, &s).unwrap().0["missing"], 1);
    assert!(complete(&job, batch()).is_err());
    assert_eq!(data(path, En, Read::Pending)["items"], json!([]));
    assert_eq!(
        data(
            path,
            En,
            Read::Status {
                id: "concurrent".into()
            }
        )["status"],
        "failed"
    );
}

#[test]
fn mixed_levels_and_language_prefixes_are_bound_to_the_preview() {
    let dir = tempdir().unwrap();
    let path = &dir.path().join("test.db");
    for (lang, prefix) in [(En, "en"), (Ja, "jp"), (Ko, "ko")] {
        learning_progress(path, Some(lang)).unwrap();
        let mut s = spec(lang, prefix);
        s["rows"][1]["count"] = json!(7);
        let p = preview(path, lang, source(path, lang, &s)).unwrap();
        let slots = p.payload()["slots"].as_array().unwrap();
        assert_eq!(slots.len(), 5);
        assert_eq!(p.payload()["language"], json!(lang));
        assert_eq!(slots[0]["level"], "A2");
        assert!(
            slots[1..]
                .iter()
                .all(|v| v["skillId"] == format!("{prefix}.vocab") && v["type"] == "fill")
        );
    }
}
