use super::*;
use crate::assessment::syllabus::{Slot, Spec};
use lexdistill_runtime::curriculum;
use lexdistill_storage::desktop::evidence::AssessmentRead;
use std::sync::Arc;

#[gpui_kit::test]
fn focus_preview_requires_consent_and_leaves_no_request_on_back(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    crate::tests::suggestions::seed(&db, 3, vec!["A".into(), "B".into(), "B".into()]);
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "suggestions");
    click(cx, w, ("row", 3usize));
    let (route, i) = cx.update(|cx| {
        let app = v.read(cx);
        let Some(Content::List(list)) = app.content() else {
            panic!()
        };
        let index = list.rows[0]
            .actions
            .iter()
            .position(|(s, _)| *s == "预览定向练习")
            .expect("missing targeted practice preview");
        (app.route.clone(), index * list.rows.len())
    });
    click(cx, w, ("row", i));
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        let app = v.read(cx);
        let Some(Content::Consent(p)) = app.content() else {
            panic!("{:?}", app.error)
        };
        assert_eq!(
            p.payload()["profile"]["recent"],
            serde_json::json!({"correct":1,"total":3})
        );
        assert!(w.try_find("send-questions").is_some());
    })
    .unwrap();
    click(cx, w, "focus-raw");
    click(cx, w, "focus-raw");
    click(cx, w, "back");
    cx.update(|cx| assert_eq!(v.read(cx).route, route));
    click(cx, w, ("row", i));
    click(cx, w, ("language", 1usize));
    cx.update(|cx| assert!(!matches!(v.read(cx).content(), Some(Content::Consent(_)))));
    let count: i64 = rusqlite::Connection::open(db)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM assessment_model_requests", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[gpui_kit::test]
fn syllabus_gap_requires_confirmation_before_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    let spec = Arc::new(Spec {
        language: Language::En,
        title: "Private syllabus".into(),
        version: "1".into(),
        source: "Private class".into(),
        materials: "unopened".into(),
        rows: vec![Slot {
            skill_id: "en.reading.detail".into(),
            count: 6,
            ..Slot::blank()
        }],
    });
    cx.update(|cx| v.update(cx, |s, cx| s.open(Route::Coverage(spec.clone()), cx)));
    cx.run_until_parked();
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find(("row", 0usize)).is_some(),
            "missing syllabus gap preview"
        );
    })
    .unwrap();
    click(cx, w, ("row", 0usize));
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        let app = v.read(cx);
        let Some(Content::Consent(p)) = app.content() else {
            panic!("{:?}", app.error)
        };
        assert_eq!(p.payload()["slots"].as_array().unwrap().len(), 5);
        assert!(w.try_find("send-questions").is_some());
    })
    .unwrap();
    click(cx, w, "back");
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::Coverage(spec)));
    click(cx, w, ("language", 1usize));
    let n: i64 = rusqlite::Connection::open(db)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM assessment_model_requests", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(n, 0);
}

#[gpui_kit::test]
fn recommendations_are_refreshable_and_require_explicit_open(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    crate::tests::suggestions::seed(&db, 7, vec!["B".into()]);
    let count = || {
        crate::assessment::history(&db, Language::En)
            .unwrap()
            .rows
            .len()
    };
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "suggestions");
    click(cx, w, ("row", 2usize));
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::ReadingReport));
    click(cx, w, "back");
    click(cx, w, ("row", 1usize));
    click(cx, w, "reload");
    cx.update(|cx| assert_eq!(v.read(cx).route, Route::NextPractice));
    assert_eq!(count(), 1);
    click(cx, w, ("row", 0usize));
    let route = cx.update(|cx| v.read(cx).route.clone());
    assert!(matches!(route, Route::Paper(_)));
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "suggestions");
    click(cx, w, ("row", 0usize));
    cx.update(|cx| assert_eq!(v.read(cx).route, route));
    assert_eq!(count(), 2);
}

#[gpui_kit::test]
fn stages_review_the_actual_miss_without_creating_a_paper(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    crate::tests::suggestions::seed(&db, 5, vec!["A".into(), "B".into(), "B".into()]);
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "suggestions");
    let i = cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        list.rows
            .iter()
            .position(|r| r.title.contains("分项进度"))
            .expect("missing skill stages")
    });
    click(cx, w, ("row", i));
    cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        assert!(list.rows[0].title.contains("需要巩固"));
        assert!(list.rows[0].detail.contains("1 / 3"));
        assert!(list.rows[0].note.contains("待复测 2"));
        assert!(list.rows[0].note.contains("UTC"));
        assert_eq!(list.rows[0].actions[0].0, "核对最近错题");
    });
    click(cx, w, ("row", 0usize));
    cx.update(|cx| {
        let app = v.read(cx);
        assert!(matches!(app.content(), Some(Content::Paper(p)) if p.review.is_some()));
        assert_eq!(app.sheet.index, 1);
    });
    let review = cx.update(|cx| v.read(cx).route.clone());
    for index in [1usize, 2] {
        if index == 2 {
            click(cx, w, ("paper-page", index));
        }
        for state in ["excluded", "approved"] {
            click(cx, w, "paper-evidence");
            cx.update(|cx| {
                let app = v.read(cx);
                assert_eq!(app.route, review, "changing evidence lost the return link");
                assert_eq!(app.sheet.index, index);
                let Some(Content::Paper(p)) = app.content() else {
                    panic!()
                };
                assert_eq!(p.items[index].state, state);
            });
        }
    }
    click(cx, w, "back");
    cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        assert!(list.rows[0].title.contains("需要巩固"));
    });
    assert_eq!(
        crate::assessment::history(&db, Language::En)
            .unwrap()
            .rows
            .len(),
        1
    );
}

#[gpui_kit::test]
fn evidence_pages_show_the_right_attempt_and_language(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    crate::tests::suggestions::seed(&db, 13, vec!["A".into(); 13]);
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, "suggestions");
    let i = cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        list.rows
            .iter()
            .position(|r| r.title.contains("作答依据"))
            .expect("missing evidence history")
    });
    click(cx, w, ("row", i));
    cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        assert_eq!(list.rows.len(), 10);
        assert!(list.rows[0].detail.contains("独立作答"));
    });
    click(cx, w, "next-page");
    let page = curriculum::practice_history(&db, Language::En, 10).unwrap();
    let index = page["data"]["entries"][0]["target"]["ordinal"]
        .as_u64()
        .unwrap();
    cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        assert_eq!(list.rows.len(), 3);
    });
    click(cx, w, ("row", 0usize));
    cx.update(|cx| assert_eq!(v.read(cx).sheet.index as u64, index));
    click(cx, w, "back");
    cx.update(|cx| assert_eq!(v.read(cx).page, 1));
    click(cx, w, "prev-page");
    click(cx, w, ("nav", Panel::Records as usize));
    click(cx, w, "next-page");
    click(cx, w, ("row", 0usize));
    cx.update(|cx| assert_eq!(v.read(cx).sheet.index as u64, index));
    click(cx, w, "back");
    cx.update(|cx| {
        assert_eq!(v.read(cx).page, 1);
        assert!(v.read(cx).route.panel() == Panel::Records);
    });
    click(cx, w, ("nav", Panel::Assessments as usize));
    click(cx, w, ("language", 1usize));
    click(cx, w, "suggestions");
    cx.update(|cx| {
        let Some(Content::List(list)) = v.read(cx).content() else {
            panic!()
        };
        assert!(!list.rows.iter().any(|r| r.title.contains("英语阅读")));
        assert!(list.rows.iter().any(|r| r.title.contains("作答依据")));
    });
}

#[gpui_kit::test]
fn opening_suggestions_never_starts_a_paper(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("lexdistill.db");
    let (w, v) = open_at(cx, dir.path(), 1260., 1160.);
    click(cx, w, ("nav", Panel::Assessments as usize));
    cx.update_window(w, |_, w, cx| {
        w.render_frame(cx);
        assert!(
            w.try_find("suggestions").is_some(),
            "missing practice suggestions"
        );
    })
    .unwrap();
    click(cx, w, "suggestions");
    cx.update(|cx| {
        let app = v.read(cx);
        let Some(Content::List(list)) = app.content() else {
            panic!("{:?}", app.error)
        };
        for label in ["今日加练", "推荐下一组", "英语阅读检测"] {
            assert!(list.rows.iter().any(|r| r.title.contains(label)), "{label}");
        }
    });
    assert_eq!(
        curriculum::assessment(&db, Language::En, AssessmentRead::Papers).unwrap()["data"],
        serde_json::json!([])
    );
}
