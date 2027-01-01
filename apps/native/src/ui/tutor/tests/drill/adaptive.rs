use super::*;

pub(super) fn prepare(path: &std::path::Path, tiers: [u8; 3]) {
    let questions = tiers
        .into_iter()
        .enumerate()
        .map(|(i, tier)| {
            crate::study::project(serde_json::json!({
                "id":format!("adaptive-{i}"),
                "type":"FILL_IN_BLANK",
                "category":"词汇",
                "prompt":"填写缺少的单词",
                "content":format!("Read a ___. ({i})"),
                "correctAnswer":"book",
                "explanation":"书",
                "testedSkill":"en.vocabulary.basic",
                "difficultyTier":tier
            }))
            .unwrap()
        })
        .collect();
    lexdistill_runtime::curriculum::save_questions(path, Language::En, questions).unwrap();
    let db = rusqlite::Connection::open(path).unwrap();
    for i in 0..3 {
        assert_eq!(
            db.execute(
                "UPDATE quiz_questions SET created_at=?1 WHERE id=?2",
                rusqlite::params![
                    format!("2026-12-30T10:0{}:00.000Z", 5 - i),
                    format!("adaptive-{i}")
                ]
            )
            .unwrap(),
            1
        );
    }
}
fn question(i: usize) -> Route {
    Route::Question(format!("adaptive-{i}"))
}

#[gpui_kit::test]
fn adaptive_drill_consolidates_then_restores_remaining_order(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    prepare(&dir.path().join("lexdistill.db"), [2, 2, 1]);
    request(cx, w, "题库练习 5 分钟");
    click(cx, w, "drill-start");
    assert_eq!(cx.update(|cx| v.read(cx).route.clone()), question(0));
    submit(cx, w, "wrong");
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, question(2));
        assert!(s.notice.as_ref().unwrap().contains("难度 2 → 1"));
    });
    drop(v);
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    assert_eq!(cx.update(|cx| v.read(cx).route.clone()), question(2));
    click(cx, w, "schedule-resume");
    submit(cx, w, "book");
    assert_eq!(cx.update(|cx| v.read(cx).route.clone()), question(1));
    submit(cx, w, "book");
    assert!(seen(cx, w, "schedule-recap"));
    assert!(seen(cx, w, "drill-retry"));
    click(cx, w, "drill-retry");
    assert!(seen(cx, w, "drill-start"));
    assert!(cx.update(|cx| v.read(cx).schedules[0].is_none()));
    click(cx, w, "drill-start");
    assert_eq!(cx.update(|cx| v.read(cx).route.clone()), question(0));
    submit(cx, w, "book");
    assert!(seen(cx, w, "schedule-recap"));
    assert!(!seen(cx, w, "drill-retry"));
    assert_eq!(
        cx.update(|cx| v
            .read(cx)
            .loaded
            .as_ref()
            .unwrap()
            .progress
            .daily_task
            .quizzes_count),
        4
    );
}

#[gpui_kit::test]
fn adaptive_drill_advances_after_correct_answer(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    prepare(&dir.path().join("lexdistill.db"), [1, 1, 2]);
    request(cx, w, "题库练习 5 分钟");
    click(cx, w, "drill-start");
    submit(cx, w, "book");
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, question(2));
        assert!(s.notice.as_ref().unwrap().contains("难度 1 → 2"));
    });
}

#[gpui_kit::test]
fn adaptive_drill_preserves_skill_scope_and_serialized_contract(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (_w, _v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    prepare(&path, [2, 2, 1]);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute(
        "UPDATE quiz_questions SET tested_skill_id='en.grammar.basic' WHERE id='adaptive-2'",
        [],
    )
    .unwrap();
    let q = crate::exercise::question(&path, Language::En, "adaptive-0").unwrap();
    let ids = ["adaptive-0", "adaptive-2", "adaptive-1"].map(String::from);
    let (id, why) = q.follow_up(&ids).unwrap().choose(false).unwrap();
    assert_eq!(id, "adaptive-1");
    assert!(why.contains("同技能再练"));
    assert!(q.follow_up(&ids[..2]).unwrap().choose(false).is_none());
    assert!(q.follow_up(&ids[1..]).is_none());
    assert!(q.follow_up(&ids).unwrap().choose(true).is_none());
    let report = serde_json::to_value(
        lexdistill_runtime::curriculum::questions(&path, Language::En).unwrap(),
    )
    .unwrap();
    let rows = report["data"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|q| q.get("difficultyTier").is_none()));
}

#[gpui_kit::test]
fn adaptive_drill_rejects_stale_recap_and_missing_questions(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    prepare(&path, [1, 1, 2]);
    request(cx, w, "题库练习 10 分钟");
    click(cx, w, "drill-start");
    submit(cx, w, "wrong");
    click(cx, w, "schedule-end");
    click(cx, w, "drill-retry");
    assert!(seen(cx, w, "drill-start"));
    click(cx, w, "dismiss-recap");
    click(cx, w, "drill-start");
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.schedules[0].is_none());
        let p = s.tutors.selected().unwrap().read(cx);
        assert!(p.task.is_none() && p.state.turns.is_empty());
        assert!(p.draft_error.unwrap().contains("小结"));
    });
    let kind = crate::pick::Kind::Consolidate(crate::pick::Missed {
        minutes: 10,
        ids: vec!["adaptive-0".into(), "missing".into()],
    });
    assert!(kind.choices(&path, Language::En).is_err());
    assert!(kind.choices(&path, Language::Ja).is_err());
}

#[gpui_kit::test]
fn adaptive_drill_stages_only_selected_prompt_without_dispatch_or_overwrite(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    prepare(&dir.path().join("lexdistill.db"), [1, 1, 1]);
    request(cx, w, "题库练习 5 分钟");
    click(cx, w, "drill-start");
    submit(cx, w, "private-error");
    submit(cx, w, "private-error");
    submit(cx, w, "book");
    click(cx, w, "drill-retry");
    click(cx, w, "pick-next");
    assert!(seen(cx, w, "drill-variant"));
    click(cx, w, "drill-variant");
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let s = v.read(cx);
            assert!(s.schedules[0].is_none());
            let p = s.tutors.selected().unwrap().read(cx);
            assert!(p.task.is_none() && p.state.turns.is_empty());
            assert_eq!(
                s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
                3
            );
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    let text = draft(cx);
    assert!(text.contains("Read a ___. (1)") && text.contains("同类题"));
    for excluded in ["(0)", "(2)", "private-error", "book", "adaptive-", "书"] {
        assert!(!text.contains(excluded));
    }
    click(cx, w, "drill-retry");
    click(cx, w, "drill-variant");
    assert_eq!(draft(cx), text);
    assert!(seen(cx, w, "drill-start"));
}

#[gpui_kit::test]
fn adapt_week_recap_uses_saved_scores_without_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    prepare(&dir.path().join("lexdistill.db"), [2, 2, 1]);
    request(cx, w, "题库练习 5 分钟");
    click(cx, w, "drill-start");
    submit(cx, w, "private-wrong");
    submit(cx, w, "book");
    submit(cx, w, "book");
    assert!(seen(cx, w, "recap-weekly"));
    click(cx, w, "recap-weekly");
    assert!(seen(cx, w, "weekly-hint"));
    cx.update(|cx| {
        let p = v.read(cx).tutors.selected().unwrap();
        let p = p.read(cx);
        let e = p.editor.as_ref().unwrap().read(cx).value();
        assert!(e.contains("练习答对 2 / 3") && e.contains("错题"));
        assert!(!e.contains("private") && !e.contains("book"));
        assert!(!p.learning && p.task.is_none() && p.state.turns.is_empty());
    });
}
