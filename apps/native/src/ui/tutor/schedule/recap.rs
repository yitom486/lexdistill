//! Counts belong to this confirmed run. Do not infer results from navigation,
//! time spent, notices, or changes to a whole day's statistics.
use super::*;
use crate::workspace::Activity;

#[derive(Clone, Copy, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Score {
    correct: u32,
    total: u32,
}
impl Score {
    fn add(&mut self, correct: u32, total: u32) {
        self.correct = self.correct.saturating_add(correct);
        self.total = self.total.saturating_add(total);
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::ui) struct Totals {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) missed: Option<crate::pick::Missed>,
    words: u32,
    reviews: u32,
    passages: u32,
    reading: Score,
    quiz: Score,
    letters: Score,
}

impl Totals {
    pub(in crate::ui) fn valid(&self) -> bool {
        [self.reading, self.quiz, self.letters]
            .iter()
            .all(|s| s.correct <= s.total)
            && self.passages <= self.reading.total
            && self.missed.as_ref().is_none_or(|m| {
                (1..=120).contains(&m.minutes)
                    && run::valid_set(&m.ids, 0)
                    && m.ids.len() <= (self.quiz.total - self.quiz.correct) as usize
            })
    }

    pub(super) fn count(&self, tool: Tool) -> usize {
        (match tool {
            Tool::Words => self.words,
            Tool::Review => self.reviews,
            Tool::Reading => self.passages,
            Tool::Questions => self.quiz.total,
            Tool::Alphabet => self.letters.total,
        }) as usize
    }

    pub(super) fn record(&mut self, tool: Tool, event: Activity) {
        match (tool, event) {
            (Tool::Words, Activity::Collect) => self.words = self.words.saturating_add(1),
            (Tool::Review, Activity::Review) => self.reviews = self.reviews.saturating_add(1),
            (Tool::Reading, Activity::Reading { correct, total }) => {
                self.passages = self.passages.saturating_add(1);
                self.reading.add(correct, total);
            }
            (Tool::Questions, Activity::Quiz(correct)) => self.quiz.add(correct.into(), 1),
            (Tool::Alphabet, Activity::Letter(known)) => self.letters.add(known.into(), 1),
            _ => {}
        }
    }

    fn has_activity(&self) -> bool {
        self.reviews > 0
            || self.quiz.total > 0
            || self.words > 0
            || self.passages > 0
            || self.letters.total > 0
    }

    fn weekly_focus(&self) -> Option<(&'static str, &'static str)> {
        if self.reading.correct < self.reading.total && self.quiz.correct < self.quiz.total {
            Some(("巩固错题", "先复盘阅读和练习错题，再用同类新题检验。"))
        } else if self.reading.correct < self.reading.total {
            Some((
                "巩固阅读",
                "从阅读错题入手，练习定位原文依据，再用短文检验。",
            ))
        } else if self.quiz.correct < self.quiz.total {
            Some(("巩固错题", "先巩固错题涉及的知识点，再用同类新题检验。"))
        } else if self.quiz.total > 0 || self.reading.total > 0 {
            Some((
                "换题检验",
                "本轮作答全对，先保持题量，换题检验，不凭一轮判断已掌握。",
            ))
        } else {
            None
        }
    }

    fn summary(&self) -> String {
        let mut parts = Vec::new();
        if self.words > 0 {
            parts.push(format!("收藏 {} 次", self.words));
        }
        if self.reviews > 0 {
            parts.push(format!("复习评分 {} 次", self.reviews));
        }
        for (label, score) in [
            ("阅读答对", self.reading),
            ("练习答对", self.quiz),
            ("认读自评正确", self.letters),
        ] {
            if score.total > 0 {
                parts.push(format!("{label} {} / {}", score.correct, score.total));
            }
        }
        if parts.is_empty() {
            "本轮没有已保存的练习记录".to_string()
        } else {
            parts.join("  ·  ")
        }
    }
}

impl StudyApp {
    pub(in crate::ui) fn finish_schedule(&mut self, cx: &mut Context<Self>) {
        if self.writing() {
            return;
        }
        let i = slot(self.prefs.lang);
        if let Some(run) = self.schedules[i].take() {
            self.recaps[i] = Some(run.totals);
            cx.notify();
        }
    }

    fn preview_missed(&mut self, lang: Language, cx: &mut Context<Self>) {
        if self.busy() || self.prefs.lang != lang {
            return;
        }
        let Some(m) = self.recaps[slot(lang)]
            .as_ref()
            .and_then(|r| r.missed.clone())
        else {
            return;
        };
        self.preview_local_drill(lang, crate::pick::Kind::Consolidate(m), cx);
    }

    fn stage_recap_week(&mut self, lang: Language, w: &mut Window, cx: &mut Context<Self>) {
        if self.prefs.lang != lang {
            return;
        }
        let Some(current) = self.recaps[slot(lang)].as_ref() else {
            return;
        };
        let Some((_, focus)) = current.weekly_focus() else {
            return;
        };
        let prompt = format!(
            "请帮我安排下一周的{}训练。本轮{}。{focus}只按答题表现调整，收藏和自评不算测验成绩。",
            lesson::language(lang),
            current.summary()
        );
        self.stage_tutor(lang, Draft::Session(&prompt, false), w, cx);
    }

    pub(super) fn recap_bar(&self, cx: &Context<Self>) -> Option<Div> {
        let lang = self.prefs.lang;
        let totals = self.recaps[slot(lang)].as_ref()?;
        let summary = totals.summary();
        let offer_next = totals.missed.is_none()
            && totals.has_activity()
            && self.loaded.as_ref().is_some_and(|view| {
                let today = &view.progress.daily_task;
                today.quizzes_count < today.daily_goal_quizzes
                    || matches!(self.content(), Some(Content::Review(q))
                        if crate::pick::next::review_count(today, q.due) > 0)
            });
        let ink = self.ink();
        let instruction = "只依据下面的本轮记录，给一条具体建议，再出一道巩固题等我回答。不要把自评或收藏当作测验成绩。没有记录时先问我练了什么。";
        Some(
            h_flex()
                .flex_wrap()
                .gap_2()
                .px_4()
                .py_2()
                .flex_shrink_0()
                .bg(ink.subtle)
                .text_sm()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(ink.active)
                        .child("本轮小结"),
                )
                .child(div().flex_1().min_w(px(124.)).child(summary.clone()))
                .when_some(totals.missed.as_ref(), |row, m| {
                    row.child(
                        Button::new("drill-retry")
                            .small()
                            .outline()
                            .label(format!("巩固错题 · {}", m.ids.len()))
                            .tooltip("先预览本轮答错的题，确认后按原时长重新练习")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| s.preview_missed(lang, cx))),
                    )
                })
                .when(offer_next, |row| {
                    row.child(
                        Button::new("recap-next")
                            .small()
                            .outline()
                            .label("导师建议下一步")
                            .tooltip("按今天剩余的目标预览一组任务，确认后开始")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.preview_local_drill(lang, crate::pick::Kind::Next, cx)
                            })),
                    )
                })
                .when_some(totals.weekly_focus(), |row, (label, _)| {
                    row.child(
                        Button::new("recap-weekly")
                            .small()
                            .outline()
                            .label(format!("下周{label}"))
                            .tooltip("将本轮统计和训练建议填入周计划草稿，由你决定是否发送")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, w, cx| {
                                s.stage_recap_week(lang, w, cx);
                            })),
                    )
                })
                .child(
                    Button::new("schedule-recap")
                        .small()
                        .primary()
                        .label("AI 复盘")
                        .tooltip("将本轮汇总填入草稿，确认后才发送")
                        .disabled(self.busy())
                        .on_click(cx.listener(move |s, _, w, cx| {
                            let prompt = format!(
                                "请帮我复盘这轮{}学习。{instruction}\n{}",
                                lesson::language(lang),
                                summary
                            );
                            s.stage_tutor(lang, Draft::Session(&prompt, false), w, cx);
                        })),
                )
                .child(
                    Button::new("dismiss-recap")
                        .small()
                        .ghost()
                        .label("收起")
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.recaps[slot(lang)] = None;
                            cx.notify();
                        })),
                ),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::{Activity, Tool, Totals};
    #[test]
    fn adapt_week_uses_only_scored_activity() {
        let mut t = Totals::default();
        t.record(Tool::Review, Activity::Review);
        t.record(Tool::Words, Activity::Collect);
        t.record(Tool::Alphabet, Activity::Letter(false));
        assert!(t.weekly_focus().is_none());
        t.record(Tool::Questions, Activity::Quiz(true));
        assert_eq!(t.weekly_focus().unwrap().0, "换题检验");
        t.record(
            Tool::Reading,
            Activity::Reading {
                correct: 0,
                total: 1,
            },
        );
        assert_eq!(t.weekly_focus().unwrap().0, "巩固阅读");
        t.record(Tool::Questions, Activity::Quiz(false));
        assert_eq!(t.weekly_focus().unwrap().0, "巩固错题");
    }
}
