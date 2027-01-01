use super::*;

fn practice(path: &std::path::Path, answers: &[bool]) {
    for (i, correct) in answers.iter().enumerate() {
        crate::exercise::question(path, Language::En, &format!("adaptive-{}", i % 2))
            .unwrap()
            .submit(
                path,
                Language::En,
                &crate::workspace::new_id(),
                if *correct { "book" } else { "private-error" },
            )
            .unwrap();
    }
}
fn restart(cx: &mut TestAppContext, w: AnyWindowHandle) {
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
}
#[gpui_kit::test]
fn personal_memory_compares_recent_attempts_after_restart_without_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    super::adaptive::prepare(&path, [1, 1, 1]);
    practice(&path, &[true, true, true, false, true, false]);
    drop(v);
    restart(cx, w);
    let (w, v) = open(cx, dir.path());
    click(cx, w, "memory-plan");
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert!(
            text.contains("此前 3 次答对 3 次") && text.contains("最近 3 次答对 1 次"),
            "{text}"
        );
        assert!(text.contains("词汇") && text.contains("巩固"));
        assert!(p.task.is_none() && p.state.turns.is_empty() && !p.learning);
        for private in [
            "book",
            "adaptive-",
            "Read a",
            "private-error",
            "en.vocabulary",
        ] {
            assert!(!text.contains(private));
        }
    });
}

#[gpui_kit::test]
fn personal_memory_practices_unseen_material_after_improvement(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    super::adaptive::prepare(&path, [1, 1, 1]);
    practice(&path, &[false, false, false, true, true, true]);
    drop(v);
    restart(cx, w);
    let (w, v) = open(cx, dir.path());
    assert!(seen(cx, w, "memory-drill"), "missing personalized practice");
    click(cx, w, "memory-drill");
    assert!(seen(cx, w, "drill-start"));
    assert!(cx.update(|cx| v.read(cx).schedules[0].is_none()));
    click(cx, w, "drill-start");
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Question("adaptive-2".into()));
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            6
        );
    });
}

#[gpui_kit::test]
fn personal_memory_chat_command_is_local_and_language_scoped(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    super::adaptive::prepare(&path, [1, 1, 1]);
    practice(&path, &[true, true, true, false, true, false]);
    request(cx, w, "帮我按最近表现练习十五分钟");
    assert!(seen(cx, w, "drill-start"));
    let kind = crate::pick::Kind::parse("按最近表现练习十五分钟").unwrap();
    assert_eq!(kind.drill().unwrap().minutes, 15);
    let focus = crate::exercise::focus(&path, Language::En)
        .unwrap()
        .unwrap();
    assert_eq!(focus.question.as_deref(), Some("adaptive-1"));
    assert_eq!(
        kind.choices(&path, Language::En).unwrap()[0].reason,
        focus.reason
    );
    assert!(kind.choices(&path, Language::Ja).is_err());
    click(cx, w, "drill-start");
    assert_eq!(
        cx.update(|cx| v.read(cx).route.clone()),
        Route::Question("adaptive-1".into())
    );
}

#[gpui_kit::test]
fn personal_memory_excludes_old_future_and_out_of_scope_results(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (_w, _v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    super::adaptive::prepare(&path, [1, 1, 1]);
    practice(&path, &[true, true, true, false, true, false]);
    let db = rusqlite::Connection::open(&path).unwrap();
    let kind = crate::pick::Kind::parse("按最近表现练习10分钟").unwrap();
    db.execute("UPDATE quiz_attempts SET created_at='2001-01-01T00:00:00.000Z' WHERE rowid=(SELECT min(rowid) FROM quiz_attempts)",[]).unwrap();
    db.execute("UPDATE quiz_attempts SET created_at='2099-01-01T00:00:00.000Z' WHERE rowid=(SELECT max(rowid) FROM quiz_attempts)",[]).unwrap();
    db.execute(
        "UPDATE quiz_questions SET tested_skill_id='en.grammar.basic' WHERE id='adaptive-2'",
        [],
    )
    .unwrap();
    let choices = kind.choices(&path, Language::En).unwrap();
    assert_eq!(choices.len(), 2);
    assert!(
        choices[0].reason.contains("最近 3 次答对 2 次") && !choices[0].reason.contains("此前"),
        "{}",
        choices[0].reason
    );
    assert!(
        lexdistill_storage::desktop::skills::recent_quizzes(
            &path,
            "other",
            Language::En,
            lexdistill_runtime::now().unwrap()
        )
        .unwrap()
        .is_empty()
    );
    db.execute("UPDATE quiz_attempts SET created_at='2099-02-01T00:00:00.000Z' WHERE question_id='adaptive-1'",[]).unwrap();
    assert!(kind.choices(&path, Language::En).is_err());
    for request in [
        "不要按最近表现练习10分钟",
        "按最近表现练习121分钟",
        "按最近表现练习零分钟",
    ] {
        assert!(crate::pick::Kind::parse(request).is_none());
    }
}

#[gpui_kit::test]
fn personal_memory_latest_correction_replaces_prior_error(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (_w, _v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    super::adaptive::prepare(&path, [1, 1, 1]);
    practice(&path, &[false, false, true]);
    let kind = crate::pick::Kind::parse("按最近表现练习10分钟").unwrap();
    let choices = kind.choices(&path, Language::En).unwrap();
    assert_eq!(choices.len(), 3);
    for (choice, i) in choices.iter().zip([1, 2, 0]) {
        assert!(
            matches!(&choice.target,crate::pick::Target::Page(Route::Question(id)) if id==&format!("adaptive-{i}"))
        );
    }
    assert!(!choices[0].reason.contains("此前"));
}
