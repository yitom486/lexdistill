use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const USER: &str = "student_web_01";
const NOW: i64 = 1800000000000;

#[test]
#[ignore = "checks coach dictionary against an isolated Gateway store"]
fn coach_dictionary() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("study.db");
    let file = dir.path().join("catalog.json");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    catalog.ensure_store(&path, USER, NOW).unwrap();
    let db = Connection::open(&path).unwrap();
    let request = |q: Value| json!({"operation":"studyDictionary","userId":USER,"query":q});
    let study =
        |input| catalog.study_request(&path, USER, serde_json::from_value(input).unwrap(), NOW);
    let call = |q: Value| study(request(q));
    let count = |sql: &str| db.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    db.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at) VALUES('test-dict','en','skyward','[\"向上\"]','test','own','2026-05-01T00:00:00Z')", []).unwrap();
    let search = json!({"action":"search","language":"en","query":"skyward","limit":5});
    let result = call(search.clone()).unwrap();
    assert_eq!(result["data"][0]["id"], "test-dict");
    assert_eq!(count("SELECT COUNT(*) FROM dictionary_search_history"), 0);
    let mut foreign = request(search);
    foreign["userId"] = json!("other");
    assert!(study(foreign).is_err());
    let lookup = json!({"action":"lookup","request":{"language":"en","query":"skyward","actionId":"tool1"},"quote":"Gaze skyward."});
    let replay = call(lookup.clone()).unwrap();
    assert_eq!(replay, call(lookup.clone()).unwrap());
    let mut conflict = lookup.clone();
    conflict["quote"] = json!("different");
    assert!(call(conflict).is_err());
    assert_eq!(
        count("SELECT COUNT(*) FROM term_occurrences WHERE quote='Gaze skyward.'"),
        1
    );
    assert_eq!(count("SELECT COUNT(*) FROM dictionary_search_history"), 1);
    let mut next = lookup;
    next["request"]["actionId"] = json!("tool2");
    db.execute_batch("CREATE TRIGGER no_occurrence BEFORE INSERT ON term_occurrences BEGIN SELECT RAISE(ABORT,'locked'); END;").unwrap();
    assert!(call(next.clone()).is_err());
    assert_eq!(count("SELECT COUNT(*) FROM dictionary_search_history"), 1);
    assert_eq!(
        count("SELECT exposure_count FROM encountered_terms WHERE headword='skyward'"),
        1
    );
    db.execute_batch("DROP TRIGGER no_occurrence;").unwrap();
    call(next).unwrap();
    let hot = json!({"action":"hot","language":"en","minExposures":2,"limit":1});
    let overview = call(hot.clone()).unwrap();
    assert_eq!(overview["data"]["hot"][0]["exposureCount"], 2);
    assert_eq!(overview["data"]["uncollectedHot"], 1);
    db.execute_batch("UPDATE encountered_terms SET status='collected' WHERE headword='skyward'")
        .unwrap();
    let after = call(hot).unwrap();
    assert_eq!(after["data"]["collected"], 1);
    assert_eq!(after["data"]["uncollectedHot"], 0);
    assert_eq!(
        call(json!({"action":"history","language":"en","limit":10})).unwrap()["data"]["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        call(json!({"action":"terms","language":"ja","limit":10})).unwrap()["data"]["terms"],
        json!([])
    );
    let term = json!({"language":"en","headword":"skyward","reading":""});
    let save = json!({"action":"saveExamples","term":term,"examples":[{"sentence":"Gaze skyward.","translation":"向上看。"}]});
    let mut invalid = save.clone();
    invalid["examples"]
        .as_array_mut()
        .unwrap()
        .push(json!({"sentence":"unrelated","translation":"无关"}));
    assert!(call(invalid).is_err());
    assert_eq!(count("SELECT COUNT(*) FROM term_examples"), 0);
    let saved = call(save.clone()).unwrap();
    assert_eq!(saved["data"]["examples"][0]["cached"], false);
    assert_eq!(call(save).unwrap()["data"]["examples"][0]["cached"], true);
    assert_eq!(count("SELECT COUNT(*) FROM term_examples"), 1);
    db.execute_batch(
        "INSERT INTO dictionary_sources
        (id,language,provider,version,source_url,license_name,license_url,attribution,imported_at)
        VALUES ('oewn-2025','en','Test','1','','','','','2026-12-20T00:00:00.000Z')",
    )
    .unwrap();
    let edit = json!({"action":"configure","id":"oewn-2025","enabled":false,"priority":999});
    assert_eq!(call(edit.clone()).unwrap()["data"]["enabled"], false);
    assert_eq!(
        call(json!({"action":"configure","id":"oewn-2025","priority":3})).unwrap()["data"]["enabled"],
        false
    );
    assert!(call(json!({"action":"configure","id":"oewn-2025","priority":1000})).is_err());
    let mut malformed = edit;
    malformed["enabled"] = Value::Null;
    assert!(
        serde_json::from_value::<lexdistill_storage::desktop::progress::StudyRequest>(request(
            malformed
        ))
        .is_err()
    );
    db.execute(
        "INSERT INTO global_vocabulary(id,user_id,language,word,meaning,created_at)
        VALUES('sky-fixture',?1,'en','skyward','向上','2026-12-20T00:00:00.000Z')",
        [USER],
    )
    .unwrap();
    let words = json!({"action":"vocabulary","language":"en","scope":{}});
    let list = call(words.clone()).unwrap();
    assert!(
        list["data"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == "sky-fixture" && e["collected"] == false)
    );
    let collect = json!({"action":"collectVocabulary","vocabularyId":"sky-fixture","scope":{}});
    let mut wrong = collect.clone();
    wrong["scope"] = json!({"documentId":"unknown","chapterId":"one"});
    assert!(call(wrong.clone()).is_err());
    let saved = call(collect.clone()).unwrap();
    assert_eq!(saved["data"]["created"], true);
    assert_eq!(saved["data"]["card"]["language"], "en");
    assert!(call(wrong).is_err());
    let second = call(collect).unwrap();
    assert_eq!(second["data"]["created"], false);
    assert_eq!(second["data"]["card"], saved["data"]["card"]);
    assert_eq!(
        count("SELECT COUNT(*) FROM flashcards WHERE vocabulary_id='sky-fixture'"),
        1
    );
    let pick = json!({"action":"dailyPick","request":{"lang":"en","count":3,"order":"sequential","bankId":"en-starter"}});
    let result = call(pick.clone()).unwrap();
    assert_eq!(result["data"]["pick"]["returned"], 3);
    assert_eq!(call(pick).unwrap(), result);
}
