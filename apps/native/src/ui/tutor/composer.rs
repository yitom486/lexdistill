use super::*;
use gpui_kit::{assets::IconName as Symbol, component::input::InputEvent};

impl Pane {
    pub(super) fn draft_editor(
        &mut self,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<TextareaState> {
        self.editor
            .get_or_insert_with(|| {
                let editor = cx.new(|cx| {
                    TextareaState::new(w, cx)
                        .rows(3)
                        .placeholder("输入学习问题…")
                });
                // Insertions through a starter are silent, so always handle the next clear.
                let mut empty = true;
                cx.subscribe(&editor, move |_, input, event: &InputEvent, cx| {
                    if matches!(event, InputEvent::Change) {
                        let now = input.read(cx).value().is_empty();
                        if empty || now {
                            cx.notify();
                        }
                        empty = now;
                    }
                })
                .detach();
                editor
            })
            .clone()
    }

    pub(super) fn starters(&self, cx: &Context<Self>) -> Div {
        use gpui_kit::component::ActiveTheme;
        let language = match self.lang {
            Language::En => "英语",
            Language::Ja => "日语",
            Language::Ko => "韩语",
        };
        let colors = cx.theme().colors;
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
                                if let Some(editor) = &s.editor {
                                    editor.update(cx, |input, cx| {
                                        if input.value().is_empty() {
                                            input.insert(
                                                format!("我在学{language}。{prompt}"),
                                                w,
                                                cx,
                                            );
                                        }
                                        input.focus(w, cx);
                                    });
                                    cx.notify();
                                }
                            }))
                    }),
            )
    }
}
