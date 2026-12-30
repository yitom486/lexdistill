use super::*;

#[gpui_kit::test]
fn file_picker_cancellation_is_inert_and_markdown_reaches_the_shelf(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("nav", Panel::Books as usize));
    let db = dir.path().join("lexdistill.db");
    let count = || crate::books::shelf(&db, Language::En).unwrap().rows.len();
    let before = count();
    click(cx, window, "import-book");
    cx.simulate_path_prompt_response(|opts| {
        assert!(opts.files && !opts.multiple && !opts.directories);
        None
    });
    cx.run_until_parked();
    assert_eq!(count(), before);
    assert!(cx.update(|cx| !view.read(cx).busy() && view.read(cx).error.is_none()));
    let file = dir.path().join("Library.md");
    std::fs::write(
        &file,
        "The library is near the school. We can read a book together.",
    )
    .unwrap();
    click(cx, window, "import-book");
    cx.simulate_path_prompt_response(|_| Some(vec![file]));
    cx.run_until_parked();
    cx.update(|cx| {
        let app = view.read(cx);
        assert!(app.error.is_none(), "{:?}", app.error);
        assert!(app.notice.as_deref().unwrap().contains("英语"));
    });
    assert_eq!(count(), before + 1);
}

#[gpui_kit::test]
fn anki_preview_waits_for_confirmation_and_is_cleared_on_language_change(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let file = dir.path().join("Example.apkg");
    click(cx, window, ("nav", Panel::Vocabulary as usize));
    click(cx, window, "export-anki");
    cx.simulate_new_path_selection(|_| Some(file.clone()));
    cx.run_until_parked();
    assert!(
        file.is_file(),
        "{:?}",
        cx.update(|cx| view.read(cx).error.clone())
    );
    click(cx, window, "analyze-anki");
    cx.simulate_path_prompt_response(|_| Some(vec![file.clone()]));
    cx.run_until_parked();
    let confirm = |cx: &mut TestAppContext| {
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            w.try_find("confirm-anki").is_some()
        })
        .unwrap()
    };
    assert!(confirm(cx));
    click(cx, window, ("language", 1usize));
    assert!(!confirm(cx));
    assert!(cx.update(|cx| view.read(cx).error.is_none()));
}

#[gpui_kit::test]
fn voice_configuration_opens_without_grading_the_card(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "speak");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("save-voice").is_some());
        assert!(!view.read(cx).flipped);
    })
    .unwrap();
    click(cx, window, "cancel-voice");
    cx.update(|cx| {
        assert_eq!(view.read(cx).route, Route::Main(Panel::Review));
        assert!(!view.read(cx).flipped);
    });
}
