use super::*;
use crate::workspace::{List, RowData};
impl StudyApp {
    pub(super) fn body(&self, cx: &Context<Self>, compact: bool, columns: usize) -> AnyElement {
        if let Some(page) = self.word_page(cx) {
            return page.into_any_element();
        }
        let ink = self.ink();
        match self.content() {
            None if self.busy() => div()
                .text_color(ink.muted)
                .text_sm()
                .child("正在读取学习库…")
                .into_any_element(),
            None => div().into_any_element(),
            Some(Content::Anki(s)) => self.anki_settings(s, cx).into_any_element(),
            Some(Content::Format(_)) => self.format_editor(cx).into_any_element(),
            Some(Content::Material(_)) => self.material_editor(cx).into_any_element(),
            Some(Content::Consent(p)) => self.question_consent(p, cx).into_any_element(),
            Some(Content::Scan) => self.scan_editor(cx).into_any_element(),
            Some(Content::Review(q)) => self.review(q, cx, compact).into_any_element(),
            Some(Content::Settings(_)) => v_flex()
                .gap_4()
                .child(self.form(cx))
                .child(self.preview_info(cx))
                .into_any_element(),
            Some(Content::Form) => self.form(cx).into_any_element(),
            Some(Content::List(list)) if self.route == Route::Alphabet => {
                self.letter_chart(list, columns > 1, cx).into_any_element()
            }
            Some(Content::List(list)) if matches!(self.route, Route::Letter(_)) => {
                self.letter_answer(list, cx).into_any_element()
            }
            Some(Content::List(list)) => self.list(list, columns, cx).into_any_element(),
            Some(Content::Syllabus(options)) => {
                self.syllabus_editor(options, cx).into_any_element()
            }
            Some(Content::Template(_)) => self.template_editor(cx).into_any_element(),
            Some(Content::Paper(p)) => self.paper(p, cx).into_any_element(),
            Some(Content::Exercise(_)) if self.speech.editing() => {
                self.voice_form(cx).unwrap().into_any_element()
            }
            Some(Content::Exercise(ex)) => v_flex()
                .w_full()
                .min_w_0()
                .gap_4()
                .child(
                    div()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(ex.prompt.clone()),
                )
                .when(!ex.text.is_empty(), |col| {
                    col.child(div().line_height(px(24.)).child(ex.text.clone()))
                })
                .when(!ex.choices.is_empty(), |col| {
                    col.child(self.exercise_choices(&ex.choices, cx))
                })
                .when(ex.planned().is_some_and(|p| p.dictation.is_some()), |col| {
                    col.child(self.voice_actions(cx))
                        .children(self.voice_message())
                })
                .child(self.form(cx))
                .into_any_element(),
            Some(Content::Passage(p)) => self.passage(p, cx).into_any_element(),
        }
    }

    // Keep the full text accessible even when the option wraps to several lines.
    pub(super) fn choice_row(&self, button: Button, key: &str, text: &str, selected: bool) -> Div {
        let ink = self.ink();
        h_flex()
            .gap_3()
            .items_start()
            .rounded_lg()
            .when(selected, |r| r.bg(ink.subtle))
            .child(
                button
                    .label(key.to_owned())
                    .accessibility_label(format!("{key}. {text}"))
                    .when_else(selected, |b| b.primary(), |b| b.outline()),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .line_height(px(28.))
                    .child(text.to_owned()),
            )
    }

    pub(super) fn page_rows<'a>(
        &self,
        list: &'a List,
    ) -> (
        usize,
        usize,
        impl Iterator<Item = (usize, &'a crate::workspace::Row)> + use<'a>,
    ) {
        let scope = self.scope;
        let matches = || {
            list.rows
                .iter()
                .enumerate()
                .filter(move |(_, row)| list.counts.is_some() || scope.includes(row))
        };
        let page_size = list.page_size;
        let pages = list
            .counts
            .as_ref()
            .map_or_else(|| matches().count(), |c| c.matching)
            .div_ceil(page_size);
        let page = self.page.min(pages.saturating_sub(1));
        let offset = if list.counts.is_some() {
            0
        } else {
            page * page_size
        };
        (pages, page, matches().skip(offset).take(page_size))
    }

    fn list(&self, list: &List, columns: usize, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let count = list.total();
        let page_size = list.page_size;
        let (pages, page, rows) = self.page_rows(list);
        let paging = || {
            let go = |id: &'static str, label: &'static str, target: usize, disable: bool| {
                Button::new(id)
                    .outline()
                    .small()
                    .label(label)
                    .disabled(self.busy() || disable)
                    .on_click(cx.listener(move |s, _, _, cx| {
                        s.select_page(s.scope, target, cx);
                    }))
            };
            h_flex()
                .gap_2()
                .text_xs()
                .text_color(ink.muted)
                .child(go("prev-page", "上一页", page.saturating_sub(1), page == 0))
                .child(format!("{} / {pages}", page + 1))
                .child(go("next-page", "下一页", page + 1, page + 1 >= pages))
        };
        let mut body = v_flex()
            .w_full()
            .min_w_0()
            .flex_shrink_0()
            .gap_3()
            .when(
                matches!(self.route, Route::Main(Panel::Plans) | Route::Templates),
                |c| c.child(self.template_toolbar(cx)),
            )
            .when(self.route == Route::Main(Panel::Vocabulary), |c| {
                c.child(self.publishing_actions(cx))
            })
            .when(self.route == Route::Main(Panel::Assessments), |col| {
                col.child(self.paper_actions(cx))
            })
            .when(
                matches!(self.route, Route::Pending | Route::Main(Panel::Assessments)),
                |col| {
                    col.when_some(
                        self.last_syllabus[slot(self.prefs.lang)].clone(),
                        |col, spec| {
                            col.child(
                                h_flex().child(
                                    Button::new("resume-syllabus")
                                        .small()
                                        .ghost()
                                        .disabled(self.busy())
                                        .label(format!("重新检查大纲 · {}", spec.title))
                                        .on_click(cx.listener(move |s, _, _, cx| {
                                            s.open(Route::Coverage(spec.clone()), cx)
                                        })),
                                ),
                            )
                        },
                    )
                },
            )
            .when(self.route == Route::Materials, |col| {
                col.child(self.material_actions(cx))
            })
            .when(self.fields.is_some(), |col| col.child(self.form(cx)))
            .child(
                h_flex()
                    .gap_3()
                    .flex_wrap()
                    .child(div().flex_1().text_sm().text_color(ink.muted).child(
                        if self.scope == catalog::Scope::Core {
                            format!("日常核心词  ·  每个主题 {} 词", list.page_size)
                        } else {
                            list.description.clone()
                        },
                    ))
                    .when(
                        pages > 0
                            && matches!(self.route, Route::Main(Panel::Lookups) | Route::Search(_)),
                        |r| {
                            let lang = self.prefs.lang;
                            r.child(
                                Button::new("practice-recent-words")
                                    .small()
                                    .outline()
                                    .label("练查过的词")
                                    .tooltip("预览最近查过的词，确认后填入随堂练习草稿")
                                    .disabled(self.busy())
                                    .on_click(cx.listener(move |s, _, _, cx| {
                                        s.preview_local_drill(
                                            lang,
                                            crate::pick::Kind::RecentWords,
                                            cx,
                                        )
                                    })),
                            )
                        },
                    )
                    .when(list.dictionary.is_some() && pages > 0, |r| {
                        r.child(
                            Button::new("manage-dictionary")
                                .small()
                                .ghost()
                                .disabled(self.busy())
                                .label(if self.transfers.show_dictionary {
                                    "收起词典管理"
                                } else {
                                    "管理词典"
                                })
                                .on_click(cx.listener(|s, _, _, cx| {
                                    s.transfers.show_dictionary = !s.transfers.show_dictionary;
                                    cx.notify();
                                })),
                        )
                    })
                    .when(pages > 1, |r| r.child(paging())),
            );
        if matches!(self.route, Route::Main(Panel::History | Panel::Analysis)) {
            body = body.child(self.totals());
        }
        if count > 0
            && matches!(
                self.route,
                Route::Main(Panel::Words | Panel::Vocabulary | Panel::Skills)
            )
        {
            body = body.child(self.scopes(list, cx));
        }
        if let Some(state) = list.core {
            body = body.child(self.core_bar(state, cx));
        }
        if let Some(package) = list.dictionary.as_deref()
            && (pages == 0 || self.transfers.show_dictionary)
        {
            body = body.child(self.dictionary_bar(package, cx));
        }
        if pages == 0 {
            return body.child(self.empty_list(list, cx));
        }
        if matches!(
            self.route,
            Route::Main(Panel::Words | Panel::Vocabulary) | Route::Unit(..) | Route::Search(_)
        ) && list
            .rows
            .iter()
            .all(|r| matches!(r.data, RowData::Word { .. }))
        {
            return body.child(self.words(&rows.collect::<Vec<_>>(), count, columns, cx));
        }
        if matches!(
            self.route,
            Route::Main(
                Panel::Plan
                    | Panel::Lessons
                    | Panel::Reading
                    | Panel::Books
                    | Panel::Skills
                    | Panel::Analysis
                    | Panel::History
            )
        ) {
            return body.children(rows.map(|(i, row)| self.study_row(i, row, count, cx)));
        }
        body.child(
            v_flex()
                .rounded_xl()
                .bg(ink.panel)
                .border_1()
                .border_color(ink.line)
                .px_5()
                .children(rows.map(|(i, row)| {
                    h_flex()
                        .flex_shrink_0()
                        .w_full()
                        .py_4()
                        .gap_4()
                        .when(i % page_size != 0, |r| {
                            r.border_t_1().border_color(ink.line)
                        })
                        .child(
                            v_flex()
                                .flex_1()
                                .min_w_0()
                                .gap_1()
                                .when(!row.title.is_empty(), |d| {
                                    d.child(
                                        div()
                                            .text_base()
                                            .font_weight(FontWeight::MEDIUM)
                                            .child(row.title.clone()),
                                    )
                                })
                                .when(!row.detail.is_empty(), |d| {
                                    d.child(
                                        div()
                                            .text_sm()
                                            .line_height(px(23.))
                                            .child(row.detail.clone()),
                                    )
                                })
                                .when(!row.note.is_empty(), |d| {
                                    d.child(
                                        div()
                                            .text_xs()
                                            .text_color(ink.muted)
                                            .child(row.note.clone()),
                                    )
                                }),
                        )
                        .when(!row.actions.is_empty(), |r| {
                            r.child(self.entry_actions(i, row, count, cx))
                        })
                })),
        )
    }
}
