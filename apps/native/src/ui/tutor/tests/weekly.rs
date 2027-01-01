use super::*;

#[gpui_kit::test]
fn weekly_request_suggests_an_editable_plan_without_enabling_learning(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    cx.simulate_input(w, "我最近阅读比较差，帮我安排一周训练");
    cx.run_until_parked();
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("weekly-hint").is_some());
        let p = v.read(cx).tutors.selected().unwrap();
        let p = p.read(cx);
        assert!(!p.learning && p.state.turns.is_empty());
        assert_eq!(p.output_mode().send_label(), "生成周计划");
    })
    .unwrap();
}

use super::super::{Mode, Pane, weekly};
use crate::ui::{Language, Route};
use gpui_kit::{AnyWindowHandle, Entity};
use lexdistill_agent::tutor::{Phase, Snapshot, Turn, weekly::Proposal};
use lexdistill_runtime::{OWNER, curriculum, tutor::Report};
use serde_json::json;
use uuid::Uuid;

const PLAN: &str = r#"{"name":"阅读提升","weekdays":[1,3,5],"blocks":[{"kind":"READING","count":2},{"kind":"QUIZ","count":3}]}"#;
fn show(cx: &mut TestAppContext, pane: &Entity<Pane>, state: Snapshot, learning: bool) {
    cx.update(|cx| {
        pane.update(cx, |p, cx| {
            p.receive(
                Report {
                    persona: None,
                    saved_id: None,
                    learning,
                    user_id: OWNER,
                    language: p.lang,
                    state,
                },
                cx,
            );
        })
    });
    cx.run_until_parked();
}
fn fixture(learning: bool) -> Snapshot {
    let id = Uuid::new_v4();
    Snapshot {
        turns: vec![Turn {
            id,
            question: Mode::Weekly
                .message(Language::En, "帮我安排一周阅读训练".into(), learning)
                .unwrap(),
            answer: if learning {
                "建议安排三天。".into()
            } else {
                PLAN.into()
            },
            cancelled: false,
        }],
        weekly: learning.then(|| {
            std::sync::Arc::new(Proposal {
                turn_id: id,
                plan: serde_json::from_str(PLAN).unwrap(),
            })
        }),
        ..Default::default()
    }
}
fn seen(cx: &mut TestAppContext, w: AnyWindowHandle, id: &'static str) -> bool {
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        w.try_find(id).is_some()
    })
    .unwrap()
}
#[gpui_kit::test]
fn weekly_tool_draft_can_be_edited_before_confirming_an_actual_template(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let path = dir.path().join("lexdistill.db");
    let templates =
        || json!(curriculum::practice_templates(&path, Language::En).unwrap())["data"].clone();
    show(cx, &pane, fixture(true), true);
    assert!(seen(cx, w, "edit-weekly"));
    click(cx, w, "edit-weekly");
    assert!(seen(cx, w, "local-preview"));
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value(),
            "创建练习计划「阅读提升」：每周一、周三、周五，阅读2，综合题3"
        );
    });
    cx.simulate_keystrokes(w, "backspace");
    cx.simulate_input(w, "4");
    cx.run_until_parked();
    cx.simulate_keystrokes(w, "enter");
    cx.run_until_parked();
    assert!(seen(cx, w, "workspace-confirm"));
    assert_eq!(templates(), json!([]));
    click(cx, w, "workspace-confirm");
    let data = templates();
    assert_eq!(data.as_array().unwrap().len(), 1);
    assert_eq!(data[0]["schedule"]["weekdays"], json!([1, 3, 5]));
    assert_eq!(data[0]["blocks"][1]["count"], 4);
    assert_eq!(data[0]["blocks"][0]["kind"], "READING");
    assert_eq!(
        json!(curriculum::practice_runs(&path, Language::En).unwrap())["data"],
        json!([])
    );
    cx.update(|cx| {
        assert_eq!(v.read(cx).route, Route::Templates);
        assert_eq!(pane.read(cx).state.turns.len(), 1);
    });
}

#[gpui_kit::test]
fn weekly_inactive_mismatched_and_forged_tool_results_are_not_actionable(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    for n in 0..7 {
        let mut s = fixture(true);
        match n {
            0 => s.turns[0].cancelled = true,
            1 => s.phase = Phase::Failed,
            2 => s.turns[0].id = Uuid::new_v4(),
            3 => s.turns[0].question = weekly::request(Language::Ko, "一周", true),
            4 => {
                s.weekly = None;
                s.turns[0].answer = PLAN.into()
            }
            5 => s.turns[0].question = "普通聊天".into(),
            _ => {}
        }
        show(cx, &pane, s, n != 6);
        assert!(!seen(cx, w, "edit-weekly"), "case {n}");
    }
}

#[gpui_kit::test]
fn weekly_plain_goal_preserves_an_existing_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    click(cx, w, "home-chat");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    let mut bad = fixture(false);
    bad.turns[0].answer = PLAN.replace("READING", "UNKNOWN");
    show(cx, &pane, bad, false);
    assert!(!seen(cx, w, "edit-weekly"));
    show(cx, &pane, fixture(false), false);
    assert!(seen(cx, w, "edit-weekly"));
    cx.simulate_input(w, "我的草稿");
    cx.run_until_parked();
    click(cx, w, "edit-weekly");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.draft_error.is_some());
        assert_eq!(p.editor.as_ref().unwrap().read(cx).value(), "我的草稿");
    });
}
#[test]
fn weekly_prompt_separates_guidance_from_regular_chat() {
    for t in [
        "不要帮我安排一周训练",
        "一周训练怎么说",
        "帮我翻译一周学习安排",
        "帮我练阅读",
        "帮我安排20分钟学习",
    ] {
        assert!(!weekly::requested(t))
    }
    assert!(weekly::requested("根据最近的错题调整周计划"));
    assert!(!weekly::requested("如何调整周计划？"));
    assert!(!weekly::requested("暂时不调整周计划"));
    let goal = "帮我安排一周训练";
    for learning in [false, true] {
        let prompt = weekly::request(Language::Ja, goal, learning);
        assert_eq!(prompt.contains("propose_weekly_plan"), learning);
        assert_eq!(prompt.contains("weak_skills"), learning);
        assert_eq!(prompt.contains("practice_progress"), learning);
        assert_eq!(weekly::goal(Language::Ja, &prompt), Some(goal));
        assert!(weekly::goal(Language::En, &prompt).is_none());
    }
}

#[gpui_kit::test]
fn adapt_week_keeps_template_identity_and_requires_confirmation(cx: &mut TestAppContext) {
    use crate::plan::templates::{self, Edit};
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    let mut old = templates::open(&path, Language::En, None).unwrap();
    old.body.name = "我的计划".into();
    old.body.blocks[0].count = 1;
    old.body.blocks[0].difficulty = Some(2);
    Edit::Save(old).commit(&path, Language::En).unwrap();
    let data =
        || json!(curriculum::practice_templates(&path, Language::En).unwrap())["data"].clone();
    let before = data();
    click(cx, w, "home-chat");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    show(cx, &pane, fixture(true), true);
    assert!(seen(cx, w, "compare-weekly"));
    click(cx, w, "compare-weekly");
    click(cx, w, "local-preview");
    assert!(seen(cx, w, "workspace-confirm"));
    click(cx, w, "pick-cancel");
    assert_eq!(data(), before);
    click(cx, w, "local-preview");
    click(cx, w, "workspace-confirm");
    let after = data();
    assert_eq!(after.as_array().unwrap().len(), 1);
    let t = &after[0];
    assert_eq!(t["id"], before[0]["id"]);
    assert_eq!(t["name"], "我的计划");
    assert_eq!(t["schedule"]["weekdays"], json!([1, 3, 5]));
    assert_eq!(t["blocks"][0]["kind"], "READING");
    assert_eq!(t["blocks"][1]["id"], before[0]["blocks"][0]["id"]);
    assert_eq!(t["blocks"][1]["difficulty"], 2);
    assert_eq!(t["blocks"][1]["count"], 3);
    assert!(
        crate::pick::Kind::parse("调整周计划：每周五、一、三，阅读2，综合题3")
            .unwrap()
            .choices(&path, Language::En)
            .is_err()
    );
    assert_eq!(
        json!(curriculum::practice_runs(&path, Language::En).unwrap())["data"],
        json!([])
    );
}

#[test]
fn adapt_week_skips_unsafe_plans_and_rejects_stale_versions() {
    use crate::{
        pick::{Kind, Target},
        plan::templates::{self, Edit},
        workspace::Write,
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("lexdistill.db");
    crate::profile::load(&path, Some(Language::En)).unwrap();
    let compare = Kind::parse("调整周计划：每周一、三，阅读2").unwrap();
    for (name, enabled, difficulty) in [
        ("已停用", false, None),
        ("保留难度", true, Some(3)),
        ("可修改", true, None),
    ] {
        let mut old = templates::open(&path, Language::En, None).unwrap();
        old.body.name = name.into();
        old.body.enabled = enabled;
        old.body.blocks[0].difficulty = difficulty;
        Edit::Save(old).commit(&path, Language::En).unwrap();
    }
    assert!(compare.choices(&path, Language::Ja).is_err());
    let mut choices = compare.choices(&path, Language::En).unwrap();
    assert_eq!(choices.len(), 1);
    let c = choices.pop().unwrap();
    assert!(
        c.title.contains("可修改")
            && c.reason.contains("跳过")
            && c.reason.contains("阅读 × 2")
            && c.reason.contains("综合题 × 3")
    );
    let Target::Change(change) = c.target else {
        panic!()
    };
    let data =
        || json!(curriculum::practice_templates(&path, Language::En).unwrap())["data"].clone();
    let all = data();
    let target = all
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "可修改")
        .unwrap();
    let mut changed = templates::open(&path, Language::En, target["id"].as_str()).unwrap();
    changed.body.name = "另一个入口已修改".into();
    Edit::Save(changed).commit(&path, Language::En).unwrap();
    let before = data();
    assert!(
        Write::Row(change.action)
            .commit(&path, Language::En)
            .is_err()
    );
    assert_eq!(data(), before);
}

#[gpui_kit::test]
fn adapt_week_changes_only_the_selected_plan(cx: &mut TestAppContext) {
    use crate::plan::templates::{self, Edit};
    let dir = tempfile::tempdir().unwrap();
    let (w, v) = open(cx, dir.path());
    let path = dir.path().join("lexdistill.db");
    for name in ["甲", "乙"] {
        let mut d = templates::open(&path, Language::En, None).unwrap();
        d.body.name = name.into();
        Edit::Save(d).commit(&path, Language::En).unwrap();
    }
    let data =
        || json!(curriculum::practice_templates(&path, Language::En).unwrap())["data"].clone();
    let before = data();
    click(cx, w, "home-chat");
    let pane = cx.update(|cx| v.read(cx).tutors.selected().unwrap());
    show(cx, &pane, fixture(false), false);
    click(cx, w, "compare-weekly");
    click(cx, w, "local-preview");
    click(cx, w, "pick-next");
    click(cx, w, "workspace-confirm");
    let after = data();
    assert_eq!(after.as_array().unwrap().len(), 2);
    assert!(after.as_array().unwrap().contains(&before[0]));
    let second = after
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == before[1]["id"])
        .unwrap();
    assert_eq!(second["schedule"]["weekdays"], json!([1, 3, 5]));
    assert_eq!(second["name"], before[1]["name"]);
}
