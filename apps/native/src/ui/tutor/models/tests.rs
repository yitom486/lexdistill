use super::{Catalog, Choice, Language, Settings, Uuid};
use crate::ui::tests::{click, open};
use gpui_kit::{AppContext, TestAppContext, test::TestWindowExt};
use serde_json::json;

fn catalog() -> Catalog {
    Catalog::decode(json!({"defaultModel":"second","models":[
        {"value":"first","label":"First","efforts":["high"]},
        {"value":"second","label":"Second","efforts":["low"]}]}))
    .unwrap()
}
#[gpui_kit::test]
fn configured_model_is_scoped_and_saved_without_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let draft = cx.update(|cx| {
        pane.update(cx, |p, cx| {
            p.models.catalog = Some(catalog());
            p.editor.as_ref().unwrap().read(cx).value().to_string()
        })
    });
    click(cx, window, "model-settings");
    click(cx, window, ("model", 0usize));
    click(cx, window, ("effort", 1usize));
    click(cx, window, "save-model");
    let expected = (Some("first".to_owned()), Some("high".to_owned()));
    assert_eq!(cx.update(|cx| pane.read(cx).selection()), expected);
    click(cx, window, "model-settings");
    click(cx, window, ("model", 1usize));
    cx.update(|cx| assert!(pane.read(cx).models.draft.effort.is_none()));
    click(cx, window, "model-settings");
    click(cx, window, "toggle-tutor");
    click(cx, window, "toggle-tutor");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.selection(), expected);
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value().to_string(),
            draft
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
    let en = Settings::load(dir.path(), Language::En).selected().clone();
    assert_eq!((en.model, en.effort), expected);
    assert_eq!(
        Settings::load(dir.path(), Language::Ko).selected().clone(),
        Choice::default()
    );
    click(cx, window, "saved");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.saved.is_some());
        assert_eq!(
            (
                p.state.requested_model.clone(),
                p.state.requested_effort.clone()
            ),
            expected
        );
        assert!(p.state.confirmed_model.is_none());
    });
    click(cx, window, "close-saved");
}

#[gpui_kit::test]
fn restored_history_owns_its_settings_even_if_defaults_differ(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    let path = dir.path().join("tutor-en.json");
    std::fs::write(
        &path,
        json!({"version":1,"owner":lexdistill_runtime::OWNER,"language":"en",
        "model":"second","effort":"low","session":"stored","pending":false,
        "turns":[{"id":Uuid::new_v4(),"question":"hello","answer":"hi","cancelled":false}]})
        .to_string(),
    )
    .unwrap();
    click(cx, window, "toggle-tutor");
    click(cx, window, "saved");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    cx.update(|cx| {
        let p = pane.read(cx);
        assert_eq!(p.selection(), (Some("second".into()), Some("low".into())));
        assert!(p.state.confirmed_model.is_none());
    });
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("session-model").is_some());
        assert!(w.try_find("model-settings").is_none());
    })
    .unwrap();
    click(cx, window, "close-saved");
    assert_eq!(cx.update(|cx| pane.read(cx).selection()), (None, None));
}

#[test]
fn invalid_model_effort_does_not_replace_a_saved_preference() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = Settings::load(dir.path(), Language::Ja);
    s.catalog = Some(catalog());
    s.draft = Choice {
        model: Some("first".into()),
        effort: Some("high".into()),
    };
    s.save().unwrap();
    s.draft.model = Some("second".into());
    assert!(s.save().is_err());
    assert_eq!(
        Settings::load(dir.path(), Language::Ja).selected().clone(),
        *s.selected()
    );
    std::fs::write(&s.path, "broken").unwrap();
    assert!(Settings::load(dir.path(), Language::Ja).corrupted);
}

#[gpui_kit::test]
fn agent_configuration_is_offline_and_separate_from_the_draft(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, ("starter", 0usize));
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let editor = cx.update(|cx| pane.read(cx).editor.clone().unwrap());
    let draft = cx.update(|cx| editor.read(cx).value().to_string());
    click(cx, window, "agent-settings");
    click(cx, window, ("agent-template", 0usize));
    click(cx, window, "agent-save");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.models.loading.is_none() && p.task.is_none() && p.state.turns.is_empty());
        assert_eq!(editor.read(cx).value().to_string(), draft);
    });
    let data = std::fs::read(dir.path().join("tutor-options-en.json")).unwrap();
    let data: serde_json::Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(data["active"], 1);
    assert!(!dir.path().join("tutor-options-ja.json").exists());
}

#[gpui_kit::test]
fn agent_model_is_independent_and_delete_needs_confirmation(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tutor-options-en.json");
    std::fs::write(&path, r#"{"model":"second","effort":"low"}"#).unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    cx.update(|cx| pane.update(cx, |p, _| p.models.catalog = Some(catalog())));
    let active = |cx: &mut TestAppContext| {
        cx.update(|cx| {
            let p = pane.read(cx);
            (p.agent_name().to_owned(), p.selection())
        })
    };
    let original = active(cx);
    assert_eq!(original.1, (Some("second".into()), Some("low".into())));
    click(cx, window, "agent-settings");
    click(cx, window, ("agent-template", 1usize));
    click(cx, window, "agent-save");
    assert_eq!(active(cx).0, "写作教练");
    click(cx, window, "model-settings");
    click(cx, window, ("model", 0usize));
    click(cx, window, ("effort", 1usize));
    click(cx, window, "save-model");
    let custom = active(cx);
    assert_eq!(custom.1, (Some("first".into()), Some("high".into())));
    click(cx, window, "agent-settings");
    click(cx, window, ("use-agent", 0usize));
    assert_eq!(active(cx), original);
    click(cx, window, "agent-settings");
    click(cx, window, ("use-agent", 1usize));
    assert_eq!(active(cx), custom);
    click(cx, window, "saved");
    cx.update(|cx| {
        let p = pane.read(cx);
        assert!(p.saved.is_some());
        assert_eq!(p.session_persona.as_ref().unwrap().name, "写作教练");
    });
    click(cx, window, "agent-settings");
    cx.update_window(window, |_, w, cx| {
        w.render_frame(cx);
        assert!(w.try_find("new-agent").is_none());
    })
    .unwrap();
    click(cx, window, "agent-back");
    click(cx, window, "close-saved");
    click(cx, window, "agent-settings");
    click(cx, window, ("edit-agent", 1usize));
    click(cx, window, "remove-agent");
    assert_eq!(Settings::load(dir.path(), Language::En).library.active, 1);
    click(cx, window, "confirm-remove-agent");
    assert_eq!(active(cx), original);
    assert!(
        Settings::load(dir.path(), Language::En)
            .library
            .profiles
            .is_empty()
    );
}

#[gpui_kit::test]
fn invalid_or_duplicate_role_never_overwrites_settings(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    let pane = cx.update(|cx| view.read(cx).tutors.selected().unwrap());
    let path = dir.path().join("tutor-options-en.json");
    click(cx, window, "agent-settings");
    click(cx, window, "new-agent");
    click(cx, window, "agent-save");
    assert!(!path.exists());
    cx.update(|cx| assert!(pane.read(cx).models.error.is_some()));
    click(cx, window, "agent-back");
    click(cx, window, ("agent-template", 0usize));
    click(cx, window, "agent-save");
    let original = std::fs::read(&path).unwrap();
    click(cx, window, "agent-settings");
    click(cx, window, ("agent-template", 0usize));
    click(cx, window, "agent-save");
    cx.update(|cx| assert!(pane.read(cx).models.error.is_some()));
    assert_eq!(std::fs::read(&path).unwrap(), original);
}

#[gpui_kit::test]
fn agent_starter_uses_its_own_opening_without_sending(cx: &mut TestAppContext) {
    let dir = tempfile::tempdir().unwrap();
    let (window, view) = open(cx, dir.path());
    click(cx, window, "toggle-tutor");
    click(cx, window, "agent-settings");
    click(cx, window, ("agent-template", 0usize));
    click(cx, window, "agent-save");
    click(cx, window, ("starter", 0usize));
    cx.update(|cx| {
        let pane = view.read(cx).tutors.selected().unwrap();
        let p = pane.read(cx);
        assert_eq!(
            p.editor.as_ref().unwrap().read(cx).value().to_string(),
            "请扮演咖啡店店员，和我练习点单。"
        );
        assert!(p.task.is_none() && p.state.turns.is_empty());
    });
}
