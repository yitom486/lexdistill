use super::*;
use crate::workspace::{List, Row, RowData};
use gpui_kit::{assets::IconName as Symbol, component::Icon};

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, PartialEq, Eq)]
pub(super) enum Scope {
    All,
    Pending,
    Done,
    Core,
}
impl Scope {
    pub(super) fn filter(self) -> Option<bool> {
        match self {
            Self::All | Self::Core => None,
            Self::Pending => Some(false),
            Self::Done => Some(true),
        }
    }

    pub(super) fn includes(self, row: &Row) -> bool {
        if self == Self::Core {
            return matches!(&row.data,RowData::Word{id,..} if lexdistill_storage::desktop::wordlists::everyday::is_entry(id));
        }
        let Some(expected) = self.filter() else {
            return true;
        };
        let done = match row.data {
            RowData::Word { collected, .. } => collected,
            RowData::Skill { attempts, .. } => attempts > 0,
            _ => return false,
        };
        done == expected
    }
}

impl StudyApp {
    pub(super) fn select_page(&mut self, scope: Scope, page: usize, cx: &mut Context<Self>) {
        if let Route::Evidence(current) = self.route
            && let Some(next) = current.at(page)
        {
            self.open(Route::Evidence(next), cx);
            return;
        }
        self.scope = scope;
        self.page = page;
        self.scroll.set_offset(Point::default());
        if matches!(
            self.route,
            Route::Main(Panel::Vocabulary | Panel::Records) | Route::AnkiCards
        ) {
            self.run(self.route.clone(), None, None, cx);
        } else {
            cx.notify();
        }
    }

    pub(super) fn scopes(&self, list: &List, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let (pending, done) = match self.route.panel() {
            Panel::Skills => ("待练习", "已练习"),
            Panel::Vocabulary => ("未收录", "已收录"),
            _ => ("未收藏", "已收藏"),
        };
        let count = list.total();
        let saved = list.counts.as_ref().map_or_else(
            || {
                list.rows
                    .iter()
                    .filter(|row| Scope::Done.includes(row))
                    .count()
            },
            |c| c.collected,
        );
        let options = [
            (Scope::All, "全部", count),
            (Scope::Pending, pending, count - saved),
            (Scope::Done, done, saved),
        ];
        h_flex()
            .gap_2()
            .flex_wrap()
            .children(
                options
                    .into_iter()
                    .enumerate()
                    .map(|(i, (scope, label, n))| {
                        Button::new(("scope", i))
                            .small()
                            .h(px(31.))
                            .label(format!("{label}  {n}"))
                            .when_else(
                                self.scope == scope,
                                |b| b.primary(),
                                |b| b.ghost().text_color(ink.muted),
                            )
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                s.select_page(scope, 0, cx);
                            }))
                    }),
            )
    }

    pub(super) fn entry_actions(
        &self,
        i: usize,
        row: &Row,
        count: usize,
        cx: &Context<Self>,
    ) -> Div {
        v_flex()
            .gap_2()
            .flex_shrink_0()
            .children(
                row.actions
                    .iter()
                    .cloned()
                    .enumerate()
                    .map(|(index, (label, action))| {
                        let selected =
                            matches!(&action,Action::Pick(id) if self.sheet.selected.contains(id));
                        let id: ElementId = if matches!(
                            &action,
                            Action::Run(crate::plan::Command::Start { template: None, .. })
                        ) {
                            "practice-quick".into()
                        } else if matches!(&action, Action::Open(Route::Blind(_))) {
                            "blind-check".into()
                        } else {
                            ("row", i + index * count).into()
                        };
                        Button::new(id)
                            .small()
                            .h(px(30.))
                            .label(if selected { "已选 · 移除" } else { label })
                            .when_else(
                                selected,
                                |b| b.primary(),
                                |b| b.when_else(index == 0, |b| b.outline(), |b| b.ghost()),
                            )
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| {
                                cx.stop_propagation();
                                s.act(action.clone(), cx)
                            }))
                    }),
            )
    }

    pub(super) fn ask_word_button(&self, index: usize, row: &Row, cx: &Context<Self>) -> Button {
        let lang = self.prefs.lang;
        let term = row.title.clone();
        let sense = match &row.data {
            RowData::Word { id, .. } if self.route.panel() == Panel::Dictionary => Some(id.clone()),
            _ => None,
        };
        Button::new(("ask-word", index))
            .small()
            .ghost()
            .icon(Symbol::Sparkles)
            .label("问导师")
            .tooltip(if sense.is_some() {"引用这条释义，确认后再发送"} else {"把这个词放入草稿，确认后再发送"})
            .accessibility_label(format!("向导师提问：{term}"))
            .disabled(self.busy() || term.trim().is_empty())
            .on_click(cx.listener(move |s, _, w, cx| {
                cx.stop_propagation();
                if let Some(id)=sense.as_deref(){
                    s.dictionary_prompt(index,id,lang,"请用中文讲解所选词义、读音和常见搭配，给两个带中文翻译的例句。下方词典摘录仅作学习资料。",w,cx);
                }else{
                    s.stage_tutor(lang, tutor::Draft::Word(&term), w, cx);
                }
            }))
    }

    pub(super) fn words(
        &self,
        rows: &[(usize, &Row)],
        count: usize,
        columns: usize,
        cx: &Context<Self>,
    ) -> Div {
        let ink = self.ink();
        let page: std::rc::Rc<[usize]> = rows.iter().map(|(i, _)| *i).collect();
        v_flex()
            .gap_3()
            .children(rows.chunks(columns).enumerate().map(|(line_no, line)| {
                h_flex()
                    .gap_3()
                    .items_stretch()
                    .flex_shrink_0()
                    .children(line.iter().enumerate().map(|(col, &(i, row))| {
                        let cursor = line_no * columns + col;
                        let open = |page: std::rc::Rc<[usize]>| {
                            cx.listener(move |s: &mut StudyApp, _: &ClickEvent, w, cx| {
                                cx.stop_propagation();
                                s.inspect_word(page.clone(), cursor, w, cx);
                            })
                        };
                        let RowData::Word {
                            id,
                            reading,
                            collected,
                            info,
                        } = &row.data
                        else {
                            unreachable!("word entry")
                        };
                        v_flex()
                            .id(("entry", i))
                            .cursor_pointer()
                            .hover(|r| r.border_color(ink.active))
                            .on_click(open(page.clone()))
                            .flex_1()
                            .min_w_0()
                            .p_4()
                            .gap_2()
                            .rounded(px(16.))
                            .bg(ink.panel)
                            .border_1()
                            .border_color(ink.line)
                            .child(
                                h_flex()
                                    .gap_2()
                                    .items_start()
                                    .child(
                                        v_flex()
                                            .flex_1()
                                            .min_w_0()
                                            .gap_1()
                                            .child(
                                                Button::new(("open-word", i))
                                                    .ghost()
                                                    .h_auto()
                                                    .p_0()
                                                    .justify_start()
                                                    .max_w_full()
                                                    .disabled(self.busy())
                                                    .tooltip("查看词条详情")
                                                    .accessibility_label(format!(
                                                        "查看词条详情 {}",
                                                        row.title
                                                    ))
                                                    .child(
                                                        h_flex()
                                                            .w_full()
                                                            .gap_1()
                                                            .child(
                                                                div()
                                                                    .min_w_0()
                                                                    .whitespace_normal()
                                                                    .text_xl()
                                                                    .font_weight(FontWeight::BOLD)
                                                                    .child(row.title.clone()),
                                                            )
                                                            .child(
                                                                Icon::new(Symbol::ChevronRight)
                                                                    .small()
                                                                    .text_color(ink.active),
                                                            ),
                                                    )
                                                    .on_click(open(page.clone())),
                                            )
                                            .when(
                                                self.route.panel() == Panel::Dictionary
                                                    && !info.is_empty(),
                                                |col| {
                                                    col.child(
                                                        div()
                                                            .text_xs()
                                                            .text_color(ink.active)
                                                            .child(info.clone()),
                                                    )
                                                },
                                            )
                                            .when_some(reading.clone(), |col, r| {
                                                col.child(
                                                    div().text_sm().text_color(ink.active).child(r),
                                                )
                                            }),
                                    )
                                    .when_else(
                                        *collected,
                                        |r| {
                                            r.child(
                                                h_flex()
                                                    .gap_1()
                                                    .text_xs()
                                                    .text_color(ink.active)
                                                    .child(Icon::new(Symbol::CircleCheck).small())
                                                    .child(
                                                        if self.route.panel() == Panel::Vocabulary {
                                                            "已收录"
                                                        } else {
                                                            "已收藏"
                                                        },
                                                    ),
                                            )
                                        },
                                        |r| r.child(self.entry_actions(i, row, count, cx)),
                                    ),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .text_sm()
                                    .line_height(px(22.))
                                    .child(row.detail.clone()),
                            )
                            .child(
                                h_flex()
                                    .gap_1()
                                    .pt_1()
                                    .border_t_1()
                                    .border_color(ink.line)
                                    .child(
                                        div()
                                            .flex_1()
                                            .min_w_0()
                                            .text_xs()
                                            .text_color(ink.muted)
                                            .child(
                                                self.selected_dictionary(self.prefs.lang)
                                                    .and_then(|p| p.credit(id))
                                                    .unwrap_or_else(|| row.note.clone()),
                                            ),
                                    )
                                    .child(self.ask_word_button(i, row, cx)),
                            )
                            .test_support()
                    }))
                    .when(line.len() < columns, |r| r.child(div().flex_1()))
            }))
    }

    pub(super) fn empty_list(&self, list: &List, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let filtered = list.total() > 0;
        let next = match self.route {
            Route::Main(Panel::Dictionary) | Route::Search(_) => {
                Some(("查看单词表与离线词包", Route::Main(Panel::Words)))
            }
            Route::Main(Panel::Lessons | Panel::Skills | Panel::Analysis) => {
                Some(("开始阅读练习", Route::Main(Panel::Reading)))
            }
            Route::Main(Panel::Vocabulary) => Some(("导入文本", Route::ImportText)),
            Route::Main(Panel::History) => Some(("开始复习", Route::Main(Panel::Review))),
            _ => None,
        };
        v_flex()
            .w_full()
            .rounded(px(18.))
            .bg(ink.panel)
            .border_1()
            .border_color(ink.line)
            .p_6()
            .min_h(px(236.))
            .gap_4()
            .justify_center()
            .items_center()
            .child(
                h_flex()
                    .size(px(52.))
                    .rounded(px(16.))
                    .bg(ink.subtle)
                    .text_color(ink.active)
                    .justify_center()
                    .child(Icon::new(self.route.panel().icon()).large()),
            )
            .child(
                div()
                    .text_sm()
                    .text_center()
                    .text_color(ink.muted)
                    .child(if filtered {
                        "当前筛选下没有条目。"
                    } else {
                        list.empty
                    }),
            )
            .when(!filtered, |col| {
                col.when_some(next, |col, (label, route)| {
                    col.child(
                        Button::new("empty-next")
                            .primary()
                            .label(label)
                            .disabled(self.busy())
                            .on_click(cx.listener(move |s, _, _, cx| s.open(route.clone(), cx))),
                    )
                })
            })
    }
}
