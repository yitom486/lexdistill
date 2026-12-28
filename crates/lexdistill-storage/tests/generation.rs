use lexdistill_storage::desktop::{
    cards::Language,
    catalog::{Catalog, PrepareError},
    evidence::{GenerationAudioRead, GenerationRead},
};
#[path = "generation/answers.rs"]
mod answers;
#[path = "generation/objective.rs"]
mod objective;
#[path = "generation/subjective.rs"]
mod subjective;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

fn fixture() -> (tempfile::TempDir, Catalog, Value) {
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
            .arg("tests/generation_reference.ts")
            .arg(&path)
            .arg(&reference)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    let expected = serde_json::from_slice(&fs::read(reference).unwrap()).unwrap();
    (dir, catalog, expected)
}

#[test]
#[ignore = "read only the saved audio for an owned listening question on this paper"]
fn saved_audio_matches_gateway_and_rejects_unrelated_material() {
    let (dir, catalog, expected) = fixture();
    let path = dir.path().join("study.db");
    let user = "student_web_01";
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    let mut request = expected["audio"]["summary"].clone();
    request["taskId"] = json!("saved");
    request["paperId"] = expected["paperId"].clone();
    request["language"] = json!("en");
    let read = |database: &std::path::Path, owner: &str, data: &Value| {
        catalog.generation_audio(
            database,
            owner,
            serde_json::from_value(data.clone()).unwrap(),
            expected["now"].as_i64().unwrap(),
        )
    };
    let audio = |owner: &str, data: &Value| read(&path, owner, data);
    assert_eq!(
        json!(audio(user, &request).unwrap()),
        expected["audio"]["bytes"]
    );
    assert!(audio("someone", &request).is_err());
    for (key, bad) in [
        ("taskId", json!("repeat")),
        ("language", json!("ja")),
        ("paperId", expected["reused"]["paperId"].clone()),
        (
            "materialId",
            expected["attempt"]["items"][1]["materialId"].clone(),
        ),
        ("materialId", json!("")),
        ("byteLength", json!(4)),
        ("mimeType", json!("audio/mpeg")),
    ] {
        let mut changed = request.clone();
        changed[key] = bad;
        assert!(audio(user, &changed).is_err(), "{key}");
    }
    let mut extra = request.clone();
    extra["userId"] = json!(user);
    assert!(serde_json::from_value::<GenerationAudioRead>(extra).is_err());
    assert_eq!(before, version());
    for sql in [
        "UPDATE bank_audio_assets SET status='RUNNING', audio_bytes=NULL",
        "UPDATE generation_tasks SET status='CANCELLED' WHERE id='saved'",
        "UPDATE bank_materials SET language='ko' WHERE type='LISTENING'",
        "DELETE FROM bank_paper_items WHERE ordinal=4",
        "UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.materialId','other') WHERE ordinal=4",
        "UPDATE bank_audio_assets SET audio_bytes='123456'",
    ] {
        // The reader opens its own connection, so make the invalid state visible to it.
        let broken = dir.path().join("broken.db");
        fs::copy(&path, &broken).unwrap();
        assert!(Connection::open(&broken).unwrap().execute(sql, []).unwrap() > 0);
        assert!(read(&broken, user, &request).is_err(), "{sql}");
    }
    let missing = dir.path().join("missing.db");
    fs::copy(&path, &missing).unwrap();
    Connection::open(&missing)
        .unwrap()
        .execute("DELETE FROM bank_audio_assets", [])
        .unwrap();
    assert!(matches!(
        read(&missing, user, &request),
        Err(PrepareError::SavedAudio)
    ));
    for (mime, n) in [
        ("text/html", 6),
        ("audio/", 6),
        ("audio/wav\r\nx-test: value", 6),
        ("audio/pcm", 3),
        ("audio/l16;rate=1", 6),
        ("audio/wav", 25 * 1024 * 1024 + 1),
    ] {
        let mut changed = request.clone();
        changed["mimeType"] = json!(mime);
        changed["byteLength"] = json!(n);
        db.execute(
            "UPDATE bank_audio_assets SET mime_type=?,audio_bytes=zeroblob(?)",
            (mime, n),
        )
        .unwrap();
        assert!(
            matches!(audio(user, &changed), Err(PrepareError::SavedAudio)),
            "{mime}"
        );
    }
}

#[test]
#[ignore = "compare owned task history and answer disclosure against GenerationTaskService"]
fn saved_generation_matches_gateway() {
    let (dir, catalog, mut expected) = fixture();
    let path = dir.path().join("study.db");
    // JavaScript serializes whole scores without a decimal point. SQLite stores REAL.
    for record in expected["submissions"].as_array_mut().unwrap() {
        if let Some(score) = record["score"].as_f64() {
            record["score"] = json!(score);
        }
    }
    let user = "student_web_01";
    let now = expected["now"].as_i64().unwrap();
    let read = |lang, request| {
        catalog.generation_read(
            &path,
            user,
            lang,
            serde_json::from_value::<GenerationRead>(request).unwrap(),
            now,
        )
    };
    let db = Connection::open(&path).unwrap();
    let version = || {
        db.query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))
            .unwrap()
    };
    let before = version();
    let list = || json!({"kind":"list"});
    let task = |id: &str| json!({"kind":"task","taskId":id});
    for (i, lang) in [Language::En, Language::Ja, Language::Ko]
        .into_iter()
        .enumerate()
    {
        assert_eq!(read(lang, list()).unwrap(), expected["lists"][i]);
    }
    for (i, detail) in expected["tasks"].as_array().unwrap().iter().enumerate() {
        let lang = serde_json::from_value(detail["config"]["language"].clone()).unwrap();
        assert_eq!(
            read(lang, task(detail["binding"]["taskId"].as_str().unwrap())).unwrap(),
            expected["tasks"][i]
        );
    }
    assert!(read(Language::En, task("foreign")).is_err());
    assert!(read(Language::Ko, task("saved")).is_err());
    let paper_id = &expected["paperId"];
    let paper = |view| json!({"kind":"paper","view":view,"taskId":"saved","paperId":paper_id});
    let submissions = json!({"kind":"submissions","taskId":"saved","paperId":paper_id});
    for (req, key) in [
        (paper("attempt"), "attempt"),
        (paper("review"), "review"),
        (submissions, "submissions"),
    ] {
        assert_eq!(read(Language::En, req.clone()).unwrap(), expected[key]);
        assert!(read(Language::Ja, req.clone()).is_err());
        let mut wrong = req.clone();
        wrong["taskId"] = json!("active");
        assert!(read(Language::En, wrong).is_err());
        assert!(
            catalog
                .generation_read(
                    &path,
                    "someone",
                    Language::En,
                    serde_json::from_value(req).unwrap(),
                    now
                )
                .is_err()
        );
    }
    let reused = &expected["reused"]["paperId"];
    assert_eq!(
        read(
            Language::En,
            json!({"kind":"paper","view":"review","taskId":"repeat","paperId":reused})
        )
        .unwrap(),
        expected["reused"]
    );
    assert_eq!(
        read(
            Language::En,
            json!({"kind":"submissions","taskId":"repeat","paperId":reused})
        )
        .unwrap(),
        json!([])
    );
    assert_eq!(before, version());
    db.execute("UPDATE quiz_attempts SET language='ja' WHERE question_id=(SELECT question_id FROM bank_submissions WHERE submission_id='a0')",[]).unwrap();
    db.execute("UPDATE quiz_attempts SET score=1 WHERE question_id=(SELECT question_id FROM bank_submissions WHERE submission_id='a1')",[]).unwrap();
    db.execute(
        "UPDATE quiz_attempts SET user_id='other' WHERE score=0.85",
        [],
    )
    .unwrap();
    let locked = read(Language::En, paper("review")).unwrap();
    assert!(!locked.to_string().contains("hidden"));
    assert!(
        locked["items"]
            .as_array()
            .unwrap()
            .iter()
            .all(|q| q["reviewed"] == false)
    );
    db.execute(
        "UPDATE quiz_attempts SET user_answer='B' WHERE user_answer='different'",
        [],
    )
    .unwrap();
    assert_eq!(
        read(Language::En, paper("review")).unwrap()["items"][2]["reviewed"],
        true
    );
    assert!(
        !read(Language::En, paper("attempt"))
            .unwrap()
            .to_string()
            .contains("hidden")
    );
    db.execute("UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.id','wrong') WHERE ordinal=0",[]).unwrap();
    assert!(read(Language::En, paper("review")).is_err());
    db.execute("UPDATE bank_paper_items SET snapshot_json=json_set(snapshot_json,'$.id',question_id,'$.answer.options[0].extra','hidden') WHERE ordinal=0",[]).unwrap();
    assert!(read(Language::En, paper("attempt")).is_err());
    db.execute("UPDATE generation_tasks SET config_json=json_set(config_json,'$.targetLevel','N1') WHERE id='active'",[]).unwrap();
    assert!(read(Language::En, list()).is_err());
    assert!(read(Language::En, task("active")).is_err());
    assert_eq!(read(Language::Ko, list()).unwrap(), expected["lists"][2]);
    // Filtering must happen before the limit, with a stable order for ties.
    db.execute_batch(
        "WITH RECURSIVE nums(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM nums WHERE i<55)
         INSERT INTO generation_tasks(id,user_id,session_id,turn_id,config_json,status,expires_at,created_at)
         SELECT printf('ko-%02d',i),user_id,session_id,turn_id,config_json,status,expires_at,'2026-12-27T00:00:00.000Z'
         FROM generation_tasks,nums WHERE id='old'"
    ).unwrap();
    let page = read(Language::Ko, list()).unwrap();
    assert_eq!(page.as_array().unwrap().len(), 50);
    assert_eq!(page[0]["taskId"], "ko-55");
    assert_eq!(page[49]["taskId"], "ko-06");
}

#[test]
fn no_client_authority_over_generation_reads() {
    for value in [
        json!({"kind":"list","userId":"other"}),
        json!({"kind":"paper","view":"review","taskId":"a","paperId":"b","reviewed":true}),
        json!({"kind":"paper","view":"full","taskId":"a","paperId":"b"}),
        json!({"kind":"task","taskId":"a","now":1}),
    ] {
        assert!(serde_json::from_value::<GenerationRead>(value).is_err());
    }
}
