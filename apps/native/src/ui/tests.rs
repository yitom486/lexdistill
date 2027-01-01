use super::{StudyApp, theme};
use crate::{
    preferences::Preferences,
    workspace::{Content, Panel, Route},
};
use gpui_kit::{
    AnyWindowHandle, AppContext, Entity, ScrollDelta, TestAppContext, base::Root, point, px, size,
    test::TestWindowExt,
};
use lexdistill_storage::desktop::cards::Language;

pub(super) fn open(
    cx: &mut TestAppContext,
    dir: &std::path::Path,
) -> (AnyWindowHandle, Entity<StudyApp>) {
    open_at(cx, dir, 1160., 780.)
}

fn open_at(
    cx: &mut TestAppContext,
    dir: &std::path::Path,
    width: f32,
    height: f32,
) -> (AnyWindowHandle, Entity<StudyApp>) {
    let prefs = Preferences::load(dir).unwrap();
    cx.update(|cx| {
        gpui_kit::init(cx);
        theme::apply(prefs, cx);
    });
    let mut view = None;
    let handle = cx.open_window(size(px(width), px(height)), |w, cx| {
        let app = cx.new(|cx| {
            StudyApp::new(
                dir.to_path_buf(),
                prefs,
                super::Startup::load(dir, prefs.lang),
                w,
                cx,
            )
        });
        view = Some(app.clone());
        Root::new(app, w, cx)
    });
    cx.run_until_parked();
    (handle.into(), view.unwrap())
}

pub(super) fn click(
    cx: &mut TestAppContext,
    handle: AnyWindowHandle,
    id: impl Into<gpui_kit::ElementId>,
) {
    cx.update_window(handle, |_, w, cx| {
        w.render_frame(cx);
        w.click(id, cx);
    })
    .unwrap();
    cx.run_until_parked();
}

pub(super) fn find_tool(cx: &mut TestAppContext, window: AnyWindowHandle, panel: Panel) {
    click(cx, window, "all-tools");
    cx.simulate_input(window, panel.title());
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
}

#[gpui_kit::test]
fn review_requires_reveal_and_track_changes_reset_the_face(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    cx.simulate_keystrokes(window, "3");
    cx.run_until_parked();
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(
            v.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            0
        );
    });
    click(cx, window, "flip");
    assert!(cx.update(|cx| view.read(cx).flipped));
    click(cx, window, ("language", 1usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert!(!v.flipped);
        assert_eq!(v.prefs.lang, Language::Ja);
    });
    cx.simulate_keystrokes(window, "space");
    cx.run_until_parked();
    assert!(cx.update(|cx| view.read(cx).flipped));
    click(cx, window, ("grade", 2usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert!(v.error.is_none());
        assert!(!v.flipped);
        assert_eq!(
            v.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            1
        );
    });
    click(cx, window, ("language", 0usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(
            v.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            0
        );
    });
}

mod appearance;
mod core_pack;
mod dictionary;
mod learning;
mod letter_study;
mod publishing;
mod transfers;

#[gpui_kit::test]
fn enter_search_refresh_and_track_isolation(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Dictionary);
    cx.simulate_input(window, "water");
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(v.route, Route::Search("water".into()));
        assert!(matches!(v.content(),Some(Content::List(l)) if !l.rows.is_empty()));
    });
    click(cx, window, "reload");
    find_tool(cx, window, Panel::Lookups);
    cx.update(|cx| {
        let Some(Content::List(list)) = view.read(cx).content() else {
            panic!()
        };
        assert_eq!(list.rows.len(), 1);
        assert_eq!(list.rows[0].title, "water");
    });
    click(cx, window, ("language", 1usize));
    cx.update(|cx| {
        assert!(matches!(view.read(cx).content(),Some(Content::List(l)) if l.rows.is_empty()));
    });
}

#[gpui_kit::test]
fn reading_answers_stay_in_the_active_passage(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Reading);
    click(cx, window, ("row", 0usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        // Longer texts push the first option below the viewport.
        let y = w.find("choice-0-0").bounds().center().y;
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(350.) - y)),
            cx,
        );
    })
    .unwrap();
    click(cx, window, "choice-0-0");
    cx.update(|cx| {
        let v = view.read(cx);
        assert!(matches!(v.content(), Some(Content::Passage(_))));
        assert!(!v.answers[0].is_empty());
    });
    cx.update_window(window, |_, w, cx| {
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(10000.))),
            cx,
        );
    })
    .unwrap();
    click(cx, window, "back");
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(v.route, Route::Main(Panel::Reading));
        assert!(v.answers.is_empty());
    });
}

#[gpui_kit::test]
fn wrong_answer_can_be_retried_from_the_notebook(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::tests::add_quiz(&dir.path().join("lexdistill.db"));
    find_tool(cx, window, Panel::Questions);
    let row = cx.update(|cx| {
        let Some(Content::List(list)) = view.read(cx).content() else {
            panic!()
        };
        list.rows
            .iter()
            .position(|r| r.title == "填写缺少的单词")
            .unwrap()
    });
    click(cx, window, ("row", row));
    cx.simulate_input(window, "juice");
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(v.route, Route::Main(Panel::Questions));
        assert!(v.notice.as_deref().unwrap().contains("water"));
    });
    find_tool(cx, window, Panel::Mistakes);
    click(cx, window, ("row", 0usize));
    cx.simulate_input(window, "water");
    click(cx, window, "submit-form");
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(v.route, Route::Main(Panel::Mistakes));
        assert!(v.notice.as_deref().unwrap().contains("回答正确"));
    });
}

#[gpui_kit::test]
fn kana_chart_needs_an_explicit_self_assessment(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    find_tool(cx, window, Panel::Lessons);
    click(cx, window, ("row", 0usize));
    click(cx, window, ("row", 0usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert!(matches!(v.route, Route::Letter(_)));
        assert_eq!(
            v.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            0
        );
    });
    click(cx, window, ("row", 0usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert_eq!(v.route, Route::Alphabet);
        assert_eq!(
            v.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            1
        );
    });
}

#[gpui_kit::test]
fn damaged_saved_history_reports_the_error_and_does_not_replace_it(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("tutor-en.json");
    std::fs::write(&file, "invalid saved record").unwrap();
    let (window, _view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, "saved");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("tutor-error").is_some());
        assert!(w.try_find("close-saved").is_none());
    })
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(file).unwrap(),
        "invalid saved record"
    );
}

#[gpui_kit::test]
fn tutor_visibility_does_not_reset_or_share_a_saved_session(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let first = cx.update(|cx| view.read(cx).tutors.selected().unwrap().entity_id());
    // Opening the saved handle with no turns reads local metadata only.
    click(cx, window, "saved");
    let has_saved = |cx: &mut TestAppContext| {
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            w.try_find("close-saved").is_some()
        })
        .unwrap()
    };
    assert!(has_saved(cx));
    click(cx, window, "toggle-tutor");
    assert!(!has_saved(cx));
    click(cx, window, "toggle-tutor");
    assert!(has_saved(cx));
    click(cx, window, ("language", 1usize));
    assert!(!has_saved(cx));
    click(cx, window, ("language", 0usize));
    assert!(has_saved(cx));
    assert_eq!(
        cx.update(|cx| view.read(cx).tutors.selected().unwrap().entity_id()),
        first
    );
    click(cx, window, "close-saved");
    assert!(!has_saved(cx));
    assert!(!dir.path().join("tutor-en.json").exists());
}

mod sessions;

mod authoring;
mod guidance;
mod materials;

#[gpui_kit::test]
fn drag_both_workspace_edges_and_restore_widths(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open_at(cx, dir.path(), 1400., 800.);
    click(cx, window, "toggle-sidebar");
    click(cx, window, "toggle-tutor");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        w.drag(point(px(200.), px(330.)), point(px(260.), px(330.)), cx);
        w.render_frame(cx);
        assert!(view.read(cx).rail_width() > px(245.));
        w.drag(point(px(1072.), px(330.)), point(px(980.), px(330.)), cx);
        w.render_frame(cx);
        let stored = serde_json::to_value(Preferences::load(dir.path()).unwrap()).unwrap();
        assert_eq!(stored["nav_width"], 260);
        assert_eq!(stored["tutor_width"], 420);
        w.double_click("nav-edge", cx);
        w.double_click("tutor-edge", cx);
        let restored = serde_json::to_value(Preferences::load(dir.path()).unwrap()).unwrap();
        assert_eq!(restored["nav_width"], 202);
        assert_eq!(restored["tutor_width"], 330);
        assert!(view.read(cx).tutors.open());
    })
    .unwrap();
}

mod resume_workspace;
mod study_memory;
mod word_detail;
