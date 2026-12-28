use super::*;
use lexdistill_storage::desktop::evidence::{
    AssessmentRead::Profile,
    AssessmentWrite::{Open, Submit},
};
use rusqlite::params;

const EN: Language = Language::En;

fn open(id: &str) -> lexdistill_storage::desktop::evidence::AssessmentWrite {
    Open {
        input: json!({"mode":"check","requestId":id}),
    }
}

#[test]
#[ignore = "cross-runtime reading selection, version registration and unseen pool"]
fn reading_check_selection() {
    for mode in ["check-first", "check-seen"] {
        let (dir, path, c, e) = fixture(mode);
        let now = e["now"].as_i64().unwrap();
        let write = |cmd| c.assessment_write(&path, USER, EN, cmd, now);
        let profile = || c.assessment_read(&path, USER, EN, Profile, now).unwrap();
        assert_eq!(profile()["remaining"], e["before"]);
        assert!(
            c.assessment_write(&path, USER, Language::Ja, open("check"), now)
                .is_err()
        );
        let first = write(open("check")).unwrap();
        let paper = &first["paper"];
        assert_eq!(paper["items"], e["first"]["items"]);
        assert_eq!(write(open("check")).unwrap(), first);
        assert!(write(open("second")).is_err());
        let db = Connection::open(&path).unwrap();
        let origins: Vec<Value>=db.prepare("SELECT id,version_id,provenance_json FROM assessment_origins WHERE source_key='bundled:reading-v1' ORDER BY id").unwrap()
            .query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"version_id":r.get::<_,String>(1)?,"provenance_json":r.get::<_,String>(2)?}))).unwrap().collect::<Result<_,_>>().unwrap();
        assert_eq!(json!(origins), e["origins"]);
        let dest = dir.path().join("replay.json");
        fs::write(&dest, first.to_string()).unwrap();
        assert!(
            Command::new("bun")
                .arg("tests/evidence_reference.ts")
                .arg(&path)
                .arg(dest)
                .arg("check-replay")
                .status()
                .unwrap()
                .success()
        );
        let mut left = e["before"].as_u64().unwrap() - 3;
        let mut current = paper.clone();
        loop {
            assert_eq!(profile()["remaining"], left);
            write(Submit {
                id: current["id"].as_str().unwrap().into(),
                input: json!({"answers":["A","B","C"],"revision":0,"assistance":"declared-solo"}),
            })
            .unwrap();
            if left < 3 {
                break;
            }
            current = write(open(&format!("new-{left}"))).unwrap()["paper"].clone();
            if e["before"] == left + 3 {
                assert_eq!(current["items"], e["next"]["items"]);
            }
            left -= 3;
        }
        assert_eq!(profile()["recommendation"], "exhausted");
        assert!(write(open("empty")).is_err());
        assert_eq!(profile()["remaining"], left);
    }
}

#[test]
#[ignore = "repeat an approved submitted check in frozen order, even after lost receipt"]
fn reading_check_repeat() {
    let (dir, path, c, e) = fixture("assessment");
    let papers = e["assess"]["papers"].as_array().unwrap();
    let check = papers.iter().find(|p| p["mode"] == "check").unwrap();
    let exam = papers
        .iter()
        .find(|p| p["mode"] == "exam" && p["status"] == "submitted")
        .unwrap();
    let repeat = |p: &Value| Open {
        input: json!({"repeatPaperId":p["id"],"mode":"check","requestId":"again"}),
    };
    let write = |cmd| c.assessment_write(&path, USER, EN, cmd, 1_800_000_000_000);
    assert!(write(repeat(exam)).is_err());
    assert!(
        c.assessment_write(&path, "other", EN, repeat(check), 1_800_000_000_000)
            .is_err()
    );
    let db = Connection::open(&path).unwrap();
    let state = |v: &str| {
        db.execute(
            "UPDATE assessment_versions SET state=?1 WHERE id=?2",
            params![v, check["items"][1]["versionId"].as_str().unwrap()],
        )
        .unwrap()
    };
    assert_eq!(state("excluded"), 1);
    assert!(write(repeat(check)).is_err());
    state("approved");
    let result = write(repeat(check)).unwrap();
    assert_eq!(result["paper"]["items"], check["items"]);
    assert_eq!(result["paper"]["status"], "open");
    assert!(result["paper"].get("review").is_none());
    assert_eq!(write(repeat(check)).unwrap(), result);
    assert!(write(open("again")).is_err());
    let dest = dir.path().join("repeat.json");
    fs::write(&dest, result.to_string()).unwrap();
    assert!(
        Command::new("bun")
            .arg("tests/evidence_reference.ts")
            .arg(&path)
            .arg(dest)
            .arg("check-replay")
            .status()
            .unwrap()
            .success()
    );
}

#[test]
#[ignore = "roll back lazy registration and serialize two windows"]
fn reading_check_atomic() {
    let (_dir, path, c, e) = fixture("check-first");
    let now = e["now"].as_i64().unwrap();
    let db = Connection::open(&path).unwrap();
    let write = |id: &str| c.assessment_write(&path, USER, EN, open(id), now);
    db.execute_batch("CREATE TRIGGER stop_check BEFORE INSERT ON assessment_paper_items WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    assert!(write("first").is_err());
    db.execute_batch("DROP TRIGGER stop_check").unwrap();
    for table in [
        "assessment_papers",
        "assessment_origins",
        "assessment_versions",
        "assessment_paper_items",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    std::thread::scope(|s| {
        let window = s.spawn(|| write("first"));
        let other = write("second");
        let one = window.join().unwrap();
        assert_ne!(one.is_ok(), other.is_ok());
        assert_eq!(
            one.or(other).unwrap()["paper"]["items"],
            e["first"]["items"]
        );
    });
}
