//! One scan per language. The job and edited pages outlive the visible panel.
use super::*;
use crate::books::scan::{Selection, Source};
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use tokio::sync::watch;

#[derive(Default)]
pub(super) struct Scans([Stage; 3]);

#[derive(Default)]
enum Stage {
    #[default]
    Idle,
    Picked(Source),
    Range(Source, [Entity<InputState>; 2]),
    Consent(Source, Selection, [Entity<InputState>; 2]),
    Running {
        id: String,
        stop: watch::Sender<bool>,
        _task: Task<()>,
    },
    Recognized(Selection, Vec<String>),
    Review(Selection, Vec<Entity<TextareaState>>),
    Failed(String),
}

impl Scans {
    pub fn busy(&self) -> bool {
        self.0
            .iter()
            .any(|stage| matches!(stage, Stage::Running { .. }))
    }
    pub fn clear(&mut self, lang: Language) {
        let stage = &mut self.0[slot(lang)];
        if !matches!(stage, Stage::Running { .. }) {
            *stage = Stage::Idle
        }
    }
    pub fn picked(&mut self, lang: Language, source: Source) {
        if matches!(self.0[slot(lang)], Stage::Idle | Stage::Failed(_)) {
            self.0[slot(lang)] = Stage::Picked(source);
        }
    }
    pub fn label(&self, lang: Language) -> &'static str {
        match &self.0[slot(lang)] {
            Stage::Idle => "扫描识别",
            Stage::Running { .. } => "识别中",
            Stage::Failed(_) => "识别失败",
            Stage::Review(..) | Stage::Recognized(..) => "校对扫描件",
            _ => "继续识别",
        }
    }
}

impl StudyApp {
    pub(super) fn prepare_scan(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.route != Route::Scan {
            return;
        }
        let stage = &mut self.scans.0[slot(self.prefs.lang)];
        match std::mem::take(stage) {
            Stage::Picked(source) => {
                *stage = Stage::Range(
                    source,
                    std::array::from_fn(|_| cx.new(|cx| InputState::new(w, cx).default_value("1"))),
                )
            }
            Stage::Recognized(selection, pages) => {
                *stage = Stage::Review(
                    selection,
                    pages
                        .into_iter()
                        .map(|v| cx.new(|cx| TextareaState::new(w, cx).rows(6).default_value(v)))
                        .collect(),
                )
            }
            other => *stage = other,
        }
    }

    fn check_pages(&mut self, cx: &mut Context<Self>) {
        if self.busy() {
            return;
        }
        let lang = self.prefs.lang;
        let stage = &mut self.scans.0[slot(lang)];
        if let Stage::Range(source, inputs) = stage {
            let [first, last] = inputs
                .each_ref()
                .map(|f| f.read(cx).value().trim().parse().unwrap_or(0));
            match source.select(lang, first, last) {
                Ok(selected) => {
                    let Stage::Range(source, inputs) = std::mem::take(stage) else {
                        unreachable!()
                    };
                    *stage = Stage::Consent(source, selected, inputs);
                    self.error = None;
                }
                Err(e) => self.error = Some(e),
            }
            cx.notify();
        }
    }

    fn start_scan(&mut self, expected: &str, cx: &mut Context<Self>) {
        let i = slot(self.prefs.lang);
        if self.busy()
            || self.route != Route::Scan
            || !matches!(&self.scans.0[i],Stage::Consent(_,sel,_) if sel.id==expected)
        {
            return;
        }
        let Stage::Consent(source, selection, _) = std::mem::take(&mut self.scans.0[i]) else {
            unreachable!()
        };
        let id = selection.id.clone();
        let (stop, cancel) = watch::channel(false);
        let task = cx.spawn(async move |this, cx| {
            let (selection, result) = cx
                .background_spawn(async move {
                    let result = source.recognize(&selection, cancel);
                    (selection, result)
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                let stage = &mut s.scans.0[i];
                let Stage::Running { id, stop, .. } = stage else {
                    return;
                };
                if *id != selection.id {
                    return;
                }
                *stage = if *stop.borrow() {
                    Stage::Idle
                } else {
                    match result {
                        Ok(pages) => Stage::Recognized(selection, pages),
                        Err(e) => Stage::Failed(e),
                    }
                };
                cx.notify();
            });
        });
        self.scans.0[i] = Stage::Running {
            id,
            stop,
            _task: task,
        };
        self.error = None;
        cx.notify();
    }

    fn save_scan(&mut self, cx: &mut Context<Self>) {
        if let Stage::Review(selection, inputs) = &self.scans.0[slot(self.prefs.lang)] {
            let pages = inputs
                .iter()
                .map(|f| f.read(cx).value().to_string())
                .collect();
            self.save(Write::Scan(selection.clone(), pages), cx);
        }
    }

    pub(super) fn scan_editor(&self, cx: &Context<Self>) -> Div {
        let busy = self.busy();
        let button =
            |id: &'static str, label: &'static str| Button::new(id).label(label).disabled(busy);
        let discard = button("discard-scan", "放弃本次识别")
            .outline()
            .on_click(cx.listener(|s, _, _, cx| {
                if !s.busy() {
                    s.scans.clear(s.prefs.lang);
                    s.error = None;
                    cx.notify();
                }
            }));
        let muted = |text: &'static str| div().text_sm().text_color(self.ink().muted).child(text);
        let body = v_flex().w_full().min_w_0().gap_3().flex_shrink_0();
        let stage = &self.scans.0[slot(self.prefs.lang)];
        let help =
            "请选择不超过 32 MiB 的 PDF。每次识别连续 1 至 4 个物理页。选择文件不会发送内容。";
        let page_hint = "从 1 开始计数，填写 PDF 实际页码（含首尾）。单页请填写两个相同的页码。";
        let consent = "将把所选页的完整图像（包括批注和个人信息）发送给 Codex 默认模型。可能消耗模型额度，请确认有权发送。";
        let review_hint = "核对并修正每一页。草稿仅在本次运行中保留，保存后按正文语种入库。";
        match stage {
            Stage::Idle | Stage::Failed(_) => body
                .when_some(
                    if let Stage::Failed(e) = stage {
                        Some(e.clone())
                    } else {
                        None
                    },
                    |c, e| c.child(e),
                )
                .child("扫描件与图文混排 PDF")
                .child(muted(help))
                .child(
                    h_flex().child(
                        button("choose-scan", "选择 PDF")
                            .primary()
                            .on_click(cx.listener(|s, _, _, cx| s.choose_scan(cx))),
                    ),
                ),
            Stage::Range(source, fields) => body
                .child(source.filename.clone())
                .child(muted(page_hint))
                .child(
                    h_flex()
                        .gap_2()
                        .children(fields.iter().zip(["首页", "末页"]).map(|(f, n)| {
                            v_flex()
                                .w(px(128.))
                                .gap_1()
                                .child(n)
                                .child(Input::new(f).aria_label(n).disabled(busy))
                        })),
                )
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            button("check-scan", "核对范围")
                                .primary()
                                .on_click(cx.listener(|s, _, _, cx| s.check_pages(cx))),
                        )
                        .child(discard),
                ),
            Stage::Consent(_, sel, _) => {
                let id = sel.id.clone();
                body.child(format!(
                    "{}  ·  第 {} 至 {} 页",
                    sel.filename, sel.first, sel.last
                ))
                .child(consent)
                .child(
                    h_flex()
                        .gap_2()
                        .flex_wrap()
                        .child(
                            button("send-scan", "发送所选页")
                                .primary()
                                .on_click(cx.listener(move |s, _, _, cx| s.start_scan(&id, cx))),
                        )
                        .child(
                            button("edit-range", "修改页码")
                                .outline()
                                .on_click(cx.listener(|s, _, _, cx| {
                                    let stage = &mut s.scans.0[slot(s.prefs.lang)];
                                    if matches!(stage, Stage::Consent(..))
                                        && let Stage::Consent(source, _, inputs) =
                                            std::mem::take(stage)
                                    {
                                        *stage = Stage::Range(source, inputs);
                                        cx.notify();
                                    }
                                })),
                        )
                        .child(discard),
                )
            }
            Stage::Running { stop, .. } => {
                let halt = stop.clone();
                let stopping = *stop.borrow();
                body.child(if stopping {
                    "正在停止识别并清理…"
                } else {
                    "正在处理所选页面，可切换到其他页面继续学习。"
                })
                .child(
                    h_flex().child(
                        button("stop-scan", "停止识别")
                            .outline()
                            .disabled(stopping)
                            .on_click(cx.listener(move |_, _, _, cx| {
                                halt.send_replace(true);
                                cx.notify();
                            })),
                    ),
                )
            }
            Stage::Review(sel, pages) => body
                .child(sel.filename.clone())
                .child(muted(review_hint))
                .children(pages.iter().enumerate().map(|(i, f)| {
                    let label = format!("第 {} 页", sel.first + i as u32);
                    v_flex().gap_1().child(label.clone()).child(
                        Textarea::new(f)
                            .aria_label(label)
                            .h(px(168.))
                            .disabled(busy),
                    )
                }))
                .child(
                    h_flex()
                        .gap_2()
                        .child(
                            button("save-scan", "确认保存教材")
                                .primary()
                                .on_click(cx.listener(|s, _, _, cx| s.save_scan(cx))),
                        )
                        .child(discard),
                ),
            Stage::Picked(_) | Stage::Recognized(..) => body,
        }
    }
}
