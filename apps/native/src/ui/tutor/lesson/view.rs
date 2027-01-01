use super::*;
use gpui_kit::component::{ActiveTheme, scroll::ScrollableElement as _};

impl Pane {
    fn ask_lesson(&mut self, id: Uuid, step: usize, w: &mut Window, cx: &mut Context<Self>) {
        if self.lessons.active != Some(id) || !self.visible || self.task.is_some() || self.running()
        {
            return;
        }
        let Some(practice) = self
            .lessons
            .by_turn
            .get(&id)
            .filter(|s| s.progress.step == step)
        else {
            return;
        };
        let Some(q) = practice.plan.items.get(step) else {
            return;
        };
        let Some(answer) = practice.progress.answers[step] else {
            return;
        };
        let text = format!(
            "请用另一个例子讲解这道题，帮我理解选项的区别。\n{}\n我选了{}，参考答案是{}。",
            q.question, q.choices[answer], q.choices[q.correct]
        );
        self.lessons.active = None;
        self.stage(Draft::Revise(&text), w, cx);
        if self.draft_error.is_none() {
            self.finder = None;
            self.mode = Mode::Chat;
        }
        cx.notify();
    }

    pub(in crate::ui::tutor) fn lesson_page(&self, cx: &Context<Self>) -> Option<Div> {
        let id = self.lessons.active?;
        let practice = self.lessons.by_turn.get(&id)?;
        let i = self
            .state
            .turns
            .iter()
            .position(|t| t.id == id && !t.cancelled)?;
        let colors = cx.theme().colors;
        let p = &practice.progress;
        let step = p.step;
        let action = |event: Action| {
            cx.listener(move |s: &mut Pane, _: &ClickEvent, _, cx| {
                if s.visible
                    && s.lessons.active == Some(id)
                    && s.card.is_none()
                    && s.task.is_none()
                    && let Some(current) = s.lessons.by_turn.get_mut(&id)
                    && current.progress.step == step
                {
                    if matches!(event, Action::Check) && current.progress.policy == Policy::Save {
                        s.check_lesson_answer(id, cx);
                        return;
                    }
                    current.apply(event);
                    if matches!(event, Action::Next | Action::Retry) {
                        s.lessons.scroll.set_offset(point(px(0.), px(0.)));
                    }
                    cx.notify();
                }
            })
        };
        let header = h_flex()
            .gap_2()
            .justify_between()
            .child(div().text_color(colors.primary).child("随堂练习"))
            .child(
                Button::new("lesson-back")
                    .ghost()
                    .small()
                    .label("返回对话")
                    .disabled(self.task.is_some())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if s.lessons.active == Some(id) {
                            s.lessons.active = None;
                            s.draft_error = None;
                            cx.notify();
                        }
                    })),
            );
        let mut body =
            v_flex()
                .gap_3()
                .flex_shrink_0()
                .child(
                    div()
                        .text_xl()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(practice.plan.title.clone()),
                )
                .child(h_flex().gap_1().children((0..3).map(|j| {
                    div().flex_1().h(px(4.)).rounded_full().bg(
                        if p.answers[j].is_some() || j == step {
                            colors.primary
                        } else {
                            colors.border
                        },
                    )
                })));
        let mut footer = h_flex().gap_2().justify_end().flex_wrap();
        if let Some(q) = practice.plan.items.get(step) {
            body = body
                .child(div().text_color(colors.primary).child(format!(
                    "0{} / 03    {}",
                    step + 1,
                    q.focus
                )))
                .child(
                    div()
                        .text_lg()
                        .line_height(px(26.))
                        .child(q.question.clone()),
                );
            if let Some(answer) = p.answers[step] {
                let correct = practice.correct(step);
                body = body.child(
                    v_flex()
                        .gap_2()
                        .rounded_lg()
                        .bg(colors.accent)
                        .p_3()
                        .child(
                            div()
                                .text_color(colors.primary)
                                .font_weight(FontWeight::SEMIBOLD)
                                .child(if correct { "答对了" } else { "答错了" }),
                        )
                        .child(format!(
                            "你的选择   {}   {}",
                            ["A", "B", "C"][answer],
                            q.choices[answer]
                        ))
                        .when(!correct, |v| {
                            v.child(format!(
                                "参考答案   {}   {}",
                                ["A", "B", "C"][q.correct],
                                q.choices[q.correct]
                            ))
                        })
                        .child(
                            div()
                                .mt_1()
                                .pt_2()
                                .border_t_1()
                                .border_color(colors.border)
                                .line_height(px(22.))
                                .child(q.explanation.clone()),
                        ),
                );
                footer = footer
                    .child(
                        Button::new("lesson-ask")
                            .outline()
                            .label("追问导师")
                            .tooltip("把当前题、你的选择和参考答案填入空草稿，确认后再发送")
                            .on_click(
                                cx.listener(move |s, _, w, cx| s.ask_lesson(id, step, w, cx)),
                            ),
                    )
                    .child(
                        Button::new("lesson-next")
                            .primary()
                            .label(if p.answers.contains(&None) {
                                "下一题"
                            } else {
                                "查看结果"
                            })
                            .on_click(action(Action::Next)),
                    );
            } else {
                body = body.children(q.choices.iter().enumerate().map(|(j, choice)| {
                    let selected = p.choice == Some(j);
                    let label = format!("{}    {}", ["A", "B", "C"][j], choice);
                    Button::new(("lesson-choice", j))
                        .w_full()
                        .justify_start()
                        .when_else(selected, |b| b.primary(), |b| b.outline())
                        .accessibility_label(label.clone())
                        .h_auto()
                        .py_3()
                        .child(div().min_w_0().flex_1().whitespace_normal().child(label))
                        .on_click(action(Action::Select(j)))
                }));
                footer = footer.child(
                    Button::new("lesson-check")
                        .primary()
                        .label(if self.task.is_some() {
                            "正在保存…"
                        } else {
                            "核对答案"
                        })
                        .disabled(self.task.is_some() || p.choice.is_none())
                        .on_click(action(Action::Check)),
                );
            }
        } else {
            let score = practice.score();
            body = body
                .child(
                    div()
                        .text_xl()
                        .text_color(colors.primary)
                        .child(format!("答对 {score} / 3")),
                )
                .when(p.policy == Policy::Save, |body| {
                    let first = p.marks.iter().flatten().filter(|m| m.first_correct).count();
                    body.child(
                        div()
                            .text_xs()
                            .text_color(colors.muted_foreground)
                            .child(format!(
                                "首答正确 {first} / 3  ·  重练答对 {} 题  ·  已保存",
                                score.saturating_sub(first)
                            )),
                    )
                })
                .children(practice.plan.items.iter().enumerate().map(|(j, q)| {
                    v_flex()
                        .gap_1()
                        .border_b_1()
                        .border_color(colors.border)
                        .pb_3()
                        .child(div().font_weight(FontWeight::SEMIBOLD).child(format!(
                            "{}  ·  {}",
                            q.focus,
                            if practice.correct(j) {
                                "答对"
                            } else {
                                "待巩固"
                            }
                        )))
                        .child(q.question.clone())
                        .child(
                            div()
                                .text_color(colors.muted_foreground)
                                .child(format!("参考答案  {}", q.choices[q.correct])),
                        )
                }));
            if score < 3 {
                footer = footer.child(
                    Button::new("lesson-retry")
                        .primary()
                        .label(format!("重练 {} 题", 3 - score))
                        .on_click(action(Action::Retry)),
                );
            }
            if self.lessons.recorded_summary(id) {
                let next = Button::new("lesson-followup")
                    .label("下一组")
                    .tooltip("按本机近期表现预览下一组，确认后再发给导师")
                    .disabled(self.task.is_some() || self.running())
                    .on_click(cx.listener(move |p, _, _, cx| p.preview_followup(id, cx)));
                footer = footer.child(if score == 3 {
                    next.primary()
                } else {
                    next.outline()
                });
            }
            footer = footer.child(self.answer_card(i, id, cx));
        }
        Some(
            v_flex()
                .min_h_0()
                .flex_1()
                .gap_4()
                .child(header)
                .child(
                    v_flex()
                        .id("lesson-body")
                        .flex_1()
                        .min_h_0()
                        .pr_2()
                        .overflow_y_scroll()
                        .track_scroll(&self.lessons.scroll)
                        .vertical_scrollbar(&self.lessons.scroll)
                        .child(body),
                )
                .child(div().text_xs().text_color(colors.muted_foreground).child(
                    if p.policy == Policy::Save {
                        "本机记录 · AI 参考答案，不计入题库成绩"
                    } else {
                        "仅本次 · 不保存随堂记录"
                    },
                ))
                .child(footer),
        )
    }
}
