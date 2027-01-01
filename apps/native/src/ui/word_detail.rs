//! Word inspection stays on the current page. Opening a card does not record
//! a search, collect it, advance a lesson or send anything to the tutor.
use super::*;
use crate::workspace::{List, Row, RowData};
use gpui_kit::{assets::IconName as Symbol, component::clipboard::Clipboard};
use std::rc::Rc;

mod dictionary;

enum Related {
    Results,
    Loading { _read: Task<()> },
    Lookup(Box<List>),
    Failed(String),
}

pub(super) struct Detail {
    page: Rc<[usize]>,
    cursor: usize,
    list_scroll: ScrollHandle,
    related: Related,
}

impl StudyApp {
    pub(super) fn word_row(&self, index: usize) -> Option<&Row> {
        let Content::List(list) = self.content()? else {
            return None;
        };
        list.rows
            .get(index)
            .filter(|row| matches!(row.data, RowData::Word { .. }))
    }

    pub(super) fn spoken_word(&self) -> Option<&str> {
        let d = self.word_detail.as_ref()?;
        let row = self.word_row(d.page[d.cursor])?;
        if self.prefs.lang == Language::Ja
            && let RowData::Word {
                reading: Some(kana),
                ..
            } = &row.data
            && !kana.is_empty()
            && kana
                .chars()
                .all(|c| matches!(c,'ぁ'..='ゖ'|'ァ'..='ヺ'|'ー'))
        {
            return Some(kana);
        }
        Some(&row.title)
    }

    pub(super) fn selected_word(&self) -> Option<&str> {
        let d = self.word_detail.as_ref()?;
        self.word_row(d.page[d.cursor])
            .map(|row| row.title.as_str())
    }

    pub(super) fn inspect_word(
        &mut self,
        page: Rc<[usize]>,
        cursor: usize,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.open_detail(page, cursor, cx);
        w.focus(&self.focus, cx);
    }

    fn open_detail(&mut self, page: Rc<[usize]>, cursor: usize, cx: &mut Context<Self>) {
        if self.busy() || self.speech.editing() {
            return;
        }
        let Some(&index) = page.get(cursor) else {
            return;
        };
        let Some(row) = self.word_row(index) else {
            return;
        };
        let term = row.title.clone();
        let lang = self.prefs.lang;
        let path = self.dir.join("lexdistill.db");
        let related = if matches!(&self.route, Route::Search(q) if q.trim()==term) {
            Related::Results
        } else {
            let read = cx.spawn(async move |this, cx| {
                let result = cx
                    .background_spawn(async move { crate::words::lookup(&path, lang, &term) })
                    .await;
                let _ = this.update(cx, |s, cx| {
                    if s.prefs.lang == lang
                        && let Some(d) = s.word_detail.as_mut()
                        && d.page[d.cursor] == index
                    {
                        d.related = match result {
                            Ok(list) => Related::Lookup(Box::new(list)),
                            Err(e) => Related::Failed(e),
                        };
                        cx.notify();
                    }
                });
            });
            Related::Loading { _read: read }
        };
        self.leave_word();
        self.word_detail = Some(Detail {
            page,
            cursor,
            list_scroll: std::mem::take(&mut self.scroll),
            related,
        });
        cx.notify();
    }

    pub(super) fn word_position(&self) -> Option<(String, f32)> {
        let d = self.word_detail.as_ref()?;
        let RowData::Word { id, .. } = &self.word_row(d.page[d.cursor])?.data else {
            return None;
        };
        Some((id.clone(), d.list_scroll.offset().y.into()))
    }

    pub(super) fn reopen_word(&mut self, id: &str, cx: &mut Context<Self>) -> bool {
        let Some(Content::List(list)) = self.content() else {
            return false;
        };
        let (_, _, rows) = self.page_rows(list);
        let page: Rc<[usize]> = rows.map(|(i, _)| i).collect();
        let Some(cursor) = page.iter().position(
            |&i| matches!(&list.rows[i].data,RowData::Word{id:current,..} if current==id),
        ) else {
            return false;
        };
        self.open_detail(page, cursor, cx);
        self.word_detail.is_some()
    }

    pub(super) fn leave_word(&mut self) {
        if let Some(detail) = self.word_detail.take() {
            self.scroll = detail.list_scroll;
            self.speech.leave();
        }
    }

    pub(super) fn word_step(&mut self, delta: isize, w: &mut Window, cx: &mut Context<Self>) {
        let Some(d) = &self.word_detail else {
            return;
        };
        if self.busy() || self.speech.editing() {
            return;
        }
        if delta == 0 {
            self.leave_word();
            w.focus(&self.focus, cx);
            cx.notify();
        } else if let Some(cursor) = d.cursor.checked_add_signed(delta) {
            self.inspect_word(d.page.clone(), cursor, w, cx);
        }
    }

    pub(super) fn word_header(&self, cx: &Context<Self>) -> Option<Div> {
        let d = self.word_detail.as_ref()?;
        let button = |id: &'static str, label: &'static str, delta, disabled| {
            Button::new(id)
                .outline()
                .small()
                .label(label)
                .disabled(self.busy() || self.speech.editing() || disabled)
                .on_click(cx.listener(move |s, _, w, cx| s.word_step(delta, w, cx)))
        };
        Some(
            h_flex()
                .gap_2()
                .flex_wrap()
                .child(
                    button("word-back", "返回列表", 0, false)
                        .icon(Symbol::ArrowLeft)
                        .tooltip("Esc 返回列表"),
                )
                .child(div().flex_1())
                .child(div().text_xs().text_color(self.ink().muted).child(format!(
                    "本页  {} / {}",
                    d.cursor + 1,
                    d.page.len()
                )))
                .child(button("word-prev", "上一个", -1, d.cursor == 0).tooltip("← 上一个词"))
                .child(
                    button("word-next", "下一个", 1, d.cursor + 1 == d.page.len())
                        .tooltip("→ 下一个词"),
                ),
        )
    }

    pub(super) fn word_page(&self, cx: &Context<Self>) -> Option<Div> {
        let d = self.word_detail.as_ref()?;
        let i = d.page[d.cursor];
        let row = self.word_row(i)?;
        let RowData::Word {
            reading,
            collected,
            info,
            id,
        } = &row.data
        else {
            return None;
        };
        if let Some(form) = self.voice_form(cx) {
            return Some(form);
        }
        let ink = self.ink();
        let term = row.title.clone();
        let lang = self.prefs.lang;
        let actions = h_flex()
            .gap_2()
            .flex_wrap()
            .child(self.voice_actions(cx))
            .child(
                Clipboard::new("copy-headword")
                    .small()
                    .value(term.clone())
                    .tooltip("复制单词")
                    .accessibility_label("复制单词"),
            )
            .child(div().flex_1())
            .child(self.ask_word_button(i, row, cx))
            .child(
                Button::new("word-sentence")
                    .small()
                    .outline()
                    .icon(Symbol::SquarePen)
                    .label("练造句")
                    .disabled(self.busy())
                    .tooltip("将造句练习填入导师草稿")
                    .on_click(cx.listener(move |s, _, w, cx| {
                        if s.selected_word() == Some(term.as_str()) {
                            s.stage_tutor(lang, tutor::Draft::Sentence(&term), w, cx);
                        }
                    })),
            );
        let card = v_flex()
            .gap_3()
            .rounded_xl()
            .p_5()
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .child(
                h_flex()
                    .gap_3()
                    .items_start()
                    .child(
                        v_flex()
                            .gap_1()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .text_3xl()
                                    .font_weight(FontWeight::BOLD)
                                    .child(row.title.clone()),
                            )
                            .when_some(reading.clone(), |v, r| {
                                v.child(div().text_lg().text_color(ink.active).child(r))
                            }),
                    )
                    .when_else(
                        *collected,
                        |r| r.child(div().text_sm().text_color(ink.active).child("已加入复习")),
                        |r| r.child(self.entry_actions(i, row, d.page.len(), cx)),
                    ),
            )
            .when(!info.is_empty(), |v| {
                v.child(div().text_sm().text_color(ink.active).child(info.clone()))
            })
            .child(
                div()
                    .text_lg()
                    .line_height(px(27.))
                    .child(row.detail.clone()),
            )
            .when(!row.note.is_empty(), |v| {
                v.child(
                    div()
                        .text_xs()
                        .text_color(ink.muted)
                        .child(row.note.clone()),
                )
            })
            .when_some(crate::dictionary::article(id, &row.title), |v, url| {
                v.child(
                    h_flex().child(
                        Button::new("dictionary-article")
                            .small()
                            .ghost()
                            .label("查看维基词典原文")
                            .on_click(move |_, _, cx| cx.open_url(url.as_str())),
                    ),
                )
            })
            .child(actions.pt_3().border_t_1().border_color(ink.line))
            .child(self.word_prompts(i, row, cx))
            .children(self.voice_message());
        Some(
            v_flex()
                .gap_4()
                .flex_shrink_0()
                .child(div().id("word-detail").child(card).test_support())
                .child(self.dictionary(d, id, cx)),
        )
    }

    fn word_prompts(&self, index: usize, row: &Row, cx: &Context<Self>) -> Div {
        let term = row.title.as_str();
        let lang = self.prefs.lang;
        let forms = match lang {
            Language::En => "请按词性说明常见词形和不规则变化，配简短例句。没有变化就说明原因。",
            Language::Ja => "请标注假名，说明词性及常用活用形。不活用的词请举例说明助词搭配。",
            Language::Ko => "请说明词性和常用词尾变化，标出不规则活用。名词请举例说明助词搭配。",
        };
        let prompts = [
            (
                "word-examples",
                "例句",
                "请给出两个不同场景的自然例句，附中文翻译，并解释语气差异。",
            ),
            (
                "word-pairs",
                "搭配",
                "请列出三个常用搭配和一个易错搭配，说明如何改正。",
            ),
            ("word-forms", "词形变化", forms),
            (
                "word-roleplay",
                "情境对话",
                "请设计一个需要用到这个词的日常情境。你扮演对话对象，先说一句，等我回应后再纠正并继续。",
            ),
        ];
        h_flex()
            .gap_2()
            .flex_wrap()
            .child(
                div()
                    .text_sm()
                    .text_color(self.ink().active)
                    .child("跟 AI 学"),
            )
            .children(prompts.into_iter().map(|(id, label, prompt)| {
                let word = term.to_owned();
                let entry = match &row.data {
                    RowData::Word { id, .. } if self.route.panel() == Panel::Dictionary => {
                        Some(id.clone())
                    }
                    _ => None,
                };
                Button::new(id)
                    .small()
                    .outline()
                    .label(label)
                    .tooltip("填入导师草稿，确认后发送")
                    .disabled(self.busy())
                    .on_click(cx.listener(move |s, _, w, cx| {
                        if let Some(id) = entry.as_deref() {
                            s.dictionary_prompt(index, id, lang, prompt, w, cx);
                        } else if s.selected_word() == Some(word.as_str()) {
                            s.stage_tutor(lang, tutor::Draft::Coach(prompt, &word), w, cx);
                        }
                    }))
            }))
    }
}
