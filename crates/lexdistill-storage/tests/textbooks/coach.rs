use super::*;
use lexdistill_storage::desktop::textbooks::ImportQuery;
use std::path::Path;

pub(super) fn check(catalog: &Catalog, path: &Path, db: &Connection) {
    let path = path.with_file_name("coach.db");
    db.execute("VACUUM INTO ?1", [path.to_str().unwrap()])
        .unwrap();
    let output = Command::new("bun")
        .arg("tests/coach_reference.ts")
        .arg(&path)
        .env("TZ", "America/New_York")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let fixture: Value = serde_json::from_slice(&output.stdout).unwrap();
    let now = fixture["now"].as_i64().unwrap();
    let user = "student_web_01";
    let read = |query: Value, thread: &str, language: &str, owner: &str| {
        let input = json!({"operation":"coachRead","userId":user,"threadId":thread,"language":language,"query":query});
        let request: ImportQuery = serde_json::from_value(input).unwrap();
        catalog
            .textbook_import_read(&path, owner, request, now)
            .map(|v| {
                assert_eq!(v["userId"], user);
                assert_eq!(v["data"]["query"], query);
                assert_eq!(v["data"]["threadId"], thread);
                assert_eq!(v["data"]["language"], language);
                v["data"]["value"].clone()
            })
    };
    let get = |q| read(q, "thread", "en", user);
    let report = json!({"kind":"outlook","days":fixture["days"]});
    assert_eq!(get(report.clone()).unwrap(), fixture["outlook"]);
    assert!(read(report.clone(), "other", "en", user).unwrap().is_null());
    assert!(
        read(report.clone(), "thread", "ko", user)
            .unwrap()
            .is_null()
    );
    assert!(read(report.clone(), "thread", "en", "other").is_err());
    assert!(read(report.clone(), "thread", "fr", user).is_err());
    assert!(get(json!({"kind":"outlook","days":[0,0]})).is_err());
    for review in fixture["reviews"].as_array().unwrap() {
        let value =
            get(json!({"kind":"history","targetKey":review["target"],"materialKey":"used-beta"}))
                .unwrap();
        assert_eq!(value, json!({"last":review,"seen":true,"asOf":now}));
    }
    let used = |field: &str| {
        get(json!({"kind":"used","field":field,"keys":["beta","used-beta","river","river"]}))
            .unwrap()
    };
    assert_eq!(used("targets"), json!([true, false, false, false]));
    let db = Connection::open(&path).unwrap();
    db.execute(
        "UPDATE documents SET content='See the river.' WHERE id='shared'",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO coach_cloze(user_id,language,thread_id,document_id,source_ref,quote,answer,target_key,material_key,issued_at,changed_material,choices_json)
        VALUES(?1,'en','thread','shared','shared','See the river.','river','river','river',?2,0,'[\"lake\",\"river\",\"park\"]')",(user,now)).unwrap();
    let pending = || get(json!({"kind":"pending"}));
    let question = pending().unwrap();
    assert_eq!(question["choices"], json!(["lake", "river", "park"]));
    assert!(question["id"].is_number());
    assert_eq!(get(report.clone()).unwrap(), json!({"pending":true}));
    assert_eq!(used("materials"), json!([false, true, true, true]));
    assert_eq!(used("targets"), json!([true, false, false, false]));
    db.execute("UPDATE documents SET content='Gone' WHERE id='shared'", [])
        .unwrap();
    assert!(pending().unwrap().is_null());
    assert_eq!(get(report).unwrap(), fixture["outlook"]);
    db.execute(
        "UPDATE coach_cloze SET document_id=NULL,news_title='News' WHERE answered_at IS NULL",
        [],
    )
    .unwrap();
    assert_eq!(pending().unwrap(), question);
    db.execute(
        "UPDATE learner_profiles SET target_language='ja' WHERE user_id=?1",
        [user],
    )
    .unwrap();
    assert!(pending().unwrap().is_null());
}
