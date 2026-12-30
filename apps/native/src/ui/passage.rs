use super::*;
use crate::reading::Passage;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, progress::Progress as Bar},
};

impl StudyApp {
    pub(super) fn passage(&self, p: &Passage, cx: &Context<Self>) -> Div {
        let ink = self.ink();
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
                    .child(div().h(px(1.)).bg(ink.line))
                    .child(
                        div()
                            .text_size(px(if self.reading_focus { 19. } else { 16. }))
                            .line_height(px(if self.reading_focus { 35. } else { 28. }))
                            .child(p.body.clone()),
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
            let mut block = section().child(div().font_weight(FontWeight::MEDIUM).child(format!(
                "{}.  {}",
                i + 1,
                q.prompt
            )));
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
