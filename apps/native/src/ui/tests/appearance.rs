use super::*;

#[gpui_kit::test]
fn display_controls_preserve_the_current_study_session(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "flip");
    click(cx, window, "toggle-sidebar");
    click(cx, window, "toggle-mode");
    click(cx, window, "appearance");
    click(cx, window, ("palette", 2usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert!(v.flipped);
        assert!(v.error.is_none());
        assert_eq!(v.route, Route::Main(Panel::Review));
        let prefs = Preferences::load(dir.path()).unwrap();
        assert!(prefs.dark && prefs.compact_nav);
        assert_eq!(prefs.palette, crate::preferences::Palette::Iris);
        assert_eq!(
            v.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            0
        );
    });
    click(cx, window, ("nav", Panel::Words as usize));
    assert_eq!(
        cx.update(|cx| view.read(cx).route.clone()),
        Route::Main(Panel::Words)
    );
}

#[gpui_kit::test]
fn overview_shortcuts_open_the_selected_panel(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    for panel in [Panel::Dictionary, Panel::Mistakes, Panel::Skills] {
        click(cx, window, ("shortcut", panel as usize));
        cx.update(|cx| {
            let s = view.read(cx);
            assert_eq!(s.route, Route::Main(panel));
            assert!(s.error.is_none());
        });
    }
}

#[gpui_kit::test]
fn minimum_window_keeps_the_first_review_actions_in_view(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open_at(cx, dir.path(), 820., 580.);
    click(cx, window, "flip");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        for bounds in [w.find("flip").bounds(), w.find(("grade", 3usize)).bounds()] {
            assert!(bounds.bottom() <= w.viewport_size().height, "{bounds:?}");
            assert!(bounds.right() <= w.viewport_size().width, "{bounds:?}");
        }
        assert!(w.try_find("plan-shortcut").is_none());
    })
    .unwrap();
    click(cx, window, "toggle-tutor");
    click(cx, window, "toggle-tutor");
    cx.update(|cx| assert!(view.read(cx).flipped));
}

#[gpui_kit::test]
fn leaving_review_releases_the_global_banner(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("nav", Panel::Words as usize));
    cx.update(|cx| {
        assert_eq!(view.read(cx).route, Route::Main(Panel::Words));
        for path in [crate::ui::icons::RIDGE, crate::ui::icons::RIDGE_HD] {
            assert!(
                !gpui_kit::ImageSource::from(path).is_asset_cached(cx),
                "review texture pinned in the application cache: {path}"
            );
        }
    });
}
