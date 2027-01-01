use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{input::Textarea, scroll::ScrollableElement as _},
};
use lexdistill_agent::tutor::LearningTool;

impl Pane {
    fn controls(&self, cx: &Context<Self>) -> Div {
        let previous = self.state.turns.last().map(|t| t.id);
        let locked = self.task.is_some() || self.running();
        let row = h_flex().gap_2().flex_wrap();
        if let Some(saved_id) = self.saved {
            row.child(
                Button::new("close-saved")
                    .outline()
                    .small()
                    .label("关闭长期对话")
                    .disabled(locked)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.request(
                            Request::CloseSaved {
                                saved_id,
                                previous,
                                forget: false,
                            },
                            cx,
                        )
                    })),
            )
        } else if let Some(turn_id) = previous {
            row.child(
                Button::new("reset")
                    .outline()
                    .small()
                    .label("新建对话")
                    .disabled(locked)
                    .on_click(
                        cx.listener(move |s, _, _, cx| s.request(Request::Reset { turn_id }, cx)),
                    ),
            )
        } else {
            row.child(
                Button::new("learning")
                    .outline()
                    .small()
                    .label(if self.learning {
                        if self.output_mode() == Mode::Schedule {
                            "改为只按目标"
                        } else {
                            "关闭学情查询"
                        }
                    } else {
                        if self.output_mode() == Mode::Schedule {
                            "结合学情安排"
                        } else {
                            "开启学情查询"
                        }
                    })
                    .disabled(locked)
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.learning = !s.learning;
                        cx.notify();
                    })),
            )
            .child(
                Button::new("saved")
                    .outline()
                    .small()
                    .label("长期对话")
                    .tooltip("在本机明文保存。重开时恢复原智能体和模型，不查询学情。")
                    .disabled(locked || self.learning || self.models_block_send())
                    .on_click(cx.listener(|s, _, _, cx| s.open_saved(cx))),
            )
        }
    }
}
impl Render for Pane {
    fn render(&mut self, w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        use gpui_kit::component::ActiveTheme;
        let editor = self.draft_editor(w, cx);
        let colors = cx.theme().colors;
        let waiting = self.task.is_some();
        let status = if self.saved.is_some() {
            "长期对话 · 本机明文保存"
        } else if self.learning {
            "临时对话 · 学情逐次授权"
        } else {
            "临时对话 · 退出后清空"
        };
        let shell = v_flex()
            .size_full()
            .bg(colors.background)
            .border_l_1()
            .border_color(colors.border)
            .p_4()
            .gap_3()
            .text_sm();
        let shell = shell.when_some(self.draft_error, |v, e| {
            v.child(div().text_xs().text_color(colors.danger).child(e))
        });
        if let Some(form) = &self.memory.editor {
            return shell.child(self.memory_page(form, cx));
        }
        if self.pick.is_some() {
            return shell.child(self.pick_page(cx));
        }
        if let Some(card) = &self.card {
            return shell.child(self.card_editor(card, cx));
        }
        if let Some(page) = self.writing_page(cx) {
            return shell.child(page);
        }
        if let Some(page) = self.lesson_page(cx) {
            return shell.child(page);
        }
        if self.models.agents.is_some() {
            return shell.child(self.agent_panel(cx));
        }
        if self.models.editing {
            return shell.child(self.model_bar(cx)).child(
                v_flex()
                    .id("model-page")
                    .flex_1()
                    .min_h_0()
                    .pr_3()
                    .overflow_y_scroll()
                    .track_scroll(&self.models.settings_scroll)
                    .vertical_scrollbar(&self.models.settings_scroll)
                    .child(self.model_options(cx)),
            );
        }
        let mut col = shell
            .child(h_flex().gap_1().child(self.agent_button(cx)).when(
                !self.state.turns.is_empty(),
                |r| {
                    r.when(self.finder.is_none(), |r| r.child(self.find_button(cx)))
                        .child(
                            Button::new("jump-latest")
                                .ghost()
                                .small()
                                .icon(Symbol::ArrowDown)
                                .tooltip("回到最新回答")
                                .accessibility_label("回到最新回答")
                                .on_click(cx.listener(|s, _, _, cx| {
                                    s.finder = None;
                                    s.scroll.scroll_to_bottom();
                                    cx.notify();
                                })),
                        )
                },
            ))
            .child(
                div()
                    .text_xs()
                    .text_color(colors.muted_foreground)
                    .child(format!("{status}  ·  {}/20", self.state.turns.len())),
            )
            .child(self.controls(cx).child(self.memory_button(cx)))
            .when_some(self.finder.as_ref(), |v, find| v.child(find.bar(cx)))
            .child(self.transcript(&editor, cx));
        if let Some(error) = self.error.or(self.state.error) {
            col = col.child(
                div()
                    .id("tutor-error")
                    .text_color(colors.danger)
                    .child(error)
                    .test_support(),
            );
        }

        if let Some(a) = self.state.approval.as_ref() {
            let data = match a.tool {
                LearningTool::PracticeProgress => {
                    "近 30 天练习状态统计和最近最多 200 次题库作答的答对数、题数及末次答错题数"
                }
                LearningTool::SkillTotals => "答题与正确率汇总",
                LearningTool::DueCards => "到期卡片数",
                LearningTool::WeakSkills => "最多三项薄弱技能的编号、作答数和答对数",
            };
            let (turn_id, ticket) = (a.turn_id, a.id);
            col = col
                .child(div().child(format!("允许向 Codex 发送当前语种的{data}吗？")))
                .child(
                    h_flex().gap_2().children(
                        [(false, "拒绝"), (true, "允许本次")]
                            .into_iter()
                            .map(|(allow, label)| {
                                Button::new(label)
                                    .outline()
                                    .small()
                                    .label(label)
                                    .disabled(waiting)
                                    .on_click(cx.listener(move |s, _, _, cx| {
                                        s.request(
                                            Request::Answer {
                                                turn_id,
                                                ticket,
                                                allow,
                                            },
                                            cx,
                                        )
                                    }))
                            }),
                    ),
                );
        }
        col = col
            .child(self.model_bar(cx))
            .when(self.output_mode() == Mode::Weekly, |v| {
                v.child(
                    div()
                        .id("weekly-hint")
                        .text_xs()
                        .text_color(colors.primary)
                        .child(if self.learning {
                            "每周重复 · 学情查询逐次授权，草案由你确认保存。"
                        } else if self.bound() {
                            "仅按目标拟定周计划。结合学情请新建临时对话。"
                        } else {
                            "每周重复 · 可在上方开启学情查询，草案可编辑。"
                        })
                        .test_support(),
                )
            })
            .when(self.output_mode() == Mode::Schedule, |v| {
                v.child(
                    div()
                        .id("schedule-hint")
                        .text_xs()
                        .text_color(colors.primary)
                        .child(format!(
                            "{} · {}",
                            lesson::language(self.lang),
                            if self.mode == Mode::Chat {
                                "将生成学习安排，也可点「返回问答」。"
                            } else if self.learning {
                                "按需查询待复习和薄弱项，每次由你授权。"
                            } else if self.bound() {
                                "仅按目标安排。需要学情时请新建临时对话。"
                            } else {
                                "输入目标和时长，默认 20 分钟。可在上方开启学情查询。"
                            }
                        ))
                        .test_support(),
                )
            })
            .when(self.mode == Mode::Lesson, |v| {
                v.child(
                    div()
                        .id("lesson-plan")
                        .text_xs()
                        .text_color(colors.primary)
                        .child("输入主题或引用材料，导师将安排 3 道单选题。")
                        .test_support(),
                )
            })
            .child(
                // Textarea handles Shift+Enter itself. Consume its bubbled submit
                // action here so the platform cannot also insert a newline.
                div()
                    .flex_shrink_0()
                    .on_action(cx.listener(
                        |s, action: &gpui_kit::component::input::Enter, w, cx| {
                            if !action.shift
                                && s.editor
                                    .as_ref()
                                    .is_some_and(|e| e.read(cx).focus_handle(cx).is_focused(w))
                            {
                                s.send(cx);
                            }
                        },
                    ))
                    .child(
                        Textarea::new(&editor)
                            .aria_label("导师提问")
                            .disabled(waiting),
                    ),
            );
        if self.state.phase == Phase::Ready && self.local_request(cx) {
            return col.child(self.local_footer(cx));
        }
        let footer = h_flex().w_full().gap_2().flex_shrink_0();
        let hint = |text: &'static str| {
            div()
                .min_w_0()
                .flex_1()
                .text_xs()
                .text_color(colors.muted_foreground)
                .child(text)
        };
        match self.state.phase {
            Phase::Running | Phase::Stopping => {
                if let Some(turn_id) = self.state.turns.last().map(|t| t.id) {
                    col = col.child(
                        footer.child(hint("可先写下一条，回答结束后发送")).child(
                            Button::new("stop")
                                .outline()
                                .label(if self.state.phase == Phase::Stopping {
                                    "正在停止…"
                                } else {
                                    "停止回答"
                                })
                                .disabled(waiting || self.state.phase == Phase::Stopping)
                                .on_click(cx.listener(move |s, _, _, cx| {
                                    s.request(Request::Stop { turn_id }, cx)
                                })),
                        ),
                    );
                }
            }
            Phase::Ready | Phase::Failed => {
                col = col.child(
                    footer
                        .when(self.state.phase == Phase::Ready, |r| {
                            r.child(self.mode_button(Mode::Lesson, cx))
                                .child(self.mode_button(Mode::Schedule, cx))
                        })
                        .child(hint(if self.state.phase == Phase::Failed {
                            "请先新建或关闭对话"
                        } else {
                            ""
                        }))
                        .child(
                            Button::new("send")
                                .primary()
                                .icon(Symbol::ArrowUp)
                                .label(self.output_mode().send_label())
                                .disabled(!self.can_send(editor.read(cx)))
                                .on_click(cx.listener(|s, _, w, cx| {
                                    if let Some(editor) = &s.editor {
                                        editor.update(cx, |e, cx| e.focus(w, cx));
                                    }
                                    s.send(cx)
                                })),
                        ),
                );
            }
        }
        col
    }
}
