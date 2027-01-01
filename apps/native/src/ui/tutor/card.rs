//! Review a reply locally before explicitly adding it. The chat draft and
//! workspace stay mounted independently of this editor.
use super::*;
use gpui_kit::component::{ActiveTheme, input::Textarea, scroll::ScrollableElement as _};

pub(super) struct Editor {
    turn: Uuid,
    id: String,
    front: Entity<TextareaState>,
    back: Entity<TextareaState>,
    saving: bool,
    error: Option<String>,
    scroll: ScrollHandle,
}

pub(super) struct Save(Uuid);
impl EventEmitter<Save> for Pane {}

impl Pane {
    pub(super) fn answer_card(&self, i: usize, id: Uuid, cx: &Context<Self>) -> Button {
        let saved = self.cards_added.contains(&id);
        Button::new(("answer-card", i))
            .ghost()
            .small()
            .label(if saved {
                "已制卡"
            } else if self.lessons.active == Some(id) {
                "编辑复习卡"
            } else {
                "制卡"
            })
            .tooltip(if self.lessons.active == Some(id) {
                "将错题汇成一张卡，全对时汇总全部题目，编辑后保存"
            } else {
                "把提问和回答放入卡片，编辑后手动保存"
            })
            .disabled(saved || self.task.is_some() || self.running())
            .on_click(cx.listener(move |p, _, w, cx| {
                if !p.visible
                    || p.running()
                    || p.task.is_some()
                    || p.card.is_some()
                    || p.cards_added.contains(&id)
                {
                    return;
                }
                let Some(turn) = p
                    .state
                    .turns
                    .get(i)
                    .filter(|t| t.id == id && !t.cancelled && !t.answer.trim().is_empty())
                else {
                    return;
                };
                let (question, answer) = if Mode::goal(p.lang, &turn.question).is_some() {
                    let Some(pair) = p.lessons.card(id) else {
                        return;
                    };
                    pair
                } else {
                    (turn.question.clone(), turn.answer.clone())
                };
                let front = cx.new(|cx| TextareaState::new(w, cx).rows(3).default_value(question));
                let back = cx.new(|cx| TextareaState::new(w, cx).rows(6).default_value(answer));
                front.update(cx, |f, cx| f.focus(w, cx));
                p.card = Some(Editor {
                    turn: id,
                    id: workspace::new_id(),
                    front,
                    back,
                    saving: false,
                    error: None,
                    scroll: ScrollHandle::new(),
                });
                p.draft_error = None;
                cx.notify();
            }))
    }

    pub(super) fn card_editor(&self, card: &Editor, cx: &Context<Self>) -> Div {
        let colors = cx.theme().colors;
        let turn = card.turn;
        let lang = match self.lang {
            Language::En => "英语",
            Language::Ja => "日语",
            Language::Ko => "韩语",
        };
        v_flex()
            .flex_1()
            .min_h_0()
            .gap_3()
            .child(
                div()
                    .text_lg()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(format!("{lang} · 制作复习卡")),
            )
            .child(
                v_flex()
                    .id("answer-card-editor")
                    .flex_1()
                    .min_h_0()
                    .gap_2()
                    .overflow_y_scroll()
                    .track_scroll(&card.scroll)
                    .vertical_scrollbar(&card.scroll)
                    .pr_2()
                    .child(
                        div()
                            .text_xs()
                            .text_color(colors.muted_foreground)
                            .child("内容来自本轮对话，请核对后再保存到本机。"),
                    )
                    .child("正面 · 提问")
                    .child(
                        Textarea::new(&card.front)
                            .aria_label("卡片正面")
                            .disabled(card.saving),
                    )
                    .child("背面 · 回答")
                    .child(
                        Textarea::new(&card.back)
                            .aria_label("卡片背面")
                            .disabled(card.saving),
                    ),
            )
            .when_some(card.error.clone(), |v, e| {
                v.child(div().text_color(colors.danger).child(e))
            })
            .child(
                h_flex()
                    .gap_2()
                    .justify_end()
                    .child(
                        Button::new("cancel-answer-card")
                            .ghost()
                            .label("取消")
                            .disabled(card.saving)
                            .on_click(cx.listener(|p, _, _, cx| {
                                if p.card.as_ref().is_some_and(|c| !c.saving) {
                                    p.card = None;
                                    p.draft_error = None;
                                    cx.notify();
                                }
                            })),
                    )
                    .child(
                        Button::new("save-answer-card")
                            .primary()
                            .disabled(card.saving)
                            .label(if card.saving {
                                "保存中…"
                            } else {
                                "加入复习"
                            })
                            .on_click(cx.listener(move |_, _, _, cx| cx.emit(Save(turn)))),
                    ),
            )
    }

    fn card_write(&mut self, turn: Uuid, cx: &mut Context<Self>) -> Option<Write> {
        if !self.visible
            || self.task.is_some()
            || self.running()
            || self.cards_added.contains(&turn)
        {
            return None;
        }
        let card = self.card.as_mut().filter(|c| c.turn == turn && !c.saving)?;
        if !self
            .state
            .turns
            .iter()
            .any(|t| t.id == turn && !t.cancelled && !t.answer.trim().is_empty())
        {
            card.error = Some("原回答已不可用，请取消后重新选择。".into());
            cx.notify();
            return None;
        }
        let front = card.front.read(cx);
        let back = card.back.read(cx);
        if front.is_composing() || back.is_composing() {
            card.error = Some("请先完成输入法选词。".into());
            cx.notify();
            return None;
        }
        let (front, back) = (front.value(), back.value());
        if front.trim().is_empty() || back.trim().is_empty() {
            card.error = Some("请补全卡片正面和背面。".into());
            cx.notify();
            return None;
        }
        card.error = None;
        card.saving = true;
        cx.notify();
        Some(Write::AddCard(
            card.id.clone(),
            front.to_string(),
            back.to_string(),
        ))
    }
}

impl StudyApp {
    // Share the workspace's exclusive write slot and shutdown guard. Reload
    // queue totals after commit without replacing a revealed card or an exercise.
    pub(super) fn save_answer_card(
        &mut self,
        pane: Entity<Pane>,
        event: &Save,
        cx: &mut Context<Self>,
    ) {
        let lang = self.prefs.lang;
        if self.tutors.selected().as_ref() != Some(&pane) || pane.read(cx).lang != lang {
            return;
        }
        if self.busy() {
            pane.update(cx, |p, cx| {
                if let Some(c) = p.card.as_mut().filter(|c| !c.saving) {
                    c.error = Some("学习库忙，请稍后重试。".into());
                    cx.notify();
                }
            });
            return;
        }
        let turn = event.0;
        let Some(write) = pane.update(cx, |p, cx| p.card_write(turn, cx)) else {
            return;
        };
        let path = self.dir.join("lexdistill.db");
        let review = matches!(self.content(), Some(Content::Review(_)));
        let pending = cx.spawn(async move |this, cx| {
            let result = cx
                .background_spawn(async move {
                    write
                        .commit(&path, lang)
                        .map(|_| review.then(|| crate::study::queue(&path, lang)))
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                s.request = None;
                pane.update(cx, |p, cx| {
                    if let Err(e) = &result {
                        if let Some(c) = &mut p.card {
                            c.saving = false;
                            c.error = Some(e.clone());
                        }
                    } else {
                        p.cards_added.insert(turn);
                        p.card = None;
                        p.draft_error = None;
                    }
                    cx.notify();
                });
                match result {
                    Ok(Some(Ok(fresh))) => {
                        if let Some(Loaded {
                            content: Content::Review(q),
                            ..
                        }) = &mut s.loaded
                        {
                            if q.current.is_none() {
                                *q = fresh;
                                s.wake = None;
                            } else {
                                q.due = fresh.due;
                                q.total = fresh.total;
                            }
                        }
                    }
                    Ok(Some(Err(_))) => {
                        s.notice = Some("已制卡，复习数量读取失败，请刷新。".into())
                    }
                    _ => {}
                }
                cx.notify();
            });
        });
        self.request = Some(super::super::Request {
            _pending: pending,
            writing: true,
        });
        cx.notify();
    }
}
