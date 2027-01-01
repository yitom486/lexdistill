use super::*;
use gpui_kit::{
    assets::IconName as Symbol,
    component::{Icon, scroll::ScrollableElement as _},
};

const DAILY: &[Panel] = &[
    Panel::Review,
    Panel::Plan,
    Panel::Words,
    Panel::Reading,
    Panel::Dictionary,
    Panel::Practice,
];

impl Panel {
    pub(super) fn icon(self) -> Symbol {
        match self {
            Self::Review => Symbol::Layers,
            Self::Plan => Symbol::CalendarCheck,
            Self::Lessons => Symbol::GraduationCap,
            Self::Books => Symbol::Library,
            Self::Reading => Symbol::BookOpenText,
            Self::Words => Symbol::ListOrdered,
            Self::Dictionary => Symbol::Search,
            Self::Vocabulary => Symbol::BookA,
            Self::Drafts => Symbol::NotebookPen,
            Self::Lookups => Symbol::Clock,
            Self::Terms => Symbol::Waypoints,
            Self::Practice => Symbol::ListChecks,
            Self::Plans => Symbol::SquarePen,
            Self::Assessments => Symbol::ClipboardCheck,
            Self::Generation => Symbol::Sparkles,
            Self::Mistakes => Symbol::CircleAlert,
            Self::Questions => Symbol::Files,
            Self::Records => Symbol::FileClock,
            Self::Skills => Symbol::Radar,
            Self::Analysis => Symbol::ChartColumn,
            Self::History => Symbol::CalendarDays,
            Self::Settings => Symbol::Settings2,
        }
    }
}

impl StudyApp {
    pub(super) fn tutor_fills_body(&self, w: &Window) -> bool {
        self.tutor_expanded || self.tutor_needs_full_width(w)
    }
    pub(super) fn tutor_needs_full_width(&self, w: &Window) -> bool {
        w.viewport_size().width - self.nav_size(w) < px(854.)
    }

    fn nav_button(&self, route: Route, cx: &Context<Self>) -> Button {
        let ink = self.ink();
        let panel = route.panel();
        let (id, title, selected): (ElementId, _, _) = if route == Route::Alphabet {
            (
                "alphabet".into(),
                self.alphabet_title().unwrap_or("字母表"),
                matches!(self.route, Route::Alphabet | Route::Letter(_)),
            )
        } else {
            (
                ("nav", panel as usize).into(),
                panel.title(),
                panel == self.route.panel(),
            )
        };
        let compact = self.prefs.compact_nav;
        let settings = panel == Panel::Settings;
        let label = self
            .loaded
            .as_ref()
            .filter(|_| settings)
            .map(|l| l.progress.profile.goals.display_name.clone())
            .unwrap_or_else(|| title.into());
        let icon = if settings && !compact {
            Symbol::UserRound
        } else {
            panel.icon()
        };
        Button::new(id)
            .ghost()
            .w_full()
            .h(px(if settings { 40. } else { 34. }))
            .accessibility_label(title)
            .when_else(compact, |b| b.tooltip(title), |b| b.justify_start())
            .when(selected, |b| b.bg(ink.subtle).text_color(ink.active))
            .child(
                h_flex()
                    .gap_3()
                    .text_sm()
                    .child(Icon::new(icon).with_size(px(17.)).text_color(if selected {
                        ink.active
                    } else {
                        ink.muted
                    }))
                    .when(!compact, |row| {
                        row.flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .min_w_0()
                                    .flex_1()
                                    .truncate()
                                    .child(label)
                                    .when(selected, |t| t.font_weight(FontWeight::SEMIBOLD)),
                            )
                            .when(settings, |r| {
                                r.child(Icon::new(panel.icon()).small().text_color(ink.muted))
                            })
                    }),
            )
            .when(settings, |b| b.tooltip(title))
            .disabled(self.writing())
            .on_click(cx.listener(move |s, _, w, cx| {
                s.navigate(route.clone(), w, cx);
            }))
    }

    pub(super) fn prepare_navigation(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        w.focus(&self.focus, cx);
        if self.tutor_fills_body(w) {
            self.tutor_expanded = false;
            self.tutors.show(None, cx);
        }
        self.leave_word();
    }
    pub(super) fn navigate(&mut self, route: Route, w: &mut Window, cx: &mut Context<Self>) {
        if self.writing() {
            return;
        }
        self.prepare_navigation(w, cx);
        if self.route != route || self.error.is_some() {
            self.open(route, cx);
        } else {
            cx.notify();
        }
    }

    pub(super) fn sidebar(&self, width: Pixels, cx: &Context<Self>) -> Div {
        let ink = self.ink();
        let compact = self.prefs.compact_nav;
        v_flex()
            .h_full()
            .w(width)
            .overflow_hidden()
            .flex_shrink_0()
            .bg(ink.panel)
            .border_r_1()
            .border_color(ink.line)
            .child(
                h_flex()
                    .h(px(68.))
                    .flex_shrink_0()
                    .gap_3()
                    .when_else(compact, |r| r.justify_center(), |r| r.px_5())
                    .child(
                        h_flex()
                            .size(px(34.))
                            .justify_center()
                            .rounded(px(11.))
                            .bg(ink.active)
                            .text_color(ink.contrast)
                            .child(Icon::new(Symbol::Layers).with_size(px(21.))),
                    )
                    .when(!compact, |r| {
                        r.child(
                            div()
                                .text_size(px(20.))
                                .font_weight(FontWeight::BOLD)
                                .child("LexDistill"),
                        )
                    }),
            )
            .child(
                v_flex()
                    .id("navigation")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .track_scroll(&self.nav_scroll)
                    .vertical_scrollbar(&self.nav_scroll)
                    .px_3()
                    .pb_3()
                    .gap_1()
                    .child(
                        Button::new("compact-sidebar")
                            .ghost()
                            .w_full()
                            .h(px(34.))
                            .icon(if compact {
                                Symbol::PanelLeftOpen
                            } else {
                                Symbol::PanelLeftClose
                            })
                            .when(!compact, |b| b.label("只显示图标"))
                            .accessibility_label(if compact {
                                "显示导航文字"
                            } else {
                                "只显示图标"
                            })
                            .tooltip(if compact {
                                "显示导航文字"
                            } else {
                                "只显示图标"
                            })
                            .disabled(self.writing())
                            .on_click(cx.listener(|s, _, _, cx| {
                                s.change_prefs(
                                    Preferences {
                                        compact_nav: !s.prefs.compact_nav,
                                        ..s.prefs
                                    },
                                    cx,
                                )
                            })),
                    )
                    .child(div().h(px(10.)))
                    .children(DAILY.iter().map(|p| self.nav_button(Route::Main(*p), cx)))
                    .when(self.alphabet_title().is_some(), |col| {
                        col.child(self.nav_button(Route::Alphabet, cx))
                    })
                    .when(
                        !DAILY.contains(&self.route.panel())
                            && self.route.panel() != Panel::Settings
                            && !matches!(self.route, Route::Alphabet | Route::Letter(_)),
                        |col| {
                            col.child(div().h(px(1.)).my_2().bg(ink.line))
                                .child(self.nav_button(Route::Main(self.route.panel()), cx))
                        },
                    ),
            )
            .child(
                div()
                    .p_3()
                    .border_t_1()
                    .border_color(ink.line)
                    .child(self.nav_button(Route::Main(Panel::Settings), cx)),
            )
    }
}
