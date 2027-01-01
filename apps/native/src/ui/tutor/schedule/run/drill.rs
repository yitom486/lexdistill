//! Only the unattempted suffix of a confirmed set can be reordered. Only saved quiz receipts move the cursor.
use super::*;
use crate::pick::Drill;
use crate::workspace::Activity;

pub(in crate::ui::tutor::schedule) fn valid_set(ids: &[String], done: usize) -> bool {
    ids.len() <= crate::pick::MAX
        && done < ids.len()
        && ids.iter().enumerate().all(|(i, id)| {
            !id.trim().is_empty()
                && id.len() <= 256
                && !id.chars().any(char::is_control)
                && !ids[..i].contains(id)
        })
}

impl Run {
    fn done(&self) -> usize {
        self.totals.count(Tool::Questions)
    }
    fn expected(&self) -> Option<&String> {
        self.drill.as_ref()?.get(self.done())
    }
    pub(super) fn here(&self, route: &Route) -> bool {
        if self.drill.is_some() {
            matches!(route,Route::Question(id) if Some(id)==self.expected())
        } else {
            self.step().tool.contains(route)
        }
    }
    pub(super) fn destination(&self) -> Route {
        self.expected().map_or_else(
            || self.step().tool.route(),
            |id| Route::Question(id.clone()),
        )
    }

    pub(in crate::ui) fn drill_tail(&self) -> Option<&[String]> {
        self.drill.as_ref()?.get(self.done()..)
    }
    pub(in crate::ui) fn drill_submission(
        &self,
        route: &Route,
    ) -> Result<Option<Route>, &'static str> {
        let Some(ids) = &self.drill else {
            return Ok(None);
        };
        if !self.here(route) {
            return Ok(None);
        }
        if self.remaining().is_zero() {
            return Err("连练时间已到，请先结束并查看小结。");
        }
        if self.since.is_none() {
            return Err("已暂停，请先继续连练或结束本轮。");
        }
        Ok(Some(
            ids.get(self.done() + 1)
                .map_or(Route::Main(Panel::Questions), |id| {
                    Route::Question(id.clone())
                }),
        ))
    }

    // A receipt may arrive just after the deadline. Count the submitted answer
    // if it was accepted before expiry. Never submit another one on a timer.
    pub(in crate::ui) fn record(
        &mut self,
        route: &Route,
        activity: Activity,
        next: &Route,
    ) -> bool {
        if self.since.is_none() {
            return false;
        }
        if let Some(n) = self.review_goal {
            if !self.here(route) || !matches!(activity, Activity::Review) {
                return false;
            }
            self.totals.record(Tool::Review, activity);
            return self.totals.count(Tool::Review) >= n as usize;
        }
        if self.drill.is_some() && (!self.here(route) || !matches!(activity, Activity::Quiz(_))) {
            return false;
        }
        if matches!(activity, Activity::Quiz(false))
            && let Some(id) = self.expected().cloned()
        {
            self.totals
                .missed
                .get_or_insert_with(|| crate::pick::Missed {
                    minutes: self.plan.minutes,
                    ids: vec![],
                })
                .ids
                .push(id);
        }
        self.totals.record(self.step().tool, activity);
        let done = self.done();
        if let Some(ids) = self.drill.as_mut()
            && let Route::Question(id) = next
        {
            let remaining = &mut ids[done..];
            if let Some(i) = remaining.iter().position(|key| key == id) {
                remaining[..=i].rotate_right(1);
            }
        }
        self.drill.is_some() && self.expected().is_none()
    }
}

impl StudyApp {
    pub(in crate::ui) fn current_drill(&self) -> Option<(usize, usize)> {
        let run = self.schedules[slot(self.prefs.lang)].as_ref()?;
        let ids = run.drill.as_ref()?;
        run.here(&self.route).then_some((run.done() + 1, ids.len()))
    }
    pub(in crate::ui::tutor::schedule) fn launch_drill(
        &mut self,
        spec: Drill,
        questions: Vec<String>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let lang = self.prefs.lang;
        let mut run = Run::new(Plan {
            language: lang,
            minutes: spec.minutes,
            steps: vec![Step {
                tool: Tool::Questions,
                minutes: spec.minutes,
                task: spec.label().into(),
            }],
        });
        run.drill = Some(questions);
        self.launch_schedule(run, w, cx);
    }

    pub(super) fn drill_bar(&self, run: &Run, total: usize, cx: &Context<Self>) -> Div {
        let expired = run.remaining().is_zero();
        let paused = run.since.is_none();
        let here = run.here(&self.route);
        let time = if expired {
            "时间到".into()
        } else if paused {
            "已暂停".into()
        } else {
            format!("剩 {} 分钟", run.remaining().as_millis().div_ceil(60_000))
        };
        let ink = self.ink();
        let n = run.done() + 1;
        let action = if !here { "回到本题" } else { "继续" };
        let label = if expired {
            "本轮已停止计时，未提交的答案不会自动保存".to_owned()
        } else if paused && !here && self.schedule_would_discard() {
            "请先完成当前作答或退出编辑".into()
        } else {
            format!("{}  ·  第 {n} / {total} 题", run.step().task)
        };
        h_flex()
            .gap_3()
            .px_4()
            .py_2()
            .bg(ink.subtle)
            .text_sm()
            .flex_shrink_0()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(ink.active)
                    .child(label),
            )
            .child(time)
            .when(!expired, |row| {
                row.when_else(
                    paused,
                    |r| {
                        r.child(
                            Button::new("schedule-resume")
                                .small()
                                .primary()
                                .label(action)
                                .disabled(self.busy() || (!here && self.schedule_would_discard()))
                                .on_click(cx.listener(|s, _, w, cx| s.resume_schedule(w, cx))),
                        )
                    },
                    |r| {
                        r.children(self.guided_action(run.step(), run.done(), cx))
                            .child(self.pause_button(cx))
                    },
                )
            })
            .child(
                Button::new("schedule-end")
                    .small()
                    .outline()
                    .label("结束并复盘")
                    .disabled(self.writing())
                    .on_click(cx.listener(|s, _, _, cx| s.finish_schedule(cx))),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::{Activity, Duration, Instant, Language, Plan, Route, Run, Step, Tool};
    #[test]
    fn timed_drill_restores_only_valid_sets_and_blocks_expired_answers() {
        let plan = Plan {
            language: Language::En,
            minutes: 1,
            steps: vec![Step {
                tool: Tool::Questions,
                minutes: 1,
                task: "练习".into(),
            }],
        };
        let mut run = Run::new(plan);
        run.drill = Some(vec!["q1".into(), "q2".into()]);
        let route = Route::Question("q1".into());
        assert!(run.drill_submission(&route).is_err());
        run.since = Some(Instant::now());
        assert!(!run.record(
            &Route::Question("other".into()),
            Activity::Quiz(true),
            &Route::Question("q2".into())
        ));
        assert_eq!(run.done(), 0);
        assert_eq!(
            run.drill_submission(&route).unwrap(),
            Some(Route::Question("q2".into()))
        );
        run.left = Duration::ZERO;
        assert!(run.drill_submission(&route).is_err());
        assert!(!run.record(&route, Activity::Quiz(true), &Route::Question("q2".into())));
        assert!(!run.record(&route, Activity::Quiz(true), &Route::Question("q2".into())));
        assert_eq!(run.done(), 1);
        assert!(run.checkpoint().restore(Language::Ko).is_none());
        let restored = run.checkpoint().restore(Language::En).unwrap();
        assert_eq!(restored.destination(), Route::Question("q2".into()));
        assert!(restored.since.is_none());
        run.drill = Some(vec!["q1".into(), "q1".into()]);
        assert!(run.checkpoint().restore(Language::En).is_none());
    }
}
