//! Only explicit user actions can stage material in the visible language draft.
//! Nothing in this module dispatches a turn or writes to the study store.
use super::*;
use gpui_kit::{assets::IconName as Symbol, component::clipboard::Clipboard};

pub(in crate::ui) enum Draft<'a> {
    Ask(&'a str, Option<(&'static str, &'a str)>),
    Word(&'a str),
    Coach(&'a str, &'a str),
    Hint(&'a str),
    Sentence(&'a str),
    Discuss(&'a str),
    Passage(&'a str),
    Excerpt(&'a str),
    Question(&'a str),
    Answer(&'a str),
    Plan(&'a str),
    Revise(&'a str),
    Session(&'a str, bool),
}

impl Draft<'_> {
    fn insertion(&self, current: &str) -> Result<String, &'static str> {
        let empty = current.trim().is_empty();
        let quote = |label: &str, source: &str| {
            if empty {
                format!("{label}\n{source}")
            } else {
                format!("\n\n{source}")
            }
        };
        let practice = |request: &str, source: &str| {
            let prefix = if empty { "" } else { "\n\n" };
            format!("{prefix}{request}\n{source}")
        };
        let text = match self {
            Self::Ask(text, Some((label, source))) => practice(text, &format!("{label}：{source}")),
            Self::Ask(text, None) => {
                if empty {
                    text.to_string()
                } else {
                    format!("\n\n{text}")
                }
            }
            Self::Coach(prompt, word) => practice(prompt, &format!("单词：{word}")),
            Self::Hint(word) => practice(
                "请给我一条简短的语境线索，让我猜词义。先不要翻译，也不要揭晓答案。",
                word,
            ),
            Self::Sentence(word) => practice(
                "请给我一个生活场景，让我用下面的词造句。等我作答后再纠正搭配和语法。",
                word,
            ),
            Self::Discuss(body) => practice(
                "围绕下面的正文，每次只问我一个理解问题。等我回答后再提示原文依据，不代答课后题。",
                body,
            ),
            Self::Word(term) => {
                let term = term.split_whitespace().collect::<Vec<_>>().join(" ");
                if empty {
                    format!("请解释「{term}」的读音和用法，并给两个简短例句。")
                } else {
                    format!("「{term}」")
                }
            }
            Self::Plan(_) | Self::Revise(_) | Self::Session(..) if !empty => {
                return Err("草稿已有内容，请先处理草稿再填入问题。");
            }
            Self::Plan(text) | Self::Revise(text) | Self::Session(text, _) => text.to_string(),
            Self::Passage(body) => quote("请梳理这篇文章的结构和重点表达，不要代答练习题。", body),
            Self::Excerpt(part) => quote("请解释这段原文的句意和语法。", part),
            Self::Question(prompt) => {
                practice("请解释题意，提示解题思路，不要直接给出答案。", prompt)
            }
            Self::Answer(reply) => quote("请再举例说明这段回答。", reply),
        };
        if current.len() + text.len() > 16 * 1024 {
            return Err("加入后超过 16 KiB，请缩短草稿或引用更短的内容。");
        }
        Ok(text)
    }
}

impl StudyApp {
    pub(in crate::ui) fn home_actions(&self, compact: bool, cx: &Context<Self>) -> Div {
        let action = |id: &'static str, label: &'static str, mode: Mode| {
            Button::new(id)
                .label(label)
                .when_else(
                    mode == Mode::Chat,
                    |b| b.primary().icon(Symbol::Sparkles),
                    |b| b.outline(),
                )
                .on_click(cx.listener(move |s, _, w, cx| {
                    s.tutor_expanded = false;
                    s.tutors.show(Some(s.prefs.lang), cx);
                    if let Some(pane) = s.tutors.selected() {
                        pane.update(cx, |p, cx| {
                            if p.task.is_none()
                                && p.memory.editor.is_none()
                                && p.card.is_none()
                                && !p.lessons.is_open()
                                && !p.models.editing
                                && p.models.agents.is_none()
                            {
                                p.mode = mode;
                                p.draft_error = None;
                                p.draft_editor(w, cx)
                                    .update(cx, |editor, cx| editor.focus(w, cx));
                                cx.notify();
                            }
                        });
                    }
                    cx.notify();
                }))
        };
        let lang = self.prefs.lang;
        h_flex()
            .flex_wrap()
            .gap_2()
            .when(self.show_advice(compact) == Some(true), |row| {
                row.child(
                    Button::new("today-practice")
                        .outline()
                        .label(self.lesson_label())
                        .tooltip("先在本机预览错题、复习和查词记录，再选择是否让导师出题")
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.preview_local_drill(lang, crate::pick::Kind::Today, cx)
                        })),
                )
            })
            .child(action("home-chat", "问 AI 导师", Mode::Chat))
            .child(action("home-schedule", "安排学习", Mode::Schedule))
            .child(action("home-lesson", "随堂练习", Mode::Lesson))
            .when(self.show_advice(compact) == Some(false), |r| {
                r.children(self.memory_toggle(compact, cx))
            })
    }
}

impl StudyApp {
    pub(in crate::ui) fn ask_from_tools(
        &mut self,
        lang: Language,
        draft: Draft<'_>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        use gpui_kit::component::WindowExt;
        self.stage_tutor(lang, draft, w, cx);
        let pane = self.tutors.selected().ok_or("导师暂不可用。")?;
        if let Some(error) = pane.read(cx).draft_error {
            return Err(error);
        }
        w.close_dialog(cx);
        if let Some(editor) = pane.read(cx).editor.clone() {
            editor.update(cx, |f, cx| f.focus(w, cx));
        }
        Ok(())
    }

    pub(in crate::ui) fn stage_tutor(
        &mut self,
        lang: Language,
        draft: Draft<'_>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy() || self.prefs.lang != lang {
            return;
        }
        if !self.tutors.open() {
            self.tutor_expanded = false;
            self.tutors.show(Some(lang), cx);
        }
        if let Some(pane) = self.tutors.selected()
            && pane.read(cx).lang == lang
        {
            pane.update(cx, |p, cx| p.stage(draft, w, cx));
        }
        cx.notify();
    }
}

impl Pane {
    pub(super) fn stage(&mut self, draft: Draft<'_>, w: &mut Window, cx: &mut Context<Self>) {
        if !self.visible {
            return;
        }
        if self.pick.is_some()
            || self.memory.editor.is_some()
            || self.card.is_some()
            || self.lessons.is_open()
            || self.models.editing
            || self.models.agents.is_some()
            || self.task.is_some()
        {
            self.draft_error = Some("请先完成当前操作，再引用内容。");
            cx.notify();
            return;
        }
        let editor = self.draft_editor(w, cx);
        self.draft_error = editor.update(cx, |field, cx| {
            if field.is_composing() {
                return Some("请先完成输入法选词，再引用内容。");
            }
            let value = field.value();
            let coaching = matches!(draft, Draft::Coach(..) | Draft::Sentence(_));
            if coaching && self.mode != Mode::Chat && !value.trim().is_empty() {
                return Some("草稿正在用于计划或练习，请先处理草稿或返回问答。");
            }
            let text = match draft.insertion(&value) {
                Ok(text) => text,
                Err(e) => return Some(e),
            };
            if !matches!(draft, Draft::Word(_)) {
                let end = value.len();
                field.set_selected_range(end..end, cx);
            }
            if matches!(draft, Draft::Plan(_)) {
                self.mode = Mode::Schedule;
            } else if let Draft::Session(_, lesson) = draft {
                self.mode = if lesson { Mode::Lesson } else { Mode::Chat };
            } else if coaching {
                self.mode = Mode::Chat;
            }
            field.insert(text, w, cx);
            self.has_text = true;
            field.focus(w, cx);
            None
        });
        cx.notify();
    }

    // Resolve the original source only on click. A redraw of a long thread
    // should not allocate one extra copy of every completed answer.
    pub(super) fn copy_message(id: Uuid, question: bool, cx: &Context<Self>) -> Clipboard {
        let pane = cx.weak_entity();
        let label = if question {
            "复制问题"
        } else {
            "复制回答"
        };
        let prefix = if question { "copy-question" } else { "copy" };
        Clipboard::new(SharedString::from(format!("{prefix}-{id}")))
            .small()
            .value_fn(move |_, cx| {
                pane.read_with(cx, |p, _| {
                    p.state.turns.iter().find(|t| t.id == id).map(|t| {
                        SharedString::from(if question {
                            t.question.clone()
                        } else {
                            t.answer.clone()
                        })
                    })
                })
                .ok()
                .flatten()
                .unwrap_or_default()
            })
            .tooltip(label)
            .accessibility_label(label)
    }

    pub(super) fn question_actions(&self, i: usize, id: Uuid, cx: &Context<Self>) -> Div {
        h_flex()
            .gap_1()
            .justify_end()
            .child(
                Button::new(("revise-question", i))
                    .small()
                    .ghost()
                    .icon(Symbol::SquarePen)
                    .label("修改后再问")
                    .tooltip("将原问题复制到空草稿，发送后新增一轮")
                    .disabled(self.task.is_some())
                    .on_click(cx.listener(move |p, _, w, cx| {
                        if let Some(turn) = p.state.turns.get(i).filter(|t| t.id == id) {
                            let text = turn.question.clone();
                            p.stage(Draft::Revise(&text), w, cx);
                        }
                    })),
            )
            .child(Self::copy_message(id, true, cx))
    }

    pub(super) fn quote_answer(&self, i: usize, id: Uuid, cx: &Context<Self>) -> Button {
        Button::new(("quote-answer", i))
            .small()
            .ghost()
            .label("引用")
            .accessibility_label("引用回答")
            .tooltip("将回答放入草稿，编辑后再发送")
            .disabled(self.task.is_some())
            .on_click(cx.listener(move |p, _, w, cx| {
                if let Some(turn) = p
                    .state
                    .turns
                    .get(i)
                    .filter(|t| t.id == id && !t.answer.is_empty())
                    && !(i + 1 == p.state.turns.len() && p.running())
                {
                    let text = turn.answer.clone();
                    p.stage(Draft::Answer(&text), w, cx);
                }
            }))
    }
}
