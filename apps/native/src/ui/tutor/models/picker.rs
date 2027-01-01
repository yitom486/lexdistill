use super::*;
impl Pane {
    pub(in crate::ui::tutor) fn model_caption(&self) -> String {
        let (model, effort) = self.selection();
        let m = &self.models;
        let title = if let Some(actual) = &self.state.confirmed_model {
            format!("已确认 · {actual}")
        } else if let Some(id) = model {
            format!("已选 · {id}")
        } else if !self.bound()
            && let Some(c) = &m.catalog
        {
            format!("默认 · {}", c.default_model)
        } else {
            "Codex 默认模型".to_string()
        };
        format!("{title}  /  {}", effort.as_deref().unwrap_or("默认强度"))
    }

    pub(in crate::ui::tutor) fn model_bar(&self, cx: &Context<Self>) -> Div {
        let colors = cx.theme().colors;
        let m = &self.models;
        let caption = self.model_caption();
        let locked = self.bound();
        let hint = if self.saved.is_some() {
            "长期对话沿用原设置，关闭后可配置新对话。"
        } else if locked {
            "新建对话后可切换模型和推理强度。"
        } else {
            "从本机 Codex 读取模型和推理强度，不发送提问。"
        };
        if locked {
            return v_flex().gap_1().flex_shrink_0().child(
                div()
                    .id("session-model")
                    .w_full()
                    .px_2()
                    .py_1()
                    .rounded_md()
                    .text_xs()
                    .text_color(colors.foreground)
                    .bg(colors.accent)
                    .truncate()
                    .child(caption)
                    .test_support(),
            );
        }
        v_flex()
            .gap_1()
            .flex_shrink_0()
            .child(
                Button::new("model-settings")
                    .outline()
                    .small()
                    .w_full()
                    .icon(Symbol::Settings2)
                    .accessibility_label("模型与推理强度")
                    .tooltip(format!("{caption} · {hint}"))
                    .child(div().flex_1().min_w_0().truncate().child(if m.editing {
                        format!("返回 · {}", self.agent_name())
                    } else {
                        caption
                    }))
                    .disabled(self.task.is_some())
                    .on_click(cx.listener(|p, _, _, cx| {
                        if p.bound() {
                            return;
                        }
                        p.models.editing = !p.models.editing;
                        p.models.draft = p.models.selected().clone();
                        p.models.settings_scroll.set_offset(point(px(0.), px(0.)));
                        p.models.error = None;
                        if p.models.editing && p.models.catalog.is_none() {
                            p.discover(cx)
                        }
                        cx.notify();
                    })),
            )
            .when(!m.editing && self.models_block_send(), |v| {
                v.child(
                    div()
                        .text_xs()
                        .text_color(colors.danger)
                        .child("导师配置损坏或所选模型不可用，请重新配置。"),
                )
            })
    }
    pub(in crate::ui::tutor) fn model_options(&self, cx: &Context<Self>) -> Div {
        let m = &self.models;
        let colors = cx.theme().colors;
        let busy = m.loading.is_some();
        let mut body = v_flex()
            .gap_2()
            .flex_shrink_0()
            .child(
                h_flex()
                    .gap_2()
                    .child(div().flex_1().text_sm().child("模型与推理强度"))
                    .child(
                        Button::new("refresh-models")
                            .small()
                            .ghost()
                            .icon(Symbol::RefreshCw)
                            .tooltip("重新读取模型")
                            .accessibility_label("重新读取模型")
                            .disabled(busy)
                            .on_click(cx.listener(|p, _, _, cx| p.discover(cx))),
                    )
                    .child(
                        Button::new("save-model")
                            .primary()
                            .small()
                            .label("保存")
                            .disabled(busy || m.catalog.is_none())
                            .on_click(cx.listener(|p, _, _, cx| {
                                if !p.bound() && p.models.editing {
                                    p.models.error = p.models.save().err();
                                    p.models.settings_scroll.set_offset(point(px(0.), px(0.)));
                                    cx.notify();
                                }
                            })),
                    ),
            )
            .when_some(m.error, |v, e| {
                v.child(div().text_color(colors.danger).child(e))
            });
        if busy {
            return body.child("正在读取本机 Codex 模型…");
        }
        let Some(c) = &m.catalog else { return body };
        let selected = m.draft.model.as_ref();
        let current = c.models.iter().find(|entry| Some(&entry.value) == selected);
        body = body
            .child(
                div()
                    .text_xs()
                    .text_color(colors.muted_foreground)
                    .child("仅修改当前智能体。已有长期对话沿用原设置。"),
            )
            .child(
                Button::new("model-default")
                    .small()
                    .outline()
                    .justify_start()
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .truncate()
                            .child(format!("跟随 Codex · {}", c.default_model)),
                    )
                    .when(selected.is_none(), |b| b.primary())
                    .on_click(cx.listener(|p, _, _, cx| {
                        p.models.draft = Choice::default();
                        cx.notify()
                    })),
            );
        if let Some(entry) = current {
            body = body
                .child(div().text_sm().child(format!("推理强度 · {}", entry.label)))
                .child(
                    h_flex().flex_wrap().gap_1().children(
                        std::iter::once(None)
                            .chain(entry.efforts.iter().cloned().map(Some))
                            .enumerate()
                            .map(|(i, e)| {
                                Button::new(("effort", i))
                                    .small()
                                    .outline()
                                    .label(e.clone().unwrap_or_else(|| "默认".into()))
                                    .when(m.draft.effort == e, |b| b.primary())
                                    .on_click(cx.listener(move |p, _, _, cx| {
                                        p.models.draft.effort = e.clone();
                                        cx.notify()
                                    }))
                            }),
                    ),
                );
        }
        body.children(c.models.iter().enumerate().map(|(i, item)| {
            let id = item.value.clone();
            Button::new(("model", i))
                .small()
                .ghost()
                .w_full()
                .justify_start()
                .tooltip(id.clone())
                .when(selected == Some(&id), |b| {
                    b.bg(colors.accent).text_color(colors.primary)
                })
                .child(
                    div()
                        .min_w_0()
                        .flex_1()
                        .truncate()
                        .child(item.label.clone()),
                )
                .on_click(cx.listener(move |p, _, _, cx| {
                    if p.models.draft.model.as_ref() != Some(&id) {
                        p.models.draft = Choice {
                            model: Some(id.clone()),
                            effort: None,
                        };
                    }
                    p.models.settings_scroll.set_offset(point(px(0.), px(0.)));
                    cx.notify();
                }))
        }))
    }
}
