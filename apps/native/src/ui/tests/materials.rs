use super::*;
use rusqlite::Connection;

fn requests(path: &std::path::Path) -> i64 {
    Connection::open(path)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM assessment_model_requests", [], |r| {
            r.get(0)
        })
        .unwrap()
}

#[gpui_kit::test]
fn material_preview_requires_explicit_consent(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, _v) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, w, ("nav", Panel::Assessments as usize));
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("materials").is_some(),
            "missing material archive"
        );
    })
    .unwrap();
    click(cx, w, "materials");
    click(cx, w, "material-new");
    for (field, text) in [
        ("material-label", "Class"),
        ("material-category", "Reading"),
        ("material-body", "Sam runs a small cafe near the station."),
    ] {
        click(cx, w, field);
        cx.simulate_input(w, text);
        cx.run_until_parked();
    }
    click(cx, w, ("rights", 0usize));
    click(cx, w, "material-save");
    click(cx, w, ("row", 0usize));
    click(cx, w, "material-preview");
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("send-questions").is_some(), "no consent step");
    })
    .unwrap();
    assert_eq!(requests(&db), 0);
    click(cx, w, "back");
    click(cx, w, "material-preview");
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("send-questions").is_some(),
            "returning lost the draft"
        );
    })
    .unwrap();
    click(cx, w, ("language", 1usize));
    assert_eq!(requests(&db), 0);
}

#[gpui_kit::test]
fn blind_review_opens_without_sending_or_grading(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, _v) = open_at(cx, dir.path(), 1260., 1160.);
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
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("blind-check").is_some(),
            "missing independent blind review"
        );
    })
    .unwrap();
    click(cx, w, "blind-check");
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("send-questions").is_some());
    })
    .unwrap();
    click(cx, w, "back");
    assert_eq!(requests(&db), 0);
    assert_eq!(items().len(), 2);
}
