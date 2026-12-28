use super::*;

#[test]
#[ignore = "15 built-in passages against the browser route with a fresh database"]
fn local_templates() {
    let (dir, _, catalog, fixture) = fixture("reading");
    let now = fixture["ms"].as_i64().unwrap();
    let path = dir.path().join("reading.db");
    catalog.prepare(&path, USER, Language::En, now).unwrap();
    let sample = dir.path().join("reading-templates.json");
    assert!(
        Command::new("bun")
            .arg("tests/reading_templates.ts")
            .arg(&sample)
            .status()
            .unwrap()
            .success()
    );
    let samples: Vec<Value> = serde_json::from_slice(&fs::read(sample).unwrap()).unwrap();
    let active = |request: Value, when| {
        let raw = json!({"operation":"studyCurriculum","userId":USER,"query":{"action":"readingTemplate","request":request}});
        catalog.study_request(&path, USER, serde_json::from_value(raw).unwrap(), when)
    };
    assert_eq!(samples.len(), 15);
    let db = Connection::open(&path).unwrap();
    let count = || {
        db.query_row(
            "SELECT count(*) FROM documents WHERE user_id=? AND id LIKE 'read_ai_%'",
            [USER],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    let before = count();
    for entry in &samples {
        let request = &entry["request"];
        let saved = active(request.clone(), now).unwrap();
        assert_eq!(saved["userId"], USER);
        assert_eq!(saved["requestId"], request["requestId"]);
        assert_eq!(saved, active(request.clone(), now + 1000).unwrap());
        let mut actual = saved["data"].clone();
        assert!(
            actual
                .as_object_mut()
                .unwrap()
                .remove("createdAt")
                .unwrap()
                .is_string()
        );
        assert_eq!(actual, entry["expected"]);
        let mut changed = request.clone();
        changed["topic"] = json!("other");
        assert!(active(changed, now).is_err());
    }
    for (field, value) in [
        ("topic", json!(" ")),
        ("topic", json!("🌱".repeat(101))),
        ("requestId", json!("not-a-uuid")),
        ("difficulty", json!(6)),
    ] {
        let mut invalid = samples[0]["request"].clone();
        invalid["requestId"] = json!("00000000-0000-4000-8000-000000000100");
        invalid[field] = value;
        assert!(active(invalid, now).is_err());
    }
    assert_eq!(count(), before + 15);
}

#[test]
#[ignore = "Gateway reading parity, privacy, retry, atomicity, next-day transfer and restart"]
fn passages() {
    let (dir, base, catalog, expected) = fixture("reading");
    let path = dir.path().join("study.db.before");
    let ms = expected["ms"].as_i64().unwrap();
    let later = ms + 86_400_000;
    let db = Connection::open(&path).unwrap();
    let list = |when| catalog.reading_sets(&path, USER, None, None, when).unwrap();
    assert_eq!(list(ms), expected["initial"]);
    assert_eq!(catalog.news_topics(), &expected["topics"]);
    assert_eq!(catalog.generation_presets(), &expected["presets"]);
    let fresh = dir.path().join("blank.db");
    catalog.prepare(&fresh, USER, Language::Ja, ms).unwrap();
    let seeds = catalog.reading_sets(&fresh, USER, None, None, ms).unwrap();
    assert_eq!(
        seeds.as_array().unwrap().len() + 3,
        list(ms).as_array().unwrap().len()
    );
    let filtered = catalog
        .reading_sets(&path, USER, Some(Language::Ja), Some("news"), ms)
        .unwrap();
    assert_eq!(filtered.as_array().unwrap().len(), 1);
    assert_eq!(filtered[0]["sourceKind"], "rss_summary");
    let first = &expected["cases"][0]["input"];
    let save = |request: Value| catalog.submit_reading(&path, USER, Language::Ja, request, ms);
    assert!(
        catalog
            .submit_reading(&path, USER, Language::Ko, first.clone(), ms)
            .is_err()
    );
    for (key, value) in [
        ("setId", json!("otherJA")),
        ("setId", json!("default_userJA")),
        ("score", json!(3)),
        ("answers", json!(["Z", "B", "C"])),
        ("answers", json!(["A"])),
        ("round", json!(2)),
    ] {
        let mut bad = first.clone();
        bad[key] = value;
        assert!(save(bad).is_err());
    }
    db.execute_batch("CREATE TRIGGER fail_log BEFORE UPDATE ON study_activity_logs BEGIN SELECT RAISE(ABORT,'stop'); END;").unwrap();
    assert!(save(first.clone()).is_err());
    assert_eq!(list(ms), expected["initial"]);
    db.execute_batch("DROP TRIGGER fail_log").unwrap();
    for case in expected["cases"].as_array().unwrap() {
        let lang = match case["language"].as_str().unwrap() {
            "JA" => Language::Ja,
            "EN" => Language::En,
            _ => Language::Ko,
        };
        let send = |v| catalog.submit_reading(&path, USER, lang, v, ms);
        assert_eq!(send(case["input"].clone()).unwrap(), case["receipt"]);
        assert_eq!(send(case["input"].clone()).unwrap(), case["receipt"]);
        let mut conflict = case["input"].clone();
        conflict["answers"][0] = json!("C");
        assert!(send(conflict).is_err());
    }
    assert!(save(first.clone()).is_err());
    assert_eq!(list(ms), expected["final"]);
    let transfer = |user: &str, answer: &str, time| {
        catalog.review_reading(
            &path,
            user,
            Language::Ja,
            json!({"setId":"sample-JA","round":1,"answer":answer}),
            time,
        )
    };
    assert!(transfer(USER, "C", ms).is_err());
    assert!(transfer(USER, "Z", later).is_err());
    assert!(transfer("another", "C", later).is_err());
    let due = catalog
        .reading_sets(&path, USER, Some(Language::Ja), Some("news"), later)
        .unwrap();
    assert_eq!(due[0]["review"]["due"], true);
    let result = transfer(USER, "C", later).unwrap();
    assert_eq!(result["result"]["correct"], true);
    assert_eq!(transfer(USER, "C", later).unwrap(), result);
    assert!(transfer(USER, "B", later).is_err());
    let counts = |db: &Connection| {
        db.query_row(
            "SELECT sum(reading_count),sum(quizzes_count) FROM study_activity_logs",
            [],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .unwrap()
    };
    assert_eq!(counts(&db), (6, 18));
    assert_eq!(counts(&db), counts(&Connection::open(base).unwrap()));
    drop(db);
    assert!(
        Command::new("bun")
            .arg("tests/reading_reference.ts")
            .arg(path)
            .arg(dir.path().join("out"))
            .arg("reopen")
            .status()
            .unwrap()
            .success()
    );
}
