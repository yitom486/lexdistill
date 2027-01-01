use super::*;

#[gpui_kit::test]
fn tutor_next_review_requires_confirmation_and_counts_only_saved_ratings(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    assert!(seen(cx, w, "memory-next"), "missing due review proposal");
    click(cx, w, "memory-next");
    assert!(seen(cx, w, "start-reviews"));
    cx.update(|cx| {
        let s = v.read(cx);
        let p = s.tutors.selected().unwrap().read(cx);
        assert!(p.state.turns.is_empty() && p.task.is_none());
        assert!(s.schedules[0].is_none());
    });
    click(cx, w, "pick-cancel");
    click(cx, w, "toggle-tutor");
    click(cx, w, "memory-next");
    click(cx, w, "start-reviews");
    assert!(seen(cx, w, "schedule-pause"));
    click(cx, w, "flip");
    click(cx, w, "schedule-pause");
    click(cx, w, ("grade", 2usize));
    cx.update(|cx| {
        assert_eq!(
            v.read(cx)
                .loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            0
        )
    });
    click(cx, w, "schedule-resume");
    click(cx, w, ("grade", 2usize));
    assert!(!seen(cx, w, "schedule-recap"));
    drop(v);
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    assert!(seen(cx, w, "schedule-resume"));
    click(cx, w, "schedule-resume");
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    assert!(seen(cx, w, "schedule-recap"));
    click(cx, w, "schedule-recap");
    cx.update(|cx| {
        let s = v.read(cx);
        let p = s.tutors.selected().unwrap().read(cx);
        assert!(s.schedules[0].is_none());
        assert_eq!(
            s.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            2
        );
        assert!(
            p.editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .contains("复习评分 2 次")
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn tutor_next_offers_quiz_after_cards_then_stops_at_daily_target(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    super::adaptive::prepare(&path, [1, 1, 1]);
    for _ in 0..4 {
        crate::exercise::question(&path, Language::En, "adaptive-0")
            .unwrap()
            .submit(&path, Language::En, &crate::workspace::new_id(), "book")
            .unwrap();
    }
    request(cx, w, "下一步练什么？");
    click(cx, w, "start-reviews");
    for _ in 0..2 {
        click(cx, w, "flip");
        click(cx, w, ("grade", 2usize));
    }
    assert!(seen(cx, w, "recap-next"));
    click(cx, w, "recap-next");
    assert!(seen(cx, w, "drill-start"));
    assert!(!seen(cx, w, "pick-next"));
    click(cx, w, "drill-start");
    assert_eq!(
        cx.update(|cx| v.read(cx).route.clone()),
        Route::Question("adaptive-1".into())
    );
    submit(cx, w, "book");
    assert!(seen(cx, w, "schedule-recap"));
    assert!(!seen(cx, w, "recap-next"));
    cx.update(|cx| {
        assert_eq!(
            v.read(cx)
                .loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .quizzes_count,
            5
        )
    });
}

#[gpui_kit::test]
fn tutor_next_stale_preview_cannot_start_or_overwrite_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    request(cx, w, "推荐下一步");
    assert!(seen(cx, w, "start-reviews"));
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    click(cx, w, "start-reviews");
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.schedules[0].is_none());
        let p = s.tutors.selected().unwrap().read(cx);
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "推荐下一步");
        assert!(p.draft_error.unwrap().contains("进度"));
    });
}

#[gpui_kit::test]
fn tutor_next_respects_limits_date_and_language(cx: &mut TestAppContext) {
    use crate::pick::{Kind, Target, next};
    let dir = tempfile::tempdir().unwrap();
    let (_w, _v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    let mut today = crate::profile::load(&path, Some(Language::En))
        .unwrap()
        .daily_task;
    let items = Kind::Next.choices(&path, Language::En).unwrap();
    let Target::Daily(goal, Route::Main(Panel::Review)) = &items[0].target else {
        panic!("expected reviews")
    };
    assert!(goal.matches(&today, Some(2)));
    assert!(!goal.matches(&today, Some(1)));
    assert!(
        !goal.matches(
            &crate::profile::load(&path, Some(Language::Ja))
                .unwrap()
                .daily_task,
            Some(2)
        )
    );
    today.activity_date = "2000-01-01".into();
    assert!(!goal.matches(&today, Some(2)));
    today.daily_goal_cards = 10;
    for (done, due, expected) in [(0, 20, 5), (0, 0, 0), (9, 5, 1), (11, 5, 0)] {
        today.cards_reviewed_count = done;
        assert_eq!(next::review_count(&today, due), expected);
    }
    for text in [
        "不要推荐下一步",
        "下一步练什么？直接替我评分",
        "安排下一步 40 分钟",
    ] {
        assert!(Kind::parse(text).is_none());
    }
}

#[gpui_kit::test]
fn tutor_next_failed_grade_does_not_advance_review_task(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "memory-next");
    click(cx, w, "start-reviews");
    let db = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    db.execute_batch("CREATE TRIGGER fail_rating BEFORE UPDATE ON flashcards BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.error.is_some() && s.schedules[0].is_some());
        assert_eq!(
            s.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            0
        );
    });
    db.execute_batch("DROP TRIGGER fail_rating").unwrap();
    click(cx, w, "retry");
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    assert!(seen(cx, w, "schedule-pause"));
    assert!(!seen(cx, w, "schedule-recap"));
    click(cx, w, "schedule-next");
    click(cx, w, "schedule-recap");
    cx.update(|cx| {
        let p = v.read(cx).tutors.selected().unwrap().read(cx);
        assert!(
            p.editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .contains("复习评分 1 次")
        );
    });
}
