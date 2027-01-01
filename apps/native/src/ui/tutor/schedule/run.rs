//! A confirmed run belongs to the workspace, independent of the tutor view.
//! Its clock never navigates, writes a grade or calls the provider.
use super::*;
mod drill;
pub(super) use drill::valid_set;
use std::time::Instant;

pub(in crate::ui) struct Run {
    plan: Plan,
    review_goal: Option<u32>,
    drill: Option<Vec<String>>,
    index: usize,
    left: Duration,
    since: Option<Instant>,
    wake: Option<Task<()>>,
    pub(super) totals: Totals,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::ui) struct Paused {
    #[serde(default)]
    totals: Totals,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    drill: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    review_goal: Option<u32>,
    plan: Plan,
    index: usize,
    left: Duration,
}

impl Paused {
    pub(in crate::ui) fn restore(self, lang: Language) -> Option<Run> {
        let plan = self.plan.validate(lang).ok()?;
        if let Some(n) = self.review_goal
            && (self.drill.is_some()
                || plan.steps.len() != 1
                || plan.steps[0].tool != Tool::Review
                || plan.minutes != crate::pick::next::MINUTES
                || !(1..=crate::pick::next::LIMIT).contains(&n)
                || self.totals.count(Tool::Review) >= n as usize)
        {
            return None;
        }
        if let Some(ids) = &self.drill
            && (plan.steps.len() != 1
                || plan.steps[0].tool != Tool::Questions
                || !valid_set(ids, self.totals.count(Tool::Questions)))
        {
            return None;
        }
        if let Some(m) = &self.totals.missed {
            let answered = self
                .drill
                .as_ref()?
                .get(..self.totals.count(Tool::Questions))?;
            if m.minutes != plan.minutes || !m.ids.iter().all(|id| answered.contains(id)) {
                return None;
            }
        }
        let max = Duration::from_secs(u64::from(plan.steps.get(self.index)?.minutes) * 60);
        (self.left <= max && self.totals.valid()).then_some(Run {
            totals: self.totals,
            drill: self.drill,
            review_goal: self.review_goal,
            plan,
            index: self.index,
            left: self.left,
            since: None,
            wake: None,
        })
    }
}

impl Run {
    pub(in crate::ui) fn checkpoint(&self) -> Paused {
        Paused {
            totals: self.totals.clone(),
            plan: self.plan.clone(),
            drill: self.drill.clone(),
            review_goal: self.review_goal,
            index: self.index,
            left: self.remaining(),
        }
    }

    fn new(plan: Plan) -> Self {
        let left = Duration::from_secs(u64::from(plan.steps[0].minutes) * 60);
        Self {
            totals: Totals::default(),
            drill: None,
            review_goal: None,
            plan,
            index: 0,
            left,
            since: None,
            wake: None,
        }
    }
    pub(in crate::ui) fn review_blocked(&self) -> bool {
        self.review_goal.is_some() && (self.since.is_none() || self.remaining().is_zero())
    }
    pub(in crate::ui) fn review_queue_empty(&self, content: &Content) -> bool {
        self.review_goal.is_some()
            && self.since.is_some()
            && matches!(content,Content::Review(q) if q.due==0)
    }
    pub(super) fn active(&self, tool: Tool) -> bool {
        self.since.is_some() && self.step().tool == tool
    }
    fn step(&self) -> &Step {
        &self.plan.steps[self.index]
    }
    fn remaining(&self) -> Duration {
        self.left
            .saturating_sub(self.since.map_or(Duration::ZERO, |t| t.elapsed()))
    }
    pub(in crate::ui) fn pause(&mut self) {
        self.left = self.remaining();
        self.since = None;
        self.wake = None;
    }
    fn resume(&mut self, cx: &mut Context<StudyApp>) {
        if self.since.is_some() {
            return;
        }
        let now = Instant::now();
        self.since = Some(now);
        let left = self.left;
        self.wake = Some(cx.spawn(async move |this, cx| {
            // Wake only when the displayed minute changes.
            loop {
                let remaining = left.saturating_sub(now.elapsed());
                if remaining.is_zero() {
                    break;
                }
                let whole = remaining.as_millis().saturating_sub(1) / 60_000;
                let delay = remaining - Duration::from_secs(whole as u64 * 60);
                cx.background_executor().timer(delay).await;
                if this.update(cx, |_, cx| cx.notify()).is_err() {
                    break;
                }
            }
        }));
    }
}

impl StudyApp {
    pub(super) fn schedule_would_discard(&self) -> bool {
        self.speech.editing()
            || self.fields.is_some()
            || self.template.is_some()
            || self.material.is_some()
            || self.syllabus.is_some()
            || self.format.is_some()
            || self.connection.is_some()
            || self.model_fields.is_some()
            || matches!(self.content(), Some(Content::Paper(_) | Content::Scan))
            || (!self.show_results && self.answers.iter().any(|a| !a.is_empty()))
    }

    pub(in crate::ui::tutor) fn start_schedule(
        &mut self,
        pane: &Entity<Pane>,
        event: &Start,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let p = pane.read(cx);
        let lang = self.prefs.lang;
        if self.tutors.selected().as_ref() != Some(pane)
            || !p.visible
            || p.lang != lang
            || p.task.is_some()
            || p.running()
            || p.card.is_some()
            || p.lessons.is_open()
            || p.proposals.0.get(&event.id).and_then(|v| v.as_ref().ok()) != Some(&event.plan)
            || !p
                .state
                .turns
                .iter()
                .any(|t| t.id == event.id && !t.cancelled)
        {
            return;
        }
        let message = if self.busy() {
            Some("工作区正忙，请稍后开始。")
        } else if self.schedules[slot(lang)].is_some() {
            Some("当前语种已有安排，先结束后再开始新计划。")
        } else if self.schedule_would_discard() {
            Some("请先处理当前作答或退出编辑，再开始计划。")
        } else {
            None
        };
        if let Some(message) = message {
            pane.update(cx, |p, cx| {
                p.draft_error = Some(message);
                cx.notify();
            });
            return;
        }
        pane.update(cx, |p, _| p.draft_error = None);
        self.launch_schedule(Run::new(event.plan.clone()), w, cx);
    }

    pub(super) fn launch_reviews(&mut self, n: u32, w: &mut Window, cx: &mut Context<Self>) {
        let minutes = crate::pick::next::MINUTES;
        let mut run = Run::new(Plan {
            language: self.prefs.lang,
            minutes,
            steps: vec![Step {
                tool: Tool::Review,
                minutes,
                task: "先回忆再翻面，按实际记忆评分".into(),
            }],
        });
        run.review_goal = Some(n);
        self.launch_schedule(run, w, cx);
    }

    fn launch_schedule(&mut self, mut run: Run, w: &mut Window, cx: &mut Context<Self>) {
        let lang = self.prefs.lang;
        run.resume(cx);
        let target = run.destination();
        self.recaps[slot(lang)] = None;
        self.schedules[slot(lang)] = Some(run);
        self.tutors.show(None, cx);
        self.tutor_expanded = false;
        self.navigate(target, w, cx);
    }

    pub(in crate::ui) fn pause_if_away(&mut self, route: &Route) {
        if let Some(run) = &mut self.schedules[slot(self.prefs.lang)]
            && !run.here(route)
        {
            run.pause();
        }
    }

    fn advance_schedule(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let index = slot(self.prefs.lang);
        if self.busy() || self.schedule_would_discard() {
            return;
        }
        let Some(run) = self.schedules[index].as_mut() else {
            return;
        };
        if run.since.is_none() || !run.step().tool.contains(&self.route) {
            return;
        }
        if run.index + 1 == run.plan.steps.len() {
            self.finish_schedule(cx);
            return;
        }
        run.pause();
        run.index += 1;
        run.left = Duration::from_secs(u64::from(run.step().minutes) * 60);
        let route = run.destination();
        run.resume(cx);
        self.navigate(route, w, cx);
    }

    fn resume_schedule(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let index = slot(self.prefs.lang);
        if self.busy() {
            return;
        }
        let discard = self.schedule_would_discard();
        let Some(run) = self.schedules[index].as_mut() else {
            return;
        };
        let here = run.here(&self.route);
        if (!here && discard) || (run.drill.is_some() && run.remaining().is_zero()) {
            return;
        }
        run.resume(cx);
        if !here {
            let route = run.destination();
            self.navigate(route, w, cx);
        }
        cx.notify();
    }

    fn pause_button(&self, cx: &Context<Self>) -> Button {
        Button::new("schedule-pause")
            .disabled(self.writing())
            .outline()
            .small()
            .label("暂停")
            .on_click(cx.listener(|s, _, _, cx| {
                if let Some(run) = &mut s.schedules[slot(s.prefs.lang)] {
                    run.pause();
                    cx.notify();
                }
            }))
    }
    pub(in crate::ui) fn schedule_bar(&self, cx: &Context<Self>) -> Option<Div> {
        let lang = self.prefs.lang;
        let Some(run) = self.schedules[slot(lang)].as_ref() else {
            return self.recap_bar(cx);
        };
        if let Some(ids) = &run.drill {
            return Some(self.drill_bar(run, ids.len(), cx));
        }
        let step = run.step();
        let last = run.index + 1 == run.plan.steps.len();
        let paused = run.since.is_none();
        let here = step.tool.contains(&self.route);
        let blocked = self.schedule_would_discard();
        let empty = here
            && match self.content() {
                Some(Content::Review(q)) => q.due == 0,
                Some(Content::List(list)) => list.total() == 0,
                _ => false,
            };
        let minutes = run.remaining().as_millis().div_ceil(60_000);
        let remaining = if paused && minutes > 0 {
            "已暂停".to_owned()
        } else if minutes == 0 {
            "时间到".to_owned()
        } else {
            format!("剩 {minutes} 分钟")
        };
        let ink = self.ink();
        let detail = if blocked && (!here || !paused) {
            "请先完成作答或退出编辑，再切换步骤"
        } else if empty {
            "暂无可用内容，可以跳过这一步"
        } else {
            &step.task
        };
        let detail = if let Some(n) = run.review_goal {
            if minutes == 0 {
                "时间到，请结束本轮查看小结".into()
            } else {
                format!(
                    "已评分 {} / {n} 次  ·  {detail}",
                    run.totals.count(Tool::Review)
                )
            }
        } else {
            detail.to_owned()
        };
        let target = step.tool.name(lang);
        Some(
            h_flex()
                .gap_3()
                .px_4()
                .py_2()
                .bg(ink.subtle)
                .flex_shrink_0()
                .child(
                    div()
                        .text_sm()
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(ink.active)
                        .child(format!(
                            "{} / {}   {target}",
                            run.index + 1,
                            run.plan.steps.len()
                        )),
                )
                .child(div().text_sm().flex_1().min_w_0().child(detail))
                .child(div().text_sm().text_color(ink.active).child(remaining))
                .when_else(
                    paused,
                    |r| {
                        r.child(
                            Button::new("schedule-resume")
                                .primary()
                                .small()
                                .disabled(
                                    self.busy()
                                        || (!here && blocked)
                                        || (run.review_goal.is_some() && minutes == 0),
                                )
                                .label(if here { "继续" } else { "回到任务" })
                                .on_click(cx.listener(|s, _, w, cx| s.resume_schedule(w, cx))),
                        )
                    },
                    |r| {
                        r.children(self.guided_action(step, run.totals.count(step.tool), cx))
                            .child(self.pause_button(cx))
                            .child(
                                Button::new("schedule-next")
                                    .primary()
                                    .small()
                                    .disabled(self.busy() || blocked)
                                    .label(if last {
                                        "结束安排"
                                    } else if empty {
                                        "跳过"
                                    } else {
                                        "下一步"
                                    })
                                    .on_click(cx.listener(|s, _, w, cx| s.advance_schedule(w, cx))),
                            )
                    },
                )
                .when(paused || !last, |r| {
                    r.child(
                        Button::new("schedule-end")
                            .ghost()
                            .small()
                            .label("结束")
                            .tooltip("结束学习安排，保留当前页面和已保存的学习记录")
                            .disabled(self.writing())
                            .on_click(cx.listener(|s, _, _, cx| s.finish_schedule(cx))),
                    )
                }),
        )
    }
}
