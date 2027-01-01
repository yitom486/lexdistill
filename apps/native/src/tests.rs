use crate::{books, profile, reading, study, words, workspace};
use lexdistill_storage::desktop::cards::Language::*;
use workspace::{Action, Panel, Route, Write};

pub(crate) fn add_quiz(db: &std::path::Path) {
    let q = study::project(
        serde_json::json!({"id":"native-fill-1","type":"FILL_IN_BLANK","category":"词汇",
        "prompt":"填写缺少的单词","content":"I drink ___.","correctAnswer":"water",
        "explanation":"水","testedSkill":"en.vocabulary.basic","difficultyTier":1}),
    )
    .unwrap();
    lexdistill_runtime::curriculum::save_questions(db, En, vec![q]).unwrap();
}

#[test]
fn quiz_replay_and_mistake_versions_are_isolated_by_track() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("quiz.db");
    let lang = En;
    profile::load(&db, Some(lang)).unwrap();
    add_quiz(&db);
    let id = "native-fill-1";
    let item = crate::exercise::question(&db, lang, id).unwrap();
    assert!(crate::exercise::question(&db, Ja, id).is_err());
    let token = workspace::new_id();
    assert!(item.submit(&db, Ja, &token, "water").is_err());
    for _ in 0..2 {
        assert!(
            item.submit(&db, lang, &token, "water")
                .unwrap()
                .message
                .contains("回答正确")
        );
    }
    assert_eq!(
        profile::load(&db, Some(lang))
            .unwrap()
            .daily_task
            .quizzes_count,
        1
    );
    assert!(item.submit(&db, lang, &token, "juice").is_err());
    assert!(
        item.submit(&db, lang, &workspace::new_id(), "juice")
            .unwrap()
            .message
            .contains("未答对")
    );
    let list = crate::exercise::notebook(&db, lang).unwrap();
    let Some((_, Action::Open(Route::Mistake(id)))) = list.rows[0].actions.first() else {
        panic!()
    };
    let attempt = crate::exercise::retry(&db, lang, id).unwrap();
    assert!(
        attempt
            .submit(&db, lang, &workspace::new_id(), "water")
            .unwrap()
            .message
            .contains("回答正确")
    );
    assert!(
        attempt
            .submit(&db, lang, &workspace::new_id(), "water")
            .is_err()
    );
    assert!(crate::exercise::notebook(&db, Ja).unwrap().rows.is_empty());
}

#[test]
fn daily_review_opens_the_queue_before_manual_check_in() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("plan.db");
    profile::load(&db, Some(En)).unwrap();
    let plan = crate::activity::plan(&db, En).unwrap();
    let cards = plan
        .rows
        .iter()
        .find(|row| row.title == "复习到期闪卡")
        .unwrap();
    assert!(matches!(
        cards.actions.first(),
        Some((_, Action::Open(Route::Main(Panel::Review))))
    ));
    assert!(matches!(
        cards.actions.get(1),
        Some((_, Action::FinishStep { .. }))
    ));
    assert_eq!(
        profile::load(&db, Some(En))
            .unwrap()
            .daily_task
            .cards_reviewed_count,
        0
    );
}

#[test]
fn every_panel_reads_all_three_tracks() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("panel.db");
    for lang in [En, Ja, Ko] {
        for panel in Panel::GROUPS
            .iter()
            .flat_map(|(_, p)| *p)
            .chain([&Panel::Settings])
        {
            let view = workspace::load(&path, lang, &Route::Main(*panel), 0, None)
                .unwrap_or_else(|e| panic!("{lang:?} {panel:?}: {e}"));
            assert_eq!(view.progress.profile.goals.target_language, lang);
        }
    }
}

#[test]
fn dictionary_collection_and_manual_cards_reach_the_queue() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("words.db");
    let before = study::queue(&path, En).unwrap().total;
    let first = words::lookup(&path, En, "water").unwrap().rows.remove(0);
    let (_, action @ Action::Collect(_)) = first.actions.into_iter().next().unwrap() else {
        panic!()
    };
    Write::Row(action).commit(&path, En).unwrap();
    let count = study::queue(&path, En).unwrap().total;
    assert!(count >= before);
    Write::AddCard(workspace::new_id(), "willow".into(), "柳树".into())
        .commit(&path, En)
        .unwrap();
    assert_eq!(study::queue(&path, En).unwrap().total, count + 1);
    assert!(words::lookup(&path, En, "  ").is_err());
}

#[test]
fn an_import_without_questions_does_not_block_exercises() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("mixed.db");
    profile::load(&path, Some(En)).unwrap();
    let count = reading::list(&path, En).unwrap().rows.len();
    assert!(count > 0);
    books::import(
        &path,
        workspace::new_id(),
        "Lesson".into(),
        "The library is near the school. We can read a book together.".into(),
    )
    .unwrap();
    assert_eq!(reading::list(&path, En).unwrap().rows.len(), count);
}

pub(crate) mod authoring;
mod core_pack;
mod dictionary;
mod materials;
mod plans;
pub(crate) mod suggestions;
