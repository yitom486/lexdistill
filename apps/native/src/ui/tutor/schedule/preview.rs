use super::*;
use gpui_kit::component::ActiveTheme;

impl Pane {
    pub(in crate::ui::tutor) fn schedule_preview(
        &self,
        i: usize,
        topic: &str,
        cx: &Context<Self>,
    ) -> Div {
        let colors = cx.theme().colors;
        let t = &self.state.turns[i];
        let id = t.id;
        let pending = i + 1 == self.state.turns.len() && self.running();
        let mut row = v_flex().gap_2().flex_shrink_0().child(
            div()
                .p_3()
                .rounded_lg()
                .bg(colors.accent)
                .child(topic.to_owned()),
        );
        if pending {
            return row.child(
                div()
                    .text_color(colors.muted_foreground)
                    .child("正在安排学习步骤…"),
            );
        }
        let revise = Button::new(("schedule-revise", i))
            .small()
            .ghost()
            .label("修改目标")
            .disabled(self.task.is_some() || self.state.phase != Phase::Ready)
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
                    p.mode = Mode::Schedule;
                }
            }));
        let plan = match self.proposals.0.get(&id) {
            Some(Ok(plan)) => plan,
            other => {
                let message = match other {
                    Some(Err(e)) => *e,
                    _ if t.cancelled => "已停止生成计划。",
                    _ => "计划未生成，请检查会话状态。",
                };
                return row
                    .child(div().text_color(colors.muted_foreground).child(message))
                    .child(revise);
            }
        };
        row = row
            .child(
                div()
                    .text_lg()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(format!(
                        "{}  ·  {} 分钟",
                        lesson::language(self.lang),
                        plan.minutes
                    )),
            )
            .children(plan.steps.iter().enumerate().map(|(j, step)| {
                v_flex()
                    .gap_1()
                    .pb_2()
                    .border_b_1()
                    .border_color(colors.border)
                    .child(
                        h_flex()
                            .justify_between()
                            .text_color(colors.primary)
                            .child(
                                Button::new(("schedule-material", i * 5 + j))
                                    .small()
                                    .outline()
                                    .label(format!(
                                        "0{}  {}  ·  预览",
                                        j + 1,
                                        step.tool.name(self.lang)
                                    ))
                                    .tooltip("从本机选材，单独打开，不启动计时")
                                    .disabled(
                                        self.task.is_some() || self.state.phase != Phase::Ready,
                                    )
                                    .on_click(
                                        cx.listener(move |p, _, _, cx| p.preview_step(id, j, cx)),
                                    ),
                            )
                            .child(format!("{} 分钟", step.minutes)),
                    )
                    .child(div().line_height(px(21.)).child(step.task.clone()))
            }));
        let plan = plan.clone();
        row.child(
            div()
                .text_xs()
                .text_color(colors.muted_foreground)
                .child("确认后在本机保存安排并计时，手动切换步骤。重开时暂停。"),
        )
        .child(
            h_flex().gap_2().justify_end().child(revise).child(
                Button::new(("schedule-start", i))
                    .primary()
                    .label("确认开始")
                    .disabled(self.task.is_some() || self.running())
                    .on_click(cx.listener(move |_, _, _, cx| {
                        cx.emit(Start {
                            id,
                            plan: plan.clone(),
                        })
                    })),
            ),
        )
    }
}
