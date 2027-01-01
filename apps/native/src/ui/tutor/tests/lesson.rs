use super::*;
mod adaptive;
mod records;
mod writing;

#[gpui_kit::test]
fn mini_lesson_mode_keeps_existing_draft_and_waits_for_send(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "ask-card");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let p = pane.read(cx);
            assert!(p.task.is_none() && p.state.turns.is_empty());
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    let original = draft(cx);
    assert!(!original.is_empty());
    click(cx, window, "lesson-mode");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("lesson-plan").is_some());
    })
    .unwrap();
    assert_eq!(original, draft(cx));
    click(cx, window, "lesson-mode");
    assert_eq!(original, draft(cx));
}
use super::super::{Pane, lesson};
use gpui_kit::Entity;
use lexdistill_agent::tutor::{Snapshot, Turn};
use lexdistill_runtime::{OWNER, tutor::Report};
use uuid::Uuid;

const RESPONSE: &str = r#"{"title":"在咖啡店点餐","items":[{"focus":"辨认词义","question":"菜单上的 still water 指哪一种水？","choices":["气泡水","无气泡的水","热水"],"correct":1,"explanation":"still 在这里指不含气泡，与 sparkling 相对。"},{"focus":"选择搭配","question":"Could I have a ___ of water?","choices":["glass","piece","pair"],"correct":0,"explanation":"a glass of water 表示一杯水。"},{"focus":"情境应用","question":"怎样礼貌地再要一杯水？","choices":["Give me that.","You need more.","Could I have another glass, please?"],"correct":2,"explanation":"Could I have…? 加 please 适合礼貌地提出请求。"}]}"#;

fn reply(cx: &mut TestAppContext, pane: &Entity<Pane>, id: Uuid, answer: &str, cancelled: bool) {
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
                            question: lesson::request(p.lang, "water"),
                            answer: answer.into(),
                            cancelled,
                        }],
                        ..Default::default()
                    },
                },
                cx,
            );
        })
    });
    cx.run_until_parked();
}

#[gpui_kit::test]
fn mini_lesson_local_attempt_retry_and_confirmed_card(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let db = rusqlite::Connection::open(dir.path().join("lexdistill.db")).unwrap();
    let count = || {
        db.query_row("SELECT count(*) FROM flashcards", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    let initial = count();
    let id = Uuid::new_v4();
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, window, ("lesson-start", 0usize));
    click(cx, window, "lesson-check");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("lesson-next").is_none());
    })
    .unwrap();
    for (i, choice) in [0usize, 0, 2].into_iter().enumerate() {
        click(cx, window, ("lesson-choice", choice));
        click(cx, window, "lesson-check");
        if i == 0 {
            click(cx, window, "lesson-back");
            reply(cx, &pane, id, RESPONSE, false);
            click(cx, window, ("lesson-start", 0usize));
        }
        click(cx, window, "lesson-next");
    }
    assert_eq!(count(), initial);
    click(cx, window, ("answer-card", 0usize));
    click(cx, window, "cancel-answer-card");
    assert_eq!(count(), initial);
    click(cx, window, ("answer-card", 0usize));
    click(cx, window, "save-answer-card");
    assert_eq!(count(), initial + 1);
    let back: String = db
        .query_row(
            "SELECT back FROM flashcards WHERE front LIKE '%still water%'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(back.contains("无气泡的水") && !back.contains("glass") && !back.contains("correct"));
    click(cx, window, "lesson-retry");
    click(cx, window, ("lesson-choice", 1usize));
    click(cx, window, "lesson-check");
    click(cx, window, "lesson-next");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("lesson-retry").is_none());
    })
    .unwrap();
    click(cx, window, "lesson-back");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.state.turns.len(), 1);
        assert!(p.task.is_none());
        assert_eq!(
            view.read(cx)
                .loaded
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
fn mini_lesson_rejects_incomplete_and_cancelled_answers_and_recovers_goal(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    for (answer, cancelled) in [
        (RESPONSE.to_string(), true),
        (RESPONSE.replace("\"correct\":1", "\"correct\":3"), false),
        (RESPONSE.replace("热水", "气泡水"), false),
        (
            RESPONSE.replace("\"title\":", "\"action\":\"save\",\"title\":"),
            false,
        ),
        ("{".into(), false),
    ] {
        reply(cx, &pane, Uuid::new_v4(), &answer, cancelled);
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            assert!(w.try_find(("lesson-start", 0usize)).is_none());
            assert!(w.try_find(("answer-card", 0usize)).is_none());
        })
        .unwrap();
    }
    click(cx, window, ("lesson-revise", 0usize));
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "water");
        assert!(p.mode == super::super::Mode::Lesson && p.task.is_none());
    });
}

#[gpui_kit::test]
fn mini_lesson_stale_turn_and_unrequested_json_never_open_a_lesson(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let id = Uuid::new_v4();
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, window, ("lesson-start", 0usize));
    click(cx, window, ("lesson-choice", 1usize));
    reply(cx, &pane, Uuid::new_v4(), RESPONSE, false);
    cx.update(|cx| assert!(pane.read(cx).lessons.active.is_none()));
    use crate::ui::Language;
    for text in [
        "普通提问".to_string(),
        lesson::request(Language::Ja, "みず"),
        lesson::request(Language::Ko, "물"),
    ] {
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
                                question: text,
                                answer: RESPONSE.to_owned(),
                                cancelled: false,
                            }],
                            ..Default::default()
                        },
                    },
                    cx,
                );
            })
        });
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            assert!(w.try_find(("lesson-start", 0usize)).is_none());
            assert!(w.try_find(("answer-card", 0usize)).is_some());
        })
        .unwrap();
    }
}

#[gpui_kit::test]
fn mini_lesson_oversize_is_rejected_before_dispatch_and_keeps_text(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, "lesson-mode");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let long = "a".repeat(16 * 1024);
    cx.update_window(window, |_, w, cx| {
        pane.update(cx, |p, cx| {
            p.editor
                .as_ref()
                .unwrap()
                .update(cx, |e, cx| e.set_value(long.clone(), w, cx));
            p.send(cx);
            assert!(p.draft_error.is_some() && p.task.is_none());
            assert_eq!(
                p.editor.as_ref().unwrap().read(cx).value().as_ref(),
                long.as_str()
            );
        });
    })
    .unwrap();
}

#[gpui_kit::test]
fn mini_lesson_followup_stages_only_the_checked_item_and_keeps_progress(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    reply(cx, &pane, Uuid::new_v4(), RESPONSE, false);
    click(cx, window, ("lesson-start", 0usize));
    click(cx, window, ("lesson-choice", 0usize));
    click(cx, window, "lesson-check");
    click(cx, window, "lesson-ask");
    cx.update(|cx| {
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value().to_string();
        assert!(
            text.contains("still water")
                && text.contains("我选了气泡水")
                && text.contains("无气泡的水")
        );
        assert!(!text.contains("glass") && !text.contains("correct"));
        assert!(p.mode == super::super::Mode::Chat && p.task.is_none() && p.state.turns.len() == 1);
    });
    click(cx, window, ("lesson-start", 0usize));
    click(cx, window, "lesson-next");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("lesson-ask").is_none());
        assert!(w.try_find("lesson-check").is_some());
    })
    .unwrap();
}
