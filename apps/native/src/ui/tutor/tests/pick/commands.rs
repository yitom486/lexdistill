use super::*;
use crate::ui::Language;
use lexdistill_runtime::curriculum;
use serde_json::{Value, json};
use std::path::Path;

fn templates(path: &Path, lang: Language) -> Value {
    json!(curriculum::practice_templates(path, lang).unwrap())["data"].clone()
}
const WEEKLY: &str = "帮我创建练习计划「晨练」：每周一、三、五，综合题3道，阅读1篇";

#[gpui_kit::test]
fn workspace_command_plan_is_local_retryable_and_scoped(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    type_request(cx, w, WEEKLY);
    click(cx, w, "local-preview");
    assert!(seen(cx, w, "workspace-confirm"));
    click(cx, w, "pick-cancel");
    assert!(
        templates(&path, Language::En)
            .as_array()
            .unwrap()
            .is_empty()
    );
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let draft = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let p = pane.read(cx);
            assert!(p.state.turns.is_empty() && p.task.is_none());
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    };
    assert_eq!(draft(cx), WEEKLY);
    click(cx, w, "local-preview");
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch("CREATE TRIGGER fail_plan BEFORE INSERT ON practice_plan_templates BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    click(cx, w, "workspace-confirm");
    assert!(seen(cx, w, "workspace-confirm"));
    assert_eq!(draft(cx), WEEKLY);
    assert!(
        templates(&path, Language::En)
            .as_array()
            .unwrap()
            .is_empty()
    );
    db.execute_batch("DROP TRIGGER fail_plan").unwrap();
    click(cx, w, "workspace-confirm");
    assert!(!seen(cx, w, "workspace-confirm"));
    assert_eq!(cx.update(|cx| v.read(cx).route.clone()), Route::Templates);
    let saved = templates(&path, Language::En);
    assert_eq!(saved.as_array().unwrap().len(), 1);
    let t = &saved[0];
    assert_eq!(t["name"], "晨练");
    assert_eq!(t["schedule"]["weekdays"], json!([1, 3, 5]));
    assert_eq!(t["blocks"][0]["count"], 3);
    assert_eq!(t["blocks"][1]["kind"], "READING");
    assert_eq!(t["blocks"][1]["count"], 1);
    assert!(
        templates(&path, Language::Ja)
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        crate::pick::Kind::parse(WEEKLY)
            .unwrap()
            .choices(&path, Language::En)
            .is_err()
    );
}

#[gpui_kit::test]
fn workspace_command_starts_selected_template_only_after_confirmation(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    let mut draft = crate::plan::templates::open(&path, Language::En, None).unwrap();
    draft.body.name = "晚练".into();
    draft.body.blocks[0].count = 2;
    crate::plan::templates::Edit::Save(draft)
        .commit(&path, Language::En)
        .unwrap();
    type_request(cx, w, "按「晚练」开始练习");
    click(cx, w, "local-preview");
    let runs = || json!(curriculum::practice_runs(&path, Language::En).unwrap())["data"].clone();
    assert!(runs().as_array().unwrap().is_empty());
    click(cx, w, "workspace-confirm");
    let id = runs()[0]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        cx.update(|cx| v.read(cx).route.clone()),
        Route::Run(id.clone())
    );
    assert_eq!(runs().as_array().unwrap().len(), 1);
    let continued = crate::pick::Kind::parse("继续上次练习")
        .unwrap()
        .choices(&path, Language::En)
        .unwrap();
    assert!(matches!(&continued[0].target,crate::pick::Target::Page(Route::Run(r)) if *r==id));
    assert!(
        crate::pick::Kind::parse("按「晚练」开始练习")
            .unwrap()
            .choices(&path, Language::Ja)
            .is_err()
    );
}

#[gpui_kit::test]
fn workspace_command_book_opens_only_matching_local_chapter(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    crate::books::import(
        &path,
        crate::workspace::new_id(),
        "Library".into(),
        "The library is near the school. We can read a book together.".into(),
    )
    .unwrap();
    type_request(cx, w, "打开教材《Library》第1节");
    click(cx, w, "local-preview");
    assert!(!seen(cx, w, "workspace-confirm"));
    click(cx, w, "pick-open");
    cx.update(|cx| {
        let s = v.read(cx);
        assert!(matches!(s.route, Route::Chapter(..)));
        assert!(s.error.is_none());
    });
    for text in ["打开教材《Library》第80节", "打开教材《missing》"] {
        assert!(
            crate::pick::Kind::parse(text)
                .unwrap()
                .choices(&path, Language::En)
                .is_err()
        );
    }
}

#[gpui_kit::test]
fn workspace_command_assembly_needs_confirmation_and_keeps_answers_manual(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    crate::tests::add_quiz(&path);
    let id = format!("prun_{}", crate::workspace::new_id());
    crate::plan::Command::Start {
        lang: Language::En,
        id: id.clone(),
        template: None,
    }
    .execute(&path, Language::En)
    .unwrap();
    let items = || {
        json!(curriculum::practice_run_items(&path,Language::En,id.clone()).unwrap())["data"]["items"].as_array().unwrap().len()
    };
    type_request(cx, w, "给上次练习组题");
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    assert!(seen(cx, w, "workspace-confirm"));
    assert_eq!(items(), 0);
    click(cx, w, "workspace-confirm");
    assert_eq!(items(), 3);
    assert!(
        crate::pick::Kind::parse("给上次练习组题")
            .unwrap()
            .choices(&path, Language::En)
            .is_err()
    );
    cx.update(|cx| {
        let s = v.read(cx);
        assert_eq!(s.route, Route::Run(id.clone()));
        assert_eq!(
            s.loaded.as_ref().unwrap().progress.daily_task.quizzes_count,
            0
        );
    });
}

#[gpui_kit::test]
fn workspace_command_example_can_be_edited_and_stale_template_is_rejected(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, _v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    click(cx, w, "home-chat");
    click(cx, w, "workspace-example");
    assert!(seen(cx, w, "local-preview"));
    assert!(
        templates(&path, Language::En)
            .as_array()
            .unwrap()
            .is_empty()
    );
    click(cx, w, "local-preview");
    click(cx, w, "workspace-confirm");
    let saved = templates(&path, Language::En);
    assert_eq!(saved[0]["schedule"]["kind"], "daily");
    assert_eq!(saved[0]["enabled"], true);
    let mut choices = crate::pick::Kind::parse("按「晨练」开始练习")
        .unwrap()
        .choices(&path, Language::En)
        .unwrap();
    let crate::pick::Target::Change(change) = choices.pop().unwrap().target else {
        panic!()
    };
    let mut draft =
        crate::plan::templates::open(&path, Language::En, saved[0]["id"].as_str()).unwrap();
    draft.body.blocks[0].count = 4;
    crate::plan::templates::Edit::Save(draft)
        .commit(&path, Language::En)
        .unwrap();
    let write = crate::workspace::Write::Row(change.action);
    assert!(write.commit(&path, Language::En).is_err());
    assert!(
        json!(curriculum::practice_runs(&path, Language::En).unwrap())["data"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn workspace_command_never_accepts_partial_or_ambiguous_requests() {
    use crate::pick::Kind;
    for bad in [
        "创建练习计划「晨练」：每周一、一，综合题3道",
        "创建练习计划：每天，阅读1篇，删除教材",
        "创建练习计划：每天，阅读0篇",
        "创建练习计划：每天，翻译2道，",
        "打开教材《Library》第0节",
        "按「晚练」开始练习，再自动答题",
        "导入教材 /tmp/book.txt",
        "创建练习计划：每周，听写1道",
    ] {
        assert!(Kind::parse(bad).is_none(), "{bad}");
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    crate::profile::load(&path, Some(Language::En)).unwrap();
    for bad in [
        "创建每日练习计划：写作21篇",
        "创建每日练习计划：听写31道",
        "继续上次练习",
        "按「不存在」开始练习",
    ] {
        assert!(
            Kind::parse(bad)
                .unwrap()
                .choices(&path, Language::En)
                .is_err(),
            "{bad}"
        );
    }
    let preview = Kind::parse("请创建每日练习计划：新词十个、阅读一篇")
        .unwrap()
        .choices(&path, Language::En)
        .unwrap();
    assert!(preview[0].reason.contains("新词 × 10"));
    assert!(
        templates(&path, Language::En)
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(matches!(
        Kind::parse("导入教材")
            .unwrap()
            .choices(&path, Language::En)
            .unwrap()[0]
            .target,
        crate::pick::Target::Page(Route::ImportText)
    ));
}

#[gpui_kit::test]
fn workspace_command_rechecks_names_at_confirmation(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    type_request(cx, w, WEEKLY);
    click(cx, w, "local-preview");
    let mut draft = crate::plan::templates::open(&path, Language::En, None).unwrap();
    draft.body.name = "晨练".into();
    crate::plan::templates::Edit::Save(draft)
        .commit(&path, Language::En)
        .unwrap();
    click(cx, w, "workspace-confirm");
    assert_eq!(templates(&path, Language::En).as_array().unwrap().len(), 1);
    assert!(seen(cx, w, "pick-cancel"));
    cx.update(|cx| assert!(v.read(cx).error.as_ref().unwrap().contains("同名")));
}
