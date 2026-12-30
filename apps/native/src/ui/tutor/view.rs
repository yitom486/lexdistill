use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, clipboard::Clipboard, input::Textarea, scroll::ScrollableElement as _},
};
use lexdistill_agent::tutor::LearningTool;

impl Pane {
    // Resolve the original source only on click. A redraw of a long thread
    // should not allocate one extra copy of every completed answer.
    fn copy_answer(id: Uuid, cx: &Context<Self>) -> Clipboard {
        let pane = cx.weak_entity();
        Clipboard::new(SharedString::from(format!("copy-{id}")))
            .small()
            .value_fn(move |_, cx| {
                pane.read_with(cx, |p, _| {
                    p.state
                        .turns
                        .iter()
                        .find(|t| t.id == id)
                        .map(|t| SharedString::from(t.answer.clone()))
                })
                .ok()
                .flatten()
                .unwrap_or_default()
            })
            .tooltip("复制回答")
            .accessibility_label("复制回答")
    }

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
                        "关闭学情查询"
                    } else {
                        "开启学情查询"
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
                    .label("打开长期对话")
                    .disabled(locked || self.learning)
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.request(
                            Request::OpenSaved {
                                runtime_id: "codex-native".into(),
                                model: None,
                                effort: None,
                            },
                            cx,
                        )
                    })),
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
        let explanation = if self.saved.is_some() {
            "长期对话在本机明文保存，最多 20 轮，不会查询学情。"
        } else if self.learning {
            "临时对话，查询学情需要逐次授权。退出应用即清空。"
        } else {
            "临时对话退出后清空。长期对话在本机明文保存。"
        };
        let mut col = v_flex()
            .size_full()
            .bg(colors.background)
            .border_l_1()
            .border_color(colors.border)
            .p_4()
            .gap_3()
            .text_sm()
            .child(
                h_flex()
                    .gap_3()
                    .child(
                        h_flex()
                            .size(px(34.))
                            .justify_center()
                            .rounded_lg()
                            .bg(colors.accent)
                            .text_color(colors.primary)
                            .child(Icon::new(Symbol::Sparkles)),
                    )
                    .text_base()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("AI 导师")
                    .when(!self.state.turns.is_empty(), |r| {
                        r.child(div().flex_1()).child(
                            Button::new("jump-latest")
                                .ghost()
                                .small()
                                .icon(Symbol::ArrowDown)
                                .tooltip("回到最新回答")
                                .accessibility_label("回到最新回答")
                                .on_click(cx.listener(|s, _, _, cx| {
                                    s.scroll.scroll_to_bottom();
                                    cx.notify();
                                })),
                        )
                    }),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(colors.muted_foreground)
                    .child(format!("使用本机 Codex 发送问题。{explanation}")),
            )
            .child(self.controls(cx))
            .child(
                v_flex()
                    .id("transcript")
                    .pr_3()
                    .min_h_0()
                    .flex_1()
                    .gap_4()
                    .overflow_y_scroll()
                    .track_scroll(&self.scroll)
                    .vertical_scrollbar(&self.scroll)
                    .when(
                        !waiting
                            && self.state.turns.is_empty()
                            && self.state.phase == Phase::Ready
                            && editor.read(cx).value().is_empty(),
                        |v| v.child(self.starters(cx)),
                    )
                    .children(self.state.turns.iter().enumerate().map(|(i, t)| {
                        let active = self
                            .live
                            .as_ref()
                            .filter(|_| i + 1 == self.state.turns.len());
                        let streaming = i + 1 == self.state.turns.len() && self.running();
                        v_flex()
                            .gap_2()
                            .flex_shrink_0()
                            .child(
                                div()
                                    .rounded_lg()
                                    .p_3()
                                    .bg(colors.accent)
                                    .child(t.question.clone()),
                            )
                            .child(
                                h_flex()
                                    .h(px(26.))
                                    .gap_2()
                                    .text_xs()
                                    .text_color(colors.primary)
                                    .child(Icon::new(Symbol::Sparkles).small())
                                    .child(if t.cancelled {
                                        "已停止"
                                    } else if streaming && self.state.approval.is_some() {
                                        "等待授权"
                                    } else if streaming && self.state.phase == Phase::Running {
                                        "回答中"
                                    } else {
                                        "AI 导师"
                                    })
                                    .child(div().flex_1())
                                    .when(!streaming && !t.answer.is_empty(), |r| {
                                        r.child(Self::copy_answer(t.id, cx))
                                    }),
                            )
                            .when_else(
                                active.is_some(),
                                |r| r.children(active.cloned()),
                                |r| {
                                    r.child(
                                        div()
                                            .line_height(px(23.))
                                            .child(rich::display(&self.documents[i], cx)),
                                    )
                                },
                            )
                    })),
            );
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
        col = col.child(
            Textarea::new(&editor)
                .aria_label("导师提问")
                .disabled(waiting)
                .h(px(85.)),
        );
        match self.state.phase {
            Phase::Running | Phase::Stopping => {
                if let Some(turn_id) = self.state.turns.last().map(|t| t.id) {
                    col = col.child(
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
                    );
                }
            }
            Phase::Ready | Phase::Failed => {
                col = col.child(
                    Button::new("send")
                        .primary()
                        .icon(Symbol::ArrowUp)
                        .label("发送")
                        .disabled(
                            waiting
                                || self.state.phase != Phase::Ready
                                || editor.read(cx).value().is_empty(),
                        )
                        .on_click(cx.listener(|s, _, _, cx| s.send(cx))),
                );
            }
        }
        col
    }
}
