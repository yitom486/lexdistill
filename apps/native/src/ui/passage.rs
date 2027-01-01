use super::*;
use crate::reading::Passage;
use gpui_kit::{
    assets::IconName as Symbol,
    base::{ElementExt, SelectableText, TextSelection, TextSelectionEvent, TextSelectionHandle},
    component::{Icon, progress::Progress as Bar},
};

// During pointer release GPUI can briefly return a participant's fallback
// before the last highlighted range has been painted. Never use the body as
// that fallback. The button keeps the selection until the click is handled.
pub(super) struct Selection {
    handle: TextSelectionHandle,
    _watch: Subscription,
}
impl Selection {
    pub(super) fn new(cx: &mut Context<StudyApp>) -> Self {
        let handle = TextSelectionHandle::new("", cx);
        let view = cx.weak_entity();
        let watch = handle.subscribe(
            move |event, cx| {
                if matches!(event, TextSelectionEvent::SelectionChanged(_)) {
                    let _ = view.update(cx, |_, cx| cx.notify());
                }
            },
            cx,
        );
        Self {
            handle,
            _watch: watch,
        }
    }
    pub(super) fn active(&self, cx: &App) -> bool {
        self.handle
            .snapshot(cx)
            .is_some_and(|range| !range.is_selecting() && range.anchor() != range.cursor())
    }
}

impl StudyApp {
    pub(super) fn passage(&self, p: &Passage, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let lang = self.prefs.lang;
        let Some(selection) = self.passage_selection.as_ref() else {
            return div().child("请重新加载阅读正文。");
        };
        let active = selection.active(cx);
        let passage_id = p.id.clone();
        let quote = Button::new("ask-selection")
            .small()
            .outline()
            .icon(Symbol::Sparkles)
            .label("问选段")
            .tooltip("先拖选正文，再将选段放入导师草稿")
            .disabled(self.busy() || !active)
            .on_click(cx.listener(move |s, _, w, cx| {
                if !s
                    .passage_selection
                    .as_ref()
                    .is_some_and(|selection| selection.active(cx))
                {
                    return;
                }
                let selected = TextSelection::selected_text(w, cx);
                let part = selected.trim();
                if let Some(Content::Passage(p)) = s.content()
                    && p.id == passage_id
                    && !part.is_empty()
                    && p.body.contains(part)
                {
                    s.stage_tutor(lang, tutor::Draft::Excerpt(part), w, cx);
                }
            }));
        let passage_id = p.id.clone();
        let whole = Button::new("ask-passage")
            .small()
            .ghost()
            .label("问全文")
            .tooltip("仅把文章正文放入草稿，不含题目和答案")
            .disabled(self.busy())
            .on_click(cx.listener(move |s, _, w, cx| {
                if let Some(Content::Passage(p)) = s.content()
                    && p.id == passage_id
                {
                    let body = p.body.clone();
                    s.stage_tutor(lang, tutor::Draft::Passage(&body), w, cx);
                }
            }));
        let result = p.last_attempt.as_ref().filter(|_| self.show_results);
        let section = || {
            v_flex()
                .w_full()
                .min_w_0()
                .p_5()
                .gap_3()
                .rounded(px(16.))
                .bg(ink.panel)
                .flex_shrink_0()
                .border_1()
                .border_color(ink.line)
        };
        let answered = self.answers.iter().filter(|a| !a.is_empty()).count();
        let total = p.questions.len();
        let mut body = v_flex()
            .w_full()
            .min_w_0()
            .gap_4()
            .when(result.is_none(), |v| {
                v.child(
                    h_flex()
                        .gap_4()
                        .text_sm()
                        .text_color(ink.active)
                        .child(Icon::new(Symbol::ListChecks).small())
                        .child(format!("已答 {answered} / {total}"))
                        .child(
                            div().flex_1().child(
                                Bar::new("reading-progress")
                                    .small()
                                    .color(ink.active)
                                    .accessibility_label("本篇答题进度")
                                    .value(100. * answered as f32 / total.max(1) as f32),
                            ),
                        ),
                )
            })
            .child(
                section()
                    .child(
                        div()
                            .text_xl()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(p.title.clone()),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(ink.muted)
                            .child(p.source_label.clone()),
                    )
                    .child(
                        h_flex()
                            .gap_2()
                            .child(
                                div()
                                    .relative()
                                    .child(quote)
                                    .keep_text_selection("quote-control"),
                            )
                            .child(whole)
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .text_xs()
                                    .text_color(ink.muted)
                                    .child(if active {
                                        "已选中 · 点击问选段填入草稿"
                                    } else {
                                        "拖选正文后可提问"
                                    }),
                            ),
                    )
                    .child(div().h(px(1.)).bg(ink.line))
                    .child(
                        div()
                            .text_size(px(if self.reading_focus { 19. } else { 16. }))
                            .line_height(px(if self.reading_focus { 35. } else { 28. }))
                            .id("reading-body")
                            .child(SelectableText::with_handle(
                                SharedString::from(format!("reading-text-{}", p.id)),
                                selection.handle.clone(),
                                p.body.clone(),
                            ))
                            .test_support()
                            .contain_text_selection("passage-selection"),
                    ),
            );
        if let Some(last) = p.last_attempt.as_ref() {
            body = body.child(
                h_flex()
                    .gap_3()
                    .text_sm()
                    .text_color(ink.active)
                    .child(format!(
                        "第 {} 轮   ·   答对 {} / {} 题",
                        last.round,
                        last.score,
                        p.questions.len()
                    ))
                    .child(
                        Button::new("last-result")
                            .outline()
                            .small()
                            .label(if self.show_results {
                                "继续作答"
                            } else {
                                "查看上轮解析"
                            })
                            .disabled(self.busy())
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.show_results = !s.show_results;
                                cx.notify();
                            })),
                    ),
            );
        }
        for (i, q) in p.questions.iter().enumerate() {
            let answer = result.map_or_else(|| self.answers.get(i), |a| a.answers.get(i));
            let passage_id = p.id.clone();
            let mut block = section().child(
                h_flex()
                    .items_start()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .font_weight(FontWeight::MEDIUM)
                            .child(format!("{}.  {}", i + 1, q.prompt)),
                    )
                    .child(
                        Button::new(("ask-question", i))
                            .ghost()
                            .small()
                            .icon(Symbol::Sparkles)
                            .label("问思路")
                            .tooltip("仅引用题干，不含选项、作答或答案")
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, w, cx| {
                                if let Some(Content::Passage(p)) = s.content()
                                    && p.id == passage_id
                                    && let Some(q) = p.questions.get(i)
                                {
                                    let prompt = q.prompt.clone();
                                    s.stage_tutor(lang, tutor::Draft::Question(&prompt), w, cx);
                                }
                            })),
                    ),
            );
            for (j, opt) in q.options.iter().enumerate() {
                let selected = answer == Some(&opt.key);
                let key = opt.key.clone();
                // Label the control with the full choice. Long option text wraps separately.
                let button = Button::new(SharedString::from(format!("choice-{i}-{j}")))
                    .w(px(44.))
                    .label(key.clone())
                    .accessibility_label(format!("{}  {}", opt.key, opt.text))
                    .when_else(selected, |b| b.primary(), |b| b.outline())
                    .disabled(self.busy() || result.is_some())
                    .on_click(cx.listener(move |s, _, _, cx| {
                        if !s.busy()
                            && !s.show_results
                            && let Some(answer) = s.answers.get_mut(i)
                        {
                            answer.clone_from(&key);
                            cx.notify();
                        }
                    }));
                block = block.child(
                    h_flex()
                        .gap_3()
                        .rounded_lg()
                        .p_2()
                        .when(selected, |r| r.bg(ink.subtle))
                        .child(button)
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .text_sm()
                                .when(selected, |d| d.text_color(ink.active))
                                .child(opt.text.clone()),
                        ),
                );
            }
            if result.is_some() {
                block = block.child(div().text_sm().p_3().rounded_lg().bg(ink.subtle).child(
                    format!("正确答案  {}   ·   {}", q.correct_answer, q.explanation),
                ));
            }
            body = body.child(block);
        }
        if result.is_none() {
            body = body.child(
                Button::new("submit-reading")
                    .primary()
                    .label("提交本轮答案")
                    .disabled(self.busy() || self.answers.iter().any(String::is_empty))
                    .on_click(cx.listener(|s, _, _, cx| {
                        let Some(Content::Passage(p)) = s.content() else {
                            return;
                        };
                        match p.submission(&s.answers) {
                            Ok(sub) => s.save(Write::Reading(sub), cx),
                            Err(e) => {
                                s.error = Some(e);
                                cx.notify();
                            }
                        }
                    })),
            );
        }
        body
    }
}
