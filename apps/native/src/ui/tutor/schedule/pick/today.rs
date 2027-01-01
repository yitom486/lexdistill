//! Daily practice is the only preview with a direct, explicitly labelled send.
//! Re-read its sources off the UI thread and verify the same preview and session.
use super::*;
use gpui_kit::component::ActiveTheme;

impl Pane {
    pub(super) fn today_controls(
        &self,
        token: Uuid,
        waiting: bool,
        cancel: Button,
        cx: &Context<Self>,
    ) -> Div {
        let model = self.model_caption();
        let session = if self.saved.is_some() {
            "长期对话"
        } else {
            "临时对话"
        };
        let notes = if self.memory.enabled().is_some() {
            " · 附带学习记忆"
        } else {
            ""
        };
        let tools = if self.learning {
            " · 已开学情查询"
        } else {
            ""
        };
        v_flex()
            .gap_2()
            .flex_shrink_0()
            .child(
                div()
                    .text_xs()
                    .text_color(cx.theme().colors.muted_foreground)
                    .child(format!(
                        "{} · {session}{notes}{tools}\n{model}",
                        self.agent_name()
                    )),
            )
            .child(
                h_flex()
                    .justify_between()
                    .gap_1()
                    .flex_wrap()
                    .child(cancel)
                    .child(
                        Button::new("today-draft")
                            .outline()
                            .label("先编辑")
                            .disabled(waiting)
                            .on_click(cx.listener(move |_, _, _, cx| {
                                cx.emit(Confirm {
                                    token,
                                    index: 0,
                                    intent: Intent::Open,
                                })
                            })),
                    )
                    .child(
                        Button::new("today-generate")
                            .primary()
                            .label(if waiting {
                                "核对中…"
                            } else {
                                "发送并生成 3 题"
                            })
                            .disabled(waiting || self.models_block_send())
                            .on_click(cx.listener(move |p, _, _, cx| p.verify_lesson(token, cx))),
                    ),
            )
    }

    fn verify_lesson(&mut self, token: Uuid, cx: &mut Context<Self>) {
        let Some(pick) = self
            .pick
            .as_ref()
            .filter(|pick| pick.token == token && !pick.saving && pick.kind == Kind::Today)
        else {
            return;
        };
        if self.resolve_source(&pick.source, cx) != Some(Kind::Today) || self.models_block_send() {
            self.draft_error = Some("导师状态已变化，请重新预览。");
            cx.notify();
            return;
        }
        if matches!(pick.source, Source::Shortcut(_) | Source::LessonSummary(_))
            && self
                .editor
                .as_ref()
                .is_some_and(|e| !e.read(cx).value().trim().is_empty())
        {
            self.draft_error = Some("草稿已有内容，请先返回处理草稿。");
            cx.notify();
            return;
        }
        let (path, lang, saved, turn) = (
            self.db.clone(),
            self.lang,
            self.saved,
            self.state.turns.last().map(|t| t.id),
        );
        let task = cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { Kind::Today.choices(&path, lang) })
                .await;
            let _ = this.update(cx, |p, cx| {
                let Some(preview) = p.pick.as_mut().filter(|v| v.token == token && v.saving) else {
                    return;
                };
                preview.saving = false;
                let original = preview
                    .result
                    .as_ref()
                    .and_then(|r| r.as_ref().ok())
                    .and_then(|v| v.first());
                let same = original
                    .zip(result.as_ref().ok().and_then(|v| v.first()))
                    .is_some_and(|(a, b)| {
                        a.reason == b.reason
                            && matches!((&a.target,&b.target),
                        (Target::Lesson(old),Target::Lesson(new)) if old==new)
                    });
                if !same
                    || lang != p.lang
                    || saved != p.saved
                    || turn != p.state.turns.last().map(|t| t.id)
                    || p.models_block_send()
                    || !p.visible
                {
                    p.draft_error = Some(if result.is_err() {
                        "学习记录读取失败，请返回重试。"
                    } else {
                        "会话或学习记录已变化，请返回重新预览。"
                    });
                    p.pick = None;
                } else {
                    cx.emit(Confirm {
                        token,
                        index: 0,
                        intent: Intent::Generate,
                    });
                }
                cx.notify();
            });
        });
        if let Some(pick) = self.pick.as_mut() {
            pick.saving = true;
            pick._task = task;
        }
        self.draft_error = None;
        cx.notify();
    }
}
