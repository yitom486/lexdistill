use super::*;
use uuid::Uuid;

#[gpui_kit::test]
fn enter_attempts_only_the_visible_draft_and_shift_enter_wraps(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    // Deliberately stale saved session: exercising the real submit path must
    // return a scope error without ever starting a provider.
    cx.update(|cx| {
        pane.update(cx, |p, _| {
            p.saved = Some(Uuid::new_v4());
        })
    });
    cx.simulate_keystrokes(window, "shift-enter");
    cx.simulate_input(window, "ねこ");
    cx.run_until_parked();
    let before = cx.update(|cx| editor.read(cx).value().to_string());
    assert!(before.ends_with("\nねこ"));
    cx.update(|cx| assert!(pane.read(cx).error.is_none()));
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
    cx.update(|cx| {
        assert_eq!(pane.read(cx).error, Some("当前回合已变化，请重新读取。"));
        assert_eq!(editor.read(cx).value().to_string(), before);
    });
}

#[gpui_kit::test]
fn composing_and_blank_drafts_do_not_submit(cx: &mut TestAppContext) {
    use gpui_kit::EntityInputHandler;
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    cx.update_window(window, |_, w, cx| {
        pane.update(cx, |p, _| p.saved = Some(Uuid::new_v4()));
        editor.update(cx, |field, cx| {
            field.set_value("  ", w, cx);
            field.focus(w, cx);
        });
    })
    .unwrap();
    cx.simulate_keystrokes(window, "enter");
    cx.update_window(window, |_, w, cx| {
        assert!(pane.read(cx).error.is_none());
        editor.update(cx, |field, cx| {
            assert_eq!(field.value(), "  ");
            field.replace_and_mark_text_in_range(None, "ni", Some(2..2), w, cx);
            assert!(field.is_composing());
        });
    })
    .unwrap();
    cx.simulate_keystrokes(window, "enter");
    cx.update(|cx| {
        assert!(pane.read(cx).error.is_none());
        assert!(editor.read(cx).is_composing());
    });
}

#[gpui_kit::test]
fn ask_word_prepares_only_the_chosen_word_and_preserves_the_draft(cx: &mut TestAppContext) {
    use crate::ui::{Content, Panel};
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    crate::ui::tests::find_tool(cx, window, Panel::Words);
    let words = cx.update(|cx| {
        let Some(Content::List(list)) = view.read(cx).content() else {
            panic!("missing words")
        };
        [list.rows[0].title.clone(), list.rows[1].title.clone()]
    });
    click(cx, window, ("ask-word", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    let draft = cx.update(|cx| editor.read(cx).value().to_string());
    assert!(draft.contains(words[0].as_str()) && !draft.contains(words[1].as_str()));
    cx.simulate_input(window, "例句");
    click(cx, window, ("ask-word", 1usize));
    cx.update(|cx| {
        let text = editor.read(cx).value().to_string();
        assert!(
            text.contains(&draft) && text.contains("例句") && text.contains(words[1].as_str()),
            "{text}"
        );
        assert!(pane.read(cx).state.turns.is_empty() && pane.read(cx).task.is_none());
    });
    click(cx, window, ("language", 0usize));
    cx.update(|cx| {
        let en = view.read(cx).tutors.selected().unwrap();
        assert!(
            en.read(cx)
                .editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .is_empty()
        );
    });
}

#[gpui_kit::test]
fn word_detail_sentence_uses_selected_term_and_keeps_typing_local(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    crate::ui::tests::find_tool(cx, window, crate::ui::Panel::Words);
    click(cx, window, ("entry", 0usize));
    click(cx, window, "word-next");
    let term = cx.update(|cx| view.read(cx).selected_word().unwrap().to_owned());
    click(cx, window, "word-sentence");
    cx.simulate_keystrokes(window, "left");
    cx.run_until_parked();
    cx.update(|cx| {
        let s = view.read(cx);
        assert_eq!(s.selected_word(), Some(term.as_str()));
        let pane = s.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert!(text.ends_with(&term) && text.contains("造句"));
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn dictionary_tutor_quotes_only_the_chosen_sense(cx: &mut TestAppContext) {
    use crate::ui::Panel;
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let db = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    for (pos, meaning) in [("n", "celestial path"), ("v", "move in an orbit")] {
        db.execute("INSERT INTO local_dictionary_entries(id,language,headword,part_of_speech,meanings_json,source_label,license_note,created_at)
        VALUES(?1,'en','orbit',?2,json_array(?3),'Open English WordNet','license','2026-12-01T00:00:00.000Z')",rusqlite::params![format!("oewn-2025:orbit-{pos}"),pos,meaning]).unwrap();
    }
    crate::ui::tests::find_tool(cx, w, Panel::Dictionary);
    cx.simulate_input(w, "orbit");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    let idx = cx.update(|cx| {
        let Some(crate::ui::Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        list.rows
            .iter()
            .position(|r| r.detail == "move in an orbit")
            .unwrap()
    });
    click(cx, w, ("ask-word", idx));
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(
            text.contains("动词") && text.contains("move in an orbit") && text.contains("中文"),
            "{text}"
        );
        assert!(!text.contains("celestial path"));
        assert!(p.state.turns.is_empty() && p.task.is_none());
    });
}
