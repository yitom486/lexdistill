//! This task belongs to the tutor pane, not the mounted lesson view.
//! Committing a checked answer never creates a new model turn.
use super::*;
use lexdistill_runtime::{OWNER, catalog, now};
use lexdistill_storage::desktop::{
    Error,
    catalog::PrepareError,
    notebook::lessons::{Check, Lesson, Mark, Marks},
};
use sha2::{Digest, Sha256};

pub(in crate::ui::tutor) struct Recorded(pub Language);
impl EventEmitter<Recorded> for Pane {}

#[derive(Default, PartialEq, Eq, Clone, Copy)]
pub(super) enum Policy {
    #[default]
    Undecided,
    Once,
    Save,
}

impl Plan {
    fn record(&self, id: Uuid) -> Lesson {
        let bytes = serde_json::to_vec(self).expect("validated plan serializes as JSON");
        Lesson {
            turn: *id.as_bytes(),
            signature: Sha256::digest(bytes).into(),
            topic: self.title.trim().into(),
            focuses: self.items.each_ref().map(|item| item.focus.trim().into()),
            solutions: self.items.each_ref().map(|item| item.correct),
        }
    }
}

enum Receipt {
    Loaded(Marks),
    Checked(usize, Mark),
}

impl Pane {
    pub(super) fn open_lesson(&mut self, id: Uuid, policy: Policy, cx: &mut Context<Self>) {
        if !self.visible
            || self.running()
            || self.task.is_some()
            || self.lessons.is_open()
            || self.card.is_some()
            || !self.state.turns.iter().any(|t| t.id == id && !t.cancelled)
        {
            return;
        }
        let Some(practice) = self.lessons.by_turn.get_mut(&id) else {
            return;
        };
        self.draft_error = None;
        if practice.progress.policy == Policy::Undecided {
            if policy == Policy::Save {
                self.lesson_io(id, None, cx);
                return;
            }
            practice.progress.policy = Policy::Once;
        }
        self.lessons.active = Some(id);
        self.lessons.scroll.set_offset(point(px(0.), px(0.)));
        cx.notify();
    }

    pub(super) fn check_lesson_answer(&mut self, id: Uuid, cx: &mut Context<Self>) {
        let Some(practice) = self.lessons.by_turn.get(&id) else {
            return;
        };
        let progress = &practice.progress;
        let step = progress.step;
        if step >= 3 || progress.answers[step].is_some() {
            return;
        }
        let Some(choice) = progress.choice else {
            return;
        };
        let expected_attempts = progress.marks[step].map_or(0, |m| m.attempts);
        self.lesson_io(
            id,
            Some(Check {
                step,
                choice,
                expected_attempts,
            }),
            cx,
        );
    }

    fn lesson_io(&mut self, id: Uuid, check: Option<Check>, cx: &mut Context<Self>) {
        let Some(practice) = self.lessons.by_turn.get(&id) else {
            return;
        };
        let lesson = practice.plan.record(id);
        let signature = lesson.signature;
        let (db, lang) = (self.db.clone(), self.lang);
        self.draft_error = None;
        let job = cx.background_spawn(async move {
            let store = catalog().map_err(|_| "无法打开学习库。")?;
            if let Some(check) = check {
                let step = check.step;
                let time = now().map_err(|_| "无法读取系统时间。")?;
                store
                    .check_lesson(&db, OWNER, lang, &lesson, check, time)
                    .map(|mark| Receipt::Checked(step, mark))
            } else {
                store
                    .lesson_marks(&db, OWNER, lang, &lesson)
                    .map(Receipt::Loaded)
            }
            .map_err(|e| match e {
                PrepareError::Storage(Error::Stale) => {
                    "题组或已保存的进度发生变化，请重新打开对话。"
                }
                _ => "无法读取或保存随堂记录，请检查学习库后重试。",
            })
        });
        self.task = Some(cx.spawn(async move |this, cx| {
            let result = job.await;
            let _ = this.update(cx, |p, cx| {
                p.task = None;
                if matches!(result, Ok(Receipt::Checked(..))) {
                    cx.emit(Recorded(lang));
                }
                if p.visible && p.state.turns.is_empty() {
                    p.read(cx);
                }
                if p.lang != lang {
                    return;
                }
                let Some(practice) = p
                    .lessons
                    .by_turn
                    .get_mut(&id)
                    .filter(|s| s.plan.record(id).signature == signature)
                else {
                    return;
                };
                let progress = &mut practice.progress;
                match result {
                    Ok(Receipt::Loaded(marks)) => {
                        progress.policy = Policy::Save;
                        progress.marks = marks;
                        progress.answers = marks.map(|m| m.map(|v| v.choice));
                        progress.advance();
                        if p.visible {
                            p.lessons.active = Some(id);
                            p.lessons.scroll.set_offset(point(px(0.), px(0.)));
                        }
                    }
                    Ok(Receipt::Checked(step, mark)) => {
                        progress.marks[step] = Some(mark);
                        progress.answers[step] = Some(mark.choice);
                    }
                    Err(e) => p.draft_error = Some(e),
                }
                cx.notify();
            });
        }));
        cx.notify();
    }
}
