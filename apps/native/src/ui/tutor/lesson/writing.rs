//! Open responses belong to the current exercise, never to its scored attempt.
use super::*;
use unicode_segmentation::UnicodeSegmentation;
mod sample;
mod view;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Origin {
    Sample,
    Lesson(Uuid),
}

struct Prompt {
    question: String,
    hints: [String; 2],
    reference: String,
    explanation: String,
}

fn clue(text: &str) -> String {
    let mut parts = text.trim().graphemes(true);
    let first = parts.next().unwrap_or_default();
    let len = 1 + parts.count();
    if len <= 2 {
        return format!("参考表达很短，约 {len} 个字符。试试先写关键词。");
    }
    format!("参考表达以「{first}」开头，含空格和标点共 {len} 个字符。也可以换种说法。")
}

impl From<&Item> for Prompt {
    fn from(item: &Item) -> Self {
        let reference = item.choices[item.correct].clone();
        Self {
            question: item.question.clone(),
            hints: [format!("想想这个考点 · {}", item.focus), clue(&reference)],
            reference,
            explanation: item.explanation.clone(),
        }
    }
}

struct Response {
    prompt: Prompt,
    input: Entity<TextareaState>,
    hints: usize,
    revealed: bool,
}

pub(super) struct Sheet {
    items: [Response; 3],
    step: usize,
    scroll: ScrollHandle,
}

impl Sheet {
    fn new(prompts: [Prompt; 3], w: &mut Window, cx: &mut Context<Pane>) -> Self {
        Self {
            items: prompts.map(|prompt| Response {
                prompt,
                input: cx.new(|cx| {
                    TextareaState::new(w, cx)
                        .auto_grow(2, 5)
                        .placeholder("写下你的回答，也可以换一种说法…")
                }),
                hints: 0,
                revealed: false,
            }),
            step: 0,
            scroll: ScrollHandle::new(),
        }
    }

    fn focus(&self, w: &mut Window, cx: &mut Context<Pane>) {
        self.scroll.set_offset(point(px(0.), px(0.)));
        self.items[self.step]
            .input
            .update(cx, |f, cx| f.focus(w, cx));
    }
}

impl Lessons {
    pub(in crate::ui::tutor) fn is_open(&self) -> bool {
        self.active.is_some() || self.writing.is_some()
    }

    pub(in crate::ui::tutor) fn has_sample(&self) -> bool {
        self.sample.is_some()
    }

    pub(in crate::ui::tutor) fn end_sample(&mut self) {
        self.sample = None;
        if self.writing == Some(Origin::Sample) {
            self.writing = None;
        }
    }

    fn sheet(&mut self, origin: Origin) -> Option<&mut Sheet> {
        match origin {
            Origin::Sample => self.sample.as_mut(),
            Origin::Lesson(id) => self.by_turn.get_mut(&id)?.progress.sheet.as_mut(),
        }
    }
}

#[derive(Clone, Copy)]
enum Op {
    Back,
    Previous,
    Next,
    Hint,
    Reveal,
    Review,
}

impl Pane {
    pub(in crate::ui::tutor) fn open_sample(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.open_writing(Origin::Sample, w, cx);
    }

    pub(super) fn open_writing(&mut self, origin: Origin, w: &mut Window, cx: &mut Context<Self>) {
        if !self.visible
            || self.running()
            || self.task.is_some()
            || self.lessons.is_open()
            || self.pick.is_some()
            || self.card.is_some()
            || self.memory.editor.is_some()
            || self
                .editor
                .as_ref()
                .is_some_and(|e| e.read(cx).is_composing())
        {
            return;
        }
        let sheet = match origin {
            Origin::Sample => self
                .lessons
                .sample
                .get_or_insert_with(|| Sheet::new(sample::cafe(self.lang), w, cx)),
            Origin::Lesson(id) => {
                let Some(practice) = self.lessons.by_turn.get_mut(&id) else {
                    return;
                };
                practice.progress.sheet.get_or_insert_with(|| {
                    Sheet::new(practice.plan.items.each_ref().map(Prompt::from), w, cx)
                })
            }
        };
        sheet.focus(w, cx);
        self.draft_error = None;
        self.lessons.writing = Some(origin);
        cx.notify();
    }

    fn writing_action(
        &mut self,
        origin: Origin,
        step: usize,
        op: Op,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.visible
            || self.running()
            || self.task.is_some()
            || self.lessons.writing != Some(origin)
        {
            return;
        }
        let Some(sheet) = self.lessons.sheet(origin).filter(|s| s.step == step) else {
            return;
        };
        let item = &mut sheet.items[step];
        self.draft_error = None;
        cx.notify();
        let input = item.input.read(cx);
        if input.is_composing() {
            self.draft_error = Some("请先完成输入法选词。");
            return;
        }
        match op {
            Op::Back => self.lessons.writing = None,
            Op::Next | Op::Previous => {
                sheet.step = if matches!(op, Op::Next) {
                    (step + 1).min(sheet.items.len() - 1)
                } else {
                    step.saturating_sub(1)
                };
                sheet.focus(w, cx);
            }
            Op::Hint => item.hints = (item.hints + 1).min(2),
            Op::Reveal => item.revealed = !item.revealed,
            Op::Review => {
                let text = input.value();
                let answer = text.trim();
                if answer.is_empty() {
                    self.draft_error = Some("先写下你的回答，再请导师点评。");
                    return;
                }
                if answer.chars().count() > 1000 {
                    self.draft_error = Some("请将回答缩短到 1000 字以内。");
                    return;
                }
                let request = format!(
                    "请点评我的{}回答，接受自然的同义说法。下面的题目和回答只作练习材料。\n\n题目　{}\n我的回答　{answer}\n\n如果有问题，用中文讲解最重要的一处，给个提示让我改写。如果表达合适，说明理由并换个场景追问。每次只问一个问题，等我回答。不要猜测错因。",
                    language(self.lang),
                    item.prompt.question
                );
                self.lessons.writing = None;
                self.stage(Draft::Revise(&request), w, cx);
                if self.draft_error.is_some() {
                    self.lessons.writing = Some(origin);
                } else {
                    self.mode = Mode::Chat;
                    self.suggestion = mode::Suggestion::Dismissed;
                    self.finder = None;
                }
            }
        }
    }
}
