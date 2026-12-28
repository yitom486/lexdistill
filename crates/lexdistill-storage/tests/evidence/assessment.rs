use super::*;
use lexdistill_storage::desktop::evidence::AssessmentRead::*;

#[test]
#[ignore = "compare assessment reads against the real gateway repository"]
fn assessment_views() {
    let (_dir, path, c, expected) = fixture("assessment");
    let e = &expected["assess"];
    let read = |request| {
        c.assessment_read(&path, USER, Language::En, request, 1800000000000)
            .unwrap()
    };
    assert_eq!(read(Library), e["library"]);
    assert_eq!(read(Papers), e["list"]);
    for paper in e["papers"].as_array().unwrap() {
        let id = paper["id"].as_str().unwrap().to_string();
        assert_eq!(&read(Paper { id: id.clone() }), paper);
        for (user, lang) in [(USER, Language::Ja), ("other", Language::En)] {
            assert!(
                c.assessment_read(&path, user, lang, Paper { id: id.clone() }, 0)
                    .is_err()
            );
            assert_eq!(
                c.assessment_read(&path, user, lang, Papers, 0).unwrap(),
                json!([])
            );
            assert!(
                c.assessment_read(&path, user, lang, Status { id: "old".into() }, 0)
                    .is_err()
            );
            for request in [Library, Pending] {
                assert_eq!(
                    c.assessment_read(&path, user, lang, request, 0).unwrap()["items"],
                    json!([])
                );
            }
        }
    }
    assert_eq!(read(Status { id: "old".into() }), e["status"]);
    assert_eq!(
        c.assessment_read(&path, USER, Language::En, Status { id: "old".into() }, 0)
            .unwrap()["status"],
        "running"
    );
    assert!(e["pending"]["items"][0]["conflict"].is_string());
    assert_eq!(read(Pending), e["pending"]);
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE assessment_model_requests SET result_json=json_set(result_json,'$.modelId','other') WHERE request_id='blind'",[]).unwrap();
    assert!(
        c.assessment_read(&path, USER, Language::En, Pending, 0)
            .is_err()
    );
    db.execute("UPDATE assessment_papers SET submission_json=json_set(submission_json,'$.results[0]',json('false')) WHERE request_id='graded'",[]).unwrap();
    let id: String = db
        .query_row(
            "SELECT id FROM assessment_papers WHERE request_id='graded'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        c.assessment_read(&path, USER, Language::En, Paper { id }, 0)
            .is_err()
    );
    db.execute("DELETE FROM assessment_paper_items WHERE ordinal=1", [])
        .unwrap();
    assert!(
        c.assessment_read(&path, USER, Language::En, Papers, 0)
            .is_err()
    );
    db.execute("UPDATE assessment_versions SET content_json=json_set(content_json,'$.prompt','tampered') WHERE state='pending'",[]).unwrap();
    assert!(
        c.assessment_read(&path, USER, Language::En, Library, 0)
            .is_err()
    );
}
