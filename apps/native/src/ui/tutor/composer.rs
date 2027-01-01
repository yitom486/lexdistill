use super::*;
use gpui_kit::{assets::IconName as Symbol, component::input::InputEvent};

impl Pane {
    pub(super) fn draft_editor(
        &mut self,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<TextareaState> {
        if let Some(sent) = self.clear_sent.take()
            && let Some(editor) = &self.editor
        {
            editor.update(cx, |input, cx| {
                if !input.is_composing() && input.value().as_ref() == sent.as_str() {
                    input.set_value("", w, cx);
                    self.has_text = false;
                }
            });
        }
        self.editor
            .get_or_insert_with(|| {
                let editor = cx.new(|cx| {
                    TextareaState::new(w, cx)
                        .auto_grow(2, 5)
                        .submit_on_enter(true)
                        .placeholder("输入学习问题…")
                });
                cx.subscribe(&editor, |p, input, event: &InputEvent, cx| {
                    if matches!(event, InputEvent::Change) {
                        let field = input.read(cx);
                        let ready = !field.value().trim().is_empty() && !field.is_composing();
                        let suggestion = p.suggestion.update(&field.value());
                        if p.draft_error.take().is_some()
                            || ready != p.has_text
                            || suggestion != p.suggestion
                        {
                            p.suggestion = suggestion;
                            p.has_text = ready;
                            cx.notify();
                        }
                    }
                })
                .detach();
                editor
            })
            .clone()
    }

    fn fill_starter(&mut self, text: &str, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(editor) = &self.editor {
            editor.update(cx, |input, cx| {
                if input.value().is_empty() && !input.is_composing() {
                    input.insert(text.to_owned(), w, cx);
                    self.has_text = true;
                }
                input.focus(w, cx);
            });
            cx.notify();
        }
    }

    pub(super) fn starters(&self, cx: &Context<Self>) -> Div {
        use gpui_kit::component::ActiveTheme;
        if self.mode == Mode::Schedule {
            return v_flex()
                .gap_2()
                .pt_3()
                .child(div().text_xs().child("选择一个目标，或自己填写"))
                .children(
                    [
                        "20 分钟，兼顾词汇、阅读、练习和复习",
                        "10 分钟，集中记忆和复习单词",
                        "30 分钟，重点训练阅读和答题",
                        "帮我安排一周阅读训练",
                    ]
                    .into_iter()
                    .enumerate()
                    .map(|(i, s)| {
                        Button::new(("schedule-example", i))
                            .outline()
                            .h_auto()
                            .py_2()
                            .w_full()
                            .justify_start()
                            .child(div().flex_1().min_w_0().whitespace_normal().child(s))
                            .accessibility_label(s)
                            .on_click(cx.listener(move |p, _, w, cx| {
                                p.fill_starter(
                                    &if weekly::requested(s) {
                                        s.into()
                                    } else {
                                        format!("安排今天的{}学习，{s}。", lesson::language(p.lang))
                                    },
                                    w,
                                    cx,
                                )
                            }))
                    }),
                );
        }
        let language = match self.lang {
            Language::En => "英语",
            Language::Ja => "日语",
            Language::Ko => "韩语",
        };
        let colors = cx.theme().colors;
        let sample = Button::new("writing-sample")
            .outline()
            .w_full()
            .justify_start()
            .icon(Symbol::SquarePen)
            .label("自由作答 · 离线试练")
            .tooltip("不用连接模型，试试咖啡店里的三轮对话")
            .on_click(cx.listener(|p, _, w, cx| p.open_sample(w, cx)));
        if let Some(role) = self.persona() {
            let mut brief: String = role.instructions.chars().take(120).collect();
            if brief.len() < role.instructions.len() {
                brief.push('…');
            }
            return v_flex()
                .pt_3()
                .gap_3()
                .flex_shrink_0()
                .child(
                    div()
                        .text_xs()
                        .text_color(colors.muted_foreground)
                        .child(format!("{language} · {}", role.name)),
                )
                .child(div().text_sm().line_height(px(22.)).child(brief))
                .when(self.mode == Mode::Chat, |v| v.child(sample))
                .when_some(self.opening(), |v, text| {
                    let text = text.to_owned();
                    v.child(
                        div()
                            .text_xs()
                            .text_color(colors.muted_foreground)
                            .child("开场提问 · 点击填入草稿"),
                    )
                    .child(
                        Button::new(("starter", 0usize))
                            .outline()
                            .justify_start()
                            .w_full()
                            .icon(Symbol::SquarePen)
                            .tooltip(text.clone())
                            .accessibility_label(text.clone())
                            .child(div().flex_1().min_w_0().truncate().child(text.clone()))
                            .on_click(cx.listener(move |s, _, w, cx| s.fill_starter(&text, w, cx))),
                    )
                });
        }
        let starters = [
            (
                Symbol::BookOpenText,
                "用例句记单词",
                "请用两个简短例句解释这个词，并说明常见搭配：",
            ),
            (
                Symbol::SquarePen,
                "帮我修改句子",
                "请修改下面的句子，解释改动，再给一种更自然的表达：",
            ),
            (
                Symbol::GraduationCap,
                "练习日常对话",
                "请和我练习日常对话。每次只问一个问题，等我回答后再帮我纠错。场景是：",
            ),
        ];
        v_flex()
            .pt_4()
            .gap_2()
            .flex_shrink_0()
            .child(
                div()
                    .text_xs()
                    .text_color(colors.muted_foreground)
                    .child("选择示例，补充内容后发送"),
            )
            .children(
                starters
                    .into_iter()
                    .enumerate()
                    .map(|(index, (icon, label, prompt))| {
                        Button::new(("starter", index))
                            .outline()
                            .h(px(40.))
                            .w_full()
                            .justify_start()
                            .icon(icon)
                            .label(label)
                            .on_click(cx.listener(move |s, _, w, cx| {
                                s.fill_starter(&format!("我在学{language}。{prompt}"), w, cx);
                            }))
                    }),
            )
            .when(self.mode == Mode::Chat, |v| {
                v.child(sample)
                    .child(
                        div()
                            .pt_2()
                            .text_xs()
                            .text_color(colors.muted_foreground)
                            .child("本机操作 · 预览后再确认"),
                    )
                    .child(
                        h_flex()
                            .flex_wrap()
                            .gap_2()
                            .children(
                                [
                                    ("选个词", crate::pick::Kind::Word),
                                    ("选篇阅读", crate::pick::Kind::Reading),
                                    ("选道题", crate::pick::Kind::Question),
                                    (
                                        "连练 10 分钟",
                                        crate::pick::Kind::Drill(crate::pick::Drill::general(10)),
                                    ),
                                    ("练查过的词", crate::pick::Kind::RecentWords),
                                    ("今天练什么？", crate::pick::Kind::Today),
                                ]
                                .into_iter()
                                .enumerate()
                                .map(|(i, (label, kind))| {
                                    Button::new(("pick-starter", i))
                                        .small()
                                        .outline()
                                        .label(label)
                                        .on_click(cx.listener(move |p, _, _, cx| {
                                            p.preview_shortcut(kind.clone(), cx)
                                        }))
                                }),
                            )
                            .child(
                                Button::new("workspace-example")
                                    .small()
                                    .outline()
                                    .label("创建练习计划")
                                    .on_click(cx.listener(|p, _, w, cx| {
                                        p.fill_starter(
                                            "创建练习计划「晨练」：每天，综合题3道，阅读1篇",
                                            w,
                                            cx,
                                        )
                                    })),
                            ),
                    )
            })
    }
}
