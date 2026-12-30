use super::*;
use crate::workspace::{List, Row, RowData};
use gpui_kit::{assets::IconName as Symbol, component::Icon};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Scope {
    All,
    Pending,
    Done,
}
impl Scope {
    pub(super) fn filter(self) -> Option<bool> {
        match self {
            Self::All => None,
            Self::Pending => Some(false),
            Self::Done => Some(true),
        }
    }

    pub(super) fn includes(self, row: &Row) -> bool {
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
                            .on_click(cx.listener(move |s, _, _, cx| s.act(action.clone(), cx)))
                    }),
            )
    }

    pub(super) fn words(
        &self,
        rows: &[(usize, &Row)],
        count: usize,
        columns: usize,
        cx: &Context<Self>,
    ) -> Div {
        let ink = self.ink();
        v_flex().gap_3().children(rows.chunks(columns).map(|line| {
            h_flex()
                .gap_3()
                .items_stretch()
                .flex_shrink_0()
                .children(line.iter().map(|&(i, row)| {
                    let RowData::Word { reading, collected } = &row.data else {
                        unreachable!("word entry")
                    };
                    v_flex()
                        .id(("entry", i))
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
                                            div()
                                                .text_xl()
                                                .font_weight(FontWeight::BOLD)
                                                .child(row.title.clone()),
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
                        .when(!row.note.is_empty(), |v| {
                            v.child(
                                div()
                                    .text_xs()
                                    .text_color(ink.muted)
                                    .pt_2()
                                    .border_t_1()
                                    .border_color(ink.line)
                                    .child(row.note.clone()),
                            )
                        })
                        .test_support()
                }))
                .when(line.len() < columns, |r| r.child(div().flex_1()))
        }))
    }

    pub(super) fn empty_list(&self, list: &List, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let filtered = list.total() > 0;
        let next = match self.route {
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
