use super::agents::{Page, TEMPLATES};
use super::*;
use gpui_kit::component::{
    input::{Input, Textarea},
    scroll::ScrollableElement as _,
};

impl Pane {
    pub(in crate::ui::tutor) fn agent_button(&self, cx: &Context<Self>) -> Button {
        let label = self.agent_name().to_owned();
        Button::new("agent-settings")
            .ghost()
            .small()
            .flex_1()
            .min_w_0()
            .icon(Symbol::Sparkles)
            .justify_start()
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(label.clone()),
            )
            .child(gpui_kit::component::Icon::new(Symbol::Settings2).small())
            .accessibility_label(format!("智能体设置 · {label}"))
            .tooltip(if self.bound() {
                "查看本次对话的智能体"
            } else {
                "选择或创建智能体"
            })
            .disabled(self.running() || self.task.is_some())
            .on_click(cx.listener(|p, _, _, cx| {
                if !p.running() && p.task.is_none() {
                    p.agent_page(Some(Page::List), cx)
                }
            }))
    }

    fn agent_list(&self, cx: &Context<Self>) -> Div {
        let colors = cx.theme().colors;
        let lib = &self.models.library;
        let mut list = v_flex().gap_2().flex_shrink_0().child(
            div()
                .text_xs()
                .text_color(colors.muted_foreground)
                .child("当前语种 · 选择后用于新对话"),
        );
        for (i, name) in std::iter::once("通用导师")
            .chain(lib.profiles.iter().map(|p| p.role.name.as_str()))
            .enumerate()
        {
            let label = name.to_owned();
            list = list.child(
                h_flex()
                    .gap_1()
                    .child(
                        Button::new(("use-agent", i))
                            .outline()
                            .flex_1()
                            .min_w_0()
                            .justify_start()
                            .when(lib.active == i, |b| b.primary().icon(Symbol::Check))
                            .child(div().truncate().min_w_0().child(label.clone()))
                            .tooltip(label.clone())
                            .on_click(cx.listener(move |p, _, _, cx| {
                                let mut next = p.models.library.clone();
                                next.active = i;
                                p.apply_library(next, cx);
                            })),
                    )
                    .when(i > 0, |row| {
                        row.child(
                            Button::new(("edit-agent", i))
                                .small()
                                .ghost()
                                .icon(Symbol::SquarePen)
                                .tooltip("编辑智能体")
                                .accessibility_label(format!("编辑 {label}"))
                                .on_click(cx.listener(move |p, _, w, cx| {
                                    p.edit_agent(Some(i - 1), ("", "", ""), w, cx)
                                })),
                        )
                    }),
            );
        }
        list.child(
            div()
                .pt_3()
                .text_xs()
                .text_color(colors.muted_foreground)
                .child("从模板创建"),
        )
        .children(TEMPLATES.into_iter().enumerate().map(|(i, template)| {
            Button::new(("agent-template", i))
                .outline()
                .justify_start()
                .icon(Symbol::Plus)
                .label(template.0)
                .on_click(cx.listener(move |p, _, w, cx| p.edit_agent(None, template, w, cx)))
        }))
        .child(
            Button::new("new-agent")
                .primary()
                .icon(Symbol::Plus)
                .label("自定义智能体")
                .on_click(cx.listener(|p, _, w, cx| p.edit_agent(None, ("", "", ""), w, cx))),
        )
        .child(
            div()
                .text_xs()
                .text_color(colors.muted_foreground)
                .child("每个智能体单独保存模型与推理强度。角色说明不会增加工具权限。"),
        )
    }

    pub(in crate::ui::tutor) fn agent_panel(&self, cx: &Context<Self>) -> Div {
        let m = &self.models;
        let page = m.agents.as_ref().expect("agent settings open");
        let colors = cx.theme().colors;
        let detail = !matches!(page, Page::List);
        let mut body = v_flex()
            .id("agent-page")
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .track_scroll(&m.settings_scroll)
            .vertical_scrollbar(&m.settings_scroll)
            .pr_3()
            .gap_3();
        let mut header = h_flex()
            .flex_shrink_0()
            .gap_1()
            .child(
                Button::new("agent-back")
                    .small()
                    .ghost()
                    .icon(Symbol::ArrowLeft)
                    .tooltip("返回")
                    .accessibility_label("返回")
                    .on_click(cx.listener(move |p, _, _, cx| {
                        p.agent_page(detail.then_some(Page::List), cx)
                    })),
            )
            .child(
                div()
                    .flex_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(if self.bound() {
                        "当前智能体"
                    } else {
                        "智能体设置"
                    }),
            );
        if self.bound() {
            body = body
                .child(div().text_base().child(self.agent_name().to_owned()))
                .child(self.persona().map_or(
                    "根据当前语种讲解，默认使用简体中文。".to_owned(),
                    |r| r.instructions.clone(),
                ))
                .child(self.model_bar(cx))
                .child(
                    div()
                        .text_xs()
                        .text_color(colors.muted_foreground)
                        .child("本次对话沿用原配置。结束后可切换智能体。"),
                );
        } else {
            match page {
                Page::List => body = body.child(self.agent_list(cx)),
                Page::Edit {
                    index,
                    name,
                    instructions,
                    opening,
                } => {
                    header = header.child(
                        Button::new("agent-save")
                            .small()
                            .primary()
                            .label("保存并使用")
                            .on_click(cx.listener(|p, _, _, cx| p.save_agent(cx))),
                    );
                    body = body
                        .child("名称")
                        .child(Input::new(name).aria_label("智能体名称"))
                        .child("角色说明")
                        .child(
                            Textarea::new(instructions)
                                .aria_label("角色说明")
                                .h(px(142.)),
                        )
                        .child(div().text_xs().text_color(colors.muted_foreground).child(
                            "最多 2000 字。本机明文保存，随每次提问发送，请勿填写密钥或隐私信息。",
                        ))
                        .child("开场提问（可选）")
                        .child(Input::new(opening).aria_label("开场提问"))
                        .when(index.is_none(), |v| {
                            v.child(
                                div()
                                    .text_xs()
                                    .text_color(colors.muted_foreground)
                                    .child("初始模型和推理强度沿用当前选择，保存后可单独修改。"),
                            )
                        })
                        .when_some(*index, |v, i| {
                            v.child(
                                Button::new("remove-agent")
                                    .small()
                                    .ghost()
                                    .label("删除智能体")
                                    .on_click(cx.listener(move |p, _, _, cx| {
                                        p.agent_page(Some(Page::Remove(i)), cx)
                                    })),
                            )
                        });
                }
                Page::Remove(i) => {
                    let i = *i;
                    body = body
                        .child(format!(
                            "删除「{}」？已有长期对话保留原角色。",
                            m.library.profiles[i].role.name
                        ))
                        .child(
                            Button::new("confirm-remove-agent")
                                .outline()
                                .label("确认删除")
                                .on_click(cx.listener(move |p, _, _, cx| {
                                    let mut next = p.models.library.clone();
                                    next.remove(i);
                                    p.apply_library(next, cx);
                                })),
                        );
                }
            }
        }
        v_flex()
            .flex_1()
            .min_h_0()
            .gap_3()
            .child(header)
            .when_some(m.error, |v, e| {
                v.child(div().text_color(colors.danger).child(e))
            })
            .child(body)
    }
}
