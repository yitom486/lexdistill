use super::*;
use crate::review::learning_progress;
use lexdistill_storage::desktop::{
    cards::Language::*,
    evidence::{AssessmentRead as Read, AssessmentWrite as Write, QuestionJob},
};
use serde_json::json;
use tempfile::tempdir;

mod focus;
mod live;
mod syllabus;

fn sample() -> Value {
    json!({"label":"private label","url":"https://example.org/local","rights":"original","type":"choice",
        "text":"Sam runs a small cafe near the station."})
}
fn reply() -> Value {
    json!({"questions":[{"number":1,"prompt":"What does Sam run?","options":["A small cafe","A hotel"],
        "answer":"A","quote":"runs a small cafe","explanation":"private explanation"}]})
}
fn data(path: &Path, lang: Language, r: Read) -> Value {
    curriculum::assessment(path, lang, r).unwrap()["data"].clone()
}
fn request(id: &str) -> QuestionRequest {
    QuestionRequest {
        id: id.into(),
        runtime: "codex-native".into(),
        model: None,
        effort: None,
    }
}
fn begin<'a>(p: &'a QuestionPreview, id: &str) -> QuestionJob<'a> {
    catalog()
        .unwrap()
        .begin_questions(p, request(id), now().unwrap())
        .unwrap()
}
fn complete(job: &QuestionJob<'_>, v: Value) -> Result<Value, String> {
    finish(
        job,
        Ok(TextReply {
            model: "test-model".into(),
            text: v.to_string(),
        }),
        false,
    )
}
fn setup(path: &Path, lang: Language, input: Value) -> QuestionPreview {
    learning_progress(path, Some(lang)).unwrap();
    preview(path, lang, QuestionSource::Material(input)).unwrap()
}

#[test]
fn review_compares_locally_and_never_exposes_the_key_or_source_metadata() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let p = setup(path, En, sample());
    assert!(!p.belongs_to(path, OWNER, Ko));
    assert!(!p.belongs_to(path, "someone-else", En));
    assert!(!prompt(&p).contains("private label"));
    assert!(!prompt(&p).contains("example.org"));
    let job = begin(&p, "first");
    let service = catalog().unwrap();
    assert!(
        service
            .begin_questions(&p, request("second"), now().unwrap())
            .is_err()
    );
    let receipt = complete(&job, reply()).unwrap();
    assert!(
        service
            .begin_questions(&p, request("first"), now().unwrap())
            .is_err()
    );
    assert!(
        service
            .begin_questions(&p, request("different"), now().unwrap())
            .is_err()
    );
    let id = receipt["versionIds"][0].as_str().unwrap();
    assert_eq!(
        data(path, En, Read::Library)["items"][0]["state"],
        "pending"
    );
    let source = || QuestionSource::Blind(id.to_string());
    assert!(preview(path, Ja, source()).is_err());
    let b = preview(path, En, source()).unwrap();
    assert_eq!(
        b.payload(),
        &json!({"language":"en","passage":sample()["text"],"prompt":"What does Sam run?","options":["A small cafe","A hotel"]})
    );
    assert!(!prompt(&b).contains("private"));
    let blind = begin(&b, "blind");
    let approve = || {
        curriculum::assessment_write(
            path,
            En,
            Write::Review {
                input: json!({"requestId":"go","action":"approve","versionId":id}),
            },
        )
    };
    assert!(approve().is_err());
    let result = complete(&blind, json!({"answer":"B"})).unwrap();
    assert_eq!(result["verdict"], "disagree");
    assert_eq!(data(path, En, Read::Pending)["items"][0]["blind"], result);
    assert!(approve().is_err());
    assert!(preview(path, En, source()).is_err());
}

#[test]
fn invalid_second_item_rolls_back_the_batch_and_cancellation_allows_a_fresh_request_only() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let mut m = sample();
    m["additional"] = json!(["We meet on Monday."]);
    let p = setup(path, En, m);
    let job = begin(&p, "bad");
    let mut answer = reply();
    let second = json!({"number":2,"prompt":"When do we meet?","options":["Monday","Sunday"],"answer":"A","quote":"Saturday","explanation":"We meet on Monday."});
    answer["questions"].as_array_mut().unwrap().push(second);
    assert!(complete(&job, answer.clone()).is_err());
    let status = |s: &str| data(path, En, Read::Status { id: s.into() })["status"].clone();
    assert_eq!(status("bad"), "failed");
    assert_eq!(data(path, En, Read::Library)["items"], json!([]));
    let job = begin(&p, "stop");
    assert!(finish(&job, Err(IsolatedError::Cancelled), true).is_err());
    assert_eq!(status("stop"), "cancelled");
    assert!(
        catalog()
            .unwrap()
            .begin_questions(&p, request("stop"), now().unwrap())
            .is_err()
    );
    answer["questions"][1]["quote"] = json!("Monday");
    assert!(
        catalog()
            .unwrap()
            .complete_questions(&job, "test-model", answer.clone(), now().unwrap())
            .is_err()
    );
    assert_eq!(data(path, En, Read::Library)["items"], json!([]));
    let job = begin(&p, "fresh");
    assert_eq!(
        complete(&job, answer).unwrap()["versionIds"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(status("fresh"), "completed");
}

// These are labelled receipts, not a model quality benchmark. Check that the
// same key comparison is applied across languages and that a confident but
// unsupported draft cannot be approved after a reviewer flags it.
#[test]
fn blind_choices_are_positional_and_insufficient_evidence_blocks_approval() {
    let cases = [
        (
            En,
            "Lena took the train to York, not the bus.",
            "How did Lena travel to York?",
            ["By train", "By car", "By bus", "By boat"],
            "A",
            json!({"answer":"A"}),
            "agree",
        ),
        (
            Ja,
            "美咲さんは火曜日に本を二冊借りました。",
            "美咲さんは本を何冊借りましたか。",
            ["一冊", "二冊", "三冊", "四冊"],
            "B",
            json!({"answer":"B"}),
            "agree",
        ),
        (
            Ko,
            "민수는 어제 택시를 타지 않고 버스로 학교에 갔다.",
            "민수는 어제 무엇을 타고 학교에 갔나요?",
            ["지하철", "택시", "버스", "기차"],
            "C",
            json!({"answer":"C"}),
            "agree",
        ),
        (
            Ja,
            "あきらは青い傘を買わず、赤い傘だけを買いました。",
            "あきらは何色の傘を買いましたか。",
            ["黄色", "緑色", "青色", "赤色"],
            "D",
            json!({"answer":"D"}),
            "agree",
        ),
        (
            Ko,
            "수진은 월요일이 아니라 수요일에 도착했다.",
            "수진은 무슨 요일에 도착했나요?",
            ["월요일", "화요일", "수요일", "목요일"],
            "A",
            json!({"answer":"C"}),
            "disagree",
        ),
        (
            En,
            "The museum is closed on Sundays.",
            "When does the museum open on Monday?",
            ["At eight", "At nine", "At ten", "At noon"],
            "B",
            json!({"verdict":"unsupported"}),
            "unsupported",
        ),
    ];
    for (lang, passage, question, options, key, reply, expected) in cases {
        let dir = tempdir().unwrap();
        let path = &dir.path().join("evidence.db");
        let mut material = sample();
        material["text"] = json!(passage);
        let p = setup(path, lang, material);
        let draft = json!({"questions":[{"number":1,"prompt":question,"options":options,
            "answer":key,"quote":passage,"explanation":"private draft rationale"}]});
        let generated = complete(&begin(&p, "draft"), draft).unwrap();
        let id = generated["versionIds"][0].as_str().unwrap();
        let blind = preview(path, lang, QuestionSource::Blind(id.into())).unwrap();
        assert_eq!(
            blind.payload(),
            &json!({"language":lang,"passage":passage,"prompt":question,"options":options})
        );
        let result = complete(&begin(&blind, "review"), reply).unwrap();
        assert_eq!(result["verdict"], expected, "{question}");
        assert_eq!(data(path, lang, Read::Pending)["items"][0]["versionId"], id);
        let decision = curriculum::assessment_write(
            path,
            lang,
            Write::Review {
                input: json!({"requestId":"approve","action":"approve","versionId":id}),
            },
        );
        assert_eq!(decision.is_ok(), expected == "agree", "{question}");
        assert_eq!(
            data(path, lang, Read::Library)["items"][0]["state"],
            if expected == "agree" {
                "approved"
            } else {
                "pending"
            }
        );
    }
}

#[test]
fn blind_failures_do_not_unlock_approval_and_agreement_still_needs_a_person() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let p = setup(path, En, sample());
    let receipt = complete(&begin(&p, "generation"), reply()).unwrap();
    let id = receipt["versionIds"][0].as_str().unwrap();
    let blind = || preview(path, En, QuestionSource::Blind(id.into())).unwrap();
    let approve = || {
        curriculum::assessment_write(
            path,
            En,
            Write::Review {
                input: json!({"requestId":"go","action":"approve","versionId":id}),
            },
        )
    };
    for (i, invalid) in [
        json!({"answer":"H"}),
        json!({"answer":"A","verdict":"agree"}),
        json!({"verdict":"agree"}),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(complete(&begin(&blind(), &format!("bad{i}")), invalid).is_err());
        assert!(approve().is_err());
    }
    let receipt = complete(&begin(&blind(), "independent"), json!({"answer":"A"})).unwrap();
    assert_eq!(receipt["verdict"], "agree");
    assert_eq!(
        data(path, En, Read::Library)["items"][0]["state"],
        "pending"
    );
    approve().unwrap();
    assert_eq!(
        data(path, En, Read::Library)["items"][0]["state"],
        "approved"
    );
}

#[test]
fn fill_drafts_keep_the_language_and_do_not_offer_multiple_choice_blind_review() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    for (lang, skill, passage, answer) in [
        (
            Ja,
            "jp.reading.comprehension",
            "今日は学校で日本語を勉強します。",
            "学校",
        ),
        (
            Ko,
            "ko.reading.comprehension",
            "오늘은 학교에서 한국어를 공부합니다.",
            "학교",
        ),
    ] {
        let mut m = sample();
        m["type"] = json!("fill");
        m["text"] = json!(passage);
        let p = setup(path, lang, m);
        let receipt=complete(&begin(&p,"fill"),json!({"questions":[{"number":1,"prompt":passage.replace(answer,"___"),"answer":answer,"quote":passage,"explanation":"地点"}]})).unwrap();
        let item = &data(path, lang, Read::Pending)["items"][0];
        assert_eq!(item["content"]["skillId"], skill);
        assert_eq!(item["content"]["answers"], json!([answer]));
        assert!(
            preview(
                path,
                lang,
                QuestionSource::Blind(receipt["versionIds"][0].as_str().unwrap().into())
            )
            .is_err()
        );
    }
}

#[test]
fn late_replies_and_model_mismatches_cannot_complete_the_next_task() {
    let dir = tempdir().unwrap();
    let path = &dir.path().join("test.db");
    let p = setup(path, En, sample());
    let service = catalog().unwrap();
    let at = now().unwrap();
    let expired = service
        .begin_questions(&p, request("expired"), at - 200_000)
        .unwrap();
    let current = service
        .begin_questions(
            &p,
            QuestionRequest {
                model: Some("chosen".into()),
                ..request("current")
            },
            at,
        )
        .unwrap();
    assert_eq!(
        data(
            path,
            En,
            Read::Status {
                id: "expired".into()
            }
        )["status"],
        "unconfirmed"
    );
    assert!(
        service
            .complete_questions(&expired, "test-model", reply(), at)
            .is_err()
    );
    assert!(
        service
            .stop_questions(&expired, QuestionStop::Cancelled, at)
            .is_err()
    );
    assert!(
        service
            .complete_questions(&current, "wrong-model", reply(), at)
            .is_err()
    );
    assert_eq!(data(path, En, Read::Library)["items"], json!([]));
    assert_eq!(
        data(
            path,
            En,
            Read::Status {
                id: "current".into()
            }
        )["status"],
        "running"
    );
    assert!(
        service
            .complete_questions(&current, "chosen", reply(), at)
            .is_ok()
    );
}

#[test]
fn reject_an_incomplete_stop_instead_of_recording_a_confirmed_cancellation() {
    let dir = tempdir().unwrap();
    let path = &dir.path().join("test.db");
    let p = setup(path, En, sample());
    let job = begin(&p, "interrupted");
    assert!(finish(&job, Err(IsolatedError::Unconfirmed), true).is_err());
    assert_eq!(
        data(
            path,
            En,
            Read::Status {
                id: "interrupted".into()
            }
        )["status"],
        "unconfirmed"
    );
    assert_eq!(data(path, En, Read::Library)["items"], json!([]));
}
