use super::*;
use gpui_kit::Entity;
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::evidence::AssessmentRead;
use serde_json::json;

#[gpui_kit::test]
fn plan_editor_is_available_without_creating_a_template(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, _view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Plans as usize));
    let db = dir.path().join("lexdistill.db");
    assert_eq!(
        json!(curriculum::practice_templates(&db, Language::En).unwrap())["data"],
        json!([])
    );
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("template-new").is_some(),
            "missing new template action"
        );
        assert!(
            w.try_find("templates").is_some(),
            "missing template management"
        );
    })
    .unwrap();
}

#[gpui_kit::test]
fn syllabus_and_review_are_read_only_entry_points(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, _view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Assessments as usize));
    let db = dir.path().join("lexdistill.db");
    assert_eq!(
        curriculum::assessment(&db, Language::En, AssessmentRead::Papers).unwrap()["data"],
        json!([])
    );
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("syllabus").is_some(),
            "missing syllabus preview action"
        );
        assert!(
            w.try_find("pending").is_some(),
            "missing bank review action"
        );
    })
    .unwrap();
}

fn route(cx: &mut TestAppContext, v: &Entity<StudyApp>) -> Route {
    cx.update(|cx| {
        let app = v.read(cx);
        assert!(app.error.is_none(), "{:?} on {:?}", app.error, app.route);
        app.route.clone()
    })
}

#[gpui_kit::test]
fn weekly_template_can_be_edited_copied_and_removed_without_changing_runs(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    let templates =
        || json!(curriculum::practice_templates(&db, Language::En).unwrap())["data"].clone();
    click(cx, w, ("nav", Panel::Plans as usize));
    click(cx, w, "template-new");
    click(cx, w, "template-name");
    cx.simulate_input(w, "Weekend");
    cx.run_until_parked();
    click(cx, w, "weekly");
    click(cx, w, "template-save");
    assert!(cx.update(|cx| v.read(cx).error.as_deref().unwrap().contains("至少")));
    assert_eq!(templates(), json!([]));
    click(cx, w, ("weekday", 0usize));
    click(cx, w, ("more", 0usize));
    click(cx, w, ("add-block", 3usize));
    click(cx, w, ("earlier", 1usize));
    click(cx, w, "template-save");
    assert_eq!(route(cx, &v), Route::Templates);
    let first = templates();
    assert_eq!(first[0]["name"], "Weekend");
    assert_eq!(first[0]["schedule"]["weekdays"], json!([0]));
    assert_eq!(first[0]["blocks"][0]["kind"], "READING");
    assert_eq!(first[0]["blocks"][1]["count"], 4);
    let due = |date| crate::plan::templates::scheduled(&db, Language::En, date).unwrap();
    assert_eq!(due("2027-01-03").len(), 1);
    assert!(due("2027-01-04").is_empty());
    click(cx, w, ("nav", Panel::Plans as usize));
    click(cx, w, ("row", 1usize));
    let Route::Run(id) = route(cx, &v) else {
        panic!()
    };
    click(cx, w, ("nav", Panel::Plans as usize));
    click(cx, w, "templates");
    click(cx, w, ("row", 0usize));
    click(cx, w, ("remove", 0usize));
    click(cx, w, "daily");
    click(cx, w, "template-save");
    assert_eq!(route(cx, &v), Route::Templates);
    let updated = templates();
    assert_eq!(updated[0]["blocks"][0], first[0]["blocks"][1]);
    assert_eq!(updated[0]["revision"], 2);
    assert_eq!(due("2027-01-04").len(), 1);
    click(cx, w, ("row", 1usize));
    assert!(due("2027-01-04").is_empty());
    click(cx, w, ("row", 2usize));
    assert_eq!(templates().as_array().unwrap().len(), 2);
    assert!(
        templates()
            .as_array()
            .unwrap()
            .iter()
            .all(|v| v["enabled"] == false)
    );
    click(cx, w, ("row", 7usize));
    assert_eq!(templates().as_array().unwrap().len(), 2);
    click(cx, w, ("row", 1usize));
    assert_eq!(route(cx, &v), Route::Templates);
    assert_eq!(templates().as_array().unwrap().len(), 1);
    assert_eq!(
        json!(curriculum::practice_run(&db, Language::En, id).unwrap())["data"]["run"]["blocks"],
        first[0]["blocks"]
    );
}

#[gpui_kit::test]
fn syllabus_preview_is_reversible_and_disputes_keep_original_scores(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    super::sessions::seed(&db);
    let papers = || {
        curriculum::assessment(&db, Language::En, AssessmentRead::Papers).unwrap()["data"].clone()
    };
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "pending");
    assert_eq!(route(cx, &v), Route::Pending);
    click(cx, w, "back");
    click(cx, w, "syllabus");
    click(cx, w, ("preset", 1usize));
    click(cx, w, "preview-syllabus");
    let Route::Coverage(spec) = route(cx, &v) else {
        panic!()
    };
    assert_eq!(spec.rows.len(), 2);
    assert_eq!(papers(), json!([]));
    click(cx, w, "back");
    click(cx, w, "preview-syllabus");
    assert_eq!(route(cx, &v), Route::Coverage(spec));
    click(cx, w, ("row", 3usize));
    let Route::Paper(id) = route(cx, &v) else {
        panic!()
    };
    assert_eq!(papers()[0]["mode"], "exam");
    let paper = || crate::assessment::read(&db, Language::En, &id).unwrap();
    assert!(paper().evidence(0, "premature").is_err());
    click(cx, w, ("paper-choice", 0usize));
    click(cx, w, "paper-next");
    click(cx, w, "paper-fill");
    cx.simulate_input(w, "water");
    cx.run_until_parked();
    click(cx, w, "paper-submit");
    assert_eq!(route(cx, &v), Route::Paper(id.clone()));
    assert_eq!(paper().score.unwrap().earned, 2);
    click(cx, w, "paper-evidence");
    assert_eq!(route(cx, &v), Route::Paper(id.clone()));
    assert_eq!(paper().items[1].state, "excluded");
    assert_eq!(paper().score.unwrap().earned, 2);
    click(cx, w, "paper-evidence");
    assert_eq!(route(cx, &v), Route::Paper(id.clone()));
    assert_eq!(paper().items[1].state, "approved");
    assert_eq!(papers().as_array().unwrap().len(), 1);
}

#[gpui_kit::test]
fn pending_review_needs_an_explicit_decision(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    crate::tests::authoring::pending_bank(&db);
    let items = || {
        crate::assessment::review::library(&db, Language::En)
            .unwrap()
            .rows
    };
    let index = items()
        .iter()
        .position(|r| r.title.starts_with("Choose"))
        .unwrap();
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "pending");
    click(cx, w, ("row", index));
    let Route::Inspect(id) = route(cx, &v) else {
        panic!()
    };
    assert_eq!(items().len(), 2);
    let last = crate::assessment::review::inspect(&db, Language::En, &id)
        .unwrap()
        .rows
        .len()
        - 1;
    click(cx, w, ("row", last));
    assert_eq!(route(cx, &v), Route::Pending);
    assert_eq!(items().len(), 1);
    assert_eq!(
        curriculum::assessment(&db, Language::En, AssessmentRead::Papers).unwrap()["data"],
        json!([])
    );
}
