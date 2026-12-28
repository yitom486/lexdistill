use super::*;
use lexdistill_storage::desktop::evidence::{AssessmentRead::*, AssessmentWrite::*};

const NOW: i64 = 1_800_000_000_000;
const EN: Language = Language::En;

fn count(db: &Connection, table: &str) -> u32 {
    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
#[ignore = "recheck gateway previews, roll back interrupted imports, replay and reopen from Gateway"]
fn commit_and_reopen() {
    let (dir, path, c, e) = fixture("question-import");
    let db = Connection::open(&path).unwrap();
    let counts = || {
        (
            count(&db, "assessment_versions"),
            count(&db, "assessment_origins"),
        )
    };
    let before = counts();
    let request = |case: &str| Import {
        file: e[case]["file"].clone(),
        token: e[case]["preview"]["token"].as_str().unwrap().into(),
    };
    let write = |cmd, ms| c.assessment_write(&path, USER, EN, cmd, ms);
    for name in ["invalid", "conflict", "history"] {
        assert!(write(request(name), NOW).is_err());
    }
    for (user, lang) in [("other", EN), (USER, Language::Ja)] {
        assert!(
            c.assessment_write(&path, user, lang, request("commit"), NOW)
                .is_err()
        );
    }
    assert!(
        write(
            Import {
                file: e["commit"]["file"].clone(),
                token: "0".repeat(64)
            },
            NOW
        )
        .is_err()
    );
    assert_eq!(counts(), before);
    db.execute_batch(
        "CREATE TRIGGER interrupt_import BEFORE INSERT ON assessment_origins
        WHEN NEW.external_id='new' BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert!(write(request("commit"), NOW).is_err());
    assert_eq!(counts(), before);
    db.execute_batch("DROP TRIGGER interrupt_import").unwrap();

    let saved = write(request("commit"), NOW).unwrap();
    assert_eq!(
        saved,
        json!({"created":2,"skipped":0,"digest":e["commit"]["preview"]["digest"]})
    );
    assert_eq!(write(request("commit"), NOW + 100).unwrap()["skipped"], 2);
    assert!(write(request("stale"), NOW + 200).is_err());
    assert_eq!(counts(), (before.0 + 2, before.1 + 2));
    let source = json!({"category":" Travel ","rights":"original","text":"  A short trip.\n  ","url":null,"label":" Old walk "});
    let heading = write(
        Archive {
            material: source.clone(),
        },
        NOW,
    )
    .unwrap();
    assert_eq!(heading["label"], "Old walk");
    assert_eq!(heading["category"], "Travel");
    let receipt = dir.path().join("reopen.json");
    let input = json!({"file":e["commit"]["file"],"token":e["commit"]["preview"]["token"],"source":source,"heading":heading});
    fs::write(&receipt, input.to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(&receipt)
            .arg("question-import-reopen")
            .status()
            .unwrap()
            .success()
    );
    let expected: Value = serde_json::from_slice(&fs::read(&receipt).unwrap()).unwrap();
    let read = |cmd| c.assessment_read(&path, USER, EN, cmd, NOW).unwrap();
    assert_eq!(read(Library), expected["library"]);
    assert_eq!(read(Materials), expected["archive"]);
    assert_eq!(count(&db, "reading_materials"), 1);
    let id = expected["paper"]["id"].as_str().unwrap().into();
    assert_eq!(read(Paper { id }), expected["paper"]);
    assert_eq!(counts(), (before.0 + 2, before.1 + 2));
}

#[test]
#[ignore = "save new versions, replay existing gateway archives and reject damaged or invalid inputs"]
fn archive_replay() {
    let (_dir, path, c, e) = fixture("materials");
    let db = Connection::open(&path).unwrap();
    let save = |lang, material, ms| c.assessment_write(&path, USER, lang, Archive { material }, ms);
    let before = count(&db, "reading_materials");
    let en = &e["materials"]["en"];
    let first = &en["details"][1];
    let input = &first["material"];
    assert_eq!(
        save(EN, input.clone(), NOW).unwrap(),
        en["catalog"]["items"][1]
    );
    for patch in [
        json!({"url":"http://insecure.test"}),
        json!({"text":"  "}),
        json!({"category":"bad\nline"}),
        json!({"text":"a".repeat(1048577)}),
        json!({"revision":9}),
    ] {
        let mut bad = input.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(save(EN, bad, NOW).is_err());
    }
    assert_eq!(count(&db, "reading_materials"), before);
    let mut update = input.clone();
    update["text"] = json!("New revised original text.");
    let heading = save(EN, update.clone(), NOW).unwrap();
    assert_eq!(heading["revision"], 3);
    assert_eq!(save(EN, update.clone(), NOW + 1).unwrap(), heading);
    assert_eq!(save(Language::Ja, update, NOW).unwrap()["revision"], 1);
    let read = |id| {
        c.assessment_read(&path, USER, EN, Material { id }, NOW)
            .unwrap()
    };
    assert_eq!(read(first["id"].as_str().unwrap().into()), *first);
    db.execute(
        "UPDATE reading_materials SET body='changed' WHERE id=?1",
        [first["id"].as_str().unwrap()],
    )
    .unwrap();
    assert!(save(EN, input.clone(), NOW).is_err());
    assert_eq!(count(&db, "reading_materials"), before + 2);
}

#[test]
#[ignore = "two windows retry a source link and the same new archive concurrently"]
fn concurrent_writes() {
    let (_dir, path, c, e) = fixture("question-import");
    let db = Connection::open(&path).unwrap();
    let versions = count(&db, "assessment_versions");
    let origins = count(&db, "assessment_origins");
    let barrier = std::sync::Barrier::new(2);
    let run = |now| {
        barrier.wait();
        let result = c
            .assessment_write(
                &path,
                USER,
                EN,
                Import {
                    file: e["link"]["file"].clone(),
                    token: e["link"]["preview"]["token"].as_str().unwrap().into(),
                },
                now,
            )
            .unwrap();
        let heading=c.assessment_write(&path,USER,EN,Archive{material:json!({
            "label":"Concurrent","category":"Notes","text":"Only one body","url":null,"rights":"authorized"
        })},now).unwrap();
        (result, heading)
    };
    let ((one, a), (two, b)) = std::thread::scope(|s| {
        let other = s.spawn(|| run(NOW + 100));
        (run(NOW), other.join().unwrap())
    });
    assert_eq!(a, b);
    assert_eq!(a["revision"], 1);
    assert!(
        (one["created"] == 2 && two["skipped"] == 2)
            || (one["skipped"] == 2 && two["created"] == 2)
    );
    assert_eq!(count(&db, "assessment_versions"), versions);
    assert_eq!(count(&db, "assessment_origins"), origins + 2);
    assert_eq!(count(&db, "reading_materials"), 1);
    let archive = c
        .assessment_read(&path, "other", EN, Materials, NOW)
        .unwrap();
    assert_eq!(archive["items"], json!([]));
    // The other source still uses the previous accepted answer.
    let proposal = e["commit"]["file"].clone();
    let decision = c
        .assessment_read(
            &path,
            USER,
            EN,
            ImportPreview {
                file: proposal.clone(),
            },
            NOW,
        )
        .unwrap();
    assert_eq!(decision["invalid"], 1);
    assert!(
        c.assessment_write(
            &path,
            USER,
            EN,
            Import {
                file: proposal,
                token: e["commit"]["preview"]["token"].as_str().unwrap().into()
            },
            NOW
        )
        .is_err()
    );
    assert_eq!(count(&db, "assessment_origins"), origins + 2);
}

#[test]
#[ignore = "full-size CSV retries must not create extra rows"]
fn full_batch() {
    let (_dir, path, c, e) = fixture("question-import");
    let db = Connection::open(&path).unwrap();
    let versions = count(&db, "assessment_versions");
    let origins = count(&db, "assessment_origins");
    let write = || {
        c.assessment_write(
            &path,
            USER,
            EN,
            Import {
                file: e["capacity"]["file"].clone(),
                token: e["capacity"]["preview"]["token"].as_str().unwrap().into(),
            },
            NOW,
        )
        .unwrap()
    };
    assert_eq!(write()["created"], 500);
    assert_eq!(write()["skipped"], 500);
    assert_eq!(count(&db, "assessment_versions"), versions + 500);
    assert_eq!(count(&db, "assessment_origins"), origins + 500);
    assert!(
        !db.prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
}
