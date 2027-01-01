//! A separate editor for preferences. Activity is read on demand and never
//! becomes part of the saved notes or of an automatic model request.
use super::*;
use gpui_kit::component::{ActiveTheme, input::Textarea};
use lexdistill_runtime::tutor::memory::Notes;

pub(super) struct Memory {
    pub(super) saved: Result<Option<Notes>, &'static str>,
    pub(super) editor: Option<Editor>,
}

pub(super) struct Editor {
    pub(super) goal: Entity<TextareaState>,
    pub(super) preference: Entity<TextareaState>,
    pub(super) recent: Option<Result<String, String>>,
    confirming: bool,
    error: Option<&'static str>,
    _load: Task<()>,
}

impl Memory {
    pub(super) fn load(db: &std::path::Path, lang: Language) -> Self {
        Self {
            saved: Notes::load(db, lang),
            editor: None,
        }
    }
    pub(super) fn enabled(&self) -> Option<&Notes> {
        self.saved.as_ref().ok()?.as_ref().filter(|n| n.enabled)
    }
}

impl Pane {
    pub(super) fn memory_button(&self, cx: &Context<Self>) -> Button {
        let label = match &self.memory.saved {
            Err(_) => "记忆异常",
            Ok(Some(n)) if n.enabled => "记忆已启用",
            _ => "学习记忆",
        };
        Button::new("tutor-memory")
            .outline()
            .small()
            .label(label)
            .tooltip("管理当前语种的学习目标和讲解偏好，查看最近练习")
            .disabled(self.task.is_some() || self.running())
            .on_click(cx.listener(|p, _, w, cx| p.open_memory(w, cx)))
    }

    fn open_memory(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.visible
            || self.task.is_some()
            || self.running()
            || self
                .editor
                .as_ref()
                .is_some_and(|e| e.read(cx).is_composing())
        {
            return;
        }
        self.draft_error = None;
        self.memory = Memory::load(&self.db, self.lang);
        let saved = self.memory.saved.as_ref().ok().and_then(Option::as_ref);
        let mut field = |hint: &'static str, initial: Option<&str>, cx: &mut Context<Self>| {
            cx.new(|cx| {
                TextareaState::new(w, cx)
                    .rows(3)
                    .placeholder(hint)
                    .default_value(initial.unwrap_or_default().to_owned())
            })
        };
        let goal = field(
            "例如 能独立阅读技术文章",
            saved.map(|n| n.goal.as_str()),
            cx,
        );
        let preference = field(
            "例如 先让我尝试，再用中文解释易错点",
            saved.map(|n| n.preference.as_str()),
            cx,
        );
        let (db, lang) = (self.db.clone(), self.lang);
        let load = cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move { crate::memory::tutor_summary(&db, lang) })
                .await;
            let _ = this.update(cx, |p, cx| {
                if let Some(editor) = &mut p.memory.editor {
                    editor.recent = Some(result);
                    cx.notify();
                }
            });
        });
        goal.update(cx, |f, cx| f.focus(w, cx));
        self.memory.editor = Some(Editor {
            goal,
            preference,
            confirming: false,
            error: None,
            recent: None,
            _load: load,
        });
        cx.notify();
    }

    fn close_memory(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.task.is_some() {
            return;
        }
        self.draft_error = None;
        self.memory.editor = None;
        if let Some(editor) = &self.editor {
            editor.update(cx, |f, cx| f.focus(w, cx));
        }
        cx.notify();
    }

    fn write_notes(&mut self, enabled: Option<bool>, cx: &mut Context<Self>) {
        if !self.visible || self.task.is_some() || self.running() {
            return;
        }
        let Some(form) = &mut self.memory.editor else {
            return;
        };
        let Ok(previous) = self.memory.saved.clone() else {
            return;
        };
        let (path, lang) = (self.db.clone(), self.lang);
        let next = match enabled {
            Some(enabled) if !form.confirming => {
                let (goal, pref) = (form.goal.read(cx), form.preference.read(cx));
                if goal.is_composing() || pref.is_composing() {
                    return;
                }
                match Notes::new(lang, &goal.value(), &pref.value(), enabled) {
                    Ok(notes) => Some(notes),
                    Err(e) => {
                        form.error = Some(e);
                        cx.notify();
                        return;
                    }
                }
            }
            None if form.confirming && previous.is_some() => None,
            _ => return,
        };
        self.draft_error = None;
        let job = cx.background_spawn(async move {
            Notes::replace(&path, lang, previous.as_ref(), next.as_ref()).map(|_| next)
        });
        self.task = Some(cx.spawn(async move |this, cx| {
            let result = job.await;
            let _ = this.update(cx, |p, cx| {
                p.task = None;
                match result {
                    Ok(saved) => {
                        p.memory.saved = Ok(saved);
                        p.memory.editor = None;
                    }
                    Err(e) => {
                        if let Some(form) = &mut p.memory.editor {
                            form.error = Some(e);
                            form.confirming = false;
                        }
                    }
                }
                if p.visible && p.state.turns.is_empty() {
                    p.read(cx);
                }
                cx.notify();
            });
        }));
        cx.notify();
    }

    fn use_progress(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.visible || self.task.is_some() || self.running() {
            return;
        }
        let Some(form) = &mut self.memory.editor else {
            return;
        };
        let (Ok(saved), Some(Ok(summary))) = (&self.memory.saved, &form.recent) else {
            return;
        };
        let (goal, pref) = (form.goal.read(cx), form.preference.read(cx));
        let (old_goal, old_pref) = saved
            .as_ref()
            .map_or(("", ""), |n| (n.goal.as_str(), n.preference.as_str()));
        if form.confirming || goal.is_composing() || pref.is_composing() {
            return;
        }
        if goal.value() != old_goal || pref.value() != old_pref {
            form.error = Some("学习记忆有未保存的修改，请先保存或返回。");
            cx.notify();
            return;
        }
        let text = format!(
            "请根据这份学情摘要，建议一个今天的练习重点并说明依据。记录不足时请先问我。\n{summary}"
        );
        let editor = self.memory.editor.take();
        self.stage(Draft::Session(&text, false), w, cx);
        if self.draft_error.is_some() {
            self.memory.editor = editor;
        }
    }

    fn confirm_forget(&mut self, confirm: bool, cx: &mut Context<Self>) {
        if let Some(form) = self.memory.editor.as_mut() {
            form.confirming = confirm;
            form.error = None;
            cx.notify();
        }
    }

    pub(super) fn memory_page(&self, form: &Editor, cx: &Context<Self>) -> Div {
        let colors = cx.theme().colors;
        let muted = |text: &'static str| {
            div()
                .text_xs()
                .text_color(colors.muted_foreground)
                .child(text)
        };
        let base = v_flex().flex_1().min_h_0().gap_3().child(
            h_flex()
                .justify_between()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(format!("{} · 学习记忆", lesson::language(self.lang))),
                )
                .child(
                    Button::new("memory-close")
                        .small()
                        .ghost()
                        .label("返回")
                        .disabled(self.task.is_some())
                        .on_click(cx.listener(|p, _, w, cx| p.close_memory(w, cx))),
                ),
        );
        if self.task.is_some() {
            return base.child("正在保存…");
        }
        let saved = match &self.memory.saved {
            Ok(saved) => saved,
            Err(e) => {
                return base.child(div().text_color(colors.danger).child(*e)).child(
                    Button::new("memory-reload")
                        .outline()
                        .label("重新读取")
                        .on_click(cx.listener(|p, _, w, cx| p.open_memory(w, cx))),
                );
            }
        };
        if form.confirming {
            return base
                .child("清除当前语种的学习目标和讲解偏好？")
                .child(muted("不会删除学习记录、历史对话或已发送给模型的内容。"))
                .child(
                    Button::new("memory-confirm-clear")
                        .outline()
                        .label("确认清除")
                        .on_click(cx.listener(|p, _, _, cx| p.write_notes(None, cx))),
                )
                .child(
                    Button::new("memory-cancel-clear")
                        .ghost()
                        .label("取消")
                        .on_click(cx.listener(|p, _, _, cx| p.confirm_forget(false, cx))),
                );
        }
        let recent = match &form.recent {
            None => "正在读取本机记录…".to_owned(),
            Some(Ok(summary)) => summary.clone(),
            Some(Err(e)) => format!("读取失败。{e}"),
        };
        let active = self.memory.enabled().is_some();
        let progress = v_flex()
            .gap_1()
            .flex_shrink_0()
            .p_3()
            .rounded_lg()
            .bg(colors.accent)
            .child(
                div()
                    .text_xs()
                    .text_color(colors.primary)
                    .child("近期学情 · 本机汇总"),
            )
            .child(div().text_sm().child(recent))
            .child(muted("不会自动附带。填入提问后，可编辑再发送。"))
            .when(matches!(form.recent, Some(Ok(_))), |v| {
                v.child(
                    Button::new("memory-use-progress")
                        .outline()
                        .small()
                        .label("把学情填入提问")
                        .on_click(cx.listener(|p, _, w, cx| p.use_progress(w, cx))),
                )
            });
        let privacy = "本机明文保存。启用后，当前语种每次提问都会附带以上两项，包括临时和长期对话。请勿填写敏感信息。";
        let fields = v_flex()
            .id("memory-fields")
            .min_h_0()
            .flex_1()
            .overflow_y_scroll()
            .pr_2()
            .gap_2()
            .child("学习目标")
            .child(
                Textarea::new(&form.goal)
                    .aria_label("学习目标")
                    .h(px(74.))
                    .flex_shrink_0(),
            )
            .child("讲解偏好")
            .child(
                Textarea::new(&form.preference)
                    .aria_label("讲解偏好")
                    .h(px(86.))
                    .flex_shrink_0(),
            )
            .child(muted(privacy))
            .child(progress)
            .when(saved.is_some(), |v| {
                v.child(
                    Button::new("memory-clear")
                        .small()
                        .ghost()
                        .label("清除记忆")
                        .on_click(cx.listener(|p, _, _, cx| p.confirm_forget(true, cx))),
                )
            });
        base.child(fields)
            .when_some(form.error, |v, e| {
                v.child(div().text_color(colors.danger).text_xs().child(e))
            })
            .child(
                h_flex()
                    .flex_wrap()
                    .justify_between()
                    .gap_2()
                    .child(
                        Button::new("memory-save-local")
                            .outline()
                            .small()
                            .label(if active {
                                "保存并停用"
                            } else {
                                "仅存本机"
                            })
                            .on_click(cx.listener(|p, _, _, cx| p.write_notes(Some(false), cx))),
                    )
                    .child(
                        Button::new("memory-enable")
                            .primary()
                            .small()
                            .label(if active {
                                "保存修改"
                            } else {
                                "保存并启用"
                            })
                            .on_click(cx.listener(|p, _, _, cx| p.write_notes(Some(true), cx))),
                    ),
            )
    }
}
