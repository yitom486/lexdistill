//! Search the loaded conversation only. Results reuse the original turn ids,
//! documents and actions, with an independent scroll position.
use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{
        ActiveTheme, Icon,
        input::{Input, InputEvent, InputState},
        scroll::ScrollableElement as _,
    },
};

pub(super) struct Finder {
    field: Entity<InputState>,
    hits: Vec<Uuid>,
    scroll: ScrollHandle,
}

impl Finder {
    pub(super) fn bar(&self, cx: &Context<Pane>) -> Div {
        h_flex()
            .gap_1()
            .flex_shrink_0()
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .child(Input::new(&self.field).small().aria_label("搜索本次对话")),
            )
            .child(
                div()
                    .text_xs()
                    .text_color(cx.theme().colors.muted_foreground)
                    .child(format!("{} 轮", self.hits.len())),
            )
            .child(
                Button::new("close-find")
                    .small()
                    .ghost()
                    .label("关闭")
                    .accessibility_label("关闭对话搜索")
                    .on_click(cx.listener(|p, _, w, cx| {
                        p.finder = None;
                        if let Some(editor) = &p.editor {
                            editor.update(cx, |e, cx| e.focus(w, cx));
                        }
                        cx.notify();
                    })),
            )
    }
}

impl Pane {
    pub(super) fn find_button(&self, cx: &Context<Self>) -> Button {
        Button::new("find-chat")
            .small()
            .ghost()
            .icon(Symbol::Search)
            .tooltip("搜索本次对话")
            .accessibility_label("搜索本次对话")
            .disabled(self.running() || self.task.is_some())
            .on_click(cx.listener(|p, _, w, cx| {
                if p.running() || p.task.is_some() || !p.visible {
                    return;
                }
                let field = cx.new(|cx| InputState::new(w, cx).placeholder("搜索提问或回答"));
                cx.subscribe(&field, |p, input, event: &InputEvent, cx| {
                    if matches!(event, InputEvent::Change)
                        && let Some(find) = &mut p.finder
                        && find.field == input
                    {
                        let needle = input.read(cx).value().trim().to_lowercase();
                        find.hits = p
                            .state
                            .turns
                            .iter()
                            .filter(|t| {
                                if let Some(goal) = Mode::goal(p.lang, &t.question) {
                                    return goal.to_lowercase().contains(&needle);
                                }
                                needle.is_empty()
                                    || t.question.to_lowercase().contains(&needle)
                                    || t.answer.to_lowercase().contains(&needle)
                            })
                            .map(|t| t.id)
                            .collect();
                        find.scroll.set_offset(point(px(0.), px(0.)));
                        cx.notify();
                    }
                })
                .detach();
                field.update(cx, |e, cx| e.focus(w, cx));
                p.finder = Some(Finder {
                    field,
                    hits: p.state.turns.iter().map(|t| t.id).collect(),
                    scroll: ScrollHandle::new(),
                });
                cx.notify();
            }))
    }

    pub(super) fn transcript(
        &self,
        editor: &Entity<TextareaState>,
        cx: &Context<Self>,
    ) -> impl IntoElement + use<> {
        let colors = cx.theme().colors;
        let waiting = self.task.is_some();
        let scroll = self.finder.as_ref().map_or(&self.scroll, |f| &f.scroll);
        v_flex()
            .id("transcript")
            .pr_3()
            .min_h_0()
            .flex_1()
            .gap_4()
            .overflow_y_scroll()
            .track_scroll(scroll)
            .vertical_scrollbar(scroll)
            .when(
                !waiting
                    && self.state.turns.is_empty()
                    && self.state.phase == Phase::Ready
                    && editor.read(cx).value().is_empty(),
                |v| v.child(self.starters(cx)),
            )
            .when(
                !waiting
                    && self.state.phase == Phase::Ready
                    && self.lessons.has_sample()
                    && self.finder.is_none()
                    && (!self.state.turns.is_empty() || !editor.read(cx).value().is_empty()),
                |v| {
                    v.child(
                        Button::new("writing-sample")
                            .outline()
                            .small()
                            .label("继续离线试练")
                            .on_click(cx.listener(|p, _, w, cx| p.open_sample(w, cx))),
                    )
                },
            )
            .when(
                self.finder.as_ref().is_some_and(|f| f.hits.is_empty()),
                |v| {
                    v.child(
                        div()
                            .text_sm()
                            .text_color(colors.muted_foreground)
                            .child("本次对话中没有匹配的内容"),
                    )
                },
            )
            .children(
                self.state
                    .turns
                    .iter()
                    .enumerate()
                    .filter(|(_, t)| self.finder.as_ref().is_none_or(|f| f.hits.contains(&t.id)))
                    .map(|(i, t)| {
                        if let Some(goal) = weekly::goal(self.lang, &t.question) {
                            return self.weekly_preview(i, goal, cx);
                        }
                        if let Some(goal) = schedule::goal(self.lang, &t.question) {
                            return self.schedule_preview(i, goal, cx);
                        }
                        if let Some(goal) = lesson::goal(self.lang, &t.question) {
                            return self.lesson_preview(i, goal, cx);
                        }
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
                            .child(self.question_actions(i, t.id, cx))
                            .child(
                                h_flex()
                                    .h(px(26.))
                                    .gap_2()
                                    .text_xs()
                                    .text_color(colors.primary)
                                    .child(Icon::new(Symbol::Sparkles).small())
                                    .child(
                                        div().min_w_0().flex_1().truncate().child(
                                            if t.cancelled {
                                                "已停止"
                                            } else if streaming && self.state.approval.is_some() {
                                                "等待授权"
                                            } else if streaming
                                                && self.state.phase == Phase::Running
                                            {
                                                "回答中"
                                            } else {
                                                self.agent_name()
                                            }
                                            .to_owned(),
                                        ),
                                    )
                                    .when(!streaming && !t.answer.is_empty(), |r| {
                                        r.when(!t.cancelled, |r| {
                                            r.child(self.answer_card(i, t.id, cx))
                                        })
                                        .child(self.quote_answer(i, t.id, cx))
                                        .child(Self::copy_message(t.id, false, cx))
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
                    }),
            )
    }
}
