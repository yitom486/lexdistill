use super::*;
use crate::ui::catalog;

#[gpui_kit::test]
fn word_detail_opens_from_card_and_returns_to_filtered_page(cx: &mut TestAppContext) {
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
            .filter(|(_, r)| catalog::Scope::Pending.includes(r))
            .nth(list.page_size)
            .unwrap()
            .0
    });
    click(cx, window, ("entry", first));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("word-detail").is_some(),
            "word card should open details"
        );
    })
    .unwrap();
    click(cx, window, "word-back");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find(("entry", first)).is_some());
        let s = view.read(cx);
        assert!(s.page == 1 && s.scope == catalog::Scope::Pending && !s.tutors.open());
    })
    .unwrap();
}
#[gpui_kit::test]
fn word_detail_keys_history_and_independent_actions(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    find_tool(cx, window, Panel::Words);
    let path = dir.path().join("lexdistill.db");
    let history = || {
        crate::words::lookups(&path, Language::En)
            .unwrap()
            .rows
            .len()
    };
    let before = history();
    let terms = cx.update(|cx| {
        let Some(Content::List(list)) = view.read(cx).content() else {
            panic!()
        };
        [list.rows[0].title.clone(), list.rows[1].title.clone()]
    });
    let selected =
        |cx: &mut TestAppContext| cx.update(|cx| view.read(cx).selected_word().map(str::to_owned));
    click(cx, window, ("open-word", 0usize));
    assert_eq!(selected(cx).as_ref(), Some(&terms[0]));
    cx.simulate_keystrokes(window, "right");
    cx.run_until_parked();
    assert_eq!(selected(cx).as_ref(), Some(&terms[1]));
    cx.simulate_keystrokes(window, "left escape");
    cx.run_until_parked();
    assert!(selected(cx).is_none());
    click(cx, window, ("entry", 0usize));
    click(cx, window, "word-next");
    assert_eq!(selected(cx).as_ref(), Some(&terms[1]));
    click(cx, window, "word-prev");
    assert_eq!(selected(cx).as_ref(), Some(&terms[0]));
    assert_eq!(history(), before);
    click(cx, window, "speak");
    cx.update(|cx| assert!(view.read(cx).speech.editing()));
    click(cx, window, "cancel-voice");
    assert_eq!(selected(cx).as_ref(), Some(&terms[0]));
    click(cx, window, "word-back");
    click(cx, window, ("row", 0usize));
    assert!(selected(cx).is_none());
    click(cx, window, ("ask-word", 1usize));
    assert!(selected(cx).is_none());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("entry", 0usize));
    click(cx, window, ("language", 1usize));
    assert!(selected(cx).is_none());
}

#[gpui_kit::test]
fn word_detail_dictionary_and_unit_use_actual_headword(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    find_tool(cx, window, Panel::Dictionary);
    cx.simulate_input(window, "water");
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
    click(cx, window, ("entry", 0usize));
    cx.update(|cx| {
        assert_eq!(
            view.read(cx).selected_word().unwrap().to_lowercase(),
            "water"
        )
    });
    click(cx, window, "word-back");
    click(cx, window, ("language", 1usize));
    cx.update(|cx| view.update(cx, |s, cx| s.open(Route::Unit("ja-u-words1".into(), 3), cx)));
    cx.run_until_parked();
    click(cx, window, ("entry", 0usize));
    click(cx, window, "word-next");
    cx.update(|cx| {
        let s = view.read(cx);
        let Some(Content::List(list)) = s.content() else {
            panic!()
        };
        assert_eq!(s.selected_word(), Some(list.rows[1].title.as_str()));
    });
    click(cx, window, "word-back");
    cx.update(|cx| assert!(matches!(view.read(cx).route, Route::Unit(_, 3))));
}

#[gpui_kit::test]
fn word_detail_return_restores_visible_position(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    find_tool(cx, window, Panel::Words);
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        let y = w.find(("entry", 8usize)).bounds().center().y;
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(380.) - y)),
            cx,
        );
    })
    .unwrap();
    let position = |cx: &mut TestAppContext| {
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            view.read(cx).scroll.offset().y
        })
        .unwrap()
    };
    let before = position(cx);
    assert!(before < px(0.));
    click(cx, window, ("entry", 8usize));
    assert!(cx.update(|cx| view.read(cx).selected_word().is_some()));
    click(cx, window, "word-next");
    click(cx, window, "word-back");
    assert_eq!(before, position(cx));
}
