use lexdistill_storage::desktop::{self, cards::Language};

#[test]
fn incomplete_bootstrap_never_publishes_a_database_or_reuses_an_orphan_journal() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fresh.db");
    let catalog = desktop::catalog::Catalog::decode(br#"{
        "migrations":[{"version":1,"name":"test","statements":["CREATE TABLE partial(id INTEGER)","INVALID SQL"]}],
        "morphology":{"english":[],"japanese":[],"korean":[],"prefixes":[]},
        "wordlists":{"rules":{"levels":[],"ceilings":{},"ratio":0.8,"days":21,"units":[]},"sql":"","groups":[],"sources":[]},
        "evidence":{"proposal_rules":{},"reading_templates":{},"practice_rule_feedback":{},"generation_defaults":{},"preset_policy":{},"questions":[],"transfer":{},"presets":[],"topics":[],"minimum":3,"reading_skill":"test","priority":{},"checks":{},"check_provenance":null,"draft_rules":{"key":"","marked":""},"max_archive_bytes":0,"max_question_rows":500,"max_excerpt_chars":0,"modelRequestLimitMs":150000,"shared":[],"schemas":{}},
        "gates":{}, "assembly":{"readings":[],"templates":[],"skills":{},"formats":{}},
        "planning":{"hints":{},"units":[],"exams":{},"bank":{}},
        "curriculum":{"kana":[],"hangul":[],"lessons":[]},
        "pitch":[], "dictionaries":[], "starters":{"en":[],"ja":[]}
    }"#).unwrap();
    assert!(matches!(
        catalog.prepare(&path, "student_web_01", Language::En, 0),
        Err(desktop::catalog::PrepareError::Sql(_))
    ));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    for suffix in ["-wal", "-shm", "-journal"] {
        let side = dir.path().join(format!("fresh.db{suffix}"));
        std::fs::write(&side, b"recovery data").unwrap();
        assert!(matches!(
            catalog.prepare(&path, "student_web_01", Language::En, 0),
            Err(desktop::catalog::PrepareError::Version)
        ));
        assert!(!path.exists());
        assert_eq!(std::fs::read(&side).unwrap(), b"recovery data");
        std::fs::remove_file(side).unwrap();
    }
}
