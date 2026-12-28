use lexdistill_storage::desktop::{cards::Language, catalog::Catalog, curriculum::Queue};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;
fn bun(script: &str, args: &[&Path]) {
    assert!(
        Command::new("bun")
            .arg(script)
            .args(args)
            .status()
            .unwrap()
            .success()
    );
}

#[test]
#[ignore = "compares desktop curriculum assets and ranking with the Gateway"]
fn curriculum_matches_gateway_and_keeps_progress_scoped() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (file, db, expected, fresh) = (
        root.join("catalog.json"),
        root.join("study.db"),
        root.join("reference.json"),
        root.join("new.db"),
    );
    bun("../../apps/desktop/scripts/review-catalog.ts", &[&file]);
    bun("tests/curriculum_reference.ts", &[&db, &expected]);
    let c = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    c.ensure_store(&fresh, USER, NOW).unwrap();
    let request = |who: &str, query: Value| {
        c.study_request(
            &fresh,
            USER,
            serde_json::from_value(
                json!({"operation":"studyCurriculum","userId":who,"query":query}),
            )
            .unwrap(),
            NOW,
        )
    };
    let set = json!({"id":"reading-coach","origin":"news","language":"EN","sourceLabel":"RSS","topic":"news","title":"One","body":"A short summary.","difficulty":1,"sourceKind":"rss_summary","questions":[]});
    let save = |v: &Value| request(USER, json!({"action":"save","set":v}));
    assert!(request("other", json!({"action":"save","set":set})).is_err());
    let mut private = set.clone();
    private["sourceKind"] = json!("full_text");
    assert!(save(&private).is_err());
    let first = save(&set).unwrap();
    assert_eq!(first, save(&set).unwrap());
    private["sourceKind"] = json!("rss_summary");
    private["body"] = json!("Replacement");
    assert!(save(&private).is_err());
    let list = request(
        USER,
        json!({"action":"readings","language":"en","origin":"news"}),
    )
    .unwrap();
    assert_eq!(list["data"], json!([first["data"]]));
    assert!(request(USER,json!({"action":"drill","language":"ko","answer":{"scriptType":"HIRAGANA","isCorrect":true,"itemId":"a","requestId":"a"}})).is_err());
    let reference: Value = serde_json::from_slice(&fs::read(expected).unwrap()).unwrap();
    let skill = reference["lessons"][0]["skillId"].as_str().unwrap();
    for path in [&fresh, &db] {
        for (kind, items) in [
            ("kana", json!(c.kana(path, None).unwrap())),
            ("hangul", json!(c.hangul(path, None).unwrap())),
            (
                "lessons",
                json!(c.lessons(path, USER, Language::Ja).unwrap()),
            ),
        ] {
            assert_eq!(
                items.as_array().unwrap().len(),
                reference[kind].as_array().unwrap().len(),
                "{kind}"
            );
            for (i, item) in items.as_array().unwrap().iter().enumerate() {
                assert_eq!(*item, reference[kind][i], "{kind} {i}");
            }
        }
        for lang in [Language::En, Language::Ko] {
            assert!(c.lessons(path, USER, lang).unwrap().is_empty());
        }
        assert!(
            c.complete_lesson(path, USER, Language::Ko, skill, NOW)
                .is_err()
        );
        assert!(
            c.complete_lesson(path, USER, Language::Ja, "missing", NOW)
                .is_err()
        );
        let mark = |at| {
            json!(
                c.complete_lesson(path, USER, Language::Ja, skill, at)
                    .unwrap()
            )
        };
        assert_eq!(mark(NOW), mark(NOW + 90000));
        let after = json!(c.lessons(path, USER, Language::Ja).unwrap());
        assert_eq!(after[0]["completed"], true);
        assert_eq!(after[0]["completedAt"], mark(NOW)["completedAt"]);
        let vowel = json!(c.hangul(path, Some("VOWEL")).unwrap());
        assert!(
            vowel
                .as_array()
                .unwrap()
                .iter()
                .all(|h| h["type"] == "VOWEL")
        );
        assert_eq!(vowel.as_array().unwrap().len(), 10);
        assert_eq!(c.kana(path, Some("HANDAKUON")).unwrap().len(), 5);
    }
    assert_eq!(
        json!(
            c.complete_lesson(&db, "other", Language::Ja, skill, NOW)
                .unwrap()
        ),
        reference["previous"]
    );
    let queue = |user, script, limit, ids| {
        let request: Queue = serde_json::from_value(
            json!({"types":["SEION"],"scriptType":script,"limit":limit,"kanaIds":ids}),
        )
        .unwrap();
        json!(c.kana_queue(&db, user, &request, NOW).unwrap())
    };
    let ids = &reference["ids"];
    assert_eq!(queue(USER, "HIRAGANA", 0, ids), reference["queue"]);
    assert_eq!(queue(USER, "HIRAGANA", 1, ids)[0]["id"], "kana_e");
    assert_eq!(queue(USER, "KATAKANA", 1, ids)[0]["id"], "kana_a");
    assert_eq!(queue("other", "KATAKANA", 1, ids)[0]["id"], "kana_e");
    assert_eq!(queue(USER, "HIRAGANA", 10, &json!([])), json!([]));
    // A Gateway restart must preserve a mark saved before the course tables were seeded.
    let first = json!(c.lessons(&fresh, USER, Language::Ja).unwrap());
    bun(
        "tests/curriculum_reference.ts",
        &[
            &fresh,
            Path::new("reopen"),
            Path::new(first[0]["completedAt"].as_str().unwrap()),
        ],
    );
    assert_eq!(first, json!(c.lessons(&fresh, USER, Language::Ja).unwrap()));

    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER stop_lesson AFTER INSERT ON lesson_progress
        BEGIN SELECT RAISE(ABORT,'forced'); END;",
    )
    .unwrap();
    let next = reference["lessons"][1]["skillId"].as_str().unwrap();
    assert!(
        c.complete_lesson(&db, USER, Language::Ja, next, NOW)
            .is_err()
    );
    assert_eq!(
        json!(c.lessons(&db, USER, Language::Ja).unwrap())[1]["completed"],
        false
    );
    conn.execute_batch("DROP TRIGGER stop_lesson").unwrap();
    assert!(
        c.complete_lesson(&db, USER, Language::Ja, next, NOW)
            .is_ok()
    );
    conn.execute_batch("UPDATE curriculum_lessons SET body_json='invalid'; UPDATE curriculum_kana SET learning_guide_json='bad';").unwrap();
    assert_eq!(
        json!(c.lessons(&db, USER, Language::Ja).unwrap())[0]["sections"],
        json!([])
    );
    assert!(
        json!(c.kana(&db, None).unwrap())[0]
            .get("learningGuide")
            .is_none()
    );
    conn.execute_batch("DELETE FROM schema_migrations WHERE version=1")
        .unwrap();
    assert!(c.lessons(&db, USER, Language::Ja).is_err());
    assert!(
        c.complete_lesson(&db, USER, Language::Ja, skill, NOW)
            .is_err()
    );
}
