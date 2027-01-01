use super::*;
use gpui_kit::component::{ActiveTheme, input::Textarea, scroll::ScrollableElement as _};

impl Pane {
    pub(in crate::ui::tutor) fn writing_page(&self, cx: &Context<Self>) -> Option<Div> {
        let origin = self.lessons.writing?;
        let (sheet, title) = match origin {
            Origin::Sample => (self.lessons.sample.as_ref()?, "咖啡店点单 · 离线示例"),
            Origin::Lesson(id) => {
                let practice = self.lessons.by_turn.get(&id)?;
                (
                    practice.progress.sheet.as_ref()?,
                    practice.plan.title.as_str(),
                )
            }
        };
        let step = sheet.step;
        let item = &sheet.items[step];
        let colors = cx.theme().colors;
        let button =
            |id: &'static str, label: &'static str, op| {
                Button::new(id).small().label(label).on_click(cx.listener(
                    move |p: &mut Pane, _, w, cx| p.writing_action(origin, step, op, w, cx),
                ))
            };
        let header = h_flex()
            .justify_between()
            .gap_2()
            .child(
                div()
                    .text_color(colors.primary)
                    .child(format!("{} · 自由作答", language(self.lang))),
            )
            .child(button("writing-back", "返回对话", Op::Back).ghost());
        let body = v_flex()
            .gap_3()
            .flex_shrink_0()
            .child(
                div()
                    .text_xs()
                    .text_color(colors.muted_foreground)
                    .child(format!("{} / 3   ·   {title}", step + 1)),
            )
            .child(
                div()
                    .text_lg()
                    .line_height(px(26.))
                    .child(item.prompt.question.clone()),
            )
            .child(Textarea::new(&item.input).aria_label("我的回答"))
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .child(
                        button(
                            "writing-hint",
                            ["提示 1", "提示 2", "已看完提示"][item.hints],
                            Op::Hint,
                        )
                        .outline()
                        .disabled(item.hints == 2 || item.revealed),
                    )
                    .child(
                        button(
                            "writing-reveal",
                            if item.revealed {
                                "收起参考"
                            } else {
                                "对照参考"
                            },
                            Op::Reveal,
                        )
                        .outline(),
                    ),
            )
            .children(
                item.prompt
                    .hints
                    .iter()
                    .take(item.hints)
                    .enumerate()
                    .map(|(i, text)| {
                        div()
                            .text_color(colors.primary)
                            .child(format!("提示 {}   {text}", i + 1))
                    }),
            )
            .when(item.revealed, |body| {
                body.child(
                    v_flex()
                        .id("writing-reference")
                        .gap_2()
                        .rounded_lg()
                        .bg(colors.accent)
                        .p_3()
                        .child(
                            div()
                                .text_xs()
                                .text_color(colors.primary)
                                .child("参考表达 · 答案可以不同"),
                        )
                        .child(div().text_lg().child(item.prompt.reference.clone()))
                        .child(item.prompt.explanation.clone())
                        .test_support(),
                )
            });
        Some(
            v_flex()
                .min_h_0()
                .flex_1()
                .gap_3()
                .child(header)
                .child(
                    v_flex()
                        .id("writing-body")
                        .min_h_0()
                        .flex_1()
                        .pr_2()
                        .overflow_y_scroll()
                        .track_scroll(&sheet.scroll)
                        .vertical_scrollbar(&sheet.scroll)
                        .child(body),
                )
                .child(
                    div()
                        .text_xs()
                        .text_color(colors.muted_foreground)
                        .child("仅本次，不计分。点评会将本题和回答填入草稿，确认后才发送。"),
                )
                .child(
                    h_flex()
                        .gap_1()
                        .flex_wrap()
                        .justify_between()
                        .child(
                            button("writing-prev", "上一题", Op::Previous)
                                .outline()
                                .disabled(step == 0),
                        )
                        .child(if step == 2 {
                            button("writing-done", "完成", Op::Back).outline()
                        } else {
                            button("writing-next", "下一题", Op::Next).outline()
                        })
                        .child(button("writing-review", "导师点评", Op::Review).primary()),
                ),
        )
    }
}
