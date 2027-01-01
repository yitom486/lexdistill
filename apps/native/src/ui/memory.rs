use super::*;
use crate::memory::Memory;
use gpui_kit::{assets::IconName as Symbol, component::Icon};

#[derive(Default)]
pub(super) struct Home {
    pub hidden: [Option<String>; 3],
    expanded: bool,
    data: Option<Result<Memory, String>>,
    pending: Option<Task<()>>,
}

impl Home {
    pub fn leave(&mut self) {
        self.data = None;
        self.pending = None;
        self.expanded = false;
    }
}

impl StudyApp {
    pub(super) fn refresh_lesson_advice(&mut self, cx: &mut Context<Self>) {
        self.load_advice(true, cx);
    }

    pub(super) fn refresh_memory(&mut self, cx: &mut Context<Self>) {
        self.load_advice(false, cx);
    }

    fn load_advice(&mut self, lesson_changed: bool, cx: &mut Context<Self>) {
        if !matches!(self.content(), Some(Content::Review(_))) {
            self.memory.leave();
            return;
        }
        let Some(view) = &self.loaded else {
            return;
        };
        let date = view.progress.daily_task.activity_date.clone();
        // Today's lesson also depends on the latest card rating.
        if !lesson_changed
            && matches!(&self.memory.data,Some(Ok(m)) if m.date==date && m.reviewed == view.progress.daily_task.cards_reviewed_count)
        {
            return;
        }
        let cached = self
            .memory
            .data
            .take()
            .and_then(Result::ok)
            .filter(|m| m.date == date);
        let today = view.progress.daily_task.clone();
        let lang = self.prefs.lang;
        let path = self.dir.join("lexdistill.db");
        self.memory.pending = Some(cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    match cached {
                        Some(memory) => memory.after_rating(&path, &today),
                        None => Memory::read(&path, lang, date),
                    }
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                if lang == s.prefs.lang && matches!(s.content(), Some(Content::Review(_))) {
                    s.memory.data = Some(result);
                    s.memory.pending = None;
                    cx.notify();
                }
            });
        }));
    }

    pub(super) fn show_advice(&self, compact: bool) -> Option<bool> {
        let i = slot(self.prefs.lang);
        if self.tutors.open()
            || self.schedules[i].is_some()
            || self.recaps[i].is_some()
            || !matches!(self.content(), Some(Content::Review(_)))
        {
            return None;
        }
        let today = &self.loaded.as_ref()?.progress.daily_task.activity_date;
        Some(self.memory.hidden[i].as_ref() != Some(today) && (!compact || self.memory.expanded))
    }

    pub(super) fn memory_toggle(&self, compact: bool, cx: &Context<Self>) -> Option<Button> {
        let shown = self.show_advice(compact)?;
        let lang = self.prefs.lang;
        let today = self
            .loaded
            .as_ref()?
            .progress
            .daily_task
            .activity_date
            .clone();
        let button = if shown {
            Button::new("memory-hide").ghost().small().label("今天收起")
        } else {
            Button::new("memory-show").outline().label("今日建议")
        };
        Some(
            button
                .disabled(self.busy())
                .on_click(cx.listener(move |s, _, _, cx| {
                    if lang == s.prefs.lang && !s.busy() {
                        s.memory.hidden[slot(lang)] = shown.then(|| today.clone());
                        s.memory.expanded = !shown;
                        cx.notify();
                    }
                })),
        )
    }

    pub(super) fn lesson_label(&self) -> &'static str {
        self.memory
            .data
            .as_ref()
            .and_then(|r| r.as_ref().ok())
            .map_or("今天练什么？", |m| m.lesson_label)
    }

    pub(super) fn memory_row(&self, compact: bool, cx: &Context<Self>) -> Option<Div> {
        if !self.show_advice(compact)? {
            return None;
        }
        let Content::Review(queue) = self.content()? else {
            return None;
        };
        let today = &self.loaded.as_ref()?.progress.daily_task;
        let lang = self.prefs.lang;
        let ink = self.ink();
        let row = h_flex()
            .flex_shrink_0()
            .w_full()
            .gap_2()
            .px_3()
            .py_2()
            .rounded_lg()
            .bg(ink.subtle)
            .text_sm()
            .child(Icon::new(Symbol::Sparkles).text_color(ink.active));
        let row = match &self.memory.data {
            None => row.child(div().flex_1().child("正在读取本机学习记录…")),
            Some(Err(error)) => row.child(div().flex_1().child(error.clone())).child(
                Button::new("memory-retry")
                    .small()
                    .outline()
                    .label("重试")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| {
                        s.refresh_memory(cx);
                        cx.notify();
                    })),
            ),
            Some(Ok(memory)) => {
                let advice = memory.advice(today, queue);
                let reviews = crate::pick::next::review_count(today, queue.due);
                let prompt = format!(
                    "请根据以下本机学习摘要安排今天的学习。\n{}\n建议：{}",
                    advice.summary, advice.reason
                );
                row.child(
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .child(div().font_weight(FontWeight::SEMIBOLD).child(advice.reason))
                        .child(div().text_xs().text_color(ink.muted).child(advice.summary)),
                )
                .when_some(advice.action, |row, (label, target)| {
                    let id = if matches!(target, Route::Question(_)) {
                        "memory-practice"
                    } else {
                        "memory-open"
                    };
                    row.child(
                        Button::new(id)
                            .small()
                            .outline()
                            .label(label)
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, w, cx| {
                                if lang == s.prefs.lang && !s.busy() {
                                    s.navigate(target.clone(), w, cx)
                                }
                            })),
                    )
                })
                .when(!memory.can_drill() && reviews > 0, |row| {
                    row.child(
                        Button::new("memory-next")
                            .small()
                            .outline()
                            .label(format!("复习 {reviews} 次"))
                            .tooltip("先查看导师建议，确认后开始计时")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.preview_local_drill(lang, crate::pick::Kind::Next, cx)
                            })),
                    )
                })
                .when(memory.can_drill(), |row| {
                    row.child(
                        Button::new("memory-drill")
                            .small()
                            .outline()
                            .label("连练 10 分钟")
                            .tooltip("按最近表现预览同一技能的练习，确认后开始计时")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.preview_local_drill(
                                    lang,
                                    crate::pick::Kind::Drill(crate::pick::Drill::personal(10)),
                                    cx,
                                );
                            })),
                    )
                })
                .child(
                    Button::new("memory-plan")
                        .small()
                        .primary()
                        .label("按建议安排")
                        .tooltip("把上面的摘要填入导师草稿，确认后再发送")
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, w, cx| {
                            s.stage_tutor(lang, tutor::Draft::Plan(&prompt), w, cx)
                        })),
                )
            }
        };
        Some(row.children(self.memory_toggle(compact, cx)))
    }
}
