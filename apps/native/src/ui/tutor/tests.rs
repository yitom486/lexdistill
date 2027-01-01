mod drill;
mod lesson;
mod memory;
mod pacing;
mod pick;
mod schedule;
mod today;
mod weekly;

use super::super::tests::{click, open};
use gpui_kit::{AppContext, TestAppContext, test::TestWindowExt};

#[gpui_kit::test]
fn example_is_an_unsent_draft_and_survives_theme_and_language_changes(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    cx.simulate_input(window, "water");
    cx.run_until_parked();
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let pane = view.read(cx).tutors.selected().unwrap();
            let p = pane.read(cx);
            assert!(p.state.turns.is_empty() && !p.running() && p.task.is_none());
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    let text = draft(cx);
    assert!(text.ends_with("water") && text != "water");
    click(cx, window, "toggle-mode");
    click(cx, window, "toggle-sidebar");
    click(cx, window, "toggle-tutor");
    click(cx, window, "toggle-tutor");
    assert_eq!(draft(cx), text);
    click(cx, window, ("language", 1usize));
    assert_eq!(draft(cx), "");
    click(cx, window, ("language", 0usize));
    assert_eq!(draft(cx), text);
    assert!(!dir.path().join("tutor-en.json").exists());
}

#[gpui_kit::test]
fn expanding_tutor_preserves_the_same_draft_and_study_session(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    for expanded in [true, false] {
        click(cx, window, "expand-tutor");
        cx.update_window(window, |_, w, cx| {
            let s = view.read(cx);
            assert_eq!(s.tutor_fills_body(w), expanded);
            let active = s.tutors.selected().unwrap();
            assert_eq!(active.entity_id(), pane.entity_id());
            assert_eq!(
                active.read(cx).editor.as_ref().unwrap().entity_id(),
                editor.entity_id()
            );
            assert!(!active.read(cx).running());
            assert!(s.loaded.is_some());
        })
        .unwrap();
    }
}

#[test]
fn scroll_follows_only_when_the_reader_is_near_the_end() {
    use super::live::near_bottom;
    use gpui_kit::px;
    assert!(near_bottom(px(0.), px(0.)));
    assert!(near_bottom(px(-199.), px(200.)));
    assert!(!near_bottom(px(-70.), px(200.)));
}

#[gpui_kit::test]
fn delayed_markdown_layout_follows_the_tail_until_the_reader_scrolls_up(cx: &mut TestAppContext) {
    use super::{live::LiveAnswer, live::near_bottom};
    use gpui_kit::{component::text::TextViewState, point, px};
    use lexdistill_agent::tutor::Turn;
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let source = "Water the plants. 给植物浇水。\n\n".repeat(32);
    let (doc, scroll) = cx.update(|cx| {
        pane.update(cx, |p, cx| {
            let id = uuid::Uuid::new_v4();
            p.state.turns.push(Turn {
                id,
                question: "water".into(),
                answer: source.clone(),
                cancelled: false,
            });
            let doc = cx.new(|cx| TextViewState::markdown("", cx));
            p.documents.push(doc.clone());
            p.live = Some(cx.new(|_| LiveAnswer::new(pane.downgrade(), id, source.len())));
            cx.notify();
            (doc, p.scroll.clone())
        })
    });
    let layout = |cx: &mut TestAppContext, text: &str| {
        cx.update(|cx| doc.update(cx, |d, cx| d.set_text(text, cx)));
        cx.run_until_parked();
        cx.update_window(window, |_, w, cx| w.render_frame(cx))
            .unwrap();
    };
    // The view has already submitted the whole source. The parser commits
    // the new layout later, without any new bytes from the service.
    layout(cx, "");
    assert_eq!(scroll.max_offset().y, px(0.));
    layout(cx, &source);
    assert!(scroll.max_offset().y > px(50.));
    assert!(near_bottom(scroll.offset().y, scroll.max_offset().y));
    scroll.set_offset(point(px(0.), px(-25.)));
    layout(cx, &source.repeat(2));
    assert_eq!(scroll.offset().y, px(-25.));
    click(cx, window, "jump-latest");
    layout(cx, &source.repeat(3));
    assert!(near_bottom(scroll.offset().y, scroll.max_offset().y));
}

#[gpui_kit::test]
fn markdown_document_keeps_its_identity_and_discards_a_retracted_reply(cx: &mut TestAppContext) {
    use lexdistill_agent::tutor::{Snapshot, Turn};
    use lexdistill_runtime::{OWNER, tutor::Report};
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let first = uuid::Uuid::new_v4();
    let replace = |cx: &mut TestAppContext, id, source: &str| {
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
                                question: "water".into(),
                                answer: source.into(),
                                cancelled: false,
                            }],
                            ..Default::default()
                        },
                    },
                    cx,
                );
                p.documents[0].clone()
            })
        })
    };
    let read = |cx: &mut TestAppContext,
                doc: &gpui_kit::Entity<gpui_kit::component::text::TextViewState>| {
        cx.run_until_parked();
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            doc.read(cx).rendered_text().as_str().to_owned()
        })
        .unwrap()
    };
    let doc = replace(cx, first, "## Water\n\n**水**");
    let body = read(cx, &doc);
    assert!(
        body.contains("Water")
            && body.contains('水')
            && !body.contains("##")
            && !body.contains("**"),
        "{body:?}"
    );
    let same = replace(cx, first, "## Water\n\n**水** / `물`");
    assert_eq!(doc.entity_id(), same.entity_id());
    assert!(read(cx, &doc).contains('물'));
    let empty = replace(cx, first, "");
    assert!(read(cx, &empty).is_empty());
    let next = replace(cx, uuid::Uuid::new_v4(), "again");
    assert_ne!(doc.entity_id(), next.entity_id());
    assert_eq!(read(cx, &next).trim(), "again");
}

#[gpui_kit::test]
fn hidden_tutor_releases_presentations_even_for_a_late_reply(cx: &mut TestAppContext) {
    use lexdistill_agent::tutor::{Snapshot, Turn};
    use lexdistill_runtime::{OWNER, tutor::Report};
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    let id = uuid::Uuid::new_v4();
    let deliver = |cx: &mut TestAppContext| {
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
                                question: "water".into(),
                                answer: "## 词义\n\n**水**".into(),
                                cancelled: false,
                            }],
                            ..Default::default()
                        },
                    },
                    cx,
                )
            })
        })
    };
    deliver(cx);
    let old = cx.update(|cx| pane.read(cx).documents[0].downgrade());
    click(cx, window, "toggle-tutor");
    let released = |cx: &mut TestAppContext| {
        cx.run_until_parked();
        cx.update(|cx| {
            let hidden = pane.read(cx);
            assert!(!hidden.visible);
            assert!(
                hidden.documents.is_empty(),
                "hidden tutor retained Markdown"
            );
            assert!(old.upgrade().is_none());
            assert!(
                hidden.state.turns.is_empty(),
                "hidden tutor retained the UI snapshot"
            );
            assert_eq!(
                hidden.editor.as_ref().unwrap().entity_id(),
                editor.entity_id()
            );
            assert!(!editor.read(cx).value().is_empty());
        });
    };
    released(cx);
    deliver(cx);
    released(cx);
}

mod actions;
mod keyboard;

#[gpui_kit::test]
fn resume_workspace_home_focus_and_word_prompts(cx: &mut TestAppContext) {
    use super::Mode;
    use crate::ui::{Panel, tests::find_tool};
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    for (button, mode) in [
        ("home-schedule", Mode::Schedule),
        ("home-lesson", Mode::Lesson),
        ("home-chat", Mode::Chat),
    ] {
        click(cx, w, button);
        cx.simulate_input(w, "go");
        cx.run_until_parked();
        cx.update(|cx| {
            let pane = v.read(cx).tutors.selected().unwrap();
            let p = pane.read(cx);
            assert!(p.mode == mode && p.task.is_none() && p.state.turns.is_empty());
            assert!(p.editor.as_ref().unwrap().read(cx).value().ends_with("go"));
        });
        click(cx, w, "toggle-tutor");
    }
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-schedule");
    click(cx, w, "toggle-tutor");
    find_tool(cx, w, Panel::Words);
    click(cx, w, ("entry", 0usize));
    for (button, expected) in [
        ("word-examples", "例句"),
        ("word-pairs", "搭配"),
        ("word-forms", "假名"),
        ("word-roleplay", "扮演"),
    ] {
        click(cx, w, button);
        cx.update(|cx| {
            let s = v.read(cx);
            let pane = s.tutors.selected().unwrap();
            let p = pane.read(cx);
            assert!(p.task.is_none() && p.state.turns.is_empty());
            let text = p.editor.as_ref().unwrap().read(cx).value();
            assert!(p.mode == Mode::Chat);
            assert!(
                text.contains(expected)
                    && text.contains(s.selected_word().unwrap())
                    && !text.contains("go")
            );
        });
    }
}

#[gpui_kit::test]
fn resume_workspace_saved_chat_reads_only_local_history(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("tutor-en.json");
    let history=serde_json::json!({
        "version":1,"owner":lexdistill_runtime::OWNER,"language":"en","session":"mock-saved-id",
        "pending":false,"turns":[{"id":uuid::Uuid::new_v4(),"question":"saved question","answer":"saved answer","cancelled":false}]
    }).to_string();
    std::fs::write(&file, &history).unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    click(cx, w, "saved");
    cx.update(|cx| {
        assert!(
            v.read(cx)
                .tutors
                .selected()
                .unwrap()
                .read(cx)
                .saved
                .is_some()
        )
    });
    drop(v);
    cx.update_window(w, |_, w, _| w.remove_window()).unwrap();
    cx.run_until_parked();
    let snapshot = std::fs::read_to_string(dir.path().join("native-workspace.json")).unwrap();
    assert!(!snapshot.contains("saved question") && !snapshot.contains("saved answer"));
    let (_, v) = open(cx, dir.path());
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        assert!(
            p.saved.is_some() && !p.running() && p.task.is_none(),
            "{:?}",
            p.error
        );
        assert_eq!(p.state.turns.len(), 1);
        assert_eq!(p.state.turns[0].answer, "saved answer");
    });
    assert_eq!(std::fs::read_to_string(&file).unwrap(), history);
}

#[gpui_kit::test]
fn study_memory_stages_only_counts_without_overwriting_or_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    cx.update(|cx| {
        assert_eq!(
            v.read(cx)
                .loaded
                .as_ref()
                .unwrap()
                .progress
                .daily_task
                .cards_reviewed_count,
            1
        )
    });
    click(cx, w, "memory-plan");
    let draft = |cx: &mut TestAppContext, conflict: bool| {
        cx.update(|cx| {
            let pane = v.read(cx).tutors.selected().unwrap();
            let p = pane.read(cx);
            assert!(p.mode == super::Mode::Schedule);
            assert!(p.task.is_none() && p.state.turns.is_empty() && !p.learning);
            assert_eq!(p.draft_error.is_some(), conflict);
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    let before = draft(cx, false);
    assert!(
        before.contains("复习 1 次") && !before.contains("water"),
        "{before}"
    );
    click(cx, w, "toggle-tutor");
    click(cx, w, "memory-plan");
    assert_eq!(draft(cx, true), before);
}
