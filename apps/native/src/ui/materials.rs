//! The editor owns only unsaved changes. Archive revisions and model requests
//! have separate commands and neither is triggered by navigating away.
use super::*;
use crate::{
    assessment::materials::{Draft, Metadata},
    question_file::Rights,
};
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use std::sync::Arc;

pub(super) struct Editor {
    meta: [Entity<InputState>; 3],
    body: Entity<TextareaState>,
    rights: Option<Rights>,
    fill: bool,
    split: bool,
}

impl StudyApp {
    pub(super) fn prepare_material(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.material.is_some() {
            return;
        }
        let Some(Content::Material(draft)) = self.content() else {
            return;
        };
        let d = draft.as_deref();
        let m = d.map(|d| &d.source);
        let values = m
            .map(|s| {
                [
                    s.label.clone(),
                    s.category.clone(),
                    s.url.clone().unwrap_or_default(),
                ]
            })
            .unwrap_or_default();
        let body = d.map(|d| d.text.clone()).unwrap_or_default();
        self.material = Some(Editor {
            meta: values.map(|s| cx.new(|cx| InputState::new(w, cx).default_value(s))),
            body: cx.new(|cx| TextareaState::new(w, cx).rows(6).default_value(body)),
            rights: m.map(|m| m.rights),
            fill: d.is_some_and(|d| d.fill),
            split: d.is_some_and(|d| d.split),
        })
    }

    fn material_action(&mut self, archive: bool, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let Some(e) = &self.material else { return };
        let Some(rights) = e.rights else {
            self.error = Some("请先确认原文的使用授权。".into());
            cx.notify();
            return;
        };
        let [label, category, url] = e
            .meta
            .each_ref()
            .map(|f| f.read(cx).value().trim().to_string());
        let draft = Draft {
            lang: self.prefs.lang,
            source: Metadata {
                label,
                category,
                url: (!url.is_empty()).then_some(url),
                rights,
            },
            text: e.body.read(cx).value().to_string(),
            fill: e.fill,
            split: e.split,
        };
        if archive {
            self.save(Write::Archive(Box::new(draft)), cx)
        } else {
            self.open(Route::CheckMaterial(Arc::new(draft)), cx)
        }
    }
    pub(super) fn material_actions(&self, cx: &Context<Self>) -> Div {
        h_flex().gap_2().child(
            Button::new("material-new")
                .primary()
                .label("添加原文")
                .disabled(self.busy())
                .on_click(cx.listener(|s, _, _, cx| s.open(Route::Material(None), cx))),
        )
    }
    pub(super) fn material_editor(&self, cx: &Context<Self>) -> Div {
        let Some(e) = &self.material else {
            return div();
        };
        let busy = self.busy();
        let ink = self.ink();
        let muted = |s: &'static str| div().text_color(ink.muted).text_sm().child(s);
        let fields = [
            ("material-label", "来源名称"),
            ("material-category", "分类"),
            ("material-url", "来源网址（选填）"),
        ];
        let modes = |split: bool, labels: [&'static str; 2], value: bool| {
            h_flex()
                .gap_1()
                .flex_wrap()
                .children(labels.into_iter().enumerate().map(|(i, name)| {
                    Button::new((if split { "split" } else { "kind" }, i))
                        .small()
                        .label(name)
                        .disabled(busy)
                        .when_else(value == (i == 1), |b| b.primary(), |b| b.outline())
                        .on_click(cx.listener(move |s, _, _, cx| {
                            if let Some(e) = &mut s.material {
                                if split {
                                    e.split = i == 1
                                } else {
                                    e.fill = i == 1
                                }
                                cx.notify();
                            }
                        }))
                }))
        };
        v_flex()
            .gap_4()
            .w_full()
            .min_w_0()
            .flex_shrink_0()
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .children(fields.into_iter().zip(&e.meta).map(|((id, label), f)| {
                        v_flex()
                            .gap_1()
                            .min_w(px(148.))
                            .flex_1()
                            .child(muted(label))
                            .child(
                                div()
                                    .id(id)
                                    .test_support()
                                    .child(Input::new(f).aria_label(label).disabled(busy)),
                            )
                    })),
            )
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .child(muted("使用授权"))
                    .children(
                        [Rights::Original, Rights::Authorized, Rights::Open]
                            .into_iter()
                            .enumerate()
                            .map(|(i, r)| {
                                Button::new(("rights", i))
                                    .small()
                                    .label(r.label())
                                    .disabled(busy)
                                    .when_else(
                                        e.rights == Some(r),
                                        |b| b.primary(),
                                        |b| b.outline(),
                                    )
                                    .on_click(cx.listener(move |s, _, _, cx| {
                                        if let Some(e) = &mut s.material {
                                            e.rights = Some(r);
                                            s.error = None;
                                            cx.notify();
                                        }
                                    }))
                            }),
                    ),
            )
            .child(
                v_flex()
                    .gap_2()
                    .child(muted("网址仅作来源记录，限不带参数和片段的 HTTPS 地址。"))
                    .child(
                        div().id("material-body").test_support().child(
                            Textarea::new(&e.body)
                                .aria_label("原文正文")
                                .h(px(192.))
                                .disabled(busy),
                        ),
                    )
                    .child(
                        h_flex()
                            .gap_3()
                            .flex_wrap()
                            .child(
                                Button::new("material-save")
                                    .outline()
                                    .small()
                                    .label("保存到原文库")
                                    .disabled(busy)
                                    .on_click(
                                        cx.listener(|s, _, _, cx| s.material_action(true, cx)),
                                    ),
                            )
                            .child(muted("仅保存在本机，最多 1 MiB。")),
                    ),
            )
            .child(
                v_flex()
                    .rounded_xl()
                    .bg(ink.subtle)
                    .gap_3()
                    .p_4()
                    .child(
                        div()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child("用当前正文出题"),
                    )
                    .child(muted(
                        "每段生成 1 题，每次最多 5 段。每段至少 10 个字符，合计最多 8000 个字符。",
                    ))
                    .child(
                        h_flex()
                            .gap_3()
                            .flex_wrap()
                            .child(modes(false, ["选择题", "填空题"], e.fill))
                            .child(modes(true, ["整篇一题", "按空行分段"], e.split)),
                    )
                    .child(
                        h_flex()
                            .gap_3()
                            .flex_wrap()
                            .child(
                                Button::new("material-preview")
                                    .primary()
                                    .label("预览选段")
                                    .disabled(busy)
                                    .on_click(
                                        cx.listener(|s, _, _, cx| s.material_action(false, cx)),
                                    ),
                            )
                            .child(muted("预览不发送，也不会改动已保存的原文。")),
                    ),
            )
    }
}
