use super::*;
use lexdistill_storage::desktop::evidence::{AssessmentRead::*, AssessmentWrite};

const EN: Language = Language::En;
fn command(kind: &str, data: &Value, input: &Value) -> AssessmentWrite {
    let mut request = json!({"kind":kind,"input":input});
    if kind == "evidence" {
        request["id"] = data["paper"]["id"].clone();
    }
    serde_json::from_value(request).unwrap()
}

#[test]
#[ignore = "compare all language and hidden-text draft guards with the learning package"]
fn decisions_categories() {
    let (_dir, path, c, e) = fixture("decision-categories");
    for (lang, name) in [(EN, "en"), (Language::Ja, "ja"), (Language::Ko, "ko")] {
        let data = c.assessment_read(&path, USER, lang, Pending, 0).unwrap();
        for (item, expected) in data["items"]
            .as_array()
            .unwrap()
            .iter()
            .zip(e[name]["items"].as_array().unwrap())
        {
            assert_eq!(
                item.get("conflict"),
                expected.get("conflict"),
                "{}",
                item["content"]["prompt"]
            );
            if !expected["conflict"].is_null() {
                let input =
                    json!({"action":"approve","requestId":"invalid","versionId":item["versionId"]});
                assert!(
                    c.assessment_write(&path, USER, lang, command("review", &e, &input), 0)
                        .is_err()
                );
            }
        }
        assert_eq!(data, e[name]);
    }
}

#[test]
#[ignore = "decisions are scoped, transactional, idempotent, and compatible with Gateway replay"]
fn decisions_roundtrip() {
    let (dir, path, c, e) = fixture("decision");
    let now = e["now"].as_i64().unwrap();
    let write = |kind: &str, input: &Value| {
        c.assessment_write(&path, USER, EN, command(kind, &e, input), now)
    };
    let read = |cmd| c.assessment_read(&path, USER, EN, cmd, now).unwrap();
    let paper = || {
        read(Paper {
            id: e["paper"]["id"].as_str().unwrap().to_owned(),
        })
    };
    let db = Connection::open(&path).unwrap();
    for (user, lang) in [("other", EN), (USER, Language::Ja)] {
        for (kind, input) in [("review", "approve"), ("evidence", "dispute")] {
            assert!(
                c.assessment_write(&path, user, lang, command(kind, &e, &e[input]), now)
                    .is_err()
            );
        }
    }
    let mut wrong = e["dispute"].clone();
    wrong["ordinal"] = json!(1);
    assert!(write("evidence", &wrong).is_err());
    assert!(write("evidence", &e["restore"]).is_err());
    db.execute_batch("CREATE TRIGGER stop_review BEFORE INSERT ON assessment_reviews BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(write("review", &e["approve"]).is_err());
    assert!(write("evidence", &e["dispute"]).is_err());
    assert_eq!(paper(), e["paper"]);
    assert_eq!(read(Pending)["items"].as_array().unwrap().len(), 1);
    db.execute_batch("DROP TRIGGER stop_review").unwrap();
    for _ in 0..2 {
        assert_eq!(write("review", &e["approve"]).unwrap(), e["approved"]);
        assert_eq!(write("evidence", &e["dispute"]).unwrap(), e["paused"]);
    }
    assert_eq!(read(Pending)["items"], json!([]));
    assert_eq!(paper(), e["excluded"]);
    assert_eq!(read(Profile), e["profile"]);
    assert!(write("review", &e["reject"]).is_err());
    let mut collision = e["restore"].clone();
    collision["requestId"] = e["approve"]["requestId"].clone();
    assert!(write("evidence", &collision).is_err());
    assert_eq!(write("evidence", &e["restore"]).unwrap(), e["restored"]);
    assert!(write("evidence", &e["dispute"]).is_err());
    assert_eq!(paper(), e["paper"]);
    let dest = dir.path().join("decision.json");
    fs::write(&dest, e.to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(dest)
            .arg("decision-replay")
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(
        db.query_row("SELECT count(*) FROM assessment_reviews", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        3
    );
}

#[test]
#[ignore = "latest blind verdict gates approval, running blocks both and two windows cannot both decide"]
fn decision_blind() {
    let (_dir, path, c, e) = fixture("decision");
    let now = e["now"].as_i64().unwrap();
    let db = Connection::open(&path).unwrap();
    let decide =
        |key: &str| c.assessment_write(&path, USER, EN, command("review", &e, &e[key]), now);
    let token = &e["approve"]["versionId"];
    db.execute("INSERT INTO assessment_model_requests VALUES(?1,'en','blind','questions',?2,?3,'local','fixture',NULL,'running',?4,NULL,NULL)",
    rusqlite::params![USER,"b".repeat(64),token.as_str().unwrap(),e["paper"]["openedAt"].as_str().unwrap()]).unwrap();
    assert!(decide("approve").is_err() && decide("reject").is_err());
    let receipt = json!({"versionId":token,"requestId":"blind","modelId":"fixture","verdict":"disagree","answer":"B"});
    db.execute("UPDATE assessment_model_requests SET status='completed',finished_at=started_at,result_json=?1",[receipt.to_string()]).unwrap();
    assert!(decide("approve").is_err());
    db.execute_batch("UPDATE assessment_model_requests SET status='cancelled',result_json=NULL")
        .unwrap();
    std::thread::scope(|s| {
        let other = s.spawn(|| decide("reject"));
        let approved = decide("approve");
        assert_ne!(other.join().unwrap().is_ok(), approved.is_ok());
    });
    assert_eq!(
        db.query_row("SELECT count(*) FROM assessment_reviews", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
#[ignore = "conflicting new sources must not silently reactivate old answers"]
fn decision_conflict() {
    let (_dir, path, c, e) = fixture("decision");
    let now = e["now"].as_i64().unwrap();
    let write = |cmd| c.assessment_write(&path, USER, EN, cmd, now);
    let read = |cmd| c.assessment_read(&path, USER, EN, cmd, now).unwrap();
    let mut q = read(Pending)["items"][0]["content"].clone();
    q["language"] = json!("en");
    q["id"] = json!("copy");
    let import = |label: &str, answer: &str| {
        let mut row = q.clone();
        row["answer"] = json!(answer);
        row["explanation"] = json!(label);
        let file = json!({"format":"json","label":label,"url":null,"rights":"original","text":json!([row]).to_string()});
        let preview = read(ImportPreview { file: file.clone() });
        write(AssessmentWrite::Import {
            file,
            token: preview["token"].as_str().unwrap().into(),
        })
        .unwrap();
    };
    import("first", "B");
    assert!(write(command("review", &e, &e["approve"])).is_err());
    let reject = || write(command("review", &e, &e["reject"])).unwrap();
    assert_eq!(reject(), reject());
    let library = read(Library);
    let first = library["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|q| q["state"] == "approved")
        .unwrap();
    let opened = write(AssessmentWrite::Open {
        input: json!({"requestId":"manual","mode":"exam","origins":[first["origins"][0]["id"]]}),
    })
    .unwrap();
    let id = opened["paper"]["id"].as_str().unwrap().to_string();
    let change = |action: &str| {
        write(AssessmentWrite::Evidence {
            id: id.clone(),
            input: json!({
        "action":action,"requestId":action,"versionId":first["versionId"],"ordinal":0}),
        })
    };
    assert!(change("dispute").is_err());
    let original = write(AssessmentWrite::Submit {
        id: id.clone(),
        input: json!({"revision":0,"assistance":"declared-solo","answers":["B"]}),
    })
    .unwrap();
    change("dispute").unwrap();
    import("other", "A");
    assert!(change("restore").is_err());
    let paper = read(Paper { id });
    assert_eq!(paper["items"][0]["state"], "excluded");
    assert_eq!(paper["score"], original["score"]);
    let db = Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM assessment_reviews", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
}
