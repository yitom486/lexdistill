use super::*;
use crate::{pick::Kind, ui::Language};

fn recommendation(path: &std::path::Path, lang: Language) -> String {
    Kind::Today.choices(path, lang).unwrap().remove(0).title
}

#[gpui_kit::test]
fn lesson_record_survives_restart_and_retry_retires_the_miss(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    let turn = Uuid::new_v4();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    reply(cx, &pane, turn, RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    for answer in [0usize, 0, 2] {
        click(cx, w, ("lesson-choice", answer));
        click(cx, w, "lesson-check");
        click(cx, w, "lesson-next");
    }
    let english = recommendation(&path, Language::En);
    assert!(
        english.contains("在咖啡店点餐") && english.contains("辨认词义"),
        "{english}"
    );
    assert!(!english.contains("气泡水") && !english.contains("选项") && !english.contains("glass"));
    assert!(!recommendation(&path, Language::Ja).contains("咖啡店"));
    cx.update_window(w, |_, win, _| win.remove_window())
        .unwrap();
    drop((pane, v));
    cx.run_until_parked();
    let (w, v) = open(cx, dir.path());
    if !cx.update(|cx| v.read(cx).tutors.open()) {
        click(cx, w, "toggle-tutor");
    }
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    reply(cx, &pane, turn, RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    click(cx, w, "lesson-retry");
    click(cx, w, ("lesson-choice", 1usize));
    click(cx, w, "lesson-check");
    click(cx, w, "lesson-next");
    assert!(!recommendation(&path, Language::En).contains("咖啡店"));
    let progress = crate::profile::load(&path, Some(Language::En))
        .unwrap()
        .daily_task;
    assert_eq!(
        (progress.quizzes_count, progress.cards_reviewed_count),
        (0, 0)
    );
}

#[gpui_kit::test]
fn lesson_record_distinguishes_first_attempts_from_rechecks(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    for index in 0..3 {
        reply(cx, &pane, Uuid::new_v4(), RESPONSE, false);
        click(
            cx,
            w,
            (
                if index == 0 {
                    "lesson-once"
                } else {
                    "lesson-start"
                },
                0usize,
            ),
        );
        click(cx, w, ("lesson-choice", 0usize));
        click(cx, w, "lesson-check");
        click(cx, w, "lesson-back");
        let title = recommendation(&path, Language::En);
        match index {
            0 => assert!(!title.contains("咖啡店")),
            1 => assert!(
                title.contains("辨认词义") && !title.contains("2 组"),
                "{title}"
            ),
            _ => assert!(
                title.contains("辨认词义") && title.contains("2 组"),
                "{title}"
            ),
        }
    }
}

#[gpui_kit::test]
fn lesson_record_resumes_at_the_first_unanswered_step_only_for_the_same_plan(
    cx: &mut TestAppContext,
) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    let turn = Uuid::new_v4();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    reply(cx, &pane, turn, RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    click(cx, w, ("lesson-choice", 1usize));
    click(cx, w, "lesson-check");
    click(cx, w, "lesson-back");
    reply(
        cx,
        &pane,
        turn,
        &RESPONSE.replace("气泡水", "矿泉水"),
        false,
    );
    click(cx, w, ("lesson-start", 0usize));
    cx.update(|cx| {
        let pane = pane.read(cx);
        assert!(pane.lessons.active.is_none());
        assert!(pane.draft_error.is_some());
    });
    reply(cx, &pane, turn, RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    click(cx, w, ("lesson-choice", 2usize));
    click(cx, w, "lesson-check");
    let today = recommendation(&path, Language::En);
    assert!(today.contains("选择搭配"), "{today}");
    let summary = crate::memory::tutor_summary(&path, Language::En).unwrap();
    assert!(summary.contains("首答正确 1 / 2"));
}

#[test]
fn lesson_record_prioritizes_repeated_misses_until_a_later_success() {
    use lexdistill_storage::desktop::notebook::lessons::{Check, Lesson};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    crate::profile::load(&path, Some(Language::En)).unwrap();
    let db = lexdistill_runtime::catalog().unwrap();
    let now = lexdistill_runtime::now().unwrap();
    let answer = |id: u8, topic: &str, choice| {
        let lesson = Lesson {
            turn: [id; 16],
            signature: [id; 32],
            topic: topic.into(),
            focuses: ["量词搭配".into(), "价格".into(), "找零".into()],
            solutions: [1, 1, 1],
        };
        db.check_lesson(
            &path,
            OWNER,
            Language::En,
            &lesson,
            Check {
                step: 0,
                choice,
                expected_attempts: 0,
            },
            now - 10 + i64::from(id),
        )
        .unwrap();
    };
    answer(1, "购物", 0);
    answer(2, "购物", 0);
    answer(3, "点餐", 0);
    let today = recommendation(&path, Language::En);
    assert!(today.contains("购物") && today.contains("2 组") && !today.contains("点餐"));
    answer(4, "购物", 1);
    let today = recommendation(&path, Language::En);
    assert!(today.contains("点餐") && today.contains("1 组") && !today.contains("购物"));
}

// Same action can arrive twice after an interrupted acknowledgement.
// A different action at the old revision may not replace the first one.
#[test]
fn lesson_record_replay_and_scope_guards_do_not_inflate_stats() {
    use lexdistill_storage::desktop::notebook::lessons::{Check, Lesson};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    crate::profile::load(&path, Some(Language::En)).unwrap();
    let db = lexdistill_runtime::catalog().unwrap();
    let now = lexdistill_runtime::now().unwrap();
    let lesson = Lesson {
        turn: [7; 16],
        signature: [9; 32],
        topic: "购物".into(),
        focuses: ["数量词".into(), "价格".into(), "找零".into()],
        solutions: [1, 1, 1],
    };
    let answer = |step, choice, expected_attempts| {
        db.check_lesson(
            &path,
            OWNER,
            Language::En,
            &lesson,
            Check {
                step,
                choice,
                expected_attempts,
            },
            now,
        )
    };
    let summary = || db.lesson_summary(&path, OWNER, Language::En, now).unwrap();
    assert!(answer(1, 0, 0).is_err());
    assert!(answer(0, 3, 0).is_err());
    assert_eq!(summary().answered, 0);
    let first = answer(0, 0, 0).unwrap();
    assert_eq!(answer(0, 0, 0).unwrap(), first);
    assert!(answer(0, 2, 0).is_err());
    assert!(answer(0, 1, 1).is_err());
    answer(1, 1, 0).unwrap();
    answer(2, 1, 0).unwrap();
    answer(0, 2, 1).unwrap();
    assert_eq!(summary().weak.unwrap().missed_sets, 1);
    let done = answer(0, 1, 2).unwrap();
    assert_eq!(answer(0, 1, 2).unwrap(), done);
    assert!(answer(0, 0, 3).is_err());
    assert!(!done.first_correct);
    let stats = summary();
    assert_eq!(
        (
            stats.sets,
            stats.answered,
            stats.first_right,
            stats.corrected
        ),
        (1, 3, 2, 1)
    );
    assert!(stats.weak.is_none());
    assert_eq!(
        db.lesson_summary(&path, "another", Language::En, now)
            .unwrap()
            .answered,
        0
    );
    assert_eq!(
        db.lesson_summary(&path, OWNER, Language::En, now - 1)
            .unwrap()
            .answered,
        0
    );
    assert_eq!(
        db.lesson_summary(&path, OWNER, Language::En, now + 31 * 86_400_000)
            .unwrap()
            .answered,
        0
    );
    let wrong = Lesson {
        signature: [4; 32],
        ..lesson
    };
    assert!(db.lesson_marks(&path, OWNER, Language::En, &wrong).is_err());
}

#[gpui_kit::test]
fn lesson_record_rolls_back_an_interrupted_save_and_keeps_the_selection(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    let (w, v) = open(cx, dir.path());
    click(cx, w, "toggle-tutor");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    reply(cx, &pane, Uuid::new_v4(), RESPONSE, false);
    click(cx, w, ("lesson-start", 0usize));
    click(cx, w, ("lesson-choice", 0usize));
    click(cx, w, "lesson-check");
    click(cx, w, "lesson-next");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER interrupt AFTER INSERT ON native_lesson_steps_v1 BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
    click(cx, w, ("lesson-choice", 0usize));
    click(cx, w, "lesson-check");
    let count = || {
        db.query_row("SELECT count(*) FROM native_lesson_steps_v1", [], |r| {
            r.get::<_, u32>(0)
        })
        .unwrap()
    };
    cx.update(|cx| assert!(pane.read(cx).draft_error.is_some()));
    assert_eq!(count(), 1);
    db.execute_batch("DROP TRIGGER interrupt").unwrap();
    click(cx, w, "lesson-check");
    cx.update(|cx| assert!(pane.read(cx).draft_error.is_none()));
    assert_eq!(count(), 2);
    let summary = crate::memory::tutor_summary(&path, Language::En).unwrap();
    assert!(
        summary.contains("首答正确 1 / 2")
            && !summary.contains("咖啡店")
            && !summary.contains("still water")
    );
}

#[test]
fn lesson_record_prompt_names_the_specific_focus_and_recovers_legacy_goals() {
    let request = lesson::request(Language::En, "water");
    assert!(request.contains("具体考点"));
    assert_eq!(lesson::goal(Language::En, &request), Some("water"));
    let old = format!(
        "{}。\n\nwater",
        request.split_once("英语。").unwrap().0.to_owned() + "英语"
    );
    assert_eq!(lesson::goal(Language::En, &old), Some("water"));
    assert_eq!(lesson::goal(Language::Ja, &old), None);
}
