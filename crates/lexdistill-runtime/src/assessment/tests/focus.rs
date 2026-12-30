use super::*;

fn activate(path: &Path, lang: Language) {
    let current = json!(learning_progress(path, None).unwrap().profile);
    let mut expected = json!(learning_progress(path, Some(lang)).unwrap().profile);
    expected.as_object_mut().unwrap().retain(|key, _| {
        matches!(
            key.as_str(),
            "targetLanguage"
                | "displayName"
                | "studyGoal"
                | "conversationGoal"
                | "examTargetScore"
                | "examDate"
                | "learnerLevel"
                | "dailyGoalQuizzes"
                | "dailyGoalCards"
                | "dailyGoalNewWords"
                | "wordLevelFilter"
        )
    });
    let edit = serde_json::from_value(
        json!({"activeLanguage":current["targetLanguage"],"expected":expected,"changes":{}}),
    )
    .unwrap();
    crate::review::save_profile(path, edit).unwrap();
}

fn seed(path: &Path, lang: Language, prefix: &str) -> String {
    learning_progress(path, Some(lang)).unwrap();
    let csv = format!(
        "id,language,type,skillId,prompt,answer,explanation,A,B,passage\nq1,{},choice,{prefix}.vocab,Private question?,A,Private explanation.,green,red,Private original passage.",
        json!(lang).as_str().unwrap()
    );
    let file =
        json!({"format":"csv","label":"Private class","rights":"original","url":null,"text":csv});
    let plan = data(path, lang, Read::ImportPreview { file: file.clone() });
    curriculum::assessment_write(
        path,
        lang,
        Write::Import {
            file,
            token: plan["token"].as_str().unwrap().into(),
        },
    )
    .unwrap();
    let origin = data(path, lang, Read::Library)["items"][0]["origins"][0]["id"].clone();
    let input = json!({"mode":"practice","requestId":"private-paper","origins":[origin]});
    let opened = curriculum::assessment_write(path, lang, Write::Open { input }).unwrap();
    let paper = &opened["data"]["paper"];
    let id = paper["id"].as_str().unwrap().to_owned();
    let input = json!({"revision":paper["revision"],"answers":["B"],"assistance":"declared-solo"});
    curriculum::assessment_write(
        path,
        lang,
        Write::Submit {
            id: id.clone(),
            input,
        },
    )
    .unwrap();
    id
}

fn source(id: &str) -> QuestionSource {
    QuestionSource::Focus {
        paper_id: id.to_owned(),
        ordinal: 0,
    }
}

fn generated() -> Value {
    let mut v = reply();
    v["questions"][0]["passage"] = sample()["text"].clone();
    v["guidance"] = json!({"basis":"recent","method":"找出动作的对象。","next":"换一段材料再试。"});
    v
}

#[test]
fn focus_only_sends_aggregates_and_registers_one_pending_question() {
    for (lang, prefix) in [(En, "en"), (Ja, "jp"), (Ko, "ko")] {
        let tmp = tempdir().unwrap();
        let path = &tmp.path().join("test.db");
        let id = seed(path, lang, prefix);
        if lang != En {
            assert!(preview(path, lang, source(&id)).is_err());
            activate(path, lang);
        }
        let p = preview(path, lang, source(&id)).unwrap();
        let score = json!({"correct":0,"total":1});
        let empty = json!({"correct":0,"total":0});
        let expected = json!({"language":lang,"slots":[{"type":"choice","skillId":format!("{prefix}.vocab"),"level":null}],
            "profile":{"kind":"file","stage":"collect","priority":"recent","independent":score,"recent":score,"earlier":null,"corrected":empty,"retained":empty,"transfer":null}});
        assert_eq!(*p.payload(), expected);
        let sent = prompt(&p);
        assert_eq!(
            serde_json::from_str::<Value>(sent.rsplit_once('\n').unwrap().1).unwrap(),
            expected
        );
        assert!(!sent.contains("Private") && !sent.contains(&id) && sent.contains("guidance"));
        assert!(
            preview(
                path,
                lang,
                QuestionSource::Focus {
                    paper_id: id,
                    ordinal: 1
                }
            )
            .is_err()
        );
        let receipt = complete(&begin(&p, "focus"), generated()).unwrap();
        assert_eq!(receipt["guidance"], generated()["guidance"]);
        let pending = data(path, lang, Read::Pending);
        let q = &pending["items"][0];
        assert_eq!(receipt["versionIds"], json!([q["versionId"]]));
        assert_eq!(q["provenance"]["parser"], "focus-ai-v1");
        assert_eq!(q["content"]["skillId"], expected["slots"][0]["skillId"]);
        assert_eq!(data(path, lang, Read::Papers).as_array().unwrap().len(), 1);
        assert!(
            catalog()
                .unwrap()
                .begin_questions(&p, request("replay"), now().unwrap())
                .is_err()
        );
    }
}

#[test]
fn focus_consent_expires_before_dispatch_and_cannot_be_reused_after_cancel() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let id = seed(path, En, "en");
    let c = catalog().unwrap();
    let at = now().unwrap();
    let make = || {
        c.preview_questions(path, OWNER, En, source(&id), at)
            .unwrap()
    };
    assert!(
        c.begin_questions(&make(), request("expired"), at + 300_000)
            .is_err()
    );
    assert!(
        c.begin_questions(&make(), request("rollback"), at - 1)
            .is_err()
    );
    let p = make();
    let job = c
        .begin_questions(&p, request("stop"), at + 299_999)
        .unwrap();
    c.stop_questions(&job, QuestionStop::Cancelled, at + 300_001)
        .unwrap();
    assert!(
        c.begin_questions(&p, request("again"), at + 299_999)
            .is_err()
    );
    assert!(
        c.complete_questions(&job, "test-model", generated(), at + 300_002)
            .is_err()
    );
    assert_eq!(data(path, En, Read::Pending)["items"], json!([]));
}

#[test]
fn focus_dispatched_before_expiry_can_finish_without_storing_advice() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let id = seed(path, En, "en");
    let service = catalog().unwrap();
    let at = now().unwrap();
    let p = service
        .preview_questions(path, OWNER, En, source(&id), at)
        .unwrap();
    let job = service
        .begin_questions(&p, request("confirmed"), at + 299_999)
        .unwrap();
    let mut result = service
        .complete_questions(&job, "test-model", generated(), at + 300_001)
        .unwrap();
    assert_eq!(
        result.as_object_mut().unwrap().remove("guidance"),
        Some(generated()["guidance"].clone())
    );
    let stored:String=rusqlite::Connection::open(path).unwrap().query_row(
        "SELECT result_json FROM assessment_model_requests WHERE request_id='confirmed' AND status='completed'",
        [],|r|r.get(0)).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&stored).unwrap(), result);
}

#[test]
fn switching_the_primary_profile_invalidates_outstanding_focus_requests() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let id = seed(path, En, "en");
    let p = preview(path, En, source(&id)).unwrap();
    let job = begin(&p, "sent");
    activate(path, Ja);
    assert!(complete(&job, generated()).is_err());
    assert!(preview(path, En, source(&id)).is_err());
    assert!(preview(path, Ja, source(&id)).is_err());
    assert_eq!(data(path, En, Read::Pending)["items"], json!([]));
}

#[test]
fn focus_rechecks_evidence_on_send_and_completion() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let id = seed(path, En, "en");
    let p = preview(path, En, source(&id)).unwrap();
    let queued = preview(path, En, source(&id)).unwrap();
    let job = begin(&p, "running");
    let version = data(path, En, Read::Library)["items"][0]["versionId"].clone();
    let input = json!({"requestId":"exclude","action":"dispute","ordinal":0,"versionId":version});
    curriculum::assessment_write(
        path,
        En,
        Write::Evidence {
            id: id.clone(),
            input,
        },
    )
    .unwrap();
    assert!(complete(&job, generated()).is_err());
    assert!(
        catalog()
            .unwrap()
            .begin_questions(&queued, request("stale"), now().unwrap())
            .is_err()
    );
    assert!(preview(path, En, source(&id)).is_err());
    assert_eq!(data(path, En, Read::Pending)["items"], json!([]));
}

#[test]
fn focus_rejects_unrelated_advice_and_non_original_drafts_atomically() {
    let tmp = tempdir().unwrap();
    let path = &tmp.path().join("test.db");
    let id = seed(path, En, "en");
    for i in 0..7 {
        let p = preview(path, En, source(&id)).unwrap();
        let mut v = generated();
        match i {
            0 => v["guidance"]["basis"] = json!("retained"),
            1 => v["guidance"]["method"] = json!("a\nb"),
            2 => v["guidance"]["next"] = json!("a".repeat(401)),
            3 => v["guidance"] = Value::Null,
            4 => v["guidance"]["score"] = json!(100),
            5 => v["questions"] = json!([v["questions"][0], v["questions"][0]]),
            _ => {
                v["questions"][0]["passage"] = json!("Private original passage.");
                v["questions"][0]["quote"] = json!("original passage");
            }
        }
        assert!(
            complete(&begin(&p, &format!("bad-{i}")), v).is_err(),
            "case {i}"
        );
    }
    assert_eq!(data(path, En, Read::Pending)["items"], json!([]));
}
