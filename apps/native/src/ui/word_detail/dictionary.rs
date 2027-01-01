use super::*;

impl StudyApp {
    // Resolve the exact row on click. Identical headwords can differ in POS,
    // reading, or meaning. Never quote adjacent results or the learner's notes.
    pub(in crate::ui) fn dictionary_prompt(
        &mut self,
        index: usize,
        id: &str,
        lang: Language,
        prompt: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(row) = self.word_row(index) else {
            return;
        };
        let RowData::Word {
            id: current,
            reading,
            info,
            ..
        } = &row.data
        else {
            return;
        };
        if self.route.panel() != Panel::Dictionary
            || current != id
            || self
                .word_detail
                .as_ref()
                .is_some_and(|d| d.page[d.cursor] != index)
        {
            return;
        }
        let clean = |s: &str| {
            let mut words = s.split_whitespace().collect::<Vec<_>>().join(" ");
            if let Some((i, _)) = words.char_indices().nth(500) {
                words.truncate(i);
                words.push('…');
            }
            words
        };
        let mut text = clean(&row.title);
        for (label, value) in [
            ("读音", reading.as_deref().unwrap_or_default()),
            ("词条信息", info.as_str()),
            ("所选释义", row.detail.as_str()),
        ] {
            if !value.trim().is_empty() {
                text.push_str(&format!("\n{label}「{}」", clean(value)));
            }
        }
        self.stage_tutor(lang, tutor::Draft::Coach(prompt, &text), w, cx);
    }

    pub(super) fn dictionary(&self, d: &Detail, selected: &str, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let body =
            v_flex()
                .gap_3()
                .child(div().text_base().font_weight(FontWeight::SEMIBOLD).child(
                    if self.route.panel() == Panel::Dictionary {
                        "其他词条"
                    } else {
                        "本机词典"
                    },
                ));
        let list = match &d.related {
            Related::Results => {
                let Some(Content::List(list)) = self.content() else {
                    return div();
                };
                list
            }
            Related::Loading { .. } => {
                return body.child(div().text_sm().text_color(ink.muted).child("正在查词…"));
            }
            Related::Failed(error) => {
                return body.child(
                    h_flex()
                        .gap_3()
                        .child(div().text_sm().text_color(ink.danger).child(error.clone()))
                        .child(
                            Button::new("retry-word")
                                .small()
                                .outline()
                                .label("重试")
                                .on_click(cx.listener(|s, _, w, cx| {
                                    if let Some(d) = &s.word_detail {
                                        s.inspect_word(d.page.clone(), d.cursor, w, cx);
                                    }
                                })),
                        ),
                );
            }
            Related::Lookup(list) => list.as_ref(),
        };
        let mut rows = list
            .rows
            .iter()
            .filter(|row| !matches!(&row.data,RowData::Word{id,..} if id==selected))
            .peekable();
        if rows.peek().is_none() && self.route.panel() == Panel::Dictionary {
            return div();
        }
        body.when(rows.peek().is_none(), |v| {
            v.child(div().text_sm().text_color(ink.muted).child(list.empty))
        })
        .children(rows.filter_map(|row| {
            let RowData::Word { reading, info, .. } = &row.data else {
                return None;
            };
            Some(
                v_flex()
                    .gap_2()
                    .p_4()
                    .bg(ink.panel)
                    .rounded_lg()
                    .child(
                        h_flex()
                            .gap_2()
                            .flex_wrap()
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(row.title.clone()),
                            )
                            .when_some(reading.clone(), |r, t| {
                                r.child(div().text_color(ink.active).child(t))
                            })
                            .when(!info.is_empty(), |r| {
                                r.child(div().text_sm().text_color(ink.active).child(info.clone()))
                            }),
                    )
                    .child(
                        div()
                            .text_sm()
                            .line_height(px(22.))
                            .child(row.detail.clone()),
                    )
                    .child(
                        div()
                            .text_xs()
                            .text_color(ink.muted)
                            .child(row.note.clone()),
                    ),
            )
        }))
    }
}
