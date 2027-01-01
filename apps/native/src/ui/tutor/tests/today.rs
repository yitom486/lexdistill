use super::*;
use crate::ui::Language::{En, Ja};
use crate::{
    exercise,
    pick::{Kind, Target},
    study,
    tests::add_quiz,
    words, workspace,
};
use lexdistill_core::fsrs::Rating;
use lexdistill_runtime::review;
use std::path::Path;

fn material(db: &Path) -> String {
    let kind = Kind::parse("今天练什么？").expect("today's tutor practice is available");
    let item = kind.choices(db, En).unwrap().pop().unwrap();
    let Target::Lesson(prompt) = item.target else {
        panic!("expected interactive practice")
    };
    assert!(
        prompt.contains(&item.title),
        "preview must include the quoted material"
    );
    prompt
}

fn seed(db: &Path) -> String {
    let card = study::queue(db, En).unwrap().current.unwrap();
    review::review_grade(db, card.rating_for(En, Rating::Again).unwrap()).unwrap();
    add_quiz(db);
    exercise::question(db, En, "native-fill-1")
        .unwrap()
        .submit(db, En, &workspace::new_id(), "private-wrong-answer")
        .unwrap();
    let conn = rusqlite::Connection::open(db).unwrap();
    conn.execute("INSERT INTO local_dictionary_entries(id,language,headword,meanings_json,source_label,license_note,created_at)
        VALUES('trip','en','lantern',json_array('灯笼'),'fixture','test','2026-12-01T00:00:00.000Z')",[]).unwrap();
    for _ in 0..2 {
        words::search_and_record(db, En, "lantern", &workspace::new_id()).unwrap();
    }
    card.front
}

#[test]
fn today_practice_uses_current_evidence_only() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let front = seed(&db);
    let prompt = material(&db);
    assert!(
        prompt.contains("I drink ___.") && !prompt.contains("private-wrong-answer"),
        "{prompt}"
    );
    assert!(
        prompt.contains("重来") && prompt.contains(&front),
        "{prompt}"
    );
    assert!(
        prompt.contains("lantern") && prompt.contains("灯笼") && prompt.contains("2 次"),
        "{prompt}"
    );
    let other = Kind::parse("今天练什么")
        .unwrap()
        .choices(&db, Ja)
        .unwrap()
        .pop()
        .unwrap();
    assert!(!other.title.contains("lantern") && !other.title.contains("I drink"));
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute("UPDATE mistakes SET is_resolved=1", [])
        .unwrap();
    conn.execute("UPDATE review_schedule_events SET rating='GOOD'", [])
        .unwrap();
    conn.execute("DELETE FROM dictionary_search_history WHERE rowid=(SELECT min(rowid) FROM dictionary_search_history)", []).unwrap();
    let next = material(&db);
    assert!(
        !next.contains("I drink") && !next.contains("重来") && !next.contains("lantern"),
        "{next}"
    );
}

#[gpui_kit::test]
fn today_practice_home_keeps_review_and_waits_for_send(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    seed(&db);
    let (w, v) = open(cx, dir.path());
    click(cx, w, "today-practice");
    click(cx, w, "today-draft");
    cx.update(|cx| {
        let s = v.read(cx);
        let pane = s.tutors.selected().unwrap();
        let p = pane.read(cx);
        assert!(p.task.is_none() && p.state.turns.is_empty() && p.pick.is_none());
        assert!(p.mode == crate::ui::tutor::Mode::Lesson);
        let draft = p.editor.as_ref().unwrap().read(cx).value();
        assert!(draft.contains("lantern") && !draft.contains("private-wrong-answer"));
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            1
        );
    });
}

#[gpui_kit::test]
fn today_practice_refuses_changed_evidence_before_send(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    seed(&db);
    let (w, v) = open(cx, dir.path());
    click(cx, w, "today-practice");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    // Invalid saved id also prevents any provider launch if this guard regresses.
    cx.update(|cx| pane.update(cx, |p, _| p.saved = Some(uuid::Uuid::new_v4())));
    rusqlite::Connection::open(&db)
        .unwrap()
        .execute("UPDATE mistakes SET is_resolved=1", [])
        .unwrap();
    click(cx, w, "today-generate");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.state.turns.is_empty() && p.task.is_none() && p.error.is_none());
        assert!(
            p.draft_error.is_some_and(|e| e.contains("记录已变化")),
            "{:?}",
            p.draft_error
        );
    });
}

#[gpui_kit::test]
fn today_practice_send_failure_keeps_the_exact_lesson(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    seed(&db);
    let (w, v) = open(cx, dir.path());
    let expected = material(&db);
    click(cx, w, "today-practice");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    cx.update(|cx| pane.update(cx, |p, _| p.saved = Some(uuid::Uuid::new_v4())));
    click(cx, w, "today-generate");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.error, Some("当前回合已变化，请重新读取。"));
        assert!(p.task.is_none() && p.state.turns.is_empty());
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value().to_string(),
            expected
        );
        assert!(p.mode == crate::ui::tutor::Mode::Lesson);
    });
}

#[gpui_kit::test]
fn today_practice_never_sends_a_preexisting_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "ask-card");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let before = cx.update(|cx| {
        pane.read(cx)
            .editor
            .as_ref()
            .unwrap()
            .read(cx)
            .value()
            .to_string()
    });
    assert!(!before.is_empty());
    click(cx, w, "toggle-tutor");
    click(cx, w, "today-practice");
    cx.update(|cx| pane.update(cx, |p, _| p.saved = Some(uuid::Uuid::new_v4())));
    click(cx, w, "today-generate");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.task.is_none() && p.state.turns.is_empty() && p.error.is_none());
        assert!(p.draft_error.is_some_and(|e| e.contains("草稿已有内容")));
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value().to_string(),
            before
        );
    });
}

#[gpui_kit::test]
fn today_practice_from_chat_cancels_without_loss_and_edits_without_send(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    cx.simulate_input(w, "今天练什么？");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    click(cx, w, "pick-cancel");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    cx.update(|cx| {
        assert_eq!(
            pane.read(cx).editor.as_ref().unwrap().read(cx).value(),
            "今天练什么？"
        )
    });
    click(cx, w, "local-preview");
    click(cx, w, "today-draft");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(
            p.task.is_none()
                && p.state.turns.is_empty()
                && p.mode == crate::ui::tutor::Mode::Lesson
        );
        assert!(p.editor.as_ref().unwrap().read(cx).value().contains("热身"));
    });
}

#[test]
fn today_practice_ignores_out_of_window_and_superseded_records() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    seed(&db);
    let conn = rusqlite::Connection::open(&db).unwrap();
    conn.execute(
        "UPDATE mistakes SET recorded_at='2001-02-03T00:00:00.000Z'",
        [],
    )
    .unwrap();
    conn.execute("INSERT INTO review_schedule_events(id,user_id,card_id,language,algorithm_id,algorithm_version,rating,input_state_json,output_state_json,evaluated_at,created_at)
        SELECT 'next-rating',user_id,card_id,language,algorithm_id,algorithm_version,'GOOD',input_state_json,output_state_json,evaluated_at,created_at FROM review_schedule_events",[]).unwrap();
    let next = material(&db);
    assert!(
        !next.contains("I drink") && !next.contains("重来") && next.contains("lantern"),
        "{next}"
    );
    conn.execute("UPDATE review_schedule_events SET evaluated_at='2100-01-01T00:00:00.000Z' WHERE rating='GOOD'",[]).unwrap();
    assert!(material(&db).contains("重来"));
    conn.execute(
        "UPDATE review_schedule_events SET evaluated_at='2001-02-03T00:00:00.000Z'",
        [],
    )
    .unwrap();
    assert!(!material(&db).contains("重来"));
}
