use super::*;
use crate::{
    assessment::{self, Assistance, Mode},
    plan,
    question_file::{self, Rights},
};
use lexdistill_runtime::{OWNER, curriculum as api};
use lexdistill_storage::desktop::{cards::Language, practice_plan::TemplateChange};
use serde_json::json;

#[test]
fn quick_runs_use_current_language_and_replay_the_same_items() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("plans.db");
    for lang in [En, Ja, Ko] {
        profile::load(&db, Some(lang)).unwrap();
        let (skill, answer) = match lang {
            En => ("en.vocabulary.basic", "water"),
            Ja => ("jp.vocabulary.basic", "水"),
            Ko => ("ko.vocabulary.basic", "물"),
        };
        let q = study::project(json!({"id":format!("native-{lang:?}"),"type":"FILL_IN_BLANK","category":"词汇","prompt":"填写缺少的单词","content":"H₂O = ___","correctAnswer":answer,"explanation":"水","testedSkill":skill,"difficultyTier":1})).unwrap();
        api::save_questions(&db, lang, vec![q]).unwrap();
        let quick = plan::plans(&db, lang).unwrap().rows[0].actions[0].1.clone();
        let start = |l| Write::Row(quick.clone()).commit(&db, l);
        assert!(start(if lang == En { Ko } else { En }).is_err());
        let Some(Route::Run(id)) = start(lang).unwrap().1 else {
            panic!()
        };
        assert_eq!(start(lang).unwrap().1, Some(Route::Run(id.clone())));
        let assemble = || {
            plan::Command::Assemble(id.clone())
                .execute(&db, lang)
                .unwrap()
        };
        assemble();
        let read = || {
            json!(api::practice_run_items(&db, lang, id.clone()).unwrap())["data"]["items"].clone()
        };
        let items = read();
        assemble();
        assert_eq!(items, read());
        let items = items.as_array().unwrap();
        assert!(
            items
                .iter()
                .any(|it| it["question"]["correctAnswer"] == answer),
            "{lang:?}: {items:?}"
        );
        for i in items {
            let item = plan::open_item(&db, lang, &id, i["itemId"].as_str().unwrap()).unwrap();
            let answer = i["question"]["correctAnswer"].as_str().unwrap();
            item.submit(&db, lang, "", answer).unwrap();
            item.submit(&db, lang, "", answer).unwrap();
            assert!(item.submit(&db, lang, "", "different").is_err());
        }
        plan::Command::Finish(id.clone())
            .execute(&db, lang)
            .unwrap();
        assert!(
            plan::detail(&db, lang, &id)
                .unwrap()
                .description
                .contains("已批改")
        );
    }
}

#[test]
fn unavailable_sources_explain_the_gate() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("fresh.db");
    profile::load(&db, Some(Ja)).unwrap();
    let start = plan::plans(&db, Ja).unwrap().rows[0].actions[0].1.clone();
    let Some(Route::Run(id)) = Write::Row(start).commit(&db, Ja).unwrap().1 else {
        panic!()
    };
    let (notice, _) = plan::Command::Assemble(id).execute(&db, Ja).unwrap();
    assert!(notice.contains("课程解锁"), "{notice}");
}

#[test]
fn template_staleness_and_saved_subjective_drafts_are_checked() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("drafts.db");
    profile::load(&db, Some(En)).unwrap();
    rusqlite::Connection::open(&db)
        .unwrap()
        .execute(
            "UPDATE learner_language_profiles SET learner_level='ADVANCED' WHERE language='en'",
            [],
        )
        .unwrap();
    let t = json!({"id":"ppt_writing","name":"英语写作","userId":OWNER,"language":"en","enabled":true,"revision":0,
        "blocks":[{"id":"write","kind":"WRITING","count":1,"gradingMode":"AI_BATCH"}],
        "createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"});
    let reply = json!(
        api::change_practice_template(
            &db,
            En,
            TemplateChange::Save {
                template: t,
                previous: None
            }
        )
        .unwrap()
    );
    let current = reply["data"].clone();
    let start = || plan::plans(&db, En).unwrap().rows[1].actions[0].1.clone();
    let Some(Route::Run(id)) = Write::Row(start()).commit(&db, En).unwrap().1 else {
        panic!()
    };
    let old = start();
    api::change_practice_template(
        &db,
        En,
        TemplateChange::Toggle {
            previous: current,
            enabled: false,
        },
    )
    .unwrap();
    assert!(Write::Row(old).commit(&db, En).is_err());
    assert!(plan::plans(&db, En).unwrap().rows[1].actions.is_empty());
    let assembled = json!(api::assemble_practice_run(&db, En, id.clone()).unwrap());
    assert_eq!(assembled["data"]["totalItems"], 1, "{assembled}");
    let items = json!(api::practice_run_items(&db, En, id.clone()).unwrap());
    let item = items["data"]["items"][0]["itemId"]
        .as_str()
        .expect("available writing task");
    let ex = plan::open_item(&db, En, &id, item).unwrap();
    ex.save_draft(&db, En, "first").unwrap();
    assert!(ex.save_draft(&db, En, "stale").is_err());
    let restored = plan::open_item(&db, En, &id, item).unwrap();
    assert_eq!(restored.planned().unwrap().draft(), Some("first"));
    restored.submit(&db, En, "", "finished").unwrap();
    assert!(restored.save_draft(&db, En, "stale").is_err());
    plan::Command::Finish(id.clone()).execute(&db, En).unwrap();
    assert!(plan::open_item(&db, En, &id, item).is_err());
}

#[test]
fn question_preview_is_bound_to_the_selected_bytes_and_scope() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("bank.db");
    let file = dir.path().join("自测.csv");
    let csv = "id,language,type,skillId,prompt,answer,explanation\none,en,fill,en.vocab,The sky is ___.,blue,天空是蓝色。";
    profile::load(&db, Some(En)).unwrap();
    std::fs::write(&file, csv).unwrap();
    let preview = || question_file::preview(&db, En, &file, Rights::Original).unwrap();
    let action = preview().rows[0].actions[0].1.clone();
    let publish = |lang: Language| Write::Row(action.clone()).commit(&db, lang);
    assert!(publish(Ja).is_err());
    assert!(assessment::library(&db, En).unwrap().rows.is_empty());
    std::fs::write(&file, csv.replace("en,fill", "ja,fill")).unwrap();
    assert!(preview().rows.iter().all(|r| r.actions.is_empty()));
    publish(En).unwrap();
    publish(En).unwrap();
    let list = assessment::library(&db, En).unwrap();
    assert_eq!(list.rows.len(), 1);
    let Action::Pick(origin) = &list.rows[0].actions[0].1 else {
        panic!()
    };
    let open = |lang| {
        assessment::Open {
            lang: En,
            mode: Mode::Practice,
            origins: vec![origin.clone()],
            request: "test-open".into(),
        }
        .execute(&db, lang)
    };
    assert!(open(Ko).is_err());
    let id = open(En).unwrap();
    assert_eq!(open(En).unwrap(), id);
    let paper = assessment::read(&db, En, &id).unwrap();
    let submit = || {
        paper
            .submission(vec!["blue".into()], Assistance::DeclaredSolo, true)
            .unwrap()
    };
    assert!(submit().commit(&db, Ko).is_err());
    submit().commit(&db, En).unwrap();
    submit().commit(&db, En).unwrap();
    assert_eq!(
        assessment::read(&db, En, &id)
            .unwrap()
            .score
            .unwrap()
            .earned,
        1
    );
    std::fs::write(&file, vec![b'a'; 1024 * 1024 + 1]).unwrap();
    assert!(question_file::preview(&db, En, &file, Rights::Original).is_err());
}

#[test]
fn reading_check_uses_the_english_pool_and_blocks_a_second_unfinished_check() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("check.db");
    profile::load(&db, Some(En)).unwrap();
    let open = |request: &str| {
        assessment::Open {
            lang: En,
            mode: Mode::Check,
            origins: vec![],
            request: request.into(),
        }
        .execute(&db, En)
    };
    let id = open("check-one").unwrap();
    assert_eq!(open("check-one").unwrap(), id);
    assert_eq!(open("check-two").unwrap(), id);
    assert!(
        api::assessment_write(
            &db,
            En,
            lexdistill_storage::desktop::evidence::AssessmentWrite::Open {
                input: json!({"requestId":"check-three","mode":"check"})
            }
        )
        .is_err()
    );
    let paper = assessment::read(&db, En, &id).unwrap();
    assert_eq!(paper.items.len(), 3);
    assert!(paper.items.iter().all(|i| i.passage.is_some()));
    assert!(paper.review.is_none());
}
