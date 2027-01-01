use super::*;
use crate::pick::{Kind, Target};
use crate::ui::Language::{self, En, Ja};
use std::path::Path;

fn next(path: &Path, lang: Language) -> (String, String) {
    let item = Kind::Today.choices(path, lang).unwrap().pop().unwrap();
    let Target::Lesson(brief) = item.target else {
        panic!("expected a lesson")
    };
    assert!(brief.contains(&item.title));
    (item.reason, brief)
}

fn record(path: &Path, id: u8, answers: &[usize]) {
    use lexdistill_storage::desktop::notebook::lessons::{Check, Lesson};
    crate::profile::load(path, Some(En)).unwrap();
    let db = lexdistill_runtime::catalog().unwrap();
    let now = lexdistill_runtime::now().unwrap() - 100;
    let lesson = Lesson {
        turn: [id; 16],
        signature: [id; 32],
        topic: "车站问路".into(),
        focuses: ["方位介词".into(), "时刻读法".into(), "礼貌问路".into()],
        solutions: [1, 1, 1],
    };
    for (i, choice) in answers.iter().copied().enumerate() {
        db.check_lesson(
            path,
            OWNER,
            En,
            &lesson,
            Check {
                step: i % 3,
                choice,
                expected_attempts: (i / 3) as u32,
            },
            now + i64::from(id) * 5 + i as i64,
        )
        .unwrap();
    }
}

#[test]
fn adaptive_lesson_needs_two_complete_first_try_wins_to_step_up() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    record(&db, 1, &[1, 1, 1]);
    record(&db, 2, &[1, 1]);
    assert!(!next(&db, En).1.contains("进阶"));
    record(&db, 3, &[1, 1, 1]);
    let (why, brief) = next(&db, En);
    assert!(
        why.contains("6 / 6") && brief.contains("进阶") && brief.contains("车站问路"),
        "{why} {brief}"
    );
    assert!(!brief.contains("6 / 6"));
    assert!(!next(&db, Ja).1.contains("车站问路"));
    record(&db, 4, &[0, 1, 1, 1]);
    let (why, brief) = next(&db, En);
    assert!(
        why.contains("重练") && brief.contains("同难度") && !brief.contains("进阶"),
        "{why} {brief}"
    );
}

#[test]
fn adaptive_lesson_narrows_repeated_misses_to_one_focus() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    record(&db, 1, &[0, 1, 1]);
    record(&db, 2, &[0, 1, 1]);
    let card = crate::study::queue(&db, En).unwrap().current.unwrap();
    let rating = card
        .rating_for(En, lexdistill_core::fsrs::Rating::Again)
        .unwrap();
    lexdistill_runtime::review::review_grade(&db, rating).unwrap();
    let (why, brief) = next(&db, En);
    assert!(
        why.contains("放慢")
            && brief.contains("方位介词")
            && brief.contains("三题只练")
            && !brief.contains(&card.front),
        "{why} {brief}"
    );
}

#[gpui_kit::test]
fn adaptive_lesson_goes_from_summary_to_local_preview_and_back(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let id = Uuid::new_v4();
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    finish(cx, w, [0, 1, 2]);
    click(cx, w, "lesson-followup");
    click(cx, w, "pick-cancel");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.lessons.active, Some(id));
        assert!(p.pick.is_none() && p.task.is_none() && p.state.turns.len() == 1);
    });
    click(cx, w, "lesson-followup");
    click(cx, w, "today-draft");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.lessons.active.is_none() && p.pick.is_none() && p.state.turns.len() == 1);
        let draft = p.editor.as_ref().unwrap().read(cx).value();
        assert!(
            draft.contains("三题只练") && !draft.contains("still water"),
            "{draft}"
        );
    });
}

fn finish(cx: &mut TestAppContext, w: gpui_kit::AnyWindowHandle, answers: [usize; 3]) {
    for answer in answers {
        click(cx, w, ("lesson-choice", answer));
        click(cx, w, "lesson-check");
        click(cx, w, "lesson-next");
    }
}

#[gpui_kit::test]
fn adaptive_lesson_never_uses_private_results(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    record(&path, 1, &[1, 1, 1]);
    let before = next(&path, En);
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    reply(cx, &pane, Uuid::new_v4(), RESPONSE, false);
    click(cx, w, ("lesson-once", 0usize));
    finish(cx, w, [1, 0, 2]);
    cx.update_window(w, |_, win, cx| {
        win.render_frame(cx);
        assert!(win.try_find("lesson-followup").is_none());
    })
    .unwrap();
    assert_eq!(next(&path, En), before);
}

#[gpui_kit::test]
fn adaptive_lesson_protects_an_existing_draft_on_edit_and_send(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "ask-card");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let original = cx.update(|cx| {
        pane.read(cx)
            .editor
            .as_ref()
            .unwrap()
            .read(cx)
            .value()
            .to_string()
    });
    assert!(!original.is_empty());
    let id = Uuid::new_v4();
    reply(cx, &pane, id, RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    finish(cx, w, [1, 0, 2]);
    click(cx, w, "lesson-followup");
    for action in ["today-draft", "today-generate"] {
        click(cx, w, action);
        cx.update(|cx| {
            let p = pane.read(cx);
            assert!(p.draft_error.is_some_and(|msg| msg.contains("草稿")));
            assert_eq!(
                p.editor.as_ref().unwrap().read(cx).value().as_ref(),
                original
            );
            assert_eq!(p.lessons.active, Some(id));
            assert!(p.task.is_none() && p.state.turns.len() == 1);
        });
    }
    click(cx, w, "pick-cancel");
    click(cx, w, "lesson-back");
}

#[gpui_kit::test]
fn adaptive_lesson_rechecks_the_pace_before_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let id = Uuid::new_v4();
    reply(
        cx,
        &pane,
        id,
        &RESPONSE.replace("在咖啡店点餐", "车站问路"),
        false,
    );
    click(cx, w, ("lesson-start", 0usize));
    finish(cx, w, [1, 0, 2]);
    cx.update(|cx| pane.update(cx, |p, _| p.saved = Some(Uuid::new_v4())));
    click(cx, w, "lesson-followup");
    let before = next(&path, En).1;
    record(&path, 1, &[1, 1, 1]);
    let after = next(&path, En).1;
    assert!(!before.contains("进阶") && after.contains("进阶"));
    assert_eq!(
        before.split_once("\n\n").unwrap().1,
        after.split_once("\n\n").unwrap().1
    );
    click(cx, w, "today-generate");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.task.is_none() && p.state.turns.len() == 1 && p.error.is_none());
        assert!(p.draft_error.is_some_and(|e| e.contains("记录已变化")));
        assert_eq!(p.lessons.active, Some(id));
    });
}

#[test]
fn adaptive_lesson_excludes_expired_future_and_incomplete_sets() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    record(&path, 1, &[1, 1, 1]);
    record(&path, 2, &[1, 1, 1]);
    assert!(next(&path, En).1.contains("进阶"));
    let db = rusqlite::Connection::open(&path).unwrap();
    let now = lexdistill_runtime::now().unwrap();
    for time in [now - 31 * 86_400_000, now + 86_400_000] {
        assert_eq!(
            db.execute(
                "UPDATE native_lesson_steps_v1 SET updated_ms=?1 WHERE turn=?2 AND step=0",
                rusqlite::params![time, [1u8; 16]]
            )
            .unwrap(),
            1
        );
        assert!(!next(&path, En).1.contains("进阶"));
    }
}

#[test]
fn adaptive_lesson_respects_daily_limits_and_pending_review() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    record(&path, 1, &[1, 1, 1]);
    record(&path, 2, &[1, 1, 1]);
    assert!(next(&path, En).1.contains("进阶"));
    let card = crate::study::queue(&path, En).unwrap().current.unwrap();
    let rating = card
        .rating_for(En, lexdistill_core::fsrs::Rating::Again)
        .unwrap();
    lexdistill_runtime::review::review_grade(&path, rating).unwrap();
    let brief = next(&path, En).1;
    assert!(brief.contains(&card.front) && !brief.contains("进阶"));
    let goal = crate::profile::load(&path, Some(En))
        .unwrap()
        .daily_task
        .daily_goal_quizzes;
    crate::tests::add_quiz(&path);
    let question = crate::exercise::question(&path, En, "native-fill-1").unwrap();
    for _ in 0..goal {
        question
            .submit(&path, En, &crate::workspace::new_id(), "water")
            .unwrap();
    }
    let (why, brief) = next(&path, En);
    assert!(
        why.contains("完成答题目标") && brief.contains("轻量回顾") && brief.contains(&card.front)
    );
}
