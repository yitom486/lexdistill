use super::*;
use lexdistill_storage::desktop::evidence::{AssessmentRead::*, AssessmentWrite::*};

const EN: Language = Language::En;
const NOW: i64 = 1_796_000_000_000;

fn origin(db: &Connection, name: &str, revision: u32) -> String {
    db.query_row(
        "SELECT id FROM assessment_origins WHERE external_id=?1 AND revision=?2",
        (name, revision),
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
#[ignore = "manual selection, frozen order, rollback and cross-runtime draft replay"]
fn manual_and_resume() {
    let (dir, path, c, _) = fixture("question-import");
    let db = Connection::open(&path).unwrap();
    let pick = origin(&db, "pick", 1);
    let fill = origin(&db, "fill", 2);
    let open = |input: Value| Open { input };
    let request = json!({"origins":[pick,fill],"mode":"exam","requestId":"manual"});
    let write = |cmd| c.assessment_write(&path, USER, EN, cmd, NOW);
    for invalid in [
        origin(&db, "fill", 1),
        origin(&db, "paused", 1),
        pick.clone(),
        "f".repeat(64),
    ] {
        assert!(
            write(open(
                json!({"requestId":"manual","mode":"exam","origins":[pick,invalid]})
            ))
            .is_err()
        );
    }
    for (user, lang) in [("other", EN), (USER, Language::Ja)] {
        assert!(
            c.assessment_write(&path, user, lang, open(request.clone()), NOW)
                .is_err()
        );
    }
    for extra in ["practiceToken", "coverageToken", "userId"] {
        let mut wrong = request.clone();
        wrong[extra] = json!("0".repeat(64));
        assert!(write(open(wrong)).is_err());
    }
    db.execute_batch("CREATE TRIGGER stop_open BEFORE INSERT ON assessment_paper_items WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(write(open(request.clone())).is_err());
    db.execute_batch("DROP TRIGGER stop_open").unwrap();
    assert_eq!(
        c.assessment_read(&path, USER, EN, Papers, NOW).unwrap(),
        json!([])
    );
    let receipt = write(open(request.clone())).unwrap();
    assert_eq!(receipt["request"], request);
    let paper = &receipt["paper"];
    let id = paper["id"].as_str().unwrap().to_owned();
    assert_eq!(paper["items"][0]["externalId"], "pick");
    assert_eq!(paper["items"][1]["externalId"], "fill");
    assert!(paper["items"][0].get("answer").is_none() && paper.get("review").is_none());
    assert_eq!(paper["answers"], json!(["", ""]));
    assert!(
        write(open(
            json!({"requestId":"manual","mode":"exam","origins":[fill,pick]})
        ))
        .is_err()
    );
    let save = |input: Value| Draft {
        id: id.clone(),
        input,
    };
    let draft = json!({"revision":0,"assistance":"assisted","answers":["A",""]});
    for (user, lang) in [("other", EN), (USER, Language::Ja)] {
        assert!(
            c.assessment_write(&path, user, lang, save(draft.clone()), NOW)
                .is_err()
        );
    }
    for answers in [
        json!(["A"]),
        json!(["C", ""]),
        json!(["", "\u{feff}"]),
        json!(["A", "😀".repeat(251)]),
    ] {
        let mut invalid = draft.clone();
        invalid["answers"] = answers;
        assert!(write(save(invalid)).is_err());
    }
    let saved = write(save(draft.clone())).unwrap();
    assert_eq!(saved["revision"], 1);
    assert_eq!(saved["answers"], draft["answers"]);
    assert_eq!(write(save(draft.clone())).unwrap(), saved);
    assert_eq!(write(open(request.clone())).unwrap()["paper"], saved);
    for (revision, assistance) in [(0, "assisted"), (1, "declared-solo"), (1, "unknown")] {
        assert!(
            write(save(
                json!({"revision":revision,"assistance":assistance,"answers":["B","is"]})
            ))
            .is_err()
        );
    }
    let file = dir.path().join("resume.json");
    fs::write(
        &file,
        json!({"request":request,"saved":saved,"draft":draft}).to_string(),
    )
    .unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(&file)
            .arg("question-import-resume")
            .status()
            .unwrap()
            .success()
    );
    let graded: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
    assert_eq!(write(open(request)).unwrap()["paper"], graded);
    assert!(write(save(draft)).is_err());
    assert_eq!(
        c.assessment_read(&path, USER, EN, Paper { id }, NOW)
            .unwrap(),
        graded
    );
}

#[test]
#[ignore = "the same operation id is independent in each language"]
fn separate_languages() {
    let (_dir, path, c, e) = fixture("question-import");
    let mut ids = std::collections::HashSet::new();
    for (lang, key, answer) in [(Language::Ja, "ja", "猫"), (Language::Ko, "ko", "색")] {
        let write = |cmd| c.assessment_write(&path, USER, lang, cmd, NOW);
        write(Import {
            file: e[key]["file"].clone(),
            token: e[key]["preview"]["token"].as_str().unwrap().into(),
        })
        .unwrap();
        let library = c.assessment_read(&path, USER, lang, Library, NOW).unwrap();
        let input = json!({"requestId":"shared","mode":"practice","origins":[library["items"][0]["origins"][0]["id"]]});
        let opened = write(Open {
            input: input.clone(),
        })
        .unwrap();
        let id = opened["paper"]["id"].as_str().unwrap().to_owned();
        assert!(ids.insert(id.clone()));
        let saved = write(Draft {
            id: id.clone(),
            input: json!({"revision":0,"answers":[answer],"assistance":"declared-solo"}),
        })
        .unwrap();
        assert_eq!(saved["answers"], json!([answer]));
        assert_eq!(write(Open { input }).unwrap()["paper"], saved);
        assert!(
            c.assessment_read(&path, USER, EN, Paper { id }, NOW)
                .is_err()
        );
    }
}

#[test]
#[ignore = "manual replay of a Gateway paper retains the original version after correction"]
fn resume_gateway_paper() {
    let (_dir, path, c, _) = fixture("assessment");
    let db = Connection::open(&path).unwrap();
    let (id, raw): (String, String) = db
        .query_row(
            "SELECT id,request_json FROM assessment_papers WHERE request_id='test2'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    let input: Value = serde_json::from_str(&raw).unwrap();
    let write = |cmd| c.assessment_write(&path, USER, EN, cmd, NOW);
    let opened = write(Open {
        input: input.clone(),
    })
    .unwrap();
    assert_eq!(opened["paper"]["id"], id);
    assert_eq!(opened["paper"]["revision"], 1);
    let mut stale = input.clone();
    stale["requestId"] = json!("new-selection");
    assert!(write(Open { input: stale }).is_err());
    let saved = write(Draft {
        id,
        input: json!({"revision":1,"answers":["sings"],"assistance":"declared-solo"}),
    })
    .unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(write(Open { input }).unwrap()["paper"], saved);
}

#[test]
#[ignore = "two independent windows must not fork one paper or overwrite answers"]
fn competing_windows() {
    let (_dir, path, c, _) = fixture("question-import");
    let db = Connection::open(&path).unwrap();
    let pick = origin(&db, "pick", 1);
    let start = || {
        c.assessment_write(
            &path,
            USER,
            EN,
            Open {
                input: json!({"requestId":"twice","mode":"practice","origins":[pick]}),
            },
            NOW,
        )
        .unwrap()
    };
    let (a, b) = std::thread::scope(|s| {
        let worker = s.spawn(start);
        (start(), worker.join().unwrap())
    });
    assert_eq!(a, b);
    let id = a["paper"]["id"].as_str().unwrap().to_owned();
    let save = |choice: &str| {
        c.assessment_write(
            &path,
            USER,
            EN,
            Draft {
                id: id.clone(),
                input: json!({"revision":0,"answers":[choice],"assistance":"unknown"}),
            },
            NOW,
        )
    };
    let (one, two) = std::thread::scope(|s| {
        let worker = s.spawn(|| save("A"));
        (save("B"), worker.join().unwrap())
    });
    assert_ne!(one.is_ok(), two.is_ok());
    let saved = one.or(two).unwrap();
    assert_eq!(saved["revision"], 1);
    assert_eq!(
        c.assessment_read(&path, USER, EN, Paper { id }, NOW)
            .unwrap(),
        saved
    );
}
