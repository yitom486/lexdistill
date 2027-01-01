use super::*;
use gpui_kit::component::ActiveTheme;

impl Pane {
    pub(in crate::ui::tutor) fn lesson_preview(
        &self,
        i: usize,
        topic: &str,
        cx: &Context<Self>,
    ) -> Div {
        let colors = cx.theme().colors;
        let turn = &self.state.turns[i];
        let id = turn.id;
        let row = v_flex().gap_2().flex_shrink_0().child(
            div()
                .rounded_lg()
                .p_3()
                .bg(colors.accent)
                .child(topic.to_owned()),
        );
        let Some(practice) = self.lessons.by_turn.get(&id) else {
            let pending = i + 1 == self.state.turns.len() && self.running();
            let status = if turn.cancelled {
                "已停止出题"
            } else if pending {
                "正在安排 3 道练习…"
            } else {
                "练习未通过完整性检查，请修改主题后重试。"
            };
            return row
                .child(div().text_color(colors.muted_foreground).child(status))
                .when(!pending && self.state.phase == Phase::Ready, |v| {
                    v.child(
                        Button::new(("lesson-revise", i))
                            .outline()
                            .small()
                            .label("重新编辑主题")
                            .disabled(self.task.is_some())
                            .on_click(cx.listener(move |p, _, w, cx| {
                                let Some(topic) = p
                                    .state
                                    .turns
                                    .get(i)
                                    .filter(|t| t.id == id)
                                    .and_then(|t| goal(p.lang, &t.question))
                                    .map(str::to_owned)
                                else {
                                    return;
                                };
                                p.stage(Draft::Revise(&topic), w, cx);
                                if p.draft_error.is_none() {
                                    p.mode = Mode::Lesson;
                                }
                            })),
                    )
                });
        };
        let step = practice.progress.step;
        let initial = practice.progress.policy == Policy::Undecided;
        let label = if initial {
            "开始并记录"
        } else if step == 3 {
            "查看结果"
        } else if step > 0 || practice.progress.choice.is_some() {
            "继续练习"
        } else {
            "开始练习"
        };
        row.child(
            div()
                .text_xs()
                .text_color(colors.primary)
                .child("随堂练习  /  3 步"),
        )
        .child(
            div()
                .text_lg()
                .font_weight(FontWeight::SEMIBOLD)
                .child(practice.plan.title.clone()),
        )
        .children(practice.plan.items.iter().enumerate().map(|(j, item)| {
            h_flex()
                .gap_3()
                .child(
                    div()
                        .text_xs()
                        .text_color(colors.muted_foreground)
                        .child(format!("0{}", j + 1)),
                )
                .child(item.focus.clone())
        }))
        .when(initial, |row| {
            row.child(div().text_xs().text_color(colors.muted_foreground).child(
                "记录后，主题、考点和作答进度会留在本机，用于今日推荐。清空对话仍保留记录。",
            ))
        })
        .child(
            h_flex()
                .gap_2()
                .flex_wrap()
                .child(
                    Button::new(("lesson-start", i))
                        .primary()
                        .label(label)
                        .disabled(self.running() || self.task.is_some())
                        .on_click(
                            cx.listener(move |p, _, _, cx| p.open_lesson(id, Policy::Save, cx)),
                        ),
                )
                .when(initial, |r| {
                    r.child(
                        Button::new(("lesson-once", i))
                            .outline()
                            .label("仅本次")
                            .disabled(self.running() || self.task.is_some())
                            .on_click(
                                cx.listener(move |p, _, _, cx| p.open_lesson(id, Policy::Once, cx)),
                            ),
                    )
                })
                .child(
                    Button::new(("lesson-write", i))
                        .outline()
                        .label("自由作答")
                        .tooltip("不看选项，自己写答案。仅本次，不计分。")
                        .disabled(self.running() || self.task.is_some())
                        .on_click(cx.listener(move |p, _, w, cx| {
                            p.open_writing(writing::Origin::Lesson(id), w, cx)
                        })),
                ),
        )
    }
}
