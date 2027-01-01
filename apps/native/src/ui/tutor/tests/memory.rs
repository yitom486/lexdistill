use super::*;
use crate::ui::Language;
use gpui_kit::AnyWindowHandle;
use lexdistill_runtime::tutor::memory::Notes;
fn seen(cx: &mut TestAppContext, w: AnyWindowHandle, id: &'static str) -> bool {
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        w.try_find(id).is_some()
    })
    .unwrap()
}

#[gpui_kit::test]
fn learner_memory_does_not_send_or_replace_chat_drafts(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    cx.simulate_input(w, "保留这条提问");
    cx.run_until_parked();
    assert!(seen(cx, w, "tutor-memory"));
    click(cx, w, "tutor-memory");
    cx.simulate_input(w, "两个月后参加英语考试");
    cx.run_until_parked();
    click(cx, w, "memory-save-local");
    assert!(seen(cx, w, "tutor-memory"));
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "保留这条提问");
        assert!(p.task.is_none() && p.state.turns.is_empty() && !p.learning);
    });
    let n = Notes::load(&dir.path().join("lexdistill.db"), Language::En)
        .unwrap()
        .unwrap();
    assert!(!n.enabled && n.goal == "两个月后参加英语考试");
    assert!(!dir.path().join("tutor-en.json").exists());
}

#[gpui_kit::test]
fn learner_memory_reopens_by_language_and_can_be_disabled_and_cleared(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    click(cx, w, "tutor-memory");
    click(cx, w, "memory-enable");
    assert!(seen(cx, w, "memory-enable"));
    cx.simulate_input(w, "学习阅读");
    cx.run_until_parked();
    cx.update_window(w, |_, win, cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let pref = pane
            .read(cx)
            .memory
            .editor
            .as_ref()
            .unwrap()
            .preference
            .clone();
        pref.update(cx, |f, cx| f.set_value("先提问", win, cx));
    })
    .unwrap();
    click(cx, w, "memory-enable");
    let n = Notes::load(&db, Language::En).unwrap().unwrap();
    assert!(n.enabled && n.goal == "学习阅读" && n.preference == "先提问");
    drop(v);
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    if !seen(cx, w, "tutor-memory") {
        click(cx, w, "toggle-tutor");
    }
    let enabled = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let pane = v.read(cx).tutors.selected().unwrap();
            let p = pane.read(cx);
            assert!(p.state.turns.is_empty() && !p.learning);
            p.memory.enabled().map(|n| n.goal.clone())
        })
    };
    assert_eq!(enabled(cx).as_deref(), Some("学习阅读"));
    click(cx, w, ("language", 1usize));
    assert_eq!(enabled(cx), None);
    click(cx, w, ("language", 0usize));
    assert_eq!(enabled(cx).as_deref(), Some("学习阅读"));
    click(cx, w, "tutor-memory");
    click(cx, w, "memory-save-local");
    assert_eq!(enabled(cx), None);
    assert!(!Notes::load(&db, Language::En).unwrap().unwrap().enabled);
    click(cx, w, "tutor-memory");
    click(cx, w, "memory-clear");
    click(cx, w, "memory-cancel-clear");
    assert!(Notes::load(&db, Language::En).unwrap().is_some());
    click(cx, w, "memory-clear");
    click(cx, w, "memory-confirm-clear");
    assert!(Notes::load(&db, Language::En).unwrap().is_none());
}

#[gpui_kit::test]
fn learner_memory_shows_only_local_skill_counts_and_preserves_concurrent_edits(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open(cx, dir.path());
    crate::tests::add_quiz(&db);
    for answer in [
        "private-wrong",
        "private-wrong",
        "private-wrong",
        "water",
        "water",
        "water",
    ] {
        crate::exercise::question(&db, Language::En, "native-fill-1")
            .unwrap()
            .submit(&db, Language::En, &crate::workspace::new_id(), answer)
            .unwrap();
    }
    click(cx, w, "home-chat");
    click(cx, w, "tutor-memory");
    cx.simulate_input(w, "备考");
    cx.run_until_parked();
    let external = Notes::new(Language::En, "工作英语", "", false).unwrap();
    Notes::replace(&db, Language::En, None, Some(&external)).unwrap();
    click(cx, w, "memory-enable");
    assert!(seen(cx, w, "memory-enable"));
    assert!(Notes::load(&db, Language::En).unwrap().as_ref() == Some(&external));
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        let form = p.memory.editor.as_ref().unwrap();
        let text = form.recent.as_ref().unwrap().as_ref().unwrap();
        assert!(
            text.contains("此前 3 次答对 0 次") && text.contains("最近 3 次答对 3 次"),
            "{text}"
        );
        assert!(!text.contains("private") && !text.contains("native-fill"));
        assert_eq!(form.goal.read(cx).value(), "备考");
        assert!(p.memory.enabled().is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn learner_memory_progress_draft_is_explicit_and_omits_local_notes(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let db = dir.path().join("lexdistill.db");
    crate::tests::add_quiz(&db);
    crate::exercise::question(&db, Language::En, "native-fill-1")
        .unwrap()
        .submit(
            &db,
            Language::En,
            &crate::workspace::new_id(),
            "private-error",
        )
        .unwrap();
    click(cx, w, "home-chat");
    click(cx, w, "tutor-memory");
    cx.simulate_input(w, "本机目标");
    cx.run_until_parked();
    click(cx, w, "memory-use-progress");
    assert!(seen(cx, w, "memory-save-local"));
    click(cx, w, "memory-save-local");
    click(cx, w, "tutor-memory");
    click(cx, w, "memory-use-progress");
    assert!(seen(cx, w, "tutor-memory"));
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let pane = v.read(cx).tutors.selected().unwrap();
            let p = pane.read(cx);
            assert!(!p.learning && p.task.is_none() && p.state.turns.is_empty());
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    let text = draft(cx);
    assert!(
        text.contains("答题 1 道") && !text.contains("本机目标") && !text.contains("private"),
        "{text}"
    );
    click(cx, w, "tutor-memory");
    click(cx, w, "memory-use-progress");
    assert!(seen(cx, w, "memory-close"));
    click(cx, w, "memory-close");
    assert_eq!(text, draft(cx));
}
