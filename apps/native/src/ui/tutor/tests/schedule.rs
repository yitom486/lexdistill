use super::*;
use crate::ui::{Language, Panel, Route};

#[gpui_kit::test]
fn study_session_mode_preserves_goal_without_sending_or_navigating(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    click(cx, window, "toggle-tutor");
    click(cx, window, "schedule-mode");
    cx.simulate_input(window, "帮我安排今天 20 分钟的日语学习");
    cx.run_until_parked();
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("schedule-hint").is_some());
    })
    .unwrap();
    click(cx, window, "lesson-mode");
    click(cx, window, "schedule-mode");
    cx.update(|cx| {
        let app = view.read(cx);
        let pane = app.tutors.selected().unwrap();
        let p = pane.read(cx);
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value(),
            "帮我安排今天 20 分钟的日语学习"
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
        assert_eq!(app.route, Route::Main(Panel::Review));
    });
}
use super::super::{Pane, schedule};
use gpui_kit::Entity;
use lexdistill_agent::tutor::{Snapshot, Turn};
use lexdistill_runtime::{OWNER, tutor::Report};
use uuid::Uuid;
const VALID: &str = r#"{"language":"ja","minutes":20,"steps":[{"tool":"words","minutes":5,"task":"选三个生活用词，遮住释义说出中文。"},{"tool":"reading","minutes":7,"task":"读一段短文，找出表示时间的词。"},{"tool":"questions","minutes":5,"task":"独立答题，再核对解析。"},{"tool":"review","minutes":3,"task":"翻卡前先回忆读音和词义。"}]}"#;

fn proposal(cx: &mut TestAppContext, pane: &Entity<Pane>, answer: &str, cancelled: bool) {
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
                            id: Uuid::new_v4(),
                            question: schedule::request(p.lang, "20 分钟日语"),
                            answer: answer.into(),
                            cancelled,
                        }],
                        ..Default::default()
                    },
                },
                cx,
            );
            p.scroll.scroll_to_bottom();
        })
    });
    cx.run_until_parked();
}

#[gpui_kit::test]
fn study_session_needs_confirmation_and_navigates_only_on_user_action(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    proposal(cx, &pane, VALID, false);
    let route = |cx: &mut TestAppContext| cx.update(|cx| view.read(cx).route.clone());
    assert_eq!(route(cx), Route::Main(Panel::Review));
    click(cx, window, ("schedule-start", 0usize));
    assert_eq!(route(cx), Route::Main(Panel::Words));
    click(cx, window, ("entry", 0usize));
    cx.update(|cx| assert!(view.read(cx).selected_word().is_some()));
    click(cx, window, "word-back");
    click(cx, window, "schedule-pause");
    click(cx, window, "schedule-resume");
    click(cx, window, "schedule-next");
    assert_eq!(route(cx), Route::Main(Panel::Reading));
    click(cx, window, ("language", 0usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("schedule-next").is_none());
    })
    .unwrap();
    click(cx, window, ("language", 1usize));
    click(cx, window, "schedule-resume");
    click(cx, window, "schedule-next");
    assert_eq!(route(cx), Route::Main(Panel::Questions));
    click(cx, window, "schedule-next");
    assert_eq!(route(cx), Route::Main(Panel::Review));
    click(cx, window, "schedule-next");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("schedule-next").is_none());
        let app = view.read(cx);
        let stats = &app.loaded.as_ref().unwrap().progress.daily_task;
        assert_eq!(stats.cards_reviewed_count, 0);
        assert!(!app.tutors.open());
    })
    .unwrap();
}

#[gpui_kit::test]
fn study_session_rejects_unsafe_incomplete_and_other_language_plans(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 1usize));
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    for (invalid, cancelled) in [
        (VALID.to_owned(), true),
        (VALID.replace("words", "delete"), false),
        (VALID.replace("review", "reading"), false),
        (VALID.replace("ja", "ko"), false),
        (VALID.replace("20", "19"), false),
        (VALID.replace("20", "0"), false),
        (
            VALID.replace("\"steps\":", "\"action\":\"save\",\"steps\":"),
            false,
        ),
        ("{".to_owned(), false),
    ] {
        proposal(cx, &pane, &invalid, cancelled);
        cx.update_window(window, |_, w, cx| {
            w.render_frame(cx);
            assert!(w.try_find(("schedule-start", 0usize)).is_none());
            assert!(w.try_find(("answer-card", 0usize)).is_none());
        })
        .unwrap();
    }
    click(cx, window, ("schedule-revise", 0usize));
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.task.is_none());
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "20 分钟日语");
    });
}

#[gpui_kit::test]
fn study_session_keeps_unsent_answers_and_can_end_without_grading(cx: &mut TestAppContext) {
    use gpui_kit::{ScrollDelta, point, px};
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    proposal(cx, &pane, &VALID.replace("ja", "en"), false);
    click(cx, window, ("schedule-start", 0usize));
    click(cx, window, "schedule-next");
    click(cx, window, ("row", 0usize));
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        let y = w.find("choice-0-0").bounds().center().y;
        w.scroll(
            "workspace-scroll",
            ScrollDelta::Pixels(point(px(0.), px(340.) - y)),
            cx,
        );
    })
    .unwrap();
    click(cx, window, "choice-0-0");
    click(cx, window, "schedule-next");
    click(cx, window, "schedule-end");
    cx.update(|cx| {
        let app = view.read(cx);
        assert!(matches!(app.route, Route::Passage(_)));
        assert!(!app.answers[0].is_empty() && !app.show_results);
        assert!(app.schedules[0].is_none());
    });
}

#[gpui_kit::test]
fn study_session_supports_korean_letters_and_pauses_on_detour(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, ("language", 2usize));
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    proposal(
        cx,
        &pane,
        &VALID.replace("ja", "ko").replace("words", "alphabet"),
        false,
    );
    click(cx, window, ("schedule-start", 0usize));
    assert_eq!(cx.update(|cx| view.read(cx).route.clone()), Route::Alphabet);
    crate::ui::tests::find_tool(cx, window, Panel::Words);
    click(cx, window, "schedule-resume");
    assert_eq!(cx.update(|cx| view.read(cx).route.clone()), Route::Alphabet);
    click(cx, window, "schedule-end");
}

#[gpui_kit::test]
fn resume_workspace_confirmed_plan_returns_paused(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-schedule");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    proposal(cx, &pane, VALID, false);
    click(cx, w, ("schedule-start", 0usize));
    click(cx, w, "schedule-next");
    drop(pane);
    drop(v);
    cx.update_window(w, |_, w, _| w.remove_window()).unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        let s = v.read(cx);
        assert_eq!(s.route, Route::Main(Panel::Reading));
        assert!(w.try_find("schedule-resume").is_some() && !s.tutors.open());
    })
    .unwrap();
    click(cx, w, "schedule-resume");
    click(cx, w, "schedule-next");
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::Main(Panel::Questions)));
}

#[gpui_kit::test]
fn guided_session_practice_opens_real_material_and_stages_only_the_word(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-schedule");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    proposal(cx, &pane, VALID, false);
    click(cx, w, ("schedule-start", 0usize));
    click(cx, w, "schedule-practice");
    let term = cx.update(|cx| v.read(cx).selected_word().unwrap().to_owned());
    click(cx, w, "schedule-coach");
    cx.update(|cx| {
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(text.contains(&term) && text.contains("造句"));
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
    click(cx, w, "toggle-tutor");
    click(cx, w, "schedule-next");
    click(cx, w, "schedule-practice");
    cx.update(|cx| assert!(matches!(v.read(cx).route, Route::Passage(_))));
}

#[gpui_kit::test]
fn guided_session_recap_counts_only_confirmed_ratings(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-schedule");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let review = r#"{"language":"en","minutes":5,"steps":[{"tool":"review","minutes":5,"task":"先回忆后翻卡。"}]}"#;
    proposal(cx, &pane, review, false);
    click(cx, w, ("schedule-start", 0usize));
    click(cx, w, "flip");
    click(cx, w, ("grade", 2usize));
    click(cx, w, "schedule-next");
    click(cx, w, "schedule-recap");
    cx.update(|cx| {
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(
            text.contains("复习评分 1 次") && !text.contains("water") && !text.contains("正确率")
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn guided_session_prefers_measured_weakness_and_restores_scores(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open(cx, dir.path());
    let lang = Language::En;
    crate::tests::add_quiz(&db);
    for _ in 0..2 {
        let q = crate::exercise::question(&db, lang, "native-fill-1").unwrap();
        q.submit(&db, lang, &crate::workspace::new_id(), "juice")
            .unwrap();
    }
    click(cx, w, "home-schedule");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    proposal(
        cx,
        &pane,
        r#"{"language":"en","minutes":5,"steps":[{"tool":"questions","minutes":5,"task":"复习薄弱词汇。"}]}"#,
        false,
    );
    click(cx, w, ("schedule-start", 0usize));
    click(cx, w, "schedule-practice");
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Question("native-fill-1".into()));
        assert!(s.notice.as_ref().is_some_and(|n| n.contains("薄弱项")));
    });
    cx.simulate_input(w, "juice");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    drop(pane);
    drop(v);
    cx.update_window(w, |_, w, _| w.remove_window()).unwrap();
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "schedule-resume");
    click(cx, w, "schedule-practice");
    cx.simulate_input(w, "water");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    click(cx, w, "schedule-next");
    click(cx, w, ("language", 1usize));
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("schedule-recap").is_none());
    })
    .unwrap();
    click(cx, w, ("language", 0usize));
    click(cx, w, "schedule-recap");
    cx.update(|cx| {
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        let text = p.editor.as_ref().unwrap().read(cx).value();
        assert!(
            text.contains("练习答对 1 / 2") && !text.contains("juice") && !text.contains("water"),
            "{text}"
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}

#[gpui_kit::test]
fn guided_session_permissions_only_shape_the_explicit_plan(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-schedule");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let goal = "我今天只有 20 分钟，帮我练日语";
    cx.simulate_input(w, goal);
    cx.run_until_parked();
    for enabled in [false, true, false] {
        cx.update(|cx| {
            let p = pane.read(cx);
            assert_eq!(p.learning, enabled);
            let draft = p.editor.as_ref().unwrap().read(cx).value();
            let request = p
                .mode
                .message(p.lang, draft.to_string(), p.learning)
                .unwrap();
            assert_eq!(schedule::goal(p.lang, &request), Some(goal));
            assert_eq!(schedule::goal(Language::Ko, &request), None);
            assert_eq!(request.contains("weak_skills"), enabled);
            assert_eq!(request.contains("due_cards"), enabled);
            assert!(p.state.turns.is_empty() && p.task.is_none());
        });
        click(cx, w, "learning");
    }
}

#[gpui_kit::test]
fn guided_session_timed_chat_can_stay_a_plain_question(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-chat");
    let goal = "我今天只有 20 分钟，帮我练日语";
    cx.simulate_input(w, goal);
    cx.run_until_parked();
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("schedule-hint").is_some(),
            "timed request has no plan preview"
        );
    })
    .unwrap();
    click(cx, w, "schedule-mode");
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("schedule-hint").is_none());
        let pane = v.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        assert!(p.task.is_none() && p.state.turns.is_empty() && !p.learning);
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), goal);
    })
    .unwrap();
}

#[gpui_kit::test]
fn workspace_pick_step_without_starting_timer_or_consuming_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-chat");
    cx.simulate_input(w, "保留这段草稿");
    cx.run_until_parked();
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let plan = r#"{"language":"ja","minutes":5,"steps":[{"tool":"alphabet","minutes":5,"task":"认读五十音。"}]}"#;
    proposal(cx, &pane, plan, false);
    click(cx, w, ("schedule-material", 0usize));
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::Main(Panel::Review)));
    click(cx, w, "pick-open");
    cx.update(|cx| {
        let app = v.read(cx);
        assert!(matches!(app.route, Route::Letter(_)));
        assert!(app.schedules.iter().all(Option::is_none));
        let p = pane.read(cx);
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "保留这段草稿");
        assert_eq!(p.state.turns.len(), 1);
    });
}

#[gpui_kit::test]
fn workspace_pick_rejects_replaced_plan(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, ("language", 1usize));
    click(cx, w, "home-chat");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let plan = r#"{"language":"ja","minutes":5,"steps":[{"tool":"words","minutes":5,"task":"查看词义。"}]}"#;
    proposal(cx, &pane, plan, false);
    click(cx, w, ("schedule-material", 0usize));
    proposal(cx, &pane, plan, true);
    click(cx, w, "pick-open");
    cx.update(|cx| {
        assert_eq!(v.read(cx).route, Route::Main(Panel::Review));
        assert!(pane.read(cx).draft_error.is_some());
    });
}
