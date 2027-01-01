use super::*;
use crate::ui::{Content, Panel};
use gpui_kit::{point, px};
use lexdistill_agent::tutor::{Snapshot, Turn};
use lexdistill_runtime::{OWNER, tutor::Report};
use uuid::Uuid;

#[gpui_kit::test]
fn review_quotes_only_the_front_and_never_grades(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let (front, back) = cx.update(|cx| {
        let Some(Content::Review(q)) = view.read(cx).content() else {
            panic!()
        };
        let card = q.current.as_ref().unwrap();
        (card.front.clone(), card.back.clone())
    });
    click(cx, window, "ask-card");
    cx.update(|cx| {
        let app = view.read(cx);
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert!(text.contains(&front) && !text.contains(&back), "{text}");
        assert!(!app.flipped && p.state.turns.is_empty() && p.task.is_none());
        assert_eq!(
            app.loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            0
        );
    });
}

#[gpui_kit::test]
fn reading_selection_quotes_only_the_highlight(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Reading);
    click(cx, window, ("row", 0usize));
    let highlight = highlight_passage(cx, window, &view);
    click(cx, window, "ask-selection");
    cx.update(|cx| {
        let app = view.read(cx);
        let Some(Content::Passage(passage)) = app.content() else {
            panic!()
        };
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        let quoted = text.split_once('\n').unwrap().1;
        assert_eq!(quoted, highlight);
        assert!(
            quoted.chars().count() > 1
                && passage.body.contains(quoted)
                && quoted.len() < passage.body.len(),
            "{text}"
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
        assert!(app.answers.iter().all(String::is_empty));
    });
}

#[gpui_kit::test]
fn question_and_answer_actions_leave_the_original_turn_unchanged(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let (pane, id) = example_reply(cx, window, &view);
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            pane.read(cx)
                .editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .to_string()
        })
    };
    click(cx, window, ("revise-question", 0usize));
    assert_eq!(draft(cx), "原来的问题");
    cx.simulate_input(window, "补充");
    let changed = draft(cx);
    assert!(changed.contains("补充"));
    click(cx, window, ("quote-answer", 0usize));
    let full = draft(cx);
    assert!(
        full.contains(&changed) && full.contains("原来的回答"),
        "{full}"
    );
    click(cx, window, ("revise-question", 0usize));
    assert_eq!(draft(cx), full);
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.task.is_none() && p.state.turns.len() == 1);
        assert_eq!(p.state.turns[0].id, id);
        assert_eq!(p.state.turns[0].question, "原来的问题");
    });
}

#[gpui_kit::test]
fn reading_prompt_excludes_answers_and_preserves_the_attempt(cx: &mut TestAppContext) {
    use gpui_kit::ScrollDelta;
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Reading);
    click(cx, window, ("row", 0usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        let y = w.find(("ask-question", 0usize)).bounds().center().y;
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(320.) - y)),
            cx,
        );
    })
    .unwrap();
    click(cx, window, "choice-0-0");
    click(cx, window, ("ask-question", 0usize));
    cx.update(|cx| {
        let app = view.read(cx);
        let Some(Content::Passage(passage)) = app.content() else {
            panic!()
        };
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert_eq!(
            text.split_once('\n').unwrap().1,
            passage.questions[0].prompt
        );
        assert!(!app.answers[0].is_empty() && !app.show_results);
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn reading_body_quotes_no_questions_and_is_scoped(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Reading);
    click(cx, window, ("row", 0usize));
    click(cx, window, "ask-passage");
    cx.update(|cx| {
        let app = view.read(cx);
        let Some(Content::Passage(passage)) = app.content() else {
            panic!()
        };
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert_eq!(text.split_once('\n').unwrap().1, passage.body);
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
    click(cx, window, ("language", 1usize));
    cx.update(|cx| {
        let pane = view.read(cx).tutors.selected().unwrap();
        assert!(
            pane.read(cx)
                .editor
                .as_ref()
                .unwrap()
                .read(cx)
                .value()
                .is_empty()
        );
        assert!(view.read(cx).passage_selection.is_none());
    });
}

#[gpui_kit::test]
fn search_filters_by_question_or_reply_and_preserves_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let draft = cx.update(|cx| {
        pane.read(cx)
            .editor
            .as_ref()
            .unwrap()
            .read(cx)
            .value()
            .to_string()
    });
    cx.update(|cx| {
        pane.update(cx, |p, cx| {
            p.receive(
                Report {
                    persona: None,
                    saved_id: None,
                    learning: false,
                    user_id: OWNER,
                    language: p.lang,
                    state: Snapshot {
                        turns: [("WATER", "水"), ("咖啡", "Coffee"), ("ねこ", "猫")]
                            .into_iter()
                            .map(|(q, a)| Turn {
                                id: Uuid::new_v4(),
                                question: q.into(),
                                answer: a.into(),
                                cancelled: false,
                            })
                            .collect(),
                        ..Default::default()
                    },
                },
                cx,
            )
        })
    });
    let visible = |cx: &mut TestAppContext| {
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            (0..3usize)
                .filter(|i| w.try_find(("revise-question", *i)).is_some())
                .collect::<Vec<_>>()
        })
        .unwrap()
    };
    for (query, expected) in [
        ("water", vec![0]),
        ("coffee", vec![1]),
        ("猫", vec![2]),
        ("nothing", vec![]),
    ] {
        click(cx, window, "find-chat");
        cx.simulate_input(window, query);
        cx.run_until_parked();
        assert_eq!(visible(cx), expected);
        click(cx, window, "close-find");
        assert_eq!(visible(cx), vec![0, 1, 2]);
    }
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.state.turns.len(), 3);
        assert!(p.task.is_none());
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value().to_string(),
            draft
        );
    });
}

#[gpui_kit::test]
fn oversized_quotes_do_not_truncate_or_replace_the_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    let before = cx.update(|cx| editor.read(cx).value().to_string());
    cx.update_window(window, |_, w, cx| {
        view.update(cx, |s, cx| {
            s.stage_tutor(
                s.prefs.lang,
                crate::ui::tutor::Draft::Excerpt(&"猫".repeat(6000)),
                w,
                cx,
            )
        });
    })
    .unwrap();
    cx.update(|cx| {
        assert!(pane.read(cx).draft_error.unwrap().contains("16 KiB"));
        assert_eq!(editor.read(cx).value().to_string(), before);
    });
}

#[gpui_kit::test]
fn workspace_tools_offer_practice_without_sending_or_revealing(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "coach-hint");
    cx.update(|cx| {
        let app = view.read(cx);
        let Some(Content::Review(q)) = app.content() else {
            panic!()
        };
        let card = q.current.as_ref().unwrap();
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(text.contains(&card.front) && !text.contains(&card.back) && text.contains("线索"));
        assert!(!app.flipped && p.state.turns.is_empty() && p.task.is_none());
    });
    click(cx, window, "all-tools");
    cx.simulate_input(window, "造句");
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
    cx.update(|cx| {
        let app = view.read(cx);
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(text.contains("线索") && text.contains("造句"));
        assert!(!app.flipped && p.state.turns.is_empty() && p.task.is_none());
    });
}

fn example_reply(
    cx: &mut TestAppContext,
    window: gpui_kit::AnyWindowHandle,
    view: &gpui_kit::Entity<crate::ui::StudyApp>,
) -> (gpui_kit::Entity<super::super::Pane>, Uuid) {
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let id = Uuid::new_v4();
    cx.update(|cx| {
        pane.update(cx, |p, cx| {
            p.receive(
                Report {
                    persona: None,
                    saved_id: None,
                    learning: false,
                    user_id: OWNER,
                    language: p.lang,
                    state: Snapshot {
                        turns: vec![Turn {
                            id,
                            question: "原来的问题".into(),
                            answer: "原来的回答".into(),
                            cancelled: false,
                        }],
                        ..Default::default()
                    },
                },
                cx,
            )
        })
    });

    (pane, id)
}

#[gpui_kit::test]
fn answer_to_card_requires_review_and_preserves_the_active_card(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    let (window, view) = open(cx, dir.path());
    click(cx, window, "flip");
    let (pane, id) = example_reply(cx, window, &view);
    let current = cx.update(|cx| {
        let Some(Content::Review(q)) = view.read(cx).content() else {
            panic!()
        };
        q.current.as_ref().unwrap().id.clone()
    });
    let db = rusqlite::Connection::open(path).unwrap();
    let count = || {
        db.query_row("SELECT count(*) FROM flashcards", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let before = count();
    click(cx, window, ("revise-question", 0usize));
    click(cx, window, ("answer-card", 0usize));
    click(cx, window, "cancel-answer-card");
    assert_eq!(count(), before);
    click(cx, window, ("answer-card", 0usize));
    cx.simulate_keystrokes(window, "ctrl-a");
    cx.simulate_input(window, "编辑过的正面");
    cx.simulate_keystrokes(window, "enter");
    cx.run_until_parked();
    assert_eq!(count(), before);
    db.execute_batch("CREATE TRIGGER reject_card BEFORE INSERT ON flashcards BEGIN SELECT RAISE(ABORT, 'blocked'); END;").unwrap();
    click(cx, window, "save-answer-card");
    assert_eq!(count(), before);
    assert!(cx.update(|cx| pane.read(cx).card.is_some()));
    db.execute_batch("DROP TRIGGER reject_card;").unwrap();
    click(cx, window, "save-answer-card");
    click(cx, window, ("answer-card", 0usize));
    cx.update(|cx| assert!(pane.read(cx).card.is_none()));
    assert_eq!(count(), before + 1);
    let back: String = db
        .query_row(
            "SELECT back FROM flashcards WHERE language='en' AND front='编辑过的正面'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(back, "原来的回答");
    cx.update(|cx| {
        let app = view.read(cx);
        let Some(Content::Review(q)) = app.content() else {
            panic!()
        };
        assert!(app.flipped);
        assert_eq!(q.current.as_ref().unwrap().id, current);
        let p = pane.read(cx);
        assert_eq!(p.state.turns[0].id, id);
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "原来的问题");
        assert!(p.task.is_none());
    });
}

#[gpui_kit::test]
fn answer_to_card_rejects_a_missing_turn_and_another_language(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let (pane, _) = example_reply(cx, window, &view);
    let db = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    click(cx, window, ("answer-card", 0usize));
    click(cx, window, ("language", 1usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("save-answer-card").is_none());
    })
    .unwrap();
    // The test-only snapshot has no backing session. Reopening reproduces a missing turn.
    click(cx, window, ("language", 0usize));
    click(cx, window, "save-answer-card");
    cx.update(|cx| assert!(pane.read(cx).card.is_some()));
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM flashcards WHERE back='原来的回答'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[gpui_kit::test]
fn workspace_tools_discuss_only_the_passage_and_leave_choices_in_place(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Reading);
    click(cx, window, ("row", 0usize));
    cx.update(|cx| view.update(cx, |app, _| app.answers[0] = "unsent answer".into()));
    click(cx, window, "coach-discuss");
    cx.update(|cx| {
        let app = view.read(cx);
        let Some(Content::Passage(p)) = app.content() else {
            panic!()
        };
        let pane = app.tutors.selected().unwrap();
        let text = pane.read(cx).editor.as_ref().unwrap().read(cx).value();
        assert!(text.ends_with(&p.body) && !text.contains("unsent answer"));
        assert_eq!(app.answers[0], "unsent answer");
        assert!(pane.read(cx).state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn launchpad_asks_with_only_the_chosen_context(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let (front, back) = cx.update(|cx| {
        let Some(Content::Review(q)) = view.read(cx).content() else {
            panic!()
        };
        let card = q.current.as_ref().unwrap();
        (card.front.clone(), card.back.clone())
    });
    click(cx, window, "all-tools");
    cx.simulate_input(window, "帮我写一段对话");
    click(cx, window, "ask-plain");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    cx.update(|cx| {
        assert_eq!(
            pane.read(cx).editor.as_ref().unwrap().read(cx).value(),
            "帮我写一段对话"
        )
    });
    cx.simulate_keystrokes(window, "ctrl-k");
    cx.run_until_parked();
    cx.simulate_input(window, "换个场景再练一次");
    click(cx, window, "ask-with-source");
    cx.update(|cx| {
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(text.starts_with("帮我写一段对话") && text.contains("换个场景再练一次"));
        assert!(text.contains(&front) && !text.contains(&back));
        assert!(p.state.turns.is_empty() && p.task.is_none() && !view.read(cx).flipped);
    });
}

fn highlight_passage(
    cx: &mut TestAppContext,
    window: gpui_kit::AnyWindowHandle,
    view: &gpui_kit::Entity<crate::ui::StudyApp>,
) -> String {
    let highlight = cx
        .update_window(window, |_, w, cx| {
            w.render_frame(cx);
            let b = w.find("reading-body").bounds();
            let start = b.origin + point(px(2.), px(12.));
            w.drag(start, start + point(px(88.), px(0.)), cx);
            w.render_frame(cx);
            let selected = gpui_kit::base::TextSelection::selected_text(w, cx);
            assert!(!selected.trim().is_empty(), "drag failed at {b:?}");
            selected.trim().to_string()
        })
        .unwrap();
    cx.run_until_parked();
    cx.update(|cx| {
        assert!(
            view.read(cx).passage_selection.as_ref().unwrap().active(cx),
            "no scoped excerpt"
        )
    });

    highlight
}

#[gpui_kit::test]
fn launchpad_preserves_a_selected_phrase_for_a_custom_question(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    crate::ui::tests::find_tool(cx, window, Panel::Reading);
    click(cx, window, ("row", 0usize));
    let phrase = highlight_passage(cx, window, &view);
    cx.simulate_keystrokes(window, "ctrl-k");
    cx.run_until_parked();
    cx.simulate_input(window, "能换一种表达吗");
    click(cx, window, "ask-with-source");
    cx.simulate_input(window, "？");
    cx.update(|cx| {
        let app = view.read(cx);
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert_eq!(
            text.to_string(),
            format!("能换一种表达吗\n选段：{phrase}？")
        );
        assert!(p.state.turns.is_empty() && p.task.is_none());
    });
}

#[gpui_kit::test]
fn launchpad_keeps_text_when_draft_is_full(cx: &mut TestAppContext) {
    use gpui_kit::component::WindowExt;
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    cx.update_window(window, |_, w, cx| {
        editor.update(cx, |f, cx| f.set_value("a".repeat(16380), w, cx))
    })
    .unwrap();
    click(cx, window, "all-tools");
    cx.simulate_input(window, "我只想问一句");
    click(cx, window, "ask-plain");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.has_active_dialog(cx));
        assert!(w.try_find("ask-plain").is_some());
        assert_eq!(editor.read(cx).value().len(), 16380);
    })
    .unwrap();
}
