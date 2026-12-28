use lexdistill_storage::desktop::{cards::Language, catalog::Catalog};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{fs, process::Command};

#[path = "practice_plan/objective.rs"]
mod objective;
#[path = "practice_plan/subjective.rs"]
mod subjective;

const USER: &str = "student_web_01";
fn fixture() -> (tempfile::TempDir, std::path::PathBuf, Catalog, Value) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    let reference = dir.path().join("expected.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("bun")
            .arg("tests/practice_plan_reference.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected: Value = serde_json::from_slice(&fs::read(&reference).unwrap()).unwrap();
    (dir, path, catalog, expected)
}

#[test]
#[ignore = "compares frozen runs with the Gateway and learning package"]
fn practice_plan_reads() {
    let (_dir, path, catalog, expected) = fixture();
    let en = Language::En;
    for (name, language) in [("en", en), ("ja", Language::Ja), ("ko", Language::Ko)] {
        assert_eq!(
            json!(catalog.practice_templates(&path, USER, language).unwrap()),
            expected[name]
        );
    }
    let coach = |input| {
        catalog
            .study_request(&path, USER, serde_json::from_value(input).unwrap(), 0)
            .unwrap()
    };
    for (lang, include_disabled, name) in [
        (None, false, "active"),
        (None, true, "all"),
        (Some("en"), true, "en"),
        (Some("ja"), false, "ja"),
        (Some("ko"), false, "ko"),
    ] {
        let request = json!({"operation":"studyTemplates","userId":USER,"language":lang,"includeDisabled":include_disabled});
        let result = coach(request.clone());
        assert_eq!(result["templates"], expected[name]);
        for key in ["operation", "userId", "language", "includeDisabled"] {
            assert_eq!(result[key], request[key]);
        }
    }
    for id in ["done", "live", "jp", "foreign", "missing"] {
        let result = coach(json!({"operation":"studyTemplate","userId":USER,"templateId":id}));
        assert_eq!(result["templateId"], id);
        let template = expected["all"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == id);
        assert_eq!(&result["template"], template.unwrap_or(&Value::Null));
    }
    let runs = |language: Option<&str>| {
        coach(json!({"operation":"studyRuns","userId":USER,"language":language}))["runs"].clone()
    };
    assert_eq!(
        runs(None),
        json!([
            expected["jp"]["progress"]["run"],
            expected["live"]["progress"]["run"]
        ])
    );
    assert_eq!(
        runs(Some("en")),
        json!([expected["live"]["progress"]["run"]])
    );
    assert_eq!(runs(Some("ko")), json!([]));
    let headers = catalog.practice_runs(&path, USER, en).unwrap();
    assert_eq!(
        headers.iter().map(|r| &r["id"]).collect::<Vec<_>>(),
        vec!["live", "done"]
    );
    for (id, lang) in [("done", en), ("live", en), ("jp", Language::Ja)] {
        let data = &expected[id];
        assert_eq!(
            catalog.practice_run(&path, USER, lang, id).unwrap(),
            data["progress"]
        );
        assert_eq!(
            json!(catalog.practice_run_items(&path, USER, lang, id).unwrap()),
            data["items"]
        );
        assert_eq!(
            catalog
                .practice_summary(&path, USER, lang, id, 1800000000000)
                .unwrap(),
            data["summary"]
        );
    }
    for id in ["foreign", "jp", "missing"] {
        assert!(catalog.practice_run(&path, USER, en, id).is_err());
        assert!(catalog.practice_run_items(&path, USER, en, id).is_err());
        assert!(catalog.practice_summary(&path, USER, en, id, 0).is_err());
    }
    let db = Connection::open(&path).unwrap();
    db.execute(
        "INSERT INTO placement_exams(id,user_id,language,target_level,run_id,created_at)
        VALUES ('exam',?1,'en','BEGINNER','live','2026-12-20')",
        [USER],
    )
    .unwrap();
    assert_eq!(catalog.practice_runs(&path, USER, en).unwrap().len(), 1);
    assert!(catalog.practice_run(&path, USER, en, "live").is_ok());
    assert_eq!(runs(None), json!([expected["jp"]["progress"]["run"]]));
    db.execute(
        "UPDATE practice_plan_runs SET status='GRADING' WHERE id='jp'",
        [],
    )
    .unwrap();
    assert_eq!(runs(None), json!([]));
    for change in ["language='ja'", "user_id='other'", "question_json='{}'"] {
        db.execute(
            &format!("UPDATE practice_items SET {change} WHERE id='z0'"),
            [],
        )
        .unwrap();
        assert!(catalog.practice_run_items(&path, USER, en, "done").is_err());
        db.execute(
            "UPDATE practice_items SET language='en',user_id=?1 WHERE id='z0'",
            [USER],
        )
        .unwrap();
    }
    db.execute(
        "UPDATE practice_plan_runs SET blocks_json='[]' WHERE id='live'",
        [],
    )
    .unwrap();
    assert!(catalog.practice_run(&path, USER, en, "live").is_err());
}

#[test]
#[ignore = "writes templates in a synthetic Gateway database and reopens it through Drizzle"]
fn practice_template_changes() {
    let (dir, path, catalog, expected) = fixture();
    let en = Language::En;
    let source = &expected["en"][0];
    let before = catalog.practice_run(&path, USER, en, "done").unwrap();
    let write = |change: Value, ms| {
        catalog.change_practice_template(
            &path,
            USER,
            en,
            serde_json::from_value(change).unwrap(),
            ms,
        )
    };
    let time = 1800000000000;
    let mut draft = source.clone();
    draft["id"] = json!("tpl_new");
    draft["revision"] = json!(0);
    draft["blocks"][0]["kind"] = json!("WRITING");
    draft["blocks"][0]["gradingMode"] = json!("AI_BATCH");
    draft["blocks"][0]["count"] = json!(20);
    let create = json!({"kind":"save","template":draft});
    let saved = write(create.clone(), time).unwrap();
    assert_eq!(saved["revision"], 1);
    assert_eq!(saved["createdAt"], "2027-01-15T08:00:00.000Z");
    assert_eq!(write(create, time + 1).unwrap(), saved);

    let mut edit = saved.clone();
    edit["name"] = json!("My weekly plan");
    let save = json!({"kind":"save","template":edit,"previous":saved});
    let updated = write(save.clone(), time + 2).unwrap();
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["createdAt"], saved["createdAt"]);
    assert_eq!(write(save.clone(), time + 3).unwrap(), updated);
    edit["name"] = json!("Stale");
    assert!(
        write(
            json!({"kind":"save","template":edit,"previous":saved}),
            time + 4
        )
        .is_err()
    );

    let copy = json!({"kind":"copy","previous":updated,"id":"tpl_copy"});
    let copied = write(copy.clone(), time + 5).unwrap();
    assert_eq!(copied["revision"], 1);
    assert_eq!(copied["name"], "My weekly plan（副本）");
    assert_eq!(copied["enabled"], false);
    assert_eq!(copied["schedule"], updated["schedule"]);
    assert_ne!(copied["blocks"][0]["id"], updated["blocks"][0]["id"]);
    assert_eq!(write(copy, time + 6).unwrap(), copied);
    let toggle = json!({"kind":"toggle","previous":updated,"enabled":false});
    let disabled = write(toggle.clone(), time + 7).unwrap();
    assert_eq!(disabled["revision"], 2);
    assert_eq!(disabled["enabled"], false);
    assert_eq!(write(toggle, time + 8).unwrap(), disabled);
    for kind in ["save", "delete", "copy"] {
        let stale = match kind {
            "save" => json!({"kind":kind,"template":updated,"previous":updated}),
            "copy" => json!({"kind":kind,"previous":updated,"id":"tpl_stale"}),
            _ => json!({"kind":kind,"previous":updated}),
        };
        assert!(write(stale, time + 9).is_err());
    }
    let delete = json!({"kind":"delete","previous":expected["en"][1]});
    assert_eq!(
        write(delete.clone(), time + 10).unwrap(),
        json!({"id":"done","deleted":true})
    );
    assert!(write(delete, time + 11).is_ok());
    assert!(
        write(
            json!({"kind":"save","previous":expected["en"][1],"template":expected["en"][1]}),
            time + 12
        )
        .is_err()
    );
    assert_eq!(
        catalog.practice_run(&path, USER, en, "done").unwrap(),
        before
    );
    let list = catalog.practice_templates(&path, USER, en).unwrap();
    assert_eq!(list, vec![disabled, copied, source.clone()]);
    let file = dir.path().join("reopen.json");
    fs::write(&file, serde_json::to_vec(&list).unwrap()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/practice_plan_reference.ts")
            .arg(&path)
            .arg(&file)
            .arg("verify")
            .status()
            .unwrap()
            .success()
    );
}

#[test]
#[ignore = "checks template validation, ownership and rollback"]
fn practice_template_rejections() {
    let (_dir, path, catalog, expected) = fixture();
    let en = Language::En;
    let source = &expected["en"][0];
    let write = |change: Value| {
        catalog.change_practice_template(
            &path,
            USER,
            en,
            serde_json::from_value(change).unwrap(),
            1800000000000,
        )
    };
    let mut draft = source.clone();
    draft["id"] = json!("new");
    draft["revision"] = json!(0);
    let invalid = [
        ("name", json!("  ")),
        ("revision", json!(3)),
        ("language", json!("ja")),
        ("userId", json!("other")),
        ("id", json!("foreign")),
        ("id", json!("jp")),
        ("id", json!("done")),
        ("schedule", json!({"kind":"weekly","weekdays":[1,1]})),
        ("blocks", json!([draft["blocks"][0], draft["blocks"][0]])),
        ("blocks", json!([])),
    ];
    for (key, value) in invalid {
        let mut bad = draft.clone();
        bad[key] = value;
        assert!(
            write(json!({"kind":"save","template":bad})).is_err(),
            "{key}"
        );
    }
    for block in expected["invalidBlocks"].as_array().unwrap() {
        let mut bad = draft.clone();
        bad["blocks"] = json!([block]);
        assert!(
            write(json!({"kind":"save","template":bad})).is_err(),
            "{block}"
        );
    }
    for other in [&expected["ja"][0], &expected["foreignTemplate"]] {
        for change in [
            json!({"kind":"delete","previous":other}),
            json!({"kind":"toggle","previous":other,"enabled":false}),
            json!({"kind":"copy","previous":other,"id":"new"}),
            json!({"kind":"save","template":other,"previous":other}),
        ] {
            assert!(write(change).is_err());
        }
    }
    let db = Connection::open(&path).unwrap();
    let raw = || {
        db.query_row(
            "SELECT blocks_json, schedule_json FROM practice_plan_templates WHERE id='done'",
            [],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
        )
        .unwrap()
    };
    let original = raw();
    let toggled =
        write(json!({"kind":"toggle","previous":expected["en"][1],"enabled":true})).unwrap();
    assert_eq!(raw(), original);
    assert_eq!(toggled["revision"], 2);
    db.execute(
        "UPDATE practice_plan_templates SET enabled=0,updated_at=?1 WHERE id='done'",
        [expected["en"][1]["updatedAt"].as_str().unwrap()],
    )
    .unwrap();
    db.execute_batch(
        "CREATE TRIGGER fail_template AFTER UPDATE ON practice_plan_templates
        BEGIN SELECT RAISE(ABORT, 'simulated error'); END;",
    )
    .unwrap();
    assert!(write(json!({"kind":"toggle","previous":source,"enabled":false})).is_err());
    assert_eq!(
        json!(catalog.practice_templates(&path, USER, en).unwrap()),
        expected["en"]
    );
    assert_eq!(
        json!(
            catalog
                .practice_templates(&path, USER, Language::Ja)
                .unwrap()
        ),
        expected["ja"]
    );
    assert_eq!(
        catalog.practice_templates(&path, "other", en).unwrap()[0],
        expected["foreignTemplate"]
    );
}

#[test]
#[ignore = "checks immutable practice snapshots and idempotent starts"]
fn start_practice() {
    let (_dir, path, catalog, expected) = fixture();
    let en = Language::En;
    let start = |req: Value| {
        catalog.start_practice_run(
            &path,
            USER,
            en,
            serde_json::from_value(req).unwrap(),
            1800000000000,
        )
    };
    let template = &expected["en"][0];
    let request = json!({"id":"prun_frozen","template":template});
    let run = start(request.clone()).unwrap();
    assert_eq!(run["templateRevision"], 2);
    assert_eq!(run["templateId"], "live");
    assert_eq!(run["blocks"], template["blocks"]);
    assert_eq!(run["status"], "IN_PROGRESS");
    assert_eq!(run["startedAt"], "2027-01-15T08:00:00.000Z");
    let mut edited = template.clone();
    edited["blocks"][0]["count"] = json!(3);
    catalog
        .change_practice_template(
            &path,
            USER,
            en,
            serde_json::from_value(json!({
                "kind":"save","previous":template,"template":edited
            }))
            .unwrap(),
            1800000000010,
        )
        .unwrap();
    assert_eq!(start(request).unwrap(), run);
    assert_eq!(
        catalog
            .practice_run(&path, USER, en, "prun_frozen")
            .unwrap()["run"],
        run
    );
    for invalid in [
        json!({"id":"prun_stale","template":template}),
        json!({"id":"prun_disabled","template":expected["en"][1]}),
        json!({"id":"prun_wrong","template":expected["ja"][0]}),
        json!({"id":"prun_foreign","template":expected["foreignTemplate"]}),
        json!({"id":"prun_empty","blocks":[]}),
        json!({"id":"prun_none"}),
        json!({"id":"prun_mixed","template":template,"blocks":template["blocks"]}),
        json!({"id":"prun_frozen","blocks":template["blocks"]}),
        json!({"id":"prun_bad","blocks":[expected["invalidBlocks"][0]]}),
    ] {
        assert!(start(invalid.clone()).is_err(), "{invalid}");
    }
    let custom = start(json!({"id":"prun_custom","blocks":template["blocks"]})).unwrap();
    assert!(custom.get("templateId").is_none());
    assert_eq!(catalog.practice_runs(&path, USER, en).unwrap().len(), 4);
}

#[test]
#[ignore = "reopens a Rust run in Drizzle, saves a draft in Rust and submits it in the Gateway"]
fn save_and_resume_practice() {
    let (dir, path, catalog, _expected) = fixture();
    let en = Language::En;
    let file = dir.path().join("run.json");
    let gateway = |mode: &str| {
        assert!(
            Command::new("bun")
                .arg("tests/practice_plan_reference.ts")
                .arg(&path)
                .arg(&file)
                .arg(mode)
                .status()
                .unwrap()
                .success()
        );
    };
    let run=catalog.start_practice_run(&path,USER,en,serde_json::from_value(json!({
        "id":"prun_write","blocks":[{"id":"b","kind":"TRANSLATION","gradingMode":"AI_BATCH","count":1}]
    })).unwrap(),1800000000000).unwrap();
    fs::write(&file, serde_json::to_vec(&run).unwrap()).unwrap();
    gateway("assemble");
    let items = catalog
        .practice_run_items(&path, USER, en, "prun_write")
        .unwrap();
    let item = &items[0]["itemId"];
    let draft = |language, run_id: &str, item: &Value, previous: &Value, answer: &str| {
        catalog.save_practice_draft(
            &path,
            USER,
            language,
            serde_json::from_value(json!({
               "runId":run_id,"itemId":item,"previous":previous,"userAnswer":answer
            }))
            .unwrap(),
        )
    };
    let save = |previous: &Value, answer: &str| draft(en, "prun_write", item, previous, answer);
    let empty = Value::Null;
    assert!(draft(Language::Ja, "prun_write", item, &empty, "no").is_err());
    assert!(draft(en, "live", item, &empty, "no").is_err());
    assert!(draft(en, "prun_write", &json!("z0"), &empty, "no").is_err());
    let db = Connection::open(&path).unwrap();
    for (column, bad, good) in [("user_id", "other", USER), ("language", "ja", "en")] {
        db.execute(
            &format!("UPDATE practice_items SET {column}=? WHERE id=?"),
            params![bad, item.as_str()],
        )
        .unwrap();
        assert!(save(&empty, "no").is_err());
        db.execute(
            &format!("UPDATE practice_items SET {column}=? WHERE id=?"),
            params![good, item.as_str()],
        )
        .unwrap();
    }
    let first = save(&empty, "  草稿\nline 2  ").unwrap();
    assert_eq!(first["userAnswer"], "  草稿\nline 2  ");
    assert_eq!(save(&empty, "  草稿\nline 2  ").unwrap(), first);
    let second = save(&first, "updated").unwrap();
    assert_eq!(first["id"], second["id"]);
    assert_eq!(save(&first, "updated").unwrap(), second);
    assert!(save(&first, "stale").is_err());
    assert!(save(&empty, "lost").is_err());
    for status in ["GRADING", "COMPLETED", "ABANDONED"] {
        db.execute(
            "UPDATE practice_plan_runs SET status=? WHERE id='prun_write'",
            [status],
        )
        .unwrap();
        assert!(save(&second, "too late").is_err());
    }
    db.execute(
        "UPDATE practice_plan_runs SET status='IN_PROGRESS' WHERE id='prun_write'",
        [],
    )
    .unwrap();
    db.execute_batch("CREATE TRIGGER stop_draft AFTER UPDATE ON practice_item_attempts BEGIN SELECT RAISE(ABORT,'rollback'); END;").unwrap();
    assert!(save(&second, "rollback").is_err());
    db.execute_batch("DROP TRIGGER stop_draft").unwrap();
    assert_eq!(
        catalog.practice_run(&path, USER, en, "prun_write").unwrap()["attempts"],
        json!([second])
    );
    fs::write(&file, serde_json::to_vec(&second).unwrap()).unwrap();
    gateway("submit");
    assert!(save(&second, "late").is_err());
    assert!(save(&empty, "late").is_err());
    let progress = catalog.practice_run(&path, USER, en, "prun_write").unwrap();
    assert_eq!(progress["attempts"][0]["status"], "SUBMITTED");
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM practice_item_attempts WHERE run_id='prun_write'",
            [],
            |r| r.get::<_, u32>(0)
        )
        .unwrap(),
        1
    );
}

#[test]
#[ignore = "assembles local practice atomically and reopens the frozen items through Drizzle"]
fn assemble_local_practice() {
    let (dir, path, catalog, _) = fixture();
    let db = Connection::open(&path).unwrap();
    let assemble = |id, lang| catalog.assemble_practice_run(&path, USER, lang, id, 1800000000000);
    let en = Language::En;
    for id in ["foreign", "jp", "missing", "done"] {
        assert!(assemble(id, en).is_err());
    }
    db.execute(
        "INSERT INTO placement_exams(id,user_id,language,target_level,run_id,created_at)
        VALUES ('exam',?1,'en','BEGINNER','live','2026-12-20')",
        [USER],
    )
    .unwrap();
    assert!(assemble("live", en).is_err());
    let blocks = json!([
        {"id":"a","kind":"QUIZ","count":2,"gradingMode":"AUTO_IMMEDIATE","skillIds":["en.test"]},
        {"id":"b","kind":"QUIZ","count":2,"gradingMode":"AUTO_IMMEDIATE","skillIds":["en.test"]},
        {"id":"c","kind":"VOCAB_NEW","count":1,"gradingMode":"AUTO_IMMEDIATE"},
        {"id":"d","kind":"QUIZ","count":1,"gradingMode":"AUTO_IMMEDIATE","skillIds":["en.high"]}
    ]);
    catalog
        .start_practice_run(
            &path,
            USER,
            en,
            serde_json::from_value(json!({"id":"prun_local","blocks":blocks})).unwrap(),
            1800000000000,
        )
        .unwrap();
    for (id, owner, language, body, skill, level) in [
        ("q1", USER, "en", "one", "en.test", 1),
        ("q2", USER, "en", "two", "en.test", 1),
        ("q3", USER, "en", "three", "en.test", 2),
        ("q4", USER, "en", "three", "en.test", 2),
        ("q5", USER, "en", "too hard", "en.high", 5),
        ("q6", "other", "en", "private", "en.test", 1),
        ("q7", USER, "ko", "wrong", "en.test", 1),
    ] {
        db.execute("INSERT INTO quiz_questions(id,user_id,language,type,category,prompt,content,correct_answer,explanation,tested_skill_id,difficulty,created_at)
         VALUES (?1,?2,?3,'FILL_BLANK','quiz','Fill',?4,'answer','why',?5,?6,?1)",params![id,owner,language,body,skill,level]).unwrap();
    }
    db.execute_batch("CREATE TRIGGER stop_second BEFORE INSERT ON practice_collections WHEN NEW.block_id='b' BEGIN SELECT RAISE(ABORT,'fail'); END;").unwrap();
    assert!(assemble("prun_local", en).is_err());
    assert!(
        catalog
            .practice_run_items(&path, USER, en, "prun_local")
            .unwrap()
            .is_empty()
    );
    db.execute_batch("DROP TRIGGER stop_second").unwrap();
    let report = assemble("prun_local", en).unwrap();
    assert_eq!(report["totalItems"], 3);
    assert_eq!(report["blocks"][0]["itemCount"], 2);
    assert_eq!(report["blocks"][1]["itemCount"], 1);
    assert_eq!(report["skippedBlocks"][0]["reason"], "NEED_STUDY");
    assert_eq!(report["skippedBlocks"][1]["reason"], "LEVEL_GATE");
    let items = catalog
        .practice_run_items(&path, USER, en, "prun_local")
        .unwrap();
    assert_eq!(
        items.iter().map(|i| &i["blockId"]).collect::<Vec<_>>(),
        vec!["a", "a", "b"]
    );
    assert_eq!(
        items
            .iter()
            .map(|i| &i["question"]["content"])
            .collect::<Vec<_>>(),
        vec!["three", "two", "one"]
    );
    db.execute("DELETE FROM quiz_questions WHERE id='q1'", [])
        .unwrap();
    assert_eq!(
        assemble("prun_local", en).unwrap()["blocks"],
        report["blocks"]
    );
    assert_eq!(
        catalog
            .practice_run_items(&path, USER, en, "prun_local")
            .unwrap(),
        items
    );
    let reference = dir.path().join("items.json");
    fs::write(&reference, json!(items).to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/practice_plan_reference.ts")
            .arg(&path)
            .arg(reference)
            .arg("read-items")
            .status()
            .unwrap()
            .success()
    );
}

#[test]
#[ignore = "checks studied cards, locked lessons and local reading and dictation sources"]
fn assemble_studied_materials() {
    let (_dir, path, catalog, _) = fixture();
    let db = Connection::open(&path).unwrap();
    let en = Language::En;
    let assemble = |id, lang| catalog.assemble_practice_run(&path, USER, lang, id, 1800000000000);
    db.execute("UPDATE practice_plan_runs SET blocks_json=? WHERE id='jp'",[json!([{"id":"lesson","kind":"QUIZ","skillIds":["jp.particle.ni_vs_de"],"count":1,"gradingMode":"AUTO_IMMEDIATE"}]).to_string()]).unwrap();
    assert_eq!(
        assemble("jp", Language::Ja).unwrap()["skippedBlocks"][0]["reason"],
        "NEED_LESSON"
    );
    catalog
        .complete_lesson(
            &path,
            USER,
            Language::Ja,
            "jp.particle.ni_vs_de",
            1800000000000,
        )
        .unwrap();
    assert_eq!(assemble("jp", Language::Ja).unwrap()["totalItems"], 1);
    let blocks = json!([
        {"id":"n","kind":"VOCAB_NEW","count":4,"gradingMode":"AUTO_IMMEDIATE"},
        {"id":"r","kind":"READING","count":1,"gradingMode":"AUTO_IMMEDIATE"},
        {"id":"d","kind":"DICTATION","count":1,"gradingMode":"AI_IMMEDIATE"}
    ]);
    db.execute(
        "UPDATE practice_plan_runs SET blocks_json=? WHERE id='live'",
        [blocks.to_string()],
    )
    .unwrap();
    for i in 0..4 {
        db.execute(
            "INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,studied_at)
            VALUES (?1,?2,'en','VOCABULARY',?1,?1,'[]',?3,?4)",
            params![
                format!("word{i}"),
                USER,
                json!({"dueAt":"2026-12-01T00:00:00Z","state":"NEW"}).to_string(),
                (i != 0).then_some("2026-12-01T00:00:00Z")
            ],
        )
        .unwrap();
    }
    for (id, owner) in [("local", USER), ("private", "default_user")] {
        db.execute("INSERT INTO documents(id,user_id,title,source_kind,language,content,ast_json,difficulty,created_at,updated_at)
            VALUES (?1,?2,'title','user_import','en',?1,?3,1,?4,?4)",params![id,owner,json!({"questions":[{"id":"r","prompt":"where","options":[{"key":"A","text":"here"},{"key":"B","text":"there"}],"correctAnswer":"A","explanation":"here"}]}).to_string(),format!("2099-{id}")]).unwrap();
    }
    let report = assemble("live", en).unwrap();
    assert_eq!(report["totalItems"], 5, "{report}");
    let items = catalog.practice_run_items(&path, USER, en, "live").unwrap();
    assert!(!json!(items).to_string().contains("word0"));
    assert_eq!(items[3]["question"]["reading"]["body"], "local");
    assert!(items[4]["question"]["dictation"]["fullJapanese"].is_string());
}

#[test]
#[ignore = "checks source difficulty and the built-in template catalog on a new database"]
fn assembly_template_gate() {
    let (_dir, path, catalog, _) = fixture();
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE learning_content_templates SET difficulty=5 WHERE language='en' AND action='generate_quiz'",[]).unwrap();
    db.execute("DELETE FROM quiz_questions", []).unwrap();
    let assemble = || {
        catalog
            .assemble_practice_run(&path, USER, Language::En, "live", 1800000000000)
            .unwrap()
    };
    let blocked = assemble();
    assert_eq!(blocked["totalItems"], 0);
    assert_eq!(blocked["skippedBlocks"][0]["reason"], "LEVEL_GATE");
    db.execute("DELETE FROM learning_content_templates", [])
        .unwrap();
    let built_in = assemble();
    assert!(built_in["totalItems"].as_u64().unwrap() > 0);
    assert_eq!(assemble(), built_in);
}

#[test]
#[ignore = "Korean choices and studied sentences use independent sources and leave FSRS untouched"]
fn assembly_korean_sources() {
    let (_dir, path, catalog, _) = fixture();
    let db = Connection::open(&path).unwrap();
    let ko = Language::Ko;
    let time = 1800000000000;
    let blocks = json!([
        {"id":"quiz","kind":"QUIZ","count":1,"gradingMode":"AUTO_IMMEDIATE","skillIds":["ko.grammar.particle_eseo"]},
        {"id":"translation","kind":"TRANSLATION","count":3,"gradingMode":"AI_BATCH"},
        {"id":"due","kind":"VOCAB_REVIEW","count":4,"gradingMode":"AUTO_IMMEDIATE"}
    ]);
    catalog
        .start_practice_run(
            &path,
            USER,
            ko,
            serde_json::from_value(json!({"id":"prun_korean","blocks":blocks})).unwrap(),
            time,
        )
        .unwrap();
    for kind in ["SENTENCE", "VOCABULARY"] {
        for i in 0..4 {
            let due = if i == 0 {
                "2099-01-01T00:00:00Z"
            } else {
                "2025-01-01T00:00:00Z"
            };
            let fsrs = json!({"dueAt":due,"state":"REVIEW","reps":1});
            db.execute(
                "INSERT INTO flashcards(id,user_id,language,type,front,back,tags,fsrs,studied_at)
                VALUES (?1,?2,'ko',?3,?1,?1,'[]',?4,?5)",
                params![
                    format!("{kind}{i}"),
                    USER,
                    kind,
                    fsrs.to_string(),
                    (i > 0).then_some("2025-01-01T00:00:00Z")
                ],
            )
            .unwrap();
        }
    }
    let snapshot = || {
        db.query_row(
            "SELECT group_concat(fsrs ORDER BY id) FROM flashcards WHERE language='ko'",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap()
    };
    let before = snapshot();
    let report = catalog
        .assemble_practice_run(&path, USER, ko, "prun_korean", time)
        .unwrap();
    assert_eq!(report["totalItems"], 7, "{report}");
    let items = catalog
        .practice_run_items(&path, USER, ko, "prun_korean")
        .unwrap();
    let first = &items[0]["question"];
    assert!(first["options"][0].is_string());
    assert_eq!(first["testedSkillId"], "ko.grammar.particle_eseo");
    for item in &items[1..4] {
        assert_eq!(item["question"]["testedSkillId"], "ko.sentence.review");
    }
    for item in &items[4..] {
        assert_eq!(item["question"]["testedSkillId"], "ko.vocab.review");
    }
    assert!(!json!(items).to_string().contains("SENTENCE0"));
    assert!(!json!(items).to_string().contains("VOCABULARY0"));
    assert_eq!(snapshot(), before);
}
