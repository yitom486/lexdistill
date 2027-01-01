use super::*;

#[gpui_kit::test]
fn dictionary_offers_offline_import_and_rejects_damaged_files(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    find_tool(cx, w, Panel::Dictionary);
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(
            win.try_find("import-dictionary").is_some(),
            "missing local dictionary import"
        );
        assert!(win.try_find("download-dictionary").is_some());
        assert!(win.try_find("import-chinese").is_some());
        assert!(win.try_find("download-chinese").is_some());
        assert!(win.try_find("toggle-chinese").is_none());
    })
    .unwrap();
    click(cx, w, "import-dictionary");
    cx.simulate_path_prompt_response(|_| None);
    cx.run_until_parked();
    cx.update(|cx| assert!(!v.read(cx).busy() && v.read(cx).error.is_none()));
    let file = dir.path().join("english-wordnet-2025.xml.gz");
    std::fs::write(&file, b"broken").unwrap();
    click(cx, w, "import-chinese");
    cx.simulate_path_prompt_response(|_| Some(vec![file.clone()]));
    cx.run_until_parked();
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.error.as_deref().unwrap().contains("中文词典"));
        assert!(!s.busy() && s.transfers.download.is_none());
    });
    click(cx, w, "import-dictionary");
    cx.simulate_path_prompt_response(|_| Some(vec![file]));
    cx.run_until_parked();
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.error.as_deref().unwrap().contains("词典"));
        assert_eq!(s.route, Route::Main(Panel::Dictionary));
    });
}

#[gpui_kit::test]
fn dictionary_uses_selected_japanese_reading_for_speech_without_changing_the_headword(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    find_tool(cx, w, Panel::Dictionary);
    let conn = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    conn.execute("INSERT INTO local_dictionary_entries(id,language,headword,reading,meanings_json,source_label,license_note,created_at)
        VALUES('ruby-check','ja','飛行船','ひこうせん',json_array('飞艇'),'fixture','test','2026-12-01T00:00:00.000Z')",[]).unwrap();
    cx.simulate_input(w, "中：飞艇");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    click(cx, w, ("entry", 0usize));
    cx.update(|cx| {
        assert_eq!(v.read(cx).selected_word(), Some("飛行船"));
        assert_eq!(v.read(cx).spoken_word(), Some("ひこうせん"));
    });
}

#[gpui_kit::test]
fn dictionary_manage_without_repeating_search_or_leaving_results(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    find_tool(cx, w, Panel::Dictionary);
    cx.simulate_input(w, "water");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    let visible = |cx: &mut TestAppContext, id: &'static str| {
        cx.update_window(w, |_, win, cx| {
            win.render_frame(cx);
            win.try_find(id).is_some()
        })
        .unwrap()
    };
    assert!(
        visible(cx, "manage-dictionary"),
        "missing dictionary controls on results"
    );
    assert!(!visible(cx, "import-dictionary"));
    click(cx, w, "manage-dictionary");
    assert!(visible(cx, "import-dictionary"));
    click(cx, w, "manage-dictionary");
    assert!(!visible(cx, "import-dictionary"));
    assert!(cx.update(|cx| v.read(cx).route == Route::Search("water".into())));
    let db = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    let n: u32 = db
        .query_row("SELECT count(*) FROM dictionary_search_history", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(n, 1);
}
