use super::*;
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::evidence::{AssessmentRead, AssessmentWrite};
use serde_json::json;

pub(super) fn seed(db: &std::path::Path) {
    let file = json!({"format":"csv","label":"课堂练习","rights":"original","url":null,
      "text":"id,language,type,skillId,prompt,answer,explanation,A,B\nq1,en,choice,en.vocab,Which one means 水?,A,Water 表示水。,Water,Milk\nq2,en,fill,en.vocab,I drink ___.,water,water 是水。,,"});
    let preview = curriculum::assessment(
        db,
        Language::En,
        AssessmentRead::ImportPreview { file: file.clone() },
    )
    .unwrap();
    assert_eq!(preview["data"]["invalid"], 0, "{preview}");
    let token = preview["data"]["token"].as_str().unwrap().to_owned();
    let r = curriculum::assessment_write(db, Language::En, AssessmentWrite::Import { file, token })
        .unwrap();
    assert_eq!(r["data"]["created"], 2);
}

#[gpui_kit::test]
fn unlevelled_questions_can_be_selected_without_opening_a_paper(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open_at(cx, dir.path(), 1260., 1160.);
    let db = dir.path().join("lexdistill.db");
    seed(&db);
    click(cx, window, ("nav", Panel::Assessments as usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        let app = view.read(cx);
        assert_eq!(app.route, Route::Main(Panel::Assessments));
        assert!(app.error.is_none(), "{:?}", app.error);
        assert!(
            w.try_find(("row", 0usize)).is_some(),
            "no question selection"
        );
    })
    .unwrap();
    assert_eq!(
        curriculum::assessment(&db, Language::En, AssessmentRead::Papers).unwrap()["data"],
        json!([])
    );
}

#[gpui_kit::test]
fn practice_catalog_is_read_only_until_start(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open_at(cx, dir.path(), 1260., 1160.);
    let db = dir.path().join("lexdistill.db");
    click(cx, window, ("nav", Panel::Plans as usize));
    assert_eq!(
        json!(curriculum::practice_runs(&db, Language::En).unwrap())["data"],
        json!([])
    );
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert_eq!(view.read(cx).route, Route::Main(Panel::Plans));
        assert!(view.read(cx).error.is_none());
        assert!(
            w.try_find("practice-quick").is_some(),
            "no local practice action"
        );
    })
    .unwrap();
}

fn route(cx: &mut TestAppContext, view: &Entity<StudyApp>) -> Route {
    cx.update(|cx| {
        let app = view.read(cx);
        assert!(app.error.is_none(), "{:?} on {:?}", app.error, app.route);
        app.route.clone()
    })
}

#[gpui_kit::test]
fn practice_can_be_resumed_graded_and_completed_once(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (window, view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Plans as usize));
    click(cx, window, "practice-quick");
    let Route::Run(id) = route(cx, &view) else {
        panic!("expected new run")
    };
    click(cx, window, ("row", 0usize));
    assert_eq!(route(cx, &view), Route::Run(id.clone()));
    let data = json!(curriculum::practice_run_items(&db, Language::En, id.clone()).unwrap());
    let items = data["data"]["items"].as_array().unwrap();
    assert!(!items.is_empty() && items.len() <= 3, "{data}");
    assert!(curriculum::finalize_practice_run(&db, Language::En, id.clone()).is_err());
    click(cx, window, ("nav", Panel::Plans as usize));
    click(cx, window, ("row", 1usize));
    for (i, entry) in items.iter().enumerate() {
        click(cx, window, ("row", i));
        assert_eq!(
            route(cx, &view),
            Route::RunItem(id.clone(), entry["itemId"].as_str().unwrap().into())
        );
        let expected = entry["question"]["correctAnswer"].as_str().unwrap();
        if i == 0 {
            let options = entry["question"]["options"].as_array().unwrap();
            let correct = options.iter().position(|o| o == expected).unwrap();
            click(
                cx,
                window,
                ("exercise-choice", (correct + 1) % options.len()),
            );
            click(cx, window, ("exercise-choice", correct));
            assert!(matches!(route(cx, &view), Route::RunItem(..)));
        } else {
            cx.simulate_input(window, expected);
            cx.run_until_parked();
        }
        click(cx, window, "submit-form");
        assert_eq!(route(cx, &view), Route::Run(id.clone()));
    }
    click(cx, window, ("row", 0usize));
    assert_eq!(route(cx, &view), Route::Run(id.clone()));
    let saved = json!(curriculum::practice_run(&db, Language::En, id.clone()).unwrap());
    assert_eq!(saved["data"]["run"]["status"], "COMPLETED");
    assert!(
        saved["data"]["attempts"]
            .as_array()
            .unwrap()
            .iter()
            .all(|a| a["gradingResult"]["isCorrect"] == true)
    );
    assert!(curriculum::practice_run(&db, Language::Ja, id.clone()).is_err());
    curriculum::finalize_practice_run(&db, Language::En, id).unwrap();
    let db = rusqlite::Connection::open(db).unwrap();
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM quiz_attempts", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, items.len() as i64);
}

#[gpui_kit::test]
fn draft_resumes_and_review_only_appears_after_submit(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (window, view) = open_at(cx, dir.path(), 1260., 1160.);
    seed(&db);
    click(cx, window, ("nav", Panel::Assessments as usize));
    for i in 0..2 {
        click(cx, window, ("row", i as usize));
    }
    click(cx, window, "make-exam");
    let Route::Paper(id) = route(cx, &view) else {
        panic!("exam missing")
    };
    let paper = crate::assessment::read(&db, Language::En, &id).unwrap();
    assert!(paper.review.is_none() && paper.score.is_none());
    assert!(crate::assessment::read(&db, Language::Ko, &id).is_err());
    let choice = paper
        .items
        .iter()
        .position(|q| q.options.is_some())
        .unwrap();
    let fill = 1 - choice;
    click(cx, window, ("paper-page", choice));
    click(cx, window, ("paper-choice", 0usize));
    click(cx, window, ("paper-assistance", 2usize));
    click(cx, window, "paper-save");
    assert_eq!(route(cx, &view), Route::Paper(id.clone()));
    let saved = crate::assessment::read(&db, Language::En, &id).unwrap();
    assert_eq!(saved.answers[choice], "A");
    assert!(saved.review.is_none());
    assert!(
        saved
            .submission(saved.answers.clone(), saved.assistance, true)
            .is_err()
    );
    let stale = paper
        .submission(vec!["".into(), "".into()], paper.assistance, false)
        .unwrap();
    assert!(stale.commit(&db, Language::En).is_err());
    click(cx, window, ("nav", Panel::Assessments as usize));
    click(cx, window, "paper-history");
    click(cx, window, ("row", 0usize));
    assert_eq!(route(cx, &view), Route::Paper(id.clone()));
    assert_eq!(cx.update(|cx| view.read(cx).answers.clone()), saved.answers);
    click(cx, window, ("paper-page", fill));
    click(cx, window, "paper-fill");
    cx.simulate_input(window, "water");
    cx.run_until_parked();
    click(cx, window, "paper-submit");
    assert_eq!(route(cx, &view), Route::Paper(id.clone()));
    let reviewed = crate::assessment::read(&db, Language::En, &id).unwrap();
    assert!(
        reviewed
            .review
            .as_ref()
            .is_some_and(|r| r.iter().all(|v| v.correct))
    );
    assert_eq!(reviewed.score.as_ref().unwrap().earned, 2);
    assert!(
        reviewed
            .submission(reviewed.answers.clone(), reviewed.assistance, true)
            .is_err()
    );
    assert_eq!(
        curriculum::assessment(&db, Language::En, AssessmentRead::Papers).unwrap()["data"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[gpui_kit::test]
fn importing_requires_preview_and_picks_survive_paging_only_in_one_language(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let file = dir.path().join("Quiz.JSON");
    let rows:Vec<_> = (1..=17).map(|i|json!({"id":format!("sample-{i}"),"language":"en","skillId":"en.vocab","type":"fill","prompt":format!("Question {i} is ___."),"answers":["ready"],"explanation":"已准备好。","level":null,"passage":null})).collect();
    std::fs::write(&file, json!(rows).to_string()).unwrap();
    let (window, view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Assessments as usize));
    click(cx, window, "question-import");
    for selection in [None, Some(vec![file])] {
        assert_eq!(route(cx, &view), Route::QuestionImport);
        click(cx, window, ("row", 0usize));
        assert!(cx.did_prompt_for_paths());
        cx.simulate_path_prompt_response(|_| selection);
        cx.run_until_parked();
        assert!(
            crate::assessment::library(&db, Language::En)
                .unwrap()
                .rows
                .is_empty()
        );
    }
    assert!(matches!(route(cx, &view), Route::QuestionPreview(..)));
    click(cx, window, ("row", 0usize));
    assert_eq!(route(cx, &view), Route::Main(Panel::Assessments));
    assert_eq!(
        crate::assessment::library(&db, Language::En)
            .unwrap()
            .rows
            .len(),
        17
    );
    click(cx, window, ("row", 0usize));
    click(cx, window, "next-page");
    click(cx, window, ("row", 16usize));
    assert_eq!(cx.update(|cx| view.read(cx).sheet.selected.len()), 2);
    click(cx, window, "make-practice");
    let Route::Paper(id) = route(cx, &view) else {
        panic!()
    };
    assert_eq!(
        crate::assessment::read(&db, Language::En, &id)
            .unwrap()
            .items
            .len(),
        2
    );
    click(cx, window, ("nav", Panel::Assessments as usize));
    click(cx, window, ("row", 0usize));
    click(cx, window, ("language", 1usize));
    assert!(cx.update(|cx| view.read(cx).sheet.selected.is_empty()));
    assert!(
        crate::assessment::library(&db, Language::Ja)
            .unwrap()
            .rows
            .is_empty()
    );
}

#[gpui_kit::test]
fn reading_check_reopens_a_saved_answer(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Assessments as usize));
    click(cx, window, "reading-check");
    let paper = route(cx, &view);
    assert!(matches!(paper, Route::Paper(_)));
    click(cx, window, ("paper-choice", 0usize));
    click(cx, window, "paper-save");
    click(cx, window, ("nav", Panel::Assessments as usize));
    click(cx, window, "reading-check");
    assert_eq!(route(cx, &view), paper);
    assert_eq!(cx.update(|cx| view.read(cx).answers[0].clone()), "A");
}
