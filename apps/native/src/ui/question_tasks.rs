//! One job per profile language, independent of navigation. A completion never
//! navigates away from a different page or restarts a hidden task.
use super::*;
use crate::assessment::{materials, suggestions::evidence::focus};
use gpui_kit::component::input::{Input, InputState};
use lexdistill_runtime::assessment::{self, Submission};
use lexdistill_storage::desktop::evidence::QuestionPreview;
use std::sync::Arc;
use tokio::sync::watch;

pub(super) struct Fields {
    raw: bool,
    model: Entity<InputState>,
    effort: Entity<InputState>,
}

#[derive(Default)]
pub(super) struct Tasks([State; 3]);

#[derive(Default)]
enum State {
    #[default]
    Idle,
    Running {
        id: String,
        blind: bool,
        stop: watch::Sender<bool>,
        _task: Task<()>,
    },
    Done {
        message: String,
        failed: bool,
        target: Option<Route>,
    },
}

impl Tasks {
    pub fn busy(&self) -> bool {
        self.0
            .iter()
            .any(|state| matches!(state, State::Running { .. }))
    }
    // Once the result is visible the route may become invalid, for example
    // when the learner approves the version and it leaves the pending queue.
    pub fn take_result(&mut self, lang: Language, route: &Route) -> Option<String> {
        let state = &mut self.0[slot(lang)];
        if let State::Done {
            message,
            target: Some(target),
            ..
        } = state
            && target == route
        {
            let message = std::mem::take(message);
            *state = State::Idle;
            return Some(message);
        }
        None
    }
    fn active(&self, lang: Language) -> bool {
        matches!(self.0[slot(lang)], State::Running { .. })
    }
}

impl StudyApp {
    pub(super) fn prepare_consent(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.model_fields.is_none() && matches!(self.content(), Some(Content::Consent(_))) {
            self.model_fields = Some(Fields {
                raw: false,
                model: cx.new(|cx| InputState::new(w, cx).placeholder("留空使用 Codex 默认模型")),
                effort: cx.new(|cx| InputState::new(w, cx).placeholder("留空使用默认设置")),
            });
        }
    }

    fn start_questions(&mut self, preview: Arc<QuestionPreview>, cx: &mut Context<Self>) {
        let lang = self.prefs.lang;
        if self.busy()
            || self.question_tasks.active(lang)
            || !matches!(self.content(),Some(Content::Consent(shown)) if Arc::ptr_eq(&preview,shown))
        {
            return;
        }
        let Some(fields) = &self.model_fields else {
            return;
        };
        let optional = |f: &Entity<InputState>| {
            let s = f.read(cx).value().trim().to_string();
            (!s.is_empty()).then_some(s)
        };
        let id = workspace::new_id();
        let input = Submission {
            id: id.clone(),
            model: optional(&fields.model),
            effort: optional(&fields.effort),
        };
        let i = slot(lang);
        let db = self.dir.join("lexdistill.db");
        let (stop, cancel) = watch::channel(false);
        let blind = preview.version().is_some();
        let task = cx.spawn(async move |this, cx| {
            let request = input.id.clone();
            let target = preview
                .version()
                .map(|v| Route::Inspect(v.to_owned()))
                .unwrap_or(Route::Pending);
            let selected = preview.clone();
            let input_id = request.clone();
            let result = cx
                .background_spawn(async move {
                    let receipt =
                        crate::on_worker(assessment::submit(&db, lang, &selected, input, cancel))?;
                    materials::message(receipt, &input_id, &selected)
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                if !matches!(&s.question_tasks.0[i],State::Running{id,..} if id==&request) {
                    return;
                }
                let here =
                    matches!(s.content(),Some(Content::Consent(p)) if Arc::ptr_eq(&preview,p));
                let failed = result.is_err();
                let message = result.unwrap_or_else(|e| e);
                s.question_tasks.0[i] = State::Done {
                    message,
                    failed,
                    target: (!failed).then(|| target.clone()),
                };
                if lang == s.prefs.lang && !s.busy() {
                    if here && !failed {
                        s.open(target, cx)
                    } else if s.route == target {
                        // A background result must not clear a different page's selection.
                        s.refresh(cx);
                    }
                }
                cx.notify();
            });
        });
        self.question_tasks.0[i] = State::Running {
            id,
            blind,
            stop,
            _task: task,
        };
        self.error = None;
        cx.notify();
    }

    pub(super) fn question_status(&self, cx: &Context<Self>) -> Option<Div> {
        if self.route.panel() != Panel::Assessments {
            return None;
        }
        let i = slot(self.prefs.lang);
        let ink = self.ink();
        let bar = h_flex()
            .flex_wrap()
            .gap_2()
            .p_3()
            .text_sm()
            .rounded_lg()
            .bg(ink.subtle);
        let button =
            |id: &'static str, label: &'static str| Button::new(id).label(label).small().outline();
        Some(match &self.question_tasks.0[i] {
            State::Idle => return None,
            State::Running { blind, stop, .. } => {
                let halt = stop.clone();
                let stopping = *stop.borrow();
                let (hint, label) = if *blind {
                    ("正在独立盲答，可离开此页。", "停止盲答")
                } else {
                    ("正在出题，可离开此页。", "停止出题")
                };
                bar.child(div().flex_1().child(if stopping {
                    "正在停止并清理会话…"
                } else {
                    hint
                }))
                .child(
                    button("stop-questions", label)
                        .disabled(stopping)
                        .on_click(cx.listener(move |_, _, _, cx| {
                            halt.send_replace(true);
                            cx.notify();
                        })),
                )
            }
            State::Done {
                message,
                failed,
                target,
            } => bar
                .child(
                    div()
                        .flex_1()
                        .text_color(if *failed { ink.danger } else { ink.active })
                        .child(message.clone()),
                )
                .when_some(target.clone().filter(|r| *r != self.route), |b, r| {
                    b.child(
                        button("see-questions", "查看结果")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| s.open(r.clone(), cx))),
                    )
                })
                .child(button("dismiss-questions", "知道了").on_click(cx.listener(
                    move |s, _, _, cx| {
                        if matches!(s.question_tasks.0[i], State::Done { .. }) {
                            s.question_tasks.0[i] = State::Idle;
                            cx.notify();
                        }
                    },
                ))),
        })
    }

    pub(super) fn question_consent(&self, p: &Arc<QuestionPreview>, cx: &Context<Self>) -> Div {
        let Some(fields) = &self.model_fields else {
            return div();
        };
        let ink = self.ink();
        let busy = self.busy() || self.question_tasks.active(self.prefs.lang);
        let lang = ["英语", "日语", "韩语"][slot(self.prefs.lang)];
        let data = p.payload();
        let card = || {
            v_flex()
                .gap_2()
                .bg(ink.panel)
                .rounded_xl()
                .p_4()
                .line_height(px(24.))
                .min_w_0()
        };
        let mut body = v_flex().w_full().gap_3().flex_shrink_0().min_w_0();
        let label = if p.version().is_some() {
            let mut question = card().child(format!("{lang}   ·   独立盲答"));
            if let Some(passage) = data["passage"].as_str() {
                question = question.child(passage.to_owned());
            }
            question = question.child(
                div()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(data["prompt"].as_str().unwrap_or_default().to_owned()),
            );
            if let Some(options) = data["options"].as_array() {
                for (i, o) in options.iter().enumerate() {
                    question = question.child(format!(
                        "{}   {}",
                        char::from(b'A' + i as u8),
                        o.as_str().unwrap_or_default()
                    ));
                }
            }
            body = body
                .child(question)
                .child("只发送以上语种、原文、题干和选项。参考答案、引用标注和解析留在本机。");
            "确认发送并盲答"
        } else if data.get("profile").is_some() {
            let Some(summary) = focus::summary(data) else {
                return body.child("定向练习摘要不完整，请返回分项进度重新预览。");
            };
            let scores = summary.scores.chunks(2).map(|pair| {
                h_flex().flex_wrap().gap_2().children(
                    pair.iter()
                        .map(|s| div().flex_1().min_w(px(175.)).text_sm().child(s.clone())),
                )
            });
            let emphasis = div()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(ink.active)
                .child(summary.emphasis);
            let details = card()
                .child(format!("{lang}   ·   {}", summary.heading))
                .child(emphasis)
                .children(scores);
            let toggle = Button::new("focus-raw")
                .small()
                .outline()
                .label(if fields.raw {
                    "收起原始字段"
                } else {
                    "查看原始字段"
                })
                .on_click(cx.listener(|s, _, _, cx| {
                    if let Some(f) = &mut s.model_fields {
                        f.raw = !f.raw;
                        cx.notify();
                    }
                }));
            body = body
                .child(details)
                .child(h_flex().child(toggle))
                .when(fields.raw, |b| b.child(card().text_sm().child(data.to_string())))
                .child("只发送以上摘要，请核对自定义考点。账号、原题和作答文本留在本机。")
                .child("预览 5 分钟内有效。AI 会给出练习方法、下一步建议和一道待审题。发送后无法撤回。");
            if !busy && !lexdistill_runtime::now().is_ok_and(|at| p.focus_available(at)) {
                return body.child("本次授权已失效，重新发送前请刷新并核对摘要。");
            }
            "仅本次发送并生成一题"
        } else if let Some(slots) = data["slots"].as_array() {
            body = body
                .child(format!("{lang}   ·   本次补 {} 题", slots.len()))
                .child(card().children(slots.iter().enumerate().map(|(i, v)| {
                    let kind = if v["type"] == "fill" {
                        "填空"
                    } else {
                        "选择"
                    };
                    format!(
                        "{}   ·   {}   ·   {kind}   ·   {}",
                        i + 1,
                        v["skillId"].as_str().unwrap_or_default(),
                        v["level"].as_str().unwrap_or("不限等级")
                    )
                })))
                .child("只发送以上语种、考点、题型和等级。原文由 AI 生成，审核通过后才能组卷。");
            "确认发送并补题"
        } else {
            let kind = if data["type"] == "fill" {
                "填空题"
            } else {
                "选择题"
            };
            let Some(excerpts) = data["excerpts"].as_array() else {
                return div();
            };
            body = body
                .child(format!(
                    "{lang}   ·   {kind}   ·   共 {} 段，每段一题",
                    excerpts.len()
                ))
                .children(excerpts.iter().enumerate().map(|(i, v)| {
                    card()
                        .child(
                            div()
                                .text_sm()
                                .text_color(ink.active)
                                .child(format!("选段 {}", i + 1)),
                        )
                        .child(v.as_str().unwrap_or_default().to_owned())
                }))
                .child("只发送以上语种、题型和选段。生成的题目需要逐题审核。");
            "确认发送并出题"
        };
        let preview = p.clone();
        body.child(
            div()
                .text_sm()
                .text_color(ink.muted)
                .child("将通过 Codex 临时会话调用模型，可能消耗额度。请确认有权发送这些内容。"),
        )
        .child(
            h_flex().gap_3().flex_wrap().children(
                [("模型 ID", &fields.model), ("推理强度", &fields.effort)]
                    .into_iter()
                    .map(|(title, f)| {
                        v_flex()
                            .gap_1()
                            .flex_1()
                            .min_w(px(180.))
                            .child(title)
                            .child(Input::new(f).aria_label(title).disabled(busy))
                    }),
            ),
        )
        .child(
            h_flex().child(
                Button::new("send-questions")
                    .label(label)
                    .primary()
                    .disabled(busy)
                    .on_click(
                        cx.listener(move |s, _, _, cx| s.start_questions(preview.clone(), cx)),
                    ),
            ),
        )
    }
}
