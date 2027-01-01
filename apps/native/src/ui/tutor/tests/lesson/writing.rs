use super::*;

#[gpui_kit::test]
fn writing_lesson_hints_preserve_answers_and_only_stage_one_response(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let id = Uuid::new_v4();
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, w, ("lesson-write", 0usize));
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find(("lesson-choice", 0usize)).is_none());
        assert!(win.try_find("writing-reference").is_none());
    })
    .unwrap();
    cx.simulate_input(w, "not sparkling");
    click(cx, w, "writing-hint");
    click(cx, w, "writing-hint");
    click(cx, w, "writing-next");
    cx.simulate_input(w, "a cup");
    click(cx, w, "writing-prev");
    click(cx, w, "writing-reveal");
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find("writing-reference").is_some());
    })
    .unwrap();
    click(cx, w, "writing-back");
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, w, ("lesson-write", 0usize));
    click(cx, w, "writing-review");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.lessons.active.is_none() && p.state.turns.len() == 1 && p.task.is_none());
        let draft = p.editor.as_ref().unwrap().read(cx).value();
        assert!(
            draft.contains("not sparkling")
                && draft.contains("still water")
                && draft.contains("追问"),
            "{draft}"
        );
        assert!(!draft.contains("a cup") && !draft.contains("glass") && !draft.contains("热水"));
        assert!(p.output_mode() == crate::ui::tutor::Mode::Chat);
    });
    let path = dir.path().join("lexdistill.db");
    let stats = lexdistill_runtime::catalog()
        .unwrap()
        .lesson_summary(
            &path,
            OWNER,
            crate::ui::Language::En,
            lexdistill_runtime::now().unwrap(),
        )
        .unwrap();
    assert_eq!(stats.answered, 0);
}

#[gpui_kit::test]
fn writing_lesson_offline_sample_preserves_drafts_and_isolates_tracks(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    click(cx, w, "writing-sample");
    cx.simulate_input(w, "Tea please");
    click(cx, w, "writing-hint");
    click(cx, w, "toggle-tutor");
    click(cx, w, "toggle-tutor");
    click(cx, w, "writing-back");
    click(cx, w, ("starter", 0usize));
    let before = cx.update(|cx| {
        pane.read(cx)
            .editor
            .as_ref()
            .unwrap()
            .read(cx)
            .value()
            .to_string()
    });
    assert!(!before.is_empty());
    click(cx, w, "writing-sample");
    click(cx, w, "writing-review");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.draft_error.is_some_and(|e| e.contains("草稿")));
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value().as_ref(), before);
        assert!(p.state.turns.is_empty() && p.task.is_none());
    });
    click(cx, w, "writing-back");
    for (i, answer, lang) in [
        (1usize, "紅茶をください", "日语"),
        (2, "홍차 주세요", "韩语"),
    ] {
        click(cx, w, ("language", i));
        click(cx, w, "writing-sample");
        cx.simulate_input(w, answer);
        click(cx, w, "writing-review");
        cx.update(|cx| {
            let current = v.read(cx).tutors.selected().unwrap();
            let p = current.read(cx);
            let draft = p.editor.as_ref().unwrap().read(cx).value();
            assert!(
                draft.contains(lang) && draft.contains(answer) && !draft.contains("Tea please"),
                "{draft}"
            );
            assert!(p.state.turns.is_empty() && p.task.is_none());
        });
    }
}

#[gpui_kit::test]
fn writing_lesson_blocks_empty_review_and_invalidates_replaced_material(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let id = Uuid::new_v4();
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, w, ("lesson-write", 0usize));
    click(cx, w, "writing-review");
    cx.update(|cx| assert!(pane.read(cx).draft_error.is_some()));
    cx.simulate_input(w, "old response");
    reply(
        cx,
        &pane,
        id,
        &RESPONSE.replace("still water", "sparkling water"),
        false,
    );
    click(cx, w, ("lesson-write", 0usize));
    click(cx, w, "writing-review");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.draft_error.is_some_and(|e| e.contains("先写")));
        assert!(p.editor.as_ref().unwrap().read(cx).value().is_empty());
    });
    cx.simulate_input(w, &"词".repeat(1001));
    click(cx, w, "writing-review");
    cx.update(|cx| {
        assert!(
            pane.read(cx)
                .draft_error
                .is_some_and(|e| e.contains("1000"))
        )
    });
    click(cx, w, "writing-back");
    click(cx, w, ("lesson-once", 0usize));
    click(cx, w, ("lesson-choice", 1usize));
    click(cx, w, "lesson-check");
    click(cx, w, "lesson-next");
}
