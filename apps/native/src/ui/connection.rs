use super::*;
use crate::anki::connect::Command;
use gpui_kit::component::input::{Input, InputState};
use lexdistill_runtime::anki::Patch;
use lexdistill_storage::desktop::card_formats::anki::Settings;

pub(super) struct Form {
    pub(super) enabled: bool,
    pub(super) endpoint: Entity<InputState>,
}
impl StudyApp {
    pub(super) fn publishing_actions(&self, cx: &Context<Self>) -> Div {
        let button = |id: &'static str, label: &'static str, route: Route| {
            Button::new(id)
                .small()
                .outline()
                .label(label)
                .disabled(self.busy())
                .on_click(cx.listener(move |s, _, _, cx| s.open(route.clone(), cx)))
        };
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(button("anki-connect", "AnkiConnect", Route::Anki))
            .child(button("formats", "卡片模板", Route::Formats))
    }
    pub(super) fn prepare_connection(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.connection.is_none()
            && let Some(Content::Anki(s)) = self.content()
        {
            let endpoint = cx.new(|cx| InputState::new(w, cx).default_value(s.endpoint.clone()));
            cx.observe(&endpoint, |_, _, cx| cx.notify()).detach();
            self.connection = Some(Form {
                enabled: s.enabled,
                endpoint,
            })
        }
    }
    fn apply_connection(&mut self, probe: bool, cx: &mut Context<Self>) {
        let (Some(Content::Anki(s)), Some(form)) = (self.content(), &self.connection) else {
            return;
        };
        let previous = Settings {
            enabled: s.enabled,
            endpoint: s.endpoint.clone(),
        };
        let command = if probe {
            Command::Probe(previous)
        } else {
            Command::Save(
                previous,
                Patch {
                    enabled: Some(form.enabled),
                    endpoint: Some(form.endpoint.read(cx).value().to_string()),
                },
            )
        };
        self.save(Write::Anki(command), cx)
    }
    pub(super) fn anki_settings(&self, s: &Settings, cx: &Context<Self>) -> Div {
        let Some(form) = self.connection.as_ref() else {
            return div();
        };
        let changed =
            s.enabled != form.enabled || form.endpoint.read(cx).value().as_ref() != s.endpoint;
        let busy = self.busy();
        let button =
            |id: &'static str, label: &'static str| Button::new(id).label(label).disabled(busy);
        let help = "此设置对三种语言生效。仅在点击检测或确认推送时连接本机。请先在 Anki 安装并启用 AnkiConnect。";
        v_flex()
            .gap_3()
            .child("本机 AnkiConnect")
            .child(div().text_sm().text_color(self.ink().muted).child(help))
            .child(
                h_flex().gap_2().child(
                    button(
                        "anki-enabled",
                        if form.enabled {
                            "已启用"
                        } else {
                            "已停用"
                        },
                    )
                    .when_else(form.enabled, |b| b.primary(), |b| b.outline())
                    .on_click(cx.listener(|s, _, _, cx| {
                        if let Some(f) = &mut s.connection {
                            f.enabled = !f.enabled;
                            cx.notify();
                        }
                    })),
                ),
            )
            .child("本机地址")
            .child(
                Input::new(&form.endpoint)
                    .aria_label("本机 AnkiConnect 地址")
                    .disabled(busy),
            )
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .child(
                        button("save-anki", "保存设置")
                            .primary()
                            .on_click(cx.listener(|s, _, _, cx| s.apply_connection(false, cx))),
                    )
                    .child(
                        button("probe-anki", "检测连接")
                            .outline()
                            .disabled(busy || changed || !s.enabled)
                            .on_click(cx.listener(|s, _, _, cx| s.apply_connection(true, cx))),
                    )
                    .child(
                        button("anki-cards", "选择卡片")
                            .outline()
                            .disabled(busy || changed || !s.enabled)
                            .on_click(cx.listener(|s, _, _, cx| s.open(Route::AnkiCards, cx))),
                    ),
            )
            .when(changed, |c| {
                c.child(
                    div()
                        .text_sm()
                        .child("请先保存更改，再检测连接或选择卡片。"),
                )
            })
    }
}
