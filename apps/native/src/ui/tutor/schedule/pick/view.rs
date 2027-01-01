use super::*;
use gpui_kit::component::ActiveTheme;

impl Pane {
    pub(in crate::ui::tutor) fn local_footer(&self, cx: &Context<Self>) -> Div {
        let ready = self
            .editor
            .as_ref()
            .is_some_and(|e| !e.read(cx).is_composing());
        v_flex()
            .gap_2()
            .child(
                div()
                    .text_xs()
                    .text_color(cx.theme().colors.muted_foreground)
                    .child("本机操作 · 先预览，不发送给 AI"),
            )
            .child(
                h_flex()
                    .gap_2()
                    .justify_between()
                    .child(
                        Button::new("local-chat")
                            .outline()
                            .label("改为提问")
                            .on_click(cx.listener(|s, _, w, cx| {
                                s.suggestion = mode::Suggestion::Dismissed;
                                if let Some(e) = &s.editor {
                                    e.update(cx, |e, cx| e.focus(w, cx));
                                }
                                cx.notify();
                            })),
                    )
                    .child(
                        Button::new("local-preview")
                            .primary()
                            .label("本机预览")
                            .disabled(!ready || self.task.is_some())
                            .on_click(cx.listener(|s, _, _, cx| s.preview_request(cx))),
                    ),
            )
    }

    fn select_pick(&mut self, token: Uuid, index: usize, cx: &mut Context<Self>) {
        if let Some(current) = self.pick.as_mut().filter(|v| v.token == token && !v.saving) {
            current.index = index;
            cx.notify();
        }
    }
    pub(in crate::ui::tutor) fn pick_page(&self, cx: &Context<Self>) -> Div {
        let pick = self.pick.as_ref().expect("preview is visible");
        let token = pick.token;
        let index = pick.index;
        let drill = pick.drill();
        let reviews = matches!(pick.goal().map(|g| g.task), Some(next::Task::Reviews(_)));
        let change = pick.change();
        let words = matches!(pick.kind, Kind::RecentWords);
        let retry = matches!(pick.kind, Kind::Consolidate(_));
        let colors = cx.theme().colors;
        let mut page = v_flex()
            .gap_3()
            .flex_1()
            .min_h_0()
            .child(
                div()
                    .text_color(colors.primary)
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(format!("{}  ·  本机预览", lesson::language(self.lang))),
            )
            .child(div().text_xs().text_color(colors.muted_foreground).child(
                if pick.kind == Kind::Today {
                    if self.models_block_send() {
                        "当前模型配置不可用。可先编辑草稿，再配置导师。".into()
                    } else {
                        "今日推荐 · 可先编辑，确认发送后导师才会收到材料。".into()
                    }
                } else if words {
                    "先填入随堂练习草稿，可编辑。发送后导师才会出题。".into()
                }else if change.is_some(){
                    "确认后写入当前语种的本机档案，不发送给 AI。".into()
                }else if reviews {
                    format!("最多 {} 分钟。手动评分后才计数，达到次数或清空队列就结束。",next::MINUTES)
                }else if let Kind::Consolidate(m) = &pick.kind {
                    format!("本轮错题巩固 · 最多 {} 分钟。点「开始连练」后计时。", m.minutes)
                } else if let Some(d) = drill {
                    format!("{} · 最多 {} 分钟。点「开始连练」后计时。保存成绩后，按对错调整本组剩余题序。", d.label(), d.minutes)
                } else {
                    "只在本机打开，不发送、不计时、不提交答案。".into()
                },
            ));
        if let Some(error) = &pick.failure {
            page = page.child(
                div()
                    .text_xs()
                    .text_color(colors.danger)
                    .child(format!("保存失败。{error}")),
            );
        }
        let cancel = Button::new("pick-cancel")
            .disabled(pick.saving)
            .outline()
            .label("返回")
            .on_click(cx.listener(move |p, _, w, cx| {
                if p.pick
                    .as_ref()
                    .is_some_and(|v| v.token == token && !v.saving)
                {
                    p.pick = None;
                    p.draft_error = None;
                    cx.notify();
                    if p.lessons.active.is_none()
                        && let Some(editor) = &p.editor
                    {
                        editor.update(cx, |e, cx| e.focus(w, cx));
                    }
                }
            }));
        match &pick.result {
            None => page.child("正在读取本机材料…").child(cancel),
            Some(Err(error)) => page
                .child(
                    div()
                        .text_color(colors.muted_foreground)
                        .child(error.clone()),
                )
                .when(drill.is_some() && !retry, |page| {
                    page.child(div().text_xs().text_color(colors.muted_foreground).child(
                        "也可改用 3 题随堂练习。先编辑目标，发送后由 AI 出题，不计入题库成绩。",
                    ))
                    .child(
                        Button::new("drill-lesson")
                            .outline()
                            .label("改为随堂练习")
                            .on_click(cx.listener(move |p, _, w, cx| {
                                if p.pick.as_ref().is_none_or(|v| {
                                    v.token != token || p.resolve_source(&v.source, cx).is_none()
                                }) {
                                    return;
                                }
                                p.pick = None;
                                p.mode = Mode::Lesson;
                                p.draft_error = None;
                                if let Some(e) = &p.editor {
                                    e.update(cx, |e, cx| {
                                        if e.value().trim().is_empty() && !e.is_composing() {
                                            e.set_value(
                                                format!(
                                                    "请帮我练习{}基础词汇。",
                                                    lesson::language(p.lang)
                                                ),
                                                w,
                                                cx,
                                            );
                                        }
                                        e.focus(w, cx);
                                    });
                                }
                                cx.notify();
                            })),
                    )
                })
                .child(cancel),
            Some(Ok(choices)) => {
                let item = &choices[index];
                page = page.child(
                    v_flex()
                        .id(("pick-body", index))
                        .min_h_0()
                        .flex_1()
                        .overflow_y_scroll()
                        .child(
                            v_flex()
                                .p_3()
                                .gap_3()
                                .bg(colors.accent)
                                .rounded_lg()
                                .child(
                                    div()
                                        .text_xs()
                                        .text_color(colors.muted_foreground)
                                        .child(item.reason.clone()),
                                )
                                .child(
                                    div()
                                        .text_lg()
                                        .line_height(px(26.))
                                        .child(item.title.clone()),
                                ),
                        )
                        .when(retry, |body| {
                            body.child(
                                v_flex()
                                    .mt_3()
                                    .gap_1()
                                    .child(
                                        Button::new("drill-variant")
                                            .outline()
                                            .label("让 AI 出同类题")
                                            .on_click(cx.listener(move |_, _, _, cx| {
                                                cx.emit(Confirm {
                                                    token,
                                                    index,
                                                    intent: Intent::DraftVariant,
                                                })
                                            })),
                                    )
                                    .child(
                                        div()
                                            .text_xs()
                                            .text_color(colors.muted_foreground)
                                            .child("只将当前题面填入草稿，由你确认发送。"),
                                    ),
                            )
                        })
                        .when(choices.len() > 1, |body| {
                            body.child(
                                v_flex()
                                    .mt_4()
                                    .gap_1()
                                    .flex_shrink_0()
                                    .child(
                                        div()
                                            .pb_1()
                                            .text_xs()
                                            .text_color(colors.muted_foreground)
                                            .child("点击切换预览"),
                                    )
                                    .children(choices.iter().enumerate().map(|(i, choice)| {
                                        let selected = i == index;
                                        Button::new(("pick-choice", i))
                                            .w_full()
                                            .justify_start()
                                            .when_else(selected, |b| b.outline(), |b| b.ghost())
                                            .child(
                                                div()
                                                    .text_xs()
                                                    .text_color(if selected {
                                                        colors.primary
                                                    } else {
                                                        colors.muted_foreground
                                                    })
                                                    .child(format!("{:02}", i + 1)),
                                            )
                                            .child(
                                                div()
                                                    .flex_1()
                                                    .min_w_0()
                                                    .truncate()
                                                    .child(choice.title.clone()),
                                            )
                                            .accessibility_label(format!(
                                                "{} {}",
                                                if selected { "已选" } else { "预览" },
                                                choice.title
                                            ))
                                            .on_click(cx.listener(move |p, _, _, cx| {
                                                p.select_pick(token, i, cx)
                                            }))
                                    })),
                            )
                        }),
                );
                if pick.kind == Kind::Today {
                    return page.child(self.today_controls(token, pick.saving, cancel, cx));
                }
                if choices.len() > 1 {
                    let count = choices.len();
                    page = page.child(
                        h_flex()
                            .gap_2()
                            .justify_between()
                            .child(format!("{} / {count}", index + 1))
                            .child(
                                Button::new("pick-next")
                                    .small()
                                    .outline()
                                    .label("换一个")
                                    .on_click(cx.listener(move |p, _, _, cx| {
                                        p.select_pick(token, (index + 1) % count, cx);
                                    })),
                            ),
                    );
                }
                page.child(
                    h_flex().gap_2().justify_between().child(cancel).child(
                        Button::new(if words {
                            "recent-words-draft"
                        } else if change.is_some() {
                            "workspace-confirm"
                        } else if reviews {
                            "start-reviews"
                        } else if drill.is_some() {
                            "drill-start"
                        } else {
                            "pick-open"
                        })
                        .primary()
                        .disabled(pick.saving)
                        .label(if pick.saving {
                            "正在保存…".into()
                        } else if words {
                            "填入练习草稿".into()
                        } else if let Some(change) = change {
                            change.label.into()
                        } else if reviews {
                            "开始复习".into()
                        } else if drill.is_some() {
                            format!("开始连练 · {} 题", choices.len())
                        } else {
                            "确认打开".into()
                        })
                        .on_click(cx.listener(move |_, _, _, cx| {
                            cx.emit(Confirm {
                                token,
                                index,
                                intent: Intent::Open,
                            })
                        })),
                    ),
                )
            }
        }
    }
}
