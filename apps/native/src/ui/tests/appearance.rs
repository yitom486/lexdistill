use super::*;

#[gpui_kit::test]
fn display_controls_preserve_the_current_study_session(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "flip");
    click(cx, window, "toggle-sidebar");
    click(cx, window, "compact-sidebar");
    click(cx, window, "toggle-mode");
    click(cx, window, "appearance");
    click(cx, window, ("palette", 2usize));
    cx.update(|cx| {
        let v = view.read(cx);
        assert!(v.flipped);
        assert!(v.error.is_none());
        assert_eq!(v.route, Route::Main(Panel::Review));
        let prefs = Preferences::load(dir.path()).unwrap();
        assert!(prefs.dark && prefs.compact_nav && prefs.pinned_nav);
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
    click(cx, window, "toggle-sidebar");
    click(cx, window, ("nav", Panel::Practice as usize));
    for panel in [Panel::Plans, Panel::Mistakes, Panel::Assessments] {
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
    find_tool(cx, window, Panel::Words);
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

#[gpui_kit::test]
fn workspace_tools_find_hidden_panels_without_resetting_review(cx: &mut TestAppContext) {
    use gpui_kit::component::WindowExt;
    let dir = tempfile::tempdir().unwrap();
    let (w, view) = open_at(cx, dir.path(), 820., 580.);
    click(cx, w, "flip");
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find(("nav", Panel::Assessments as usize)).is_none());
        assert!(win.try_find("all-tools").is_some());
    })
    .unwrap();
    cx.simulate_keystrokes(w, "ctrl-k");
    cx.run_until_parked();
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.has_active_dialog(cx));
    })
    .unwrap();
    cx.simulate_input(w, "999");
    cx.simulate_keystrokes(w, "enter escape escape");
    cx.run_until_parked();
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(!win.has_active_dialog(cx));
        assert!(view.read(cx).flipped);
    })
    .unwrap();
    click(cx, w, "toggle-sidebar");
    click(cx, w, "all-tools");
    cx.simulate_input(w, "测评题库");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    cx.update(|cx| assert_eq!(view.read(cx).route, Route::Main(Panel::Assessments)));
}

#[gpui_kit::test]
fn workspace_tools_keep_every_panel_reachable(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-sidebar");
    let panels = Panel::GROUPS
        .iter()
        .flat_map(|(_, group)| group.iter().copied());
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert_eq!(
            panels
                .clone()
                .filter(|p| w.try_find(("nav", *p as usize)).is_some())
                .count(),
            6
        );
        assert!(w.try_find("alphabet").is_none());
    })
    .unwrap();
    for panel in panels.chain([Panel::Settings]) {
        find_tool(cx, window, panel);
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            assert_eq!(view.read(cx).route, Route::Main(panel));
            assert!(view.read(cx).error.is_none());
            assert!(w.try_find(("nav", panel as usize)).is_some());
        })
        .unwrap();
    }
    for lang in [1usize, 2] {
        click(cx, window, ("language", lang));
        click(cx, window, "alphabet");
        cx.update(|cx| {
            assert_eq!(view.read(cx).route, Route::Alphabet);
            assert!(view.read(cx).error.is_none());
        });
        click(cx, window, ("nav", Panel::Review as usize));
        click(cx, window, "all-tools");
        cx.simulate_input(window, if lang == 1 { "假名" } else { "韩语字母" });
        cx.simulate_keystrokes(window, "enter");
        cx.run_until_parked();
        cx.update(|cx| assert_eq!(view.read(cx).route, Route::Alphabet));
        click(cx, window, ("nav", Panel::Review as usize));
    }
}

#[gpui_kit::test]
fn launchpad_opens_tools_without_a_permanent_rail(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, view) = open_at(cx, dir.path(), 820., 580.);
    click(cx, w, "flip");
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find(("nav", Panel::Review as usize)).is_none());
        assert!(win.try_find("all-tools").is_some());
    })
    .unwrap();
    click(cx, w, "all-tools");
    click(cx, w, ("tool-panel", Panel::Words as usize));
    cx.update(|cx| assert_eq!(view.read(cx).route, Route::Main(Panel::Words)));
    click(cx, w, "home");
    click(cx, w, "flip");
    click(cx, w, "toggle-sidebar");
    click(cx, w, "toggle-sidebar");
    cx.update(|cx| {
        assert!(view.read(cx).flipped);
        assert_eq!(view.read(cx).rail_width(), px(0.));
    });
}
