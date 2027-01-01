use super::*;

fn close(cx: &mut TestAppContext, window: AnyWindowHandle, view: Entity<StudyApp>) {
    drop(view);
    cx.update_window(window, |_, w, _| w.remove_window())
        .unwrap();
    cx.run_until_parked();
}

#[gpui_kit::test]
fn resume_workspace_home_opens_tutor_and_restores_review(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "flip");
    click(cx, window, "home-chat");
    cx.simulate_input(window, "private-draft-123");
    click(cx, window, "expand-tutor");
    close(cx, window, view);
    let json = std::fs::read_to_string(dir.path().join("native-workspace.json")).unwrap();
    assert!(!json.contains("private-draft-123"));
    let (_, view) = open(cx, dir.path());
    cx.update(|cx| {
        let s = view.read(cx);
        assert!(s.flipped && s.tutors.open() && s.tutor_expanded);
    });
}

#[gpui_kit::test]
fn resume_workspace_word_and_filter(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    find_tool(cx, window, Panel::Words);
    click(cx, window, ("scope", 1usize));
    click(cx, window, "next-page");
    let first = cx.update(|cx| {
        let Some(Content::List(list)) = view.read(cx).content() else {
            panic!()
        };
        list.rows
            .iter()
            .enumerate()
            .filter(|(_, r)| super::super::catalog::Scope::Pending.includes(r))
            .nth(list.page_size)
            .unwrap()
            .0
    });
    click(cx, window, ("entry", first));
    click(cx, window, "word-next");
    let word = cx.update(|cx| view.read(cx).selected_word().unwrap().to_string());
    close(cx, window, view);
    let (window, view) = open(cx, dir.path());
    cx.update(|cx| {
        let s = view.read(cx);
        assert_eq!(s.selected_word(), Some(word.as_str()));
        assert_eq!(s.prefs.lang, Language::Ja);
    });
    click(cx, window, "word-back");
    cx.update(|cx| {
        let s = view.read(cx);
        assert!(
            s.scope == super::super::catalog::Scope::Pending && s.page == 1 && !s.tutors.open()
        );
    });
}

#[gpui_kit::test]
fn resume_workspace_reading_and_missing_passage(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    find_tool(cx, w, Panel::Reading);
    click(cx, w, ("row", 0usize));
    click(cx, w, "reading-focus");
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        let y = w.find("choice-0-0").bounds().center().y;
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(338.) - y)),
            cx,
        );
    })
    .unwrap();
    click(cx, w, "choice-0-0");
    let (route, answers, offset) = cx.update(|cx| {
        let s = v.read(cx);
        assert!(!s.answers[0].is_empty());
        (s.route.clone(), s.answers.clone(), s.scroll.offset())
    });
    close(cx, w, v);
    let (w, v) = open(cx, dir.path());
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        let s = v.read(cx);
        assert!(s.reading_focus && !s.show_results);
        assert_eq!(s.route, route);
        assert_eq!(s.answers, answers);
        assert_eq!(s.scroll.offset(), offset);
    })
    .unwrap();
    close(cx, w, v);
    let file = dir.path().join("native-workspace.json");
    let mut value: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    value["location"]["Passage"] = "missing-passage".into();
    std::fs::write(&file, value.to_string()).unwrap();
    let (_, v) = open(cx, dir.path());
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Main(Panel::Reading));
        assert!(s.notice.is_some() && s.error.is_none() && s.answers.is_empty());
    });
}

#[gpui_kit::test]
fn resume_workspace_rejects_wrong_language_card_and_corruption(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("native-workspace.json");
    let (w, v) = open(cx, dir.path());
    click(cx, w, "flip");
    click(cx, w, "home-lesson");
    close(cx, w, v);
    let mut value: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    value["position"]["revealed"] = "missing".into();
    std::fs::write(&file, value.to_string()).unwrap();
    let (w, v) = open(cx, dir.path());
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(!s.flipped && s.tutors.open());
    });
    close(cx, w, v);
    value["language"] = "ko".into();
    for invalid in [value.to_string(), "invalid".to_string(), " ".repeat(65537)] {
        std::fs::write(&file, invalid).unwrap();
        let (w, v) = open(cx, dir.path());
        cx.update(|cx| {
            let s = v.read(cx);
            assert!(s.notice.is_some() && !s.tutors.open() && !s.flipped);
            assert_eq!(s.route, Route::Main(Panel::Review));
        });
        close(cx, w, v);
    }
}
