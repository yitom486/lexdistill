use super::*;

#[gpui_kit::test]
fn letter_study_distinguishes_scripts_and_never_grades_playback(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    find_tool(cx, w, Panel::Lessons);
    click(cx, w, ("row", 0usize));
    for (i, example, other) in [(0usize, "朝", "アイス"), (104, "アイス", "朝")] {
        click(cx, w, ("row", i));
        cx.update(|cx| {
            let s = v.read(cx);
            let Some(Content::List(list)) = s.content() else {
                panic!()
            };
            let text = list
                .rows
                .iter()
                .map(|r| r.detail.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            assert!(
                text.contains(example) && !text.contains(other) && text.contains("下颌"),
                "{text}"
            );
        });
        click(cx, w, "speak");
        cx.update(|cx| assert!(v.read(cx).speech.editing()));
        click(cx, w, "cancel-voice");
        click(cx, w, "back");
        cx.update(|cx| {
            assert_eq!(
                v.read(cx)
                    .loaded
                    .as_ref()
                    .unwrap()
                    .progress
                    .daily_task
                    .quizzes_count,
                0
            )
        });
    }
}

#[gpui_kit::test]
fn letter_study_korean_coda_stays_selected_after_grading(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 2usize));
    find_tool(cx, w, Panel::Lessons);
    click(cx, w, ("row", 0usize));
    click(cx, w, ("letter-section", 2usize));
    click(cx, w, ("row", 41usize));
    cx.update(|cx| {
        let s = v.read(cx);
        let Some(Content::List(list)) = s.content() else {
            panic!()
        };
        assert!(list.rows[0].detail.contains("앙"));
    });
    click(cx, w, ("row", 0usize));
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        let s = v.read(cx);
        assert_eq!(s.route, Route::Alphabet);
        assert!(win.try_find(("row", 41usize)).is_some());
        assert!(win.try_find(("row", 7usize)).is_none());
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            1
        );
    })
    .unwrap();
}
