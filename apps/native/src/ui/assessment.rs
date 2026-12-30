use super::*;
use crate::assessment::{Assistance, LIMIT, Mode, Open, Paper};
use gpui_kit::component::input::{Input, InputEvent, InputState};

#[derive(Default)]
pub(super) struct Sheet {
    pub selected: Vec<String>,
    request: Option<String>,
    pub index: usize,
    assistance: Assistance,
    fill: Option<(Entity<InputState>, Subscription)>,
}

impl StudyApp {
    pub(super) fn pick(&mut self, id: String, cx: &mut Context<Self>) {
        if !matches!(self.route, Route::Main(Panel::Assessments)) {
            return;
        }
        let selected = &mut self.sheet.selected;
        if let Some(i) = selected.iter().position(|x| x == &id) {
            selected.remove(i);
        } else if selected.len() < LIMIT {
            selected.push(id);
        } else {
            self.error = Some(format!("每份试卷最多选 {LIMIT} 道题。"));
            cx.notify();
            return;
        }
        self.sheet.request = None;
        self.error = None;
        cx.notify();
    }

    fn start_paper(&mut self, mode: Mode, cx: &mut Context<Self>) {
        if self.busy() || self.route != Route::Main(Panel::Assessments) {
            return;
        }
        let key = self.sheet.request.get_or_insert_with(workspace::new_id);
        let suffix = match mode {
            Mode::Practice => "practice",
            Mode::Exam => "exam",
            Mode::Check => "check",
        };
        let request = Open {
            lang: self.prefs.lang,
            mode,
            origins: if mode == Mode::Check {
                vec![]
            } else {
                self.sheet.selected.clone()
            },
            request: format!("{suffix}-{key}"),
        };
        self.save(Write::OpenPaper(request), cx)
    }

    pub(super) fn paper_actions(&self, cx: &Context<Self>) -> Div {
        let n = self.sheet.selected.len();
        let button = |id: &'static str, label: &'static str, mode: Mode| {
            Button::new(id)
                .small()
                .label(label)
                .when_else(mode == Mode::Practice, |b| b.primary(), |b| b.outline())
                .disabled(self.busy() || (mode != Mode::Check && n == 0))
                .on_click(cx.listener(move |s, _, _, cx| s.start_paper(mode, cx)))
        };
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(
                div()
                    .text_sm()
                    .text_color(self.ink().active)
                    .child(format!("已选 {n} / {LIMIT}")),
            )
            .child(button("make-practice", "自选练习", Mode::Practice))
            .child(button("make-exam", "模拟考试", Mode::Exam))
            .when(n > 0, |r| {
                r.child(
                    Button::new("clear-picked")
                        .ghost()
                        .small()
                        .label("清空")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.sheet = Default::default();
                            s.error = None;
                            cx.notify();
                        })),
                )
            })
            .when(self.prefs.lang == Language::En, |r| {
                r.child(button("reading-check", "英语阅读检测", Mode::Check))
            })
            .child(
                Button::new("question-import")
                    .small()
                    .outline()
                    .label("导入题库")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| s.open(Route::QuestionImport, cx))),
            )
            .child(
                Button::new("paper-history")
                    .small()
                    .outline()
                    .label("试卷记录")
                    .disabled(self.busy())
                    .on_click(cx.listener(|s, _, _, cx| s.open(Route::PaperHistory, cx))),
            )
    }

    pub(super) fn prepare_paper(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(Content::Paper(p)) = self.content() else {
            return;
        };
        let i = self.sheet.index;
        if p.review.is_some() || p.items[i].options.is_some() || self.sheet.fill.is_some() {
            return;
        }
        let value = self.answers[i].clone();
        let field = cx.new(|cx| {
            InputState::new(w, cx)
                .placeholder("填写答案")
                .default_value(value)
        });
        let sub = cx.subscribe(&field, move |s, input, event: &InputEvent, cx| {
            if matches!(event, InputEvent::Change)
                && s.sheet.index == i
                && let Some(answer) = s.answers.get_mut(i)
            {
                *answer = input.read(cx).value().to_string();
                cx.notify();
            }
        });
        self.sheet.fill = Some((field, sub));
    }

    pub(super) fn setup_sheet(&mut self, p: &Paper, index: usize) {
        self.answers = p.answers.clone();
        self.sheet.assistance = p.assistance;
        self.sheet.index = index.min(p.items.len() - 1);
    }

    fn turn_page(&mut self, i: usize, cx: &mut Context<Self>) {
        if self.busy() || i >= self.answers.len() || self.sheet.index == i {
            return;
        }
        self.sheet.fill = None;
        self.sheet.index = i;
        self.scroll.set_offset(Default::default());
        cx.notify();
    }

    fn save_paper(&mut self, submit: bool, cx: &mut Context<Self>) {
        let Some(Content::Paper(p)) = self.content() else {
            return;
        };
        match p.submission(self.answers.clone(), self.sheet.assistance, submit) {
            Ok(answer) => self.save(Write::AnswerPaper(answer), cx),
            Err(e) => {
                self.error = Some(e);
                cx.notify();
            }
        }
    }

    pub(super) fn paper(&self, p: &Paper, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let index = self.sheet.index;
        let q = &p.items[index];
        let count = p.items.len();
        let answered = self.answers.iter().filter(|v| !v.trim().is_empty()).count();
        let result = p.review.as_ref().map(|r| &r[index]);
        let header = if let Some(score) = &p.score {
            format!(
                "得分 {} / {}   ·   {}",
                score.earned,
                score.possible,
                p.assistance.title()
            )
        } else {
            format!("已答 {answered} / {count} 题")
        };
        let mut body = v_flex()
            .w_full()
            .min_w_0()
            .gap_3()
            .child(
                h_flex()
                    .gap_3()
                    .flex_wrap()
                    .child(
                        div()
                            .text_lg()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(p.mode.title()),
                    )
                    .child(div().text_sm().text_color(ink.active).child(header)),
            )
            .child(h_flex().gap_1().flex_wrap().children((0..count).map(|i| {
                Button::new(("paper-page", i))
                    .small()
                    .label((i + 1).to_string())
                    .accessibility_label(format!("第 {} 题", i + 1))
                    .when_else(
                        index == i,
                        |b| b.primary(),
                        |b| {
                            if self.answers[i].trim().is_empty() {
                                b.ghost()
                            } else {
                                b.outline()
                            }
                        },
                    )
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| s.turn_page(i, cx)))
            })));
        let mut card = v_flex()
            .w_full()
            .min_w_0()
            .gap_3()
            .rounded_xl()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .p_5()
            .when_some(q.passage.clone(), |c, t| {
                c.child(div().line_height(px(24.)).child(t))
            })
            .child(div().font_weight(FontWeight::SEMIBOLD).child(format!(
                "{}. {}",
                index + 1,
                q.prompt
            )));
        if let Some(options) = &q.options {
            for (i, text) in options.iter().enumerate() {
                let key = char::from(b'A' + i as u8).to_string();
                let chosen = self.answers[index] == key;
                let answer = key.clone();
                let button = Button::new(("paper-choice", i))
                    .disabled(result.is_some() || self.busy())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if !s.busy()
                            && let Some(v) = s.answers.get_mut(index)
                        {
                            v.clone_from(&answer);
                            cx.notify();
                        }
                    }));
                card = card.child(self.choice_row(button, &key, text, chosen));
            }
        } else if let Some((input, _)) = &self.sheet.fill {
            card = card.child(
                div().id("paper-fill").test_support().child(
                    Input::new(input)
                        .aria_label("测评答案")
                        .disabled(self.busy()),
                ),
            );
        }
        if let Some(r) = result {
            let answer = std::iter::once(r.answer.as_str())
                .chain(r.variants.iter().map(String::as_str))
                .collect::<Vec<_>>()
                .join(" / ");
            let status = if r.correct {
                "回答正确"
            } else {
                "未答对"
            };
            card = card
                .child(div().text_color(ink.active).child(format!(
                    "{status}   ·   你的答案  {}   ·   参考答案  {answer}",
                    p.answers[index]
                )))
                .child(
                    div()
                        .text_sm()
                        .line_height(px(23.))
                        .child(r.explanation.clone()),
                );
        }
        body = body.child(card);
        let mut controls = h_flex().flex_wrap().gap_2();
        for (id, label, to) in [
            ("paper-prev", "上一题", index.checked_sub(1)),
            (
                "paper-next",
                "下一题",
                (index + 1 < count).then_some(index + 1),
            ),
        ] {
            controls = controls.child(
                Button::new(id)
                    .small()
                    .outline()
                    .label(label)
                    .disabled(self.busy() || to.is_none())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if let Some(i) = to {
                            s.turn_page(i, cx)
                        }
                    })),
            );
        }
        if result.is_none() {
            let mut conditions = h_flex().gap_2().flex_wrap().text_sm().child("作答条件");
            for (i, mode) in [
                Assistance::Unknown,
                Assistance::DeclaredSolo,
                Assistance::Assisted,
            ]
            .into_iter()
            .enumerate()
            {
                conditions = conditions.child(
                    Button::new(("paper-assistance", i))
                        .small()
                        .label(mode.title())
                        .when_else(
                            self.sheet.assistance == mode,
                            |b| b.outline(),
                            |b| b.ghost(),
                        )
                        .disabled(self.busy() || p.assistance == Assistance::Assisted)
                        .on_click(cx.listener(move |s, _, _, cx| {
                            s.sheet.assistance = mode;
                            cx.notify();
                        })),
                );
            }
            body = body.child(conditions).child(
                div()
                    .text_xs()
                    .text_color(ink.muted)
                    .child("离开前请保存草稿。交卷后可查看解析，答案不能再修改。"),
            );
            controls = controls
                .child(
                    Button::new("paper-save")
                        .small()
                        .outline()
                        .label("保存草稿")
                        .disabled(self.busy())
                        .on_click(cx.listener(|s, _, _, cx| s.save_paper(false, cx))),
                )
                .child(
                    Button::new("paper-submit")
                        .small()
                        .primary()
                        .label("交卷")
                        .disabled(self.busy() || answered != count)
                        .on_click(cx.listener(|s, _, _, cx| s.save_paper(true, cx))),
                );
        }
        body.child(controls)
    }
}
