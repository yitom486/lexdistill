use super::*;
use crate::study::Queue;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, kbd::Kbd},
};

impl StudyApp {
    fn flip(&mut self, cx: &mut Context<Self>) {
        if !self.busy() && matches!(self.content(),Some(Content::Review(q)) if q.current.is_some())
        {
            self.flipped = !self.flipped;
            cx.notify();
        }
    }

    fn review_blocked(&self) -> bool {
        self.schedules[slot(self.prefs.lang)]
            .as_ref()
            .is_some_and(|run| run.review_blocked())
    }
    fn grade(&mut self, rating: Rating, cx: &mut Context<Self>) {
        if self.review_blocked() {
            return;
        }
        if self.busy() || !self.flipped || self.error.is_some() {
            return;
        }
        let Some(Content::Review(q)) = self.content() else {
            return;
        };
        let Some(card) = &q.current else {
            return;
        };
        match card.rating_for(self.prefs.lang, rating) {
            Ok(review) => self.save(Write::Grade(review), cx),
            Err(e) => {
                self.error = Some(e);
                cx.notify();
            }
        }
    }

    pub(super) fn keys(&mut self, event: &KeyDownEvent, w: &mut Window, cx: &mut Context<Self>) {
        if self.word_detail.is_some()
            && self.focus.is_focused(w)
            && !event.is_held
            && !event.keystroke.modifiers.modified()
        {
            let delta = match event.keystroke.key.as_str() {
                "escape" => 0,
                "left" => -1,
                "right" => 1,
                _ => return,
            };
            self.word_step(delta, w, cx);
            cx.stop_propagation();
            return;
        }
        if self.speech.editing()
            || self.tutors.open()
            || self.busy()
            || self.route != Route::Main(Panel::Review)
            || event.is_held
            || event.keystroke.modifiers.modified()
        {
            return;
        }
        match event.keystroke.key.as_str() {
            "space" => self.flip(cx),
            "1" => self.grade(Rating::Again, cx),
            "2" => self.grade(Rating::Hard, cx),
            "3" => self.grade(Rating::Good, cx),
            "4" => self.grade(Rating::Easy, cx),
            _ => return,
        }
        cx.stop_propagation();
    }

    pub(super) fn review(&self, queue: &Queue, cx: &Context<Self>, compact: bool) -> Div {
        let ink = self.ink();
        if let Some(editor) = self.voice_form(cx) {
            return editor;
        }
        let add = Button::new("add")
            .small()
            .ghost()
            .icon(Symbol::Plus)
            .label("添加卡片")
            .disabled(self.busy())
            .on_click(cx.listener(|s, _, _, cx| s.open(Route::NewCard, cx)));
        let panel = v_flex()
            .w_full()
            .flex_shrink_0()
            .rounded(px(18.))
            .shadow_sm()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .p(px(if compact { 16. } else { 24. }))
            .gap(px(if compact { 7. } else { 16. }));
        let Some(card) = &queue.current else {
            let next = queue
                .next
                .and_then(chrono::DateTime::from_timestamp_millis)
                .map(|t| format!("下次复习   {} UTC", t.format("%m-%d  %H:%M")))
                .unwrap_or_else(|| "可以添加新卡片，或从单词表收藏词语。".into());
            return panel
                .items_center()
                .justify_center()
                .min_h(px(330.))
                .child(
                    Icon::new(Symbol::CircleCheck)
                        .large()
                        .text_color(ink.active),
                )
                .child(div().text_xl().child(if queue.total == 0 {
                    "当前语种还没有卡片"
                } else {
                    "已完成本轮复习"
                }))
                .child(div().text_sm().text_color(ink.muted).child(next))
                .child(h_flex().gap_2().child(add).child(self.voice_settings(cx)))
                .child(
                    Button::new("words")
                        .primary()
                        .label("浏览单词表")
                        .on_click(cx.listener(|s, _, _, cx| s.open(Route::Main(Panel::Words), cx))),
                );
        };
        let lang = self.prefs.lang;
        let card_id = card.id.clone();
        let ask = Button::new("ask-card")
            .small()
            .ghost()
            .icon(Symbol::Sparkles)
            .when(!compact, |b| b.label("问导师"))
            .accessibility_label("向导师询问卡片正面")
            .tooltip("仅引用卡片正面，不翻面、不评分")
            .disabled(self.busy())
            .on_click(cx.listener(move |s, _, w, cx| {
                if let Some(Content::Review(queue)) = s.content()
                    && let Some(card) = queue.current.as_ref().filter(|c| c.id == card_id)
                {
                    let word = card.front.clone();
                    s.stage_tutor(lang, tutor::Draft::Word(&word), w, cx);
                }
            }));
        let top = h_flex()
            .w_full()
            .gap_3()
            .text_sm()
            .text_color(ink.muted)
            .child(
                h_flex()
                    .rounded_lg()
                    .bg(ink.subtle)
                    .text_color(ink.active)
                    .gap_2()
                    .px_3()
                    .py_1()
                    .child(Icon::new(Symbol::Layers).small())
                    .child(if card.fsrs.reps == 0 {
                        "新卡片".into()
                    } else {
                        format!("复习过 {} 次", card.fsrs.reps)
                    }),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .when_some(card.part_of_speech.clone(), |t, v| t.child(v)),
            )
            .child(ask)
            .child(self.voice_actions(cx))
            .child(add);
        let size = match card.front.chars().count() {
            0..=12 if !compact && !self.flipped => 54.,
            0..=15 => 40.,
            16..=22 => 32.,
            _ => 24.,
        };
        let height = match (compact, self.flipped) {
            (true, true) => 80.,
            (true, false) => 154.,
            (false, true) => 128.,
            (false, false) => 250.,
        };
        let face = v_flex()
            .w_full()
            .flex_shrink_0()
            .gap(px(if compact { 4. } else { 12. }))
            .min_h(px(height))
            .justify_center()
            .items_center()
            .child(
                div()
                    .w_full()
                    .text_center()
                    .text_size(px(size))
                    .line_height(px(size * 1.25))
                    .font_weight(FontWeight::BOLD)
                    .child(card.front.clone()),
            )
            .when_some(card.phonetic.clone(), |d, text| {
                d.child(div().text_size(px(20.)).text_color(ink.active).child(text))
            });
        let answer = || {
            v_flex()
                .gap(px(if compact { 6. } else { 12. }))
                .border_t_1()
                .border_color(ink.line)
                .py(px(if compact { 6. } else { 20. }))
                .child(
                    div()
                        .text_center()
                        .text_xl()
                        .font_weight(FontWeight::MEDIUM)
                        .child(card.back.clone()),
                )
                .children(card.examples.iter().map(|e| {
                    v_flex()
                        .gap_1()
                        .child(e.text.clone())
                        .when_some(e.translation.clone(), |d, t| {
                            d.child(div().text_sm().text_color(ink.muted).child(t))
                        })
                }))
        };
        let flip = Button::new("flip")
            .label(if self.flipped {
                "查看正面"
            } else {
                "查看释义"
            })
            .disabled(self.busy())
            .on_click(cx.listener(|s, _, _, cx| s.flip(cx)));
        let actions = if self.flipped {
            v_flex()
                .gap(px(if compact { 6. } else { 12. }))
                .child(
                    h_flex().gap_2().children(
                        [
                            (Rating::Again, "1   重来"),
                            (Rating::Hard, "2   困难"),
                            (Rating::Good, "3   良好"),
                            (Rating::Easy, "4   简单"),
                        ]
                        .into_iter()
                        .enumerate()
                        .map(|(i, (rating, label))| {
                            Button::new(("grade", i))
                                .flex_1()
                                .label(label)
                                .h(px(40.))
                                .when_else(rating == Rating::Good, |b| b.primary(), |b| b.outline())
                                .disabled(
                                    self.busy() || self.error.is_some() || self.review_blocked(),
                                )
                                .on_click(cx.listener(move |s, _, _, cx| s.grade(rating, cx)))
                        }),
                    ),
                )
                .child(flip.ghost())
        } else {
            v_flex()
                .items_center()
                .gap_4()
                .child(flip.primary().icon(Symbol::BookOpen).w(px(204.)).h(px(44.)))
                .when(!self.tutors.open(), |col| {
                    col.child(
                        h_flex()
                            .gap_2()
                            .text_xs()
                            .text_color(ink.muted)
                            .child(Icon::new(Symbol::Keyboard).small())
                            .child(Kbd::label("Space").outline())
                            .child("翻面")
                            .child(div().w(px(4.)))
                            .child(Kbd::label("1 – 4").outline())
                            .child("评分"),
                    )
                })
        };
        panel
            .child(top)
            .children(self.voice_message())
            .child(face)
            .when(self.flipped, |d| d.child(answer()))
            .child(actions)
    }
}
