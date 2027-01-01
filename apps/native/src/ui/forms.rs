use super::*;
use gpui_kit::component::input::{Input, InputEvent, InputState, Textarea, TextareaState};

pub(super) struct Fields {
    values: Vec<Entity<InputState>>,
    text: Option<Entity<TextareaState>>,
    request_id: String,
    _submit: Subscription,
}
impl StudyApp {
    pub(super) fn prepare_fields(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.prepare_paper(w, cx);
        self.prepare_scan(w, cx);
        self.prepare_material(w, cx);
        self.prepare_consent(w, cx);
        self.prepare_format(w, cx);
        self.prepare_connection(w, cx);
        if self.syllabus.is_none()
            && let (Route::Syllabus(spec), Some(Content::Syllabus(options))) =
                (&self.route, self.content())
        {
            self.syllabus = Some(super::syllabus::Form::new(spec.as_deref(), options, w, cx));
        }
        if self.template.is_none()
            && let Some(Content::Template(draft)) = self.content()
        {
            self.template = Some(super::templates::Form::new(draft, w, cx));
        }
        if self.fields.is_some() || self.loaded.is_none() {
            return;
        }
        let spec = match (&self.route, self.content()) {
            (Route::Main(Panel::Dictionary), _) => vec![("词语、读音或中文释义", String::new())],
            (Route::Search(q), _) => vec![("词语、读音或中文释义", q.clone())],
            (Route::NewCard, _) => vec![
                ("正面 · 单词或短句", String::new()),
                ("背面 · 释义或译文", String::new()),
            ],
            (Route::ImportText, _) => vec![("教材名称", String::new())],
            (_, Some(Content::Exercise(item))) => vec![(
                if item.choices.is_empty() {
                    "请输入答案"
                } else {
                    "请输入答案或选项编号"
                },
                item.planned()
                    .and_then(|p| p.draft())
                    .unwrap_or_default()
                    .into(),
            )],
            (_, Some(Content::Settings(s))) => {
                let g = &s.expected;
                vec![
                    ("昵称", g.display_name.clone()),
                    ("每日复习", g.daily_goal_cards.to_string()),
                    ("每日答题", g.daily_goal_quizzes.to_string()),
                    ("每日新词", g.daily_goal_new_words.to_string()),
                ]
            }
            _ => return,
        };
        let values: Vec<_> = spec
            .into_iter()
            .map(|(label, value)| {
                cx.new(|cx| {
                    InputState::new(w, cx)
                        .placeholder(label)
                        .default_value(value)
                })
            })
            .collect();
        let text = if self.route == Route::ImportText {
            Some(cx.new(|cx| {
                TextareaState::new(w, cx)
                    .rows(10)
                    .placeholder("在此粘贴你有权使用的原文")
            }))
        } else {
            None
        };
        let subscription = cx.subscribe(values.last().unwrap(), |s, _, event: &InputEvent, cx| {
            if matches!(event, InputEvent::PressEnter { .. }) && s.route != Route::ImportText {
                s.submit_form(cx);
            } else if matches!(event, InputEvent::Change)
                && matches!(s.content(),Some(Content::Exercise(item)) if !item.choices.is_empty())
            {
                cx.notify();
            }
        });
        if matches!(
            self.route,
            Route::NewCard
                | Route::ImportText
                | Route::RunItem(..)
                | Route::Question(_)
                | Route::Mistake(_)
                | Route::Main(Panel::Dictionary)
        ) {
            values[0].update(cx, |v, cx| v.focus(w, cx));
        }
        self.fields = Some(Fields {
            values,
            text,
            request_id: workspace::new_id(),
            _submit: subscription,
        });
    }

    pub(super) fn exercise_choices(&self, choices: &[(String, String)], cx: &Context<Self>) -> Div {
        let Some(f) = &self.fields else { return div() };
        let field = &f.values[0];
        let current = field.read(cx).value();
        v_flex()
            .gap_2()
            .children(choices.iter().enumerate().map(|(i, (key, text))| {
                let answer = key.clone();
                let input = field.clone();
                let button = Button::new(("exercise-choice", i))
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, window, cx| {
                        if !s.busy() {
                            input.update(cx, |field, cx| {
                                field.replace_all(answer.clone(), window, cx);
                                field.focus(window, cx);
                            });
                            cx.notify();
                        }
                    }));
                self.choice_row(button, key, text, current.trim() == key)
            }))
    }

    fn save_exercise_draft(&mut self, cx: &mut Context<Self>) {
        if let (Some(Content::Exercise(item)), Some(fields)) = (self.content(), &self.fields) {
            let text = fields.values[0].read(cx).value().to_string();
            self.save(Write::SaveDraft(item.clone(), text), cx);
        }
    }

    fn submit_form(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.drill_blocked() {
            return;
        }
        let Some(f) = &self.fields else { return };
        let values: Vec<_> = f
            .values
            .iter()
            .map(|v| v.read(cx).value().trim().to_string())
            .collect();
        let body = f
            .text
            .as_ref()
            .map(|t| t.read(cx).value().to_string())
            .unwrap_or_default();
        if values.iter().any(String::is_empty) || (f.text.is_some() && body.trim().is_empty()) {
            self.error = Some("请填写完整内容后再提交。".into());
            cx.notify();
            return;
        }
        let write = match (&self.route, self.content(), values.as_slice()) {
            (Route::Main(Panel::Dictionary) | Route::Search(_), _, [term]) => {
                self.search(term.clone(), cx);
                return;
            }
            (Route::NewCard, _, [front, back]) => {
                Write::AddCard(f.request_id.clone(), front.clone(), back.clone())
            }
            (Route::ImportText, _, [name]) => {
                Write::Import(f.request_id.clone(), name.clone(), body)
            }
            (_, Some(Content::Exercise(item)), [answer]) => {
                Write::Exercise(item.clone(), f.request_id.clone(), answer.clone())
            }
            (_, Some(Content::Settings(settings)), [name, cards, quizzes, words]) => {
                let (Ok(c), Ok(q), Ok(w)) = (cards.parse(), quizzes.parse(), words.parse()) else {
                    self.error = Some("每日目标需要填写整数。".into());
                    cx.notify();
                    return;
                };
                Write::Settings(Box::new(settings.clone()), name.clone(), [c, q, w])
            }
            _ => return,
        };
        self.save(write, cx);
    }

    fn drill_blocked(&self) -> bool {
        self.schedules[slot(self.prefs.lang)]
            .as_ref()
            .is_some_and(|r| r.drill_submission(&self.route).is_err())
    }
    pub(super) fn form(&self, cx: &Context<Self>) -> Div {
        let Some(f) = &self.fields else { return div() };
        let ink = self.ink();
        let submit = |label: &'static str| {
            Button::new("submit-form")
                .primary()
                .label(label)
                .disabled(self.busy() || self.drill_blocked())
                .on_click(cx.listener(|s, _, _, cx| s.submit_form(cx)))
        };
        let field = |i: usize, label: &'static str| {
            Input::new(&f.values[i])
                .aria_label(label)
                .disabled(self.busy())
        };
        if self.route.panel() == Panel::Dictionary {
            return h_flex()
                .gap_3()
                .child(div().flex_1().child(field(0, "查询词语")))
                .child(submit("查词"));
        }
        let subjective = matches!(self.content(),Some(Content::Exercise(e)) if e.planned().is_some_and(|p|p.subjective));
        let (title, help, labels, button): (&str, &str, &[&'static str], &str) = match self.route {
            Route::RunItem(..) if subjective => (
                "主观题",
                "按本地规则批改，提交后不能修改。",
                &["你的答案"],
                "提交批改",
            ),
            Route::RunItem(..) | Route::Question(_) | Route::Mistake(_) => (
                "作答",
                if matches!(self.content(),Some(Content::Exercise(item)) if item.choices.is_empty())
                {
                    "输入答案后按回车提交。"
                } else {
                    "点选答案或填写选项编号。"
                },
                &["你的答案"],
                match self.current_drill() {
                    Some((n, total)) if n < total => "提交并继续",
                    Some(_) => "提交并查看小结",
                    None => "提交答案",
                },
            ),
            Route::NewCard => (
                "新建复习卡片",
                "保存后会加入当前语种的复习队列。",
                &["正面", "背面"],
                "添加到复习",
            ),
            Route::ImportText => (
                "粘贴教材原文",
                "系统识别原文语种后保存到对应书架。",
                &["教材名称"],
                "导入书架",
            ),
            _ => (
                "学习档案",
                "昵称用于所有语种，每日学习目标按语种分别保存。",
                &[
                    "昵称",
                    "每日复习卡片  ·  1–200",
                    "每日答题  ·  1–100",
                    "每日新词  ·  0–50",
                ],
                "保存设置",
            ),
        };
        v_flex()
            .rounded_xl()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .p_6()
            .gap_4()
            .child(div().font_weight(FontWeight::SEMIBOLD).child(title))
            .child(div().text_sm().text_color(ink.muted).child(help))
            .children(labels.iter().enumerate().map(|(i, label)| {
                v_flex()
                    .gap_1()
                    .child(div().text_sm().child(*label))
                    .child(field(i, label))
            }))
            .when_some(f.text.as_ref(), |col, input| {
                col.child(
                    Textarea::new(input)
                        .aria_label("教材正文")
                        .h(px(238.))
                        .disabled(self.busy()),
                )
            })
            .child(
                h_flex()
                    .gap_2()
                    .child(submit(button))
                    .when(subjective, |r| {
                        r.child(
                            Button::new("practice-draft")
                                .outline()
                                .label("保存草稿")
                                .disabled(self.busy())
                                .on_click(cx.listener(|s, _, _, cx| s.save_exercise_draft(cx))),
                        )
                    }),
            )
    }
}
