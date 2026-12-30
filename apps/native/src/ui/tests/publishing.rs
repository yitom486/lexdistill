use super::*;

#[gpui_kit::test]
fn scan_requires_a_deliberate_action(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, _view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Books as usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("scan-book").is_some(),
            "missing scanned PDF action"
        );
        assert!(w.try_find("send-scan").is_none());
    })
    .unwrap();
}

#[gpui_kit::test]
fn vocabulary_exposes_formats_and_local_anki(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, _view) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, window, ("nav", Panel::Vocabulary as usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("formats").is_some(), "missing card templates");
        assert!(
            w.try_find("anki-connect").is_some(),
            "missing AnkiConnect settings"
        );
    })
    .unwrap();
}

fn visible(cx: &mut TestAppContext, w: AnyWindowHandle, id: &'static str) -> bool {
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        w.try_find(id).is_some()
    })
    .unwrap()
}

#[gpui_kit::test]
fn selected_scan_is_scoped_and_never_sent_when_browsing(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("private.pdf");
    std::fs::write(&file, b"offline selection only").unwrap();
    let (w, view) = open_at(cx, dir.path(), 1200., 1050.);
    click(cx, w, ("nav", Panel::Books as usize));
    click(cx, w, "scan-book");
    click(cx, w, "choose-scan");
    cx.simulate_path_prompt_response(|_| Some(vec![file.clone()]));
    cx.run_until_parked();
    assert!(!visible(cx, w, "send-scan"));
    click(cx, w, "check-scan");
    assert!(visible(cx, w, "send-scan"));
    click(cx, w, ("language", 1usize));
    click(cx, w, "scan-book");
    assert!(visible(cx, w, "choose-scan"));
    click(cx, w, ("language", 0usize));
    click(cx, w, "scan-book");
    assert!(visible(cx, w, "send-scan"));
    assert!(!cx.update(|cx| view.read(cx).scans.busy()));
    click(cx, w, "discard-scan");
    assert!(visible(cx, w, "choose-scan"));
}

#[gpui_kit::test]
fn local_anki_setup_and_note_preview_do_not_contact_anki(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, view) = open_at(cx, dir.path(), 1280., 1250.);
    let db = dir.path().join("lexdistill.db");
    let settings = || lexdistill_runtime::anki::read_settings(&db).unwrap();
    click(cx, w, ("nav", Panel::Vocabulary as usize));
    click(cx, w, "anki-connect");
    click(cx, w, "anki-enabled");
    assert!(!settings().enabled);
    click(cx, w, "save-anki");
    assert!(settings().enabled);
    click(cx, w, "anki-cards");
    click(cx, w, ("row", 0usize));
    click(cx, w, ("row", 0usize));
    cx.update(|cx| {
        let app = view.read(cx);
        assert!(app.error.is_none(), "{:?}", app.error);
        assert!(matches!(app.route, Route::AnkiPreview(..)));
        let Some(Content::List(preview)) = app.content() else {
            panic!()
        };
        assert_eq!(preview.rows.last().unwrap().actions[0].0, "确认推送");
    });
}

#[gpui_kit::test]
fn format_preview_is_read_only_and_reset_requires_confirmation(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open_at(cx, dir.path(), 1260., 1250.);
    let db = dir.path().join("lexdistill.db");
    let formats = || lexdistill_runtime::card_formats::card_formats(&db).unwrap();
    click(cx, w, ("nav", Panel::Vocabulary as usize));
    click(cx, w, "formats");
    let before = formats();
    click(cx, w, ("row", 0usize));
    click(cx, w, "preview-format");
    assert!(
        visible(cx, w, "format-back"),
        "{:?}",
        cx.update(|cx| v.read(cx).error.clone())
    );
    assert_eq!(formats(), before);
    click(cx, w, "format-back");
    click(cx, w, "save-format");
    let changed = formats();
    assert!(changed[0].user_modified);
    click(cx, w, ("row", 1usize));
    assert_eq!(formats(), changed);
    click(cx, w, ("row", 0usize));
    assert_eq!(formats(), before);
    click(cx, w, ("row", 0usize));
    click(cx, w, "copy-format");
    assert_eq!(formats().len(), before.len() + 1);
}
