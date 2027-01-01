use super::*;

#[gpui_kit::test]
fn word_collection_filters_use_entry_state_and_reset_on_track_change(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Words);
    click(cx, window, ("scope", 1usize));
    let first = cx
        .update_window(window, |_, w, cx| {
            w.render_frame(cx);
            (0..16)
                .find(|i| w.try_find(("row", *i as usize)).is_some())
                .unwrap() as usize
        })
        .unwrap();
    click(cx, window, ("row", first));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find(("row", first)).is_none());
        assert!(view.read(cx).error.is_none());
    })
    .unwrap();
    click(cx, window, ("scope", 2usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find(("entry", first)).is_some());
    })
    .unwrap();
    click(cx, window, ("language", 1usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find(("entry", 0usize)).is_some());
        assert_eq!(view.read(cx).page, 0);
    })
    .unwrap();
}

#[gpui_kit::test]
fn no_courses_leads_to_reading_and_focus_keeps_answers(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    find_tool(cx, window, Panel::Lessons);
    click(cx, window, "empty-next");
    assert_eq!(
        cx.update(|cx| view.read(cx).route.clone()),
        Route::Main(Panel::Reading)
    );
    click(cx, window, ("row", 0usize));
    click(cx, window, "reading-focus");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("plan-shortcut").is_none());
        let y = w.find("choice-0-0").bounds().center().y;
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(338.) - y)),
            cx,
        );
    })
    .unwrap();
    click(cx, window, "choice-0-0");
    cx.update_window(window, |_, w, cx| {
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(9000.))),
            cx,
        );
    })
    .unwrap();
    click(cx, window, "reading-focus");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("plan-shortcut").is_some());
        assert!(!view.read(cx).answers[0].is_empty());
    })
    .unwrap();
}

#[gpui_kit::test]
fn vocabulary_reads_only_the_requested_page_and_filters_before_paging(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let db = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    let insert = |id: &str, owner: &str, lang: &str| {
        db.execute("INSERT INTO global_vocabulary(id, user_id, language, word, meaning, created_at, learning_json)
             VALUES(?1,?2,?3,?1,'sample','2026-12-30T00:00:00Z',?4)",
             rusqlite::params![id, owner, lang, serde_json::json!({"text":"x".repeat(2048)}).to_string()]).unwrap();
    };
    let owner = lexdistill_runtime::OWNER;
    for i in (0..17).rev() {
        insert(&format!("item-{i:02}"), owner, "en");
    }
    insert("a-foreign", "other", "en");
    insert("a-second", owner, "ja");
    drop(db);
    let titles = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let app = view.read(cx);
            assert!(app.error.is_none(), "{:?}", app.error);
            let Some(Content::List(list)) = app.content() else {
                panic!()
            };
            list.rows
                .iter()
                .map(|row| row.title.clone())
                .collect::<Vec<_>>()
        })
    };
    find_tool(cx, window, Panel::Vocabulary);
    let first = titles(cx);
    assert_eq!(
        first.len(),
        16,
        "the first page materialized the whole vocabulary"
    );
    assert_eq!(first[0], "item-00");
    click(cx, window, ("scope", 2usize));
    assert!(titles(cx).is_empty());
    click(cx, window, ("scope", 1usize));
    click(cx, window, "next-page");
    assert_eq!(titles(cx), ["item-16"]);
    click(cx, window, ("entry", 0usize));
    cx.update(|cx| assert_eq!(view.read(cx).selected_word(), Some("item-16")));
    click(cx, window, ("row", 0usize));
    cx.update(|cx| assert!(view.read(cx).selected_word().is_none()));
    assert_eq!(
        titles(cx),
        first,
        "after collection, the last page must move back"
    );
    click(cx, window, ("scope", 2usize));
    assert_eq!(titles(cx), ["item-16"]);
    click(cx, window, ("scope", 0usize));
    click(cx, window, "next-page");
    assert_eq!(titles(cx), ["item-16"]);
    click(cx, window, "prev-page");
    assert_eq!(titles(cx), first);
    click(cx, window, ("language", 1usize));
    assert_eq!(titles(cx), ["a-second"]);
}
