use super::*;
mod adaptive;
mod next;
mod personal;
use crate::ui::{Language, Panel, Route};
use gpui_kit::AnyWindowHandle;

fn seen(cx: &mut TestAppContext, w: AnyWindowHandle, id: &'static str) -> bool {
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        w.try_find(id).is_some()
    })
    .unwrap()
}
fn request(cx: &mut TestAppContext, w: AnyWindowHandle, text: &str) {
    click(cx, w, "home-chat");
    cx.simulate_input(w, text);
    cx.run_until_parked();
    assert!(seen(cx, w, "local-preview"), "no timed local preview");
    click(cx, w, "local-preview");
}
fn seed(path: &std::path::Path) {
    crate::tests::add_quiz(path);
    let q = crate::study::project(
        serde_json::json!({"id":"native-fill-2","type":"FILL_IN_BLANK","category":"词汇",
        "prompt":"填写缺少的单词","content":"Read a ___.","correctAnswer":"book",
        "explanation":"书","testedSkill":"en.vocabulary.basic","difficultyTier":1}),
    )
    .unwrap();
    lexdistill_runtime::curriculum::save_questions(path, Language::En, vec![q]).unwrap();
    for _ in 0..2 {
        crate::exercise::question(path, Language::En, "native-fill-1")
            .unwrap()
            .submit(
                path,
                Language::En,
                &crate::workspace::new_id(),
                "private-error",
            )
            .unwrap();
    }
}
fn submit(cx: &mut TestAppContext, w: AnyWindowHandle, answer: &str) {
    cx.simulate_input(w, answer);
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
}
#[gpui_kit::test]
fn timed_drill_counts_only_saved_answers_and_resumes_at_next_question(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    seed(&path);
    request(cx, w, "帮我针对最近的薄弱词汇练习十分钟");
    assert!(seen(cx, w, "drill-start"));
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Main(Panel::Review));
        assert!(s.schedules[0].is_none());
    });
    click(cx, w, "drill-start");
    let first = cx.update(|cx| v.read(cx).route.clone());
    assert!(matches!(first, Route::Question(_)));
    submit(cx, w, "private-error");
    let second = cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.notice.as_ref().unwrap().contains("未答对"));
        assert!(s.notice.as_ref().unwrap().starts_with("第 1 题"));
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            3
        );
        s.route.clone()
    });
    assert!(matches!(second, Route::Question(_)) && first != second);
    drop(v);
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    assert!(seen(cx, w, "schedule-resume"));
    assert_eq!(cx.update(|cx| v.read(cx).route.clone()), second);
    click(cx, w, "schedule-resume");
    let answer = if second == Route::Question("native-fill-1".into()) {
        "water"
    } else {
        "book"
    };
    submit(cx, w, answer);
    assert!(seen(cx, w, "schedule-recap"));
    click(cx, w, "schedule-recap");
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            4
        );
        assert!(s.schedules[0].is_none());
        let pane = s.tutors.selected().unwrap();
        let p = pane.read(cx);
        let summary = p.editor.as_ref().unwrap().read(cx).value();
        assert!(
            summary.contains("练习答对 1 / 2")
                && !summary.contains("private-error")
                && !summary.contains("native-fill-"),
            "{summary}"
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn timed_drill_does_not_claim_unassessed_skills_or_send_the_request(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    crate::tests::add_quiz(&dir.path().join("lexdistill.db"));
    request(cx, w, "薄弱词汇练习 10 分钟");
    assert!(!seen(cx, w, "drill-start") && !seen(cx, w, "pick-open"));
    click(cx, w, "pick-cancel");
    cx.update(|cx| {
        let s = v.read(cx);
        let pane = s.tutors.selected().unwrap();
        let p = pane.read(cx);
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value(),
            "薄弱词汇练习 10 分钟"
        );
        assert!(p.task.is_none() && p.state.turns.is_empty() && s.schedules[0].is_none());
    });
}

#[gpui_kit::test]
fn timed_drill_pause_and_failed_save_never_advance_or_double_count(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    seed(&path);
    request(cx, w, "题库练习 5 分钟");
    click(cx, w, "pick-next");
    click(cx, w, "drill-start");
    let route = cx.update(|cx| v.read(cx).route.clone());
    cx.simulate_input(w, "water");
    cx.run_until_parked();
    click(cx, w, "schedule-pause");
    click(cx, w, "submit-form");
    let db = rusqlite::Connection::open(&path).unwrap();
    let count = || {
        db.query_row("SELECT count(*) FROM quiz_attempts", [], |row| {
            row.get::<_, u32>(0)
        })
        .unwrap()
    };
    assert_eq!(count(), 2);
    click(cx, w, "schedule-resume");
    db.execute_batch("CREATE TRIGGER fail_save BEFORE INSERT ON quiz_attempts BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    click(cx, w, "submit-form");
    assert_eq!(count(), 2);
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, route);
        assert!(s.error.is_some());
    });
    db.execute_batch("DROP TRIGGER fail_save").unwrap();
    click(cx, w, "submit-form");
    assert_eq!(count(), 3);
    cx.update(|cx| assert_ne!(v.read(cx).route, route));
    click(cx, w, "schedule-end");
    assert!(seen(cx, w, "schedule-recap"));
}

#[gpui_kit::test]
fn timed_drill_recent_filter_excludes_stale_or_other_language_evidence(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (_w, _v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    seed(&path);
    let recent = crate::pick::Kind::parse("帮我练最近的薄弱词汇10分钟").unwrap();
    assert_eq!(recent.choices(&path, Language::En).unwrap().len(), 2);
    assert!(recent.choices(&path, Language::Ja).is_err());
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE skill_metrics SET last_practiced_at='2000-01-01T00:00:00Z' WHERE skill_id='en.vocabulary.basic'",[]).unwrap();
    assert!(recent.choices(&path, Language::En).is_err());
    let weak = crate::pick::Kind::parse("练习薄弱词汇10分钟").unwrap();
    assert_eq!(weak.choices(&path, Language::En).unwrap().len(), 2);
    db.execute(
        "UPDATE skill_metrics SET dimension='GRAMMAR' WHERE skill_id='en.vocabulary.basic'",
        [],
    )
    .unwrap();
    assert!(weak.choices(&path, Language::En).is_err());
}
#[gpui_kit::test]
fn timed_drill_empty_bank_offers_unsent_lesson(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    click(cx, w, ("pick-starter", 3usize));
    assert!(!seen(cx, w, "drill-start"));
    click(cx, w, "drill-lesson");
    cx.update(|cx| {
        let s = v.read(cx);
        let pane = s.tutors.selected().unwrap();
        let p = pane.read(cx);
        assert!(
            p.mode == super::super::Mode::Lesson && p.state.turns.is_empty() && p.task.is_none()
        );
        assert!(
            !p.editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .trim()
                .is_empty()
        );
        assert!(s.schedules[0].is_none());
    });
}
