use super::*;
use crate::ui::tests::open_at;

fn close(cx: &mut TestAppContext, w: AnyWindowHandle, v: Entity<StudyApp>) {
    drop(v);
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
}
fn seen(cx: &mut TestAppContext, w: AnyWindowHandle, id: &'static str) -> bool {
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        win.try_find(id).is_some()
    })
    .unwrap()
}

#[gpui_kit::test]
fn study_memory_prioritizes_measured_weakness_across_restarts(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    assert!(!seen(cx, w, "memory-practice"));
    assert!(!seen(cx, w, "memory-open"));
    let path = dir.path().join("lexdistill.db");
    crate::tests::add_quiz(&path);
    for _ in 0..2 {
        let q = crate::exercise::question(&path, Language::En, "native-fill-1").unwrap();
        q.submit(
            &path,
            Language::En,
            &crate::workspace::new_id(),
            "private-wrong-answer",
        )
        .unwrap();
    }
    close(cx, w, v);
    let (w, v) = open(cx, dir.path());
    assert!(
        seen(cx, w, "memory-practice"),
        "missing targeted practice for observed weakness"
    );
    assert!(!cx.update(|cx| v.read(cx).tutors.open()));
    click(cx, w, ("language", 1usize));
    assert!(!seen(cx, w, "memory-practice"));
    click(cx, w, ("language", 0usize));
    click(cx, w, "memory-practice");
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Question("native-fill-1".into()));
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            2
        );
    });
}

#[gpui_kit::test]
fn study_memory_hides_for_one_language_only_and_can_reopen(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    assert!(seen(cx, w, "memory-plan"), "missing local recommendation");
    click(cx, w, "memory-hide");
    assert!(!seen(cx, w, "memory-plan"));
    close(cx, w, v);
    let (w, _v) = open(cx, dir.path());
    assert!(!seen(cx, w, "memory-plan"));
    click(cx, w, ("language", 1usize));
    assert!(seen(cx, w, "memory-plan"));
    click(cx, w, ("language", 0usize));
    click(cx, w, "memory-show");
    assert!(seen(cx, w, "memory-plan"));
}

#[gpui_kit::test]
fn study_memory_compact_window_can_expand_without_losing_card(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open_at(cx, dir.path(), 820., 580.);
    click(cx, w, "flip");
    click(cx, w, "memory-show");
    assert!(seen(cx, w, "memory-plan"));
    click(cx, w, "memory-hide");
    assert!(cx.update(|cx| v.read(cx).flipped));
}

#[gpui_kit::test]
fn study_memory_uses_prior_days_once_and_recovers_from_a_failed_read(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    close(cx, w, v);
    let path = dir.path().join("lexdistill.db");
    let db = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(db.execute("UPDATE study_activity_logs SET activity_date=date(activity_date,'-1 day') WHERE cards_reviewed_count=1",[]).unwrap(),1);
    let (w, v) = open(cx, dir.path());
    let today = crate::profile::history(&path, Language::En)
        .unwrap()
        .remove(0);
    let memory =
        crate::memory::Memory::read(&path, Language::En, today.activity_date.clone()).unwrap();
    let queue = crate::study::queue(&path, Language::En).unwrap();
    assert!(
        memory
            .advice(&today, &queue)
            .summary
            .contains("1 天练习记录  ·  复习 1 次")
    );
    assert!(crate::memory::Memory::read(&path, Language::En, "2000-01-01".into()).is_err());
    assert!(seen(cx, w, "memory-open"));
    click(cx, w, "flip");
    db.execute(
        "ALTER TABLE skill_metrics RENAME TO temporarily_unavailable",
        [],
    )
    .unwrap();
    cx.update(|cx| {
        v.update(cx, |s, cx| {
            s.memory.leave();
            s.refresh_memory(cx);
        })
    });
    cx.run_until_parked();
    assert!(seen(cx, w, "memory-retry"));
    assert!(!seen(cx, w, "memory-plan"));
    db.execute(
        "ALTER TABLE temporarily_unavailable RENAME TO skill_metrics",
        [],
    )
    .unwrap();
    click(cx, w, "memory-retry");
    assert!(seen(cx, w, "memory-plan"));
    assert!(cx.update(|cx| v.read(cx).flipped));
}
