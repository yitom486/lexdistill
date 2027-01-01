use super::*;

#[gpui_kit::test]
fn core_pack_install_browse_search_and_collect_offline(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    find_tool(cx, w, Panel::Words);
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(
            win.try_find("install-core").is_some(),
            "missing offline core pack"
        );
    })
    .unwrap();
    click(cx, w, "install-core");
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.error.is_none(), "{:?}", s.error);
        assert!(matches!(s.content(),Some(Content::List(l)) if l.rows.len()==152));
    });
    click(cx, w, ("core-topic", 1usize));
    cx.update(|cx| {
        let s = v.read(cx);
        let Some(Content::List(list)) = s.content() else {
            panic!()
        };
        let (_, _, mut page) = s.page_rows(list);
        let airport = page.next().unwrap().1;
        assert_eq!(airport.title, "airport");
        assert!(airport.note.contains("出行与交通"), "{}", airport.note);
        assert_eq!(page.count() + 1, 16);
    });
    click(cx, w, ("entry", 40usize));
    click(cx, w, "word-back");
    find_tool(cx, w, Panel::Dictionary);
    cx.simulate_input(w, "airport");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    cx.update(|cx| {
        let s = v.read(cx);
        let Some(Content::List(list)) = s.content() else {
            panic!()
        };
        assert_eq!(list.rows[0].detail, "机场");
    });
    click(cx, w, ("row", 0usize));
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(s.error.is_none());
        let Some(Content::List(l)) = s.content() else {
            panic!()
        };
        assert!(
            l.rows[0].actions.is_empty(),
            "lookup still offers to collect the saved word"
        );
    });
    drop(v);
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    find_tool(cx, w, Panel::Words);
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find("install-core").is_none());
        let s = v.read(cx);
        let Some(Content::List(l)) = s.content() else {
            panic!()
        };
        assert!(
            l.rows
                .iter()
                .any(|r| r.title == "airport" && r.actions.is_empty())
        );
    })
    .unwrap();
    click(cx, w, ("language", 2usize));
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find("install-core").is_some());
        assert!(matches!(v.read(cx).content(),Some(Content::List(l)) if l.rows.len()==24));
    })
    .unwrap();
}
