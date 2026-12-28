use lexdistill_storage::desktop::catalog::Catalog;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{fs, process::Command};

const WHO: &str = "student_web_01";
const NOW: i64 = 1800000000000;

#[test]
#[ignore = "requires the bundled templates"]
fn generated_content_preserves_scope_and_rolls_back_the_whole_batch() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("catalog.json");
    let path = dir.path().join("study.db");
    assert!(
        Command::new("bun")
            .arg("../../apps/desktop/scripts/review-catalog.ts")
            .arg(&file)
            .status()
            .unwrap()
            .success()
    );
    let catalog = Catalog::decode(&fs::read(file).unwrap()).unwrap();
    catalog.ensure_store(&path, WHO, NOW).unwrap();
    let db = Connection::open(&path).unwrap();
    let at = |req: &Value, time: i64| {
        let command = json!({"operation":"studyCurriculum","userId":WHO,
            "query":{"action":"generate","request":req}});
        catalog.study_request(&path, WHO, serde_json::from_value(command).unwrap(), time)
    };
    let generate = |req: &Value| at(req, NOW);
    let mut req = json!({"kind":"writing","language":"ko","requestId":"c71e78e5-aa39-41e9-ac83-ee6f4611923c","count":4,"difficulty":3,"genre":"email","collect":false});
    let sizes = || {
        db.query_row("SELECT (SELECT count(*) FROM quiz_questions WHERE user_id=?1),(SELECT count(*) FROM practice_collections WHERE user_id=?1),(SELECT count(*) FROM practice_items WHERE user_id=?1)",[WHO], |r|Ok((r.get::<_,i32>(0)?,r.get::<_,i32>(1)?,r.get::<_,i32>(2)?))).unwrap()
    };
    let initial = sizes();
    let v = generate(&req).unwrap();
    assert_eq!(v["writingPrompts"].as_array().unwrap().len(), 4);
    assert_eq!(v["questions"][3]["id"], v["writingPrompts"][3]["id"]);
    assert_eq!(initial, sizes());
    req["collect"] = json!(true);
    db.execute_batch("CREATE TRIGGER reject_second BEFORE INSERT ON practice_items WHEN NEW.sort_order=1 BEGIN SELECT RAISE(ABORT,'reject'); END;").unwrap();
    assert!(generate(&req).is_err());
    assert_eq!(initial, sizes());
    db.execute_batch("DROP TRIGGER reject_second").unwrap();
    let saved = generate(&req).unwrap();
    assert_eq!(saved, generate(&req).unwrap());
    assert_eq!(saved, at(&req, NOW + 86_400_000).unwrap());
    assert_eq!(sizes(), (initial.0 + 4, initial.1 + 1, initial.2 + 4));
    req["count"] = json!(3);
    assert!(generate(&req).is_err());
    req["skillId"] = json!("jp.other");
    assert!(generate(&req).is_err());
    assert_eq!(sizes(), (initial.0 + 4, initial.1 + 1, initial.2 + 4));
    let dictation = json!({"kind":"dictation","language":"ja","requestId":"c71e78e5-aa39-41e9-ac83-ee6f4611923d","difficulty":2,"count":2,"collect":true});
    let result = generate(&dictation).unwrap();
    let first = &result["dictationItems"][0];
    let (full,lang,source)=db.query_row("SELECT json_extract(q.extras_json,'$.dictation.fullJapanese'), i.language,i.source_ref FROM quiz_questions q JOIN practice_items i ON json_extract(i.question_json,'$.id')=q.id WHERE q.id=?",[first["id"].as_str().unwrap()],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?))).unwrap();
    assert_eq!(first["fullJapanese"], full);
    assert_eq!(lang, "ja");
    assert!(source.contains("template:"));
    for (lang, skill) in [
        ("ja", "jp.particle.ni_vs_de"),
        ("en", "en.grammar.subjunctive"),
        ("ko", "ko.grammar.particle_eseo"),
    ] {
        let quiz = json!({"kind":"quiz","language":lang,"requestId":"c71e78e5-aa39-41e9-ac83-ee6f4611923e","count":1,"difficulty":4,"skillId":skill,"collect":false});
        let out = generate(&quiz).unwrap();
        assert_eq!(out["questions"][0]["testedSkillId"], skill);
        assert_eq!(out["questions"][0]["difficultyTier"], 4);
    }
}
