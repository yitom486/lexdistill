use super::*;
mod commands;
use crate::ui::{Panel, Route};
use gpui_kit::AnyWindowHandle;
fn seen(cx: &mut TestAppContext, w: AnyWindowHandle, id: &'static str) -> bool {
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        w.try_find(id).is_some()
    })
    .unwrap()
}
fn type_request(cx: &mut TestAppContext, w: AnyWindowHandle, text: &str) {
    click(cx, w, "home-chat");
    cx.simulate_input(w, text);
    cx.run_until_parked();
    assert!(
        seen(cx, w, "local-preview"),
        "missing local preview for {text}"
    );
}

#[gpui_kit::test]
fn workspace_pick_question_needs_confirmation_and_keeps_unsent_answer(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    crate::tests::add_quiz(&dir.path().join("lexdistill.db"));
    type_request(cx, w, "帮我选一道题");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    assert!(seen(cx, w, "pick-open"));
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::Main(Panel::Review)));
    click(cx, w, "pick-cancel");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let p = pane.read(cx);
            assert!(p.task.is_none() && p.state.turns.is_empty());
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    assert_eq!(draft(cx), "帮我选一道题");
    click(cx, w, "local-preview");
    click(cx, w, "pick-open");
    assert!(draft(cx).is_empty());
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Question("native-fill-1".into()));
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            0
        );
    });
    cx.simulate_input(w, "my draft answer");
    cx.run_until_parked();
    cx.update_window(w, |_, w, cx| {
        pane.update(cx, |p, cx| {
            p.editor
                .clone()
                .unwrap()
                .update(cx, |e, cx| e.set_value("打开错题本", w, cx))
        })
    })
    .unwrap();
    cx.run_until_parked();
    click(cx, w, "local-preview");
    click(cx, w, "pick-open");
    assert_eq!(draft(cx), "打开错题本");
    cx.update(|cx| assert!(matches!(v.read(cx).route, Route::Question(_))));
}

#[gpui_kit::test]
fn workspace_pick_drops_stale_preview_and_can_return_to_chat(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    type_request(cx, w, "帮我选一个单词");
    click(cx, w, "local-preview");
    assert!(seen(cx, w, "pick-open"));
    click(cx, w, "pick-next");
    click(cx, w, ("language", 1usize));
    assert!(!seen(cx, w, "pick-open"));
    click(cx, w, ("language", 0usize));
    assert!(!seen(cx, w, "pick-open"));
    click(cx, w, "local-chat");
    assert!(seen(cx, w, "send"));
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value(),
            "帮我选一个单词"
        );
        assert!(p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn workspace_pick_quick_word_changes_before_opening_and_never_collects(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    let words = crate::words::wordlists(&path, crate::ui::Language::En).unwrap();
    let second = words
        .rows
        .iter()
        .filter(|row| {
            matches!(
                row.data,
                crate::workspace::RowData::Word {
                    collected: false,
                    ..
                }
            )
        })
        .nth(1)
        .unwrap()
        .title
        .clone();
    click(cx, w, "home-chat");
    click(cx, w, ("pick-starter", 0usize));
    click(cx, w, ("pick-choice", 1usize));
    click(cx, w, "pick-open");
    cx.update(|cx| {
        let app = v.read(cx);
        assert_eq!(app.selected_word(), Some(second.as_str()));
        assert!(
            app.tutors
                .selected()
                .unwrap()
                .read(cx)
                .state
                .turns
                .is_empty()
        );
    });
    let after = crate::words::wordlists(&path, crate::ui::Language::En).unwrap();
    assert!(after.rows.iter().any(|row| row.title == second
        && matches!(
            row.data,
            crate::workspace::RowData::Word {
                collected: false,
                ..
            }
        )));
    assert_eq!(
        crate::words::lookups(&path, crate::ui::Language::En)
            .unwrap()
            .total(),
        0
    );
}
#[gpui_kit::test]
fn workspace_pick_dictionary_is_read_only_and_empty_retry_preserves_request(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    type_request(cx, w, "重练一道错题");
    click(cx, w, "local-preview");
    assert!(!seen(cx, w, "pick-open"));
    click(cx, w, "pick-cancel");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    cx.update_window(w, |_, w, cx| {
        let e = pane.read(cx).editor.as_ref().unwrap().clone();
        assert_eq!(e.read(cx).value(), "重练一道错题");
        e.update(cx, |e, cx| e.set_value("查词 water", w, cx));
    })
    .unwrap();
    cx.run_until_parked();
    click(cx, w, "local-preview");
    click(cx, w, "pick-open");
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::Search("water".into())));
    assert_eq!(
        crate::words::lookups(&dir.path().join("lexdistill.db"), crate::ui::Language::En)
            .unwrap()
            .total(),
        0
    );
}
#[gpui_kit::test]
fn dictionary_practice_shortcut_keeps_the_active_search(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, w, Panel::Dictionary);
    cx.simulate_input(w, "water");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    click(cx, w, "practice-recent-words");
    click(cx, w, "recent-words-draft");
    let draft = cx.update(|cx| {
        let view = v.read(cx);
        assert_eq!(view.route, Route::Search("water".into()));
        let pane = view.tutors.selected().unwrap();
        let p = pane.read(cx);
        assert!(p.draft_error.is_none(), "{:?}", p.draft_error);
        assert!(p.mode == crate::ui::tutor::Mode::Lesson && p.pick.is_none());
        assert!(
            p.editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .contains("water")
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
        p.editor.as_ref().unwrap().read(cx).value().to_string()
    });
    // A second click must not append to, or silently replace, the first draft.
    click(cx, w, "practice-recent-words");
    click(cx, w, "recent-words-draft");
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        assert!(p.draft_error.is_some_and(|e| e.contains("草稿已有内容")));
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value().as_ref(),
            draft.as_str()
        );
    });
}

#[gpui_kit::test]
fn recent_dictionary_practice_previews_without_sending_or_changing_history(
    cx: &mut TestAppContext,
) {
    use crate::ui::Language;
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    let db = rusqlite::Connection::open(&path).unwrap();
    for (id, lang, word, gloss) in [
        ("a", "en", "breeze", "微风"),
        ("b", "en", "lantern", "灯笼"),
        ("c", "ko", "도서관", "图书馆"),
    ] {
        db.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at) VALUES(?1,?2,?3,json_array(?4),'test','test','2026-12-01T00:00:00.000Z')",rusqlite::params![id,lang,word,gloss]).unwrap();
    }
    for (lang, word, id) in [
        (Language::En, "breeze", "first"),
        (Language::En, "breeze", "second"),
        (Language::En, "lantern", "third"),
        (Language::Ko, "도서관", "fourth"),
    ] {
        crate::words::search_and_record(&path, lang, word, id).unwrap();
    }
    let request = "用最近查过的词出题";
    type_request(cx, w, request);
    click(cx, w, "local-preview");
    assert!(seen(cx, w, "recent-words-draft"));
    click(cx, w, "pick-cancel");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    cx.update(|cx| {
        assert_eq!(
            pane.read(cx).editor.as_ref().unwrap().read(cx).value(),
            request
        )
    });
    click(cx, w, "local-preview");
    click(cx, w, "recent-words-draft");
    cx.update(|cx| {
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert!(
            p.mode == crate::ui::tutor::Mode::Lesson
                && p.task.is_none()
                && p.state.turns.is_empty()
        );
        assert!(text.contains("微风") && text.contains("灯笼") && !text.contains("图书馆"));
        assert_eq!(text.matches("breeze").count(), 1);
        assert!(text.find("breeze").unwrap() < text.find("lantern").unwrap());
    });
    assert_eq!(
        db.query_row("SELECT count(*) FROM dictionary_search_history", [], |r| {
            r.get::<_, u32>(0)
        })
        .unwrap(),
        4
    );
}

#[test]
fn workspace_pick_rejects_ambiguous_requests_and_wrong_language() {
    use crate::{pick::Kind, ui::Language};
    for input in [
        "不要帮我选一道题",
        "翻译：打开错题本",
        "请帮我选一道题用英语怎么说",
        "打开 /tmp",
        "查词 ../secret",
        "帮我选一道题\n顺便提交",
        "打开设置",
        "帮我安排20分钟的学习",
    ] {
        assert!(Kind::parse(input).is_none(), "{input}");
    }
    let kana = Kind::parse("练习五十音").unwrap();
    assert!(
        kana.choices(std::path::Path::new(""), Language::Ko)
            .is_err()
    );
}
