use super::*;
use crate::assessment::{self, Assistance, Mode, Open, suggestions};
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::evidence::{AssessmentRead as Read, AssessmentWrite as Change};
use serde_json::json;
use std::path::Path;

pub(crate) fn seed(db: &Path, count: usize, answers: Vec<String>) {
    profile::load(db, Some(En)).unwrap();
    let mut csv = String::from("id,language,type,skillId,prompt,answer,explanation,A,B");
    for i in 0..count {
        csv.push_str(&format!(
            "\nq{i},en,choice,en.vocab,Which number equals {i}?,A,Read the number.,{i},{}",
            i + 1
        ));
    }
    let file = json!({"format":"csv","label":"Numbers","rights":"original","url":null,"text":csv});
    let proposal =
        curriculum::assessment(db, En, Read::ImportPreview { file: file.clone() }).unwrap();
    let token = proposal["data"]["token"].as_str().unwrap().to_owned();
    let receipt = curriculum::assessment_write(db, En, Change::Import { file, token }).unwrap();
    assert_eq!(receipt["data"]["created"], count);
    let origins = assessment::library(db, En)
        .unwrap()
        .rows
        .iter()
        .take(answers.len())
        .map(|r| {
            let Action::Pick(origin) = &r.actions[0].1 else {
                panic!()
            };
            origin.clone()
        })
        .collect();
    let id = Open {
        lang: En,
        mode: Mode::Practice,
        request: "first".into(),
        origins,
    }
    .execute(db, En)
    .unwrap();
    submit(db, &id, answers);
}

fn submit(db: &Path, id: &str, answers: Vec<String>) {
    assessment::read(db, En, id)
        .unwrap()
        .submission(answers, Assistance::DeclaredSolo, true)
        .unwrap()
        .commit(db, En)
        .unwrap();
}

fn stage_list(db: &Path, lang: lexdistill_storage::desktop::cards::Language) -> workspace::List {
    let suggestions = suggestions::suggestions(db, lang).unwrap();
    let row = suggestions
        .rows
        .iter()
        .find(|r| r.title.contains("分项进度"))
        .expect("missing stages");
    let Action::Open(route) = &row.actions[0].1 else {
        panic!()
    };
    let workspace::Content::List(list) = workspace::load(db, lang, route, 0, None).unwrap().content
    else {
        panic!()
    };
    list
}

fn repeat(db: &Path, label: &str) -> Action {
    stage_list(db, En)
        .rows
        .remove(0)
        .actions
        .into_iter()
        .find(|(l, _)| *l == label)
        .expect("missing retry")
        .1
}

#[test]
fn retry_is_scoped_to_the_missed_origin_and_replays_the_open_draft() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("retry.db");
    seed(db, 5, vec!["A".into(), "B".into(), "A".into()]);
    let history = curriculum::practice_history(db, En, 0).unwrap();
    let next = &history["data"]["groups"][0]["followUp"]["next"];
    assert_eq!(next["ordinal"], 1);
    let original = curriculum::assessment(
        db,
        En,
        Read::Paper {
            id: next["paperId"].as_str().unwrap().into(),
        },
    )
    .unwrap();
    assert_eq!(original["data"]["review"][1]["correct"], false);
    let missed = &original["data"]["items"][1];
    let retry = repeat(db, "重练原题");
    let start = |lang| Write::Row(retry.clone()).commit(db, lang);
    assert!(start(Ja).is_err());
    assert!(stage_list(db, Ja).rows.is_empty());
    let Some(Route::Paper(id)) = start(En).unwrap().1 else {
        panic!()
    };
    let contents = curriculum::assessment(db, En, Read::Paper { id: id.clone() }).unwrap();
    assert_eq!(contents["data"]["items"].as_array().unwrap().len(), 1);
    let selected = &contents["data"]["items"][0];
    assert_eq!(selected["externalId"], missed["externalId"]);
    assert_eq!(selected["versionId"], missed["versionId"]);
    let origin: String = rusqlite::Connection::open(db)
        .unwrap()
        .query_row(
            "SELECT origin_id FROM assessment_paper_items WHERE paper_id=?1 AND ordinal=0",
            [&id],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(next["originId"], origin);
    assessment::read(db, En, &id)
        .unwrap()
        .submission(vec!["B".into()], Assistance::DeclaredSolo, false)
        .unwrap()
        .commit(db, En)
        .unwrap();
    assert_eq!(start(En).unwrap().1, Some(Route::Paper(id.clone())));
    assert_eq!(
        Write::Row(repeat(db, "重练原题")).commit(db, En).unwrap().1,
        Some(Route::Paper(id.clone()))
    );
    assert_eq!(assessment::read(db, En, &id).unwrap().answers, ["B"]);
    submit(db, &id, vec!["A".into()]);
    let list = stage_list(db, En);
    assert!(
        list.rows[0].note.contains("待复测 1"),
        "early retry must not count"
    );
    assert_eq!(assessment::history(db, En).unwrap().rows.len(), 2);
}

#[test]
fn only_spaced_independent_retries_unlock_transfer_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("transfer.db");
    seed(db, 5, vec!["B".into()]);
    let g = || curriculum::assessment(db, En, Read::Stages).unwrap()["data"]["groups"][0].clone();
    let first = g();
    let eligible = chrono::DateTime::parse_from_rfc3339(
        first["followUp"]["next"]["eligibleAt"].as_str().unwrap(),
    )
    .unwrap()
    .timestamp_millis();
    let service = lexdistill_runtime::catalog().unwrap();
    let write = |req, ms| {
        service
            .assessment_write(db, lexdistill_runtime::OWNER, En, req, ms)
            .unwrap()
    };
    let retry = |state: &serde_json::Value, ms, assistance: &str| {
        let data = write(
            Change::Retry {
                input: state["retry"].clone(),
            },
            ms,
        );
        let id = data["paper"]["id"].as_str().unwrap().to_owned();
        let input =
            json!({"revision":data["paper"]["revision"],"answers":["A"],"assistance":assistance});
        write(Change::Submit { id, input }, ms + 1000);
    };
    retry(&first, eligible, "assisted");
    let assisted = g();
    assert_eq!(assisted["followUp"]["tested"], 0);
    assert_ne!(assisted["retry"]["requestId"], first["retry"]["requestId"]);
    retry(&assisted, eligible + 86_400_999, "declared-solo");
    let early = g();
    assert_eq!(early["followUp"]["corrected"], 0);
    retry(&early, eligible + 172_801_999, "declared-solo");
    let corrected = g();
    assert_eq!(corrected["followUp"]["corrected"], 1);
    assert_eq!(corrected["conditions"]["soloNew"]["total"], 1);
    assert!(corrected.get("retry").is_none());
    let list = suggestions::evidence::Page::Stages.load(db, En).unwrap();
    let row = &list.rows[0];
    assert!(row.note.contains("改对 1") && row.note.contains("还需 3 篇新材料"));
    assert!(
        row.actions
            .iter()
            .any(|(label, _)| *label == "查看重做依据")
    );
    assert!(!row.actions.iter().any(|(label, _)| *label == "重练原题"));
}

#[test]
fn focus_requires_independent_work_in_the_primary_profile() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("focus.db");
    profile::load(db, Some(En)).unwrap();
    let id = Open {
        lang: En,
        mode: Mode::Check,
        origins: vec![],
        request: "assisted".into(),
    }
    .execute(db, En)
    .unwrap();
    assessment::read(db, En, &id)
        .unwrap()
        .submission(vec!["A".into(); 3], Assistance::Assisted, true)
        .unwrap()
        .commit(db, En)
        .unwrap();
    let focus = |list: &workspace::List| {
        list.rows
            .iter()
            .flat_map(|r| r.actions.iter())
            .find_map(|(_, action)| {
                if let Action::Open(route @ Route::Focus(_)) = action {
                    Some(route.clone())
                } else {
                    None
                }
            })
    };
    let assisted = stage_list(db, En);
    assert!(!assisted.rows.is_empty());
    assert!(focus(&assisted).is_none());
    seed(db, 2, vec!["B".into()]);
    let route = focus(&stage_list(db, En)).unwrap();
    let workspace::Content::Consent(p) = workspace::load(db, En, &route, 0, None).unwrap().content
    else {
        panic!()
    };
    let summary = suggestions::evidence::focus::summary(p.payload()).unwrap();
    assert!(summary.emphasis.contains("答对 0 / 1"));
    assert!(summary.scores.iter().any(|s| s.contains("暂无记录")));
    let mut receipt = json!({"requestId":"ready","versionIds":["a".repeat(64)],
        "guidance":{"basis":"recent","method":"定位题干关键词","next":"换一段文章"}});
    let message = assessment::materials::message(receipt.clone(), "ready", &p).unwrap();
    assert!(message.contains("定位题干关键词") && message.contains("换一段文章"));
    receipt["guidance"]["basis"] = json!("transfer");
    assert!(assessment::materials::message(receipt, "ready", &p).is_err());
    let goals = profile::load(db, Some(Ja)).unwrap().profile.goals;
    profile::Settings::open(db, &goals)
        .unwrap()
        .save(db, Ja, "学员", [12, 6, 4])
        .unwrap();
    let secondary = stage_list(db, En);
    assert!(secondary.description.contains("主语种"));
    assert!(focus(&secondary).is_none());
    assert!(
        secondary
            .rows
            .iter()
            .flat_map(|r| r.actions.iter())
            .any(|(label, _)| *label == "重练原题")
    );
    assert!(workspace::load(db, En, &route, 0, None).is_err());
}

#[test]
fn attempt_summary_includes_non_assessment_sources_without_inventing_a_stage() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("all.db");
    profile::load(db, Some(En)).unwrap();
    add_quiz(db);
    crate::exercise::question(db, En, "native-fill-1")
        .unwrap()
        .submit(db, En, "quiz-once", "water")
        .unwrap();
    use suggestions::evidence::Page;
    assert!(Page::Stages.load(db, En).unwrap().rows.is_empty());
    let totals = Page::Totals.load(db, En).unwrap();
    assert!(totals.rows[0].title.contains("普通练习"));
    assert!(totals.rows[0].detail.contains("1 / 1"));
    let list = Page::Records(0).load(db, En).unwrap();
    assert!(list.rows[0].actions.is_empty());
    assert!(Page::Records(0).load(db, Ko).unwrap().rows.is_empty());
}

#[test]
fn retry_rejects_a_withdrawn_suggestion_and_excluded_answers_vanish() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("withdraw.db");
    seed(db, 3, vec!["B".into()]);
    let retry = repeat(db, "重练原题");
    let Action::Open(Route::Paper(id)) = &assessment::history(db, En).unwrap().rows[0].actions[0].1
    else {
        panic!()
    };
    assessment::read(db, En, id)
        .unwrap()
        .evidence(0, "exclude")
        .unwrap()
        .commit(db, En)
        .unwrap();
    assert!(Write::Row(retry).commit(db, En).is_err());
    assert!(stage_list(db, En).rows.is_empty());
    assert_eq!(assessment::history(db, En).unwrap().rows.len(), 1);
}

#[test]
fn bundled_retry_freezes_the_entire_original_check_and_keeps_assistance_separate() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("check.db");
    profile::load(db, Some(En)).unwrap();
    let open = Open {
        lang: En,
        mode: Mode::Check,
        origins: vec![],
        request: "first".into(),
    };
    let id = open.execute(db, En).unwrap();
    submit(db, &id, vec!["A".into(); 3]);
    let source = assessment::read(db, En, &id).unwrap();
    let retry = repeat(db, "重做原卷");
    let Some(Route::Paper(second)) = Write::Row(retry.clone()).commit(db, En).unwrap().1 else {
        panic!()
    };
    assert_ne!(second, id);
    let paper = assessment::read(db, En, &second).unwrap();
    assert!(paper.mode == Mode::Check && paper.review.is_none());
    assert!(
        paper
            .items
            .iter()
            .map(|i| &i.version_id)
            .eq(source.items.iter().map(|i| &i.version_id))
    );
    assert_eq!(
        Write::Row(retry).commit(db, En).unwrap().1,
        Some(Route::Paper(second))
    );
    paper
        .submission(vec!["C".into(); 3], Assistance::Assisted, true)
        .unwrap()
        .commit(db, En)
        .unwrap();
    let list = stage_list(db, En);
    assert!(list.rows[0].detail.contains("使用帮助"));
    assert!(list.rows[0].note.contains("跨日独立重做 0"));
}

#[test]
fn confirmation_freezes_sources_and_replay_returns_only_that_paper() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("practice.db");
    seed(db, 7, vec!["B".into()]);
    let daily = || suggestions::suggestions(db, En).unwrap().rows.remove(0);
    let today = daily();
    let next = suggestions::next(db, En).unwrap().rows.remove(0);
    assert_eq!(today.note.matches("Numbers").count(), 3);
    assert_eq!(today.note, next.note);
    let start = |lang| Write::Row(today.actions[0].1.clone()).commit(db, lang);
    assert!(start(Ko).is_err());
    assert_eq!(assessment::history(db, En).unwrap().rows.len(), 1);
    let Some(Route::Paper(id)) = start(En).unwrap().1 else {
        panic!()
    };
    assert_eq!(start(En).unwrap().1, Some(Route::Paper(id.clone())));
    let before = curriculum::assessment(db, En, Read::Paper { id: id.clone() }).unwrap();
    for q in before["data"]["items"].as_array().unwrap() {
        assert!(today.note.contains(q["externalId"].as_str().unwrap()));
    }
    assert!(
        Write::Row(next.actions[0].1.clone())
            .commit(db, En)
            .is_err()
    );
    assert!(matches!(&daily().actions[0].1,Action::Open(Route::Paper(p)) if p==&id));
    submit(db, &id, vec!["A".into(), "B".into(), "A".into()]);
    let done = daily();
    assert!(done.detail.contains("2 / 3"), "{}", done.detail);
    assert!(matches!(&done.actions[0].1,Action::Open(Route::Paper(p)) if p==&id));
    assert_eq!(assessment::history(db, En).unwrap().rows.len(), 2);
    assert_eq!(start(En).unwrap().1, Some(Route::Paper(id)));
}

#[test]
fn short_waiting_and_secondary_languages_do_not_open_or_invent_daily_work() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("short.db");
    seed(db, 3, vec!["A".into()]);
    let short = suggestions::next(db, En).unwrap().rows.remove(0);
    assert!(short.note.contains("2 / 3"));
    assert!(matches!(
        short.actions[0].1,
        Action::Open(Route::QuestionImport)
    ));
    profile::load(db, Some(Ja)).unwrap();
    let alt = suggestions::suggestions(db, Ja).unwrap();
    assert_eq!(alt.rows.len(), 4);
    assert_eq!(alt.rows[2].title, "分项进度");
    assert_eq!(alt.rows[3].title, "作答依据");
    assert!(alt.rows[0].detail.contains("主语种") && alt.rows[0].actions.is_empty());
    assert!(suggestions::next(db, Ja).unwrap().rows.is_empty());
    assert!(suggestions::report(db, Ja).is_err());
    let db = &dir.path().join("waiting.db");
    seed(db, 7, vec!["A".into(); 3]);
    let waiting = suggestions::next(db, En).unwrap().rows.remove(0);
    assert!(waiting.note.contains("UTC"), "{}", waiting.note);
    assert!(waiting.actions.is_empty());
    assert_eq!(assessment::history(db, En).unwrap().rows.len(), 1);
}

#[test]
fn reading_report_distinguishes_unknown_from_zero_and_resumes_the_open_check() {
    let dir = tempfile::tempdir().unwrap();
    let db = &dir.path().join("reading.db");
    profile::load(db, Some(En)).unwrap();
    let report = || suggestions::report(db, En).unwrap();
    let first = report();
    assert!(first.rows[1].detail.contains("暂无记录"));
    let empty = first
        .rows
        .iter()
        .map(|r| format!("{} {}", r.detail, r.note))
        .collect::<String>();
    assert_eq!(
        empty.matches("暂无记录").count(),
        1,
        "repeat empty cells obscure how to start"
    );
    let start = |lang| Write::Row(first.rows[0].actions[0].1.clone()).commit(db, lang);
    assert!(start(Ja).is_err());
    assert!(assessment::history(db, En).unwrap().rows.is_empty());
    let Some(Route::Paper(id)) = start(En).unwrap().1 else {
        panic!()
    };
    assert!(matches!(&report().rows[0].actions[0].1,Action::Open(Route::Paper(p)) if p==&id));
    assert_eq!(start(En).unwrap().1, Some(Route::Paper(id.clone())));
    submit(db, &id, vec!["A".into(); 3]);
    let done = report();
    assert!(done.rows[1].detail.contains("/ 3"));
    assert!(done.rows[1].note.contains("可信区间"));
    assert!(done.rows[0].actions.is_empty());
    assert!(done.rows[0].detail.contains("UTC") || done.rows[0].detail.contains("不足"));
}
